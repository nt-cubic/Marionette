/**
 * A worker sent out from this dialog, built like a Reply: who, what it was
 * asked, its answer, how it ran. The card is the record — what a running
 * worker is doing right now is the right rail's job, and its whole
 * conversation opens from here.
 */
import { memo, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, CirclePause, MessageSquare, PanelRightOpen, Quote, RotateCw, Square, Undo2 } from "lucide-react";
import { agentDisplayName, agentInkStyle } from "../lib/agentInk";
import { delegationRollbackTask, type ChiefTask } from "../lib/api";
import { useT } from "../lib/i18n";
import { prettyDelegateModelLabel, prettyEffortLabel } from "../lib/modelLabel";
import { observeSubagent } from "../lib/subagentObservation";
import type { SessionEvent } from "../lib/types";
import { readWorkerResult } from "../lib/workerResult";
import { workerState } from "../lib/subtaskProgress";
import { DELEGATED_TASK_STATE_LABEL } from "../lib/backgroundTasks";
import { showToast } from "../lib/toast";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExpandableBody } from "./ExpandableBody";
import { MarkdownBody } from "./MarkdownBody";
import { MessageTimestamp } from "./MessageTimestamp";
import { NineDotSpinner } from "./NineDotSpinner";
import { WorkerBudget } from "./WorkerBudget";
import "./SubtaskCard.css";

type Started = Extract<SessionEvent, { type: "subtask_started" }>;
type Result = Extract<SessionEvent, { type: "subtask_result" }>;

export type SubtaskCardProps = {
  childSessionId: string;
  started?: Started;
  progress?: string;
  /** Absent while the worker runs. */
  result?: Result;
  task?: ChiefTask;
  allEvents: readonly SessionEvent[];
  onOpen?: (childSessionId: string) => void;
  onStop?: () => void;
  onInterrupt?: () => void;
  onSend?: (text: string) => void | Promise<void>;
  onQuote?: (text: string) => void;
  onRetry?: () => void;
};

function Action({ label, hint, onClick, children }: { label: string; hint?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="pill-action pill-action--icon subtask-card__action"
      title={hint ?? label}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ReplyBox({ onSend }: { onSend: (text: string) => void | Promise<void> }) {
  const t = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="subtask-card__reply"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (!value || busy) return;
        setBusy(true);
        setError("");
        void Promise.resolve().then(() => onSend(value))
          .then(() => setText(""))
          .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
          .finally(() => setBusy(false));
      }}
    >
      <input
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        placeholder={t("session.subtaskReplyPlaceholder")}
        aria-label={t("session.subtaskReplyPlaceholder")}
        disabled={busy}
      />
      <button type="submit" className="pill-action" disabled={busy || !text.trim()}>
        {t(busy ? "workbench.sending" : "session.subtaskReplySend")}
      </button>
      {error && <span role="alert">{t("workbench.sendWorkerFailed")} · {error}</span>}
    </form>
  );
}

