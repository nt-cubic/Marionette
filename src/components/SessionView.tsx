import { useMemo, useState } from "react";
import { formatTokenCount } from "../lib/sessionStats";
import { sessionProcessAlive } from "../lib/liveSubagents";
import { codexGoalControl, type ChiefTask } from "../lib/api";
import { goalStatusLabel, type CodexGoalSnapshot } from "../lib/acpMeta";
import { type ForkAnchor } from "../lib/sessionFork";
import { type QuotePin } from "../lib/quoteComment";
import { useModelLibrary } from "../lib/modelLibrary";
import { type StaffChatIdentity } from "../lib/staffChat";
import { type StaffChatWork } from "./staff/StaffTaskCard";
import { buildWorkerDock, type WorkerDockRow } from "../lib/workerDock";
import type { BackgroundTaskRow } from "../lib/backgroundTasks";
import { useT } from "../lib/i18n";
import type { AgentConfig, Session, SessionEvent, SessionStatus } from "../lib/types";
import { type StreamPromptHandlers } from "./StreamPromptCard";
import { MarkdownImageCwdContext } from "./MarkdownBody";
import { WorkerDock } from "./WorkerDock";

import { TranscriptView, type UserMessageAnchor } from "./TranscriptView";

export type { ForkAnchor };
export type { UserMessageAnchor };
export { SessionTabs, type BrowserPageTab } from "./SessionTabs";

type SessionViewProps = {
  agent: AgentConfig;
  events: SessionEvent[];
  session: Session;
  /** People-first identity for origin="chief" employee conversations. */
  staffIdentity?: StaffChatIdentity | null;
  /** Employee chat: ledger rows for the work cards, their actions and the starter. */
  staffWork?: StaffChatWork | null;
  /** Sticky auth / outdated-CLI warning for the active agent. */
  authBanner?: string | null;
  bannerKind?: "auth" | "upgrade";
  /** Start native login (browser/CLI). */
  onSignIn?: () => void | Promise<void>;
  signInBusy?: boolean;
  /** Grok: open `grok update` in a console window. */
  onUpdate?: () => void | Promise<void>;
  updateBusy?: boolean;
  onTabSelect?: (session: Session) => void;
  onTabClose?: (sessionId: string) => void;
  onNewTab?: () => void;
  onSessionStatusChange?: (status: SessionStatus) => void;
  onCapabilities?: (caps: import("../lib/types").CapabilitySnapshot | null) => void;
  /** P2-UX-4: edit You → truncate following + resend. */
  onEditResend?: (anchor: UserMessageAnchor, newText: string) => void | Promise<void>;
  /** Fork: copy this dialog up to that reply into a new session. */
  onForkReply?: (anchor: ForkAnchor) => void;
  /** Hand a reply to another dialog, or get one to watch this one. */
  onShareReply?: (text: string, at: { x: number; y: number }) => void;
  /** This dialog watches another: send a remark back to it. */
  sendBack?: { label: string; run: (text: string) => void } | null;
  onOpenRelaySource?: (sessionId: string) => void;
  /** Last ACP activity ms for this session (heartbeat / stale). */
  lastActivityAt?: number | null;
  /** Codex goal snapshot from `_meta.jetbrains.air.goal` (null = none). */
  goal?: CodexGoalSnapshot | null;
  /** Pending inline quote-comments for this dialog (sent with Composer text). */
  quotePins?: QuotePin[];
  onQuotePinsChange?: (pins: QuotePin[]) => void;
  /** Interrupt the live turn (same as Esc×2 / ■). */
  onInterrupt?: () => void | Promise<void>;
  /** Project id for on-demand workspace diffs in editing-tool cards. */
  projectId?: string;
  /** After a delivery-card undo, refresh the Changed Files panel. */
  onFilesRestored?: () => void;
  /** All live events (for expanding @-delegate child streams). */
  allEvents?: SessionEvent[];
  onSubtaskStop?: (childSessionId: string) => void;
  /** AI 派活的运行卡按任务取消（不能只取消回合：额度午休中没有回合可取消）。 */
  onAgentSubtaskStop?: (taskId: string) => void;
  /** AI 派活：只打断当前回合，任务保留为「等你指示」。 */
  onAgentSubtaskInterrupt?: (taskId: string) => void | Promise<void>;
  /** AI 派活：给 worker 发消息（默认打断后发送）。 */
  onAgentSubtaskSend?: (taskId: string, text: string) => void | Promise<void>;
  /** Open a worker only when the user asks to inspect it. */
  onAgentSubtaskOpen?: (childSessionId: string) => void;
  delegateTasks?: ReadonlyMap<string, ChiefTask>;
  /** App-wide background rows; the workers dock picks this dialog's own. */
  backgroundTasks?: readonly BackgroundTaskRow[];
  onSubtaskQuote?: (summary: string) => void;
  /** 头部还有未加载的转录历史（尾部优先加载）→ 顶部渲染「加载更早」。 */
  olderCount?: number;
  olderLoading?: boolean;
  onLoadOlder?: () => void;
  onSubtaskRetry?: (childSessionId: string) => void;
  /** Live Plan / Ask waiter — interactive while pending, otherwise a settled card. */
  streamPrompt?: StreamPromptHandlers;
  webReplyWidthPercent?: number;
  onWebReplyWidthChange?: (width: number) => void;
};

