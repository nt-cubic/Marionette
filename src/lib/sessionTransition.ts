import { useSyncExternalStore } from "react";

/** Serialize only transitions which replace the underlying Agent process.
 * A tab can unmount mid-switch. Keep the owner outside the editor. */
type Operation = { kind: "model" } | { kind: "agent"; label: string } | { kind: "edit" } | { kind: "review" } | { kind: "detach" } | { kind: "delete" };
const active = new Map<string, Operation>();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function publish() {
  listeners.forEach(fn => fn());
}
export function sessionTransition(id: string) {
  return active.get(id);
}
export function useSessionTransition(id: string) {
  return useSyncExternalStore(subscribe, () => sessionTransition(id));
}

export function beginSessionTransition(id: string, operation: Operation) {
  if (!id || active.has(id)) return null;
  active.set(id, operation);
  publish();
  return () => {
    if (active.get(id) !== operation) return;
    active.delete(id);
    publish();
  };
}

/** These host-generated turn failures are followed by process/ended, which
 * owns the one visible recovery message. Unrelated provider errors stay visible. */
export function isProcessStreamFailure(data: unknown): boolean {
  const failure = data as { stopReason?: unknown; source?: unknown; reason?: unknown } | null;
  return failure?.stopReason === "error" &&
    (failure.source === "stdout-eof" || failure.reason === "stdin-closed");
}

/** A stopped notification is an acknowledgement of stop(), not a request to
 * stop again. It can arrive after the next process has already started. */
export function processExitAction(
  method: "process/stopped" | "process/ended",
  data: unknown,
  currentAgent: string | undefined,
  replacing: boolean,
): "ignore" | "release" | "stop" {
  const source = (data as { agentId?: unknown } | null)?.agentId;
  if (currentAgent && typeof source === "string" && source && source !== currentAgent) return "ignore";
  if (method === "process/stopped") return replacing ? "ignore" : "release";
  return "stop";
}
