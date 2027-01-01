#!/usr/bin/env node
// A scripted ACP agent for end-to-end scenarios: no model, no network, no quota.
//
//   node scripts/e2e/fake-acp-agent.mjs
//
// It speaks newline-delimited JSON-RPC on stdio, exactly like a real adapter.
// Each `session/prompt` carries its own script as a directive line:
//
//   #e2e {"delayMs":15000,"chunks":40,"intervalMs":250,"marker":"S1"}
//
//   startDelayMs    wait this long before anything is emitted (default 0)
//   delayMs        wait this long before the main chunks (default 0)
//   preChunks      chunks emitted BEFORE the delay (default 0)
//   chunks         chunks emitted after the delay (default 10)
//   intervalMs     pause between chunks (default 200)
//   marker         first token of the reply (default "E2E")
//   toolCall       also emit one tool_call / tool_call_update pair before the text
//   tools          emit this many tool_call + tool_call_update pairs after the
//                  preChunks (default 0) — two events each, never coalesced
//   toolsIntervalMs  pause between those pairs (default 0)
//
// Stream-feel bench (`verify-durability-e2e.mjs --feel`) — a rich reply in
// small chunks with thoughts and tool calls interleaved:
//
//   #e2e {"body":"rich","chunkChars":60,"tools":20,"cadence":[[1,100]]}
//
//   body          "rich": the fixture reply (stream-bench-fixture.mjs)
//   chunkChars    code points per agent_message_chunk (default 60)
//   cadence       [[burst, intervalMs], …]: emit `burst` chunks `intervalMs`
//                 apart, then move on to the next entry; a burst of 0 is a
//                 pure pause. Cycles until the body is done (default [[1, intervalMs]])
//   tools         tool calls spread evenly through the reply (default 0)
//   toolMs        pending → completed delay for each tool (default 30)
//   thoughts      emit a thought before each tool (default true)
//   thoughtChars  code points per agent_thought_chunk (default 40)
//   subagents     [[startMs, endMs], …]: native subagents that run beside the
//                 reply, each one tool card in progress from start to end
//
//   delegate      {title, goal, agentId}: first hand this to another agent
//                 through Marionette's own `marionette_delegate_task` tool
//   wake          the script for the next prompt that carries none — that is
//                 the host event saying the delegated worker is done
//   say           the whole reply, verbatim, in one chunk
//   relay         scripts for the next prompts that another dialog sent here
//                 (`src-tauri/src/links.rs`), used one after the other
//
// The reply ends with its own marker, `[<marker>] END`, so a scenario can
// still assert that the whole body arrived exactly once.
//
// The plain reply text is deterministic so a scenario can assert on it exactly:
//
//   [<marker>] 1 2 … N END
//
// Set FAKE_ACP_LOG to append a timing log (one line per notable step).
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RICH_REPLY, THOUGHT_TEXT, TOOL_STEPS } from "./stream-bench-fixture.mjs";

const LOG_PATH = process.env.FAKE_ACP_LOG ?? "";
const testFolderAccess = LOG_PATH && existsSync(LOG_PATH + ".folders");
let folderReceipt = "none";
const planSessions = new Set();
const launchCwds = new Map();
const testToolRetry = process.env.MARIONETTE_SESSION_ID === "session-e2e-tools";
const partialConfig = process.env.MARIONETTE_SESSION_ID === "session-e2e-caps";
const selectOption = (id, currentValue, ids) => ({
  type:"select",id,name:id,currentValue,options:ids.map(value=>({value,name:value})),
});
const sampleEffort = value => selectOption("effort",value,["low","high","max"]);
let staffTrace = "";
const log = (line) => {
  if (!LOG_PATH) return;
  const stamp = new Date().toISOString();
  try {
    appendFileSync(LOG_PATH, `${stamp} ${line}${staffTrace}\n`);
  } catch {
    /* logging is best-effort */
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) =>
  send({ jsonrpc: "2.0", id, error: { code, message } });
const notify = (sessionId, update) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });

const DIRECTIVE = /#e2e\s+(\{[^\n]*\})/g;