export function SessionView({
  agent,
  events,
  session,
  staffIdentity = null,
  staffWork = null,
  authBanner = null,
  bannerKind = "auth",
  onSignIn,
  signInBusy = false,
  onUpdate,
  updateBusy = false,
  onEditResend,
  onForkReply,
  onShareReply,
  sendBack = null,
  onOpenRelaySource,
  lastActivityAt = null,
  goal = null,
  quotePins = [],
  onQuotePinsChange,
  onInterrupt,
  projectId,
  onFilesRestored,
  allEvents = [],
  onSubtaskStop,
  onAgentSubtaskStop,
  onAgentSubtaskInterrupt,
  onAgentSubtaskSend,
  onAgentSubtaskOpen,
  delegateTasks,
  backgroundTasks,
  onSubtaskQuote,
  onSubtaskRetry,
  streamPrompt,
  webReplyWidthPercent = 85,
  onWebReplyWidthChange,
  olderCount = 0,
  olderLoading = false,
  onLoadOlder,
}: SessionViewProps) {
  const t = useT();
  const { sources: modelSources } = useModelLibrary(false);

  /** childSessionId → result event (latest wins). */
  const subtaskResults = useMemo(() => {
    const map = new Map<string, Extract<SessionEvent, { type: "subtask_result" }>>();
    for (const e of events) {
      if (e.type === "subtask_result" && e.childSessionId) {
        map.set(e.childSessionId, e);
      }
    }
    return map;
  }, [events]);

  const dockRows = useMemo(
    () =>
      staffIdentity
        ? []
        : buildWorkerDock({
            sessionId: session.id,
            allEvents,
            tasks: delegateTasks?.values(),
            background: backgroundTasks,
            processAlive: sessionProcessAlive(session.status),
          }),
    [allEvents, backgroundTasks, delegateTasks, session.id, session.status, staffIdentity],
  );
  const openDockRow = (row: WorkerDockRow) => {
    if (row.workerSessionId) {
      onAgentSubtaskOpen?.(row.workerSessionId);
      return;
    }
    // A native subagent lives inside this process: its card is all there is.
    const id = row.toolKey?.replace(/^codex:/, "");
    if (!id) return;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]!;
      if (event.type !== "tool_call") continue;
      if (event.toolCallId !== id && event.createdAt !== id && !event.input?.includes(id)) continue;
      window.dispatchEvent(
        new CustomEvent("marionette-locate-seen", {
          detail: {
            sessionId: session.id,
            ref: { type: "tool_call", toolCallId: event.toolCallId, createdAt: event.createdAt },
          },
        }),
      );
      return;
    }
  };
  const stopDockRow = (row: WorkerDockRow) => {
    if (row.taskId) onAgentSubtaskStop?.(row.taskId);
    else if (row.workerSessionId) onSubtaskStop?.(row.workerSessionId);
  };

  return (
    <section className="session-view" aria-label="Session view">

      {authBanner && (
        <div
          className={`session-auth-banner${bannerKind === "upgrade" ? " session-auth-banner--upgrade" : ""}`}
          role="status"
        >
          <div className="session-auth-banner__copy">
            <strong>{bannerKind === "upgrade" ? t("session.needsUpdate") : t("session.needsLogin")}</strong>
            <span>{authBanner}</span>
          </div>
          {bannerKind === "upgrade" && onUpdate ? (
            <button
              className="session-auth-banner__button"
              type="button"
              disabled={updateBusy}
              onClick={() => void onUpdate()}
            >
              {updateBusy ? t("session.openingUpdate") : t("session.updateAgent", { name: agent.label })}
            </button>
          ) : onSignIn ? (
            <button
              className="session-auth-banner__button"
              type="button"
              disabled={signInBusy}
              onClick={() => void onSignIn()}
            >
              {signInBusy ? t("session.openingLogin") : t("session.loginWithAgent", { name: agent.label })}
            </button>
          ) : null}
        </div>
      )}

      {goal && <GoalStrip goal={goal} sessionId={session.id} />}

      <div className="session-stage">
        <MarkdownImageCwdContext.Provider value={session.cwd ?? null}>
        <div className="session-stage__clean">
          <TranscriptView
            agent={agent}
            session={session}
            events={events}
            staffIdentity={staffIdentity}
            staffWork={staffWork}
            authBanner={authBanner}
            bannerKind={bannerKind}
            onSignIn={onSignIn}
            signInBusy={signInBusy}
            onUpdate={onUpdate}
            updateBusy={updateBusy}
            onEditResend={onEditResend}
            onForkReply={onForkReply}
            onShareReply={onShareReply}
            sendBack={sendBack}
            onOpenRelaySource={onOpenRelaySource}
            lastActivityAt={lastActivityAt}
            longRunning={goal?.status === "active"}
            quotePins={quotePins}
            onQuotePinsChange={onQuotePinsChange}
            onInterrupt={onInterrupt}
            projectId={projectId}
            onFilesRestored={onFilesRestored}
            allEvents={allEvents}
            subtaskResults={subtaskResults}
            onSubtaskStop={onSubtaskStop}
            onAgentSubtaskStop={onAgentSubtaskStop}
            onAgentSubtaskInterrupt={onAgentSubtaskInterrupt}
            onAgentSubtaskSend={onAgentSubtaskSend}
            onAgentSubtaskOpen={onAgentSubtaskOpen}
            delegateTasks={delegateTasks}
            modelSources={modelSources}
            onSubtaskQuote={onSubtaskQuote}
            onSubtaskRetry={onSubtaskRetry}
            streamPrompt={streamPrompt}
            webReplyWidthPercent={webReplyWidthPercent}
            onWebReplyWidthChange={onWebReplyWidthChange}
            olderCount={olderCount}
            olderLoading={olderLoading}
            onLoadOlder={onLoadOlder}
          />
        </div>
        </MarkdownImageCwdContext.Provider>
      </div>
      <WorkerDock
        key={session.id}
        rows={dockRows}
        fallbackAgentId={session.agentId}
        onOpen={openDockRow}
        onStop={stopDockRow}
      />
    </section>
  );
}

