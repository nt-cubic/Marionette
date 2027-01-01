import { RECENT_WORKER_MS, type BackgroundTaskRow, type BackgroundTaskState } from "./backgroundTasks";
import type { SessionEvent } from "./types";

const kinds = new Set(["delegate", "delegate_queued", "agent-delegate", "subagent"]);
const workerStatePriority: Record<BackgroundTaskState, number> = {
  attention: 0,
  running: 1,
  queued: 2,
  failed: 3,
  done: 4,
  stopped: 4,
};

export function isWorking(state: BackgroundTaskState) {
  return state === "attention" || state === "running" || state === "queued";
}

/** Background rows point to different navigation targets. Group by the owner
 * of the work, never by the focused pane or a human-readable task title. */
export function sessionWorkers(rows: readonly BackgroundTaskRow[], sessionId: string, events: readonly SessionEvent[] = [], now = Date.now()) {
  const items = new Map<string, BackgroundTaskRow>();
  const children = new Set<string>();
  for (const row of rows) {
    if (row.parentId !== sessionId || !kinds.has(row.kind)) continue;
    const key = row.workerId ?? row.key;
    if (row.workerId) children.add(row.workerId);
    // The ledger carries waiting and terminal states that a live mirror lacks.
    const previous = items.get(key);
    if (!previous || (row.kind === "agent-delegate" && (previous.kind !== "agent-delegate"
      || (row.updatedAtMs ?? 0) > (previous.updatedAtMs ?? 0)))) items.set(key, row);
  }
  // A result can beat the next ledger poll. Never reconstruct a live job
  // from a persisted start event. Only consult the visible round's tail.
  if (events.length) {
    for (let i = events.length - 1; i >= Math.max(0, events.length - 160); i--) {
      const event = events[i]!;
      if (event.sessionId !== sessionId) continue;
      if (event.type === "user_message") break;
      if (event.type !== "subtask_result") continue;
      const current = items.get(event.childSessionId);
      if (current && current.taskId !== event.taskId) continue;
      if (current && !isWorking(current.state)) continue;
      const finishedAt = Date.parse(event.createdAt);
      // A manual worker disappears from the live map before the result is
      // rendered. Keep its failure dismissible, using the ledger's time window.
      if (!current && (!Number.isFinite(finishedAt) || finishedAt > now || now - finishedAt > RECENT_WORKER_MS)) continue;
      children.add(event.childSessionId);
      const state = event.status === "done" ? "done" : event.status === "cancelled" ? "stopped" : "failed";
      items.set(event.childSessionId, {
        ...current, key: current?.key ?? "result:" + event.childSessionId, parentId: sessionId,
        sessionId: event.childSessionId, workerId: event.childSessionId,
        kind: current?.kind ?? (event.taskId ? "agent-delegate" : "delegate"),
        taskId: event.taskId ?? current?.taskId, state,
        title: current?.title ?? event.agentId, detail: event.error || event.summary,
        updatedAtMs: Number.isFinite(finishedAt) ? finishedAt : current?.updatedAtMs,
        startedAtMs: current?.startedAtMs ?? finishedAt,
      });
    }
  }
  return [...items.values()].filter(row =>
    row.kind !== "subagent" || !children.has(row.key.slice(("subagent:" + sessionId + ":").length))
  ).sort((a, b) => workerStatePriority[a.state] - workerStatePriority[b.state]
    || a.startedAtMs - b.startedAtMs || a.key.localeCompare(b.key));
}

export function stopTarget(row: BackgroundTaskRow) {
  if (!isWorking(row.state)) return null;
  if (row.kind === "agent-delegate" && row.taskId) return { type: "ledger", id: row.taskId } as const;
  if ((row.kind === "delegate" || row.kind === "delegate_queued") && row.workerId) {
    return { type: "manual", id: row.workerId } as const;
  }
  return null;
}

/** A click is a request to stop one known worker, not the occupant of row N. */
export function validStop(previous: BackgroundTaskRow, live: readonly BackgroundTaskRow[]) {
  const row = live.find(item => item.key === previous.key && item.parentId === previous.parentId
    && item.sessionId === previous.sessionId
    && item.taskId === previous.taskId && item.workerId === previous.workerId && item.kind === previous.kind);
  return row ? stopTarget(row) : null;
}