function readDirective(prompt) {
  // A newly spawned process gets earlier turns as context. Only the newest
  // test instruction belongs to this send, even inside a combined text block.
  const blocks = Array.isArray(prompt) ? prompt : [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const text = typeof blocks[i]?.text === "string" ? blocks[i].text : "";
    const match = [...text.matchAll(DIRECTIVE)].at(-1);
    if (match) {
      try {
        const parsed = JSON.parse(match[1]);
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
        return {};
      }
    }
  }
  return {};
}

const num = (value, fallback) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

/** Chunk cadence of a body script: [{ burst, ms }], at least one entry. */
function cadencePlan(script, fallbackInterval) {
  const plan = [];
  for (const entry of Array.isArray(script.cadence) ? script.cadence : [[1, fallbackInterval]]) {
    const burst = num(entry?.[0], 1);
    const ms = num(entry?.[1], 0);
    plan.push({ burst: Math.round(burst), ms });
  }
  return plan.length > 0 ? plan : [{ burst: 1, ms: fallbackInterval }];
}

let sessionCounter = 0;
/** sessionId -> Marionette's own MCP server, as handed over in session/new. */
const hostTools = new Map();
/** sessionId -> script for the next prompt without a directive. */
const wakeScripts = new Map();

async function callHostTool(sessionId, name, args) {
  const server = hostTools.get(sessionId);
  if (!server) throw new Error("no marionette-tools server in session/new");
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...Object.fromEntries((server.headers ?? []).map((row) => [row.name, row.value])),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return response.text();
}
/** sessionId -> { cancel(): void } for the prompt currently in flight. */
const inFlight = new Map();

/** sessionId -> scripts for prompts relayed from another dialog. */
const relayScripts = new Map();
const isRelayed = (prompt) =>
  Array.isArray(prompt) &&
  prompt.some((block) => String(block?.text ?? "").includes("<marionette-conversation-"));

const fixtureReplies = new Map();
async function testCommand(sessionId, marker) {
  const rpc = (suffix, method, params) => new Promise((resolve,reject)=>{
    const id = "s56-" + marker + "-" + suffix;
    const timer = setTimeout(()=>{fixtureReplies.delete(id);reject(Error("timeout on " + id));},50000);
    fixtureReplies.set(id, result=>{
      clearTimeout(timer);
      if (!result) reject(Error("failed " + id));
      else resolve(result);
    });
    send({jsonrpc:"2.0",id,method,params:{sessionId,...params}});
  });
  if (marker==="S62") {
    // A single ephemeral loopback listener owned by this test command.
    const serve = "const http=require('node:http'),fs=require('node:fs'),stop=process.argv[1];" +
      "const s=http.createServer((_,res)=>res.end('Local fixture'));"+
      "s.listen(0,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+s.address().port+'/'));"+
      "const end=setTimeout(()=>{clearInterval(check);s.close()},60000);"+
      "const check=setInterval(()=>{if(fs.existsSync(stop)){clearTimeout(end);clearInterval(check);"+
      "s.close(()=>fs.writeFileSync(stop+'.closed','closed',{flag:'wx'}))}},100);";
    await rpc("service","terminal/create",{command:process.execPath,args:["-e",serve,LOG_PATH+".s62-stop"]});
    log("S62 service session="+sessionId);
    return;
  }
  if (marker==="S56B") {
    const short = await rpc("short","terminal/create",{command:process.execPath,args:["-e","console.log('ready')"]});
    const done = await rpc("done","terminal/wait_for_exit",short);
    const output = await rpc("tail","terminal/output",short);
    if (done.exitStatus?.exitCode!==0 || output.output?.trim()!=="ready") throw Error("missing final result");
  }
  // Fixed local fixtures only. The second Agent waits for the user to stop
  // the command. A natural timeout must not be counted as a successful stop.
  const args = ["-e", "setTimeout(()=>{},45000)", marker];
  const task = await rpc("quiet","terminal/create",{command:process.execPath,args});
  log(marker+" quiet session="+sessionId);
  if (marker==="S56B") {
    const {exitStatus} = await rpc("wait","terminal/wait_for_exit",task);
    if (!exitStatus?.signal && !exitStatus?.exitCode) throw Error("quiet command exited normally");
    log(marker+" stopped by user");
  }
}

