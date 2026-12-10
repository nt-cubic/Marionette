import {
  closeTabs,
  focusedSessionTabIndex,
  isSurfaceTabId,
  leafCount,
  migrateFromFlat,
  openSessionIds as workspaceSessionIds,
  openTabIds,
  type SplitWorkspaceState,
} from "./splitWorkspace";
import type { Session } from "./types";

type SessionLink = Pick<Session, "id" | "parentSessionId" | "lineage">;
type TaskLink = { chiefSessionId: string; workerSessionId?: string | null };

/**
 * Close the deleted conversation and its delegated workers in every pane.
 * Workers are independent stored conversations, so this only closes tabs;
 * a fork or an unrelated session must never be treated as a worker.
 */
export function planDeletedSessionTabs(input: {
  deletedSessionId: string;
  sessions: readonly SessionLink[];
  tasks: readonly TaskLink[];
  workspace: SplitWorkspaceState;
  openSessionIds: string[];
  currentSessionId: string;
  detached: boolean;
}): {
  closedSessionIds: Set<string>;
  workspace: SplitWorkspaceState;
  currentSessionId: string;
} {
  const children = new Map<string, Set<string>>();
  const link = (parent: string | null | undefined, child: string | null | undefined) => {
    if (!parent || !child || parent === child) return;
    const ids = children.get(parent) ?? new Set<string>();
    ids.add(child);
    children.set(parent, ids);
  };
  for (const session of input.sessions) {
    link(session.parentSessionId, session.id);
    if (session.lineage?.relationship === "subagent") {
      link(session.lineage.parentSessionId, session.id);
    }
  }
  for (const task of input.tasks) link(task.chiefSessionId, task.workerSessionId);

  const closedSessionIds = new Set([input.deletedSessionId]);
  const pending = [input.deletedSessionId];
  for (let i = 0; i < pending.length; i += 1) {
    for (const child of children.get(pending[i]!) ?? []) {
      if (closedSessionIds.has(child)) continue;
      closedSessionIds.add(child);
      pending.push(child);
    }
  }

  // A split or a surface tab makes the tree authoritative. In flat mode it
  // may lag the current render, so start from the current flat list instead.
  const treeIsAuthoritative =
    !input.detached &&
    (leafCount(input.workspace) > 1 || openTabIds(input.workspace).some(isSurfaceTabId));
  const base = treeIsAuthoritative
    ? input.workspace
    : migrateFromFlat(input.openSessionIds, input.currentSessionId);
  const workspace = closeTabs(base, [...closedSessionIds]).state;
  const remaining = workspaceSessionIds(workspace);
  const currentSessionId = closedSessionIds.has(input.currentSessionId)
    ? focusedSessionTabIndex(workspace) || remaining[remaining.length - 1] || ""
    : input.currentSessionId;
  return { closedSessionIds, workspace, currentSessionId };
}