export const SubtaskCard = memo(function SubtaskCard({
  childSessionId,
  started,
  progress,
  result,
  task,
  allEvents,
  onOpen,
  onStop,
  onInterrupt,
  onSend,
  onQuote,
  onRetry,
}: SubtaskCardProps) {
  const t = useT();
  const [replying, setReplying] = useState(false);
  const [budgetRevision, setBudgetRevision] = useState<number | null>(null);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const source = result ?? started;
  const ok = result?.status === "done";
  const outcome = useMemo(() => {
    if (!result) return null;
    const worker = observeSubagent({ events: allEvents, sessionId: childSessionId });
    return readWorkerResult({
      summary: result.summary,
      artifacts: task?.artifacts,
      // A failed worker's last words are in the verdict, with the reason.
      finalReply: ok ? worker.finalAssistantText : null,
      toolCount: worker.toolCount,
    });
  }, [allEvents, childSessionId, ok, result, task?.artifacts]);
  if (!source) return null;

  const agentId = source.agentId;
  const named = agentDisplayName(agentId);
  const who = named === agentId ? started?.agentLabel || named : named;
  const title = started?.taskTitle?.trim() || task?.title?.trim() || started?.prompt?.trim() || "";
  const provider = source.providerLabel ?? started?.providerLabel ?? task?.displayProvider ?? "";
  const model = prettyDelegateModelLabel(
    source.modelLabel ??
      task?.displayModelName ??
      started?.modelLabel ??
      source.displayModel ??
      started?.displayModel ??
      started?.modelId,
  );
  const effort = source.effortLabel ?? started?.effortLabel ?? task?.displayEffort ?? task?.preferredEffort;
  const worktree =
    task?.workspaceMode === "worktree" ? `worktree: ${task.workspaceBranch || task.workspacePath || "isolated"}` : "";
  const unsupported = task?.unsupportedOptions?.length
    ? t("session.subtaskUnsupportedOptions", { options: task.unsupportedOptions.join(", ") })
    : "";
  const route = [model, prettyEffortLabel(effort, effort), worktree, unsupported].filter(Boolean).join(" · ");
  const routeHint = [
    provider,
    task?.routingReason ? t(`delegationRouting.reason.${task.routingReason}`) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const ms = result?.durationMs;
  const duration =
    ms == null
      ? ""
      : ms < 60_000
        ? t("session.durationSeconds", { n: Math.round(ms / 1000) })
        : t("session.durationMinutesSeconds", {
            n: Math.floor(ms / 60_000),
            m: Math.floor((ms % 60_000) / 1000),
          });
  const stats = [
    duration,
    outcome?.toolCalls ? t("session.subagentToolCalls", { count: outcome.toolCalls }) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const placeholder = childSessionId.startsWith("queued-");
  const projection = workerState(task);
  const active = !result && !projection?.terminal;
  const budget = active && (task?.status === "running" || task?.waitingReason === "budget") ? task?.budget : null;
  const held = budget && budget.state !== "running" && budget.state !== "warned";
  const waiting = active && (projection?.state === "waiting_user" || projection?.waitingRetry);
  const state = !result
    ? projection
      ? t(DELEGATED_TASK_STATE_LABEL[projection.state])
      : t(placeholder ? "context.stateQueued" : "session.subtaskRunning")
    : ok
      ? t("tasks.stateCompleted")
      : result.error ||
        (result.status === "timeout"
          ? t("session.subtaskTimeout")
          : result.status === "cancelled"
            ? t("session.subtaskCancelled")
            : t("session.subtaskFailed"));
  const tone = active ? (waiting ? "is-waiting" : "is-running")
    : ok || (!result && projection?.state === "completed") ? "is-done"
    : "is-" + (result?.status ?? projection?.state ?? "failed");
  const text = outcome?.text ?? "";

  const rollback = () => {
    setConfirmRollback(false);
    if (!result?.taskId || rollingBack) return;
    setRollingBack(true);
    void delegationRollbackTask(result.taskId)
      .then(done => showToast({ text: t("session.subtaskRollbackDone", { count: done.restored.length }), tone: "ok" }))
      .catch((error: unknown) => showToast({ text: t("workbench.workerControlFailed"), detail: String(error), tone: "error" }))
      .finally(() => setRollingBack(false));
  };

  return (
    <article className={`event-card event-card--subtask ${tone}`} style={agentInkStyle(agentId)}>
      {progress && <div className="subtask-card__progress" title={progress}>{progress}</div>}
      <div className="event-card__type-row">
        <span className="subtask-card__who">{who}</span>
        <span className="subtask-card__role">{t("tasks.subagent")}</span>
        <span className="subtask-card__right">
          {budget && budget.state !== "running" ? (
            <button type="button" className="subtask-card__state worker-budget__toggle"
              aria-expanded={budgetRevision === budget.revision}
              onClick={() => setBudgetRevision(budgetRevision === budget.revision ? null : budget.revision)}>
              {t(budget.state === "warned" ? "budget.near" : budget.state === "paused" ? "budget.onHold"
                : budget.state === "resuming" ? "budget.resuming" : "budget.handoff")}
              <ChevronDown size={12} aria-hidden />
            </button>
          ) : state && (
            <span className="subtask-card__state" title={state}>
              {active && !waiting && <NineDotSpinner compact />}
              {state}
            </span>
          )}
          <MessageTimestamp createdAt={source.createdAt} />
        </span>
      </div>
      {title && (
        <p className="subtask-card__title" title={started?.prompt}>
          {title}
        </p>
      )}
      {text && (
        <ExpandableBody maxHeight={240}>
          <MarkdownBody text={text} />
        </ExpandableBody>
      )}
      {budget && budget.state !== "running" && budgetRevision === budget.revision && task &&
        <WorkerBudget taskId={task.taskId} budget={budget} summary={task.lastSummary} />}
      <div className="subtask-card__footer">
        <span className="subtask-card__meta">
          {route && (
            <span className="subtask-card__route" title={routeHint || undefined}>
              {route}
            </span>
          )}
          {stats && <span className="subtask-card__stats">{stats}</span>}
          {outcome != null && outcome.failedSteps > 0 && (
            <span className="subtask-card__failed" title={t("session.subtaskFailedStepsHint")}>
              {t("session.subtaskFailedSteps", { count: outcome.failedSteps })}
            </span>
          )}
        </span>
        <span className="subtask-card__actions">
          {active && !held && onSend && (
            <Action label={t("session.subtaskReplyPlaceholder")} onClick={() => setReplying((value) => !value)}>
              <MessageSquare size={13} aria-hidden />
            </Action>
          )}
          {active && !held && onInterrupt && (
            <Action label={t("session.subtaskInterrupt")} onClick={onInterrupt}>
              <CirclePause size={13} aria-hidden />
            </Action>
          )}
          {active && onStop && (
            <Action label={t("session.subtaskStop")} onClick={onStop}>
              <Square size={12} aria-hidden />
            </Action>
          )}
          {result && !ok && onRetry && (
            <Action label={t("common.retry")} onClick={onRetry}>
              <RotateCw size={13} aria-hidden />
            </Action>
          )}
          {result?.taskId && result.checkpointBase && result.initiatedBy === "agent" && (
            rollingBack ? <span role="status">{t("workbench.rollbackBusy")}</span> :
            <Action label={t("session.subtaskRollback")} hint={t("session.subtaskRollbackHint")} onClick={() => setConfirmRollback(true)}>
              <Undo2 size={13} aria-hidden />
            </Action>
          )}
          {ok && text && onQuote && (
            <Action label={t("session.quote")} onClick={() => onQuote(text)}>
              <Quote size={13} aria-hidden />
            </Action>
          )}
          {onOpen && !placeholder && (
            <Action label={t("session.subtaskOpen")} onClick={() => onOpen(childSessionId)}>
              <PanelRightOpen size={13} aria-hidden />
            </Action>
          )}
        </span>
      </div>
      {active && !held && replying && onSend && <ReplyBox onSend={onSend} />}
      {confirmRollback && (
        <ConfirmDialog
          title={t("session.subtaskRollback")}
          itemName={title || who}
          description={t("workbench.rollbackConfirm")}
          confirmLabel={t("session.subtaskRollback")}
          onConfirm={rollback}
          onCancel={() => setConfirmRollback(false)}
        />
      )}
    </article>
  );
});
