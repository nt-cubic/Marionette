import type { AcpDeliveryIssue } from "../app/acp/acpInbox";
import type { Session, SessionEvent } from "./types";

/** A stale process alone cannot tell us if a reply was complete. Only call
 * attention to an open tail from a turn that was actually marked running. */
export function interruptedReply(
  session: Pick<Session, "id" | "status" | "recoveredRunning"> | undefined,
  last: SessionEvent | undefined,
) {
  if (!session?.recoveredRunning || session.status !== "exited" || last?.sessionId !== session.id) return false;
  if (last.type === "assistant_message") return last.endedAt == null && last.durationMs == null;
  if (last.type === "thought") return last.endedAt == null;
  return last.type === "user_message";
}

type Issue = AcpDeliveryIssue | { sessionId: string; kind: "save-failed" | "interrupted" };
type Kind = Issue["kind"];
export type DeliveryRetry = (sessionId: string, kind: Exclude<AcpDeliveryIssue["kind"], "gap">) => boolean;
type Notice = { issue: Issue; retrying: boolean };
// The handler cannot resume until its history and replay dependencies recover.
const priority: Kind[] = ["history-failed", "replay-failed", "handler-failed", "publish-failed", "save-failed", "gap", "interrupted"];

/**
 * One store per window. An error in a background conversation must never
 * replace a notice (or bind its retry button) in the currently visible one.
 */
export function createDeliveryIssues() {
  const failures = new Map<string, Map<Kind, Notice>>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(fn => fn());
  function remove(sessionId: string, kind: Kind) {
    const issues = failures.get(sessionId);
    if (!issues?.delete(kind)) return;
    if (!issues.size) failures.delete(sessionId);
    notify();
  }
  function current(sessionId: string) {
    const issues = failures.get(sessionId);
    if (issues) for (const kind of priority) {
      const notice = issues.get(kind);
      if (notice) return notice;
    }
    return null;
  }
  function report(issue: Issue) {
    const { sessionId, kind } = issue;
    const issues = failures.get(sessionId) ?? new Map<Kind, Notice>();
    issues.set(kind, { issue, retrying: false });
    failures.set(sessionId, issues);
    notify();
  }
  return {
    current,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    report,
    saveResult(sessionId: string, saved: boolean) {
      if (saved) remove(sessionId, "save-failed");
      else if (!failures.get(sessionId)?.has("save-failed")) report({ sessionId, kind: "save-failed" });
    },
    recovered: remove,
    acknowledge(notice: Notice) {
      const { sessionId, kind } = notice.issue;
      if ((kind === "gap" || kind === "interrupted") && current(sessionId) === notice) remove(sessionId, kind);
    },
    async retrySave(notice: Notice, save: (id: string) => Promise<boolean>) {
      const { sessionId, kind } = notice.issue;
      if (kind !== "save-failed" || notice.retrying || current(sessionId) !== notice) return;
      const waiting = { ...notice, retrying: true };
      failures.get(sessionId)?.set(kind, waiting);
      notify();
      let saved = false;
      try { saved = await save(sessionId); } catch { /* leave the retry available */ }
      if (failures.get(sessionId)?.get(kind) !== waiting) return;
      if (saved) remove(sessionId, kind);
      else {
        failures.get(sessionId)?.set(kind, notice);
        notify();
      }
    },
    retry(notice: Notice, retry: DeliveryRetry | null) {
      const { sessionId, kind } = notice.issue;
      if (!retry || kind === "gap" || kind === "interrupted" || kind === "save-failed" || notice.retrying || current(sessionId) !== notice) return;
      const waiting = { ...notice, retrying: true };
      failures.get(sessionId)?.set(kind, waiting);
      notify();
      // A synchronous retry may already have published a new failure or recovery.
      if (!retry(sessionId, kind) && failures.get(sessionId)?.get(kind) === waiting) {
        failures.get(sessionId)?.set(kind, notice);
        notify();
      }
    },
    forget(ids: Iterable<string>) {
      let changed = false;
      for (const id of ids) if (failures.delete(id)) changed = true;
      if (changed) notify();
    },
  };
}

export type DeliveryIssues = ReturnType<typeof createDeliveryIssues>;
