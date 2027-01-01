import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { showToast } from "../../lib/toast";
import { ArrowUpRight, FileText, Play, Send, Square, X } from "lucide-react";
import { chiefTaskEvents, type ChiefTask, type ChiefTaskEvent, type StaffProfile } from "../../lib/api";
import { agentDisplayName, agentInkStyle } from "../../lib/agentInk";
import { useT } from "../../lib/i18n";
import {
  STAFF_PHASE_LABEL_KEY,
  selectStaffWorkbench,
  staffDeliverablePath,
  staffLedgerEventLabelKey,
  type StaffWorkItem,
} from "../../lib/staffWorkbench";
import { ConfirmDialog } from "../ConfirmDialog";

const WAIT_REASON_LABEL_KEY: Record<string, string> = {
  permission: "staff.wait.permission",
  plan_approval: "staff.wait.plan_approval",
  question: "staff.wait.question",
};

function clockAt(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

type Props = {
  profile: StaffProfile;
  /** 全部账本行；这里按员工过滤（与名册同一个过滤口径）。 */
  tasks: readonly ChiefTask[];
  projectName?: (projectId: string) => string | null;
  onOpenTask?: (task: ChiefTask) => void;
  /** 等你确认：打开 worker 会话里的那张卡（审批卡本身在 worker 会话）。 */
  onReviewTask?: (task: ChiefTask) => void;
  onStopTask?: (task: ChiefTask) => void | Promise<void>;
  onResumeTask?: (task: ChiefTask) => void | Promise<void>;
  onOpenDeliverable?: (task: ChiefTask) => void;
  onSendTask?: (task: ChiefTask, message: string) => void | Promise<void>;
};

/**
 * 右栏的员工工作区：待你处理 / 进行中 / 最近交付，选中一条展开时间线与操作。
 * 三组列表都是账本的投影（`selectStaffWorkbench`）；这里不持有任何任务状态，
 * 只记「选中了哪条」这种纯界面状态。
 */
export function StaffWorkbench({
  profile,
  tasks,
  projectName,
  onOpenTask,
  onReviewTask,
  onStopTask,
  onResumeTask,
  onOpenDeliverable,
  onSendTask,
}: Props) {
  const t = useT();
  /** 等待原因说成人话；账本给了不认识的原因就说「等你处理」，不猜。 */
  const waitLabel = (reason: string | null | undefined): string =>
    t((WAIT_REASON_LABEL_KEY[reason ?? ""] ?? "staff.wait.unknown") as never);
  const workbench = useMemo(
    () => selectStaffWorkbench(tasks, { staffId: profile.staffId, sessionId: profile.sessionId }),
    [tasks, profile.staffId, profile.sessionId],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailId = useId();
  const detailRef = useRef<HTMLElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const closeDetail = () => {
    selectedButton.current?.focus({ preventScroll: true });
    selectedButton.current?.scrollIntoView({ block: "nearest" });
    setSelectedId(null);
  };
  const [timeline, setTimeline] = useState<ChiefTaskEvent[] | null>(null);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"stop" | "resume" | "send" | null>(null);
  const pending = useRef(false);
  const [confirmStop, setConfirmStop] = useState<string | null>(null);
  const [drafts, setDrafts] = useState(() => new Map<string, { text: string; error?: string }>());
  const draft = selectedId ? drafts.get(selectedId) : undefined;
  const sendText = draft?.text ?? "";

  const selected: StaffWorkItem | null = useMemo(() => {
    if (!selectedId) return null;
    return (
      [...workbench.needsYou, ...workbench.running, ...workbench.delivered].find(
        (item) => item.task.taskId === selectedId,
      ) ?? null
    );
  }, [selectedId, workbench]);
  const detailTaskId = selected?.task.taskId;
  const selectedUpdatedAt = selected?.task.updatedAt;
  useLayoutEffect(() => {
    setTimeline(null);
    setTimelineError(null);
    setConfirmStop(null);
    if (!detailTaskId) return;
    const row = detailRef.current?.closest(".staff-work__item");
    row?.scrollIntoView({ block: "nearest" });
  }, [detailTaskId]);

  // 时间线只在选中时拉账本；任务行变了（ updatedAt ）就重拉。
  useEffect(() => {
    if (!detailTaskId) return;
    let cancelled = false;
    void chiefTaskEvents(detailTaskId)
      .then((events) => {
        if (!cancelled) {
          setTimelineError(null);
          setTimeline(events);
        }
      })
      .catch((cause) => {
        if (!cancelled) setTimelineError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [detailTaskId, selectedUpdatedAt]);

  const run = useCallback(
    async (kind: "stop" | "resume", task: ChiefTask) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(kind);
      try {
        if (kind === "stop") await onStopTask?.(task);
        else await onResumeTask?.(task);
      } catch (error) {
        showToast({ text: t("workbench.workerControlFailed"), detail: String(error), tone: "error" });
      } finally {
        pending.current = false;
        setBusy(null);
      }
    },
    [onResumeTask, onStopTask, t],
  );

  const submitSend = async () => {
    const text = sendText.trim();
    if (!selected || !text || !onSendTask || pending.current) return;
    const { task } = selected;
    pending.current = true;
    setBusy("send");
    try {
      await onSendTask(task, text);
      // An older receipt must not erase edits or another task's draft.
      setDrafts(current => {
        if (current.get(task.taskId) !== draft) return current;
        const next = new Map(current);
        next.delete(task.taskId);
        return next;
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setDrafts(current => {
        const latest = current.get(task.taskId);
        if (!latest) return current;
        return new Map(current).set(task.taskId, { ...latest, error: reason });
      });
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };

  const progressNote = (item: StaffWorkItem): string | null => {
    const at = item.lastEventAt;
    return at ? t("staff.task.progressAt", { time: clockAt(at) }) : null;
  };

  const rowNote = (item: StaffWorkItem): string | null => {
    if (item.attention === "stalled") return progressNote(item);
    if (item.phase === "waiting") return item.task.lastSummary?.trim() || null;
    if (item.phase === "failed" || item.phase === "interrupted" || item.phase === "delivered") {
      return item.task.error?.trim() || item.task.lastSummary?.trim() || null;
    }
    return null;
  };

  const renderList = (
    titleKey: string,
    items: readonly StaffWorkItem[],
    quickAction: "review" | "resume" | null,
  ) => items.length === 0 ? null : (
    <section className="staff-work__group" aria-label={t(titleKey as never)}>
      <div className="staff-section__subhead">
        <span>{t(titleKey as never)}</span>
        <span className="staff-work__count">{items.length}</span>
      </div>
      <ul className="staff-work__list">
        {items.map((item) => {
          const isSelected = item.task.taskId === selectedId;
          const note = rowNote(item);
          return (
            <li key={item.task.taskId} className="staff-work__item">
              <button
                type="button"
                className={`staff-work__row${isSelected ? " is-selected" : ""}`}
                ref={isSelected ? selectedButton : undefined}
                aria-expanded={isSelected}
                aria-controls={isSelected ? detailId : undefined}
                title={note ?? undefined}
                onClick={() => setSelectedId(isSelected ? null : item.task.taskId)}
              >
                <span
                  className="staff-work__bar"
                  style={agentInkStyle(item.task.agentId)}
                  aria-hidden
                />
                <span className="staff-work__body">
                  <span className="staff-work__title">{item.task.title}</span>
                  <span className="staff-work__meta">
                    <span className={`staff-work__state is-${item.phase}`}>
                      {item.phase === "waiting" ? waitLabel(item.task.waitingReason) : t(STAFF_PHASE_LABEL_KEY[item.phase] as never)}
                    </span>
                    {note && <span className="staff-work__note">{note}</span>}
                  </span>
                </span>
              </button>
              {isSelected && detail}
              {!isSelected && quickAction === "review" && item.phase === "waiting" && onReviewTask && (
                <button
                  type="button"
                  className="staff-work__quick"
                  title={waitLabel(item.task.waitingReason)}
                  onClick={() => onReviewTask(item.task)}
                >
                  {t(item.task.waitingReason === "question" ? "staff.task.reply" : "staff.task.review")}
                </button>
              )}
              {!isSelected && quickAction === "resume" && item.phase === "interrupted" && onResumeTask && (
                <button
                  type="button"
                  className="staff-work__quick"
                  disabled={busy !== null}
                  title={t("staff.task.resume")}
                  onClick={() => void run("resume", item.task)}
                >
                  {t("staff.task.resume")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );

  const task = selected?.task ?? null;
  const deliverable = task ? staffDeliverablePath(task) : null;
  const canStop = task ? ["accepted", "running", "waiting"].includes(selected!.phase) : false;

  const detail = task && selected && (
    <section className="staff-work__detail" ref={detailRef} id={detailId}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || confirmStop) return;
        event.preventDefault();
        event.stopPropagation();
        closeDetail();
      }}
      aria-label={t("staff.task.cardAria", { title: task.title, state: selected.phase === "waiting" ? waitLabel(task.waitingReason) : t(STAFF_PHASE_LABEL_KEY[selected.phase] as never) })}>
      <header className="staff-work__detail-head">
        <strong title={task.title}>{task.title}</strong>
        <button
          type="button"
          className="staff-work__detail-close"
          aria-label={t("common.close")}
          onClick={closeDetail}
        >
          <X size={12} />
        </button>
      </header>

      <dl className="staff-work__facts">
        <dt>{t("staff.work.project")}</dt>
        <dd>{projectName?.(task.projectId) ?? task.projectId}</dd>
        <dt>{t("staff.work.agent")}</dt>
        <dd>{agentDisplayName(task.agentId)}</dd>
        {selected.phase === "waiting" && (
          <>
            <dt>{t("staff.work.reason")}</dt>
            <dd>
              {waitLabel(task.waitingReason)}
              {task.lastSummary?.trim() && <span className="staff-work__reason-note">{task.lastSummary}</span>}
              <span className="staff-work__hint">{t("staff.work.workerOnly")}</span>
            </dd>
          </>
        )}
        {selected.phase === "failed" && (
          <>
            <dt>{t("staff.work.reason")}</dt>
            <dd className="is-error">{task.error?.trim() || task.lastSummary?.trim() || t("staff.task.failedGeneric")}</dd>
          </>
        )}
        {selected.phase === "interrupted" && (
          <>
            <dt>{t("staff.work.reason")}</dt>
            <dd>
              {task.lastSummary?.trim() || t("staff.task.interruptedGeneric")}
              <span className="staff-work__hint">{t("staff.task.resumeHint")}</span>
            </dd>
          </>
        )}
        {selected.attention === "stalled" && progressNote(selected) && (
          <>
            <dt>{t("staff.work.reason")}</dt>
            <dd>{progressNote(selected)}</dd>
          </>
        )}
      </dl>

      <div className="staff-work__detail-actions">
        {selected.phase === "waiting" && onReviewTask && (
          <button type="button" className="pill-action is-primary" onClick={() => onReviewTask(task)}>
            <ArrowUpRight size={12} />
            {t(task.waitingReason === "question" ? "staff.task.reply" : "staff.task.review")}
          </button>
        )}
        {selected.phase === "interrupted" && onResumeTask && (
          <button type="button" className="pill-action is-primary" disabled={busy !== null} onClick={() => void run("resume", task)}>
            <Play size={12} />
            {t("staff.task.resume")}
          </button>
        )}
        {selected.phase === "delivered" && deliverable && onOpenDeliverable && (
          <button type="button" className="pill-action is-primary" title={deliverable} onClick={() => onOpenDeliverable(task)}>
            <FileText size={12} />
            {t("staff.task.deliverable")}
          </button>
        )}
        {task.workerSessionId && onOpenTask && (
          <button type="button" className="pill-action" onClick={() => onOpenTask(task)}>
            {t("staff.work.openWorker")}
          </button>
        )}
        {canStop && onStopTask && (
          <button type="button" className="pill-action" disabled={busy !== null} onClick={() => setConfirmStop(task.taskId)}>
            <Square size={12} />
            {busy === "stop" ? t("staff.task.stopping") : t("staff.task.stop")}
          </button>
        )}
      </div>
      {deliverable && <p className="staff-work__path" title={deliverable}>{deliverable}</p>}

      {(selected.phase === "accepted" || selected.phase === "running") && onSendTask && (
        <form
          className="staff-work__send"
          onSubmit={(event) => {
            event.preventDefault();
            void submitSend();
          }}
        >
          <label className="staff-work__send-label" htmlFor={`staff-work-send-${profile.staffId}`}>
            {t("staff.work.sendToWorker")}
          </label>
          <div className="staff-work__send-row">
            <input
              id={`staff-work-send-${profile.staffId}`}
              value={sendText}
              placeholder={t("staff.work.sendPlaceholder")}
              onChange={(event) => {
                const text = event.target.value;
                setDrafts(current => new Map(current).set(task.taskId, { text }));
              }}
            />
            <button type="submit" className="pill-action" disabled={busy !== null || !sendText.trim()}>
              <Send size={12} />
              {t("staff.work.send")}
            </button>
          </div>
          {draft?.error && <div className="staff-work__send-error" role="alert">{draft.error}</div>}
        </form>
      )}

      <div className="staff-section__subhead">
        <span>{t("staff.work.timeline")}</span>
      </div>
      {timelineError ? (
        <p className="staff-section__error">{timelineError}</p>
      ) : !timeline ? (
        <p className="panel-note">…</p>
      ) : timeline.length === 0 ? (
        <p className="panel-note">{t("staff.work.timelineEmpty")}</p>
      ) : (
        <ol className="staff-work__timeline">
          {timeline.map((event) => (
            <li key={event.eventId}>
              <time dateTime={new Date(event.ts).toISOString()}>{clockAt(event.ts)}</time>
              <span>{t(staffLedgerEventLabelKey(event.kind) as never)}</span>
              {event.summary?.trim() && <em title={event.summary}>{event.summary}</em>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  return (
    <div className="staff-work">
      {renderList("staff.work.needsYou", workbench.needsYou, "review")}
      {renderList("staff.work.running", workbench.running, null)}
      {renderList("staff.work.delivered", workbench.delivered, "resume")}
      {workbench.needsYou.length + workbench.running.length + workbench.delivered.length === 0 &&
        <p className="panel-note">{t("staff.work.idle")}</p>}

      {task && canStop && confirmStop === task.taskId && (
        <ConfirmDialog
          title={t("staff.task.stop")}
          itemName={task.title}
          description={t("staff.work.stopHint")}
          confirmLabel={t("staff.task.stop")}
          onCancel={() => setConfirmStop(null)}
          onConfirm={() => {
            setConfirmStop(null);
            void run("stop", task);
          }}
        />
      )}
    </div>
  );
}
