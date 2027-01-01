import { checkpointComposerBeforeClose } from "./composerBuffer";
import { isDelegatedWorkerSession } from "./sessionGroups";
import { beginSessionTransition } from "./sessionTransition";
import type { Project, Session } from "./types";

export function projectFolderPath(value: string): string {
  // Explorer's Copy as path wraps a single folder in double quotes.
  const path = value.trim();
  return path.length > 1 && path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

export function upsertProject(projects: Project[], opened: Project) {
  return projects.some(project => project.id === opened.id)
    ? projects.map(project => project.id === opened.id ? opened : project)
    : [...projects, opened];
}

/** Reopen the last top-level conversation, preferring the current tab.
 * Disk snapshots never replace a live row (status, approvals, or model). */
export function mergeProjectSessions(current: Session[], loaded: Session[], projectId: string) {
  const known = new Set(current.map(row => row.id));
  const additions = loaded.filter(row => row.projectId === projectId && !known.has(row.id));
  return additions.length ? [...additions, ...current] : current;
}

export function recentProjectSession(sessions: Session[], projectId: string, currentId: string) {
  let recent: Session | undefined;
  const time = (value: string) => Number(value) || Date.parse(value) || 0;
  for (const row of sessions) {
    if (row.projectId !== projectId || isDelegatedWorkerSession(row)) continue;
    if (row.id === currentId) return row;
    if (row.presentation?.state === "archived" || row.presentation?.state === "snoozed") continue;
    if (!recent || time(row.lastActiveAt) > time(recent.lastActiveAt)) recent = row;
  }
  return recent;
}

type Block = "project.inUse" | "project.pending" | "project.detached" | "project.unfinished";
type Failure = Block | "project.unsaved" | "project.removeFailed" | "project.reviewChanged" | "project.reviewUnavailable";
type Removal = { ok: true; ids: Set<string> } | { ok: false; reason: Failure; error?: unknown };

const removing = new Set<string>();
export const projectIsClosing = (id: string) => removing.has(id);

/** This operation owns only a project registration. No session deletion API
 * belongs here. Keep tabs open until drafts, transcripts and registration agree. */
export async function removeProjectRegistration(projectId: string, env: {
  sessions: () => Session[];
  block: (session: Session) => Block | undefined;
  flush: (id: string) => Promise<boolean>;
  unregister: (projectId: string) => Promise<void>;
}): Promise<Removal> {
  if (removing.has(projectId)) return { ok: false, reason: "project.inUse" };
  removing.add(projectId);
  const unlock: Array<() => void> = [];
  const members = () => env.sessions().filter(session => session.projectId === projectId);
  try {
    const rows = members();
    const ids = new Set(rows.map(session => session.id));
    const blocked = (session: Session) => session.status === "running" || session.status === "starting"
      ? "project.inUse" as const : env.block(session);
    for (const row of rows) {
      const reason = blocked(row);
      if (reason) return { ok: false, reason };
      const release = beginSessionTransition(row.id, { kind: "detach" });
      if (!release) return { ok: false, reason: "project.inUse" };
      unlock.push(release);
    }
    // A delayed write, a new worker, or a detached tab can change the answer.
    const results = await Promise.all(rows.map(row => env.flush(row.id).catch(() => false)));
    if (results.some(saved => !saved)) return { ok: false, reason: "project.unsaved" };
    const latest = members();
    if (latest.length !== ids.size) return { ok: false, reason: "project.inUse" };
    for (const row of latest) {
      if (!ids.has(row.id)) return { ok: false, reason: "project.inUse" };
      const reason = blocked(row);
      if (reason) return { ok: false, reason };
      if (!checkpointComposerBeforeClose(row.id)) return { ok: false, reason: "project.unsaved" };
    }
    await env.unregister(projectId);
    return { ok: true, ids };
  } catch (error) {
    const message = String(error);
    const reason = message.includes("project_session_busy") ? "project.inUse"
      : message.includes("project_review_changed") ? "project.reviewChanged"
      : message.includes("project_review_unavailable") ? "project.reviewUnavailable" : "project.removeFailed";
    return { ok: false, reason, error };
  } finally {
    removing.delete(projectId);
    for (const release of unlock) release();
  }
}
