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
import { appendFileSync } from "node:fs";
import { RICH_REPLY, THOUGHT_TEXT, TOOL_STEPS } from "./stream-bench-fixture.mjs";

const LOG_PATH = process.env.FAKE_ACP_LOG ?? "";
const log = (line) => {
  if (!LOG_PATH) return;
  const stamp = new Date().toISOString();
  try {
    appendFileSync(LOG_PATH, `${stamp} ${line}\n`);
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

const DIRECTIVE = /#e2e\s+(\{[^\n]*\})/;

function readDirective(prompt) {
  const blocks = Array.isArray(prompt) ? prompt : [];
  for (const block of blocks) {
    const text = block && typeof block.text === "string" ? block.text : "";
    const match = DIRECTIVE.exec(text);
    if (match) {
      try {
        const parsed = JSON.parse(match[1]);
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
        /* fall through: malformed directive behaves like no directive */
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

async function runPrompt(id, params) {
  const sessionId = params.sessionId;
  // A relayed round quotes the other dialog's prompt, directive included.
  const relayed = isRelayed(params.prompt);
  let script = relayed
    ? (relayScripts.get(sessionId)?.shift() ?? { say: "no relay script left" })
    : readDirective(params.prompt);
  if (Array.isArray(script.relay)) relayScripts.set(sessionId, script.relay);
  if (Object.keys(script).length === 0 && wakeScripts.has(sessionId)) {
    script = wakeScripts.get(sessionId);
    wakeScripts.delete(sessionId);
  }
  if (script.wake) wakeScripts.set(sessionId, script.wake);
  const marker = typeof script.marker === "string" ? script.marker : "E2E";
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
    reply(id, { stopReason: "cancelled" });
    log(`respond id=${id} session=${sessionId} stopReason=cancelled`);
  } finally {
    inFlight.delete(sessionId);
  }
}

async function handle(message) {
  const { id, method, params = {} } = message;
  log(`rpc ${method}${id === undefined ? "" : ` id=${id}`}`);
  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: false },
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
      for (const server of Array.isArray(params.mcpServers) ? params.mcpServers : []) {
        if (server.name === "marionette-tools") hostTools.set(`fake-session-${sessionCounter}`, server);
      }
      reply(id, {
        sessionId: `fake-session-${sessionCounter}`,
        configOptions: [],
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
    case "session/set_config_option":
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