async function testNotice(sessionId, kind, suffix) {
  const id = "s29-" + kind + "-" + suffix;
  const label = "S29 " + (kind === "permission" ? "Reject " : "Answer ") + suffix;
  const request = kind === "permission" ? {
    method:"session/request_permission",
    params:{sessionId, toolCall:{toolCallId:id,title:"S29 example " + suffix,kind:"other",status:"pending"},
      options:[{kind:"reject_once",optionId:"reject-" + suffix,name:label}]},
  } : {
    method:"_x.ai/ask_user_question",
    params:{sessionId,questions:[{question:"Select " + suffix,options:[{label},{label:"Other"}],multiSelect:suffix==="S54"}]},
  };
  const result = await new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>{fixtureReplies.delete(id);reject(Error("timeout on " + id));},30000);
    fixtureReplies.set(id, value=>{clearTimeout(timer);resolve(value);});
    log("notice request " + id);
    send({jsonrpc:"2.0",id,...request});
  });
  const ok = kind === "permission"
    ? result?.outcome?.optionId === "reject-" + suffix
    : suffix === "S54"
      ? JSON.stringify(result?.answers?.["Select S54"]) === JSON.stringify([label,"Other"])
      : result?.answers?.["Select " + suffix] === label;
  if (!ok) throw Error("wrong notification response for " + id);
  log("notice answered " + id);
  // Exercise both a rapid replacement and a fresh request after dismissal.
  await sleep(suffix === "A" ? 80 : 520);
}

