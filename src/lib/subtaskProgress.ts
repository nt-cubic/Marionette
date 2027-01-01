import type { ChiefTask } from "./api";
import { DELEGATED_TASK_STATE_LABEL, projectDelegatedTask, type DelegatedTaskState } from "./backgroundTasks";
import type { useT } from "./i18n";
import type { SessionEvent } from "./types";

type Started = Extract<SessionEvent, { type: "subtask_started" }>;
type Ended = Extract<SessionEvent, { type: "subtask_result" }>;
type Worker = Pick<ChiefTask, "status" | "waitingReason" | "retryAt" | "updatedAt">;

export function workerState(task?: Worker) {
  return task ? projectDelegatedTask({
    status: task.status, waitingReason: task.waitingReason,
    retryAt: task.retryAt, lastEventAt: task.updatedAt,
  }) : undefined;
}

/** One summary per overlapping group in the parent's loaded history. Result
 * events are authoritative. A truncated page can start with an orphan result,
 * which must not be counted as a new task in an unrelated group. */
export function indexSubtasks(
  events: readonly SessionEvent[],
  tasks: ReadonlyMap<string, Worker> | undefined,
  t: ReturnType<typeof useT>,
) {
  const starts = new Map<string, Started>();
  const summaries = new Map<SessionEvent, string>();
  const pending = new Map<string, Started>();
  const results = new Map<string, Ended>();
  let anchor: Started | Ended | null = null;
  function flush() {
    if (anchor && pending.size + results.size > 1) {
      let done = 0, failed = 0, cancelled = 0;
      const active: { state: DelegatedTaskState; title: string }[] = [];
      for (const result of results.values()) {
        if (result.status === "done") done++;
        else if (result.status === "cancelled") cancelled++;
        else failed++;
      }
      for (const start of pending.values()) {
        const state = workerState(start.taskId ? tasks?.get(start.taskId) : undefined)?.state ?? "running";
        if (state === "completed") done++;
        else if (state === "failed") failed++;
        else if (state === "cancelled") cancelled++;
        else active.push({ state, title: start.taskTitle?.trim() || start.agentLabel || start.agentId });
      }
      const focus = active.find(a => a.state === "waiting_user") ?? active[0];
      const parts = [t("workbench.workersDone", { count: done, total: pending.size + results.size })];
      if (failed) parts.push(t("workbench.workersFailed", { count: failed }));
      if (cancelled) parts.push(t("workbench.workersCancelled", { count: cancelled }));
      if (focus) parts.push(t(DELEGATED_TASK_STATE_LABEL[focus.state]) + " " + focus.title);
      summaries.set(anchor, parts.join(" · "));
    }
    results.clear();
    anchor = null;
  }
  for (const event of events) {
    if (event.type === "subtask_started") {
      if (pending.size === 0) flush();
      starts.set(event.childSessionId, event);
      pending.set(event.childSessionId, event);
      anchor = event;
    } else if (event.type === "subtask_result" && pending.delete(event.childSessionId)) {
      results.set(event.childSessionId, event);
      anchor = event;
    }
  }
  flush();
  return { starts, summaries };
}
