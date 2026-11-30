import { useCallback, useEffect, useMemo, useState } from "react";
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
  const [timeline, setTimeline] = useState<ChiefTaskEvent[] | null>(null);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"stop" | "resume" | "send" | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [sendText, setSendText] = useState("");

  const selected: StaffWorkItem | null = useMemo(() => {
    if (!selectedId) return null;
    return (
      [...workbench.needsYou, ...workbench.running, ...workbench.delivered].find(
        (item) => item.task.taskId === selectedId,
      ) ?? null
    );
  }, [selectedId, workbench]);
  const selectedUpdatedAt = selected?.task.updatedAt;

  // 时间线只在选中时拉账本；任务行变了（ updatedAt ）就重拉。
  useEffect(() => {
    if (!selectedId) {
      setTimeline(null);
      return;
    }
    let cancelled = false;
    setTimeline(null);
    setTimelineError(null);
    void chiefTaskEvents(selectedId)
      .then((events) => {
        if (!cancelled) setTimeline(events);
      })
      .catch((cause) => {
        if (!cancelled) setTimelineError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedUpdatedAt]);

  useEffect(() => {
    setSendText("");
  }, [selectedId]);

  const run = useCallback(
    async (kind: "stop" | "resume", task: ChiefTask) => {
      setBusy(kind);
      try {
        if (kind === "stop") await onStopTask?.(task);
        else await onResumeTask?.(task);
      } finally {
        setBusy(null);
      }
    },
    [onResumeTask, onStopTask],
  );

  const submitSend = async () => {
    const text = sendText.trim();
    if (!selected || !text) return;
    setBusy("send");
    try {
      await onSendTask?.(selected.task, text);
      setSendText("");
    } finally {
      setBusy(null);
    }
  };

  const progressNote = (item: StaffWorkItem): string | null => {
    const at = item.lastEventAt;
    return at ? t("staff.task.progressAt", { time: clockAt(at) }) : null;
  };

  const rowNote = (item: StaffWorkItem): string | null => {
    if (item.attention === "stalled") return progressNote(item);
    if (item.phase === "waiting") {
      return waitLabel(item.task.waitingReason);
    }
    if (item.phase === "failed" || item.phase === "interrupted" || item.phase === "delivered") {
      return item.task.error?.trim() || item.task.lastSummary?.trim() || null;
    }
    return null;
  };

  const renderList = (
    titleKey: string,
    emptyKey: string,
    items: readonly StaffWorkItem[],
    quickAction: "review" | "resume" | null,
  ) => (
    <section className="staff-work__group" aria-label={t(titleKey as never)}>
      <div className="staff-section__subhead">
        <span>{t(titleKey as never)}</span>
        <span className="staff-work__count">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="panel-note">{t(emptyKey as never)}</p>
      ) : (
        <ul className="staff-work__list">
          {items.map((item) => {
            const isSelected = item.task.taskId === selectedId;
            const note = rowNote(item);
            return (
              <li key={item.task.taskId} className="staff-work__item">
                <button
                  type="button"
                  className={`staff-work__row${isSelected ? " is-selected" : ""}`}
                  aria-pressed={isSelected}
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
                        {t(STAFF_PHASE_LABEL_KEY[item.phase] as never)}
                      </span>
                      {note && <span className="staff-work__note">{note}</span>}
                    </span>
                  </span>
                </button>
                {quickAction === "review" && item.phase === "waiting" && onReviewTask && (
                  <button
                    type="button"
                    className="staff-work__quick"
                    title={t("staff.task.review")}
                    onClick={() => onReviewTask(item.task)}
                  >
                    {t("staff.task.review")}
                  </button>
                )}
                {quickAction === "resume" && item.phase === "interrupted" && onResumeTask && (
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
      )}
    </section>
  );

  const task = selected?.task ?? null;
  const deliverable = task ? staffDeliverablePath(task) : null;
  const canStop = task ? ["accepted", "running", "waiting"].includes(selected!.phase) : false;

  return (
    <div className="staff-work">
      {renderList("staff.work.needsYou", "staff.work.emptyNeedsYou", workbench.needsYou, "review")}
      {renderList("staff.work.running", "staff.work.emptyRunning", workbench.running, null)}
      {renderList("staff.work.delivered", "staff.work.emptyDelivered", workbench.delivered, "resume")}

      {task && selected && (
        <section className="staff-work__detail" aria-label={t("staff.task.cardAria", { title: task.title, state: t(STAFF_PHASE_LABEL_KEY[selected.phase] as never) })}>
          <header className="staff-work__detail-head">
            <strong title={task.title}>{task.title}</strong>
            <button
              type="button"
              className="staff-work__detail-close"
              aria-label={t("common.close")}
              onClick={() => setSelectedId(null)}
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
                {t("staff.task.review")}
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
              <button type="button" className="pill-action" disabled={busy !== null} onClick={() => setConfirmStop(true)}>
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
                  onChange={(event) => setSendText(event.target.value)}
                />
                <button type="submit" className="pill-action" disabled={busy !== null || !sendText.trim()}>
                  <Send size={12} />
                  {t("staff.work.send")}
                </button>
              </div>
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
      )}

      {task && confirmStop && (
        <ConfirmDialog
          title={t("staff.task.stop")}
          itemName={task.title}
          description={t("staff.work.stopHint")}
          confirmLabel={t("staff.task.stop")}
          onCancel={() => setConfirmStop(false)}
          onConfirm={() => {
            setConfirmStop(false);
            void run("stop", task);
          }}
        />
      )}
    </div>
  );
}
