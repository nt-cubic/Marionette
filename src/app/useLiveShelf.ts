import { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CHAT_PROJECT_ID, isTauriRuntime } from "../lib/api";
import { t } from "../lib/i18n";
import { INDEX_CONFLICT, liveShelfQueue, type IndexResult, type Invalidation, type ShelfGroup } from "../lib/liveShelf";
import { SHELF_READ_BUDGET_MS, withinShelfDeadline } from "../lib/shelfRead";
import { showToast } from "../lib/toast";
import type { Project, Session } from "../lib/types";
import { useLatestCallback } from "../lib/useLatestCallback";
import type { ShelfRecovery } from "./useShelfRecovery";

const REARM_MS = 10000;

export function useLiveShelf(args: {
  enabled: boolean;
  projects: readonly Project[];
  issue: ShelfRecovery | null;
  selected: string;
  snapshot: () => readonly Session[];
  apply: (group: ShelfGroup, before: readonly Session[], rows: Session[]) => void;
}) {
  const { enabled, projects, issue } = args;
  // Sorting the small identity list avoids restarting watchers for label,
  // activity and drag-order updates. Failed startup rows have their own retry.
  const key = useMemo(() => {
    if (!enabled || !isTauriRuntime()) return null;
    const skip = new Set(issue?.groups.map(p => p.id));
    const groups = (issue?.projects ? [] : projects)
      .filter(p => p.shelf !== "library" && !skip.has(p.id))
      .map(({ id, rootPath }) => ({ id, rootPath }));
    if (!issue?.chats) groups.push({ id: CHAT_PROJECT_ID, rootPath: "" });
    return JSON.stringify(groups.sort((a, b) => a.id.localeCompare(b.id)));
  }, [enabled, projects, issue]);
  const selected = useLatestCallback(() => args.selected);
  const groupName = useLatestCallback((id: string) =>
    projects.find(p => p.id === id)?.name ?? (id === CHAT_PROJECT_ID ? t("shelfRead.chats") : id));
  const snapshot = useLatestCallback(args.snapshot);
  const apply = useLatestCallback(args.apply);
  const registration = useRef(Promise.resolve());
  const outstanding = useRef(new Set<string>());

  useEffect(() => {
    if (key === null) return;
    const groups: ShelfGroup[] = JSON.parse(key);
    const projectIds = groups.map(group => group.id);
    let disposed = false;
    let rearm = false;
    let lastAttempt = 0;
    let lastNotice = -Infinity;
    let recovery: ReturnType<typeof setTimeout> | undefined;
    const queue = liveShelfQueue({
      selected, visible: !document.hidden,
      async read(group, since, force) {
        const identity = JSON.stringify(group);
        const active = outstanding.current;
        if (active.has(identity)) throw new Error("Index read still in progress");
        const before = snapshot();
        active.add(identity);
        let conflict = false;
        const result = await withinShelfDeadline(() =>
          invoke<IndexResult>("inspect_session_index", { projectId: group.id, root: group.rootPath, since, force })
            .catch(error => {
              conflict = String(error) === INDEX_CONFLICT;
              return null;
            }).finally(() => active.delete(identity)), SHELF_READ_BUDGET_MS);
        if (import.meta.env.VITE_MARIONETTE_E2E === "1") {
          performance.mark("shelf-index", { detail: { id: group.id, force, rows: result?.sessions?.length ?? null } });
        }
        if (!result) throw new Error(conflict ? INDEX_CONFLICT : "Index unavailable");
        return { revision: result.revision, apply() {
          if (result.sessions) apply(group, before, result.sessions);
        } };
      },
      failed(group, conflict) {
        // A disconnected drive can affect several groups at once.
        if (performance.now() - lastNotice < REARM_MS) return;
        lastNotice = performance.now();
        const text = conflict ? t("shelfRead.conflict", { name: groupName(group.id) }) : t("shelfRead.stale");
        showToast({ text, tone: "error", action: {
          label: t("common.retry"), run: () => {
            if (disposed) return;
            lastNotice = -Infinity;
            if (rearm) register(true);
            queue.retry();
          },
        } });
      },
    });

    function register(replace: boolean) {
      clearTimeout(recovery);
      rearm = false;
      lastAttempt = Date.now();
      // Serialize changes in membership so an old native registration cannot
      // finish after a newer one. A slow mount must not block focus recovery.
      registration.current = registration.current.then(async () => {
        if (disposed) return;
        try {
          const unavailable = await invoke<string[]>("watch_session_indexes", { projectIds, rearm: replace });
          rearm ||= unavailable.length > 0;
        } catch { rearm = true; }
      });
      void withinShelfDeadline(() => registration.current, SHELF_READ_BUDGET_MS).then(() => {
        if (disposed) return;
        queue.mount(groups);
        if (replace) queue.invalidate(projectIds, false);
      });
    }
    function focus() {
      queue.visible(!document.hidden);
      if (!document.hidden && rearm && Date.now() - lastAttempt > REARM_MS) register(true);
    }
    let stop: (() => void) | undefined;
    void listen<Invalidation>("shelf-index-invalidated", ({ payload }) => {
      if (disposed) return;
      if (payload.lost) {
        rearm = true;
        // One delayed attempt if the interruption coincides with mount.
        // Repeated failures fall back to focus, never a polling interval.
        if (!document.hidden) {
          clearTimeout(recovery);
          const wait = Math.max(0, REARM_MS - (Date.now() - lastAttempt));
          recovery = setTimeout(() => {
            if (!disposed && !document.hidden && rearm) register(true);
          }, wait);
        }
      }
      queue.invalidate(payload.lost || payload.rescan ? projectIds : payload.projects);
    }).then(unlisten => {
      if (disposed) unlisten();
      else stop = unlisten;
    }).catch(() => { /* Focus checks still work without file events. */ }).finally(() => {
      if (!disposed) register(false);
    });

    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      disposed = true;
      clearTimeout(recovery);
      stop?.();
      queue.dispose();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [key, selected, snapshot, apply, groupName]);
}
