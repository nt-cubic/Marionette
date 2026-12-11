import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  chiefStaffDelete,
  chiefStaffEnsureSession,
  chiefStaffList,
  chiefStaffSave,
  chiefStaffSetPaused,
  chiefCommitmentsList,
  chiefTasksListAll,
  isTauriRuntime,
  STAFF_TASK_EVENT,
  type ChiefTask,
  type StaffCommitment,
  type StaffProfile,
  type StaffTaskEventPayload,
} from "../lib/api";
import type { StaffHireDraft } from "../components/StaffHireDialog";
import type { StaffRosterItem } from "../components/StaffRoster";
import { t as tr } from "../lib/i18n";
import { markStaffRead, staffReadAt } from "../lib/staffReadState";
import {
  buildStaffRoster,
  staffProfileFromDraft,
} from "../lib/staffUi";

type StaffEditorState = { profile: StaffProfile | null } | null;

export function useStaffController({
  onSessionReady,
  activeSessionId = null,
}: {
  onSessionReady?: (sessionId: string) => void;
  /** 当前打开的会话；它是某位员工的聊天且窗口可见时，这位员工的交付算已读。 */
  activeSessionId?: string | null;
}) {
  const [profiles, setProfiles] = useState<StaffProfile[]>([]);
  const [tasks, setTasks] = useState<ChiefTask[]>([]);
  const [commitmentsByStaff, setCommitmentsByStaff] = useState<Map<string, StaffCommitment[]>>(
    () => new Map(),
  );
  const [paused, setPaused] = useState(false);
  const [editor, setEditor] = useState<StaffEditorState>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 已读时刻的版本号：标已读后 +1，让下面的 memo 重读 localStorage。 */
  const [readTick, setReadTick] = useState(0);
  const refreshSeq = useRef(0);
  /** 上一次落到 state 的内容指纹：轮询结果没变就不换引用（否则 App 每 5s 整树重渲染）。 */
  const lastSnapshotRef = useRef("");
  const onSessionReadyRef = useRef(onSessionReady);
  onSessionReadyRef.current = onSessionReady;

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    try {
      const [registry, nextTasks] = await Promise.all([
        chiefStaffList(),
        chiefTasksListAll(),
      ]);
      if (seq !== refreshSeq.current) return;
      const commitmentRows = await Promise.all(
        registry.staff.map(async (profile) => {
          try {
            return [profile.staffId, await chiefCommitmentsList(profile.staffId)] as const;
          } catch {
            return [profile.staffId, [] as StaffCommitment[]] as const;
          }
        }),
      );
      if (seq !== refreshSeq.current) return;
      const snapshot = JSON.stringify([registry, nextTasks, commitmentRows]);
      if (snapshot !== lastSnapshotRef.current) {
        lastSnapshotRef.current = snapshot;
        setProfiles(registry.staff);
        setPaused(registry.paused);
        setTasks(nextTasks);
        setCommitmentsByStaff(new Map(commitmentRows));
      }
      setError(null);
    } catch (cause) {
      if (seq !== refreshSeq.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    // 窗口藏在后台 / 最小化时不轮询（与 git 扫描、终端轮询同口径），
    // 可见即补一拍。
    const tick = async () => {
      if (disposed) return;
      if (typeof document !== "undefined" && document.hidden) return;
      await refresh();
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 5000);
    const onVisible = () => void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // 员工任务的界面事件只当脏信号：150ms 内的连发合并成一次重读账本
  // （轮询照旧兜底）。卡是账本的渲染期投影，这里不往任何会话的转录里写东西。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer = 0;
    void listen<StaffTaskEventPayload>(STAFF_TASK_EVENT, () => {
      if (disposed) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!disposed) void refresh();
      }, 150);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
      window.clearTimeout(timer);
    };
  }, [refresh]);

  const readAtByStaff = useMemo(
    () => new Map(profiles.map((profile) => [profile.staffId, staffReadAt(profile.staffId)])),
    // readTick 不在函数体里出现，只为在标已读后重读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profiles, readTick],
  );

  // 员工聊天开着、窗口可见、账本有变化 → 这位员工的交付算看过。
  const activeStaffId = useMemo(
    () =>
      profiles.find((profile) => profile.sessionId && profile.sessionId === activeSessionId)?.staffId ??
      null,
    [profiles, activeSessionId],
  );
  useEffect(() => {
    if (!activeStaffId) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    markStaffRead(activeStaffId, Date.now());
    setReadTick((tick) => tick + 1);
  }, [activeStaffId, tasks]);

  const roster = useMemo(
    () => buildStaffRoster(profiles, tasks, paused, commitmentsByStaff, readAtByStaff),
    [profiles, tasks, paused, commitmentsByStaff, readAtByStaff],
  );

  const openHire = useCallback(() => {
    setError(null);
    setEditor({ profile: null });
  }, []);

  const openEdit = useCallback((profile: StaffProfile | null) => {
    if (!profile) return;
    setError(null);
    setEditor({ profile });
  }, []);

  const closeEditor = useCallback(() => {
    if (!saving) setEditor(null);
  }, [saving]);

  const save = useCallback(
    async (draft: StaffHireDraft) => {
      refreshSeq.current += 1;
      const existing = editor?.profile ?? null;
      const profile = staffProfileFromDraft(draft, existing);
      setSaving(true);
      setError(null);
      try {
        const saved = await chiefStaffSave(profile);
        if (!saved) throw new Error(tr("staff.saveFailed"));
        await refresh();
        if (!existing) {
          const sessionId = await chiefStaffEnsureSession(saved.staffId);
          if (sessionId) onSessionReadyRef.current?.(sessionId);
        }
        setEditor(null);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
    },
    [editor?.profile, refresh],
  );

  const select = useCallback(async (member: StaffRosterItem) => {
    refreshSeq.current += 1;
    setError(null);
    try {
      const sessionId = await chiefStaffEnsureSession(member.staffId);
      if (sessionId) onSessionReadyRef.current?.(sessionId);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [refresh]);

  const togglePause = useCallback(async () => {
    refreshSeq.current += 1;
    setError(null);
    try {
      await chiefStaffSetPaused(!paused);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [paused, refresh]);

  const remove = useCallback(
    async (staffId: string, opts: { deleteSession?: boolean; clearMemory?: boolean } = {}) => {
      refreshSeq.current += 1;
      setError(null);
      try {
        await chiefStaffDelete(staffId, opts);
        setEditor(null);
        await refresh();
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        return false;
      }
    },
    [refresh],
  );

  return {
    profiles,
    tasks,
    paused,
    roster,
    editor,
    saving,
    error,
    refresh,
    openHire,
    openEdit,
    closeEditor,
    save,
    select,
    togglePause,
    remove,
  };
}