async function runPrompt(id, params) {
  const sessionId = params.sessionId;
  // A relayed round quotes the other dialog's prompt, directive included.
  const bootstrap = params.prompt.find(block => block.text?.includes("[HOST BOOTSTRAP: staff="));
  if (bootstrap) {
    const duty = "只核对测试结果。\n列出失败用例和复现步骤。";
    // Only log a fixture match. Do not copy employee profiles into logs.
    log("staff bootstrap exact=" + bootstrap.text.includes("【人设与工作方式】\n" + duty + "\n\n【Host 策略】"));
  }
  if (process.env.MARIONETTE_SESSION_ID === "session-e2e-history-limit") {
    const joined = params.prompt.map(b=>b.text || "").join("\n");
    const answers = [...joined.matchAll(/Assistant:\n第 (\d+) 组样例通过。/g)].map(m=>Number(m[1]));
    const questions = [...joined.matchAll(/User:\n请核对第 (\d+) 组样例。/g)].map(m=>Number(m[1]));
    const recent = [questions,answers].every(ns=>ns.length===40 && ns.every((n,i)=>n===i+6));
    const prefix = joined.includes("[Marionette — prior conversation");
    log("S42 local="+(recent && prefix ? "recent" : !prefix && !answers.length && !questions.length ? "none" : "wrong"));
  }
  if (testToolRetry) {
    const restored = params.prompt.some(block => block.text?.includes("Assistant:\nS41_HISTORY_ANCHOR"));
    log("S41 replayed=" + restored);
  }
  const relayed = isRelayed(params.prompt);
  let script = relayed
    ? (relayScripts.get(sessionId)?.shift() ?? { say: "no relay script left" })
    : readDirective(params.prompt);
  // Offline policy probes: the host sends a final text-only handoff and,
  // after a desktop decision, precisely one continuation.
  const last = params.prompt.at(-1)?.text ?? "";
  if (testFolderAccess && last.trim().endsWith("请核对这份素材。")) {
    script = {marker:"S57A", say:"已核对素材清单。"};
  }
  if (last.trim().endsWith("把验收结果整理成一句话，方便发给团队。")) {
    script = { marker: "S46", say: "中英文问候语已完成迁移，14 个用例全部通过。" };
  }
  if (last.trim().endsWith("先看看交付范围，暂时不要改动。")) {
    script = {marker:"S50A",preChunks:3,chunks:1,intervalMs:80,delayMs:60000};
  }
  if (last.trim().endsWith("还需要确认安装步骤。")) {
    script = {marker:"S50B",chunks:3,intervalMs:35};
  }
  if (last.trim().endsWith("核对今天的交付清单。") && LOG_PATH) {
    const base = realpathSync.native(path.join(path.dirname(LOG_PATH),"owners"));
    const cwd = realpathSync.native(process.cwd());
    if (path.dirname(path.dirname(cwd))===base) {
      const owner = readFileSync("owner.txt","utf8");
      script = {marker:"S49"+owner, say:"已核对 "+owner+" 组的交付清单。",delayMs:owner==="A" ? 4000 : 40};
    }
  }
  if (last.startsWith("预算已到。")) script = { marker: "BUDGET-HANDOFF", say: "Verified the first step. Pending: finish later." };
  if (last.startsWith("用户已明确增加预算")) script = { marker: "BUDGET-CONTINUE", say: "Continued once." };
  if (Array.isArray(script.relay)) relayScripts.set(sessionId, script.relay);
  if (Object.keys(script).length === 0 && wakeScripts.has(sessionId)) {
    script = wakeScripts.get(sessionId);
    wakeScripts.delete(sessionId);
  }
  if (script.wake) wakeScripts.set(sessionId, script.wake);
  const marker = typeof script.marker === "string" ? script.marker : "E2E";
  if (/^S49[ABCD]$/.test(marker) && LOG_PATH) {
    // Write only within the synthetic owner fixtures beside this test log.
    const base = realpathSync.native(path.join(path.dirname(LOG_PATH),"owners"));
    const cwd = realpathSync.native(process.cwd());
    if (path.dirname(path.dirname(cwd))===base && realpathSync.native(launchCwds.get(sessionId))===cwd &&
        readFileSync("owner.txt","utf8")===marker.at(-1)) {
      writeFileSync(marker+".proof",process.env.MARIONETTE_SESSION_ID ?? "",{flag:"wx"});
    }
  }
  if (/^S57/.test(marker)) log("folders " + marker + "=" + folderReceipt);
  if (/^S58/.test(marker)) {
    const text = params.prompt.map(block => block.text ?? "").join("\n");
    const flags = ["PRIVATE-A-58","PRIVATE-B-58","AUTO-A-58","AUTO-B-58","COMMON-58"]
      .map(key=>Number(text.includes(key))).join("");
    log("memory " + marker + "=" + flags);
  }
  if (marker === "S43A" || marker === "S43B") {
    const text = params.prompt.map(block => block.text ?? "").join("\n");
    const prefix = text.includes("先确认中文文案。") && text.includes("已确认。");
    const notes = text.includes("Full handoff notes:") || text.includes("handoff from the previous agent");
    const leaked = text.includes("暂不交接的日文草稿。");
    const absent = !notes && !text.includes("先确认中文文案。") && !text.includes("已确认。");
    log("S43 branch=" + (leaked ? "leak" : notes && prefix ? "prefix" : absent ? "none" : "partial"));
  }
  if (script.workerGroup) {
    const input=params.prompt.map(block => block.text ?? "").join("\n");
    log("S27 worker plan=" + planSessions.has(sessionId) + " read-only=" + input.includes("本任务为只读模式"));
    log("staff group instructions=" + input.includes("S27-BRIEF") +
      " memory=" + input.includes("S27-MEMORY") + " foreign=" + input.includes("S27-OTHER"));
  }
  if (script.verifyGroup) {
    // Record flags only. Never write a real prompt, project path or memory to this log.
    const input = params.prompt.map(block => block.text ?? "").join("\n");
    const flags = ["S26-GLOBAL", "S26-PROJECT", "S26-PRIVATE", "S26-OTHER", "S26-BRIEF",
      "Assets/UI", "design-spec.md", "S26-AUTO", "S26-FOREIGN", "S26-INJECT"].map(key => input.includes(key) ? "1" : "0").join("");
    log("group " + marker + " flags=" + flags + " root=" + /[\\/]app$/i.test(process.cwd()));
  }
  if (script.verifyExcerpt) {
    const text = params.prompt.map(block => block.text ?? "").join("\n");
    log("excerpt first=" + (text.match(/S19-orchid/g) ?? []).length +
      " future=" + (text.match(/S19-iris/g) ?? []).length);
  }
  const interval = num(script.intervalMs, 200);
  const preChunks = num(script.preChunks, 0);
  const chunks = num(script.chunks, 10);
  const delayMs = num(script.delayMs, 0);
  const tools = num(script.tools, 0);
  const toolsInterval = num(script.toolsIntervalMs, 0);

  let cancelled = false;
  let wake = null;
  const sleepUnlessCancelled = async (ms) => {
    if (cancelled) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
    });
  };
  inFlight.set(sessionId, {
    cancel: () => {
      cancelled = true;
      if (wake) wake();
    },
  });
  log(`prompt id=${id} session=${sessionId} marker=${marker} pre=${preChunks} delay=${delayMs} chunks=${chunks} interval=${interval}`);

  const total = preChunks + chunks;
  const emit = async (index) => {
    if (marker==="S50A") {
      notify(sessionId, {sessionUpdate:"agent_message_chunk",content:{type:"text",
        text:["我检查了","两个文件，","接下来","会整理结果。"][index-1]}});
      return;
    }
    const head = index === 1 ? `[${marker}] ` : "";
    const tail = index === total ? "END " : "";
    notify(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `${head}${index} ${tail}` },
    });
  };

  const sendUpdate = (update) => notify(sessionId, { sessionUpdate: update.sessionUpdate, ...update });

  /**
   * The fixture reply in chunks, with a thought and a tool call ahead of
   * every k-th chunk. A tool call between two text chunks is what a real
   * agent does, and it is what splits the reply into several cards.
   */
  const runBodyScript = async () => {
    const chars = Array.from(script.body === "rich" ? RICH_REPLY : "");
    if (chars.length === 0) throw new Error(`unknown body: ${script.body}`);
    const chunkChars = Math.max(1, Math.round(num(script.chunkChars, 60)));
    const toolMs = num(script.toolMs, 30);
    const thoughtChars = Math.max(1, Math.round(num(script.thoughtChars, 40)));
    const thoughtInterval = num(script.thoughtIntervalMs, 20);
    const chunks = [];
    for (let at = 0; at < chars.length; at += chunkChars) {
      chunks.push(chars.slice(at, at + chunkChars).join(""));
    }
    chunks.push(`\n\n[${marker}] END`);
    // Tool k goes out just before this chunk, spread evenly through the reply.
    const toolsAtChunk = new Map();
    for (let k = 0; k < tools; k += 1) {
      const at = Math.min(chunks.length - 1, Math.floor(((k + 1) * chunks.length) / (tools + 1)));
      toolsAtChunk.set(at, (toolsAtChunk.get(at) ?? 0) + 1);
    }
    const cadence = cadencePlan(script, interval);
    const thoughtCharsList = Array.from(THOUGHT_TEXT);
    let thoughtAt = 0;
    const emitThought = async () => {
      for (let piece = 0; piece < 2; piece += 1) {
        const text = [];
        for (let c = 0; c < thoughtChars; c += 1) {
          text.push(thoughtCharsList[thoughtAt % thoughtCharsList.length]);
          thoughtAt += 1;
        }
        sendUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: text.join("") } });
        await sleepUnlessCancelled(thoughtInterval);
      }
    };
    const subagents = (Array.isArray(script.subagents) ? script.subagents : []).map(async ([from, to], k) => {
      const card = {
        toolCallId: `subagent-${id}-${k}`,
        title: `Task (explore ${k + 1})`,
        _meta: { claudeCode: { toolName: "Task" } },
      };
      await sleep(num(from, 0));
      sendUpdate({
        sessionUpdate: "tool_call",
        ...card,
        kind: "other",
        status: "in_progress",
        rawInput: { description: `explore ${k + 1}`, prompt: "look around", subagent_type: "Explore" },
      });
      await sleep(Math.max(0, num(to, 0) - num(from, 0)));
      sendUpdate({
        sessionUpdate: "tool_call_update",
        ...card,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "Found three files." } }],
      });
    });
    let toolIndex = 0;
    let phase = 0;
    let emitted = 0;
    for (let index = 0; index < chunks.length; index += 1) {
      for (let n = 0; n < (toolsAtChunk.get(index) ?? 0); n += 1) {
        if (cancelled) throw new Error("cancelled");
        if (script.thoughts !== false) await emitThought();
        if (cancelled) throw new Error("cancelled");
        const step = TOOL_STEPS[toolIndex % TOOL_STEPS.length];
        const toolCallId = `tool-${id}-${toolIndex}`;
        sendUpdate({
          sessionUpdate: "tool_call",
          toolCallId,
          title: step.title,
          kind: step.kind,
          status: "pending",
          rawInput: step.rawInput,
        });
        await sleepUnlessCancelled(toolMs);
        if (cancelled) throw new Error("cancelled");
        sendUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: step.output } }],
        });
        toolIndex += 1;
      }
      if (cancelled) throw new Error("cancelled");
      sendUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunks[index] } });
      for (;;) {
        const span = cadence[phase];
        await sleepUnlessCancelled(span.ms);
        if (span.burst === 0) {
          phase = (phase + 1) % cadence.length;
          continue;
        }
        emitted += 1;
        if (emitted >= span.burst) {
          emitted = 0;
          phase = (phase + 1) % cadence.length;
        }
        break;
      }
    }
    await Promise.all(subagents);
    log(`body session=${sessionId} chunks=${chunks.length} tools=${toolIndex}`);
  };

  try {
    if (num(script.startDelayMs, 0) > 0) {
      await sleepUnlessCancelled(num(script.startDelayMs, 0));
    }
    if (LOG_PATH && (marker==="S56A" || marker==="S56B" || marker==="S62")) await testCommand(sessionId,marker);
    if (marker === "S39") {
      const compact = (compactionId, status, fields) =>
        sendUpdate({sessionUpdate:"compaction_update", compactionId, status, ...fields});
      sendUpdate({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"已确认原始需求。"}});
      compact("step", "in_progress", {_meta:{trigger:"manual", tokensBefore:241000}});
      await sleepUnlessCancelled(1500);
      for (const text of ["保留", "用户的原始需求。"]) {
        sendUpdate({sessionUpdate:"compaction_summary_chunk",compactionId:"step",content:{type:"text",text}});
        await sleepUnlessCancelled(90);
      }
      compact("step", "completed", {_meta:{tokensAfter:60200}});
      sendUpdate({sessionUpdate:"session_info_update",_meta:{compaction:{
        trigger:"auto", tokensBefore:85000, summary:"已记录当前任务。", status:"completed",
      }}});
      compact("empty", "completed", {});
      compact("retry", "failed", {error:"服务暂时不可用。"});
      await sleepUnlessCancelled(200);
    }
    if (/^S38[AB][PQ]$/.test(marker)) {
      const kind = marker.endsWith("P") ? "permission" : "question";
      if (marker.startsWith("S38A")) {
        sendUpdate({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"已完成第一步 " + marker}});
        await sleep(400);
        // End this fixture process with stdout and stderr open at the same
        // time, leaving the host's request unanswered.
        void testNotice(sessionId, kind, "S38").catch(error => log(String(error)));
        await sleep(3250);
        log("exit awaiting " + marker);
        process.exit(23);
      }
      await testNotice(sessionId,kind,"S38");
    }
    if (marker === "S54") await testNotice(sessionId, "question", marker);
    if (/^S53[AB]$/.test(marker)) {
      await testNotice(sessionId, "question", marker);
    }
    if (marker === "S53P") {
      await Promise.all(["first", "second"].map(suffix => testNotice(sessionId, "permission", suffix)));
    }
    if (script.notices === true && marker === "S29") {
      for(const kind of ["permission","question"]) for(const suffix of ["A","B"]) {
        await testNotice(sessionId,kind,suffix);
      }
    }
    if (script.crash === true) {
      await sleepUnlessCancelled(delayMs);
      log("simulated crash " + marker);
      process.exit(23);
    }
    if (script.staffGroup) {
      const options=script.staffGroup;
      const listed=await callHostTool(sessionId,"marionette_projects_list",{}).catch(String);
      log("staff listed=" + listed.includes(options.spaceId) +
        " private=" + (listed.includes("S27-MEMORY")||listed.includes("S27-BRIEF")));
      const call = args => callHostTool(sessionId,"marionette_task_start",args).catch(String);
      const bad = await call({...options,requestId:"S27-deny",spaceId:"missing"});
      const denied = await call({...options,requestId:"S27-block",agentId:"fake-disallowed"});
      const allowed = await call(options);
      log("staff missing=" + bad.includes("space_unavailable") + " blocked=" + denied.includes("agent_not_allowed") +
          " accepted=" + allowed.includes("taskId"));
    }
    if (script.delegate) {
      const answer = await callHostTool(sessionId, "marionette_delegate_task", script.delegate).catch(String);
      log(`delegate session=${sessionId} answer=${answer.slice(0, 400)}`);
    }
    if (typeof script.say === "string") {
      if (delayMs > 0) await sleepUnlessCancelled(delayMs);
      if (cancelled) throw new Error("cancelled");
      sendUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: script.say } });
      reply(id, { stopReason: "end-turn" });
      log(`respond id=${id} session=${sessionId} relayed=${relayed} say=${JSON.stringify(script.say)}`);
      return;
    }
    if (typeof script.body === "string") {
      await runBodyScript();
      if (cancelled) throw new Error("cancelled");
      reply(id, { stopReason: "end-turn" });
      log(`respond id=${id} session=${sessionId} stopReason=end-turn`);
      return;
    }
    if (script.toolCall) {
      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: `tool-${id}`,
        title: "e2e fake tool",
        kind: "execute",
        status: "pending",
      });
      await sleepUnlessCancelled(Math.min(interval, 50));
      if (cancelled) throw new Error("cancelled");
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: `tool-${id}`,
        status: "completed",
      });
    }
    let index = 0;
    for (; index < preChunks; index += 1) {
      await emit(index + 1);
      await sleepUnlessCancelled(interval);
    }
    for (let tool = 0; tool < tools; tool += 1) {
      if (cancelled) throw new Error("cancelled");
      const toolCallId = `tool-${id}-${tool}`;
      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title: `e2e tool ${tool}`,
        kind: "execute",
        status: "pending",
      });
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
      });
      if (tool % 200 === 0) log(`tools session=${sessionId} done=${tool}`);
      if (toolsInterval > 0) await sleepUnlessCancelled(toolsInterval);
    }
    if (cancelled) throw new Error("cancelled");
    if (delayMs > 0) {
      log(`delay session=${sessionId} ms=${delayMs}`);
      await sleepUnlessCancelled(delayMs);
    }
    for (; index < total; index += 1) {
      if (cancelled) break;
      await emit(index + 1);
      log(`chunk session=${sessionId} n=${index + 1}`);
      if (index < total - 1) await sleepUnlessCancelled(interval);
    }
    if (cancelled) throw new Error("cancelled");
    reply(id, { stopReason: "end-turn" });
    log(`respond id=${id} session=${sessionId} stopReason=end-turn`);
  } catch (error) {
    if (cancelled && script.lateAfterCancel) {
      // A misbehaving adapter keeps writing until its prompt handler exits.
      await sleep(380);
      notify(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD-CANCEL-CHUNK" } });
      log("late chunk " + marker);
      if (script.neverAck) return;
      await sleep(850);
      log("cancel ack " + marker);
    }
    reply(id, { stopReason: "cancelled" });
    log(`respond id=${id} session=${sessionId} stopReason=cancelled`);
  } finally {
    inFlight.delete(sessionId);
  }
}

