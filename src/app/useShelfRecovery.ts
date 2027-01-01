import { useMemo, useRef, useState } from "react";
import { CHAT_PROJECT_ID, listChatSessions, listProjects, listProjectSessions } from "../lib/api";
import { withoutGhostProjects } from "../lib/sessionGroups";
import { useT } from "../lib/i18n";
import { showToast } from "../lib/toast";
import type { Project, Session } from "../lib/types";
import { useLatestCallback } from "../lib/useLatestCallback";
import { createShelfReadFlights, readShelfCollections, shareShelfRead, shelfProjectStillCurrent, SHELF_READ_BUDGET_MS, withinShelfDeadline } from "../lib/shelfRead";

type Missing = { projects: boolean; chats: boolean; groups: Project[] };
export type ShelfRecovery = Missing & { busy: boolean; retry: () => void };

type Loaded = { projects: Project[]; sessions: Session[]; complete: boolean };

function currentFailures(
  issue: Missing | null, captured: Iterable<Project>, available: (project: Project) => boolean,
  current: ReadonlyMap<string, Project>, removed: ReadonlySet<string>,
): Missing | null {
  const groups = new Map((issue?.groups ?? []).filter(available).map(project => [project.id, project]));
  for (const project of captured) {
    if (available(project) || removed.has(project.id)) continue;
    const moved = current.get(project.id);
    if (moved && moved.rootPath !== project.rootPath) groups.set(moved.id, moved);
  }
  const next = { projects: issue?.projects ?? false, chats: issue?.chats ?? false, groups: [...groups.values()] };
  return next.projects || next.chats || next.groups.length ? next : null;
}

/** A missing shelf is not a first run. Re-read only the failed collections
 * and let the caller merge into the current workspace, preserving live rows. */
export function useShelfRecovery(restore: (value: Loaded) => void, currentSessionIds: () => ReadonlySet<string>, currentProjects: () => readonly Project[]) {
  const [issue, setIssue] = useState<Missing | null>(null);
  const [busy, setBusy] = useState(false);
  // A project can be removed while IPC reads are still in flight. Never
  // let a stale reply reinsert it or put its retry banner back on screen.
  const running = useRef<Set<string> | null>(null);
  const startupReads = useRef(new Set<Set<string>>());
  const projectFlight = useRef(shareShelfRead(() => listProjects(true)));
  const chatFlight = useRef(shareShelfRead(() => listChatSessions(true)));
  const projectIndex = async () => {
    const rows = await withinShelfDeadline(projectFlight.current, SHELF_READ_BUDGET_MS);
    return rows && Array.isArray(rows) ? withoutGhostProjects(rows) : null;
  };
  const flights = useRef(createShelfReadFlights<Project, Session>(project => listProjectSessions(project.id)));
  const sessionIndex = (groups: Project[], readChats: boolean, projects: boolean) =>
    readShelfCollections({ groups, readChats, missingCatalog: projects,
      project: group => flights.current.read(group), chats: chatFlight.current });
  const t = useT();
  const retry = useLatestCallback(async () => {
    if (running.current || !issue) return;
    const removed = new Set<string>();
    const knownAtStart = currentSessionIds();
    const projectsAtStart = new Map(currentProjects().map(project => [project.id, project]));
    running.current = removed;
    setBusy(true);
    try {
      const projects = issue.projects ? await projectIndex() : [];
      const groups = new Map(issue.groups.map(p => [p.id, p]));
      for (const project of projects ?? []) groups.set(project.id, project);
      const result = await sessionIndex([...groups.values()], issue.chats, !projects);
      const projectsNow = new Map(currentProjects().map(project => [project.id, project]));
      const available = (project: Project) => !removed.has(project.id) &&
        shelfProjectStillCurrent(project, projectsAtStart, projectsNow);
      const next = currentFailures(result.issue, groups.values(), available, projectsNow, removed);
      const currentIds = currentSessionIds();
      restore({
        projects: (projects ?? []).filter(available),
        sessions: result.sessions.filter(row => !removed.has(row.projectId) &&
          (row.projectId === CHAT_PROJECT_ID || (groups.has(row.projectId) && available(groups.get(row.projectId)!))) &&
          (!knownAtStart.has(row.id) || currentIds.has(row.id))),
        complete: !next,
      });
      setIssue(next);
      if (next) showToast({ text: t("shelfRead.retryFailed"), tone: "error" });
    } catch {
      showToast({ text: t("shelfRead.retryFailed"), tone: "error" });
    } finally {
      running.current = null;
      setBusy(false);
    }
  });
  const notice = useMemo<ShelfRecovery | null>(() => issue ? { ...issue, busy, retry } : null, [issue, busy, retry]);
  const readSessions = useLatestCallback(async (projects: Project[], missingCatalog: boolean) => {
    const removed = new Set<string>();
    const knownAtStart = currentSessionIds();
    const projectsAtStart = new Map(currentProjects().map(project => [project.id, project]));
    const captured = new Map(projects.map(project => [project.id, project]));
    startupReads.current.add(removed);
    try {
      const result = await sessionIndex(projects, true, missingCatalog);
      const projectsNow = new Map(currentProjects().map(project => [project.id, project]));
      const available = (project: Project) => !removed.has(project.id) &&
        shelfProjectStillCurrent(project, projectsAtStart, projectsNow, true);
      const remaining = currentFailures(result.issue, captured.values(), available, projectsNow, removed);
      const now = currentSessionIds();
      const sessions = result.sessions.filter(row => !removed.has(row.projectId) &&
        (row.projectId === CHAT_PROJECT_ID || (captured.has(row.projectId) && available(captured.get(row.projectId)!))) &&
        (!knownAtStart.has(row.id) || now.has(row.id)));
      setIssue(remaining);
      return { sessions, issue: remaining };
    } finally {
      startupReads.current.delete(removed);
    }
  });
  const forgetProject = (projectId: string) => {
    flights.current.forget(projectId);
    for (const removed of startupReads.current) removed.add(projectId);
    running.current?.add(projectId);
    setIssue(current => {
      if (!current) return null;
      const groups = current.groups.filter(p => p.id !== projectId);
      return groups.length || current.projects || current.chats ? { ...current, groups } : null;
    });
  };
  return { readProjects: projectIndex, readSessions, notice, forgetProject };
}
