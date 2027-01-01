import assert from "node:assert/strict";
import { buildBackgroundTaskRows, RECENT_WORKER_MS } from "../src/lib/backgroundTasks.ts";
import { sessionWorkers, stopTarget, validStop } from "../src/lib/sessionWorkers.ts";
import type { SessionEvent } from "../src/lib/types.ts";

const now = Date.now();
const manual = { parentId: "left", agentId: "opencode", agentLabel: "OpenCode", prompt: "check", startedAt: now, finished: false };
const job = { taskId: "ticket", parentSessionId: "left", workerSessionId: "worker", agentId: "codex",
  title: "Check types", status: "running" as const, startedAtMs: now, updatedAtMs: now };
const waitingJob = { ...job, taskId: "waiting-ticket", workerSessionId: "waiting-worker", status: "waiting_user" as const };
const tasks = buildBackgroundTaskRows({
  delegateMeta: new Map([["worker", manual], ["manual", manual], ["other", { ...manual, parentId: "right" }]]),
  delegateQueue: new Map([["left", [{ ...manual, projectId: "x", ticket: "q-1" }]]]),
  liveSubagents: [
    { sessionId: "left", key: "worker", title: "duplicate", startedAtMs: now },
    { sessionId: "left", key: "native", title: "native", startedAtMs: now },
  ],
  terminals: [{ sessionId: "left", command: "echo", terminalId: "t", running: true, startedAtMs: now }],
  queuedSends: new Map([["left", 2]]), queuedSendLabels: new Map(), sessionLabels: new Map(),
  agentDelegates: [job, waitingJob, { ...job, taskId: "old", workerSessionId: "old", status: "completed", updatedAtMs: now - RECENT_WORKER_MS - 2000 }],
  currentSessionId: "right", permissionSessionId: "left",
});
const left = sessionWorkers(tasks, "left");
assert.equal(left.length, 5);
assert.equal(left[0]?.state, "attention", "waiting tasks sort before running work");
assert.deepEqual(sessionWorkers(tasks, "right").map(r => r.workerId), ["other"]);
assert.equal(sessionWorkers(tasks, "idle").length, 0);
const ledger = left.find(r => r.workerId === "worker")!;
const queued = left.find(r => r.kind === "delegate_queued")!;
assert.deepEqual(stopTarget(ledger), { type: "ledger", id: "ticket" });
assert.deepEqual(stopTarget(queued), { type: "manual", id: "q-1" });
assert.deepEqual(stopTarget(left.find(r => r.workerId === "manual")!), { type: "manual", id: "manual" });
assert.equal(stopTarget(left.find(r => r.kind === "subagent")!), null);
for (const change of [{ workerId: "other" }, { parentId: "right" }, { sessionId: "other" }, { taskId: "new" }, { state: "done" as const }]) {
  assert.equal(validStop(ledger, [{ ...ledger, ...change }]), null);
}
assert.equal(validStop(queued, []), null);
assert.equal(left.filter(row => row.workerId === "worker").length, 1, "manual and ledger mirrors for one child render once");
const result: SessionEvent = {
  type: "subtask_result", status: "timeout", childSessionId: "worker", taskId: "ticket",
  agentId: "codex", sessionId: "left", summary: "timeout", createdAt: new Date(now).toISOString(),
};
assert.equal(sessionWorkers(tasks, "left", [result], now).at(-1)?.state, "failed");
assert.equal(sessionWorkers([ledger], "left", [{ ...result, taskId: "earlier" }], now)[0]?.state, "running");
assert.equal(sessionWorkers([ledger], "left", [result, { ...result, status: "done" }], now)[0]?.state, "done");
const lastManual = { ...result, childSessionId: "manual", taskId: undefined };
assert.equal(sessionWorkers([], "left", [lastManual], now)[0]?.state, "failed");
assert.equal(sessionWorkers([], "left", [lastManual], now + RECENT_WORKER_MS + 1).length, 0);
assert.equal(sessionWorkers([], "left", [lastManual, { type: "user_message", sessionId: "left" } as SessionEvent], now).length, 0);
assert.equal(sessionWorkers([], "right", [lastManual], now).length, 0);
assert.equal(stopTarget(sessionWorkers([], "left", [{ ...lastManual, status: "cancelled" }], now)[0]!), null);
console.log("Session workers: scope, deduplication, cancellation and terminal races passed.");
