import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { scanProjectContext, setProjectContextEnabled } from "../lib/api";
import type { ProjectContext } from "../lib/types";
import { useLatestCallback } from "../lib/useLatestCallback";
import { useT } from "../lib/i18n";
import { showToast } from "../lib/toast";
import { createKeyedRefresh } from "../lib/keyedRefresh";

type Change = "mcp" | "skill";

function withChoice(context: ProjectContext, kind: Change, id: string, enabled: boolean) {
  const key = kind === "skill" ? "skills" : "mcpServers";
  const selection = context.selection;
  return { ...context, selection: { ...selection, [key]: { ...selection[key], [id]: enabled } } };
}

/** The visible project owns the results. Rechecking while a write is in
 * flight waits for it. A late read cannot undo a toggle or cross projects. */
export function useProjectSharing(projectId: string, visible: boolean) {
  const t = useT();
  const [loaded, setLoaded] = useState<ProjectContext | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const context = loaded?.projectId === projectId ? loaded : null;
  const generation = useRef(0);
  const pending = useRef(new Map<string, Promise<void>>());
  const active = useRef(projectId);
  const mounted = useRef(true);
  active.current = projectId;

  const queue = useRef(createKeyedRefresh<string, number>(async (id, ticket) => {
    try {
      await pending.current.get(id);
      if (!mounted.current || ticket !== generation.current || id !== active.current) return;
      const result = await scanProjectContext(id);
      if (!mounted.current || ticket !== generation.current || id !== active.current) return;
      if (result?.projectId === id) {
        setLoaded(result);
        setError("");
      } else setError(id);
    } catch {
      if (mounted.current && ticket === generation.current && id === active.current) setError(id);
    } finally {
      if (mounted.current && ticket === generation.current) setScanning(false);
    }
  }));
  const refresh = useCallback((id: string) => {
    if (!mounted.current || id !== active.current || !id) return Promise.resolve();
    const ticket = ++generation.current;
    setScanning(true);
    return queue.current.request(id, ticket);
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; queue.current.clear(); };
  }, []);

  useLayoutEffect(() => {
    if (!visible) generation.current++;
  }, [visible, projectId]);

  useEffect(() => {
    if (!visible || !projectId) {
      setScanning(false);
      return;
    }
    const rescan = () => void refresh(projectId);
    rescan();
    window.addEventListener("marionette:project-context-changed", rescan);
    return () => {
      generation.current++;
      window.removeEventListener("marionette:project-context-changed", rescan);
    };
  }, [projectId, visible, refresh]);

  const toggle = useLatestCallback((kind: Change, id: string, enabled: boolean) => {
    if (!context || !projectId) return;
    const items = kind === "skill" ? context.inventory.skills : context.inventory.mcpServers;
    const row = items.find(item => item.id === id);
    if (!row) return;
    generation.current++;
    setScanning(false);
    setLoaded(current => current?.projectId === projectId ? withChoice(current, kind, id, enabled) : current);
    const previous = pending.current.get(projectId) ?? Promise.resolve();
    const job = previous.then(() => setProjectContextEnabled(projectId, kind, id, enabled)).catch(() => {
      if (!mounted.current) return;
      showToast({ tone: "error", text: t("share.writeFailed", { name: row.name }) });
      if (mounted.current && active.current === projectId) {
        // A scan reads the actual prior state, even for fast repeated clicks.
        void refresh(projectId);
      }
    });
    pending.current.set(projectId, job);
    void job.finally(() => {
      if (pending.current.get(projectId) === job) pending.current.delete(projectId);
    });
  });

  return { context, scanning, failed: !!projectId && error === projectId, refresh, toggle };
}
