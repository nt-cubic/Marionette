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
// The reply text is deterministic so a scenario can assert on it exactly:
//
//   [<marker>] 1 2 … N END
//
// Set FAKE_ACP_LOG to append a timing log (one line per notable step).
import { appendFileSync } from "node:fs";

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

let sessionCounter = 0;
/** sessionId -> { cancel(): void } for the prompt currently in flight. */
const inFlight = new Map();

async function runPrompt(id, params) {
  const sessionId = params.sessionId;
  const script = readDirective(params.prompt);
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

  try {
    if (num(script.startDelayMs, 0) > 0) {
      await sleepUnlessCancelled(num(script.startDelayMs, 0));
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
          mcpCapabilities: {},
        },
        authMethods: [],
      });
      return;
    case "authenticate":
      fail(id, -32601, "method not supported");
      return;
    case "session/new":
      sessionCounter += 1;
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
