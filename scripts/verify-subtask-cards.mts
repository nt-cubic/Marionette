/**
 * Subagent cards in the transcript: fixed height while the worker runs, one
 * card per parallel subagent as it starts, result text and counts kept apart.
 * (The running-subagent strip above the composer was removed 2026-12-18; the
 * right rail's task list is the one live view.)
 *
 * Run: npx tsx scripts/verify-subtask-cards.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ChiefTask } from "../src/lib/api.ts";
import type { BackgroundTaskRow } from "../src/lib/backgroundTasks.ts";
import type { SessionEvent } from "../src/lib/types.ts";
import { applyAcpPartToEvents, extractAcpUpdateText } from "../src/lib/acpTranscript.ts";
import { readWorkerResult } from "../src/lib/workerResult.ts";
import { parseTranscriptEvents } from "../src/lib/transcript.ts";
import { shortAge } from "../src/lib/shortAge.ts";
import { listLiveSubagents } from "../src/lib/liveSubagents.ts";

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

console.log("subagent cards");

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
  const session = readFileSync(new URL("../src/components/SessionView.tsx", import.meta.url), "utf8");
  assert.ok(!session.includes("WorkerDock"), "no running-subagent strip above the composer");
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
  // The right rail lists them from the same fold.
  assert.equal(listLiveSubagents(rail, "p", { processAlive: true }).length, 3);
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
