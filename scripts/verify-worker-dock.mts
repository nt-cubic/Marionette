/**
 * The workers dock: which subagents show above the composer, and that the
 * card in the transcript cannot change height while its worker runs.
 *
 * Run: npx tsx scripts/verify-worker-dock.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ChiefTask } from "../src/lib/api.ts";
import type { BackgroundTaskRow } from "../src/lib/backgroundTasks.ts";
import type { SessionEvent } from "../src/lib/types.ts";
import { applyAcpPartToEvents, extractAcpUpdateText } from "../src/lib/acpTranscript.ts";
import { readWorkerResult } from "../src/lib/workerResult.ts";
import { parseTranscriptEvents } from "../src/lib/transcript.ts";
import { buildWorkerDock, shortAge } from "../src/lib/workerDock.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const at = (s: number) => new Date(Date.UTC(2026, 11, 16, 0, 0, s)).toISOString();
const task = (over: Partial<ChiefTask>): ChiefTask =>
  ({
    taskId: "t1",
    requestId: "r1",
    staffId: null,
    chiefSessionId: "p",
    title: "Fix README",
    goal: "goal",
    projectId: "proj",
    workerSessionId: "w1",
    agentId: "codex",
    status: "running",
    createdAt: 1000,
    updatedAt: 1000,
    lastSummary: "ledger says",
    ...over,
  }) as ChiefTask;
const tool = (sessionId: string, title: string, s: number, path?: string): SessionEvent =>
  ({ type: "tool_call", sessionId, toolCallId: `${title}-${s}`, title, path, text: "", status: "completed", createdAt: at(s) }) as SessionEvent;
const thought = (sessionId: string, text: string, s: number): SessionEvent =>
  ({ type: "thought", sessionId, text, createdAt: at(s) }) as SessionEvent;
const bg = (over: Partial<BackgroundTaskRow>): BackgroundTaskRow =>
  ({ key: "k", kind: "subagent", state: "running", sessionId: "p", title: "Explore", startedAtMs: 500, ...over }) as BackgroundTaskRow;

console.log("workers dock");

check("a running agent-sent task shows its latest tool, not its thoughts", () => {
  const rows = buildWorkerDock({
    sessionId: "p",
    allEvents: [tool("w1", "Read", 1, "D:\\x\\README.md"), thought("w1", "long thinking\n".repeat(20), 2)],
    tasks: [task({})],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.action, "Read README.md");
  assert.equal(rows[0]!.workerSessionId, "w1");
});
check("the file name is not repeated when the title has it", () => {
  const rows = buildWorkerDock({ sessionId: "p", allEvents: [tool("w1", "Read src/a.ts", 1, "src/a.ts")], tasks: [task({})] });
  assert.equal(rows[0]!.action, "Read src/a.ts");
});
check("without worker events the ledger's summary stands in", () => {
  assert.equal(buildWorkerDock({ sessionId: "p", allEvents: [], tasks: [task({})] })[0]!.action, "ledger says");
});
check("finished, staff and other dialogs' tasks stay out", () => {
  const rows = buildWorkerDock({
    sessionId: "p",
    allEvents: [],
    tasks: [
      task({ taskId: "a", status: "completed" }),
      task({ taskId: "b", status: "interrupted" }),
      task({ taskId: "c", staffId: "mari" }),
      task({ taskId: "d", chiefSessionId: "other" }),
    ],
  });
  assert.deepEqual(rows, []);
});
check("a result card in the dialog ends the row even if the ledger lags", () => {
  const done = { type: "subtask_result", sessionId: "p", childSessionId: "w1", agentId: "codex", status: "done", summary: "", createdAt: at(3) } as SessionEvent;
  assert.deepEqual(buildWorkerDock({ sessionId: "p", allEvents: [done], tasks: [task({})] }), []);
});
check("waiting for the user keeps the row", () => {
  assert.equal(buildWorkerDock({ sessionId: "p", allEvents: [], tasks: [task({ status: "waiting_user" })] })[0]!.state, "waiting_user");
});
check("@ workers and native subagents of this dialog join in, oldest first", () => {
  const started = { type: "subtask_started", sessionId: "p", childSessionId: "c1", agentId: "opencode", prompt: "look it up", createdAt: at(0) } as SessionEvent;
  const rows = buildWorkerDock({
    sessionId: "p",
    allEvents: [
      { ...tool("p", "Task (explore)", -1), toolName: "task", toolCallId: "call-9", status: "in_progress", input: '{"description":"explore"}' } as SessionEvent,
      { ...tool("p", "Task (explore 2)", -1), toolName: "task", toolCallId: "call-10", status: "completed" } as SessionEvent,
      started,
      tool("c1", "grep foo", 2),
    ],
    tasks: [task({ createdAt: Date.parse(at(0)) })],
    background: [
      bg({ key: "delegate:c1", kind: "delegate", startedAtMs: Date.parse(at(1)) }),
      bg({ key: "subagent:p:stale" }),
      bg({ key: "terminal:1", kind: "terminal" }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.kind), ["native", "agent", "delegate"]);
  assert.equal(rows[0]!.toolKey, "call-9");
  assert.equal(rows[0]!.action, null);
  assert.equal(rows[2]!.title, "look it up");
  assert.equal(rows[2]!.action, "grep foo");
});
check("row order does not follow activity", () => {
  const tasks = [task({}), task({ taskId: "t2", workerSessionId: "w2", createdAt: 2000 })];
  const keys = (events: SessionEvent[]) => buildWorkerDock({ sessionId: "p", allEvents: events, tasks }).map((row) => row.key);
  assert.deepEqual(keys([tool("w2", "x", 9)]), keys([tool("w1", "y", 9)]));
});
check("a reloaded card keeps the task's title", () => {
  const event = { type: "subtask_started", sessionId: "p", childSessionId: "c", agentId: "codex", prompt: "long prompt", taskTitle: "Short title", createdAt: at(0) };
  const [loaded] = parseTranscriptEvents([event]);
  assert.equal(loaded?.type === "subtask_started" ? loaded.taskTitle : null, "Short title");
});
check("ages stay short", () => {
  assert.deepEqual([shortAge(42_000), shortAge(185_000), shortAge(7_300_000)], ["42s", "3m", "2h"]);
});
check("the running card holds no live worker content, and no tool card is forced open", () => {
  const view = readFileSync(new URL("../src/components/TranscriptView.tsx", import.meta.url), "utf8");
  const from = view.indexOf('if (event.type === "subtask_started") {');
  const running = view.slice(from, view.indexOf('if (event.type === "subtask_result") {', from));
  assert.ok(from > 0 && !running.includes("observeSubagent"));
  const card = readFileSync(new URL("../src/components/SubtaskCard.tsx", import.meta.url), "utf8");
  assert.ok(card.includes("if (!result) return null;\n    const worker = observeSubagent(".replace(/\n/g, card.includes("\r\n") ? "\r\n" : "\n")));
  assert.ok(view.includes("const forceOpen = !compact && thoughtLive;"));
  const css = readFileSync(new URL("../src/components/WorkerDock.css", import.meta.url), "utf8");
  assert.match(css, /\.worker-dock__row \{[^}]*height: 26px;/);
});

check("parallel subagents each get a card when they start, not when they finish", () => {
  let rail: SessionEvent[] = [];
  const send = (update: Record<string, unknown>) => {
    const part = extractAcpUpdateText({ method: "session/update", params: { sessionId: "p", update } });
    assert.ok(part);
    rail = applyAcpPartToEvents(rail, "p", part);
  };
  for (const n of [1, 2, 3]) {
    send({
      sessionUpdate: "tool_call",
      toolCallId: `task-${n}`,
      title: `explore ${n}`,
      kind: "think",
      status: "in_progress",
      rawInput: { description: `explore ${n}`, prompt: `look at part ${n}`, subagent_type: "explore" },
      _meta: { claudeCode: { toolName: "Task" } },
    });
  }
  const cards = rail.filter((e) => e.type === "tool_call");
  assert.deepEqual(cards.map((e) => e.toolCallId), ["task-1", "task-2", "task-3"]);
  assert.equal(buildWorkerDock({ sessionId: "p", allEvents: rail, tasks: [], background: [], processAlive: true }).length, 3);
});
check("a result is the answer plus its counts, never one sentence glued to the other", () => {
  assert.deepEqual(
    readWorkerResult({
      summary: "完成，但有 22 个工具步骤失败——请核对。\n\n### 结论\n两处要改。",
      artifacts: ["工具调用 81 次（失败 22）", "src/a.ts"],
    }),
    { text: "### 结论\n两处要改。", toolCalls: 81, failedSteps: 22 },
  );
  // Saved by an older version: one space, no artifacts. Not knowing is not zero.
  assert.deepEqual(readWorkerResult({ summary: "完成，但有 2 个工具步骤失败——请核对。 好了" }), {
    text: "好了",
    toolCalls: null,
    failedSteps: 2,
  });
  assert.equal(readWorkerResult({ summary: "完成。" }).text, "");
  assert.equal(readWorkerResult({ summary: "截断的一半", finalReply: "整段回答" }).text, "整段回答");
});

console.log(`\n${passed} checks passed`);