async function handle(message) {
  const { id, method, params = {} } = message;
  log(`rpc ${method}${id === undefined ? "" : ` id=${id}`}`);
  if (method === undefined && typeof id === "string" && (id.startsWith("s29-") || id.startsWith("s56-"))) {
    const respond = fixtureReplies.get(id);
    if (respond) { fixtureReplies.delete(id); respond(message.result); }
    else log("unexpected duplicate notice response " + id);
    return;
  }
  switch (method) {
    case "initialize":
      if (LOG_PATH && existsSync(LOG_PATH + ".cold")) {
        log("cold handshake started");
        await sleep(4000);
        log("cold handshake ready");
      }
      reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: false },
          ...(testFolderAccess ? {sessionCapabilities:{additionalDirectories:true}} : {}),
          mcpCapabilities: { http: true },
        },
        authMethods: [],
      });
      return;
    case "authenticate":
      fail(id, -32601, "method not supported");
      return;
    case "session/new":
      sessionCounter += 1;
      launchCwds.set("fake-session-" + sessionCounter, params.cwd);
      if (testFolderAccess) {
        const folders = params.additionalDirectories ?? [];
        const expected = path.join(path.dirname(LOG_PATH), "access-local", "artwork");
        folderReceipt = !folders.length ? "none" :
          folders.length===1 && path.resolve(folders[0])===expected ? "artwork" : "unexpected";
      }
      if (testToolRetry) {
        const attached = params.mcpServers?.some(s => s.name === "marionette-tools");
        log("S41 connect " + (attached ? "tools" : params.mcpServers?.length ? "other" : "empty"));
        if (params.mcpServers?.length && LOG_PATH && existsSync(LOG_PATH + ".reject-tools")) {
          // Some adapters return a localized message and echo sensitive parameters.
          fail(id, -32602, "连接参数格式无效 TEST_ONLY_PRIVATE_ECHO");
          return;
        }
      }
      for (const server of Array.isArray(params.mcpServers) ? params.mcpServers : []) {
        if (server.name === "marionette-tools") hostTools.set(`fake-session-${sessionCounter}`, server);
      }
      if (/[\\/]\.marionette[\\/]?$/i.test(params.cwd)) {
        // Multiple employees can be bootstrapping concurrently in the same test log.
        staffTrace = " staffSession=" + encodeURIComponent(process.env.MARIONETTE_SESSION_ID ?? "");
        log("staff session handshake");
        await sleep(380);
      }
      reply(id, {
        sessionId: `fake-session-${sessionCounter}`,
        configOptions: partialConfig ? [
          selectOption("mode","workspace-write",["read-only","workspace-write","danger-full-access"]),
          selectOption("agent","standard",["standard","minimal"]),
          selectOption("model","first",["first","second"]),
          sampleEffort("high"),
        ] : [],
        ...(/[\\/]\.marionette[\\/]?$/i.test(params.cwd) || (LOG_PATH && existsSync(LOG_PATH+".staff-plan")) ? { modes: {
          availableModes: [{id: "default", name: "Default"}, {id: "plan", name: "Plan"}],
          currentModeId: "default",
        } } : {}),
      });
      return;
    case "session/load":
      fail(id, -32601, "method not supported");
      return;
    case "session/prompt":
      await runPrompt(id, params);
      return;
    case "session/cancel": {
      reply(id, {});
      inFlight.get(params.sessionId)?.cancel();
      return;
    }
    case "session/set_mode":
      if (params.modeId === "plan") planSessions.add(params.sessionId);
      log("mode selected=" + params.modeId);
      reply(id, {});
      return;
    case "session/set_config_option":
      if (partialConfig) {
        const { configId, value } = params;
        log("S40 patch " + configId + "=" + value);
        if (configId !== "effort") reply(id, {});
        else if (value === "low") reply(id, {configOptions:[sampleEffort(value)]});
        else reply(id, {configOptions:[
          sampleEffort(value),
          value === "high" ? selectOption("model","first",["first"]) : selectOption("model","",[]),
        ]});
        return;
      }
      if (params.value === "plan") {
        planSessions.add(params.sessionId);
        log("mode selected=plan");
      }
      reply(id, {});
      return;
    default:
      // Notifications (no id) expect no reply; anything else is unknown.
      if (id !== undefined) fail(id, -32601, `method not supported: ${method}`);
  }
}

const lines = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  lines.push(chunk);
  const joined = lines.join("");
  const parts = joined.split("\n");
  lines.length = 0;
  lines.push(parts.pop() ?? "");
  for (const part of parts) {
    const line = part.trim();
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    void handle(message);
  }
});
process.stdin.on("end", () => {
  log("stdin closed; exiting");
  process.exit(0);
});
log("fake agent started");