/**
 * Codex goal / persistent strip.
 *
 * Persistent mode keeps a turn open for a long time; the goal is the one piece
 * of state the user needs in front of them (what is it working toward, is it
 * still going, how much has it spent). Pause / resume / clear go over the
 * adapter's `_session/goal` extension; the snapshot comes back as an event.
 */
function GoalStrip({ goal, sessionId }: { goal: CodexGoalSnapshot; sessionId: string }) {
  const t = useT();
  const [busy, setBusy] = useState<"pause" | "resume" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status = goal.status.trim().toLowerCase();
  const running = status === "active";
  const paused = status === "paused";
  const run = (action: "pause" | "resume" | "clear") => {
    if (busy) return;
    setBusy(action);
    setError(null);
    void codexGoalControl(sessionId, action)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(null));
  };
  const used =
    goal.tokensUsed != null
      ? goal.tokenBudget != null && goal.tokenBudget > 0
        ? `${formatTokenCount(goal.tokensUsed)}/${formatTokenCount(goal.tokenBudget)}`
        : formatTokenCount(goal.tokensUsed)
      : null;
  const elapsed = (() => {
    const seconds = goal.timeUsedSeconds;
    if (seconds == null || seconds <= 0) return null;
    const totalMinutes = Math.floor(seconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${Math.max(1, totalMinutes)}m`;
  })();
  return (
    <div
      className={`session-goal${running ? " is-active" : ""}${paused ? " is-paused" : ""}`}
      role="status"
    >
      <span className="session-goal__mark" aria-hidden>
        ∞
      </span>
      <div className="session-goal__copy">
        <span className="session-goal__label">
          {t("session.goalLabel")} · {goalStatusLabel(status)}
          {used ? <span className="session-goal__meta"> · {used}</span> : null}
          {elapsed ? <span className="session-goal__meta"> · {elapsed}</span> : null}
        </span>
        <span className="session-goal__objective" title={goal.objective}>
          {goal.objective}
        </span>
        {error && <span className="session-goal__error">{error}</span>}
      </div>
      <div className="session-goal__actions">
        {running && (
          <button
            type="button"
            className="session-goal__button"
            disabled={busy != null}
            onClick={() => run("pause")}
          >
            {t("session.goalPause")}
          </button>
        )}
        {paused && (
          <button
            type="button"
            className="session-goal__button"
            disabled={busy != null}
            onClick={() => run("resume")}
          >
            {t("session.goalResume")}
          </button>
        )}
        <button
          type="button"
          className="session-goal__button session-goal__button--quiet"
          disabled={busy != null}
          onClick={() => run("clear")}
        >
          {t("session.goalClear")}
        </button>
      </div>
    </div>
  );
}
