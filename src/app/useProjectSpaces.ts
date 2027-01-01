import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime, projectSpaces, spaceChange } from "../lib/api";
import type { SpaceBook, SpaceMutation } from "../lib/projectSpaces";
import type { Project } from "../lib/types";
import { useLatestCallback } from "../lib/useLatestCallback";
import { createKeyedRefresh } from "../lib/keyedRefresh";
import { t } from "../lib/i18n";

export type ProjectSpaces = ReturnType<typeof useProjectSpaces>;

export function useProjectSpaces(
  projects: readonly Project[], activeProject: string,
  onBook: (book: SpaceBook) => void,
  onRelease: (id: string) => void,
) {
  const [books, setBooks] = useState<ReadonlyMap<string, SpaceBook>>(new Map());
  const [issues, setIssues] = useState<ReadonlyMap<string, string>>(new Map());
  const latest = useRef(new Map<string, SpaceBook>());
  const requests = useRef(new Map<string, number>());
  const eligible = useRef(new Set<string>());
  const roots = useRef(new Map<string, string>());
  roots.current = new Map(projects.map(project => [project.id, project.rootPath]));
  const previousRoots = useRef(new Map<string, string>());
  const owners = useRef(new Map<string, number>());
  const mounted = useRef(true);
  const pending = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const released = useLatestCallback(onRelease);
  const publish = useLatestCallback((book: SpaceBook, root: string | undefined, owner: number) => {
    const id = book.projectId;
    if (!mounted.current || !eligible.current.has(id) || roots.current.get(id) !== root || owners.current.get(id) !== owner || (latest.current.get(id)?.revision ?? -1) > book.revision) return;
    failed.current.delete(id);
    latest.current.set(id, book);
    setBooks(new Map(latest.current));
    setIssues(old => {
      if (!old.has(id)) return old;
      const next = new Map(old);
      next.delete(id);
      return next;
    });
    onBook(book);
  });
  const queue = useRef(createKeyedRefresh<string, { stamp: number; root: string; owner: number }>(async (id, request) => {
    const { stamp, root, owner } = request;
    try {
      const book = await projectSpaces(id);
      if (stamp === requests.current.get(id) && book.projectId === id) publish(book, root, owner);
    } catch (e) {
      if (mounted.current && eligible.current.has(id) && roots.current.get(id) === root &&
          owners.current.get(id) === owner && stamp === requests.current.get(id)) {
        failed.current.add(id);
        setIssues(old => new Map(old).set(id, String(e)));
      }
    } finally {
      if (mounted.current && stamp === requests.current.get(id)) pending.current.delete(id);
    }
  }));
  const refresh = useLatestCallback((id: string) => {
    const root = roots.current.get(id);
    if (!mounted.current || !eligible.current.has(id) || root === undefined) return Promise.resolve();
    const stamp = (requests.current.get(id) ?? 0) + 1;
    requests.current.set(id, stamp);
    pending.current.add(id);
    return queue.current.request(id, { stamp, root, owner: owners.current.get(id) ?? 0 });
  });
  // Rendering a busy shelf can run both the visible and active-project effects
  // many times before the same read returns. Explicit changes still invalidate it.
  const ensure = useLatestCallback((id: string) => {
    if (!latest.current.has(id) && !pending.current.has(id) && !failed.current.has(id)) void refresh(id);
  });
  const mutate = useLatestCallback(async (book: SpaceBook, patch: SpaceMutation) => {
    const root = roots.current.get(book.projectId);
    const owner = owners.current.get(book.projectId) ?? 0;
    try {
      const next = await spaceChange(book.projectId, book.revision, patch);
      if (!mounted.current || !eligible.current.has(book.projectId) ||
          roots.current.get(book.projectId) !== root || owners.current.get(book.projectId) !== owner) {
        throw new Error(t("space.changed"));
      }
      publish(next, root, owner);
      return next;
    } catch (e) {
      if (mounted.current && roots.current.get(book.projectId) === root && owners.current.get(book.projectId) === owner) {
        void refresh(book.projectId);
      }
      throw e;
    }
  });

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const id of eligible.current) requests.current.set(id, (requests.current.get(id) ?? 0) + 1);
      queue.current.clear();
      pending.current.clear();
    };
  }, []);

  useEffect(() => {
    const ids = new Set(projects.map(p => p.id));
    let pruned = false;
    const invalidated = new Set<string>();
    for (const id of eligible.current) {
      if (!ids.has(id) || previousRoots.current.get(id) !== roots.current.get(id)) {
        requests.current.set(id, (requests.current.get(id) ?? 0) + 1);
        owners.current.set(id, (owners.current.get(id) ?? 0) + 1);
        queue.current.forget(id);
        pending.current.delete(id);
        failed.current.delete(id);
        pruned = latest.current.delete(id) || pruned;
        invalidated.add(id);
      }
    }
    for (const id of ids) if (!owners.current.has(id)) owners.current.set(id, 0);
    eligible.current = ids;
    previousRoots.current = new Map(roots.current);
    if (pruned) setBooks(new Map(latest.current));
    if (invalidated.size) setIssues(old => {
      const next = new Map(old);
      for (const id of invalidated) next.delete(id);
      return next.size === old.size ? old : next;
    });
    for (const p of projects) {
      if (p.shelf !== "library" || p.id === activeProject) ensure(p.id);
    }
  }, [projects, activeProject, ensure]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let done = false;
    const listeners = [
      listen<string>("marionette-spaces-changed", ({ payload }) => { if (!done) void refresh(payload); }),
      listen<string>("marionette-space-released", ({ payload }) => { if (!done) released(payload); }),
    ];
    return () => {
      done = true;
      listeners.forEach(result => { void result.then(off => off()).catch(() => undefined); });
    };
  }, [refresh, released]);

  return useMemo(() => ({ books, issues, refresh, ensure, mutate }), [books, issues, refresh, ensure, mutate]);
}
