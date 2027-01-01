import type { Session } from "./types";

export type ShelfActivity = "waiting" | "error" | "running" | "done";

// ACP "waiting" also means a connected agent is idle after a successful turn.
// Only actual questions or approvals should compete for the user's attention.
export function shelfActivity(
  row: Pick<Session, "status">, needsReply: boolean, unread: boolean,
): ShelfActivity | null {
  if (needsReply) return "waiting";
  if (row.status === "error") return "error";
  if (row.status === "starting" || row.status === "running") return "running";
  return unread ? "done" : null;
}

const priority: Record<ShelfActivity, number> = { waiting: 4, error: 3, running: 2, done: 1 };

export function urgentActivity(a: ShelfActivity | null, b: ShelfActivity | null): ShelfActivity | null {
  return a && (!b || priority[a] >= priority[b]) ? a : b;
}
