/**
 * A worker sent out from this dialog, built like a Reply: who, what it was
 * asked, its answer, how it ran. The card is the record — what a running
 * worker is doing right now is the workers dock's job, and its whole
 * conversation opens from here.
 */
import { memo, useMemo, useState, type ReactNode } from "react";
import { CirclePause, MessageSquare, PanelRightOpen, Quote, RotateCw, Square, Undo2 } from "lucide-react";
import { agentDisplayName, agentInkStyle } from "../lib/agentInk";
import { delegationRollbackTask, type ChiefTask } from "../lib/api";
import { useT } from "../lib/i18n";
import { prettyDelegateModelLabel, prettyEffortLabel } from "../lib/modelLabel";
import { observeSubagent } from "../lib/subagentObservation";
import type { SessionEvent } from "../lib/types";
import { readWorkerResult } from "../lib/workerResult";
import { ExpandableBody } from "./ExpandableBody";
import { MarkdownBody } from "./MarkdownBody";
import { MessageTimestamp } from "./MessageTimestamp";
import { NineDotSpinner } from "./NineDotSpinner";
import "./SubtaskCard.css";

type Started = Extract<SessionEvent, { type: "subtask_started" }>;
type Result = Extract<SessionEvent, { type: "subtask_result" }>;

export type SubtaskCardProps = {
  childSessionId: string;
  started?: Started;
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
  return (
    <form
      className="subtask-card__reply"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (!value || busy) return;
        setBusy(true);
        void Promise.resolve(onSend(value))
          .then(() => setText(""))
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
        {t("session.subtaskReplySend")}
      </button>
    </form>
  );
}

export const SubtaskCard = memo(function SubtaskCard({
  childSessionId,
  started,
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

  const waiting = !result && task?.status === "waiting_user";
  const state = !result
    ? waiting
      ? t("session.subagentWaitingHint")
      : t("session.subtaskRunning")
    : ok
      ? ""
      : result.error ||
        (result.status === "timeout"
          ? t("session.subtaskTimeout")
          : result.status === "cancelled"
            ? t("session.subtaskCancelled")
            : t("session.subtaskFailed"));
  const tone = !result ? (waiting ? "is-waiting" : "is-running") : ok ? "is-done" : `is-${result.status}`;
  const text = outcome?.text ?? "";

  const rollback = () => {
    if (!result?.taskId || !window.confirm(t("session.subtaskRollbackConfirm"))) return;
    void delegationRollbackTask(result.taskId)
      .then((done) => window.alert(t("session.subtaskRollbackDone", { count: done.restored.length })))
      .catch((error: unknown) => window.alert(error instanceof Error ? error.message : String(error)));
  };

  return (
    <article className={`event-card event-card--subtask ${tone}`} style={agentInkStyle(agentId)}>
      <div className="event-card__type-row">
        <span className="subtask-card__who">{who}</span>
        <span className="subtask-card__role">{t("tasks.subagent")}</span>
        <span className="subtask-card__right">
          {state && (
            <span className="subtask-card__state" title={state}>
              {!result && !waiting && <NineDotSpinner compact />}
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
          {!result && onSend && (
            <Action label={t("session.subtaskReplyPlaceholder")} onClick={() => setReplying((value) => !value)}>
              <MessageSquare size={13} aria-hidden />
            </Action>
          )}
          {!result && onInterrupt && (
            <Action label={t("session.subtaskInterrupt")} onClick={onInterrupt}>
              <CirclePause size={13} aria-hidden />
            </Action>
          )}
          {!result && onStop && (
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
            <Action label={t("session.subtaskRollback")} hint={t("session.subtaskRollbackHint")} onClick={rollback}>
              <Undo2 size={13} aria-hidden />
            </Action>
          )}
          {ok && text && onQuote && (
            <Action label={t("session.quote")} onClick={() => onQuote(text)}>
              <Quote size={13} aria-hidden />
            </Action>
          )}
          {onOpen && (
            <Action label={t("session.subtaskOpen")} onClick={() => onOpen(childSessionId)}>
              <PanelRightOpen size={13} aria-hidden />
            </Action>
          )}
        </span>
      </div>
      {!result && replying && onSend && <ReplyBox onSend={onSend} />}
    </article>
  );
});
