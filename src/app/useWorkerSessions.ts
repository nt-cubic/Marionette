import { useEffect, useMemo, type Dispatch, type SetStateAction } from "react";
import { CHAT_PROJECT_ID, listChatSessions, listSessions, type ChiefTask } from "../lib/api";
import type { Session } from "../lib/types";

/** 任务可能比对应会话先到，也可能留下已删除的会话 id。只按缺失集合变化补读。 */
export function useWorkerSessions(
  sessions: Session[],
  tasks: readonly ChiefTask[],
  update: Dispatch<SetStateAction<Session[]>>,
  normalize: (session: Session) => Session,
) {
  const missing = useMemo(() => {
    const known = new Set(sessions.map((s) => s.id));
    const pairs = new Map<string, string>();
    for (const { workerSessionId, projectId } of tasks) {
      if (workerSessionId && !known.has(workerSessionId)) pairs.set(workerSessionId, projectId);
    }
    return pairs.size ? JSON.stringify([...pairs].sort(([a], [b]) => a.localeCompare(b))) : "";
  }, [sessions, tasks]);

  useEffect(() => {
    if (!missing) return;
    const wanted = new Map<string, string>(JSON.parse(missing));
    const projects = [...new Set(wanted.values())];
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const delays = [1000, 4000];

    async function load(attempt: number) {
      const groups = await Promise.all(projects.map((id) =>
        id === CHAT_PROJECT_ID ? listChatSessions() : listSessions(id),
      ));
      if (cancelled) return;
      const found = groups.flat().filter((s) => wanted.get(s.id) === s.projectId);
      if (!found.length) {
        // A deleted worker must never trigger another render or permanent polling.
        if (attempt < delays.length) retry = setTimeout(() => void load(attempt + 1), delays[attempt]);
        return;
      }
      update((current) => {
        const known = new Set(current.map((s) => s.id));
        const additions = found.filter((s) => !known.has(s.id)).map(normalize);
        return additions.length ? [...additions, ...current] : current;
      });
    }
    void load(0);
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [missing, normalize, update]);
}
