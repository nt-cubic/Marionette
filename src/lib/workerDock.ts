/**
 * The workers dock: every subagent this dialog has running right now, one
 * fixed-height line each, above the composer (2026-12-16).
 *
 * A card in the transcript belongs to the moment the worker was sent out and
 * scrolls away with it, so it cannot also be the live view. The card is the
 * record; the dock is the live view. Pure data: no React, no i18n.
 */
import type { BackgroundTaskRow } from "./backgroundTasks";
import { observeSubagent, isSubagentObservationActive, type SubagentObservationState } from "./subagentObservation";
import { listLiveSubagents } from "./liveSubagents";
import type { ChiefTask } from "./api";
import type { SessionEvent } from "./types";

export type WorkerDockRow = {
  key: string;
  /** agent: sent by the agent (task ledger); delegate: sent with @; native: the agent's own subagent tool. */
  kind: "agent" | "delegate" | "native";
  agentId: string | null;
  title: string;
  /** What it is doing, one line; null = nothing reported yet. */
  action: string | null;
  state: SubagentObservationState;
  startedAtMs: number;
  /** Conversation to open; native subagents have none. */
  workerSessionId: string | null;
  /** Ledger id, for stopping a task the agent sent out. */
  taskId: string | null;
  /** Tool card to jump to (native only): toolCallId or createdAt. */
  toolKey: string | null;
};

/** `42s`, `3m`, `2h` — a one-glance age. */
export function shortAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

function oneLine(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** Tool title plus the file name, unless the title already says it. */
function actionText(title: string | null, path: string | null): string | null {
  const name = path?.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const head = oneLine(title);
  if (!head) return name || null;
  return name && !head.includes(name) ? `${head} ${name}` : head;
}

export function buildWorkerDock(input: {
  sessionId: string;
  /** This dialog's events followed by its workers' own events. */
  allEvents: readonly SessionEvent[];
  /** Ledger rows (agent-sent tasks), any parent. */
  tasks?: Iterable<ChiefTask>;
  /** App-wide background rows; only this dialog's @ workers are used. */
  background?: readonly BackgroundTaskRow[];
  /** False when the agent's process is gone: its own subagents went with it. */
  processAlive?: boolean;
}): WorkerDockRow[] {
  const { sessionId, allEvents } = input;
  const rows: WorkerDockRow[] = [];
  const started = new Map<string, Extract<SessionEvent, { type: "subtask_started" }>>();
  const settled = new Set<string>();
  for (const event of allEvents) {
    if (event.sessionId !== sessionId) continue;
    if (event.type === "subtask_started") started.set(event.childSessionId, event);
    else if (event.type === "subtask_result") settled.add(event.childSessionId);
  }

  for (const task of input.tasks ?? []) {
    if (task.staffId || task.chiefSessionId !== sessionId) continue;
    const workerSessionId = task.workerSessionId ?? null;
    if (workerSessionId && settled.has(workerSessionId)) continue;
    const seen = observeSubagent({
      events: workerSessionId ? allEvents : [],
      sessionId: workerSessionId,
      lifecycle: { status: task.status, waitingReason: task.waitingReason ?? null },
    });
    if (!isSubagentObservationActive(seen.state)) continue;
    rows.push({
      key: `agent:${task.taskId}`,
      kind: "agent",
      agentId: task.agentId,
      title: oneLine(task.title) || oneLine(task.goal),
      action:
        actionText(seen.card.actionTitle, seen.card.actionPath) || oneLine(task.lastSummary) || null,
      state: seen.state,
      startedAtMs: task.createdAt,
      workerSessionId,
      taskId: task.taskId,
      toolKey: null,
    });
  }

  for (const row of input.background ?? []) {
    if (row.sessionId !== sessionId) continue;
    if (row.kind === "delegate") {
      const childId = row.key.slice("delegate:".length);
      if (settled.has(childId)) continue;
      const seen = observeSubagent({ events: allEvents, sessionId: childId, lifecycle: { status: null } });
      const event = started.get(childId);
      rows.push({
        key: row.key,
        kind: "delegate",
        agentId: event?.agentId ?? row.agentId ?? null,
        title: oneLine(event?.taskTitle) || oneLine(event?.prompt) || oneLine(row.detail) || row.title,
        action: actionText(seen.card.actionTitle, seen.card.actionPath),
        state: seen.state,
        startedAtMs: row.startedAtMs,
        workerSessionId: childId,
        taskId: null,
        toolKey: null,
      });
    }
  }

  // Native subagents are read from the dialog itself. The background rows
  // carry them too, but refresh on a timer: seconds late at both ends.
  for (const live of listLiveSubagents(allEvents, sessionId, { processAlive: input.processAlive })) {
    const title = oneLine(live.title);
    const detail = oneLine(live.detail);
    rows.push({
      key: `native:${live.key}`,
      kind: "native",
      agentId: null,
      title,
      // Some agents put their raw JSON arguments here: not something to read.
      action: detail && detail !== title && !/^[[{]/.test(detail) ? detail : null,
      state: "running",
      startedAtMs: live.startedAtMs,
      workerSessionId: null,
      taskId: null,
      toolKey: live.key,
    });
  }

  // Oldest first and never re-sorted by activity: a line keeps its place.
  return rows.sort((a, b) => a.startedAtMs - b.startedAtMs || (a.key < b.key ? -1 : 1));
}
