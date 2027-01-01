import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { Merge, PanelLeft, PanelRight, UsersRound, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, memo, type CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import { agents, projects, sessions } from "../lib/mockData";
import { previewScene, sceneAgents, sceneGreetingCapabilities, scenePlanBySession, sceneProjects, sceneSessions, SCENE_SESSION_GREET_ID } from "../lib/mockScene";
import {
  collapseIntermediateAssistantAsThought,
  extractAcpSessionTitle,
  extractAcpUpdateText,
  extractAcpUserText,
  findLastIndexForSession,
  findLastTurnContentIndexForSession,
  getSessionUpdate,
  getSessionUpdateKind,
  sealOpenAssistantReplies,
  sessionNoticeEvent,
  turnEndedSilently,
  metaFromLastUser,
  userMessageEvent,
} from "../lib/acpTranscript";
import {
  isChiefOrigin,
  maxSeqOf,
  mergeUserEcho,
  shouldFlushUserEcho,
  transcriptMaxCreatedAtMs,
  teeRetryStartCursor,
  TEE_RETRY_SEGMENT,
  type ChiefTeeEvent,
  type ChiefTeeHealth,
} from "../lib/chiefTee";
import { useSessionRails } from "./useSessionRails";
import { planColdStartReplay } from "../lib/coldStartReplay";
import {
  createFrameProbe,
  FRAME_PING_INTERVAL_MS,
  type FrameProbe,
  type FrameProbeState,
} from "../lib/frameProbe";
import {
  REENTRY_IDLE_MS,
  sealAgentSegmentForIdle,
  shouldArmAgentReentry,
  showsAgentWorking,
} from "../lib/agentReentry";
import {
  chunkKindFromRole,
  flushShadowsIntoPaintSet,
  paintSet,
  shouldPublishChunk,
  unfinishedDelegateChildrenFromMeta,
} from "../lib/acpRenderBudget";
import { engineQuota as fetchEngineQuota } from "../lib/api";
import { initialQuotaSnapshot, receiveEngineQuota } from "../lib/quotaCache";
import {
  isGlobalQuotaFresh,
  loadGlobalQuota,
  mergeGlobalFamilyWindows,
  mergeGlobalProviderProbe,
  saveGlobalQuota,
  type GlobalQuotaState,
} from "../lib/globalQuota";
import { TELEGRAM_COMMAND_EVENT, telegramRemoteResult, type TelegramCommand } from "../lib/api";
import { invalidateBridgeModels } from "../lib/bridge";
import { useLatestCallback } from "../lib/useLatestCallback";
import { withinShelfDeadline } from "../lib/shelfRead";
import { noteAsk, type PreparedSend } from "../lib/links";
import { RelayRefusal, reportDelivery, withdrawDeliveries } from "../lib/relayDelivery";
import { useConversationLinks } from "./useConversationLinks";
import { useSendQueues, useScheduledDelivery } from "./useSendQueues";
import { useSessionRemoval } from "./useSessionRemoval";
import { useProjectSharing } from "./useProjectSharing";
import { useShelfRecovery } from "./useShelfRecovery";
import { useLiveShelf } from "./useLiveShelf";
import { indexMerge } from "../lib/liveShelf";
import { draftRevision } from "../lib/promptDraft";
import { whilePreparingPrompt } from "../lib/promptPreparation";
import { mergeStartupProjects, mergeStartupSessions, startupInteractionChanged } from "../lib/shelfStartupMerge";
import type { ComposerChipSnapshot, DeliveryTicket, QueuedSend } from "../lib/sendQueues";
import { useComposerPrefill } from "./useComposerPrefill";
import { usePromptEditors } from "./usePromptEditors";
import { useSearchJump } from "./useSearchJump";
import { SearchExcerpt } from "../components/SearchExcerpt";
import { bridgeGetBinding } from "../lib/api";
import { prepareReviewSession } from "../lib/reviewSession";
import { checkReviewRoute, checkReviewSession, isReadOnlyMode, type ReviewModel } from "../lib/reviewTargets";
import { startAcpInbox } from "./acp/acpInbox";
import { createDeliveryIssues, interruptedReply, type DeliveryRetry } from "../lib/deliveryIssues";
import { DeliveryNotice } from "../components/DeliveryNotice";
import { applyPromptEvent, dropPromptCardsForSession, usePromptCards } from "./usePromptCards";
import { oneTimeRefusal } from "../lib/permissionPlan";
import {
  CANCEL_ACK_GRACE_MS,
  createTurnBook,
  forgetTurn,
  isTurnCompleteMethod,
  releaseTurnSlotWaiters,
  TURN_SLOT_WAIT_MS,
  turnStopReason,
  waitForTurnSlot,
} from "./acp/turnBook";
import { getCachedAgentVersions } from "../lib/agentVersionCache";
import { buildDiagnosticUiState, type DiagnosticUiState } from "../lib/diagnostics";
import { lastCapturedUiError } from "../lib/diagnosticCapture";
import { addProject, appendDebugLog, loadTranscriptPageStrict, settleStaleSessions, buildDiagnosticBundle, applyAppUpdateAndRelaunch, beginWorkspaceSnapshot, cancelAcpSession, checkAppUpdate, checkOutsideProjectPaths, createChildSession, createSession as createSessionApi, createChatSession, deleteProject as deleteProjectApi, deleteSession as deleteSessionApi, discardWorkspaceSnapshot, downloadAppUpdate, endWorkspaceSnapshot, getDefaultFolder, generateHandoff, getProxyConfig, getChangedFiles, getCurrentBranch, getFileDiff, getSessionCapabilities, grantWorkspaceRoot, isTauriRuntime, killAcpTerminal, listAcpTerminals, listAcpTerminalOutputs, listAgents, listProjects, listSessions, listTodos, loadTranscript, loadTranscriptPage, loadTranscriptWindow, listChatSessions, OPEN_PATH_EVENT, openHere, listProjectSessions, probeAcpBilling, probeAgentAuth, probeProviderUsage, projectContextPrompt, quitApp, refreshExternalSessions, reorderProjects as reorderProjectsApi, revealInFileManager, openExternal, saveTodos, setUiLocale, sendAcpPrompt, setProxyConfig, setSessionPinned, setSessionMuted, setSessionPresentation, startAcpSession, startAgentLogin, TELEGRAM_INBOUND_EVENT, telegramAck, type TelegramInbound, stopAcpSession, takeLaunchOpenPath, takePendingOpenPath, testProxy, trimSessionWorkingSet, updateAcpSession, updateSessionAgent, updateSessionLabel, updateSessionPrefs, updateSessionStatus, writeTranscript, chiefTeeConsume, chiefTeeCursor, chiefTeeReplay, chiefTeeHealth, chiefTeeReplaySegment, chiefTaskCancel, chiefTaskResume, chiefTaskSend, resolveLinkTarget, type ChiefTask, requestCheapSessionTitle, keepAwakeSet, transcriptSearch, type AppUpdateInfo, type OutsidePath, type TurnSnapshotEnd, type TurnSnapshotStart, CHAT_PROJECT_ID, DELEGATE_TASK_EVENT, type DelegateTaskEventPayload, delegationEnabled, setDelegationEnabled, delegationCancelTask, delegationInterruptTask, delegationSendTask } from "../lib/api";
import {
  bindDetachedWindowReaper,
  DETACHED_HIDDEN_EVENT,
  DETACHED_READY_EVENT,
  focusDetachedWindow,
  hideDetachedSurfaceWindow,
  hideDetachedWindowForSession,
  listenMergeBackRequests,
  listenMergeHighlights,
  listVisibleDetachedSessionIds,
  openDetachedSessionWindow,
  openDetachedSurfaceWindow,
  readDetachedSessionId,
  readDetachedSurface,
  readMainDropClient,
  requestMergeBack,
  requestSurfaceMergeBack,
  sessionIdFromDetachedLabel,
  setDetachedSessionOwner,
  setStreamInterests,
  shouldHandleAcpSession,
  type DetachedReadyPayload,
  type DetachedSurfaceRef,
} from "../lib/detachedWindow";
import { broadcastSessionPatch, listenSessionPatches } from "../lib/sessionBus";
import { createSessionStatusWriter } from "../lib/sessionStatusWriter";
import {
  coldSessionIdsFromMap,
  collectHotSessionIds,
} from "../lib/memoryHygiene";
import { agentAuthSpec } from "../lib/agentAuth";
import type { AcpEvent, AvailableCommand, CapabilitySnapshot, ChangedFile, HandoffResult, Project, ProxyConfig, ProxyTestResult, Session, SessionComposerPrefs, SessionEvent, SessionViewMode, TurnStats, UsageSnapshot, UsageWindow } from "../lib/types";
import {
  applyGrokLiveContext,
  applyModelContextSize,
  buildTurnStats,
  buildUsageSnapshot,
  cumulativeFromEvents,
  emptyGrokTurnUsage,
  extractTurnCostUsd,
  extractUsageFromAcpData,
  emptySessionUsage,
  extractTurnTokens,
  grokTurnUsageToTurnTokens,
  mergeGrokBilling,
  mergeGrokCallUsage,
  mergeAcpQuotaStatus,
  mergeProviderProbe,
  mergeUsageFromAcp,
  mergeUsageFromPromptResult,
  mergeUsageFromText,
  parseGrokCallUsage,
  usageLimitCommandForAgent,
  type SessionUsageState,
} from "../lib/usage";
import { runUsageProbe } from "../lib/usageRefresh";
import { recordTurnUsage, appendTurnSessionRow, applyTurnGitEdits } from "../lib/usageLedger";
import { isDeepSeekPeak } from "../lib/tokenPrices";
import { digestTurn } from "../lib/usageDigest";
import { useSeenImages } from "../lib/useSeenImages";
import { useImageInput } from "../components/useImageInput";
import { findSeenEventIndex, type SeenImage } from "../lib/seenImages";
import { prettyModelTrigger } from "../lib/modelLabel";
import { ImageAnnotator, SeenImageViewer, SettingsContent } from "../components/DeferredDialogs";
import { SettingsWorkspace } from "../components/SettingsWorkspace";
import { useSettingsNavigation } from "./useSettingsNavigation";
const UsageAnalysisDialog = lazy(() =>
  import("../components/UsageAnalysisDialog").then((m) => ({ default: m.UsageAnalysisDialog })),
);
const CheapTextSettingsDialog = lazy(() =>
  import("../components/CheapTextSettingsDialog").then((m) => ({ default: m.CheapTextSettingsDialog })),
);
const UsagePage = lazy(() =>
  import("../components/UsagePage").then((m) => ({ default: m.UsagePage })),
);
const DiffPage = lazy(() =>
  import("../components/DiffPage").then((m) => ({ default: m.DiffPage })),
);
import {
  bindDesktopNotifyFocusHandlers,
  subscribeDesktopNotify,
  cancelScheduledDesktopNotify,
  DESKTOP_NOTIFY_SETTLE_MS,
  isDesktopNotifyEnabled,
  raiseDesktopNotify,
  scheduleDesktopNotify,
  setDesktopNotifyEnabled,
} from "../lib/desktopNotify";
import {
  readWindowBehaviorPrefs,
  syncWindowBehavior,
  toggleAutoHideOnClose,
} from "../lib/windowBehavior";
const MemoBox = lazy(() =>
  import("../components/MemoBox").then((m) => ({ default: m.MemoBox })),
);
const CouncilPage = lazy(() =>
  import("../components/CouncilPage").then((m) => ({ default: m.CouncilPage })),
);
import { discardDocDraft, DocPage } from "../components/DocPage";
import { isDocPath, openInDocTabIfEligible, setDocTabOpener } from "../lib/openFile";
import { setBrowserLinkOpener } from "../lib/openBrowserLink";
const BrowserPage = lazy(() =>
  import("../components/BrowserPage").then((m) => ({ default: m.BrowserPage })),
);
const BrowserPermissionDialog = lazy(() =>
  import("../components/BrowserPage").then((m) => ({ default: m.BrowserPermissionDialog })),
);
const ComputerShareDialog = lazy(() =>
  import("../components/ComputerShareDialog").then((m) => ({ default: m.ComputerShareDialog })),
);
import { ConfirmDialog } from "../components/ConfirmDialog";
const StaffHireDialog = lazy(() =>
  import("../components/StaffHireDialog").then((m) => ({ default: m.StaffHireDialog })),
);
const DelegationRoutingDialog = lazy(() =>
  import("../components/DelegationRoutingDialog").then((m) => ({ default: m.DelegationRoutingDialog })),
);
import {
  staffDraftFromProfile,
  staffForSession,
} from "../lib/staffUi";
import { isStaffChatSession, staffChatIdentity } from "../lib/staffChat";
import { staffDeliverablePath } from "../lib/staffWorkbench";
import type { StaffChatWork } from "../components/staff/StaffTaskCard";
import { useStaffController, type StaffSessionReady } from "./useStaffController";

/** 员工聊天还没有任何账本行时的空列表（保持引用稳定，单元 memo 才不白算）。 */
const NO_STAFF_TASKS: ChiefTask[] = [];

/** E2E bisect flag: the dev hook opened a tab without activating the page. */
let browserAutoOpenSuppressActivate = false;
import {
  browserCloseTab,
  browserCloseTabsForSession,
  browserCleanupIdleTabs,
  browserHandoffRespond,
  browserOpenTab,
  browserProbeLoopbackUrl,
  browserPermissionRespond,
  browserShareTab,
  browserTouchTab,
  browserListTabs,
  onBrowserHandoff,
  onBrowserPermission,
  onBrowserTabs,
  type BrowserPermissionRequest,
  type BrowserHandoffRequest,
  type BrowserTab,
} from "../lib/browserTabs";
import {
  readDevServerPreference,
  saveDevServerPreference,
} from "../lib/devServer";
import {
  nextBrowserIdleMinutes,
  readBrowserIdleMinutes,
  saveBrowserIdleMinutes,
} from "../lib/browserPrefs";
import type {
  BrowserPickModes,
  BrowserPickRowsByTab,
} from "../lib/browserPick";
import {
  browserPageTabId,
  browserTabPageId,
  browserTabToOpenInWorkspace,
  documentSurfaceTabId,
} from "../lib/workspaceSurface";
import { memoList, memoPrompt } from "../lib/memos";
import { installPageDragSourceTracker } from "../lib/dragText";
import {
  autoSettleSessionIds,
  autoWakeSnoozedSessionIds,
  DEFAULT_SESSION_QUIET_MS,
  isDelegatedWorkerSession,
  splitShelfChatSessions,
  withoutGhostProjects,
  type SessionPresentationSignals,
  type SessionPresentationState,
} from "../lib/sessionGroups";
import {
  loadManualUnreadIds,
  pruneManualUnreadIds,
  withManualUnread,
} from "../lib/sessionMarks";
import {
  needsYouOrder,
  nextCloseGuardAt,
  nextNeedsYouId,
  tabCloseAllowed,
} from "../lib/sessionNav";
import { parseAvailableCommandsUpdate } from "../lib/slashCommands";
import type { PlanEntry } from "../lib/acpPlan";
import { parseAcpPlanUpdate } from "../lib/acpPlan";
import {
  askPromptEvent,
  expirePendingPrompts,
  planPromptEvent,
  promptCardOnRail,
  sessionHidesComposer,
  upsertPromptEvent,
} from "../lib/interactionEvents";
import {
  absorbPlanIntoTodos,
  formatAiUpdatePrompt,
  formatTodosForPrompt,
  parseMarionetteTodoFence,
  planToProposed,
  previewMergeFromAi,
  type TodoItem,
} from "../lib/todos";
import {
  clampEffortIdToLiveMenu,
  expandAcpConfigAttempts,
  mergeAcpCapabilities,
  normalizeAgentModeId,
} from "../lib/acpSupplements";
import {
  attachmentFromPath,
  formatImageMarksForSend,
  imagePathKey,
  type ImageAttachment,
} from "../lib/imageAttachments";
import { foldSessionStats, measureTurnDecodeMs } from "../lib/sessionStats";
import { sessionChangeLines } from "../lib/sessionInfo";
import { railEnvironment } from "../lib/sessionInfoRail";
import { reviewLocalServices, serviceKey, serviceRowsForSession, servicesForSession, type LocalService } from "../lib/localServices";
import { DEV_SERVER_PREFERENCE_CHANGED, normalizeLoopbackService } from "../lib/devServer";
import { isRuntimeMetadataOnly } from "../lib/markdownText";
import {
  isInjectedPromptText,
  parseTranscriptEvents,
  persistableEventsForSession,
  shouldAutoRenameLabel,
  stripInjectedPromptText,
  titleFromUserText,
} from "../lib/transcript";
import {
  activityHealth,
  isSubagentTool,
  isToolInProgress,
} from "../lib/activityHealth";
import {
  buildHistoryInjection,
  pendingHandoff,
  withHandoffAttachment,
  withHistoryInjection,
} from "../lib/sessionHistory";
import { formatPinsForSend } from "../lib/quoteComment";
import { findLinkTargets } from "../lib/linkTargets";
import { SPEC_ACTION_EVENT } from "../lib/specSchema";
import {
  classifyAgentError,
  formatAcpRpcError,
  formatClassifiedError,
  formatThrownAcpError,
  isCancelAckPendingError,
  isSessionNotRunningError,
  isTurnInFlightError,
  PromptNotSent,
} from "../lib/errors";
import { prettyModelLabel } from "../lib/modelLabel";
import { effortSummary } from "../lib/effortScale";
import { classifyToolCall } from "../lib/turnActivity";
import { selectTurnWorkspaceChanges, type TurnWorkspaceChange } from "../lib/turnDelivery";
import {
  clearUsageScheduleRequest,
  readUsageScheduleRequests,
  schedulePayloadSendArgs,
  type ScheduleAfterResetPayload,
} from "../lib/usageSchedule";
import {
  flushQuestionAttachmentFollowUps,
  forgetQuestionAttachmentFollowUps,
} from "../lib/questionAttachments";
import { parseLaunchHandoffPayload, type LaunchHandoff } from "../lib/launchHandoff";
import { useWorkspaceAreaFocus } from "../lib/areaFocus";
import { useAgentMaintenance, type ReleaseBlock } from "./useAgentMaintenance";
import { usePromptLinks, type LinkHandoff } from "./usePromptLinks";
import { captureShortcutMatchesEvent } from "../lib/captureShortcut";
const WindowCaptureDialog = lazy(() =>
  import("../components/WindowCaptureDialog").then((m) => ({ default: m.WindowCaptureDialog })),
);
import type { WindowCaptureDraftPayload } from "../lib/windowCapture";
import { getLastUsedDefaults } from "../lib/recentModels";
import {
  isAccountPrefTransientlyMissing,
  isBridgePrefTransientlyMissing,
} from "../lib/capabilityDrift";
import {
  loadUiRestore,
  pickRestoredSession,
  pendingWorkspaceTabs,
  recoverBackgroundTabs,
  workspaceView,
  saveUiRestore,
  saveClosedTabs,
  loadClosedTabs,
  type UiRestoreSnapshot,
} from "../lib/uiRestore";
import {
  MAX_PANES,
  MEMO_TAB_ID,
  activateTab,
  addTabToPane,
  adoptExternalSession,
  closeTab,
  closeTabs,
  collectLeaves,
  documentTabPath,
  emptyWorkspace,
  findPane,
  focusPane,
  focusSession,
  focusedSessionTabIndex,
  hitTestDropZone,
  isSurfaceTabId,
  leafCount,
  migrateFromFlat,
  moveTab,
  openSessionIds as tabIdsFromTree,
  openTabIds,
  paneOfSession,
  popOutTab,
  resizeSplit,
  serialize,
  setPaneCollapsedGroups,
  splitPane,
  splitTabKind,
  visibleSessionIds as visibleIdsFromTree,
  type DropEdge,
  type DropKind,
  type HitTestInput,
  type SplitWorkspaceState,
} from "../lib/splitWorkspace";
import { planDeletedSessionTabs } from "../lib/sessionDeletion";
import { planBatchClose } from "../lib/tabMenu";
import type { QuotePin } from "../lib/quoteComment";
import { canPark, lastActiveMs, shouldAutoSuspend, TRIM_QUIET_MS, TRIM_REPEAT_MS } from "../lib/sessionSuspend";
import { listLiveSubagents, noteWorkerHistory, sessionHasLiveSubagents, sessionProcessAlive } from "../lib/liveSubagents";
import { forkCopyEvents, forkCutIndex } from "../lib/sessionFork";
import { type AskQuestionPrompt } from "../components/AskQuestionCard";
import { buildBackgroundTaskRows } from "../lib/backgroundTasks";
import { SessionWorkers } from "../components/SessionWorkers";
import { stopTarget } from "../lib/sessionWorkers";
import {
  delegateCardFor,
  delegateGoalEventForStartedTask,
  ensureDelegateGoalEvent,
} from "../lib/delegateCards";
import type { AcpTerminalRow } from "../lib/api";
import { Composer } from "../components/Composer";
import { ConversationEntry } from "../components/ConversationEntry";
import { AddProjectDialog } from "../components/AddProjectDialog";
import { mergeProjectSessions, projectIsClosing, recentProjectSession, removeProjectRegistration, upsertProject } from "../lib/projectLifecycle";
import { createAppUpdateChecks } from "../lib/appUpdateChecks";
import { createProjectOrderWriter } from "../lib/projectOrderWriter";
import { DelegateRetries, applyRetryModel, bindRetryCard, retryCard, type RetryJob } from "../lib/delegateRetry";
import { isAcpTranscriptMethod, parseCodexGoalSnapshot, type CodexGoalSnapshot } from "../lib/acpMeta";
import { ContextPanel } from "../components/ContextPanel";
import { PermissionDialog } from "../components/PermissionDialog";
import { PathGrantDialog } from "../components/PathGrantDialog";
import { UnifiedDiffView } from "../components/UnifiedDiffView";
import { useProjectSpaces } from "./useProjectSpaces";
import { createSpaceSession } from "../lib/api";
import { reflectSpaces, type Space } from "../lib/projectSpaces";
import { ProjectShelf } from "../components/ProjectShelf";
import { CommandPalette } from "../components/CommandPalette";
import { GettingStartedGuide } from "../components/GettingStartedGuide";
import { openModelSettings } from "../lib/modelSettings";
const DiagnosticDialog = lazy(() =>
  import("../components/DiagnosticDialog").then((m) => ({ default: m.DiagnosticDialog })),
);
import { withViewTransition } from "../lib/viewTransition";
import { ToastStack } from "../components/ToastStack";
import { SessionTabs, SessionView, type ForkAnchor, type UserMessageAnchor } from "../components/SessionView";
import { TeeLossNotice, type TeeRetryStatus } from "../components/TeeLossNotice";
// 侧栏/标签栏是流式期间的重渲大户：memo 化 + useLatestCallback 稳定回调，
// eventsTick（20-50Hz）bump 时不再波及整棵侧栏树（审计 2026-10-24 P1-A）。
const MemoProjectShelf = memo(ProjectShelf);
const MemoSessionTabs = memo(SessionTabs);
import {
  SplitWorkspace,
  collectDropGeometry,
  dropKindsEqual,
  ghostHintForDrop,
} from "../components/SplitWorkspace";
import { SplitDropOverlay } from "../components/SplitDropOverlay";
import { WindowControls } from "../components/WindowControls";
import { initScrollbarAutoHide } from "../lib/scrollbarAutoHide";
import { applyLocale, getLocale, nextLocale, useLocale, useT } from "../lib/i18n";
import { showToast, dismissToast } from "../lib/toast";
import { copyText } from "../lib/clipboard";
import { clearHoldNextSendScroll, holdNextSendScroll } from "../lib/transcriptScroll";
import { checkpointComposerBeforeClose, composerInputVersion, discardComposerDraft, rememberSubmittedDraft, restoreHeldDraft, returnSubmittedDraft, stagedComposerDraft, transferEmptyDraft } from "../lib/composerBuffer";
import { getCachedDelegationSnapshot } from "../lib/subagentPresets";
import { subagentPolicy } from "../lib/delegate";
import { planMessageEdit, type MessageEdit } from "../lib/messageEdit";
import { editedPrompt, promptSummary } from "../lib/promptPresentation";
import { beginSessionTransition, isProcessStreamFailure, processExitAction, sessionTransition } from "../lib/sessionTransition";
import { sessionRecency } from "../lib/sessionOrder";
import { TranscriptPager, completePage, type HistoryHead } from "../lib/transcriptPaging";
import { removePromptHistory } from "../lib/promptHistory";
import { reclaimablePrompt, removeReclaimedPrompt } from "../lib/turnReclaim";
import { chordMatchesEvent, effectiveChord } from "../lib/keybindings";
import { exportSessionMarkdown } from "../lib/exportTranscript";
import { ViewBoundary } from "../components/ViewBoundary";
import { useWorkerSessions } from "./useWorkerSessions";
import { PendingMessages } from "../components/PendingMessages";
import { RailResizer } from "../components/RailResizer";
import { DOCK_WIDTH, useWorkspaceRails } from "./useWorkspaceRails";
import { canSelectAgent, isMaintainingAgent, localAgentAfterScan, startAgentEnvironment, useFirstAvailableAgentId } from "../lib/agentEnvironment";
import { requestOpenEngine, requestOpenSettings } from "../lib/shellActions";
import { useAppearance, type Scheme, type Style } from "../lib/appearance";

/** Popped-out dialog windows load `?detached=<sessionId>`. */
const DETACHED_SESSION_ID = readDetachedSessionId();
/** Torn-out memo/document panels load `?detachedSurface=…` (2026-11-18). */
const DETACHED_SURFACE = readDetachedSurface();
const IS_DETACHED_WINDOW = Boolean(DETACHED_SESSION_ID);

type AgentBannerKind = "auth" | "upgrade";

/** Keep native title/taskbar details readable when an agent returns JSON. */
function compactNotifyDetail(value: string | null | undefined, max = 160): string {
  const compact = value?.replace(/\s+/g, " ").trim() ?? "";
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

const quotaToastAt = new Map<string, number>();

function showQuotaLimitToast(
  classified: { kind: string; title: string; actionHint?: string },
  sessionId: string,
  sessionLabel?: string | null,
): void {
  if (classified.kind !== "limit") return;
  const now = Date.now();
  if (now - (quotaToastAt.get(sessionId) ?? 0) < 5000) return;
  quotaToastAt.set(sessionId, now);
  if (quotaToastAt.size > 64) {
    const oldest = quotaToastAt.keys().next().value;
    if (oldest) quotaToastAt.delete(oldest);
  }
  showToast({
    text: [sessionLabel?.trim(), classified.title].filter(Boolean).join(" · "),
    detail: classified.actionHint,
    tone: "error",
    duration: 10_000,
  });
}

/**
 * Status is runtime state, not history. On desktop, Rust `list_sessions_healed`
 * already keeps mid-turn / warm sessions live and demotes dead ones to exited —
 * so we must not force idle here (detached windows would lose Interrupt).
 * Browser mock has no process ownership: never restore as running.
 */
function asIdleOnLoad(session: Session): Session {
  if (isTauriRuntime()) return session;
  if (previewScene() === "ref") return session;
  if (session.status !== "starting" && session.status !== "running" && session.status !== "waiting") {
    return session;
  }
  return { ...session, status: "exited", processId: null };
}


/**
 * Close out tools that never received a terminal status (stuck in_progress).
 *
 * `endedAtMs` is the moment the turn actually ended, and is only passed when we
 * observed it. Loading a dialog whose agent process is gone closes its tools
 * too, but days later — stamping that as the tool's end would put a bogus
 * duration into the session statistics, so it stays unstamped.
 */
const EMPTY_EVENTS: SessionEvent[] = [];

/** 尾部优先加载的窗口大小（行）：首开只装末尾这么多的转录事件。 */
const TRANSCRIPT_TAIL_EVENTS = 800;

/** 后台任务面板：终端快照轮询 3s 一次，浅比较避免无变化时击穿下游 memo。
 * 运行中的行忽略 outputTail（还在长，只影响含义判读，运行中不显示）；
 * 已退出的行把它算进比较——退出后残余输出还会补写进来。 */
function sameTerminals(prev: AcpTerminalRow[], next: AcpTerminalRow[]): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]!;
    const b = next[i]!;
    const aExited = a.exitStatus?.exitCode !== undefined || a.exitStatus?.signal !== undefined;
    if (
      a.terminalId !== b.terminalId ||
      a.running !== b.running ||
      a.command !== b.command ||
      a.sessionId !== b.sessionId ||
      a.exitStatus?.exitCode !== b.exitStatus?.exitCode ||
      a.exitStatus?.signal !== b.exitStatus?.signal ||
      (aExited && a.outputTail !== b.outputTail)
    ) {
      return false;
    }
  }
  return true;
}

function markOpenTools(
  events: SessionEvent[],
  sessionId: string,
  status: "cancelled" | "failed",
  endedAtMs?: number
): SessionEvent[] {
  return events.map((event) => {
    if (event.sessionId !== sessionId || event.type !== "tool_call") return event;
    if (!isToolInProgress(event.status)) return event;
    const title = event.title ?? "tool";
    const line1 = `${title} · ${status}`;
    const rest = event.text.includes("\n") ? event.text.slice(event.text.indexOf("\n")) : "";
    return {
      ...event,
      status,
      ...(endedAtMs != null && event.completedAt == null
        ? { completedAt: new Date(endedAtMs).toISOString() }
        : {}),
      text: rest ? `${line1}${rest}` : line1,
    };
  });
}

/**
 * One prompt's workspace baseline: a content tree of the whole worktree taken
 * through a private git index (see `begin_workspace_snapshot`). The turn's file
 * delta is that tree vs the worktree at turn end.
 */
type TurnBaseline = {
  projectId: string;
  /** Project root, so tool paths can be compared with git's relative paths. */
  root: string;
  /** Distinguishes this prompt from a later one on the same session id. */
  token: string;
  /** Resolves to null when the project is not a git work tree. */
  snapshot: Promise<TurnSnapshotStart | null>;
};

function isToolCompletionStatus(status?: string): boolean {
  const normalized = status?.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return normalized === "completed" ||
    normalized === "complete" ||
    normalized === "succeeded" ||
    normalized === "success" ||
    normalized === "failed" ||
    normalized === "error" ||
    normalized === "cancelled" ||
    normalized === "canceled";
}

function isChatgptUsageModel(modelId: string | null | undefined): boolean {
  const provider = modelId?.trim().split("/", 1)[0]?.toLowerCase();
  return provider === "openai" || provider === "codex" || provider === "chatgpt";
}

function AppMain() {
  // UI language: the i18n store owns the truth; `t` re-renders on switch.
  const t = useT();
  // One cold-start decode feeds both session restore and the adjacent surface.
  const [startupUiRestore] = useState<UiRestoreSnapshot | null>(() => loadUiRestore());
  const startupSurface = startupUiRestore?.surface;
  const surfaceRestoreAppliedRef = useRef(false);
  const [availableProjects, setAvailableProjects] = useState<Project[]>(() =>
    previewScene() === "ref" ? sceneProjects : projects,
  );
  const [availableAgents, setAvailableAgents] = useState(() =>
    previewScene() === "ref" ? sceneAgents : agents,
  );
  const [availableSessions, setAvailableSessions] = useState<Session[]>(() =>
    previewScene() === "ref" ? sceneSessions : sessions,
  );
  const [currentProjectId, setCurrentProjectId] = useState(
    (previewScene() === "ref" ? sceneProjects : projects)[0]?.id ?? "",
  );
  const [currentSessionId, setCurrentSessionId] = useState("");
  const staffSessionReadyRef = useRef<StaffSessionReady>(async () => {});
  const staffController = useStaffController({
    onSessionReady: (...args) => staffSessionReadyRef.current(...args),
    activeSessionId: currentSessionId,
  });
  /** 员工 worker 的会话 id：它们弹审批卡时不再把主窗切走（名册的「等你」负责提醒）。 */
  const staffWorkerSessionIds = useMemo(
    () =>
      new Set(
        staffController.tasks
          .filter((task) => task.staffId && task.workerSessionId)
          .map((task) => task.workerSessionId as string),
      ),
    [staffController.tasks],
  );
  const staffWorkerSessionIdsRef = useRef(staffWorkerSessionIds);
  staffWorkerSessionIdsRef.current = staffWorkerSessionIds;
  useEffect(() => {
    if (!staffController.error) return;
    showToast({ text: staffController.error, tone: "error", duration: 8000 });
  }, [staffController.error]);
  useWorkerSessions(availableSessions, staffController.tasks, setAvailableSessions, asIdleOnLoad);
  const [externalScanning, setExternalScanning] = useState<string | null>(null);
  const scanningProject = useRef<string | null>(null);
  const creatingProjectChats = useRef(new Set<string>());
  const [openSessionIds, setOpenSessionIds] = useState<string[]>([]);
  const editorFor = usePromptEditors(openSessionIds);
  const [splitState, setSplitState] = useState<SplitWorkspaceState>(() => emptyWorkspace());
  const splitStateRef = useRef(splitState);
  splitStateRef.current = splitState;
  const [tabDropPreview, setTabDropPreview] = useState<DropKind | null>(null);
  const tabDropPreviewRef = useRef<DropKind | null>(null);
  const dropPanesRef = useRef<HitTestInput["panes"]>([]);
  const [dropPanes, setDropPanes] = useState<HitTestInput["panes"]>([]);
  const [capsById, setCapsById] = useState<Record<string, CapabilitySnapshot | null>>(() =>
    previewScene() === "ref"
      ? { [SCENE_SESSION_GREET_ID]: sceneGreetingCapabilities }
      : ({} as Record<string, CapabilitySnapshot | null>),
  );
  const capsByIdRef = useRef(capsById);
  capsByIdRef.current = capsById;
  /** Project opened via Explorer "在此处打开" / --open-path — pinned at shelf top. */
  const [openHereProjectId, setOpenHereProjectId] = useState<string | null>(null);
  /** Default folder for the Chat section (from --open-path or CWD). */
  const [defaultFolderPath, setDefaultFolderPath] = useState<string>("");
  /** Chat rows created before the initial async storage restore completed. */
  const startupCreatedChatsRef = useRef<Session[]>([]);
  /** Dedup Chat creates from empty-composer click / send / agent chip. */
  const createChatInFlightRef = useRef<Promise<Session | undefined> | null>(null);
  /** Focus the composer after creating a Chat from the empty workspace. */
  const [composerAutoFocus, setComposerAutoFocus] = useState(false);
  /** Manual rename wins over any later title emitted by an agent. */
  const manuallyRenamedSessionIdsRef = useRef<Set<string>>(new Set());
  // View-mode state is write-only now: SessionView dropped the prop, and every
  // call site only ever resets to "clean" (kept for the reset semantics).
  const [, setViewMode] = useState<SessionViewMode>("clean");
  /** Ctrl+K palette: jump to any dialog / project, or run a shell action. */
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  /** 首次启动引导：Ctrl K「开始使用」可随时重开；首次无会话时自动弹一次。 */
  const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
  const [firstRun, setFirstRun] = useState(false);
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const [diagnosticSnapshot, setDiagnosticSnapshot] = useState<DiagnosticUiState | null>(null);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [delegationRoutingOpen, setDelegationRoutingOpen] = useState(false);
  const [projectAdding, setProjectAdding] = useState(false);
  const { theme, scheme, style, setStyle, setScheme, compactWhenMaximized, setCompactWhenMaximized } = useAppearance();
  const [webReplyWidthPercent, setWebReplyWidthPercent] = useState(() => {
    const savedPercent = Number(window.localStorage.getItem("marionette-web-reply-width-percent"));
    if (Number.isFinite(savedPercent) && savedPercent >= 25 && savedPercent <= 100) return savedPercent;
    const legacyPx = Number(window.localStorage.getItem("marionette-web-reply-width"));
    return Number.isFinite(legacyPx) && legacyPx >= 320 && legacyPx <= 980
      ? Math.round((legacyPx / 980) * 100)
      : 85;
  });
  /** Taskbar flash + chime when AI replies / may be stuck. Completion also chimes while focused. */
  const [desktopNotifyOn, setDesktopNotifyOn] = useState(() => isDesktopNotifyEnabled());
  /** Close button behavior: exit immediately or keep running in the tray. */
  const [autoHideOnClose, setAutoHideOnClose] = useState(
    () => readWindowBehaviorPrefs().autoHideOnClose,
  );
  /** AI 派活工具面开关的镜像（真相在 Rust 的 AtomicBool；这里只管 UI 与下发）。 */
  const [delegationKitOn, setDelegationKitOn] = useState(true);
  useEffect(startAgentEnvironment, []);
  const settingsNav = useSettingsNavigation(IS_DETACHED_WINDOW);
  const { section: settingsSection, active: settingsActive, navigate: navigateSettings } = settingsNav;
  const [dockHost, setDockHost] = useState<HTMLElement | null>(null);
  const [appVersion, setAppVersion] = useState("");
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void getVersion().then(setAppVersion).catch(() => undefined);
  }, []);
  const [memoCount, setMemoCount] = useState(0);
  /** Bumped on memo writes outside the MemoBox (composer save-to-box) so any open box re-lists. */
  const [memoRevision, setMemoRevision] = useState(0);
  /**
   * 圆桌 lives in the tab strip beside conversations, same as 收纳盒:
   * `councilOpen` = the tab exists, `councilActive` = it is the selected page.
   * Mutually exclusive with `memoActive` for the center column.
   */
  const [councilOpen, setCouncilOpen] = useState(false);
  const [councilActive, setCouncilActive] = useState(false);
  /**
   * Token 用量 pseudo-tab, same lifecycle as 圆桌/收纳盒: `usageOpen` = the
   * tab exists, `usageActive` = it is the center page. Main window only —
   * detached windows fall back to the dialog.
   */
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageActive, setUsageActive] = useState(false);
  /** Changed-files pseudo-tab; detached windows keep the dialog. */
  const [diffTabOpen, setDiffTabOpen] = useState(false);
  const [diffTabActive, setDiffTabActive] = useState(false);
  const [diffTabPath, setDiffTabPath] = useState<string | null>(null);
  /** Detached window has no tab strip — analysis opens as a dialog. */
  const [usageDialogOpen, setUsageDialogOpen] = useState(false);
  const [cheapTextSettingsOpen, setCheapTextSettingsOpen] = useState(false);
  /** In-app document tabs (markdown/text): entries exist while open. */
  const [docTabs, setDocTabs] = useState<{ path: string; title: string }[]>(
    () => startupSurface?.documents ?? [],
  );
  const [docDirtyPaths, setDocDirtyPaths] = useState<Set<string>>(() => new Set());
  const [docCloseConfirmPath, setDocCloseConfirmPath] = useState<string | null>(null);
  /** Built-in browser tabs (backend owns the list; this mirrors its event). */
  const [browserTabs, setBrowserTabs] = useState<BrowserTab[]>([]);
  const browserTabsRef = useRef<BrowserTab[]>(browserTabs);
  browserTabsRef.current = browserTabs;
  const devServerSeenRef = useRef<Map<string, number>>(new Map());
  /** Annotation drafts live above BrowserPage so switching pages cannot drop
   * them and a remount cannot strand an active in-page picker. */
  const [browserPickModes, setBrowserPickModes] = useState<BrowserPickModes>({});
  const [browserPicksByTab, setBrowserPicksByTab] = useState<BrowserPickRowsByTab>({});
  /**
   * Surface tabs are real pane tabs (2026-11-18): the focused pane's active
   * tab id IS the surface state — memoActive / browserActive / activeDocPath
   * are derived, never mirrored into parallel booleans.
   */
  const focusedPane = findPane(splitState, splitState.focusedPaneId);
  const focusedActiveTabId = focusedPane?.activeTabId ?? "";
  const focusedActiveTabKind = splitTabKind(focusedActiveTabId);
  /** 收纳盒 tab existence is the pane tree itself — no parallel open/active booleans. */
  const memoOpen = openTabIds(splitState).includes(MEMO_TAB_ID);
  const memoActive = focusedActiveTabKind === "memo";
  const browserActive = focusedActiveTabKind === "browser";
  const activeDocPath =
    focusedActiveTabKind === "document" ? documentTabPath(focusedActiveTabId) : null;
  /** Active browser pages across panes — they are visibly mounted native surfaces. */
  const visibleBrowserPageIds = collectLeaves(splitState.root)
    .map((leaf) => browserTabPageId(leaf.activeTabId))
    .filter((id): id is string => Boolean(id));
  /** Ref mirror for timer closures (idle cleanup keep-alive). */
  const visibleBrowserPageIdsRef = useRef<string[]>(visibleBrowserPageIds);
  visibleBrowserPageIdsRef.current = visibleBrowserPageIds;
  /** A Control-level action is waiting for the user's answer. */
  const [browserPermission, setBrowserPermission] = useState<BrowserPermissionRequest | null>(null);
  const [browserHandoffs, setBrowserHandoffs] = useState<
    Record<string, BrowserHandoffRequest>
  >({});
  const browserHandoffTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const browserHandoffsRef = useRef(browserHandoffs);
  browserHandoffsRef.current = browserHandoffs;
  /** P1-9: a prompt link handed over at launch, applied once sessions land. */
  const pendingPromptLinkRef = useRef<LaunchHandoff | null>(null);
  const applyPromptLinkRef = useRef<(handoff: LinkHandoff) => Promise<void>>(async () => {});
  /** The Computer Use share panel (Ctrl K entry). */
  const [computerShareOpen, setComputerShareOpen] = useState(false);
  /** P1-10: the user's capture-window-into-draft dialog. */
  const [windowCaptureOpen, setWindowCaptureOpen] = useState(false);
  /** Sessions that finished a turn while this window was looking at another dialog. */
  const [doneUnreadIds, setDoneUnreadIds] = useState<Set<string>>(
    () => new Set(loadManualUnreadIds()),
  );
  useEffect(() => {
    pruneManualUnreadIds(doneUnreadIds);
  }, [doneUnreadIds]);
  /** Ref mirror for the presentation projection (60s tick reads, never re-subscribes). */
  const doneUnreadIdsRef = useRef(doneUnreadIds);
  doneUnreadIdsRef.current = doneUnreadIds;
  /** Ref mirror of pending approval / question / plan session ids (nav shortcuts). */
  const needsYouIdsRef = useRef<string[]>([]);
  /** Agent proxy config (single exit address), loaded on mount. */
  const [proxyConfig, setProxyConfigState] = useState<ProxyConfig | null>(null);
  /** Main window only: a detached tab drag is hovering the tab strip. */
  const [mergeTargetActive, setMergeTargetActive] = useState(false);
  // A handshake belongs to exactly one conversation. A focus change, restore
  // or background reconnect must not borrow the previous tab's permissions.
  const sessionCapabilities = capsById[currentSessionId] ?? null;
  // Slash commands belong to the advertising process, even if its tab survives a restart.
  const [slashCommandsById, setSlashCommandsById] = useState<Record<string, AvailableCommand[]>>({});
  const forgetCapabilities = useCallback((id: string) => {
    setSlashCommandsById(current => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setCapsById(current => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);
  const [eventsTick, setEventsTick] = useState<Record<string, number>>({});
  /** Per-session usage from ACP `usage_update` + opportunistic rate-limit text. */
  const [sessionUsageById, setSessionUsageById] = useState<Record<string, SessionUsageState>>((): Record<string, SessionUsageState> =>
    previewScene() === "ref"
      ? {
          // The canvas ring shows the live chat a quarter full.
          [SCENE_SESSION_GREET_ID]: {
            ...emptySessionUsage(),
            contextUsed: 48_000,
            contextSize: 200_000,
            contextSizeSource: "usage",
          },
        }
      : {},
  );
  // Turn/complete reads the last context reading for the usage ledger; state is stale in that closure.
  const sessionUsageByIdRef = useRef(sessionUsageById);
  sessionUsageByIdRef.current = sessionUsageById;
  /** Per-session bookkeeping of the live turn (start, first chunk, end, cancel, probes): acp/turnBook.ts. */
  const [turns] = useState(createTurnBook);
  const disarmCancelWatchdog = useCallback((sid: string) => {
    const timer = turns.cancelWatchdogs.get(sid);
    if (timer) clearTimeout(timer);
    turns.cancelWatchdogs.delete(sid);
  }, [turns]);
  /**
   * Per-session ACP `plan` update (full-replace). Session-scoped only —
   * not persisted; restart clears it (honest: live turn state).
   */
  const [planBySessionId, setPlanBySessionId] = useState<Record<string, PlanEntry[]>>(() =>
    previewScene() === "ref" ? scenePlanBySession : {},
  );
  /** Project-level todos (`.marionette/todos.json`). */
  const [todoItems, setTodoItems] = useState<TodoItem[]>([]);
  /** Only the focused composer reports a selection. Scope it to the reporting
   * conversation even during the frame before the next editor mounts. */
  const [composerModel, setComposerModel] = useState<{ sessionId: string; id: string } | null>(null);
  const setActiveModelId = useCallback((id: string | null) => {
    setComposerModel(prev => {
      if (!id) return null;
      return prev?.sessionId === currentSessionId && prev.id === id ? prev : { sessionId: currentSessionId, id };
    });
  }, [currentSessionId]);
  const modelForSession = useLatestCallback((sessionId: string) =>
    composerModel?.sessionId === sessionId ? composerModel.id : null);
  const activeModelId = modelForSession(currentSessionId);
  const providerProbeInflight = useRef(false);
  const lastProviderProbeKey = useRef("");
  /** Throttle auto usage refresh after each turn end. */
  const lastUsageRefreshAt = useRef<Record<string, number>>({});
  /** In-flight ACP bootstrap promises (lazy warm / ensure-on-send). */
  const acpBootstrapRef = useRef<Map<string, Promise<CapabilitySnapshot | null>>>(new Map());
  /** Forward bridge for callbacks declared before `ensureAcpReady` below. */
  const ensureAcpReadyRef = useRef<(sessionId: string) => Promise<CapabilitySnapshot | null>>(
    async () => null
  );
  /** Snapshot of Composer config taken at send time, used to stamp user_message events. */
  const sendMetaRef = useRef<{
    agentId?: string;
    agentLabel?: string;
    modelId?: string;
    modelLabel?: string;
    providerLabel?: string;
    modeLabel?: string;
    effortLabel?: string;
  } | null>(null);
  /** Fresh ACP process needs local transcript injected once (no session/load yet). */
  const acpNeedsHistoryRef = useRef<Set<string>>(new Set());
  // A send may have a card while the handshake/configuration is still pending.
  const preparingPromptsRef = useRef(new Set<string>());
  /** Drop a re-entry segment's bookkeeping (timer included) — turn boundary, send, or teardown. */
  /** Set below, once the session setters exist (see `turn/start`). */
  const hostTurnStartedRef = useRef<(sessionId: string, data: unknown) => void>(() => undefined);
  const disarmAgentReentry = useCallback((sessionId: string) => {
    const armed = turns.reentry[sessionId];
    if (!armed) return;
    if (armed.timer) clearTimeout(armed.timer);
    delete turns.reentry[sessionId];
  }, []);
  const transcriptSaveTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const transcriptLoadedRef = useRef<Set<string>>(new Set());
  /** 转录装载进行中的 promise；事件入口等它完成后再把事件叠到转录上。 */
  const transcriptLoadingRef = useRef<Map<string, Promise<void>>>(new Map());
  /** 「这个对话的转录已在 rail 里」——不在就装载并返回其 promise。事件入口用。 */
  const transcriptReadyRef = useRef<(sessionId: string) => Promise<void>>(async () => {});
  /**
   * 投递基线（2026-12-06）：本窗口已按序处理到的 `acp-event` 序号，按会话。
   * 首次装载转录时由末行携带的游标播种（`acpSeqSeedRef`），之后随事件推进；
   * 落盘时原样写回（`useSessionRails` 的 `appliedSeq`）——页面重载 / 撕窗合并后，
   * 「处理到哪了」以磁盘为准，不从第一条到达的事件重新猜。
   */
  const acpSeqBySessionRef = useRef<Map<string, number>>(new Map());
  const acpSeqSeedRef = useRef<Map<string, number>>(new Map());
  /** ACP 事件入口里的补发函数（`requestAcpReplay`），装载转录后由这里触发。 */
  const acpReplayRef = useRef<((sessionId: string, sinceSeq: number) => void) | null>(null);
  const acpRetryRef = useRef<DeliveryRetry | null>(null);
  const [deliveryIssues] = useState(createDeliveryIssues);
  const [exitPrompt, setExitPrompt] = useState<{ revision: number; sessions: string[] } | null>(null);
  const startupSettleDoneRef = useRef(false);
  /** Chief tee 回填（后端驱动的 chief/worker 会话打开时重建离线跨度）。 */
  const chiefBackfillRef = useRef<
    (sessionId: string, baselineLen: number, transcriptMaxMs: number) => Promise<void>
  >(async () => {});
  /**
   * P0-2: one replay at a time per session. Two opens racing (main + restored
   * pane) must not apply the same tee span twice before the cursor advances.
   */
  const chiefBackfillInflightRef = useRef<Set<string>>(new Set());
  /** P0-3: health refresh + segmented recovery, callable from render handlers. */
  const refreshTeeHealthRef = useRef<(sessionId: string) => Promise<void>>(
    async () => {},
  );
  const retryTeeBackfillRef = useRef<(sessionId: string) => Promise<void>>(
    async () => {},
  );
  /** Session ids currently shown in a visible detached OS window (main only). */
  const detachedOwnedIdsRef = useRef<Set<string>>(new Set());
  /** Main is reloading disk transcript after a detached hide — skip live events. */
  const reloadingSessionsRef = useRef<Set<string>>(new Set());
  /**
   * Follow-up prompts typed while a turn is live. ACP allows only one
   * `session/prompt` in flight; sending mid-turn cancels the open prompt and
   * the message waits here (strip above the composer, not a timeline card —
   * a card inserted mid-stream would split the running reply) until
   * `turn/complete` frees the slot, then it is wired immediately.
   */
  const { sendQueues, pendingSendsRef, scheduledSendsRef, queuedStripTick } = useSendQueues(!IS_DETACHED_WINDOW);
  const { pendingDeleteIds, pendingDeletesRef, scheduleRemoval } = useSessionRemoval(id => commitSessionRemoval(id));
  const detachedHidden = useRef(false);
  const runningTerminalSessionIdsRef = useRef<Set<string>>(new Set());
  const lastClosedTabsRef = useRef<string[]>(loadClosedTabs());
  /** 0.5 s guard after closing the last session tab (double-click / middle-click). */
  const lastTabCloseGuardRef = useRef(0);
  const flushingSendRef = useRef<Set<string>>(new Set());
  /**
   * 2026-10-18 B/C 实例「发消息石沉大海」:prompt 已写入、agent 一字不回,
   * 既无错误也无状态变化,用户只能重启。发送后 60 秒内该会话没有任何
   * acp-event 到达,就往对话流追加一条可见告警(不自动取消,停止按钮
   * 仍可用)。任何事件到达即解除计时。
   */
  const sendSilenceTimersRef = useRef<Map<string, number>>(new Map());
  const clearSendSilenceWatchdog = (sessionId: string) => {
    const timer = sendSilenceTimersRef.current.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      sendSilenceTimersRef.current.delete(sessionId);
    }
  };
  const armSendSilenceWatchdog = (sessionId: string) => {
    clearSendSilenceWatchdog(sessionId);
    const timer = window.setTimeout(() => {
      sendSilenceTimersRef.current.delete(sessionId);
      pushDebug({
        sessionId,
        level: "warn",
        source: "composer",
        summary: "prompt sent but no acp events for 60s",
      });
      updateSessionEvents(
        sessionId,
        (current) => [
          ...current,
          sessionNoticeEvent(sessionId, {
            severity: "warning",
            title: t("app.silenceTitle"),
            description: t("app.silenceDesc"),
          }),
        ],
        { publish: true },
      );
    }, 60_000);
    sendSilenceTimersRef.current.set(sessionId, timer);
  };
  /** Set each render so turn/complete can drain the queue without stale closures. */
  const drainQueuedSendRef = useRef<(sessionId: string) => void>(() => undefined);
  /**
   * @-delegate children: childSessionId → meta.
   * Not in availableSessions (shelf filters them); ACP is started directly.
   */
  const delegateMetaRef = useRef<
    Map<
      string,
      {
        parentId: string;
        agentId: string;
        agentLabel: string;
        modelId?: string;
        prompt: string;
        startedAt: number;
        finished: boolean;
        idleTimer?: ReturnType<typeof setTimeout>;
      }
    >
  >(new Map());
  const [delegateRetries] = useState(() => new DelegateRetries());
  const DELEGATE_IDLE_TIMEOUT_MS = 600_000;
  /** Stable ref so the ACP listener can finalize children without rebinding. */
  const finalizeDelegateChildRef = useRef<
    (childId: string, status: "done" | "failed" | "cancelled" | "timeout", error?: string) => void
  >(() => undefined);
  /** agentId → sticky banner. Probe-driven (logged out) or error-driven (auth / outdated CLI). */
  const [agentBanner, setAgentBanner] = useState<
    Record<string, { kind: AgentBannerKind; message: string }>
  >({});
  const [signInBusy, setSignInBusy] = useState(false);
  const authPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /**
   * Stable per-agent setter so the ACP listener can raise/clear banners.
   * Clearing `auth` leaves an `upgrade` notice in place — a logged-in probe
   * must not wipe “your CLI is too old”.
   */
  const setAuthHintFor = useCallback(
    (agentId: string, hint: string | null, kind: AgentBannerKind = "auth") => {
      setAgentBanner((current) => {
        const existing = current[agentId];
        if (hint === null) {
          if (!existing || existing.kind !== kind) return current;
          const next = { ...current };
          delete next[agentId];
          return next;
        }
        if (existing?.kind === kind && existing.message === hint) return current;
        return { ...current, [agentId]: { kind, message: hint } };
      });
    },
    []
  );
  const clearAgentBanner = useCallback((agentId: string) => {
    setAgentBanner((current) => {
      if (!current[agentId]) return current;
      const next = { ...current };
      delete next[agentId];
      return next;
    });
  }, []);
  const raiseClassifiedBanner = useCallback(
    (agentId: string | undefined, classified: { kind: string; actionHint?: string }) => {
      if (!agentId) return;
      if (classified.kind === "auth") {
        const spec = agentAuthSpec(agentId);
        if (!spec) return;
        setAuthHintFor(
          agentId,
          spec.loginCommand
            ? spec.login
              ? t("app.needLoginSignIn", { cmd: spec.loginCommand })
              : t("app.needLoginTerminal", { cmd: spec.loginCommand })
            : // Agents without a terminal fallback (Antigravity) carry their
              // own instructions in the per-agent hint.
              spec.errorHint
        );
        return;
      }
      if (classified.kind === "upgrade") {
        setAuthHintFor(agentId, t("agents.needVersion"), "upgrade");
      }
    },
    [setAuthHintFor]
  );
  const { requests: composerPrefills, requestPrefill, resolvePrefill } = useComposerPrefill();
  /** One-shot image pills from viewer annotation, routed to the matching Composer. */
  const [composerImageInjection, setComposerImageInjection] = useState<{
    sessionId: string;
    token: number;
    attachments: ImageAttachment[];
  } | null>(null);
  /** Unsent pills by session: restored across Composer remounts and reused by annotators. */
  const [composerImageAttachmentsBySession, setComposerImageAttachmentsBySession] = useState<
    Record<string, ImageAttachment[]>
  >({});
  const imageInjectionTokenRef = useRef(0);
  const handleComposerImageAttachmentsChange = useCallback(
    (sessionId: string, attachments: ImageAttachment[]) => {
      // Only the image viewer needs this mirror. The editor restores its own draft.
      if (sessionId.startsWith("session-empty-")) return;
      setComposerImageAttachmentsBySession(current => {
        if (current[sessionId] === attachments || (!attachments.length && !(sessionId in current))) return current;
        const next = { ...current };
        if (attachments.length) next[sessionId] = attachments;
        else delete next[sessionId];
        return next;
      });
    },
    [],
  );
  /** Inline Clean quote-comments (numbered pins) per dialog. */
  const [quotePinsById, setQuotePinsById] = useState<Record<string, QuotePin[]>>({});
  const [lastHandoff, setLastHandoff] = useState<(HandoffResult & { sessionId: string }) | null>(null);
  const [changedFiles, setChangedFiles] = useState<ChangedFile[]>([]);
  const [changedFilesNote, setChangedFilesNote] = useState<string | null>(null);
  /** Current git branch for the active project (null = none / unknown). */
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [diffPreview, setDiffPreview] = useState<{ path: string; text: string } | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateChecks] = useState(() => createAppUpdateChecks(checkAppUpdate));
  const [appUpdateBusy, setAppUpdateBusy] = useState(false);
  const [appUpdatePhase, setAppUpdatePhase] = useState<"download" | "restart" | null>(null);
  const [appUpdateError, setAppUpdateError] = useState<string | null>(null);
  const [sharingVisible, setSharingVisible] = useState(false);
  /** A reconnect tears down and re-warms the agent — the button must show it. */
  const reconnectingRef = useRef(new Set<string>());
  const [reconnecting, setReconnecting] = useState<ReadonlySet<string>>(() => new Set());
  // Leave the full draft in its originating editor while the user decides.
  const [pathGrantPrompt, setPathGrantPrompt] = useState<{
    paths: OutsidePath[];
    projectId: string;
    sessionId: string;
    finish: (granted: boolean) => void;
  } | null>(null);
  const grantingRef = useRef(false);
  const [pathGrantBusy, setPathGrantBusy] = useState(false);
  const lastEscAtRef = useRef(0);
  /** Last ACP activity timestamp per session — for heartbeat / stale-working UI. */
  const [lastActivityById, setLastActivityById] = useState<Record<string, number>>({});
  const lastActivityByIdRef = useRef(lastActivityById);
  lastActivityByIdRef.current = lastActivityById;
  /**
   * Latest Codex goal snapshot per session (`_meta.jetbrains.air.goal`).
   * Missing key = the agent has not spoken about a goal this run; `null` = it
   * was cleared. Never persisted: the adapter republishes on session setup.
   */
  const [goalBySession, setGoalBySession] = useState<
    Record<string, CodexGoalSnapshot | null>
  >({});
  const goalBySessionRef = useRef(goalBySession);
  goalBySessionRef.current = goalBySession;
  /**
   * P0-3: worker tee health + the recovery action's own state. The notice is
   * session chrome (never a transcript card), so reopening or retrying cannot
   * insert duplicate rows.
   */
  const [teeHealthBySession, setTeeHealthBySession] = useState<
    Record<string, ChiefTeeHealth>
  >({});
  const [teeRetryBySession, setTeeRetryBySession] = useState<
    Record<string, TeeRetryStatus>
  >({});
  const [teeNoticeDismissed, setTeeNoticeDismissed] = useState<
    Record<string, boolean>
  >({});
  const sessionsRef = useRef(availableSessions);
  /** X3：每会话上次工作集压制的时间戳（节流 + 会话消失后回收）。 */
  const lastTrimByIdRef = useRef(new Map<string, number>());
  const agentsRef = useRef(availableAgents);
  const projectsRef = useRef(availableProjects);
  const currentSessionIdRef = useRef(currentSessionId);
  const currentProjectIdRef = useRef(currentProjectId);
  const openSessionIdsRef = useRef(openSessionIds);
  const openSessionRef = useRef<(s: Session) => void>(() => undefined);
  const loadSessionTranscriptRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  const pushDebugRef = useRef<(entry: {
    sessionId?: string;
    level?: "info" | "warn" | "error";
    source: string;
    summary: string;
    detail?: string;
  }) => void>(() => undefined);
  /** 帧活性探测（2026-12-06）：只给心跳摘要与看门狗喂数，不进 React 状态。 */
  const frameProbeRef = useRef<FrameProbe | null>(null);
  sessionsRef.current = availableSessions;
  agentsRef.current = availableAgents;
  projectsRef.current = availableProjects;
  currentSessionIdRef.current = currentSessionId;
  currentProjectIdRef.current = currentProjectId;
  openSessionIdsRef.current = openSessionIds;

  /** Only a real split gets per-pane chrome. A surface in one pane stays a tab page. */
  const workspaceSplit =
    !IS_DETACHED_WINDOW &&
    leafCount(splitState) > 1;
  /** Full-page takeovers and single-pane surfaces both replace the two-row chat grid. */
  const centerUsesSingleSurface = workspaceSplit || focusedActiveTabKind !== "session";
  const { leftRail, rightRail, leftCollapsed, rightCollapsed, setLeftCollapsed, setRightCollapsed } = useWorkspaceRails(
    splitState.root, workspaceSplit && !councilOpen && !usageActive && !diffTabActive,
    style === "classic", IS_DETACHED_WINDOW,
  );
  const commitSplit = useLatestCallback((next: SplitWorkspaceState) => {
    splitStateRef.current = next;
    setSplitState(next);
    const ids = tabIdsFromTree(next);
    setOpenSessionIds(ids);
    openSessionIdsRef.current = ids;
    // Surface focus keeps the last conversation current — only a session tab
    // re-points the global session/project/caps pipeline.
    const focused = focusedSessionTabIndex(next);
    if (focused && focused !== currentSessionIdRef.current) {
      currentSessionIdRef.current = focused;
      setCurrentSessionId(focused);
      const sess = sessionsRef.current.find((s) => s.id === focused);
      if (sess) setCurrentProjectId(sess.projectId);
    }
  });

  /**
   * Fold list of one pane. Pane chrome only: it must not rewrite the flat
   * session list or the focused session. The strip can send this in the same
   * commit that a new conversation is still entering the flat list, and
   * `commitSplit` would then copy a stale tree's session ids over it (the new
   * tab disappears). The functional update also keeps any tree change queued
   * in the same batch.
   */
  const applyPaneCollapsedGroups = useLatestCallback((paneId: string, keys: string[]) => {
    setSplitState((cur) => {
      const next = setPaneCollapsedGroups(cur, paneId, keys);
      if (next !== cur) splitStateRef.current = next;
      return next;
    });
  });

  // ── Surface tabs as tree operations (2026-11-18) ────────────────────────
  /** Upgrade the flat tab list into a tree the moment a surface joins it. */
  const surfaceTreeBase = useLatestCallback((): SplitWorkspaceState => {
    const tree = splitStateRef.current;
    if (leafCount(tree) > 1 || openTabIds(tree).some(isSurfaceTabId)) {
      return tree;
    }
    const migrated = migrateFromFlat(openSessionIdsRef.current, currentSessionIdRef.current);
    if (migrated.root.type === "leaf" && migrated.root.tabIds.length > 0) {
      const valid = new Set(migrated.root.tabIds);
      const history: string[] = [];
      for (const id of [
        migrated.root.activeTabId,
        ...recentFocusedSessionIdsRef.current,
        ...(tree.root.type === "leaf" ? (tree.root.tabHistory ?? []) : []),
      ]) {
        if (id && valid.has(id) && !history.includes(id)) history.push(id);
      }
      if (history.length > 0) {
        migrated.root = {
          ...migrated.root,
          tabHistory: history,
          ...(tree.root.type === "leaf" && tree.root.collapsedGroups?.length
            ? { collapsedGroups: tree.root.collapsedGroups }
            : {}),
        };
      }
    }
    return migrated;
  });

  /** The whole-page tabs (圆桌 / Token 用量 / 改动) are flags, not tree tabs,
   *  and they win over whatever the tree has selected. Choosing a surface tab
   *  (收纳盒, browser, document) must clear them, the way choosing a
   *  conversation does, or the click lands but the page stays put. */
  const leaveWholePageTabs = () => {
    setCouncilActive(false);
    setUsageActive(false);
    setDiffTabActive(false);
  };

  /** Open/activate a surface tab in the focused pane (pane-tab semantics). */
  const activateSurfaceTabInFocusedPane = useLatestCallback((tabId: string) => {
    leaveWholePageTabs();
    const base = surfaceTreeBase();
    const existing = paneOfSession(base, tabId);
    commitSplit(
      existing
        ? activateTab(focusPane(base, existing.id), existing.id, tabId)
        : addTabToPane(base, base.focusedPaneId, tabId),
    );
  });

  /** Pane-local select from a strip click (activates there or moves it in). */
  const selectSurfaceTabInPane = useLatestCallback((paneId: string, tabId: string) => {
    const tree = splitStateRef.current;
    const leaf = findPane(tree, paneId);
    if (!leaf) return;
    leaveWholePageTabs();
    commitSplit(
      leaf.tabIds.includes(tabId)
        ? activateTab(tree, paneId, tabId)
        : addTabToPane(tree, paneId, tabId),
    );
  });

  /** Id-based select (keyboard): sessions open the normal way, surfaces pane-local. */
  const selectTabById = useLatestCallback((paneId: string, tabId: string) => {
    const pageId = browserTabPageId(tabId);
    if (pageId) {
      activateBrowserPage(pageId);
      return;
    }
    if (isSurfaceTabId(tabId)) {
      selectSurfaceTabInPane(paneId, tabId);
      return;
    }
    const session = availableSessions.find((s) => s.id === tabId);
    if (session) openSessionRef.current(session);
  });

  /** Drop a tab from the tree; a fully emptied tree falls back to a fresh chat. */
  const removeTabFromTree = useLatestCallback((tabId: string) => {
    const mutation = closeTab(splitStateRef.current, tabId);
    commitSplit(mutation.state);
    if (mutation.needPlaceholderChat) void handleCreateChatSession();
  });

  /**
   * Grow a pane's browser group with every live page, without activating any
   * of them. The group only materializes on an explicit gesture, so a closed
   * browser stays out of the strip while background pages accumulate.
   */
  const ensureBrowserGroupInPane = useLatestCallback(
    (
      tree: SplitWorkspaceState,
      paneId: string,
      pages: readonly BrowserTab[] = browserTabsRef.current,
    ): SplitWorkspaceState => {
      let next = tree;
      for (const page of pages) {
        const tabId = browserPageTabId(page.id);
        if (!openTabIds(next).includes(tabId)) {
          next = addTabToPane(next, paneId, tabId, undefined, { activate: false });
        }
      }
      return next;
    },
  );

  /** Explicit browser gesture: materialize the group (if needed) and show one page. */
  const activateBrowserPage = useLatestCallback((pageId: string) => {
    if (!pageId) return;
    leaveWholePageTabs();
    const tabId = browserPageTabId(pageId);
    const base = surfaceTreeBase();
    const hostPane = paneOfSession(base, tabId) ?? null;
    const paneId = hostPane?.id ?? base.focusedPaneId;
    let next = ensureBrowserGroupInPane(base, paneId);
    if (!openTabIds(next).includes(tabId)) {
      next = addTabToPane(next, paneId, tabId, undefined, { activate: false });
    }
    commitSplit(activateTab(next, paneId, tabId));
    void browserTouchTab(pageId).catch(() => undefined);
  });

  /** Return to the chat flow without discarding any surface tab. */
  const leaveWorkspaceSurface = useLatestCallback(() => {
    const tree = splitStateRef.current;
    const leaf = findPane(tree, tree.focusedPaneId);
    const isLiveSession = (id: string) =>
      splitTabKind(id) === "session" &&
      availableSessions.some((session) => session.id === id);
    const sessionId =
      leaf?.tabHistory?.find((id) => leaf.tabIds.includes(id) && isLiveSession(id)) ??
      leaf?.tabIds.find(isLiveSession);
    if (leaf && sessionId) commitSplit(activateTab(tree, leaf.id, sessionId));
  });
  /** Select the memo tab in the focused pane. */
  const activateMemoSurface = useLatestCallback(() => {
    activateSurfaceTabInFocusedPane(MEMO_TAB_ID);
  });
  const respondBrowserHandoff = useCallback(
    async (requestId: string, outcome: "continue" | "denied") => {
      const accepted = await browserHandoffRespond(requestId, outcome).catch(() => false);
      if (!accepted) return false;
      const timer = browserHandoffTimersRef.current.get(requestId);
      if (timer) clearTimeout(timer);
      browserHandoffTimersRef.current.delete(requestId);
      setBrowserHandoffs((current) => {
        if (!(requestId in current)) return current;
        const next = { ...current };
        delete next[requestId];
        return next;
      });
      return true;
    },
    [],
  );

  /** Permission / ask / plan steal pane focus; never wait for that to paint the dialog. */
  const stealFocusForPrompt = (sessionId: string) => {
    if (!sessionId || IS_DETACHED_WINDOW) return;
    if (detachedOwnedIdsRef.current.has(sessionId)) return;
    // 员工 worker 的审批卡只提醒、不抢焦点：用户停在原来的对话里，
    // 对话框照常出现并标明发起者，去确认的入口在名册「等你」与任务卡上。
    if (staffWorkerSessionIdsRef.current.has(sessionId)) return;
    // Keep a question being answered in view. A second conversation has its
    // own pending indicator and mustn't take the composer out from under it.
    if (needsYouIdsRef.current.includes(currentSessionIdRef.current)) return;
    const sess = sessionsRef.current.find((s) => s.id === sessionId);
    if (!sess) return;
    openSessionRef.current(sess);
  };

  const hitTestTabDropByTabId = (tabId: string, x: number, y: number): DropKind => {
    const tree =
      leafCount(splitStateRef.current) > 1 || openTabIds(splitStateRef.current).some(isSurfaceTabId)
        ? splitStateRef.current
        : migrateFromFlat(openSessionIdsRef.current, currentSessionIdRef.current);
    const leaves = collectLeaves(tree.root);
    const geometry: HitTestInput["geometry"] =
      leafCount(tree) > 1 ? "per-pane" : "titlebar-plus-center";
    const panes = collectDropGeometry(geometry, leaves);
    dropPanesRef.current = panes;
    const sourcePane = paneOfSession(tree, tabId);
    return hitTestDropZone({
      x,
      y,
      windowW: window.innerWidth,
      windowH: window.innerHeight,
      geometry,
      panes,
      root: tree.root,
      source: {
        sessionId: tabId,
        paneId: sourcePane?.id ?? null,
        tabCountInSource: sourcePane?.tabIds.length ?? 1,
      },
      leafCount: leafCount(tree),
      allowHorizontal: true,
      maxLeaves: MAX_PANES,
    });
  };

  const hitTestTabDrop = (session: Session, x: number, y: number): DropKind =>
    hitTestTabDropByTabId(session.id, x, y);

  // Opening a dialog means the user has seen it — drop the "just finished" mark.
  useEffect(() => {
    if (!currentSessionId) return;
    setDoneUnreadIds((current) => {
      if (!current.has(currentSessionId)) return current;
      const next = new Set(current);
      next.delete(currentSessionId);
      return next;
    });
  }, [currentSessionId]);

  // Mirror the close-path preference into Rust after launch.
  useEffect(() => {
    void syncWindowBehavior();
  }, []);

  // AI 派活开关：启动时从 Rust 侧镜像一次（进程级 AtomicBool，默认开）。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void delegationEnabled()
      .then((value) => setDelegationKitOn(value))
      .catch(() => undefined);
  }, []);

  // Mirror the UI language to the Rust side at launch too (first-run
  // detection happens in JS; every later switch pushes from applyLocale).
  useEffect(() => {
    void setUiLocale(getLocale());
  }, []);

  // Keep the shelf memo badge current at launch.
  useEffect(() => {
    void memoList().then((rows) => setMemoCount(rows.length));
  }, []);

  // Text-drag channel (vendor wry patch): mark drags that start inside this
  // page so the OLE-side listeners leave them on the pure HTML5 path.
  useEffect(() => installPageDragSourceTracker(), []);

  // Drop marks for sessions that no longer exist.
  useEffect(() => {
    setDoneUnreadIds((current) => {
      if (current.size === 0) return current;
      const live = new Set(availableSessions.map((session) => session.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (live.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [availableSessions]);

  const parentIdOfSession = (id: string): string | null => {
    const row = sessionsRef.current.find((session) => session.id === id);
    if (row?.parentSessionId) return row.parentSessionId;
    return delegateMetaRef.current.get(id)?.parentId ?? null;
  };

  const ownsAcpSession = (sessionId: string): boolean =>
    shouldHandleAcpSession(sessionId, {
      detachedSessionId: DETACHED_SESSION_ID,
      detachedOwnedIds: detachedOwnedIdsRef.current,
      parentIdOf: parentIdOfSession,
    });

  const ownsSendQueue = (sessionId: string) =>
    !detachedHidden.current && ownsAcpSession(sessionId) &&
    !pendingDeletesRef.current.has(sessionId) && !reloadingSessionsRef.current.has(sessionId) && !sessionTransition(sessionId);

  const currentPaintSet = (): Set<string> => {
    const tree = splitStateRef.current;
    const visible =
      !IS_DETACHED_WINDOW && leafCount(tree) > 1
        ? visibleIdsFromTree(tree)
        : currentSessionIdRef.current
          ? [currentSessionIdRef.current]
          : [];
    return paintSet({
      visibleSessionIds: visible,
      unfinishedDelegateChildren: unfinishedDelegateChildrenFromMeta(delegateMetaRef.current),
    });
  };

  // ── Stream interest reporting ──────────────────────────────────────────
  // Rust defers+coalesces text chunks for low-interest sessions (hidden tab
  // 1s, visible-unfocused 250ms), so one saturating stream can no longer take
  // the shared main webview down with it. Levels: 0 hidden / 1 visible /
  // 2 focused. Change-detected so it is safe to call from every flush.
  const lastReportedInterestsRef = useRef<Record<string, number> | null>(null);
  const reportStreamInterestsRef = useRef<() => void>(() => undefined);
  const reportStreamInterests = () => {
    if (!isTauriRuntime()) return;
    let next: Record<string, number>;
    if (IS_DETACHED_WINDOW) {
      if (!DETACHED_SESSION_ID) return;
      next = {
        [DETACHED_SESSION_ID]:
          document.visibilityState === "visible" ? 2 : 0,
      };
    } else {
      const paint = currentPaintSet();
      const focused = currentSessionIdRef.current ?? "";
      const docVisible = document.visibilityState === "visible";
      next = {};
      for (const s of sessionsRef.current) {
        if (!s?.id) continue;
        // Detached windows report their own session's level; writing 0 from
        // here would fight the detached SPA's reports.
        if (detachedOwnedIdsRef.current.has(s.id)) continue;
        next[s.id] = s.id === focused && docVisible ? 2 : paint.has(s.id) ? 1 : 0;
      }
      if (focused && !(focused in next) && !detachedOwnedIdsRef.current.has(focused)) {
        next[focused] = docVisible ? 2 : 1;
      }
    }
    // ~20Hz from every flush: compare shallowly against the cached map instead
    // of re-stringifying the whole object every call (audit P1-A).
    const last = lastReportedInterestsRef.current;
    let changed = true;
    if (typeof last === "object" && last !== null) {
      changed = false;
      for (const id in next) {
        if (next[id] !== (last as Record<string, number>)[id]) { changed = true; break; }
      }
      if (!changed) {
        for (const id in last as Record<string, number>) {
          if (!(id in next)) { changed = true; break; }
        }
      }
    }
    if (!changed) return;
    lastReportedInterestsRef.current = next;
    void setStreamInterests(next);
  };
  reportStreamInterestsRef.current = reportStreamInterests;

  const bumpEventsTick = (ids: string[]) => {
    if (ids.length === 0) return;
    setEventsTick((t) => {
      const next = { ...t };
      for (const id of ids) next[id] = (next[id] ?? 0) + 1;
      return next;
    });
  };

  // 每会话事件 rail 库（审计「App.tsx 事件管线」抽出）：rails 本体、落盘
  // 定时、流式合并与视图拼装都在 useSessionRails 里；这里只解构同名符号，
  // 组件其余部分零改动。
  //
  // 尾部优先加载（2026-10-31）：会话打开只装载转录末尾 TRANSCRIPT_TAIL_EVENTS
  // 行，头部留在盘上、SessionView 顶部「加载更早」按需翻页。olderHeads 记录
  // 每个截断会话的窗口起点；isHeadTruncated/ensureHeadForPersist 交给 rails
  // 做全量回写守卫——rail 只装尾部，直接全量写会把磁盘上的历史头吃掉。
  // olderHeads 走 ref + tick：这个形状是「异步装载结果的派生展示态」，曾经
  // 用 useState 提交，实测在 boot 恢复路径上更新会静默丢失（updater 执行、
  // keysAfter 有值、后续渲染仍读到旧空对象——2026-10-31 哨兵缺失的根因）。
  // ref 直写 + tick bump 对并发渲染的更新丢弃免疫。
  const olderHeadsRef = useRef<Record<string, HistoryHead>>({});
  const [, bumpOlderHeadsTick] = useReducer((tick: number) => tick + 1, 0);
  const writeOlderHead = (sessionId: string, head: HistoryHead | null) => {
    const current = olderHeadsRef.current;
    if (head == null) {
      if (!(sessionId in current)) return;
      const next = { ...current };
      delete next[sessionId];
      olderHeadsRef.current = next;
    } else {
      olderHeadsRef.current = { ...current, [sessionId]: head };
    }
    bumpOlderHeadsTick();
  };
  const ensureHeadForPersistRef = useRef<(sessionId: string) => Promise<void>>(async () => {});
  const isHeadTruncated = useCallback(
    (sessionId: string) => !!olderHeadsRef.current[sessionId],
    [],
  );
  const ensureHeadForPersist = useCallback(
    (sessionId: string) => ensureHeadForPersistRef.current(sessionId),
    [],
  );
  const {
    eventsBySessionRef,
    shadowBySessionRef,
    livePaintSetRef,
    updateSessionEvents,
    dropSessionRails: removeRails,
    prependFromDisk,
    applyStreamPart,
    publishedEventsForView,
    notePersisted,
    isPersistClean,
    flushSessionTranscript,
  } = useSessionRails({
    onSaveResult: deliveryIssues.saveResult,
    transcriptSaveTimers,
    ownsAcpSession,
    reloadingSessionsRef,
    pushDebugRef,
    bumpEventsTick,
    delegateMetaRef,
    turnStartedAt: turns.startedAt,
    sendMetaRef,
    isHeadTruncated,
    ensureHeadForPersist,
    appliedSeq: (sessionId: string) =>
      acpSeqBySessionRef.current.get(sessionId) ?? acpSeqSeedRef.current.get(sessionId) ?? null,
  });

  const dropSessionRails = (ids: Iterable<string>) => {
    const dropped = [...ids];
    for (const id of dropped) delete olderHeadsRef.current[id];
    removeRails(dropped);
  };

  /**
   * One workspace baseline per prompt. The delivery card's git truth is
   * "worktree at turn start vs worktree at turn end" — never `git status` of the
   * whole repo. `begin_workspace_snapshot` (Rust) explains why that baseline is
   * a content tree taken through a private git index instead of per-file diff
   * hashes.
   */
  const turnBaselineRef = useRef<Record<string, TurnBaseline>>({});
  const turnBaselineSeqRef = useRef(0);
  /** sessionId → the baseline token whose delta was already published. */
  const turnBaselinePublishedRef = useRef<Record<string, string>>({});

  /** Forget a baseline (send failed / abandoned turn) without publishing. */
  const dropTurnBaseline = useCallback((sessionId: string) => {
    const baseline = turnBaselineRef.current[sessionId];
    delete turnBaselineRef.current[sessionId];
    delete turnBaselinePublishedRef.current[sessionId];
    if (!baseline) return;
    void baseline.snapshot
      .then((started) => (started ? discardWorkspaceSnapshot(started.snapshotId) : undefined))
      .catch(() => undefined);
  }, []);

  const startTurnBaseline = useCallback((sessionId: string, projectId: string) => {
    if (!isTauriRuntime() || !projectId || projectId === CHAT_PROJECT_ID) return;
    // An abandoned turn (the agent died before its turn ended) leaves a baseline
    // behind; it belongs to that turn, never to this prompt's delta.
    dropTurnBaseline(sessionId);
    turnBaselineSeqRef.current += 1;
    const token = `${Date.now()}-${turnBaselineSeqRef.current}`;
    const root = projectsRef.current.find((project) => project.id === projectId)?.rootPath ?? "";
    // A baseline that fails must fail closed: publishing nothing leaves the card
    // on the turn's own tool calls, whereas treating the failure as "the
    // workspace was clean" published every dirty file as this turn's work.
    const snapshot = beginWorkspaceSnapshot(projectId).catch((error: unknown) => {
      pushDebugRef.current({
        sessionId,
        level: "warn",
        source: "git",
        summary: "turn baseline failed — delivery card falls back to tool calls",
        detail: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    turnBaselineRef.current[sessionId] = { projectId, root, token, snapshot };
  }, [dropTurnBaseline]);

  /** Changed-Files panel refresh only — the turn delta waits for the turn end. */
  const refreshProjectChangedFiles = useCallback(async (sessionId: string) => {
    if (!isTauriRuntime()) return;
    const projectId = sessionsRef.current.find((session) => session.id === sessionId)?.projectId;
    if (!projectId || projectId === CHAT_PROJECT_ID) return;
    const files = await getChangedFiles(projectId);
    if (currentProjectIdRef.current !== projectId) return;
    setChangedFiles(files);
    setChangedFilesNote(files.length === 0 ? "No local changes (or not a git repo)." : null);
  }, []);

  /**
   * Files this turn's own edit/write tools touched, child sessions included.
   * Only this turn's calls count: a previous turn's edit must not vouch for a
   * file that was already dirty before this turn started.
   */
  const collectTurnTouchedPaths = useCallback((sessionId: string) => {
    const ids = new Set<string>([sessionId]);
    for (const [childId, meta] of delegateMetaRef.current) {
      if (meta.parentId === sessionId) ids.add(childId);
    }
    const paths: string[] = [];
    for (const id of ids) {
      const rail = eventsBySessionRef.current.get(id);
      if (!rail?.length) continue;
      let startIndex = 0;
      for (let i = rail.length - 1; i >= 0; i -= 1) {
        const event = rail[i]!;
        if (event.type === "user_message" || event.type === "handoff_prepared") {
          startIndex = i;
          break;
        }
      }
      for (let i = startIndex; i < rail.length; i += 1) {
        const event = rail[i]!;
        if (event.type !== "tool_call" || !event.path) continue;
        const kind = classifyToolCall(event);
        if (kind === "edit" || kind === "write") paths.push(event.path);
      }
    }
    return paths;
  }, []);

  /**
   * Turn end: diff the worktree against the turn's baseline and publish one
   * `file_change` per file. Files that were already dirty before the turn are
   * only kept when the turn's own tools touched them, so a second conversation
   * (or the user's editor) on the same project cannot land in this card.
   * Resolves to this turn's rows (null when there is no git truth) — the usage
   * ledger's git-truth edit lines come from that return value.
   */
  const finalizeTurnFileChanges = useCallback(async (sessionId: string): Promise<TurnWorkspaceChange[] | null> => {
    const baseline = turnBaselineRef.current[sessionId];
    if (!baseline) return null;
    if (turnBaselinePublishedRef.current[sessionId] === baseline.token) return null;
    // Claim the baseline synchronously: the queued-next-prompt flush can start a
    // new baseline before this async work finishes, and that one must not be
    // diffed against this turn's start.
    delete turnBaselineRef.current[sessionId];
    const started = await baseline.snapshot.catch(() => null);
    // Not a git work tree, or the baseline itself failed: no git truth at all.
    if (!started) return null;
    if (turnBaselinePublishedRef.current[sessionId] === baseline.token) return null;
    let delta: TurnSnapshotEnd;
    try {
      delta = await endWorkspaceSnapshot(started.snapshotId);
    } catch (error) {
      pushDebugRef.current({
        sessionId,
        level: "warn",
        source: "git",
        summary: "turn delta failed — no file chips for this turn",
        detail: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    turnBaselinePublishedRef.current[sessionId] = baseline.token;
    const changes = selectTurnWorkspaceChanges(
      delta.files.map((file) => ({
        path: file.path,
        changeType: file.changeType,
        add: file.binary ? null : file.add,
        del: file.binary ? null : file.del,
        binary: file.binary,
      })),
      {
        dirtyAtStart: started.dirtyPaths,
        touched: collectTurnTouchedPaths(sessionId),
        root: baseline.root,
      },
    );
    if (changes.length > 0) {
      const publishedAt = new Date().toISOString();
      updateSessionEvents(sessionId, (current) => {
        let next = [...current];
        for (const change of changes) {
          const index = next.findIndex(
            (event) =>
              event.type === "file_change" &&
              event.sessionId === sessionId &&
              event.path === change.path,
          );
          const previous = index >= 0 ? next[index] : null;
          const prior = previous?.type === "file_change" ? previous : null;
          const published: SessionEvent = {
            type: "file_change",
            sessionId,
            path: change.path,
            changeType: change.changeType,
            createdAt: prior?.createdAt ?? publishedAt,
            revision: (prior?.revision ?? 0) + 1,
            ...(change.add == null ? {} : { add: change.add }),
            ...(change.del == null ? {} : { del: change.del }),
            ...(change.binary ? { binary: true } : {}),
          };
          if (index >= 0) next[index] = published;
          else next = [...next, published];
        }
        return next;
      }, { publish: true });
    }
    await refreshProjectChangedFiles(sessionId);
    return changes;
  }, [collectTurnTouchedPaths, refreshProjectChangedFiles]);

  const finalizeTurnFileChangesRef = useRef(finalizeTurnFileChanges);
  finalizeTurnFileChangesRef.current = finalizeTurnFileChanges;
  const refreshProjectChangedFilesRef = useRef(refreshProjectChangedFiles);
  refreshProjectChangedFilesRef.current = refreshProjectChangedFiles;

  // State-publish cadence for lastActivityById. The ref above stays exact on
  // every event; the state copy re-renders the App root, so a 60–80 events/sec
  // stream (2026-10-16 freeze) must not publish it per event.
  const lastActivityStateAtRef = useRef<Record<string, number>>({});
  const touchActivity = useCallback((sessionId: string) => {
    if (!sessionId) return;
    const now = Date.now();
    lastActivityByIdRef.current = { ...lastActivityByIdRef.current, [sessionId]: now };
    if (now - (lastActivityStateAtRef.current[sessionId] ?? 0) < 1000) return;
    lastActivityStateAtRef.current[sessionId] = now;
    setLastActivityById((current) => ({ ...current, [sessionId]: now }));
  }, []);

  /** Dev diary on disk only — never surface in product UI. */
  const pushDebug = useCallback((entry: {
    sessionId?: string;
    level?: "info" | "warn" | "error";
    source: string;
    summary: string;
    detail?: string;
  }) => {
    void appendDebugLog({
      source: entry.source,
      level: entry.level,
      sessionId: entry.sessionId,
      summary: entry.summary,
      detail: entry.detail,
    });
  }, []);
  pushDebugRef.current = pushDebug;
  const [sessionStatusWriter] = useState(() => createSessionStatusWriter(
    updateSessionStatus,
    ownsAcpSession,
    (sessionId, status, error) => pushDebug({
      sessionId, source: "session", level: "warn",
      summary: `Could not save session status ${status}`, detail: String(error),
    }),
  ));
  // Permission / question / plan cards and the user's answers: app/usePromptCards.ts.
  const promptCards = usePromptCards({ pushDebug, updateSessionEvents });
  const {
    permissionPrompt,
    permissions,
    questions,
    plans,
    attention: promptAttention,
    setPermissionPrompt,
    setAskPrompt,
    setPlanApproval,
    handlePermissionChoose,
    handleAskSubmit,
    handleAskDecline,
    handlePlanApproval,
    handlePlanPermissionChoose,
  } = promptCards;

  /** Apply an ACP-provided conversation title without overriding a manual rename. */
  const applyAgentSessionTitle = useCallback((sessionId: string, rawTitle: string) => {
    // An agent titles the session from its first prompt. After a reconnect that
    // prompt is Marionette's own history/skills preamble — refuse it, or every
    // resumed dialog ends up called "[Marionette — prior conversation…".
    const cleanedTitle = stripInjectedPromptText(rawTitle);
    if (!cleanedTitle) return;
    const title = titleFromUserText(cleanedTitle);
    if (!title || manuallyRenamedSessionIdsRef.current.has(sessionId)) return;
    const known = sessionsRef.current.find((session) => session.id === sessionId);
    if (!known || known.labelSource === "manual") return;

    setAvailableSessions((current) => {
      let changed = false;
      const next = current.map((session) => {
        if (session.id !== sessionId || session.labelSource === "manual") return session;
        if (session.label === title && session.labelSource === "agent") return session;
        changed = true;
        return { ...session, label: title, labelSource: "agent" as const };
      });
      return changed ? next : current;
    });
    void updateSessionLabel(sessionId, title, "agent").catch(() => undefined);
    void broadcastSessionPatch({ sessionId, label: title, labelSource: "agent" });
    if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID === sessionId) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
        .catch(() => undefined);
    }
  }, []);

  // P1-13: cheap semantic title generation is fire-and-forget. Absence of a
  // configured key/model simply means no event and the existing first-message
  // label remains; manual names are still protected by applyAgentSessionTitle.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ sessionId?: string; title?: string }>(
      "marionette-cheap-title",
      (event) => {
        const sessionId = event.payload?.sessionId?.trim();
        const title = event.payload?.title?.trim();
        if (sessionId && title) applyAgentSessionTitle(sessionId, title);
      },
    ).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [applyAgentSessionTitle]);

  /** Engine subscription quotas (`magpie quota`) merged into the Usage panel.
   * 懒启动配套（2026-11-06）：初始值从 localStorage 快照恢复；引擎停着
   * （absent/failed）不再清空——保留上次行 + 时间戳，面板标注离线快照。 */
  const [quotaSnapshot, setQuotaSnapshot] = useState(initialQuotaSnapshot);
  const { entries: engineQuotaRows, savedAt: engineQuotaFetchedAt, stale: engineQuotaStale,
    issue: engineQuotaIssue } = quotaSnapshot;
  const quotaRef = useRef(quotaSnapshot);
  const lastEngineQuotaTurnRefreshRef = useRef(0);
  const [engineOnline, setEngineOnlineTracked] = useState(false);
  const quotaRequest = useRef(0);
  const refreshEngineQuota = useCallback(async (force = false): Promise<void> => {
    const request = ++quotaRequest.current;
    const response = await fetchEngineQuota(force);
    if (request !== quotaRequest.current) return;
    const next = receiveEngineQuota(response, quotaRef.current);
    quotaRef.current = next;
    setQuotaSnapshot(next);
    if (!next.stale && next.entries.length) setEngineOnlineTracked(true);
    else if (next.issue === "offline") setEngineOnlineTracked(false);
  }, []);
  useEffect(() => {
    void refreshEngineQuota();
  }, [refreshEngineQuota]);

  // Foreground near-real-time quota polling (2026-12-15):
  // - Every 90s while the window is visible (past the 60s gateway cache, so
  //   lightweight HTTPS quotas — Google/Codex/Grok/DeepSeek/Zhipu/Kimi/Go —
  //   stay fresh without hammering Claude's CLI backoff).
  // - Immediately on returning to the window if the last fetch is >60s old.
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    const POLL_MS = 90_000;
    const VISIBILITY_STALE_MS = 60_000;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshEngineQuota(false);
    }, POLL_MS);
    const onVisibility = () => {
      if (document.hidden) return;
      const last = quotaRef.current.savedAt ?? 0;
      if (Date.now() - last >= VISIBILITY_STALE_MS) {
        void refreshEngineQuota(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshEngineQuota]);

  /**
   * Engine state change → drop every cached cross-use catalog. The bridge
   * cache is otherwise forever, so a menu queried while the engine slept
   * (before startup / after idle reclaim) would keep serving the stale
   * engine-less result even after the user woke the gateway (2026-10-17).
   * Reaching running also pulls subscription quotas into Usage (the first
   * fetch on mount often races the engine still starting).
   * 懒启动（2026-11-06）：absent/failed 不再清空配额行——保留上次快照
   * （面板标注「引擎未运行 · 快照时间」），厂商直连余额行本就不受影响。
   */
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ state?: string }>("engine-state-changed", (event) => {
      invalidateBridgeModels();
      const state = event.payload?.state;
      if (state === "running") {
        setEngineOnlineTracked(true);
        refreshEngineQuota();
      } else if (state === "absent" || state === "failed") {
        ++quotaRequest.current;
        setEngineOnlineTracked(false);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshEngineQuota]);

  /** Global account/provider quotas shared across every conversation (2026-12-15). */
  const [globalQuota, setGlobalQuota] = useState<GlobalQuotaState>(() => loadGlobalQuota());
  const globalQuotaRef = useRef(globalQuota);
  globalQuotaRef.current = globalQuota;

  const recordGlobalQuotaWindows = useCallback(
    (
      sessionId: string,
      prevWindows: Record<string, UsageWindow> | undefined,
      nextWindows: Record<string, UsageWindow> | undefined,
      source?: string | null,
    ) => {
      if (!nextWindows) return;
      let hasChange = false;
      for (const [id, win] of Object.entries(nextWindows)) {
        if (win.kind !== "rate_limit" && win.kind != null) continue;
        const old = prevWindows?.[id];
        if (
          !old ||
          old.percentage !== win.percentage ||
          old.detail !== win.detail ||
          old.label !== win.label
        ) {
          hasChange = true;
          break;
        }
      }
      if (!hasChange) return;
      const sess = sessionsRef.current.find((s) => s.id === sessionId);
      if (!sess) return;
      const agent = agentsRef.current.find((a) => a.id === sess.agentId);
      const snapshot = { ...nextWindows };
      queueMicrotask(() => {
        setGlobalQuota((current) => {
          const next = mergeGlobalFamilyWindows(current, {
            agentId: sess.agentId,
            agentLabel: agent?.label,
            windows: snapshot,
            source,
          });
          if (next === current) return current;
          globalQuotaRef.current = next;
          saveGlobalQuota(next);
          return next;
        });
      });
    },
    [],
  );

  const usage = useMemo<UsageSnapshot>(() => {
    const activeSession = availableSessions.find((session) => session.id === currentSessionId);
    const agent =
      availableAgents.find((candidate) => candidate.id === activeSession?.agentId) ??
      availableAgents[0] ??
      agents[0]!;
    const connected =
      !!activeSession &&
      (activeSession.status === "starting" ||
        activeSession.status === "running" ||
        activeSession.status === "waiting");
    return buildUsageSnapshot({
      agentId: agent.id,
      agentLabel: agent.label,
      state: activeSession ? sessionUsageById[activeSession.id] : undefined,
      connected,
      engineQuota: engineQuotaRows,
      engineQuotaFetchedAt,
      engineOnline,
      engineQuotaStale,
      engineQuotaIssue,
      globalQuota,
    });
  }, [availableAgents, availableSessions, currentSessionId, sessionUsageById, engineQuotaRows, engineQuotaFetchedAt, engineOnline, engineQuotaStale, engineQuotaIssue, globalQuota]);

  // Portable app update check — delayed so it never stalls first paint.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void updateChecks.startup().then((info) => {
        if (!disposed && info) setAppUpdate(info);
      });
    }, 4000);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [updateChecks]);

  const handleCheckAppUpdate = useCallback(() => {
    if (!isTauriRuntime() || appUpdateBusy) return;
    setAppUpdateError(null);
    setAppUpdateBusy(true);
    void (async () => {
      try {
        const info = await updateChecks.manual();
        if (!info) {
          pushDebug({
            source: "update",
            level: "warn",
            summary: "check update returned null",
          });
          setAppUpdate({
            currentVersion: "",
            latestVersion: null,
            updateAvailable: false,
            releaseUrl: null,
            assetName: null,
            assetUrl: null,
            notes: null,
            note: t("app.updateCheckFailed"),
          });
          return;
        }
        if (info.updateAvailable) {
          setAppUpdate(info);
          return;
        }
        // Keep the result open so release notes can be read at any pace.
        const note =
          info.note ??
          `${t("app.upToDate", { version: info.currentVersion })}${
            info.latestVersion && info.latestVersion !== info.currentVersion
              ? t("app.upToDateRemote", { version: info.latestVersion })
              : ""
          }`;
        setAppUpdate({
          ...info,
          updateAvailable: false,
          note,
        });
      } catch (error) {
        pushDebug({
          source: "update",
          level: "error",
          summary: "check update failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        setAppUpdate({
          currentVersion: "",
          latestVersion: null,
          updateAvailable: false,
          releaseUrl: null,
          assetName: null,
          assetUrl: null,
          notes: null,
          note: t("app.updateCheckFailed"),
        });
      } finally {
        setAppUpdateBusy(false);
      }
    })();
  }, [appUpdateBusy, pushDebug, t, updateChecks]);

  /** Download the announced update and relaunch (footer 升级 / update banner). */
  const handleUpdateAndRelaunch = useCallback(() => {
    if (appUpdateBusy) return;
    void (async () => {
      setAppUpdateBusy(true);
      // 17MB 资产要十几秒到几分钟:先给进行中的 toast。旧实现只写 debug 日志,
      // 用户点完按钮界面毫无反应,实际下载已失败并停在旧版本。
      const version = appUpdate?.latestVersion ?? "";
      const progress = showToast({
        text: t("appUpdate.downloading", { version }),
        tone: "info",
        duration: 300_000,
      });
      setAppUpdateError(null);
      setAppUpdatePhase("download");
      try {
        await downloadAppUpdate();
        dismissToast(progress);
        showToast({ text: t("appUpdate.applying"), tone: "info", duration: 60_000 });
        setAppUpdatePhase("restart");
        await applyAppUpdateAndRelaunch();
      } catch (error) {
        dismissToast(progress);
        const message = error instanceof Error ? error.message : String(error);
        setAppUpdateError(message);
        pushDebug({
          sessionId: currentSessionId ?? "",
          level: "error",
          source: "update",
          summary: "app update failed",
          detail: message,
        });
        // 失败必须可见:带原因 + 最常见处方(网络中断 → 启用代理后重试)。
        showToast({
          text: t("appUpdate.failed", { error: message }),
          detail: t("appUpdate.failedHint"),
          tone: "error",
          duration: 12_000,
        });
        setAppUpdateBusy(false);
        setAppUpdatePhase(null);
      }
    })();
  }, [appUpdate?.latestVersion, appUpdateBusy, currentSessionId, pushDebug, t]);

  /**
   * Explorer "在此处打开 Marionette" / `--open-path`:
   * if folder has .marionette → project; otherwise → chat session.
   */
  const openProjectAtPath = useLatestCallback(async (rawPath: string) => {
    if (IS_DETACHED_WINDOW) return;
    const path = rawPath.trim();
    if (!path) return;
    try {
      const agentId = await localAgentAfterScan(agentsRef.current) ?? agents[0]!.id;
      const result = await openHere(path, agentId);
      if (result.kind === "project") {
        const project = result.project;
        const prior = projectsRef.current.filter((p) => p.id !== project.id);
        let nextProjects = [project, ...prior];
        try {
          nextProjects = await reorderProjectsApi([
            project.id,
            ...prior.map((p) => p.id),
          ]);
        } catch {
          /* order is best-effort */
        }
        setAvailableProjects(nextProjects);
        setOpenHereProjectId(project.id);
        setCurrentProjectId(project.id);
        const projectSessions = (await listProjectSessions(project.id)).map(asIdleOnLoad);
        setAvailableSessions((current) => {
          const others = current.filter(
            (s) => s.projectId !== project.id && s.projectId !== CHAT_PROJECT_ID,
          );
          return [...projectSessions, ...current.filter((s) => s.projectId === CHAT_PROJECT_ID), ...others];
        });
        await createSessionForProject(project.id, agentId, project);
        void refreshProjectContext(project.id);
        pushDebug({
          level: "info",
          source: "shell",
          summary: "open here",
          detail: project.rootPath,
        });
      } else if (result.kind === "chat") {
        const session = asIdleOnLoad(result.session);
        startupCreatedChatsRef.current = [
          session,
          ...startupCreatedChatsRef.current.filter((item) => item.id !== session.id),
        ];
        setDefaultFolderPath(session.cwd || path);
        setAvailableSessions((current) => [
          session,
          ...current.filter((s) => s.id !== session.id),
        ]);
        setOpenHereProjectId(null);
        setCurrentProjectId(CHAT_PROJECT_ID);
        setCurrentSessionId(session.id);
        setOpenSessionIds((current) => [
          session.id,
          ...current.filter((id) => id !== session.id),
        ]);
        setViewMode("clean");
        // The ref is populated by the current render; this also loads an
        // already-persisted transcript when the event arrives mid-session.
        openSessionRef.current(session);
        pushDebug({
          level: "info",
          source: "shell",
          summary: "open here → chat",
          detail: path,
        });
      }
    } catch (error) {
      pushDebug({
        level: "error",
        source: "shell",
        summary: "open here failed",
        detail: error instanceof Error ? error.message : String(error),
      });
      showToast({ text: t("project.openHereFailed"), tone: "error" });
    }
  });

  // Only a retry of a partial boot may reconstruct the startup layout.
  // Any newer input or rearrangement takes precedence over that snapshot.
  const partialWorkspace = useRef<{
    view: string;
    session: string;
    inputVersion: number;
    changed: boolean;
    snapshot: UiRestoreSnapshot | null;
    tabs: ReturnType<typeof pendingWorkspaceTabs>;
  } | null>(null);
  const isStartupSurface = (id: string) => id === "memo" ? !!startupSurface?.memoOpen :
    id.startsWith("document:") && (startupSurface?.documents ?? []).some(tab => tab.path === id.slice("document:".length));

  const [shelfMounted, setShelfMounted] = useState(false);
  const shelfRecovery = useShelfRecovery(({ projects: restoredProjects, sessions: rows, complete }) => {
    const fresh = restoredProjects.filter(project => !projectsRef.current.some(p => p.id === project.id));
    if (fresh.length) setAvailableProjects(existing => [...existing, ...fresh.filter(p => !existing.some(row => row.id === p.id))]);
    const known = new Set([...projectsRef.current, ...fresh].map(project => project.id));
    const found = rows.filter(row => !pendingDeletesRef.current.has(row.id) &&
      (row.projectId === CHAT_PROJECT_ID || known.has(row.projectId))).map(asIdleOnLoad);
    const append = (live: Session[]) => {
      const ids = new Set(live.map(s => s.id));
      return [...live, ...found.filter(s => !ids.has(s.id))];
    };
    const live = sessionsRef.current;
    const merged = append(live);
    sessionsRef.current = merged;
    setAvailableSessions(append);

    const pending = partialWorkspace.current;
    pending?.tabs.available(merged);
    if (complete) partialWorkspace.current = null;
    const current = splitStateRef.current;
    const active = currentSessionIdRef.current;
    if (!pending && (active || openTabIds(current).length)) return;
    const restored = pickRestoredSession(merged, {
      detachedSessionId: DETACHED_SESSION_ID,
      excludeSessionIds: detachedOwnedIdsRef.current,
      maxLeaves: MAX_PANES,
      snapshot: pending?.snapshot ?? startupUiRestore,
      isKnownTab: isStartupSurface,
    });
    if (restored) {
      const available = new Set(live.map(s => s.id));
      const recovered = new Set(restored.openSessionIds.filter(id => !available.has(id)));
      if (!recovered.size) return;
      if (pending && !IS_DETACHED_WINDOW) {
        pending.changed ||= pending.session !== active || pending.view !== workspaceView(current)
          || pending.inputVersion !== composerInputVersion();
        if (pending.changed) {
          // Never reopen a tab the user deliberately closed or steal focus.
          const base = surfaceTreeBase();
          if (!openTabIds(base).length) return;
          commitSplit(recoverBackgroundTabs(base, restored.splitState, recovered));
          return;
        }
        pending.view = workspaceView(restored.splitState);
        pending.session = restored.session.id;
      }
      setCurrentProjectId(restored.session.projectId);
      currentSessionIdRef.current = restored.session.id;
      setCurrentSessionId(restored.session.id);
      commitSplit(restored.splitState);
    } else if (complete && !IS_DETACHED_WINDOW && !known.size && merged.every(s => s.origin === "chief" && !s.startedAt)) {
      setFirstRun(true);
    }
  }, () => new Set(sessionsRef.current.map(row => row.id)), () => projectsRef.current);
  const shelfRecoveryRetry = useLatestCallback(() => shelfRecovery.notice?.retry());
  const blockedByShelfRead = useLatestCallback((id: string) => {
    const issue = shelfRecovery.notice;
    if (!issue || !(id === CHAT_PROJECT_ID ? issue.chats : issue.projects || issue.groups.some(p => p.id === id))) return false;
    issue.retry();
    return true;
  });

  useEffect(() => {
    let disposed = false;
    const startupSessions = sessionsRef.current;
    const startupProjects = projectsRef.current;
    const startupInteraction = { project: currentProjectIdRef.current, session: currentSessionIdRef.current,
      view: workspaceView(splitStateRef.current), inputVersion: composerInputVersion() };
    const userMovedSinceStart = () => startupInteractionChanged(startupInteraction, {
      project: currentProjectIdRef.current, session: currentSessionIdRef.current,
      view: workspaceView(splitStateRef.current), inputVersion: composerInputVersion(),
    });
    void (async () => {
      const rawLaunch =
        !IS_DETACHED_WINDOW && isTauriRuntime()
          ? await takeLaunchOpenPath()
          : null;
      // P1-9: the handoff may be a bare path, a prompt-link URL, or the
      // versioned JSON — parseLaunchHandoffPayload accepts all three.
      const launchHandoff = parseLaunchHandoffPayload(rawLaunch);
      const launchPath = launchHandoff.kind === "open-path" ? launchHandoff.path : null;
      const defaultFolder = launchPath ?? (await getDefaultFolder());
      if (defaultFolder) setDefaultFolderPath(defaultFolder);
      if (launchHandoff.kind === "prompt-link") pendingPromptLinkRef.current = launchHandoff;

      const [nextProjects, nextAgents, nextProxy] = await Promise.all([
        shelfRecovery.readProjects(),
        listAgents(),
        getProxyConfig(),
      ]);
      let resolvedProjects = nextProjects == null ? [] :
        nextProjects.length > 0 || isTauriRuntime() ? nextProjects : withoutGhostProjects(projects);
      let incomplete = !nextProjects;
      const resolvedAgents = nextAgents.length > 0 ? nextAgents : agents;
      setAvailableAgents(resolvedAgents);
      setProxyConfigState(nextProxy);

      const loadAllSessions = async (projectList: Project[]) => {
        // 页面加载时的冷裁决（2026-12-06）：必须在第一次 list_sessions 之前。
        // 回合是在没有页面听的时候结束的对话（重载 / 渲染进程被杀），别再
        // 以「运行中」的样子恢复出来——每次页面加载只做一次。
        if (isTauriRuntime() && !startupSettleDoneRef.current) {
          startupSettleDoneRef.current = true;
          await settleStaleSessions();
        }
        // Prioritize the last active project without changing the persisted shelf order.
        const preferred = startupUiRestore?.projectId;
        const prioritized = preferred ? [...projectList].sort((a, b) =>
          Number(b.id === preferred) - Number(a.id === preferred)) : projectList;
        const { sessions: rows, issue } = await shelfRecovery.readSessions(prioritized, !nextProjects);
        incomplete = !!issue;
        if (issue && (IS_DETACHED_WINDOW || leftCollapsed)) {
          showToast({ text: t("shelfRead.partial"), tone: "error",
            action: { label: t("common.retry"), run: shelfRecoveryRetry } });
        }
        return rows.map(asIdleOnLoad);
      };
      // A user can click “新建对话” while the initial storage reads are still
      // in flight. Keep any such Chat rows that were not present in the read
      // result; otherwise the later restore pass would erase the new dialog.
      const setLoadedSessions = (loaded: Session[]): Session[] => {
        const merge = (current: Session[]) => mergeStartupSessions(startupSessions, current, loaded,
          startupCreatedChatsRef.current, new Set(pendingDeletesRef.current.keys()));
        const merged = merge(sessionsRef.current);
        sessionsRef.current = merged;
        setAvailableSessions(merge);
        void repairInjectedLabels(merged);
        return merged;
      };

      const rememberPartial = (rows: Session[], changed: boolean, tree = emptyWorkspace(), session = "") => {
        if (!incomplete) return;
        const snapshot = startupUiRestore ?? loadUiRestore();
        partialWorkspace.current = {
          view: workspaceView(tree),
          session,
          inputVersion: composerInputVersion(),
          changed,
          snapshot,
          tabs: pendingWorkspaceTabs(snapshot, rows, {
            excludeSessionIds: detachedOwnedIdsRef.current,
            maxLeaves: MAX_PANES,
            isKnownTab: isStartupSurface,
          }),
        };
      };

      // Cold start from Explorer / CLI. A folder that already owns
      // `.marionette` is a project; a plain folder becomes one Chat session.
      if (launchPath) {
        try {
          const agentId = await localAgentAfterScan(resolvedAgents) ?? agents[0]!.id;
          const result = await openHere(launchPath, agentId);
          if (result.kind === "project") {
            const project = result.project;
            const prior = resolvedProjects.filter((p) => p.id !== project.id);
            resolvedProjects = [project, ...prior];
            try {
              resolvedProjects = await reorderProjectsApi([
                project.id,
                ...prior.map((p) => p.id),
              ]);
            } catch {
              /* best-effort pin */
            }
            const listed = resolvedProjects;
            resolvedProjects = mergeStartupProjects(startupProjects, projectsRef.current, listed);
            setAvailableProjects(current => mergeStartupProjects(startupProjects, current, listed));
            setOpenHereProjectId(project.id);

            const loadedSessions = await loadAllSessions(resolvedProjects);
            rememberPartial(setLoadedSessions(loadedSessions), true);

            const newSession = await createSessionApi(project.id, agentId);
            if (newSession) {
              const last = getLastUsedDefaults(agentId);
              let sessionWithPrefs = newSession;
              if (last) {
                sessionWithPrefs = {
                  ...newSession,
                  preferredModel: last.modelId,
                  preferredMode: last.modeId,
                  preferredEffort: last.effort,
                  preferredEffortId: last.effortId,
                  preferredAlwaysApprove: last.alwaysApprove,
                };
                void updateSessionPrefs(newSession.id, {
                  preferredModel: sessionWithPrefs.preferredModel,
                  preferredMode: sessionWithPrefs.preferredMode,
                  preferredEffort: sessionWithPrefs.preferredEffort,
                  preferredEffortId: sessionWithPrefs.preferredEffortId,
                  preferredAlwaysApprove: sessionWithPrefs.preferredAlwaysApprove,
                }).catch(() => undefined);
              }
              setAvailableSessions((current) => [
                sessionWithPrefs,
                ...current.filter((s) => s.id !== sessionWithPrefs.id),
              ]);
              if (!userMovedSinceStart()) {
                setCurrentProjectId(project.id);
                setOpenSessionIds([sessionWithPrefs.id]);
                setCurrentSessionId(sessionWithPrefs.id);
                setViewMode("clean");
              }
            }
          } else {
            const session = asIdleOnLoad(result.session);
            const loadedSessions = await loadAllSessions(resolvedProjects);
            const listed = resolvedProjects;
            resolvedProjects = mergeStartupProjects(startupProjects, projectsRef.current, listed);
            setAvailableProjects(current => mergeStartupProjects(startupProjects, current, listed));
            rememberPartial(setLoadedSessions([
              session,
              ...loadedSessions.filter((item) => item.id !== session.id),
            ]), true);
            setOpenHereProjectId(null);
            if (!userMovedSinceStart()) {
              setCurrentProjectId(CHAT_PROJECT_ID);
              setCurrentSessionId(session.id);
              setOpenSessionIds([session.id]);
              setViewMode("clean");
            }
          }
          // Context scan runs via currentProjectId effect after state commits.
          return;
        } catch (error) {
          pushDebug({
            level: "error",
            source: "shell",
            summary: "launch open-path failed",
            detail: error instanceof Error ? error.message : String(error),
          });
          showToast({ text: t("project.openHereFailed"), tone: "error" });
          // Fall through to normal restore.
        }
      }

      const listedProjects = resolvedProjects;
      resolvedProjects = mergeStartupProjects(startupProjects, projectsRef.current, listedProjects);
      setAvailableProjects(current => mergeStartupProjects(startupProjects, current, listedProjects));
      const loadedSessions = await loadAllSessions(resolvedProjects);
      const effectiveSessions = setLoadedSessions(loadedSessions);
      // Mari has a built-in "chief" session even in a brand new profile. Decide
      // once, after restore, so existing users never see the guide flash on boot
      // or appear after closing the last chat.
      setFirstRun(!incomplete && !IS_DETACHED_WINDOW && !launchPath && !pendingPromptLinkRef.current &&
        !resolvedProjects.length && effectiveSessions.every(row => row.origin === "chief" && !row.startedAt));
      if (effectiveSessions.length > 0 || isTauriRuntime()) {
        // Focus the dialog the user last used (agent/model/mode/effort already
        // ride on the session row). Detached windows still pin to their URL id.
        const startupChat = startupCreatedChatsRef.current.find((session) =>
          effectiveSessions.some((candidate) => candidate.id === session.id),
        );
        const excludeSessionIds = new Set<string>();
        if (!IS_DETACHED_WINDOW && isTauriRuntime()) {
          const visibleDetached = await listVisibleDetachedSessionIds();
          for (const id of visibleDetached) {
            excludeSessionIds.add(id);
            detachedOwnedIdsRef.current.add(id);
          }
        }
        const restored = startupChat
          ? {
              session: startupChat,
              openSessionIds: [startupChat.id],
              splitState: migrateFromFlat([startupChat.id], startupChat.id),
            }
          : pickRestoredSession(effectiveSessions, {
              detachedSessionId: DETACHED_SESSION_ID,
              excludeSessionIds,
              maxLeaves: MAX_PANES,
              // Browser pages never restore. A cold start must not create child WebViews.
              isKnownTab: isStartupSurface,
            });
        const interacted = userMovedSinceStart();
        rememberPartial(effectiveSessions, !!startupChat || interacted, restored?.splitState, restored?.session.id);
        if (interacted && (!startupChat || (currentSessionIdRef.current && currentSessionIdRef.current !== startupChat.id))) return;
        if (restored) {
          const preferred = restored.session;
          setCurrentProjectId(preferred.projectId);
          currentSessionIdRef.current = preferred.id;
          setCurrentSessionId(preferred.id);
          openSessionIdsRef.current = restored.openSessionIds;
          setOpenSessionIds(restored.openSessionIds);
          if (!IS_DETACHED_WINDOW) {
            splitStateRef.current = restored.splitState;
            setSplitState(restored.splitState);
          }
          setViewMode("clean");
          if (IS_DETACHED_WINDOW) {
            setLeftCollapsed(true);
            try {
              const { getCurrentWindow } = await import("@tauri-apps/api/window");
              void getCurrentWindow().setTitle(preferred.label || "Marionette");
            } catch {
              /* browser preview */
            }
          }
        } else {
          setCurrentSessionId("");
          setOpenSessionIds([]);
          setCurrentProjectId(CHAT_PROJECT_ID);
        }
      }

    })().then(() => {
      if (!disposed && isTauriRuntime() && !IS_DETACHED_WINDOW) setShelfMounted(true);
    });
    return () => { disposed = true; };
  }, [pushDebug]);

  // While restoring or busy opening a prior request, leave the next one on
  // disk. The host sends a wake-up signal until this window consumes it.
  const handleOpenRequest = useLatestCallback(async () => {
    const raw = await takePendingOpenPath();
    if (!raw) return;
    const handoff = parseLaunchHandoffPayload(raw);
    if (handoff.kind === "open-path") await openProjectAtPath(handoff.path);
    else if (handoff.kind === "prompt-link") await applyPromptLinkRef.current(handoff);
    else if (handoff.kind === "invalid") {
      showToast({ text: t("project.openHereFailed"), tone: "error" });
    }
  });
  const openRequestFailed = useLatestCallback((error: unknown) => {
    pushDebug({ source: "shell", summary: "open-path handoff failed", level: "warn", detail: String(error) });
    showToast({ text: t("project.openHereFailed"), tone: "error" });
  });
  useEffect(() => {
    if (!shelfMounted || !isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let disposed = false;
    let busy = false;
    let notified = false;
    let unlisten: (() => void) | undefined;
    const check = async () => {
      if (disposed || busy) return;
      busy = true;
      try {
        await handleOpenRequest();
        notified = false;
      } catch (error) {
        if (!notified) openRequestFailed(error);
        notified = true;
      } finally {
        busy = false;
      }
    };
    void listen(OPEN_PATH_EVENT, check).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }, openRequestFailed);
    return () => { disposed = true; unlisten?.(); };
  }, [shelfMounted, handleOpenRequest, openRequestFailed]);

  // Keep "last window" fresh so a crash / quit mid-session still restores.
  // Detached shells must not overwrite the main window's restore target.
  useEffect(() => {
    if (IS_DETACHED_WINDOW) return;
    if (!shelfRecovery.notice) partialWorkspace.current = null;
    if (!currentSessionId || currentSessionId.startsWith("session-empty-")) return;
    if (startupSurface && !surfaceRestoreAppliedRef.current) return;
    let tree = splitState;
    let ids = openSessionIds;
    if (shelfRecovery.notice) {
      const pending = partialWorkspace.current;
      if (!pending) return;
      // A flat strip mirrors its new selection into the tree one render later.
      // Do not record this intermediate state, or the partial startup itself.
      if (leafCount(tree) === 1 && !openTabIds(tree).some(isSurfaceTabId) &&
          (focusedSessionTabIndex(tree) !== currentSessionId || tabIdsFromTree(tree).length !== ids.length)) return;
      pending.changed ||= pending.session !== currentSessionId || pending.view !== workspaceView(tree);
      if (!pending.changed) return;
      pending.tabs.available(sessionsRef.current);
      tree = pending.tabs.checkpoint(tree, detachedOwnedIdsRef.current);
      ids = tabIdsFromTree(tree);
    }
    saveUiRestore({
      sessionId: currentSessionId,
      projectId: currentProjectId,
      openSessionIds: ids,
      splitLayout: serialize(tree),
      surface: {
        documents: docTabs,
        memoOpen,
        active: activeDocPath
          ? { kind: "document", path: activeDocPath }
          : memoActive
            ? { kind: "memo" }
            : null,
        // Browser URLs are intentionally omitted. Child WebViews are never
        // recreated during cold start; old browser fields are ignored on read.
      },
    });
  }, [
    activeDocPath,
    currentProjectId,
    currentSessionId,
    docTabs,
    memoActive,
    memoOpen,
    openSessionIds,
    splitState,
    startupSurface,
    shelfRecovery.notice,
  ]);

  useEffect(() => {
    if (!composerAutoFocus) return;
    if (!currentSessionId || currentSessionId.startsWith("session-empty-")) return;
    const id = window.requestAnimationFrame(() => setComposerAutoFocus(false));
    return () => window.cancelAnimationFrame(id);
  }, [composerAutoFocus, currentSessionId]);

  // Reap aged hidden detached windows (about:blank) — never blanks recent closes.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    void bindDetachedWindowReaper().then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  // Main: take / release stream ownership when a detached SPA is ready or hidden.
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let unlistenReady: (() => void) | undefined;
    let unlistenHidden: (() => void) | undefined;
    void listen<DetachedReadyPayload>(DETACHED_READY_EVENT, (event) => {
      const sessionId = event.payload?.sessionId;
      if (!sessionId) return;
      detachedOwnedIdsRef.current.add(sessionId);
      const pending = transcriptSaveTimers.current.get(sessionId);
      if (pending) {
        clearTimeout(pending);
        transcriptSaveTimers.current.delete(sessionId);
      }
      dropSessionRails([sessionId]);
      transcriptLoadedRef.current.delete(sessionId);
    }).then((fn) => {
      unlistenReady = fn;
    });
    void listen<string>(DETACHED_HIDDEN_EVENT, (event) => {
      const label = typeof event.payload === "string" ? event.payload : "";
      const sessionId = sessionIdFromDetachedLabel(label);
      if (!sessionId) return;
      detachedOwnedIdsRef.current.delete(sessionId);
      reloadingSessionsRef.current.add(sessionId);
      const pending = transcriptSaveTimers.current.get(sessionId);
      if (pending) {
        clearTimeout(pending);
        transcriptSaveTimers.current.delete(sessionId);
      }
      transcriptLoadedRef.current.delete(sessionId);
      dropSessionRails([sessionId]);
      void loadSessionTranscriptRef.current(sessionId).finally(() => {
        reloadingSessionsRef.current.delete(sessionId);
      });
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const alreadyOpen =
        Boolean(paneOfSession(splitStateRef.current, sessionId)) ||
        openSessionIdsRef.current.includes(sessionId);
      if (session && !alreadyOpen) {
        openSessionRef.current(session);
      }
    }).then((fn) => {
      unlistenHidden = fn;
    });
    return () => {
      unlistenReady?.();
      unlistenHidden?.();
    };
  }, []);

  // Main window only: detached shells hand their dialog back (merge button /
  // drag-over-main drop) → re-adopt the tab and hide the shell.
  useEffect(() => {
    if (IS_DETACHED_WINDOW) return;
    let unlistenMerge: (() => void) | undefined;
    let unlistenGlow: (() => void) | undefined;
    void listenMergeBackRequests(async (payload) => {
      // Surface merge-back (2026-11-18): adopt the memo/document tab back
      // into the tree, then hide the shell.
      if (payload.surface) {
        const ref = payload.surface;
        const tabId = ref.kind === "memo" ? "memo" : documentSurfaceTabId(ref.path);
        if (ref.kind !== "memo") {
          const title = ref.path.split(/[\\/]/).pop() ?? ref.path;
          setDocTabs((tabs) =>
            tabs.some((tab) => tab.path === ref.path) ? tabs : [...tabs, { path: ref.path, title }],
          );
        }
        // A button click should return to the focused pane, even when the
        // floating window happens to overlap the main window. Only a real
        // drag supplies a drop location.
        const dropClient = payload.dropClient;
        let drop: DropKind = {
          kind: "activate",
          paneId: splitStateRef.current.focusedPaneId,
        };
        if (dropClient) {
          const hit = hitTestTabDropByTabId(tabId, dropClient.x, dropClient.y);
          if (hit.kind === "split" || hit.kind === "activate" || hit.kind === "insert-tab") {
            drop = hit;
          }
        }
        commitSplit(
          adoptExternalSession(surfaceTreeBase(), tabId, drop, { maxLeaves: MAX_PANES }),
        );
        await hideDetachedSurfaceWindow(ref);
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const { getCurrentWebview } = await import("@tauri-apps/api/webview");
          await getCurrentWebview().show();
          const win = getCurrentWindow();
          await win.show();
          await win.unminimize();
          await win.setFocus();
        } catch {
          /* optional */
        }
        return;
      }
      const sessionId = payload.sessionId;
      detachedOwnedIdsRef.current.delete(sessionId);
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const dropClient = payload.dropClient ?? (await readMainDropClient());
      let drop: DropKind = {
        kind: "activate",
        paneId: splitStateRef.current.focusedPaneId,
      };
      if (dropClient && session) {
        const hit = hitTestTabDrop(session, dropClient.x, dropClient.y);
        if (hit.kind === "split" || hit.kind === "activate" || hit.kind === "insert-tab") {
          drop = hit;
        }
      }
      if (session) {
        const tree = surfaceTreeBase();
        commitSplit(adoptExternalSession(tree, session.id, drop, { maxLeaves: MAX_PANES }));
        openSessionRef.current(session);
        void broadcastSessionPatch({
          sessionId: session.id,
          status: session.status,
          label: session.label,
        });
        pushDebugRef.current({
          sessionId: session.id,
          level: "info",
          source: "split",
          summary: `merge-back drop kind=${drop.kind}${drop.kind === "split" ? ` edge=${drop.edge}` : ""} pane=${"paneId" in drop ? drop.paneId : ""}`,
        });
      }
      await hideDetachedWindowForSession(sessionId);
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        // Lift webview suspension (hidden-in-background main window) before
        // showing, or the window comes back blank.
        await getCurrentWebview().show();
        const win = getCurrentWindow();
        await win.show();
        await win.unminimize();
        await win.setFocus();
      } catch {
        /* optional */
      }
    }).then((fn) => {
      unlistenMerge = fn;
    });
    void listenMergeHighlights(setMergeTargetActive).then((fn) => {
      unlistenGlow = fn;
    });
    return () => {
      unlistenMerge?.();
      unlistenGlow?.();
    };
  }, []);

  /**
   * Drop in-memory transcript for cold sessions (not open, not live ACP).
   * Disk is source of truth; re-open reloads via loadSessionTranscript.
   * Never touches open tabs / streaming / delegate children.
   */
  const recentFocusedSessionIdsRef = useRef<string[]>([]);
  useEffect(() => {
    if (!currentSessionId) return;
    const prev = recentFocusedSessionIdsRef.current;
    if (prev[0] === currentSessionId) return;
    recentFocusedSessionIdsRef.current = [
      currentSessionId,
      ...prev.filter((id) => id !== currentSessionId),
    ].slice(0, 32);
  }, [currentSessionId]);

  const pruneColdSessionMemory = useCallback(async () => {
    const currentHot = () => collectHotSessionIds({
      currentSessionId: currentSessionIdRef.current,
      openSessionIds: openSessionIdsRef.current,
      visibleSessionIds: visibleIdsFromTree(splitStateRef.current),
      recentSessionIds: recentFocusedSessionIdsRef.current,
      sessions: sessionsRef.current,
      delegateMeta: delegateMetaRef.current,
    });
    const cold = coldSessionIdsFromMap(shadowBySessionRef.current, currentHot());
    if (cold.length === 0) return;

    const flushed: string[] = [];
    for (const sessionId of cold) {
      // Don't drop while a debounced save is still pending — flush first.
      const pending = transcriptSaveTimers.current.get(sessionId);
      if (pending) {
        clearTimeout(pending);
        transcriptSaveTimers.current.delete(sessionId);
      }
      // X4（2026-11-06）：内容自上次落盘一字未变 → 磁盘已是最新，直接丢
      // rail，跳过 persistRailsNow（它会 ensureFullTranscript 把截断头整段
      // 装回内存再全量重写——每 2 分钟一次的秒级卡顿源，HDD + Defender
      // 尤甚）。判定与流式落盘的前缀比对同口径（引用全等，不克隆）。
      if (isPersistClean(sessionId)) {
        flushed.push(sessionId);
        continue;
      }
      const events = persistableEventsForSession(
        shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS,
        sessionId,
      );
      try {
        if (isTauriRuntime() && events.length > 0) {
          await persistRailsNow(sessionId);
        }
        flushed.push(sessionId);
      } catch {
        // Keep memory if disk write failed — never lose the only copy.
      }
    }
    if (flushed.length === 0) return;

    // The user may have reopened a conversation or a new event may have
    // arrived while a different rail was being written.
    const hot = currentHot();
    const drop = new Set(flushed.filter(id =>
      !hot.has(id) && !transcriptLoadingRef.current.has(id) && isPersistClean(id)
    ));
    if (!drop.size) return;
    for (const id of drop) {
      transcriptLoadedRef.current.delete(id);
      // olderHeads 的截断起点随 rail 一起丢（重开时 tail 加载自动重播种；
      // 原先从不清理，是每会话一条的小泄漏）。
      delete olderHeadsRef.current[id];
    }
    dropSessionRails(drop);
    setSessionUsageById((current) => {
      let changed = false;
      const next = { ...current };
      for (const id of drop) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : current;
    });
    // Activity stamps are tiny; still drop cold ones to avoid unbounded maps.
    setLastActivityById((current) => {
      let changed = false;
      const next = { ...current };
      for (const id of drop) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  // Periodic cold-session prune (open tabs / live turns are never dropped).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const tick = () => {
      void pruneColdSessionMemory();
    };
    // First pass after idle boot; then every 2 minutes.
    const first = window.setTimeout(tick, 45_000);
    const interval = window.setInterval(tick, 120_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [pruneColdSessionMemory]);

  // Keep shelf/tabs/title in sync across main + detached windows.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    void listenSessionPatches((patch) => {
      setAvailableSessions((current) => {
        let changed = false;
        const next = current.map((s) => {
          if (s.id !== patch.sessionId) return s;
          const label = patch.label ?? s.label;
          const labelSource = patch.labelSource ?? s.labelSource;
          const status = patch.status ?? s.status;
          // Pin travels as an explicit field: `null` means unpinned, so it cannot
          // use the `?? s.x` fallback the others rely on.
          const pinnedAt =
            patch.pinnedAt === undefined ? s.pinnedAt : patch.pinnedAt;
          if (
            label === s.label &&
            labelSource === s.labelSource &&
            status === s.status &&
            pinnedAt === s.pinnedAt
          ) return s;
          changed = true;
          const processId =
            status === "exited" || status === "error" ? null : s.processId;
          return { ...s, label, labelSource, status, processId, pinnedAt };
        });
        return changed ? next : current;
      });
      if (
        IS_DETACHED_WINDOW &&
        DETACHED_SESSION_ID === patch.sessionId &&
        patch.label
      ) {
        void import("@tauri-apps/api/window")
          .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(patch.label!))
          .catch(() => undefined);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    // Full per-event handler. Runs from flushAcpInbox in batches — never
    // straight from the Tauri listener (see the batching block after the body).
    const handleAcpEvent = (payload: AcpEvent) => {
      // ACP wire already logged in Rust emit_event → dev.log
      if (payload.sessionId) touchActivity(payload.sessionId);

      // Codex goal snapshot: `session_info_update` under the AIR namespace.
      // Kept off the transcript scan — this state drives the goal strip and the
      // long-running turn hygiene, and only changes when the goal itself does.
      if (payload.sessionId && isAcpTranscriptMethod(payload.method)) {
        const update = getSessionUpdate(payload.data);
        const kind = update ? getSessionUpdateKind(update) : "";
        if (update && kind.toLowerCase().replace(/[_-]/g, "") === "sessioninfoupdate") {
          const goal = parseCodexGoalSnapshot(update as Record<string, unknown>);
          if (goal !== undefined) {
            const sid = payload.sessionId;
            setGoalBySession((current) => {
              const prev = current[sid];
              if (goal === null) {
                if (!(sid in current) || prev === null) return current;
                return { ...current, [sid]: null };
              }
              if (
                prev &&
                prev.objective === goal.objective &&
                prev.status === goal.status &&
                prev.tokenBudget === goal.tokenBudget &&
                prev.tokensUsed === goal.tokensUsed
              ) {
                return current;
              }
              return { ...current, [sid]: goal };
            });
          }
        }
      }

      // A cancel closes the visible turn immediately, but some adapters keep
      // the old prompt handler alive for several seconds. Rust forwards the
      // eventual JSON-RPC response as this private boundary; only now is the
      // wire slot safe for the queued follow-up.
      if (payload.sessionId && payload.method === "session/cancel/ack") {
        const sid = payload.sessionId;
        disarmCancelWatchdog(sid);
        turns.streamSuppressed.delete(sid);
        turns.cancelIgnored.delete(sid);
        releaseTurnSlotWaiters(turns.slotWaiters, sid);
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "interrupt",
          summary: "agent acknowledged session/cancel",
        });
        queueMicrotask(() => drainQueuedSendRef.current(sid));
      }

      // @-delegate children: any event re-arms the 600s idle timeout.
      if (payload.sessionId && delegateMetaRef.current.has(payload.sessionId)) {
        const meta = delegateMetaRef.current.get(payload.sessionId);
        if (meta && !meta.finished) {
          if (meta.idleTimer) clearTimeout(meta.idleTimer);
          meta.idleTimer = setTimeout(() => {
            finalizeDelegateChildRef.current(payload.sessionId, "timeout", t("app.noEvents600s"));
          }, DELEGATE_IDLE_TIMEOUT_MS);
        }
      }

      // Marionette prompted this agent itself (a finished worker woke it).
      if (payload.sessionId && payload.method === "turn/start") {
        hostTurnStartedRef.current(payload.sessionId, payload.data);
        return;
      }

      // Did the *turn* end? That — not mere set_config rpc/response — is what
      // proves a cancel landed / a prompt finished (Codeg: TurnComplete only).
      if (
        payload.sessionId &&
        (isTurnCompleteMethod(payload.method) ||
          payload.method === "process/ended" ||
          payload.method === "process/stopped")
      ) {
        // The synthetic cancel boundary closes Working, but the agent-side
        // prompt may still be unwinding. Only session/cancel/ack (or a real
        // boundary from another turn) opens the wire gate.
        const cancelStillUnwinding =
          payload.method === "turn/complete" &&
          (payload.data as { source?: unknown } | null)?.source === "session/cancel";
        if (!cancelStillUnwinding) {
          disarmCancelWatchdog(payload.sessionId);
          turns.cancelIgnored.delete(payload.sessionId);
          releaseTurnSlotWaiters(turns.slotWaiters, payload.sessionId);
        }
        turns.endedAt[payload.sessionId] = Date.now();
        if (payload.method === "process/ended" || payload.method === "process/stopped") {
          // The goal lived in that process; a stale "active" strip would lie
          // until the next spawn republishes it.
          const ended = payload.sessionId;
          setGoalBySession((current) => {
            if (!(ended in current) || current[ended] === null) return current;
            return { ...current, [ended]: null };
          });
        }
        // A re-entry segment ends here too — adapters that do send a boundary
        // for the continuation let the normal turn/complete path below seal
        // and notify (it already sees status "running" from the arm).
        disarmAgentReentry(payload.sessionId);
        // Keep suppressing late Thinking/Reply until a queued follow-up is
        // actually wired — cancel emits turn/complete immediately, before
        // drain creates the next You card. Process death pauses the queue.
        const keepSuppressed =
          payload.method !== "process/ended" &&
          payload.method !== "process/stopped" &&
          !!sendQueues.first(payload.sessionId);
        if (!keepSuppressed && !cancelStillUnwinding) {
          turns.streamSuppressed.delete(payload.sessionId);
        }
        turns.finalize[payload.sessionId] = finalizeTurnFileChangesRef.current(payload.sessionId);
        // Finalize @-delegate child when its turn ends.
        if (delegateMetaRef.current.has(payload.sessionId)) {
          if (payload.method === "process/ended" || payload.method === "process/stopped") {
            finalizeDelegateChildRef.current(
              payload.sessionId,
              "cancelled",
              t("app.interruptedOnClose"),
            );
          } else if (payload.kind === "error" || turnStopReason(payload.data) === "error") {
            finalizeDelegateChildRef.current(
              payload.sessionId,
              "failed",
              formatAcpRpcError(payload.data) || "rpc error",
            );
          } else if (turnStopReason(payload.data) === "cancelled") {
            finalizeDelegateChildRef.current(
              payload.sessionId,
              "cancelled",
              "interrupted",
            );
          } else {
            finalizeDelegateChildRef.current(payload.sessionId, "done");
          }
        }
      }

      // Per-model context ceiling, so `used / size` works for agents that never
      // send usage_update (Grok). Never overwrites a live usage_update size.
      if (payload.kind === "system" && payload.method === "session/ready") {
        const size = (payload.data as { contextSize?: unknown } | null)?.contextSize;
        setSessionUsageById((current) => {
          const seeded = applyModelContextSize(
            current[payload.sessionId],
            typeof size === "number" ? size : null
          );
          if (!seeded) return current;
          return { ...current, [payload.sessionId]: seeded };
        });
        const title = extractAcpSessionTitle(payload.data);
        if (title) applyAgentSessionTitle(payload.sessionId, title);
      }

      // Antigravity: the server prints the Google OAuth consent URL while a
      // sign-in is pending and opens the default browser itself. This notice
      // card is the fallback surface for when that browser never appeared
      // (remote desktop / no default browser) — the URL is selectable text.
      if (payload.kind === "system" && payload.method === "antigravity/auth-url") {
        const url = (payload.data as { url?: unknown } | null)?.url;
        if (typeof url === "string" && url && payload.sessionId) {
          updateSessionEvents(
            payload.sessionId,
            (current) => [
              ...current,
              sessionNoticeEvent(payload.sessionId, {
                severity: "warning",
                title: t("app.antigravityAuthTitle"),
                description: `${t("app.antigravityAuthDesc")}\n${url}`,
              }),
            ],
            { publish: true },
          );
        }
      }

      // Live transcript: thinking / tool / assistant stream as events arrive.
      // OpenCode v2 child sessions arrive as `opencode/session/child_update`
      // when we advertised child-session-updates; otherwise they are projected
      // onto session/update with `_meta["opencode/child-session"]`.
      if (payload.method === "session/update") {
        // Context window / cost / vendor rate-limit meta
        // A live context reading inside this turn marks the turn's ledger entry
        // ctx-fresh (frozen seeded values must not enter the occupancy chart).
        const liveCtx = extractUsageFromAcpData(payload.data);
        if (liveCtx && liveCtx.contextUsed != null) {
          turns.ctxFresh[payload.sessionId] = true;
        }
        setSessionUsageById((current) => {
          const prev = current[payload.sessionId];
          const merged = mergeUsageFromAcp(prev, payload.data);
          if (!merged) return current;
          recordGlobalQuotaWindows(payload.sessionId, prev?.windows, merged.windows, merged.source);
          return { ...current, [payload.sessionId]: merged };
        });

        const update = getSessionUpdate(payload.data);
        // compaction_update (stable ACP since v1.25; we advertise session.compaction):
        // Count completions only. Summary text belongs to the transcript, never the ledger.
        if (update && getSessionUpdateKind(update) === "compaction_update" && (update as { status?: unknown }).status === "completed") {
          turns.compactions[payload.sessionId] = (turns.compactions[payload.sessionId] ?? 0) + 1;
        }
        const title = extractAcpSessionTitle(payload.data);
        if (title) applyAgentSessionTitle(payload.sessionId, title);

        // ACP slash command catalogue for Composer `/` autocomplete.
        const slashList = parseAvailableCommandsUpdate(payload.data);
        if (slashList) {
          setSlashCommandsById((current) => ({
            ...current,
            [payload.sessionId]: slashList,
          }));
        }

        // ACP plan (TodoWrite / plan tool) — full replace per update.
        const planEntries = parseAcpPlanUpdate(payload.data);
        if (planEntries) {
          setPlanBySessionId((current) => ({
            ...current,
            [payload.sessionId]: planEntries,
          }));
        }
      }

      if (isAcpTranscriptMethod(payload.method)) {
        const extracted = extractAcpUpdateText(payload.data);
        if (
          extracted &&
          (extracted.role === "assistant" ||
            extracted.role === "thought" ||
            extracted.role === "tool" ||
            extracted.role === "system")
        ) {
          // User hit Interrupt: drop late Thinking/Reply so they cannot glue
          // onto the sealed Interrupted notification. Tool status still lands.
          const streamSuppressed =
            turns.streamSuppressed.has(payload.sessionId) &&
            (extracted.role === "assistant" || extracted.role === "thought");
          if (!streamSuppressed) {
            // 再次进入对话: the agent is producing again while Marionette
            // considers the session idle (post-turn background continuation).
            // Arm on text, thoughts or a new tool call; once armed, any
            // transcript chunk (tool status included) refreshes the quiet timer.
            const reentryArmed = turns.reentry[payload.sessionId];
            const probeTurn = turns.probe.has(payload.sessionId);
            if (reentryArmed) {
              if (
                !probeTurn &&
                (extracted.role === "assistant" ||
                  extracted.role === "thought" ||
                  extracted.role === "tool")
              ) {
                armAgentReentryRef.current(payload.sessionId);
              }
            } else if (
              // A hidden usage probe (codex `/status`, claude `/usage`) is not
              // the agent resuming on its own. The probe never enters the
              // composer state machine, so the session is still "waiting" and
              // its chunk would arm re-entry against the *previous* turn's
              // boundary — the 2026-11-12 "click refresh, the dialog starts
              // working again" report. Probe turns never arm.
              !probeTurn &&
              showsAgentWorking(extracted)
            ) {
              const sess = sessionsRef.current.find((s) => s.id === payload.sessionId);
              if (
                shouldArmAgentReentry(
                  sess?.status,
                  turns.endedAt[payload.sessionId] ?? null,
                )
              ) {
                armAgentReentryRef.current(payload.sessionId);
              }
            }
            // Codex `/status` / Claude `/usage` embed rate-limit lines in assistant text.
            if (extracted.role === "assistant" && extracted.text) {
              setSessionUsageById((current) => {
                const prev = current[payload.sessionId];
                const merged = mergeUsageFromText(prev, extracted.text);
                if (!merged) return current;
                recordGlobalQuotaWindows(payload.sessionId, prev?.windows, merged.windows, merged.source);
                return { ...current, [payload.sessionId]: merged };
              });
            }
            if (extracted.role === "tool" && isToolCompletionStatus(extracted.toolStatus)) {
              // Match codeg-main's live tool-result path: refresh the workspace
              // as soon as an edit/write/apply_patch-like tool settles.
              void refreshProjectChangedFilesRef.current(payload.sessionId);
            }
            if (extracted.text) {
              // Status-only blocks — usage already merged above; keep the chat
              // rail free of Codex `/status` and Claude `/usage` dumps. A probe
              // turn is invisible by contract: adapters change their footer
              // format freely, and a leak becomes a mystery Reply card the user
              // never asked for.
              const isRuntimeStatusOnly =
                isRuntimeMetadataOnly(extracted.text) ||
                (/^\s*\*{0,2}Model\*{0,2}:/i.test(extracted.text) &&
                  /\n\s*\*{0,2}Directory\*{0,2}:/i.test(extracted.text));
              const probeTurn = turns.probe.has(payload.sessionId);
              if (!isRuntimeStatusOnly && !probeTurn) {
                const sid = payload.sessionId;
                const kind = chunkKindFromRole(extracted.role);
                const publish =
                  shouldPublishChunk(sid, kind, livePaintSetRef.current) === "now";
                updateSessionEvents(
                  sid,
                  (rail) => applyStreamPart(rail, sid, extracted),
                  { publish },
                );
              }
            }
          }
        }
      }

      // Grok reports usage on `_x.ai/session_notification`.
      // `response_completed` arrives once per *model call* (a turn with a tool
      // loop emits several) — accumulate into per-turn totals. Any other
      // payload (e.g. a turn-level `turn_completed.usage`) merges as before
      // and overrides the accumulation at turn end.
      if (payload.method === "_x.ai/session_notification") {
        const call = parseGrokCallUsage(payload.data);
        if (call) {
          const sid = payload.sessionId;
          turns.grokUsage[sid] = mergeGrokCallUsage(
            turns.grokUsage[sid],
            call
          );
          const tokens = grokTurnUsageToTurnTokens(turns.grokUsage[sid]);
          if (tokens) {
            // Grok's per-call numbers ARE a live context reading for this turn.
            turns.ctxFresh[sid] = true;
            setSessionUsageById((current) => ({
              ...current,
              [sid]: applyGrokLiveContext(current[sid], tokens),
            }));
          }
          return;
        }
        setSessionUsageById((current) => {
          const prev = current[payload.sessionId];
          const merged = mergeUsageFromPromptResult(prev, payload.data);
          if (!merged) return current;
          recordGlobalQuotaWindows(payload.sessionId, prev?.windows, merged.windows, merged.source);
          return { ...current, [payload.sessionId]: merged };
        });
      }

      // codex-acp 2.16+ pushes subscription meters as `quota/status_update`
      // (the `usage_update._meta` rate-limit channel is gone). Merge them as
      // the session's native rows: the rail updates per turn again and the
      // engine row yields its slots to fresher native data.
      if (payload.method === "quota/status_update") {
        setSessionUsageById((current) => {
          const prev = current[payload.sessionId];
          const merged = mergeAcpQuotaStatus(prev, payload.data);
          if (!merged) return current;
          recordGlobalQuotaWindows(payload.sessionId, prev?.windows, merged.windows, merged.source);
          return { ...current, [payload.sessionId]: merged };
        });
        return;
      }

      // Codeg-aligned: only `turn/complete` ends a prompt turn. Generic
      // `rpc/response` (set_config / model / mode / effort) must not unlock
      // the composer or clear the Working bar while the agent is still busy.
      if (isTurnCompleteMethod(payload.method)) {
        // P1-2: the boundary frees the ACP concurrency slot — deliver any
        // queued question-attachment follow-up now. Failures stay queued.
        void flushQuestionAttachmentFollowUps(payload.sessionId).catch((error) => {
          pushDebug({
            sessionId: payload.sessionId,
            level: "warn",
            source: "question",
            summary: "attachment follow-up flush failed; stays queued",
            detail: error instanceof Error ? error.message : String(error),
          });
        });
        const stopReason = turnStopReason(payload.data);
        const wasRunning =
          sessionsRef.current.find((s) => s.id === payload.sessionId)?.status === "running";

        // End-of-turn token split. Most agents put it in the prompt RPC
        // response. Grok's per-call `response_completed` accumulation is the
        // turn total; its prompt `_meta.usage` is a session-lifetime snapshot
        // (numTurns/modelCalls) and must not win when the accumulator has
        // anything. extractTurnTokens skips that snapshot and reads the
        // sibling per-turn fields as a fallback.
        const grokAccum = grokTurnUsageToTurnTokens(
          turns.grokUsage[payload.sessionId]
        );
        const promptTokens = extractTurnTokens(payload.data);
        const usedGrokAccum = grokAccum != null;
        const turnTokens = grokAccum ?? promptTokens;
        delete turns.grokUsage[payload.sessionId];
        const firstChunkAt = turns.startedAt[payload.sessionId] ?? null;
        const sentAt = turns.sentAt[payload.sessionId] ?? null;
        delete turns.sentAt[payload.sessionId];
        const endedAt = Date.now();
        const decodeMs = measureTurnDecodeMs(
          eventsBySessionRef.current.get(payload.sessionId) ?? [],
          payload.sessionId,
          endedAt,
        );
        // Timings are local and may be missing (e.g. a turn with no streamed
        // assistant text); build stats whenever tokens exist — buildTurnStats
        // leaves the absent timings null rather than inventing numbers.
        const turnStats =
          turnTokens != null
            ? buildTurnStats(turnTokens, { sentAt, firstChunkAt, endedAt, decodeMs })
            : null;
        // 跨会话用量台账:每轮落一笔(今天/7天/30天聚合,见 usageLedger)。
        // 与上面的盖戳共用同一条单窗口不变量——同一轮只被一个窗口处理。
        // 模型归属取 agent 自报的 currentModel,兜底会话钉的偏好模型——
        // 展示分组用,不是账本真相(真相是 turnStats 本身)。
        if (turnStats) {
          const ledgerSession = sessionsRef.current.find((s) => s.id === payload.sessionId);
          const ledgerUsage = sessionUsageByIdRef.current[payload.sessionId];
          const ledgerProject =
            ledgerSession && ledgerSession.projectId !== CHAT_PROJECT_ID
              ? projectsRef.current.find((p) => p.id === ledgerSession.projectId)?.name ?? null
              : null;
          // Agent-reported cost: Grok's turn_completed.usage.costUsdTicks is a
          // session-lifetime snapshot — record the delta from the previous turn.
          const turnCostUsd = extractTurnCostUsd(payload.data);
          let reportedUsd: number | null = null;
          if (turnCostUsd != null) {
            const prevCost = turns.grokPrevCostUsd[payload.sessionId];
            turns.grokPrevCostUsd[payload.sessionId] = turnCostUsd;
            reportedUsd = Math.max(0, turnCostUsd - (prevCost ?? 0));
          }
          // DeepSeek peak (UTC+8 weekday windows) — only turns whose cost the agent
          // did not report; the agent's own figure already includes any peak math.
          const peak =
            reportedUsd == null && isDeepSeekPeak(endedAt)
              ? {
                  input: turnStats.input ?? 0,
                  output: turnStats.output ?? 0,
                  cached: turnStats.cached ?? 0,
                  cacheCreation: turnStats.cacheCreation ?? 0,
                }
              : null;
          // A context reading counts only when live-updated during THIS turn.
          const ctxFresh = turns.ctxFresh[payload.sessionId] ?? false;
          delete turns.ctxFresh[payload.sessionId];
          const compactions = turns.compactions[payload.sessionId] ?? 0;
          delete turns.compactions[payload.sessionId];
          const ledgerEntry = {
            agentId: ledgerSession?.agentId,
            modelId:
              capsByIdRef.current[payload.sessionId]?.currentModel ??
              ledgerSession?.preferredModel ??
              null,
            stats: turnStats,
            endedAt,
            sentAt,
            // What this turn did (time split, tools, commands, edits), folded from
            // the events of this turn only: never a transcript reload. Agent
            // re-entry continues without a turn boundary — skip anything created
            // before the previous recorded turn ended (it was digested already).
            digest: digestTurn(eventsBySessionRef.current.get(payload.sessionId) ?? [], payload.sessionId, {
              stats: turnStats,
              sentAt,
              endedAt,
              sinceMs: turns.ledgerLastRecord[payload.sessionId] ?? null,
            }),
            ctx: ledgerUsage
              ? { used: ledgerUsage.contextUsed ?? null, size: ledgerUsage.contextSize ?? null }
              : null,
            ctxFresh,
            session: ledgerSession
              ? { id: ledgerSession.id, label: ledgerSession.label, project: ledgerProject }
              : null,
            outcome:
              payload.kind === "error" || stopReason === "error" || stopReason === "refusal"
                ? ("failed" as const)
                : stopReason === "cancelled"
                  ? ("cancelled" as const)
                  : ("ended" as const),
            compactions,
            reportedUsd,
            peak,
          };
          recordTurnUsage(ledgerEntry);
          turns.ledgerLastRecord[payload.sessionId] = endedAt;
          appendTurnSessionRow(ledgerSession?.id ?? payload.sessionId, ledgerEntry);
          // Git-truth edit lines: the turn finalize diff (started at turn end)
          // resolves after this point; its rows overwrite the tool-text estimate.
          void turns.finalize[payload.sessionId]?.then((rows) => {
            delete turns.finalize[payload.sessionId];
            if (!rows || rows.length === 0) return;
            applyTurnGitEdits(ledgerSession?.id ?? payload.sessionId, endedAt, {
              ops: rows.length,
              add: rows.reduce((sum, row) => sum + (row.add ?? 0), 0),
              del: rows.reduce((sum, row) => sum + (row.del ?? 0), 0),
            });
          });
        }

        // Stamp events first (and sync the ref) so later transcript restore
        // can seed lastTurnStats from this turn.
        const startedAt = firstChunkAt;
        const toolClose =
          stopReason === "cancelled"
            ? ("cancelled" as const)
            : stopReason === "error" || payload.kind === "error"
              ? ("failed" as const)
              : null;
        if (startedAt) {
          const durationMs = Date.now() - startedAt;
          delete turns.startedAt[payload.sessionId];
          updateSessionEvents(payload.sessionId, (current) => {
            const sid = payload.sessionId;
            let next = current;
            if (toolClose) next = markOpenTools(next, sid, toolClose, endedAt);
            // Stamp this session's open Reply — not the absolute rail tail
            // (another window's stream may be last in the shared array).
            const lastIdx = findLastTurnContentIndexForSession(next, sid);
            const last = lastIdx >= 0 ? next[lastIdx] : undefined;
            // The turn's last card is where its final step ends, so it carries
            // the absolute end. `durationMs` keeps its own meaning (it seals a
            // Reply for the coalescer), which is why a Thought card gets the
            // end stamp only.
            const isReply = last?.type === "assistant_message" && last.sessionId === sid;
            const isThought = last?.type === "thought" && last.sessionId === sid;
            const sealedReply = isReply && last.durationMs == null;
            const endsHere = (isReply || isThought) && last.endedAt == null;
            if (sealedReply || endsHere) {
              const stamped = [...next];
              stamped[lastIdx] = {
                ...last,
                ...(sealedReply ? { durationMs, ...(turnStats ? { turnStats } : {}) } : {}),
                ...(endsHere ? { endedAt: new Date(endedAt).toISOString() } : {}),
              };
              next = collapseIntermediateAssistantAsThought(stamped, sid);
            } else {
              next = collapseIntermediateAssistantAsThought(next, sid);
            }
            return next;
          }, { publish: true });
        } else {
          updateSessionEvents(payload.sessionId, (current) => {
            return collapseIntermediateAssistantAsThought(
              toolClose
                ? markOpenTools(current, payload.sessionId, toolClose)
                : current,
              payload.sessionId,
            );
          }, { publish: true });
        }
        // 回合一结束就落盘（2026-12-06，学 codeg：回合边界不等 debounce）。
        // 完成的回合立刻带着游标写到磁盘——崩溃丢的至多是正在生成的那一小截，
        // 不会是一个已完成的回合；投递日志也随即可以回收这一段。
        void flushSessionTranscript(payload.sessionId);

        setSessionUsageById((current) => {
          const base = current[payload.sessionId];
          const merged = mergeUsageFromPromptResult(base, payload.data);
          if (merged) {
            recordGlobalQuotaWindows(payload.sessionId, base?.windows, merged.windows, merged.source);
          }
          let state = merged ?? base;
          if (!state && (turnTokens || turnStats)) {
            state = emptySessionUsage();
          }
          if (!state) return current;
          // grokAccum (per-call sum) lives on `turnTokens`; extractTurnTokens
          // on Grok's prompt result is the last call / sibling fields. The
          // accumulator must win so output is the turn total, not one call.
          const tokens = turnTokens ?? state.turnTokens;
          if (!tokens && !turnStats) return current;
          // Grok has no usage_update; the latest call's input (incl. cache)
          // is tokens currently in context and must overwrite, not seed-once.
          const next = usedGrokAccum && tokens
            ? applyGrokLiveContext(state, tokens)
            : { ...state, turnTokens: tokens };
          return {
            ...current,
            [payload.sessionId]: {
              ...next,
              lastTurnStats: turnStats ?? next.lastTurnStats,
            },
          };
        });

        // Auth / hard turn failures → error; cancel & clean end → waiting.
        // Use setSessionStatusById so disk + detached windows leave Interrupt mode.
        let turnedIdle = false;
        {
          const prev = sessionsRef.current.find((s) => s.id === payload.sessionId);
          const probeTurn = turns.probe.has(payload.sessionId);
          if (probeTurn && prev && prev.status !== "exited" && prev.status !== "error") {
            // A hidden usage probe (/status, /usage) is not a user turn. A late
            // status chunk can arm re-entry just before this boundary; the
            // generic running→waiting flip below then misses it because `prev`
            // still reads "waiting" (arm's setState lands next render) and the
            // session stays lit as "working". Probe turns always settle idle.
            setSessionStatusById(payload.sessionId, "waiting");
            turnedIdle = true;
          } else if (prev && (prev.status === "running" || prev.status === "starting")) {
            const nextStatus: Session["status"] =
              payload.kind === "error" || stopReason === "error" || stopReason === "refusal"
                ? "error"
                : "waiting";
            setSessionStatusById(payload.sessionId, nextStatus);
            turnedIdle = nextStatus === "waiting";
          }
        }

        // A clean turn proves login and CLI version are fine — drop the banner.
        if (payload.kind !== "error" && stopReason !== "error" && stopReason !== "refusal") {
          const sessAgentId = sessionsRef.current.find((s) => s.id === payload.sessionId)?.agentId;
          if (sessAgentId) clearAgentBanner(sessAgentId);
        }

        // Usage panel: refresh once after each completed Reply turn. A cancel
        // is not a completed turn, and probing here would steal the wire slot
        // back from the follow-up waiting in the queue.
        if (stopReason !== "cancelled") {
          refreshUsageAfterTurnRef.current(payload.sessionId);
        }
        // ACP dispatcher owns the native background chime (it must run while
        // WebView2 is suspended). Here we only maintain frontend-only state:
        // consume silent/probe bookkeeping and mark a genuinely unseen reply.
        cancelScheduledDesktopNotify(payload.sessionId);
        const silentTurnEnded = turns.silent.delete(payload.sessionId);
        const probeTurnEnded = turns.probe.delete(payload.sessionId);
        if (wasRunning && stopReason !== "cancelled" && !silentTurnEnded && !probeTurnEnded) {
          const isDelegateChild = delegateMetaRef.current.has(payload.sessionId);
          const turnFailed =
            payload.kind === "error" ||
            stopReason === "error" ||
            stopReason === "refusal";
          if (!isDelegateChild && !turnFailed && payload.sessionId !== currentSessionIdRef.current) {
            setDoneUnreadIds((current) => {
              if (current.has(payload.sessionId)) return current;
              const next = new Set(current);
              next.add(payload.sessionId);
              return next;
            });
          }
        }
        pushDebug({
          sessionId: payload.sessionId,
          level: payload.kind === "error" ? "error" : "info",
          source: "acp",
          summary: `turn/complete stopReason=${stopReason}`,
        });
        // Drain follow-ups the user typed while this turn was live.
        // Interrupt may already have set status to waiting before this event —
        // still try drain; the helper no-ops when empty or still busy.
        if (turnedIdle || stopReason === "cancelled" || stopReason === "end_turn" || !stopReason) {
          queueMicrotask(() => drainQueuedSendRef.current(payload.sessionId));
        }
      }
      // Agent process stdout closed (crash / exit) — never leave the UI "Working" forever.
      if (payload.method === "process/ended" || payload.method === "process/stopped") {
        const owner = sessionsRef.current.find(s => s.id === payload.sessionId);
        const action = processExitAction(payload.method, payload.data, owner?.agentId,
          !!sessionTransition(payload.sessionId) || acpBootstrapRef.current.has(payload.sessionId));
        if (action === "ignore") return;
        noteWorkerHistory(shadowBySessionRef.current.get(payload.sessionId) ?? EMPTY_EVENTS, payload.sessionId, false);
        const endedHard = action === "stop";
        const detail =
          payload.data && typeof payload.data === "object"
            ? String((payload.data as { message?: unknown }).message ?? "Agent process ended")
            : endedHard
              ? "Agent process ended"
              : "Agent process stopped";
        // Retain unsent work. Never dispatch to the next process without a decision.
        sendQueues.pause(payload.sessionId);
        flushingSendRef.current.delete(payload.sessionId);
        turns.silent.delete(payload.sessionId);
        turns.probe.delete(payload.sessionId);
        // Zombie Ask / Plan / Permission cards block the composer — clear for this session.
        dropPromptCardsForSession(promptCards, payload.sessionId);
        updateSessionEvents(
          payload.sessionId,
          (current) => expirePendingPrompts(current, payload.sessionId, "interrupted"),
          { publish: true },
        );
        // 空闲退出（上一轮已正常收尾，进程自己收摊——codex 空闲数分钟自退
        // 实锤 2026-11-13）不是错误：对话流里落一张中性系统卡就够，红色
        // 错误 + 悬浮条 + 桌面通知三连吓人（用户反馈：正常结束了的对话
        // 「莫名其妙自己报错」）。跑一半死掉（running/starting）才按错误。
        const benignIdleExit =
          payload.method === "process/ended" &&
          sessionsRef.current.find((s) => s.id === payload.sessionId)?.status === "waiting";
        if (endedHard) {
          const sid = payload.sessionId;
          updateSessionEvents(sid, (current) => markOpenTools(current, sid, "failed"), {
            publish: true,
          });
          const lost = (payload.data as { promptLost?: boolean } | null)?.promptLost === true;
          const exitTitle = lost ? t("app.turnNotDelivered")
            : benignIdleExit ? t("app.agentIdleExited") : t("app.agentExited");
          updateSessionEvents(
            sid,
            (current) => [
              ...current,
              sessionNoticeEvent(sid, {
                severity: benignIdleExit && !lost ? "info" : "error",
                title: exitTitle,
                description: t("app.agentExitedDesc", { detail: t("switch.disconnected") }),
              }),
            ],
            { publish: true },
          );
        }
        // Always leave running/starting — intentional stop (agent switch) or crash.
        // turn/complete usually arrived first; this is the belt for races.
        {
          const prev = sessionsRef.current.find((s) => s.id === payload.sessionId);
          if (
            prev &&
            (prev.status === "running" ||
              prev.status === "starting" ||
              prev.status === "waiting" ||
              (endedHard && prev.status === "error"))
          ) {
            setSessionStatusById(payload.sessionId, "exited");
          }
        }
        forgetCapabilities(payload.sessionId);
        if (endedHard) {
          // Mid-turn crashes are announced by the native `turn/complete(error)`
          // path. An idle CLI self-exit deliberately stays quiet.
          cancelScheduledDesktopNotify(payload.sessionId);
        }
        // process/stopped is already the acknowledgement of an explicit stop.
        // Repeating it can kill the new process that now owns the same session.
        if (action === "stop") void stopAcpSession(payload.sessionId).catch(() => undefined);
        pushDebug({
          sessionId: payload.sessionId,
          level: endedHard ? "error" : "info",
          source: "acp",
          summary: payload.method,
          detail,
        });
      }

      // Turn-level failures only. set_config / probe rpc errors must not flip
      // the whole session to "error" or spam Clean (that was part of the fragile
      // "model switch ended the chat" experience).
      if (payload.kind === "error" && isTurnCompleteMethod(payload.method)) {
        // Surface auth/turn failures in Clean (Claude often returns
        // { error: { message: "Authentication required" } } with no message chunks).
        const errText = formatAcpRpcError(payload.data);
        if (errText && !isProcessStreamFailure(payload.data)) {
          const sess = sessionsRef.current.find((s) => s.id === payload.sessionId);
          const sessAgentId = sess?.agentId;
          const sessAgent = sessAgentId
            ? agentsRef.current.find((a) => a.id === sessAgentId)
            : undefined;
          const caps = capsByIdRef.current[payload.sessionId];
          const currentModel =
            (payload.sessionId === currentSessionIdRef.current
              ? modelForSession(payload.sessionId)
              : null) ||
            sess?.preferredModel ||
            caps?.currentModel ||
            undefined;
          const classified = classifyAgentError(errText, {
            agentId: sessAgentId,
            agentLabel: sessAgent?.label,
            currentModel,
          });
          showQuotaLimitToast(classified, payload.sessionId, sess?.label);
          let body = formatClassifiedError(classified);
          // Auth and “CLI too old” both arrive as Internal error + data.message.
          // The banner carries the action; the transcript card keeps the detail.
          raiseClassifiedBanner(sessAgentId, classified);
          updateSessionEvents(payload.sessionId, (current) => {
            // Avoid spamming the same auth error on every retry.
            // Session-scoped: another window's event may own the absolute tail.
            const lastIdx = findLastIndexForSession(current, payload.sessionId);
            const last = lastIdx >= 0 ? current[lastIdx] : undefined;
            if (
              last?.type === "assistant_message" &&
              last.sessionId === payload.sessionId &&
              last.text.includes(errText)
            ) {
              return current;
            }
            return [
              ...current,
              {
                type: "assistant_message" as const,
                sessionId: payload.sessionId,
                text: body,
                // Stamp the agent that actually failed — otherwise the card
                // falls back to session.agentId and relabels after a switch.
                agentId: sessAgentId,
                agentLabel: sessAgent?.label,
                createdAt: new Date().toISOString(),
              },
            ];
          }, { publish: true });
          pushDebug({
            sessionId: payload.sessionId,
            level: "error",
            source: "acp",
            summary: `surface error to Clean: ${classified.kind}: ${errText}`,
          });
        }
        // status already set in the turn/complete branch above when kind=error
      } else if (payload.kind === "error" && payload.method === "rpc/response") {
        pushDebug({
          sessionId: payload.sessionId,
          level: "warn",
          source: "acp",
          summary: `non-turn RPC error (ignored for session status): ${formatAcpRpcError(payload.data) || "unknown"}`,
        });
      }

      // Permission / question / plan cards: app/usePromptCards.ts.
      applyPromptEvent(payload, promptCards, { updateSessionEvents, stealFocusForPrompt, pushDebug });

      // Live mode chip: Grok emits current_mode_update after session/set_mode
      if (payload.method === "session/update" && payload.data) {
        const update = getSessionUpdate(payload.data);
        const kind = update
          ? getSessionUpdateKind(update).toLowerCase().replace(/-/g, "_")
          : "";
        if (update && (kind === "current_mode_update" || kind === "currentmodeupdate")) {
          const rawModeId =
            (typeof update.currentModeId === "string" && update.currentModeId) ||
            (typeof update.current_mode_id === "string" && update.current_mode_id) ||
            null;
          const sessAgentId = sessionsRef.current.find((s) => s.id === payload.sessionId)?.agentId;
          const modeId =
            rawModeId && sessAgentId
              ? normalizeAgentModeId(sessAgentId, rawModeId)
              : rawModeId;
          if (modeId) {
            setCapsById(current => {
              const caps = current[payload.sessionId];
              if (!caps || caps.currentMode === modeId) return current;
              return { ...current, [payload.sessionId]: { ...caps, currentMode: modeId } };
            });
          }
        }
      }
    };

    // Delivery (batching, seq-gap replay, history hold, catch-up): acp/acpInbox.ts.
    const inbox = startAcpInbox({
      handle: handleAcpEvent,
      onDeliveryIssue: deliveryIssues.report,
      onDeliveryRecovered: deliveryIssues.recovered,
      detachedSessionId: IS_DETACHED_WINDOW && DETACHED_SESSION_ID ? DETACHED_SESSION_ID : null,
      lastSeqBySession: acpSeqBySessionRef.current,
      seqSeed: acpSeqSeedRef.current,
      onEventSeen: clearSendSilenceWatchdog,
      accepts: (sessionId) =>
        ownsAcpSession(sessionId) && !reloadingSessionsRef.current.has(sessionId),
      transcriptReady: (sessionId) =>
        transcriptLoadedRef.current.has(sessionId) && !transcriptLoadingRef.current.has(sessionId),
      waitTranscriptReady: (sessionId) => transcriptReadyRef.current(sessionId),
      beforeBatch: () => {
        livePaintSetRef.current = currentPaintSet();
      },
      afterBatch: () => {
        livePaintSetRef.current = currentPaintSet();
        const flushed = flushShadowsIntoPaintSet(
          livePaintSetRef.current,
          shadowBySessionRef.current,
          eventsBySessionRef.current,
        );
        if (flushed.length > 0) bumpEventsTick(flushed);
        // Delegate children finishing / pane structure changed mid-stream both
        // show up here; the reporter itself is change-detected.
        reportStreamInterestsRef.current();
      },
      log: pushDebug,
      onListening: () => {
        if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID) {
          detachedHidden.current = false;
          void setDetachedSessionOwner(DETACHED_SESSION_ID, true);
          void emit(DETACHED_READY_EVENT, {
            sessionId: DETACHED_SESSION_ID,
          } satisfies DetachedReadyPayload);
        }
      },
      onDispose: () => {
        if (acpReplayRef.current === inbox.requestReplay) {
          acpReplayRef.current = null;
          acpRetryRef.current = null;
        }
        if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID) {
          void setDetachedSessionOwner(DETACHED_SESSION_ID, false);
        }
      },
    });
    acpReplayRef.current = inbox.requestReplay;
    acpRetryRef.current = inbox.retrySession;

    return () => {
      inbox.dispose();
      for (const t of turns.cancelWatchdogs.values()) clearTimeout(t);
      turns.cancelWatchdogs.clear();
    };
  }, [applyAgentSessionTitle, pushDebug, touchActivity, clearAgentBanner, raiseClassifiedBanner, disarmAgentReentry]);
  // note: pushDebug is stable via useCallback

  // Stream interest follows pane structure, the focused tab, the session list,
  // and window visibility (detached hide/show, minimize/restore). Event-driven
  // drift (delegate children finishing) is caught by the flush piggyback.
  useEffect(() => {
    reportStreamInterests();
    const onVisibility = () => reportStreamInterests();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [splitState, currentSessionId, availableSessions]);

  // Detached close: flush JSONL then give the ACP stream back to main.
  useEffect(() => {
    if (!isTauriRuntime() || !IS_DETACHED_WINDOW || !DETACHED_SESSION_ID) return;
    let unlisten: (() => void) | undefined;
    void listen<string>(DETACHED_HIDDEN_EVENT, (event) => {
      const label = typeof event.payload === "string" ? event.payload : "";
      if (sessionIdFromDetachedLabel(label) !== DETACHED_SESSION_ID) return;
      detachedHidden.current = true;
      const events = persistableEventsForSession(
        shadowBySessionRef.current.get(DETACHED_SESSION_ID) ?? EMPTY_EVENTS,
        DETACHED_SESSION_ID,
      );
      const release = () => {
        void setDetachedSessionOwner(DETACHED_SESSION_ID, false);
      };
      if (events.length === 0) {
        release();
        return;
      }
      // X4：内容与磁盘一致时不再全量重写（撕窗隐藏高频发生，别每次都
      // ensureFullTranscript + 整文件重写）。
      if (isPersistClean(DETACHED_SESSION_ID)) {
        release();
        return;
      }
      void persistRailsNow(DETACHED_SESSION_ID).then(release, release);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  const renameSessionFromText = useCallback((sessionId: string, text: string) => {
    const session = sessionsRef.current.find((s) => s.id === sessionId);
    if (!session || session.labelSource === "manual" || session.labelSource === "user" || session.labelSource === "agent") return;
    // New rows carry an explicit default source. Legacy rows still use the
    // old placeholder-label heuristic so an existing manual title is not
    // unexpectedly replaced after upgrading.
    if (session.labelSource !== "default" && !shouldAutoRenameLabel(session.label)) return;
    const label = titleFromUserText(text);
    setAvailableSessions((current) =>
      current.map((s) => (s.id === sessionId ? { ...s, label, labelSource: "user" } : s))
    );
    void updateSessionLabel(sessionId, label, "user").catch(() => undefined);
    void broadcastSessionPatch({ sessionId, label, labelSource: "user" });
    if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID === sessionId) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(label))
        .catch(() => undefined);
    }
  }, []);

  /** Manual rename (shelf / tab) — always persists, stops future auto-title. */
  const handleRenameSession = useCallback((sessionId: string, label: string) => {
    const next = label.trim() || t("app.newConversation");
    manuallyRenamedSessionIdsRef.current.add(sessionId);
    setAvailableSessions((current) =>
      current.map((s) => (s.id === sessionId ? { ...s, label: next, labelSource: "manual" } : s))
    );
    void updateSessionLabel(sessionId, next, "manual").catch(() => undefined);
    void broadcastSessionPatch({ sessionId, label: next, labelSource: "manual" });
    if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID === sessionId) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(next))
        .catch(() => undefined);
    }
  }, []);

  /**
   * Park a dialog: stop its agent process and arm the history injection, so the
   * next send reconnects with the local transcript on top — the same path a
   * restart takes.
   *
   * Parking works mid-turn too — the user parking a working dialog is asking it
   * to stop. Seal the open Reply and its tools locally *before* the kill, so
   * chunks already in flight cannot reopen the card this call just closed, and
   * so the next turn on this dialog starts from a closed card rather than
   * swallowing the new process's stream. `process/stopped` then takes care of
   * the rest: queued sends, Ask/Plan/Permission cards, capabilities.
   */
  /** 结束会话的 agent 进程并标记「下一条消息带历史自动拉起」的共享实现。 */
  const parkSessionProcess = useCallback(
    (sessionId: string, opts: { midTurnBanner?: string; debugSummary: string }) => {
      const midTurn = opts.midTurnBanner != null;
      return stopAcpSession(sessionId, { idleOnly: !midTurn })
        .then(() => {
          noteWorkerHistory(shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS, sessionId, false);
          acpBootstrapRef.current.delete(sessionId);
          acpNeedsHistoryRef.current.add(sessionId);
          setSessionStatusById(sessionId, "exited");
          forgetCapabilities(sessionId);
          if (midTurn) {
            updateSessionEvents(sessionId, (current) => [
              ...current,
              {
                type: "assistant_message" as const,
                sessionId,
                text: opts.midTurnBanner!,
                createdAt: new Date().toISOString(),
                durationMs: 0,
              },
            ], { publish: true });
          }
          pushDebug({
            sessionId,
            level: "info",
            source: "shelf",
            summary: opts.debugSummary,
          });
          return true;
        }).catch(error => {
          if (midTurn) turns.streamSuppressed.delete(sessionId);
          pushDebug({ sessionId, level: "warn", source: "shelf", summary: "park skipped", detail: String(error) });
          if (!String(error).includes("project_session_busy")) {
            showToast({ text: t("agents.stopFailed"), tone: "error" });
          }
          return false;
        });
    },
    // `setSessionStatusById` is a stable `useCallback` declared further down; it
    // cannot be named in this dep array without a TDZ read at definition time.
    [pushDebug],
  );

  const handleSuspendSession = useCallback(
    (sessionId: string) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || !canPark(session)) return;
      const midTurn = session.status === "running" || session.status === "starting";
      const label = session.label?.trim() || t("app.sessionFallback");

      if (midTurn) {
        turns.streamSuppressed.add(sessionId);
        updateSessionEvents(sessionId, (current) =>
          sealOpenAssistantReplies(markOpenTools(current, sessionId, "cancelled"), sessionId),
        { publish: true });
      }

      parkSessionProcess(sessionId, {
        midTurnBanner: midTurn
          ? t("app.parkedBanner", { label })
          : undefined,
        debugSummary: midTurn ? "suspended a working dialog" : "suspended idle dialog",
      });
    },
    [parkSessionProcess],
  );

  /**
   * 跨用模型切换的「当场生效」：注入是 spawn 级的（env / grok 配置表），活
   * 进程必须换血。复用挂起机制结束进程（历史保留、下一条消息自动拉起），
   * banner 换成切换说明。midTurn 时同样先封口再杀。
   */
  const handleRestartAgentSession = useCallback(
    async (sessionId: string, banner: string) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return false;
      if (!canPark(session)) return true;
      const midTurn = session.status === "running" || session.status === "starting";
      if (midTurn) {
        turns.streamSuppressed.add(sessionId);
        updateSessionEvents(sessionId, (current) =>
          sealOpenAssistantReplies(markOpenTools(current, sessionId, "cancelled"), sessionId),
        { publish: true });
      }
      return parkSessionProcess(sessionId, {
        midTurnBanner: midTurn ? banner : undefined,
        debugSummary: "restarted agent process for bridge model switch",
      });
    },
    [parkSessionProcess],
  );

  /**
   * Suspend warm dialogs nobody is using. A warm session holds an agent process
   * per dialog, and a shelf of untouched dialogs is memory the user is not
   * spending on anything.
   */
  // 提示卡状态走 ref：挂起巡检的 60s 窗口不随提示出现/消失被重置
  // （键盘监听同理——见下方 Esc effect）。
  const focusedPromptSession = focusedActiveTabKind === "session" ? currentSessionId : "";
  const promptContext = {
    permissionPrompt,
    askPrompt: questions.find(item => item.prompt.sessionId === focusedPromptSession)?.prompt ?? null,
    planApproval: plans.find(item => item.prompt.sessionId === focusedPromptSession)?.prompt ?? null,
    promptAttention,
    diffPreview,
    projectDialogOpen,
    projectAdding,
  };
  const escPromptRef = useRef(promptContext);
  useEffect(() => {
    escPromptRef.current = promptContext;
  });

  // P1-9: F6 / Shift+F6 cycles focus across the visible workspace areas. The
  // helper skips hidden areas, never traps focus, and stands down while a
  // modal ([aria-modal="true"]) is open. Tab is never intercepted.
  useWorkspaceAreaFocus();

  // P1-10: the capture chord (default Ctrl+Alt+Shift+S, re-recordable inside
  // the dialog). Stands down while the Computer Use overlay owns that key.
  const windowCaptureOpenRef = useRef(windowCaptureOpen);
  windowCaptureOpenRef.current = windowCaptureOpen;
  const computerShareOpenRef = useRef(computerShareOpen);
  computerShareOpenRef.current = computerShareOpen;
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (windowCaptureOpenRef.current || computerShareOpenRef.current) return;
      if (!captureShortcutMatchesEvent(event)) return;
      event.preventDefault();
      setWindowCaptureOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // P1-11 signals: the presentation projection reads these, never the process
  // state. All sources are refs so the builder identity is stable.
  const sessionPresentationSignals = useCallback(
    (sessionId: string): SessionPresentationSignals | undefined => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return undefined;
      const { promptAttention } = escPromptRef.current;
      const events = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
      const delegateBusy = [...delegateMetaRef.current.values()].some(
        (meta) => !meta.finished && meta.parentId === sessionId,
      );
      return {
        status: session.status,
        delegated: delegateBusy || isDelegatedWorkerSession(session),
        unreadAttention: doneUnreadIdsRef.current.has(sessionId),
        approvalPending: promptAttention.some(item => item.sessionId === sessionId && item.kind !== "ask"),
        questionPending: promptAttention.some(item => item.sessionId === sessionId && item.kind === "ask"),
        activeBackgroundWork:
          sessionHasLiveSubagents(events, sessionId, {
            processAlive: sessionProcessAlive(session.status),
          }) || runningTerminalSessionIdsRef.current.has(sessionId),
        scheduledSend: (scheduledSendsRef.current.get(sessionId) ?? []).length > 0,
        lastActivityMs: lastActiveMs(session),
      };
    },
    [],
  );

  // P1-11: presentation lifecycle stays presentation-only — parking, process
  // status and background work are never touched by these transitions.
  const applySessionPresentationRow = useCallback((updated: Session) => {
    setAvailableSessions((current) => current.map((s) => (s.id === updated.id ? updated : s)));
  }, []);

  const handleSetSessionPresentation = useCallback(
    async (
      sessionId: string,
      nextState: SessionPresentationState,
      snoozedUntil?: string | null,
    ) => {
      if (!isTauriRuntime()) {
        // Browser preview: adopt locally so the shelf still works.
        const nowIso = new Date().toISOString();
        setAvailableSessions((current) =>
          current.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  presentation:
                    nextState === "working"
                      ? null
                      : { state: nextState, updatedAt: nowIso, snoozedUntil: snoozedUntil ?? null },
                }
              : s,
          ),
        );
        return;
      }
      try {
        const updated = await setSessionPresentation(sessionId, nextState, snoozedUntil ?? null);
        if (updated) applySessionPresentationRow(updated);
      } catch (error) {
        pushDebug({
          sessionId,
          level: "warn",
          source: "session",
          summary: `set presentation ${nextState} failed`,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [applySessionPresentationRow, pushDebug],
  );

  /** Mute / unmute one dialog (server-side flag; Rust alerts read it too). */
  const handleToggleSessionMute = useCallback(
    async (sessionId: string, muted: boolean) => {
      const row = sessionsRef.current.find((s) => s.id === sessionId);
      if (!row) return;
      if (!isTauriRuntime()) {
        const next = { ...row, muted: muted ? true : null };
        setAvailableSessions((current) =>
          current.map((s) => (s.id === sessionId ? next : s)),
        );
        return;
      }
      try {
        const updated = await setSessionMuted(sessionId, muted);
        if (updated) applySessionPresentationRow(updated);
      } catch (error) {
        pushDebug({
          sessionId,
          level: "warn",
          source: "session",
          summary: "mute failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        showToast({ text: t("shelf.muteFailed"), tone: "error" });
      }
    },
    [applySessionPresentationRow, pushDebug, t],
  );

  /** Manual read / unread mark (persisted across reloads by sessionMarks). */
  const handleToggleSessionUnread = useCallback((sessionId: string, unread: boolean) => {
    const next = withManualUnread(doneUnreadIdsRef.current, sessionId, unread);
    doneUnreadIdsRef.current = next;
    setDoneUnreadIds(next);
  }, []);

  /** Add the dialog to the focused pane's tab strip without switching to it. */
  const handleOpenSessionInBackground = useCallback(
    (session: Session) => {
      const tree = splitStateRef.current;
      const inTree = tabIdsFromTree(tree).includes(session.id);
      const flat = openSessionIdsRef.current.includes(session.id);
      if (inTree || flat || detachedOwnedIdsRef.current.has(session.id)) {
        showToast({ text: t("shelf.alreadyOpen"), duration: 2200 });
        return;
      }
      if (!IS_DETACHED_WINDOW && (leafCount(tree) > 1 || openTabIds(tree).some(isSurfaceTabId))) {
        const next = addTabToPane(tree, tree.focusedPaneId, session.id, undefined, {
          activate: false,
        });
        commitSplit(next);
        return;
      }
      const next = [...openSessionIdsRef.current, session.id];
      openSessionIdsRef.current = next;
      setOpenSessionIds(next);
    },
    [commitSplit, t],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = setInterval(() => {
      const now = Date.now();
      const pendingSessionIds = new Set(escPromptRef.current.promptAttention.map(item => item.sessionId));
      const queuedSessionIds = new Set([...pendingSendsRef.current.keys()].filter(id => sendQueues.first(id)));
      const busySessionIds = new Set<string>();
      for (const session of sessionsRef.current) {
        if (!sessionProcessAlive(session.status)) continue;
        const events = shadowBySessionRef.current.get(session.id) ?? EMPTY_EVENTS;
        if (sessionHasLiveSubagents(events, session.id, { processAlive: true })) {
          busySessionIds.add(session.id);
        }
      }
      for (const sessionId of runningTerminalSessionIdsRef.current) {
        busySessionIds.add(sessionId);
      }
      for (const meta of delegateMetaRef.current.values()) {
        if (!meta.finished) busySessionIds.add(meta.parentId);
      }
      for (const sessionId of scheduledSendsRef.current.keys()) {
        const items = scheduledSendsRef.current.get(sessionId);
        if (items && items.length > 0) busySessionIds.add(sessionId);
      }
      // 「当前对话不挂起」只保护看得见的窗口：窗口藏进后台（background
      // mode/最小化，visibilityState=hidden）时用户根本不在看，2 小时到了
      // 连当前对话一起挂起——否则它会永远停在「等你」并养着一个活进程
      // （2026-10-25 反馈）。贴边停靠的窄条窗口并没有 hide，仍是 visible，
      // 照旧豁免。子代理 / 后台命令 / 定时发送仍算在运作，不挂起。
      const exemptCurrent =
        typeof document !== "undefined" && document.visibilityState === "visible"
          ? currentSessionIdRef.current
          : null;
      for (const session of sessionsRef.current) {
        // 员工 / worker 由后端 broker 驱动生命周期（主窗藏后台时前端的
        // status / lastActiveAt 是陈旧的，会把正在跑的后端任务当成「空闲 2h」杀掉）。
        if (isChiefOrigin(session.origin)) continue;
        if (
          !shouldAutoSuspend(session, now, {
            currentSessionId: exemptCurrent,
            pendingSessionIds,
            queuedSessionIds,
            busySessionIds,
          })
        ) {
          continue;
        }
        handleSuspendSession(session.id);
      }
      // X3（2026-11-06 内存压制批）：不挂起、只压制——waiting 且安静 ≥2 分钟、
      // 不在 busy 豁免集合（子代理/后台命令/定时发送/待决权限卡）的会话，
      // 把它那棵 agent 进程树的物理工作集压出去（EmptyWorkingSet，页面转
      // standby；进程与提交内存不动，下次访问软缺页回热）。同会话 15 分钟
      // 内不重复压，防抖动。多开 100 个会话时这是主要的物理内存压制手段。
      for (const session of sessionsRef.current) {
        if (session.status !== "waiting") continue;
        if (isChiefOrigin(session.origin)) continue;
        if (busySessionIds.has(session.id)) continue;
        if (pendingSessionIds.has(session.id) || queuedSessionIds.has(session.id)) continue;
        if (now - lastActiveMs(session) < TRIM_QUIET_MS) continue;
        const lastTrim = lastTrimByIdRef.current.get(session.id) ?? 0;
        if (now - lastTrim < TRIM_REPEAT_MS) continue;
        lastTrimByIdRef.current.set(session.id, now);
        void trimSessionWorkingSet(session.id);
      }
      // 顺手回收：会话从表里消失后清掉 trim 记录，防 map 无界增长。
      if (lastTrimByIdRef.current.size > sessionsRef.current.length + 8) {
        const alive = new Set(sessionsRef.current.map((session) => session.id));
        for (const id of lastTrimByIdRef.current.keys()) {
          if (!alive.has(id)) lastTrimByIdRef.current.delete(id);
        }
      }
      // P1-11: presentation lifecycle — wake expired/unneeded snoozes first,
      // then auto-settle sessions quiet past the window with zero blockers
      // (unread attention / approval / question / background work / scheduled
      // send all block; the pure functions decide). Presentation-only: the
      // agent process above is unaffected either way.
      const signalsById = new Map<string, SessionPresentationSignals>();
      for (const session of sessionsRef.current) {
        const signals = sessionPresentationSignals(session.id);
        if (signals) signalsById.set(session.id, signals);
      }
      for (const id of autoWakeSnoozedSessionIds(sessionsRef.current, signalsById, now)) {
        void handleSetSessionPresentation(id, "working");
      }
      for (const id of autoSettleSessionIds(
        sessionsRef.current,
        signalsById,
        { quietMs: DEFAULT_SESSION_QUIET_MS },
        now,
      )) {
        void handleSetSessionPresentation(id, "settled");
      }
      // Plan 5B: keep the machine awake while agent work is in flight (or a
      // queued / scheduled send is waiting to fire). Battery and the 4h cap
      // are enforced on the Rust side — fail closed toward NOT holding.
      const anyKeepAwakeLive =
        sessionsRef.current.some((s) => s.status === "running" || s.status === "starting") ||
        [...pendingSendsRef.current.values()].some(items => items.some(item => !item.paused)) ||
        [...scheduledSendsRef.current.values()].some((items) => items.length > 0);
      void keepAwakeSet(anyKeepAwakeLive);
    }, 60_000);
    return () => clearInterval(timer);
  }, [handleSuspendSession, sessionPresentationSignals, handleSetSessionPresentation]);

  /**
   * Fork: copy the dialog up to one reply into a new session and open it.
   *
   * The copy becomes the new dialog's transcript, and its first send arms the
   * history injection — so the agent starts from exactly that context while the
   * original dialog stays untouched.
   */
  const handleForkFromReply = useCallback(
    async (sessionId: string, anchor: ForkAnchor) => {
      const source = sessionsRef.current.find((s) => s.id === sessionId);
      if (!source) return;
      // 截断态先补头：fork 的锚点若落在未加载的头部，rail 里找不到。
      if (isHeadTruncated(sessionId)) {
        try { await ensureFullTranscript(sessionId); }
        catch {
          showToast({ text: t("history.pageFailed"), tone: "error" });
          return;
        }
      }
      const events = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
      // Check before allocating a session. A stale or ambiguous reply must
      // not bring the rest of this conversation across to the new agent.
      if (forkCutIndex(events, anchor) < 0) {
        showToast({ text: t("fork.stale"), tone: "error" });
        return;
      }

      const label = t("app.forkLabel", { label: source.label });
      let created: Session | null;
      try {
        created = source.projectId === CHAT_PROJECT_ID
          ? await createChatSession(source.agentId, label, source.cwd || null)
          : await createSessionApi(source.projectId, source.agentId, label);
      } catch {
        created = null;
      }
      if (!created) {
        showToast({ text: t("fork.failed"), tone: "error" });
        return;
      }

      const forked: Session = {
        ...created,
        label,
        labelSource: "manual",
        preferredModel: source.preferredModel ?? null,
        preferredMode: source.preferredMode ?? null,
        preferredEffort: source.preferredEffort ?? null,
        preferredEffortId: source.preferredEffortId ?? null,
        preferredSpeed: source.preferredSpeed ?? null,
        preferredAlwaysApprove: source.preferredAlwaysApprove ?? null,
      };
      const copied = forkCopyEvents(events, anchor, forked.id);
      if (!copied) {
        showToast({ text: t("fork.stale"), tone: "error" });
        return;
      }
      // This new rail already has its full history. Opening the tab must not
      // load the initially empty file while the first write is still pending.
      transcriptLoadedRef.current.add(forked.id);
      updateSessionEvents(forked.id, () => copied, { publish: true });
      acpNeedsHistoryRef.current.add(forked.id);
      setAvailableSessions((current) => [
        forked,
        ...current.filter((s) => s.id !== forked.id),
      ]);
      const tree = splitStateRef.current;
      if (!IS_DETACHED_WINDOW && leafCount(tree) > 1) {
        const sourcePane = paneOfSession(tree, sessionId);
        commitSplit(addTabToPane(tree, sourcePane?.id ?? tree.focusedPaneId, forked.id));
      } else {
        setOpenSessionIds((current) => [
          forked.id,
          ...current.filter((id) => id !== forked.id),
        ]);
        setCurrentSessionId(forked.id);
      }
      setCurrentProjectId(forked.projectId);
      setViewMode("clean");
      setActiveModelId(null);

      try {
        if (IS_DETACHED_WINDOW && !ownsAcpSession(forked.id)) {
          // A detached window owns only its source and its workers. It has
          // no debounce writer for the newly allocated, independent dialog.
          await writeTranscript(forked.id, persistableEventsForSession(copied, forked.id));
        } else {
          await persistRailsNow(forked.id);
        }
        await updateSessionLabel(forked.id, label, "manual");
        await updateSessionPrefs(forked.id, {
          preferredModel: forked.preferredModel ?? null,
          preferredMode: forked.preferredMode ?? null,
          preferredEffort: forked.preferredEffort ?? null,
          preferredEffortId: forked.preferredEffortId ?? null,
          preferredSpeed: forked.preferredSpeed ?? null,
          preferredAlwaysApprove: forked.preferredAlwaysApprove ?? null,
        });
      } catch (error) {
        pushDebug({
          sessionId: forked.id,
          level: "warn",
          source: "fork",
          summary: "fork copy failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        showToast({ text: t("fork.saveFailed"), tone: "error" });
        return;
      }
      pushDebug({
        sessionId: forked.id,
        level: "info",
        source: "fork",
        summary: `forked ${sessionId} (${copied.length} rows)`,
        detail: label,
      });
    },
    [pushDebug],
  );

  /**
   * Repair labels already stored from a Marionette prompt preamble: re-derive
   * the title from the first message the user actually typed, out of the
   * session's own transcript. Runs once per startup, on the affected rows only.
   *
   * 2026-10-31 起：只处理**当前打开标签**里的会话，且推迟到首帧渲染后的
   * idle 时隙——曾经对全部可疑会话串行做全量转录加载，启动路径被它拖住
   * （缺页风暴下 = 开局即卡）。非打开标签的修复等它们下次被打开时自然
   * 发生（transcriptLoadedRef 未命中会重新装载）。
   */
  const repairInjectedLabels = useCallback(async (sessions: Session[]) => {
    if (!isTauriRuntime()) return;
    const openIds = new Set(openSessionIdsRef.current);
    const candidates = sessions.filter((s) => openIds.has(s.id) && isInjectedPromptText(s.label));
    if (candidates.length === 0) return;
    const run = async () => {
      for (const session of candidates) {
        if (!isInjectedPromptText(session.label)) continue;
        const raw = await loadTranscript(session.id).catch(() => []);
        const first = parseTranscriptEvents(raw)
          .filter((event) => event.type === "user_message")
          .map((event) => ({ event, text: stripInjectedPromptText(event.text) }))
          .find(({ text }) => text.length > 0);
        if (!first) continue;
        const label = titleFromUserText(first.text);
        if (!label || isInjectedPromptText(label)) continue;
        setAvailableSessions((current) =>
          current.map((s) => (s.id === session.id ? { ...s, label, labelSource: "user" } : s))
        );
        void updateSessionLabel(session.id, label, "user").catch(() => undefined);
        void broadcastSessionPatch({ sessionId: session.id, label, labelSource: "user" });
      }
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => void run(), { timeout: 4000 });
    } else {
      setTimeout(() => void run(), 1500);
    }
  }, []);

  /**
   * Pin / unpin a dialog in the left shelf.
   *
   * Optimistic: the shelf sorts on `pinnedAt`, so the row has to move on click.
   * The disk write is the source of truth — its timestamp replaces the local
   * guess, and a failure rolls the row back instead of leaving a lie on screen.
   */
  const handleToggleSessionPin = useCallback((sessionId: string, pinned: boolean) => {
    const optimistic = pinned ? String(Date.now()) : null;
    const before = sessionsRef.current.find((s) => s.id === sessionId)?.pinnedAt ?? null;
    setAvailableSessions((current) =>
      current.map((s) => (s.id === sessionId ? { ...s, pinnedAt: optimistic } : s))
    );
    void setSessionPinned(sessionId, pinned)
      .then((saved) => {
        if (saved) {
          setAvailableSessions((current) =>
            current.map((s) => (s.id === sessionId ? { ...s, ...saved } : s))
          );
          void broadcastSessionPatch({ sessionId, pinnedAt: saved.pinnedAt ?? null });
        }
      })
      .catch((error) => {
        setAvailableSessions((current) =>
          current.map((s) => (s.id === sessionId ? { ...s, pinnedAt: before } : s))
        );
        pushDebug({
          sessionId,
          level: "warn",
          source: "shelf",
          summary: pinned ? "pin session failed" : "unpin session failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
  }, [pushDebug]);

  const loadSessionTranscriptOnce = useCallback(async (sessionId: string) => {
    const previous = olderHeadsRef.current[sessionId];
    const retrying = !!previous?.problem;
    const before = shadowBySessionRef.current.get(sessionId);
    // 尾部优先：只装载末尾 TRANSCRIPT_TAIL_EVENTS 行。曾经整个 JSONL 一次性
    // 跨 IPC 传回 + 全量同步 parse（24MB 会话 = 启动即秒级白屏，缺页风暴下
    // 数分钟——2026-10-31 事故）。头部留在盘上，SessionView 顶部按需翻页。
    let page: Awaited<ReturnType<typeof loadTranscriptPageStrict>>;
    try {
      // 桌面端用严格版：读失败必须表现为失败，不能冒充「没有历史」。
      page = isTauriRuntime()
        ? await loadTranscriptPageStrict(sessionId, TRANSCRIPT_TAIL_EVENTS)
        : await loadTranscriptPage(sessionId, TRANSCRIPT_TAIL_EVENTS);
    } catch (error) {
      // 历史读不出来。给 append 账本播种「这条 rail 里什么都还没落盘」：
      // 之后的每次落盘都只追加，永远不会用它没见过的转录去覆盖文件。
      // 内存里的对话比磁盘上的短，等下次成功装载才补齐。
      if (!transcriptLoadedRef.current.has(sessionId)) return;
      if (!retrying) notePersisted(sessionId, []);
      writeOlderHead(sessionId, { firstLine: previous?.firstLine ?? 0, loading: false, problem: "unavailable" });
      pushDebugRef.current({
        sessionId,
        level: "info",
        source: "transcript",
        summary: "transcript load failed; new events will be appended, not rewritten",
        detail: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (!transcriptLoadedRef.current.has(sessionId)) return;
    if (retrying && (olderHeadsRef.current[sessionId] !== previous ||
        before !== shadowBySessionRef.current.get(sessionId))) {
      if (olderHeadsRef.current[sessionId] === previous) writeOlderHead(sessionId, { ...previous, loading: false });
      return;
    }
    // 投递基线以磁盘为准（2026-12-06）：末行带着游标就丢掉内存里的旧基线
    // 改用游标，并立刻补收游标之后的事件——页面重载 / 渲染进程被杀 / 撕窗
    // 合并期间漏掉的那一段在这里回灌（补发结果走 inbox，叠加在刚装载的转录
    // 之上）；没有漏就是一次空往返。旧转录没有游标：退回「第一条到达的事件」。
    acpSeqBySessionRef.current.delete(sessionId);
    acpSeqSeedRef.current.delete(sessionId);
    if (typeof page.appliedSeq === "number" && page.appliedSeq >= 0) {
      acpSeqSeedRef.current.set(sessionId, page.appliedSeq);
      acpReplayRef.current?.(sessionId, page.appliedSeq);
    }
    let parsed = parseTranscriptEvents(page.events);
    // A short or undecodable tail may still be displayed. It must never
    // become permission to overwrite the unread parts of the file.
    const complete = !isTauriRuntime() || completePage(
      page, parsed, page.firstLine, page.totalLines - page.firstLine, sessionId,
    );
    const truncated = page.firstLine > 0 || !complete;
    writeOlderHead(sessionId, truncated ? {
      firstLine: page.firstLine, loading: false,
      ...(complete ? {} : { problem: "incomplete" as const }),
    } : null);
    // If the agent process is gone, close orphan pending/in_progress tools so
    // Clean View does not treat a multi-hundred-tool history as still working
    // (that path used to force-open shell cards and freeze the WebView).
    const sess = sessionsRef.current.find((s) => s.id === sessionId);
    // Chief tee 回填：chief/worker 的离线跨度在 tee 里，空转录也要走回填。
    const chiefOrigin = isChiefOrigin(sess?.origin);
    if (parsed.length === 0 && !chiefOrigin) {
      if (!complete && !before?.length) notePersisted(sessionId, []);
      return;
    }
    const live =
      sess != null &&
      (sess.status === "running" ||
        sess.status === "starting" ||
        sess.status === "waiting");
    if (!chiefOrigin && complete && page.appliedSeq == null && interruptedReply(sess, parsed[parsed.length - 1])) {
      deliveryIssues.report({ sessionId, kind: "interrupted" });
    }
    let unchangedOnDisk: SessionEvent[] | undefined;
    if (
      !live &&
      parsed.some(
        (e) => e.type === "tool_call" && isToolInProgress(e.status),
      )
    ) {
      const original = parsed;
      parsed = markOpenTools(parsed, sessionId, "cancelled");
      // 截断态只改内存 rail、不回写磁盘——宁留旧的开放工具标记，也不为它
      // 全量重写文件（回写守卫见 rails 的 flush 路径）。
      if (!truncated && ownsAcpSession(sessionId)) {
        const marked = persistableEventsForSession(parsed, sessionId);
        // P0-2: this load-time rewrite must land before tee replay starts.
        // Otherwise the older full rewrite can race the replay append and drop
        // the very cards the replay just materialized.
        try {
          await writeTranscript(sessionId, marked, page.appliedSeq ?? null);
          deliveryIssues.saveResult(sessionId, true);
        } catch (error) {
          // The screen can show the corrected status, but the next save must
          // still see the original snapshot and rewrite the affected rows.
          unchangedOnDisk = original;
          deliveryIssues.saveResult(sessionId, false);
          pushDebugRef.current({
            sessionId, source: "transcript", level: "warn",
            summary: "could not save interrupted tool status",
            detail: error instanceof Error ? error.message : String(error),
          });
        }
        if (!transcriptLoadedRef.current.has(sessionId)) return;
      }
    }
    noteWorkerHistory(parsed, sessionId, live);
    const existing = shadowBySessionRef.current.get(sessionId);
    if (!existing || existing.length === 0 || (retrying && before === existing && complete)) {
      updateSessionEvents(sessionId, () => parsed, { publish: true });
      // 播种 append 账本：文件里已有的 = 这段尾部的 persistable 视图。
      notePersisted(sessionId, persistableEventsForSession(unchangedOnDisk ?? parsed, sessionId));
    }
    // Seed lastTurnStats from persisted transcript so a restored dialog
    // still has per-turn token splits in memory (the Usage panel no longer
    // renders those rows).
    let lastStats: TurnStats | null = null;
    for (let i = parsed.length - 1; i >= 0; i -= 1) {
      const e = parsed[i]!;
      if (e.type === "assistant_message" && e.sessionId === sessionId && e.turnStats) {
        lastStats = e.turnStats;
        break;
      }
    }
    if (lastStats || cumulativeFromEvents(parsed, sessionId)) {
      setSessionUsageById((current) => {
        const base = current[sessionId] ?? emptySessionUsage();
        // Live session already has fresher in-memory usage — don't clobber.
        if (current[sessionId]?.lastTurnStats && current[sessionId]?.turnTokens) {
          return current;
        }
        return {
          ...current,
          [sessionId]: {
            ...base,
            lastTurnStats: base.lastTurnStats ?? lastStats,
            turnTokens:
              base.turnTokens ??
              (lastStats
                ? {
                    input: lastStats.input ?? null,
                    output: lastStats.output ?? null,
                    cached: lastStats.cached ?? null,
                    cacheCreation: lastStats.cacheCreation ?? null,
                    reasoning: lastStats.reasoning ?? null,
                    total: lastStats.total ?? null,
                  }
                : null),
            source: base.source ?? "transcript turnStats",
          },
        };
      });
    }
    // Chief tee 回填：chief/worker 由后端驱动，离线期间的事件在 tee 文件里；
    // 打开时把「游标之后 ∩ 转录未覆盖的 ts 跨度」回放进会话流（与活路
    // 同一转换管线）。转录最新 createdAt 之后的才算离线跨度——UI 自己
    // 用过的会话不重放已有历史。
    if (chiefOrigin) {
      const baseline = shadowBySessionRef.current.get(sessionId)?.length ?? 0;
      const baselineMaxMs = transcriptMaxCreatedAtMs(parsed);
      void chiefBackfillRef.current?.(sessionId, baseline, baselineMaxMs);
      // P0-3: surface the durable tee health at session open (the backfill
      // refresh below replaces this with the post-replay numbers).
      void refreshTeeHealthRef.current?.(sessionId);
      // A fresh open shows the notice again even if it was dismissed before.
      setTeeNoticeDismissed((current) =>
        current[sessionId] ? { ...current, [sessionId]: false } : current,
      );
    }
  }, []);
  /**
   * 装载一个对话的转录（每个页面生命周期至多一次），并把进行中的装载记在
   * `transcriptLoadingRef` 上——ACP 事件入口靠它知道「历史已经在 rail 里
   * 了」，在此之前到达的事件先扣住（见事件入口的 `holdForHistory`）。
   * 永不 reject：失败在内部已经降级成「只追加」。
   */
  const loadSessionTranscript = useCallback((sessionId: string): Promise<void> => {
    if (!isTauriRuntime() && previewScene() !== "ref") return Promise.resolve();
    if (transcriptLoadedRef.current.has(sessionId)) {
      return transcriptLoadingRef.current.get(sessionId) ?? Promise.resolve();
    }
    transcriptLoadedRef.current.add(sessionId);
    const load = loadSessionTranscriptOnce(sessionId)
      .catch(() => undefined)
      .finally(() => {
        if (transcriptLoadingRef.current.get(sessionId) === load) {
          transcriptLoadingRef.current.delete(sessionId);
        }
      });
    transcriptLoadingRef.current.set(sessionId, load);
    return load;
  }, [loadSessionTranscriptOnce]);
  loadSessionTranscriptRef.current = loadSessionTranscript;
  transcriptReadyRef.current = (sessionId) => loadSessionTranscript(sessionId);

  const retryHistory = async (sessionId: string) => {
    const head = olderHeadsRef.current[sessionId];
    if (!head?.problem || head.loading || transcriptLoadingRef.current.has(sessionId)) return;
    if (!ownsAcpSession(sessionId) || !isPersistClean(sessionId) || reloadingSessionsRef.current.has(sessionId)) {
      showToast({ text: t("history.pending"), tone: "info" });
      return;
    }
    writeOlderHead(sessionId, { ...head, loading: true });
    transcriptLoadedRef.current.delete(sessionId);
    await loadSessionTranscript(sessionId);
    const latest = olderHeadsRef.current[sessionId];
    if (latest?.problem && latest.loading) writeOlderHead(sessionId, { ...latest, loading: false });
  };

  /**
   * Chief tee 回填（docs/research/telegram-chief/ 02 §6）。
   *
   * 回放范围 = 游标之后 ∩ 转录未覆盖（tee.ts > 转录最新 createdAt）——
   * UI 正常用过的会话不会重放已有历史。只在 rail 处于基线时应用：一旦
   * 活路（live listener）抢先写入，说明有并发流——放弃本轮回放且不推进
   * 游标，下次打开重试。user echo（user_message_chunk）在第一条 agent
   * 活动前整段 flush 成 You 卡；其余事件走与活路完全相同的
   * extractAcpUpdateText + applyStreamPart，渲染零分歧。
   */
  const backfillChiefTee = useCallback(
    async (sessionId: string, baselineLen: number, transcriptMaxMs: number) => {
      // P0-2: one replay per session at a time; two opens must not apply the
      // same tee span twice before the cursor is advanced.
      if (chiefBackfillInflightRef.current.has(sessionId)) return;
      chiefBackfillInflightRef.current.add(sessionId);
      // P0-1 stage 5 counters. Measurement only: every branch below keeps the
      // exact semantics it had; we just record which guard fired and how many
      // events survived to the rail. Counts and seq numbers only -- no content.
      const stats = {
        totalTee: 0,
        afterCursor: 0,
        cursorSkips: 0,
        uncovered: 0,
        uncoveredFiltered: 0,
        applied: 0,
        dedupeSkips: 0,
        userEchoCards: 0,
        baselineAborts: 0,
        consumedTo: 0,
        persisted: 0,
        cursorResetForEmptyTranscript: 0,
        appliedByRole: {} as Record<string, number>,
      };
      const report = (outcome: string) => {
        void appendDebugLog({
          source: "subagent-observe",
          level: "info",
          sessionId,
          summary: "stage=5 hop=replay",
          detail: JSON.stringify({
            stage: 5,
            hop: "replay",
            outcome,
            baselineLen,
            transcriptMaxMs,
            railLen: shadowBySessionRef.current.get(sessionId)?.length ?? 0,
            ...stats,
          }),
        });
      };
      try {
        // P0-2: an empty canonical transcript can never be trusted as
        // "already consumed". The old writer advanced the cursor while the
        // debounced transcript write was still pending; a quit or a failed
        // write then skipped the whole span forever on the next open.
        const transcriptEmpty = baselineLen === 0 && transcriptMaxMs <= 0;
        const storedCursor = await chiefTeeCursor(sessionId);
        const replay = await chiefTeeReplay(sessionId);
        const all = (replay?.events ?? []) as ChiefTeeEvent[];
        const railBefore = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
        // P0-9: one pure plan owns cursor/covered-span filtering plus You/tool
        // duplicate suppression. The apply loop below remains the shared
        // `applyStreamPart` path; this planner never writes or renders.
        const plan = planColdStartReplay({
          sessionId,
          transcriptEvents: railBefore,
          teeEvents: all,
          storedCursor,
          transcriptMaxMs,
        });
        const cursor = plan.startCursor;
        stats.cursorResetForEmptyTranscript = cursor !== storedCursor ? 1 : 0;
        stats.totalTee = all.length;
        stats.afterCursor = plan.counts.afterCursor;
        stats.cursorSkips = plan.counts.alreadyCovered;
        const events = plan.replayEvents as ChiefTeeEvent[];
        stats.uncovered = plan.counts.replayedEvents;
        stats.uncoveredFiltered =
          plan.counts.uncoveredSpanSkips +
          plan.counts.duplicateYouCards +
          plan.counts.duplicateToolCalls;
        stats.consumedTo = plan.nextCursor;
        if (events.length === 0) {
          if (plan.nextCursor > storedCursor) {
            await chiefTeeConsume(sessionId, plan.nextCursor);
            stats.consumedTo = plan.nextCursor;
          }
          report(plan.emptyReason ?? "nothing_to_replay");
          if (transcriptEmpty && all.length > 0) {
            // Honest signal for the long-lived bad state this task rules out:
            // the raw tee holds events, yet the canonical transcript is empty
            // and the cursor claims they were consumed.
            void appendDebugLog({
              source: "subagent-observe",
              level: "warn",
              sessionId,
              summary: "tee has events but the canonical transcript is still empty after replay",
              detail: JSON.stringify({
                stage: 5,
                hop: "replay",
                outcome: "nothing_to_replay",
                totalTee: all.length,
                cursor,
                transcriptEmpty,
              }),
            });
          }
          return;
        }
        // The replay loop below is synchronous (no awaits), so a live event
        // cannot interleave with it. The only race window is the tee RPC awaits
        // above; this pre-loop check covers that. The old per-event length guard
        // fired on our own first new card and aborted almost every replay after
        // one card -- that was the P0-2 partial-transcript root cause.
        if ((shadowBySessionRef.current.get(sessionId)?.length ?? 0) > baselineLen) {
          stats.baselineAborts += 1;
          report("baseline_grew_before_start");
          return;
        }
        let userEcho = "";
        let maxSeq = plan.nextCursor;
        for (const event of events) {
          maxSeq = maxSeqOf([event], maxSeq);
          const method = typeof event.method === "string" ? event.method : "";
          const updateObj = (event.data as { params?: { update?: unknown } } | null)?.params?.update;
          const kind =
            updateObj && typeof updateObj === "object"
              ? getSessionUpdateKind(updateObj as Parameters<typeof getSessionUpdateKind>[0])
              : "";
          if (method === "session/update" && kind === "user_message_chunk") {
            const extracted = extractAcpUserText(event.data);
            if (extracted && extracted.text) {
              userEcho = mergeUserEcho(userEcho, {
                text: extracted.text,
                isDelta: extracted.isDelta,
              });
            }
            continue;
          }
          if (userEcho && shouldFlushUserEcho(method, kind)) {
            const echo = userEcho;
            userEcho = "";
            updateSessionEvents(
              sessionId,
              (current) => [...current, userMessageEvent(sessionId, echo)],
              { publish: true },
            );
            stats.userEchoCards += 1;
          }
          const extracted = extractAcpUpdateText(event.data);
          if (
            extracted &&
            (extracted.role === "assistant" ||
              extracted.role === "thought" ||
              extracted.role === "tool" ||
              extracted.role === "system")
          ) {
            const before = shadowBySessionRef.current.get(sessionId);
            const after = updateSessionEvents(
              sessionId,
              (rail) => applyStreamPart(rail, sessionId, extracted),
              { publish: true },
            );
            if (after !== before) {
              stats.applied += 1;
              stats.appliedByRole[extracted.role] =
                (stats.appliedByRole[extracted.role] ?? 0) + 1;
            } else {
              // applyAcpPartToEvents merged into an existing card (or dropped a
              // duplicate) without changing the rail.
              stats.dedupeSkips += 1;
            }
          }
        }
        {
          if (userEcho) {
            updateSessionEvents(
              sessionId,
              (current) => [...current, userMessageEvent(sessionId, userEcho)],
              { publish: true },
            );
            stats.userEchoCards += 1;
          }
          // 落盘走 rails 的自动持久化管线（与活事件同路）；游标此刻推进。
          // P0-2: the frontend rails are the sole canonical writer. Flush the
          // replay batch and advance the cursor only after the write is durable;
          // otherwise a reopen must replay this span instead of silently losing it.
          const persisted = await flushSessionTranscript(sessionId);
          stats.persisted = persisted ? 1 : 0;
          if (!persisted) {
            report("persist_failed");
            if (stats.totalTee > 0 && transcriptEmpty) {
              void appendDebugLog({
                source: "subagent-observe",
                level: "warn",
                sessionId,
                summary: "tee has events but the canonical transcript is still empty after replay",
                detail: JSON.stringify({
                  stage: 5,
                  hop: "replay",
                  outcome: "persist_failed",
                  totalTee: stats.totalTee,
                  applied: stats.applied,
                  baselineLen,
                  transcriptMaxMs,
                }),
              });
            }
            return;
          }
          if (transcriptEmpty && stats.totalTee > 0 && stats.applied + stats.userEchoCards === 0) {
            // The flush was "durable" only in the vacuous sense (nothing
            // persistable). Say so instead of leaving an empty transcript that
            // looks like the worker did nothing.
            void appendDebugLog({
              source: "subagent-observe",
              level: "warn",
              sessionId,
              summary: "tee has events but none normalized into a persistable transcript event",
              detail: JSON.stringify({
                stage: 5,
                hop: "replay",
                outcome: "no_persistable_events",
                totalTee: stats.totalTee,
                applied: stats.applied,
                userEchoCards: stats.userEchoCards,
              }),
            });
          }
          await chiefTeeConsume(sessionId, maxSeq);
          stats.consumedTo = maxSeq;
          report("applied");
        }
      } catch {
        report("error");
        // 回填失败不阻塞会话打开；游标未推进，下次打开重放同一跨度。
      } finally {
        chiefBackfillInflightRef.current.delete(sessionId);
        // P0-3: the replay above just updated the durable replay metrics.
        void refreshTeeHealthRef.current?.(sessionId);
      }
    },
    [updateSessionEvents, applyStreamPart, flushSessionTranscript],
  );
  chiefBackfillRef.current = backfillChiefTee;

  /**
   * P0-3: read the durable, content-free health counters. Advisory only — a
   * failed read must never block the conversation.
   */
  const refreshTeeHealth = useCallback(async (sessionId: string) => {
    try {
      const health = await chiefTeeHealth(sessionId);
      if (!health) return;
      setTeeHealthBySession((current) => {
        const prev = current[sessionId];
        if (
          prev &&
          prev.dropped === health.dropped &&
          prev.fileLines === health.fileLines &&
          prev.consumedSeq === health.consumedSeq &&
          prev.badLines === health.badLines &&
          prev.replayEvents === health.replayEvents &&
          prev.replayTruncated === health.replayTruncated &&
          prev.updatedAt === health.updatedAt
        ) {
          return current;
        }
        return { ...current, [sessionId]: health };
      });
    } catch {
      // Health is diagnostic; absence shows nothing instead of an error.
    }
  }, []);
  refreshTeeHealthRef.current = refreshTeeHealth;

  /**
   * P0-3 recovery action: walk the immutable tee in bounded segments and feed
   * each batch through the same `applyStreamPart` pipeline as live events.
   *
   * Duplicate safety: an empty rail rebuilds from seq 0; otherwise only the
   * records past the flushed cursor are read, and events already represented
   * by a later rail card are filtered by timestamp. The cursor advances only
   * after the canonical flush succeeds (P0-2 sole-writer invariant).
   */
  const retryTeeBackfill = useCallback(
    async (sessionId: string) => {
      if (chiefBackfillInflightRef.current.has(sessionId)) return;
      chiefBackfillInflightRef.current.add(sessionId);
      setTeeRetryBySession((current) => ({
        ...current,
        [sessionId]: { busy: true, result: null },
      }));
      let applied = 0;
      let failed = false;
      try {
        const railLen = shadowBySessionRef.current.get(sessionId)?.length ?? 0;
        let cursor = teeRetryStartCursor(
          await chiefTeeCursor(sessionId),
          railLen,
        );
        for (;;) {
          const page = await chiefTeeReplaySegment(
            sessionId,
            cursor,
            TEE_RETRY_SEGMENT,
          );
          const events = (page?.events ?? []) as ChiefTeeEvent[];
          if (events.length === 0) break;
          const rail = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
          const railMaxMs = transcriptMaxCreatedAtMs(rail);
          const plan = planColdStartReplay({
            sessionId,
            transcriptEvents: rail,
            teeEvents: events,
            storedCursor: cursor,
            transcriptMaxMs: railMaxMs,
          });
          const batch = plan.replayEvents as ChiefTeeEvent[];
          let userEcho = "";
          for (const event of batch) {
            const method = typeof event.method === "string" ? event.method : "";
            const updateObj = (event.data as { params?: { update?: unknown } } | null)
              ?.params?.update;
            const kind =
              updateObj && typeof updateObj === "object"
                ? getSessionUpdateKind(
                    updateObj as Parameters<typeof getSessionUpdateKind>[0],
                  )
                : "";
            if (method === "session/update" && kind === "user_message_chunk") {
              const extracted = extractAcpUserText(event.data);
              if (extracted && extracted.text) {
                userEcho = mergeUserEcho(userEcho, {
                  text: extracted.text,
                  isDelta: extracted.isDelta,
                });
              }
              continue;
            }
            if (userEcho && shouldFlushUserEcho(method, kind)) {
              const echo = userEcho;
              userEcho = "";
              updateSessionEvents(
                sessionId,
                (current) => [...current, userMessageEvent(sessionId, echo)],
                { publish: true },
              );
              applied += 1;
            }
            const extracted = extractAcpUpdateText(event.data);
            if (
              extracted &&
              (extracted.role === "assistant" ||
                extracted.role === "thought" ||
                extracted.role === "tool" ||
                extracted.role === "system")
            ) {
              const before = shadowBySessionRef.current.get(sessionId);
              const after = updateSessionEvents(
                sessionId,
                (railEvents) => applyStreamPart(railEvents, sessionId, extracted),
                { publish: true },
              );
              if (after !== before) applied += 1;
            }
          }
          if (userEcho) {
            updateSessionEvents(
              sessionId,
              (current) => [...current, userMessageEvent(sessionId, userEcho)],
              { publish: true },
            );
            applied += 1;
          }
          const persisted = await flushSessionTranscript(sessionId);
          if (!persisted) {
            failed = true;
            break;
          }
          // Consume the whole segment, including records already represented
          // by a later rail card (they must not be re-read forever).
          const segmentMax = maxSeqOf(events, cursor);
          await chiefTeeConsume(sessionId, segmentMax);
          cursor = segmentMax;
          if (page?.hasMore !== true) break;
        }
      } catch {
        failed = true;
      } finally {
        chiefBackfillInflightRef.current.delete(sessionId);
        await refreshTeeHealthRef.current?.(sessionId);
        setTeeRetryBySession((current) => ({
          ...current,
          [sessionId]: {
            busy: false,
            result: failed ? "failed" : applied > 0 ? "applied" : "none",
            applied,
          },
        }));
      }
    },
    [updateSessionEvents, applyStreamPart, flushSessionTranscript],
  );
  retryTeeBackfillRef.current = retryTeeBackfill;

  const historyPager = useMemo(() => new TranscriptPager({
    get: id => olderHeadsRef.current[id],
    set: writeOlderHead,
    read: loadTranscriptWindow,
    prepend: (id, events) => {
      const owner = sessionsRef.current.find(session => session.id === id);
      noteWorkerHistory(events, id, sessionProcessAlive(owner?.status));
      prependFromDisk(id, events);
    },
    failed: (sessionId, error) => pushDebugRef.current({
      sessionId, level: "warn", source: "transcript", summary: "load older transcript failed",
      detail: error instanceof Error ? error.message : String(error),
    }),
  }, TRANSCRIPT_TAIL_EVENTS), []);

  // A missing prefix never becomes a successful empty read. A simultaneous
  // page scroll and edit share a single in-flight read.
  const ensureFullTranscript = useCallback(async (id: string) => {
    if (!await historyPager.previous(id, true) || isHeadTruncated(id)) {
      throw new Error(t("edit.history"));
    }
  }, [historyPager, isHeadTruncated, t]);
  ensureHeadForPersistRef.current = ensureFullTranscript;

  // Explicit flushes and streaming saves use the same serialized writer.
  // Do not record a clean snapshot until the IPC write has really landed.
  const persistRailsNow = useCallback(async (id: string) => {
    if (!isTauriRuntime()) return;
    if (!await flushSessionTranscript(id)) throw new Error(t("history.saveFailed"));
  }, [flushSessionTranscript, t]);

  // Restore Clean history for every visible pane (and the focused tab when unsplit).
  useEffect(() => {
    const nextPaint = currentPaintSet();
    livePaintSetRef.current = nextPaint;
    const flushed = flushShadowsIntoPaintSet(
      nextPaint,
      shadowBySessionRef.current,
      eventsBySessionRef.current,
    );
    if (flushed.length > 0) bumpEventsTick(flushed);
    const visibles =
      workspaceSplit
        ? visibleIdsFromTree(splitState)
        : currentSessionId
          ? [currentSessionId]
          : [];
    for (const id of visibles) {
      if (id && !id.startsWith("session-empty-")) void loadSessionTranscript(id);
    }
  }, [currentSessionId, loadSessionTranscript, splitState, workspaceSplit]);

  // Keep the one-leaf tree in sync with the flat tab list. Once split, the tree is source.
  useEffect(() => {
    if (IS_DETACHED_WINDOW) return;
    setSplitState((cur) => {
      if (leafCount(cur) > 1) return cur;
      // Surface tabs in the single leaf mean the tree already graduated past
      // the flat list — rebuilding from it would wipe the memo/doc/browser tab.
      if (openTabIds(cur).some(isSurfaceTabId)) return cur;
      const next = migrateFromFlat(openSessionIds, currentSessionId);
      // Folds are pane state, not flat-list state: opening or closing a
      // conversation rebuilds this leaf and must carry them over, or the
      // strip forgets every fold and re-folds from scratch on each change.
      if (
        cur.root.type === "leaf" &&
        next.root.type === "leaf" &&
        next.root.tabIds.length > 0
      ) {
        const valid = new Set(next.root.tabIds);
        const history: string[] = [];
        for (const id of [
          next.root.activeTabId,
          ...(cur.root.tabHistory ?? []),
          ...recentFocusedSessionIdsRef.current,
        ]) {
          if (id && valid.has(id) && !history.includes(id)) history.push(id);
        }
        next.root = {
          ...next.root,
          ...(cur.root.collapsedGroups?.length ? { collapsedGroups: cur.root.collapsedGroups } : {}),
          ...(history.length > 0 ? { tabHistory: history } : {}),
        };
      }
      if (cur.root.type === "leaf" && next.root.type === "leaf") {
        const curTabs = cur.root.tabIds;
        const nextTabs = next.root.tabIds;
        const curHist = cur.root.tabHistory ?? [];
        const nextHist = next.root.tabHistory ?? [];
        if (
          cur.root.id === next.root.id &&
          cur.root.activeTabId === next.root.activeTabId &&
          cur.focusedPaneId === next.focusedPaneId &&
          curTabs.length === nextTabs.length &&
          curTabs.every((id, i) => id === nextTabs[i]) &&
          curHist.length === nextHist.length &&
          curHist.every((id, i) => id === nextHist[i])
        ) {
          return cur;
        }
      }
      splitStateRef.current = next;
      return next;
    });
  }, [openSessionIds, currentSessionId]);

  const modelIdForAgentProbe = useCallback((agentId: string): string | undefined => {
    const sid = currentSessionIdRef.current;
    const sess = sid ? sessionsRef.current.find((s) => s.id === sid) : undefined;
    if (sess?.agentId === agentId) {
      const model = (
        modelForSession(sess.id) ||
        sess.preferredModel ||
        capsByIdRef.current[sess.id]?.currentModel ||
        ""
      ).trim();
      return model || undefined;
    }
    const other = sessionsRef.current.find((s) => s.agentId === agentId);
    if (!other) return undefined;
    const model = (
      other.preferredModel ||
      capsByIdRef.current[other.id]?.currentModel ||
      ""
    ).trim();
    return model || undefined;
  }, []);

  const refreshAgentAuth = useCallback(
    async (agentId: string) => {
      const spec = agentAuthSpec(agentId);
      if (!spec?.probe) return null;
      const probe = await probeAgentAuth(agentId, modelIdForAgentProbe(agentId));
      if (!probe) return null;
      if (probe.status === "logged_in") {
        setAuthHintFor(agentId, null);
      } else if (probe.status === "logged_out") {
        setAuthHintFor(
          agentId,
          probe.message ||
            (spec.loginCommand
              ? spec.login
                ? t("app.needLoginSignIn", { cmd: spec.loginCommand })
                : t("app.needLoginTerminal", { cmd: spec.loginCommand })
              : // No terminal fallback (Antigravity): the per-agent hint is
                // the whole instruction.
                spec.errorHint)
        );
      }
      // "unknown" (e.g. CodeBuddy OS-keyring) keeps whatever banner is up.
      return probe;
    },
    [modelIdForAgentProbe, setAuthHintFor]
  );

  const firstAvailableAgentId = useFirstAvailableAgentId(availableAgents);
  const probedAgentId =
    availableSessions.find((s) => s.id === currentSessionId)?.agentId ??
    firstAvailableAgentId ??
    "";

  // Probe when the active agent changes — not on every status tick.
  // A status update used to re-probe and wipe an error-driven banner
  // (expired Grok token, CLI too old) a moment after it appeared.
  useEffect(() => {
    const agentId = probedAgentId;
    if (!agentId) return;
    if (!agentAuthSpec(agentId)?.probe) {
      setAuthHintFor(agentId, null);
      return;
    }
    let cancelled = false;
    void refreshAgentAuth(agentId).then(() => {
      if (cancelled) return;
    });
    return () => {
      cancelled = true;
      if (authPollRef.current) {
        clearInterval(authPollRef.current);
        authPollRef.current = null;
      }
    };
  }, [probedAgentId, refreshAgentAuth, setAuthHintFor]);

  const refreshProviderBalance = useCallback(
    async (sessionId: string, modelId: string | null | undefined) => {
      if (!sessionId || providerProbeInflight.current) return;
      providerProbeInflight.current = true;
      try {
        const probe = await probeProviderUsage(modelId);
        if (!probe) return;
        setSessionUsageById((current) => ({
          ...current,
          [sessionId]: mergeProviderProbe(current[sessionId], probe),
        }));
        setGlobalQuota((current) => {
          const next = mergeGlobalProviderProbe(current, probe);
          globalQuotaRef.current = next;
          saveGlobalQuota(next);
          return next;
        });
        pushDebug({
          sessionId,
          level: probe.ok ? "info" : "warn",
          source: "usage",
          summary: `provider probe: ${probe.providerLabel}`,
          detail: `${probe.source}; model=${probe.model ?? modelId ?? "?"} windows=${probe.windows.length}`,
        });
      } catch (error) {
        pushDebug({
          sessionId,
          level: "warn",
          source: "usage",
          summary: "provider probe failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      } finally {
        providerProbeInflight.current = false;
      }
    },
    [pushDebug]
  );

  const handleUsageRefresh = useCallback((): Promise<unknown> => {
    const sid = currentSessionId;
    if (!sid) return Promise.resolve();
    const active = availableSessions.find((s) => s.id === sid);
    const agent = availableAgents.find((a) => a.id === active?.agentId);

    // OpenCode: probe the selected model’s provider balance API.
    if (agent?.id === "opencode") {
      const model =
        activeModelId ??
        sessionCapabilities?.currentModel ??
        null;
      return refreshProviderBalance(sid, model);
    }

    setSessionUsageById((current) => {
      const prev = current[sid] ?? emptySessionUsage();
      return {
        ...current,
        [sid]: {
          ...prev,
          refreshedAt: new Date().toISOString(),
          source: prev.source ?? "manual refresh",
        },
      };
    });

    const probes: Promise<unknown>[] = [];

    // Codex (/status), Claude (/usage) and Antigravity (/usage) surface account limits as
    // command text. Both are local slash commands — no model turn, no tokens.
    // Claude’s `_claude/rateLimit` meta is not a substitute: it rides on a
    // `rate_limit_event`, which never fires while you are comfortably inside
    // your plan, so the panel would sit empty exactly when nothing is wrong.
    // Restored dialogs arrive as exited, and an idle adapter can disappear at
    // any point. Warm/validate ACP first; a real in-flight turn defers to its
    // post-turn refresh instead of racing for the one-prompt wire slot.
    const limitCommand = usageLimitCommandForAgent(agent?.id);
    if (
      agent?.transport === "acp" &&
      limitCommand &&
      active
    ) {
      probes.push(
        runUsageProbe({
          status: active.status,
          ensureReady: () => ensureAcpReadyRef.current(sid),
          send: async () => {
            turns.probe.add(sid);
            try {
              await sendAcpPrompt(sid, limitCommand, [], true);
            } catch (error) {
              turns.probe.delete(sid);
              throw error;
            }
          },
        }).catch((error) => {
          pushDebug({
            sessionId: sid,
            level: "warn",
            source: "usage",
            summary: `usage refresh ${limitCommand} failed`,
            detail: error instanceof Error ? error.message : String(error),
          });
        }),
      );
    }

    // Grok weekly credits: `_x.ai/billing` (same data as TUI /usage). Sending
    // `/usage` over session/prompt just chats the model — the slash is TUI-only.
    if (
      agent?.transport === "acp" &&
      (agent.id === "grok-build" || agent.id === "grok") &&
      active &&
      (active.status === "running" || active.status === "waiting" || active.status === "starting")
    ) {
      probes.push(
        (async () => {
          try {
            const billing = await probeAcpBilling(sid);
            if (!billing) return;
            setSessionUsageById((current) => {
              const prev = current[sid];
              const merged = mergeGrokBilling(prev, billing);
              if (!merged) return current;
              recordGlobalQuotaWindows(sid, prev?.windows, merged.windows, merged.source);
              return { ...current, [sid]: merged };
            });
            pushDebug({
              sessionId: sid,
              level: "info",
              source: "usage",
              summary: "grok billing probe ok",
              detail: JSON.stringify(billing).slice(0, 240),
            });
          } catch (error) {
            pushDebug({
              sessionId: sid,
              level: "warn",
              source: "usage",
              summary: "grok billing probe failed",
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        })(),
      );
    }
    return Promise.allSettled(probes);
  }, [
    activeModelId,
    availableAgents,
    availableSessions,
    currentSessionId,
    pushDebug,
    refreshProviderBalance,
    sessionCapabilities?.currentModel,
  ]);

  // Auto-probe when OpenCode model changes (global, never re-probes on dialog switch).
  useEffect(() => {
    if (!currentSessionId) return;
    const active = availableSessions.find((s) => s.id === currentSessionId);
    const agent = availableAgents.find((a) => a.id === active?.agentId);
    if (agent?.id !== "opencode") return;
    if (!active || (active.status !== "running" && active.status !== "waiting" && active.status !== "starting")) {
      return;
    }
    const model = activeModelId ?? sessionCapabilities?.currentModel ?? null;
    if (!model) return;
    const key = `opencode|${model}`;
    if (lastProviderProbeKey.current === key) return;
    if (
      globalQuotaRef.current.providerModel === model &&
      isGlobalQuotaFresh(globalQuotaRef.current.providerUpdatedAt)
    ) {
      lastProviderProbeKey.current = key;
      return;
    }
    lastProviderProbeKey.current = key;
    void refreshProviderBalance(currentSessionId, model);
  }, [
    activeModelId,
    availableAgents,
    availableSessions,
    currentSessionId,
    refreshProviderBalance,
    sessionCapabilities?.currentModel,
  ]);

  // Auto-probe Grok weekly credits once globally (never re-probes on dialog switch).
  useEffect(() => {
    if (!currentSessionId) return;
    const active = availableSessions.find((s) => s.id === currentSessionId);
    const agent = availableAgents.find((a) => a.id === active?.agentId);
    if (!agent || (agent.id !== "grok-build" && agent.id !== "grok")) return;
    if (!active || (active.status !== "running" && active.status !== "waiting" && active.status !== "starting")) {
      return;
    }
    const key = "grok-billing";
    if (lastProviderProbeKey.current === key) return;
    if (isGlobalQuotaFresh(globalQuotaRef.current.byFamily.grok?.updatedAt)) {
      lastProviderProbeKey.current = key;
      return;
    }
    lastProviderProbeKey.current = key;
    void (async () => {
      const billing = await probeAcpBilling(currentSessionId);
      if (!billing) return;
      setSessionUsageById((current) => {
        const prev = current[currentSessionId];
        const merged = mergeGrokBilling(prev, billing);
        if (!merged) return current;
        recordGlobalQuotaWindows(currentSessionId, prev?.windows, merged.windows, merged.source);
        return { ...current, [currentSessionId]: merged };
      });
    })();
  }, [availableAgents, availableSessions, currentSessionId, recordGlobalQuotaWindows]);

  // 手动刷新的可见反馈（2026-11-11）：探针在飞时额度按钮转圈。引擎缓存行
  // 毫秒级就到，但 codex /status 是一次真回合（秒级），不转圈像没点上。
  const [usageProbing, setUsageProbing] = useState(false);
  const usageProbeSpinRef = useRef(0);
  const spinUsageProbe = useCallback((ms: number) => {
    if (usageProbeSpinRef.current) window.clearTimeout(usageProbeSpinRef.current);
    setUsageProbing(true);
    usageProbeSpinRef.current = window.setTimeout(() => {
      usageProbeSpinRef.current = 0;
      setUsageProbing(false);
    }, ms);
  }, []);

  // Manual refresh should re-hit the network even if model unchanged.
  const handleUsageRefreshForce = useCallback(() => {
    lastProviderProbeKey.current = "";
    const startedAt = Date.now();
    // 封顶 10s：探针 settle 前先保底转着（防 invoke 悬死转成永动机），settle 后
    // 收到「最短 600ms」那一刻停。
    spinUsageProbe(10_000);
    void Promise.allSettled([
      refreshEngineQuota(true),
      Promise.resolve(handleUsageRefresh()),
    ]).finally(() => spinUsageProbe(Math.max(0, 600 - (Date.now() - startedAt))));
  }, [handleUsageRefresh, refreshEngineQuota, spinUsageProbe]);

  /**
   * After an AI turn ends (`turn/complete`), refresh global quotas once so
   * Google / Codex / Claude / Grok / API balance dials update right away like
   * official desktop apps. Throttled globally (15s) to avoid spamming vendors.
   */
  const refreshUsageAfterTurn = useCallback(
    (sessionId: string) => {
      if (!sessionId) return;
      // The turn that just ended was itself the usage probe — the panel already
      // has the freshest data; probing again doubles the transcript noise.
      if (turns.probe.has(sessionId)) return;
      const now = Date.now();
      // Global direct quota refresh: works even for background sessions and
      // when the HTTP gateway is asleep (in-process Rust engine_gateway).
      if (now - lastEngineQuotaTurnRefreshRef.current >= 15_000) {
        lastEngineQuotaTurnRefreshRef.current = now;
        window.setTimeout(() => {
          void refreshEngineQuota(true);
        }, 1200);
      }
      if (sessionId !== currentSessionIdRef.current) return;
      const session = sessionsRef.current.find((candidate) => candidate.id === sessionId);
      const model = activeModelId ?? sessionCapabilities?.currentModel ?? null;
      if (session?.agentId === "opencode" && isChatgptUsageModel(model)) return;
      const prev = lastUsageRefreshAt.current[sessionId] ?? 0;
      if (now - prev < 4000) return;
      lastUsageRefreshAt.current[sessionId] = now;
      // Let status settle to waiting before probing.
      window.setTimeout(() => {
        if (sessionId !== currentSessionIdRef.current) return;
        lastProviderProbeKey.current = "";
        void handleUsageRefresh();
      }, 350);
    },
    [activeModelId, handleUsageRefresh, refreshEngineQuota, sessionCapabilities?.currentModel],
  );
  const refreshUsageAfterTurnRef = useRef(refreshUsageAfterTurn);
  refreshUsageAfterTurnRef.current = refreshUsageAfterTurn;

  // Global scrollbar auto-hide: `.is-scrolling` class on scroll + idle timeout.
  useEffect(() => initScrollbarAutoHide(), []);

  // Clear taskbar flash / yellow bar when the user comes back to the window.
  useEffect(() => bindDesktopNotifyFocusHandlers(), []);
  // The 设置 → 通知 page flips the switch directly; keep the footer bell in step.
  useEffect(() => subscribeDesktopNotify((state) => setDesktopNotifyOn(state.enabled)), []);

  /**
   * Stuck / stalled turns: if a session stays `running` with no stream for
   * long enough, ping once so the user can interrupt without staring at the UI.
   */
  useEffect(() => {
    if (!desktopNotifyOn) return;
    /** sessionId → last health we already notified for */
    const notified = new Map<string, "stalled" | "stuck">();
    const tick = () => {
      const now = Date.now();
      for (const session of sessionsRef.current) {
        if (session.status !== "running" && session.status !== "starting") {
          notified.delete(session.id);
          continue;
        }
        const last = lastActivityByIdRef.current[session.id] ?? null;
        // Nested OpenCode/Claude task tools emit no parent stream — use the
        // longer subagent fuse so we don't desktop-notify at 1–2m of silence.
        let openSubagent = false;
        const evs = shadowBySessionRef.current.get(session.id) ?? EMPTY_EVENTS;
        for (let i = evs.length - 1; i >= 0; i -= 1) {
          const e = evs[i]!;
          if (
            e.type === "tool_call" &&
            isToolInProgress(e.status) &&
            isSubagentTool(e.toolName, e.title, e.input)
          ) {
            openSubagent = true;
            break;
          }
        }
        const health = activityHealth(
          session.status,
          last,
          now,
          openSubagent ? { openSubagent: true } : undefined,
        );
        if (health !== "stalled" && health !== "stuck") {
          // Reset so a later stall can notify again after recovery.
          if (health === "live" || health === "quiet") notified.delete(session.id);
          continue;
        }
        const prev = notified.get(session.id);
        // Notify on first stalled, and upgrade once to stuck.
        if (prev === health) continue;
        if (prev === "stuck") continue;
        if (prev === "stalled" && health === "stalled") continue;
        notified.set(session.id, health);
        const label = session.label?.trim() || "Session";
        void raiseDesktopNotify(
          "stuck",
          health === "stuck" ? `${label} · appears stuck` : `${label} · no updates`,
        );
      }
    };
    const id = window.setInterval(tick, 4000);
    return () => clearInterval(id);
  }, [desktopNotifyOn]);

  /**
   * The Usage meter's ceiling follows the model.
   *
   * Grok publishes one ceiling per model in its session/new catalog (32K…1M) and
   * never sends usage_update, so a value seeded once at connect pinned the meter
   * to whatever model happened to be current then. Agents that do send
   * usage_update keep their own number — applyModelContextSize refuses those.
   */
  useEffect(() => {
    const sid = currentSessionId;
    const sizes = sessionCapabilities?.modelContextSizes;
    if (!sid || !sizes) return;
    const model = activeModelId ?? sessionCapabilities?.currentModel ?? null;
    if (!model) return;
    const size = sizes[model];
    setSessionUsageById((current) => {
      const next = applyModelContextSize(current[sid], size);
      if (!next) return current;
      return { ...current, [sid]: next };
    });
  }, [currentSessionId, sessionCapabilities, activeModelId]);

  // During index recovery another project can be available before the
  // selected tab. Never expose a different conversation through its id.
  const currentSession = useMemo(
    () => availableSessions.find(session => session.id === currentSessionId),
    [availableSessions, currentSessionId],
  );
  const selectedProjectId = currentSession?.projectId ?? currentProjectId;
  const currentProject = useMemo(
    () => availableProjects.find(project => project.id === selectedProjectId),
    [availableProjects, selectedProjectId],
  );

  const shelfChatSplit = useMemo(
    () => splitShelfChatSessions(availableSessions),
    [availableSessions]
  );
  const chatSessions = shelfChatSplit.chat;
  /** memo box-grown dialogs (origin "memo") — their own shelf group. */
  const memoSessions = shelfChatSplit.memo;
  const projectOnlySessions = useMemo(
    () =>
      availableSessions.filter(
        (session) =>
          session.projectId !== CHAT_PROJECT_ID &&
          !isDelegatedWorkerSession(session),
      ),
    [availableSessions],
  );

  /** Drawn under their parent in the shelf only (lib/shelfFamily.ts). */
  const workerSessions = useMemo(
    () => availableSessions.filter((session) => session.origin === "agent-worker"),
    [availableSessions],
  );

  const [acpTerminals, setAcpTerminals] = useState<AcpTerminalRow[]>([]);
  const acpTerminalsRef = useRef(acpTerminals);
  acpTerminalsRef.current = acpTerminals;
  const [localServices, setLocalServices] = useState<LocalService[]>([]);
  const localServicesRef = useRef<LocalService[]>([]);
  const terminalReadStale = useRef(false);
  const [backgroundTick, setBackgroundTick] = useState(0);
  const refreshCommands = useRef<(() => Promise<void>) | null>(null);
  const commandsStopping = useRef(new Set<string>());
  const [terminalStatus, setTerminalStatus] = useState(() => ({ stale: false, stopping: new Set<string>() }));
  useEffect(() => {
    let latest = 0;
    let reading = false;
    const pull = async () => {
      const request = ++latest;
      reading = true;
      const rows = await withinShelfDeadline(listAcpTerminals, 8000);
      if (request !== latest) return;
      reading = false;
      const stale = !Array.isArray(rows);
      terminalReadStale.current = stale;
      setTerminalStatus(prev => prev.stale === stale ? prev : { ...prev, stale });
      // A missing reply cannot retire a command or make a busy session
      // eligible for suspension. Keep the last confirmed list until recovery.
      if (stale) return;
      runningTerminalSessionIdsRef.current = new Set(rows.filter(row => row.running).map(row => row.sessionId));
      setAcpTerminals(prev => sameTerminals(prev, rows) ? prev : rows);
    };
    const gatedPull = () => {
      if (!document.hidden && !reading) void pull();
    };
    refreshCommands.current = pull;
    void pull();
    const id = window.setInterval(gatedPull, 3000);
    document.addEventListener("visibilitychange", gatedPull);
    return () => {
      latest++;
      refreshCommands.current = null;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", gatedPull);
    };
  }, []);
  useEffect(() => {
    // delegateMeta/delegateQueue/pendingSends 都是 ref——子代理启动/结束、
    // 排队入列都会 bump queuedStripTick，会话状态翻转走这里重算。
    setBackgroundTick((t) => t + 1);
  }, [queuedStripTick, availableSessions, promptAttention]);
  const liveWorkSigRef = useRef("");
  useEffect(() => {
    const tick = () => {
      let sig = "";
      for (const session of sessionsRef.current) {
        if (!sessionProcessAlive(session.status)) continue;
        const live = listLiveSubagents(
          shadowBySessionRef.current.get(session.id) ?? EMPTY_EVENTS,
          session.id,
          { processAlive: true },
        );
        if (live.length > 0) sig += `${session.id}:${live.map((row) => row.key).join(",")};`;
      }
      if (sig === liveWorkSigRef.current) return;
      liveWorkSigRef.current = sig;
      setBackgroundTick((t) => t + 1);
    };
    const gatedTick = () => {
      if (document.hidden) return;
      tick();
    };
    tick();
    const id = window.setInterval(gatedTick, 1000);
    return () => window.clearInterval(id);
  }, []);

  const locale = useLocale();
  /** AI 自主派活的任务快照（任务账本 staffId=null 的行；5s 轮询已由
   * useStaffController 拍着，指纹去重防重渲——这里只是过滤投影）。 */
  const agentDelegateSnapshots = useMemo(
    () =>
      staffController.tasks
        .filter((task) => !task.staffId)
        .map((task) => ({
          taskId: task.taskId,
          parentSessionId: task.chiefSessionId,
          budget: task.budget,
          workerSessionId: task.workerSessionId ?? null,
          agentId: task.agentId,
          title: task.title,
          status: task.status,
          waitingReason: task.waitingReason ?? null,
          retryAt: task.retryAt ?? null,
          startedAtMs: task.createdAt,
          updatedAtMs: task.updatedAt,
          summary: task.lastSummary ?? null,
        })),
    [staffController.tasks],
  );
  const delegateTasksById = useMemo(
    () =>
      new Map(
        staffController.tasks
          .filter((task) => !task.staffId)
          .map((task) => [task.taskId, task] as const),
      ),
    [staffController.tasks],
  );

  const backgroundTasks = useMemo(() => {
    void backgroundTick;
    const queuedSends = new Map<string, number>();
    const queuedSendLabels = new Map<string, string>();
    for (const [sessionId, items] of pendingSendsRef.current) {
      if (items.length > 0 && sessionId !== currentSessionId) queuedSends.set(sessionId, items.length);
    }
    const sessionLabels = new Map<string, string>();
    for (const session of availableSessions) {
      sessionLabels.set(session.id, session.label?.trim() || "Session");
      if (queuedSends.has(session.id)) {
        queuedSendLabels.set(session.id, session.label?.trim() || t("app.queuedSendFallback"));
      }
    }
    const liveSubagents: import("../lib/backgroundTasks").LiveSubagentSnapshot[] = [];
    const scheduledSends: import("../lib/backgroundTasks").ScheduledSendSnapshot[] = [];
    for (const session of availableSessions) {
      if (!sessionProcessAlive(session.status)) continue;
      liveSubagents.push(
        ...listLiveSubagents(
          shadowBySessionRef.current.get(session.id) ?? EMPTY_EVENTS,
          session.id,
          { processAlive: true },
        ),
      );
    }
    for (const [sessionId, items] of scheduledSendsRef.current) {
      if (sessionId === currentSessionId || !sessionLabels.has(sessionId)) continue;
      for (const item of items) {
        scheduledSends.push({
          sessionId,
          id: item.id,
          atMs: item.atMs,
          preview: promptSummary({ text: item.composed, attachments: item.imageAttachments, promptTargets: item.composerSnap?.promptTargets }).slice(0, 64) || item.imageAttachments[0]?.name || "",
        });
      }
    }
    // AI 自主派活行（staffId=null 的任务即普通会话派出的；员工任务留在
    // 员工面板，不进这里——两处消费同一账本，各管各的族）。
    return buildBackgroundTaskRows({
      delegateMeta: delegateMetaRef.current,
      delegateQueue: delegateRetries.queued,
      terminals: acpTerminals,
      liveSubagents,
      queuedSends,
      queuedSendLabels,
      scheduledSends,
      agentDelegates: agentDelegateSnapshots,
      currentSessionId,
      pendingPrompts: promptAttention,
      sessionLabels,
    });
  }, [backgroundTick, queuedStripTick, acpTerminals, availableSessions, currentSessionId, promptAttention, locale, agentDelegateSnapshots]);

  /**
   * Delegated agents have their own section, as they do in T3 Code's thread
   * details. The generic background panel keeps terminals, queue state and
   * human-attention rows.
   */
  const currentAgentTasks = useMemo(
    () =>
      backgroundTasks.filter(
        (row) => row.kind === "agent-delegate" && row.fromCurrent,
      ),
    [backgroundTasks],
  );
  const nonAgentBackgroundTasks = useMemo(
    () => backgroundTasks.filter((row) => row.kind !== "agent-delegate"),
    [backgroundTasks],
  );

  const reportWorkerError = useLatestCallback((cause: unknown) => {
    showToast({ text: t("workbench.workerControlFailed"), detail: cause instanceof Error ? cause.message : String(cause), tone: "error" });
  });
  const cancelWorker = useLatestCallback((taskId: string) => {
    void delegationCancelTask(taskId).then(({ ok }) => {
      if (!ok) showToast({ text: t("workbench.workerControlFailed"), tone: "error" });
    }).catch(reportWorkerError);
  });

  const handleKillBackgroundTerminal = useLatestCallback(async (terminalId: string, sessionId: string) => {
    const stopping = commandsStopping.current;
    if (stopping.has(terminalId)) return;
    stopping.add(terminalId);
    setTerminalStatus(prev => ({ ...prev, stopping: new Set(stopping) }));
    try {
      const confirmed = await withinShelfDeadline(
        async () => { await killAcpTerminal(terminalId, sessionId); return true; }, 8000,
      );
      if (!confirmed && refreshCommands.current) {
        showToast({ text: t("rail.commandStopFailed"), tone: "error" });
      }
      // Supersede any poll that took its snapshot before the stop.
      await refreshCommands.current?.();
    } finally {
      stopping.delete(terminalId);
      if (refreshCommands.current) setTerminalStatus(prev => ({ ...prev, stopping: new Set(stopping) }));
    }
  });

  const sessionLabelsForBackground = useMemo(() => {
    const labels = new Map<string, string>();
    for (const session of availableSessions) {
      labels.set(session.id, session.label?.trim() || "Session");
    }
    return labels;
  }, [availableSessions]);

  /** 面板行点击：切到发起会话（子代理是父会话，行内已有归属说明）。 */
  const handleOpenBackgroundTask = useCallback(
    (row: { sessionId: string }) => {
      const session = availableSessions.find((s) => s.id === row.sessionId);
      if (session) {
        openSession(session);
        return;
      }
      // 会话表里没有（如刚结束的 delegate 子会话）——退而打开父会话。
      const parentId = delegateMetaRef.current.get(row.sessionId)?.parentId;
      const parent = parentId ? availableSessions.find((s) => s.id === parentId) : undefined;
      if (parent) openSession(parent);
    },
    [availableSessions],
  );

  // ───────────────────────────────────────────────────────────────────────────

  // ProjectShelf 的项目列表（memo 化：内联 filter 会让引用每渲染都变，击穿 memo）。
  const shelfProjects = useMemo(
    () => availableProjects.filter((p) => p.id !== CHAT_PROJECT_ID),
    [availableProjects]
  );

  useLiveShelf({
    enabled: shelfMounted, projects: shelfProjects, issue: shelfRecovery.notice,
    selected: selectedProjectId, snapshot: () => sessionsRef.current,
    apply: (group, before, rows) => {
      if (projectIsClosing(group.id) || scanningProject.current === group.id ||
          (group.id !== CHAT_PROJECT_ID && !projectsRef.current.some(p =>
            p.id === group.id && p.rootPath === group.rootPath && p.shelf !== "library"))) return;
      const locked = new Set([...pendingDeletesRef.current.keys(), ...detachedOwnedIdsRef.current]);
      const keep = new Set([...openSessionIdsRef.current, currentSessionIdRef.current]);
      const incoming = new Set(rows.map(s => s.id));
      for (const row of sessionsRef.current) {
        if (row.projectId !== group.id) continue;
        const id = row.id;
        if (sendQueues.hasDelivery(id) || sessionTransition(id) || preparingPromptsRef.current.has(id) ||
            reloadingSessionsRef.current.has(id) || transcriptLoadingRef.current.has(id)) locked.add(id);
        if (!incoming.has(id) && draftRevision(id) !== null) keep.add(id);
      }
      const merge = indexMerge(group.id, before, rows, locked, keep);
      const next = merge(sessionsRef.current);
      if (next === sessionsRef.current) return;
      sessionsRef.current = next;
      setAvailableSessions(merge);
    },
  });

  const projectSpaces = useProjectSpaces(shelfProjects, selectedProjectId, book => {
    sessionsRef.current = reflectSpaces(sessionsRef.current, book);
    setAvailableSessions(rows => reflectSpaces(rows, book));
  }, id => {
    if (!sessionsRef.current.some(row => row.id === id)) return;
    acpBootstrapRef.current.delete(id);
    forgetCapabilities(id);
    acpNeedsHistoryRef.current.add(id);
    setSessionStatusById(id, "exited");
  });

  const displaySession = useMemo((): Session => {
    return (
      currentSession ?? {
        id: `session-empty-${currentProjectId || currentProject?.id || "none"}`,
        projectId: currentProject?.id ?? currentProjectId,
        agentId: firstAvailableAgentId ?? availableAgents[0]?.id ?? agents[0]!.id,
        label: t("app.newConversation"),
        cwd: currentProject?.rootPath ?? (currentProjectId === CHAT_PROJECT_ID ? defaultFolderPath : ""),
        status: "exited" as const,
        processId: null,
        startedAt: "",
        lastActiveAt: "",
        transcriptPath: "",
        handoffPath: "",
        viewMode: "clean" as const,
      }
    );
  }, [availableAgents, currentProject, currentProjectId, currentSession, defaultFolderPath, firstAvailableAgentId, locale]);

  const activeStaff = useMemo(
    () => staffForSession(staffController.profiles, displaySession.id),
    [staffController.profiles, displaySession.id],
  );

  /** 每位员工名下的任务（账本行）。引用只在账本变了才换——员工聊天的单元 memo 靠它。 */
  const staffTasksByStaffId = useMemo(() => {
    const staffIdOfSession = new Map(
      staffController.profiles
        .filter((profile) => profile.sessionId)
        .map((profile) => [profile.sessionId as string, profile.staffId] as const),
    );
    const byStaff = new Map<string, ChiefTask[]>();
    for (const task of staffController.tasks) {
      const staffId = task.staffId ?? staffIdOfSession.get(task.chiefSessionId);
      if (!staffId) continue;
      const list = byStaff.get(staffId);
      if (list) list.push(task);
      else byStaff.set(staffId, [task]);
    }
    return byStaff;
  }, [staffController.tasks, staffController.profiles]);
  const staffProjectName = (projectId: string): string | null =>
    availableProjects.find((project) => project.id === projectId)?.name ?? null;

  /** 打开任务的 worker 会话（「查看任务」与「去确认」共用；审批卡本身在 worker 会话里）。 */
  const staffOpenRequest = useRef(0);
  const openStaffTaskWorker = (task: ChiefTask) => {
    const source = currentSessionIdRef.current;
    const seq = ++staffOpenRequest.current;
    const currentRequest = () => seq === staffOpenRequest.current && source === currentSessionIdRef.current;
    void (async () => {
      let worker = task.workerSessionId
        ? availableSessions.find((session) => session.id === task.workerSessionId)
        : null;
      if (!worker && task.workerSessionId) {
        const loaded = await listSessions(task.projectId);
        if (!currentRequest()) return;
        const match = loaded.find(session =>
          session.projectId === task.projectId && session.id === task.workerSessionId);
        if (match) {
          const restored = asIdleOnLoad(match);
          setAvailableSessions(current => current.some(session => session.id === restored.id)
            ? current : [restored, ...current]);
          worker = restored;
        }
      }
      if (!currentRequest()) return;
      if (worker && worker.projectId === task.projectId) openSessionRef.current(worker);
      else showToast({ text: t("staff.work.unavailable"), tone: "error" });
    })().catch(() => {
      if (currentRequest()) showToast({ text: t("staff.work.unavailable"), tone: "error" });
    });
  };

  /** 停止是取消（终态）；继续是恢复已中断的任务（会重新下发原始目标）。拒绝是回执不是异常。 */
  const stopStaffTask = async (task: ChiefTask) => {
    const result = await chiefTaskCancel(task.taskId);
    if (!result.ok) {
      showToast({ text: result.note ?? result.error ?? "", tone: "error" });
      return;
    }
    await staffController.refresh();
  };
  const resumeStaffTask = async (task: ChiefTask) => {
    const result = await chiefTaskResume(task.taskId);
    if (!result.ok) {
      showToast({ text: result.note ?? result.error ?? "", tone: "error" });
      return;
    }
    await staffController.refresh();
  };
  const sendStaffTask = async (task: ChiefTask, message: string) => {
    const result = await chiefTaskSend(task.taskId, message);
    if (!result.ok) {
      throw new Error(result.error === "worker_busy" ? t("staff.work.busy")
        : result.note || result.error || t("staff.work.sendFailed"));
    }
  };
  /** 打开交付物：worker 声明触及的第一个文件，按 worker 的工作目录解析。 */
  const openStaffDeliverable = async (task: ChiefTask) => {
    const path = staffDeliverablePath(task);
    if (!path) return;
    const cwd = availableSessions.find((session) => session.id === task.workerSessionId)?.cwd ?? null;
    try {
      if (isDocPath(path)) {
        const resolution = await resolveLinkTarget(path, cwd).catch(() => null);
        if (resolution?.kind === "file" && !resolution.risky && openInDocTabIfEligible(resolution.target)) {
          return;
        }
      }
      const result = await openExternal(path, cwd);
      if (result.reason === "risky") {
        showToast({ text: t("staff.deliverableRisky"), tone: "error" });
        return;
      }
      if (!result.opened) {
        showToast({ text: result.message ?? t("staff.deliverableOpenFailed"), tone: "error" });
      }
    } catch (cause) {
      showToast({ text: cause instanceof Error ? cause.message : String(cause), tone: "error" });
    }
  };

  const currentAgent = useMemo(
    () => agentForView(availableAgents, displaySession.agentId),
    [availableAgents, displaySession]
  );

  // 只订阅本会话的 tick 值：别的会话在流式输出时不再重算本会话的事件表。
  const displaySessionTick = eventsTick[displaySession.id];
  const currentEvents = useMemo(() => {
    return eventsBySessionRef.current.get(displaySession.id) ?? EMPTY_EVENTS;
  }, [displaySessionTick, displaySession.id]);

  // Same redacted UI snapshot feeds both the export dialog and the triage
  // chat, so the two paths can never drift into different privacy boundaries.
  const buildCurrentDiagnosticSnapshot = useLatestCallback((): DiagnosticUiState => {
    let lastVisibleError: DiagnosticUiState["lastVisibleError"] = null;
    for (let index = currentEvents.length - 1; index >= 0; index -= 1) {
      const event = currentEvents[index]!;
      if (event.type === "notice" && event.severity === "error") {
        lastVisibleError = {
          source: "transcript-notice",
          message: [event.title, event.description].filter(Boolean).join(": "),
          capturedAt: event.createdAt,
        };
        break;
      }
    }
    const activeBanner = agentBanner[currentAgent.id]?.message;
    if (!lastVisibleError && activeBanner) {
      lastVisibleError = {
        source: agentBanner[currentAgent.id]?.kind || "agent-banner",
        message: activeBanner,
        capturedAt: new Date().toISOString(),
      };
    }

    const page = councilActive
        ? "council"
        : memoActive
          ? "memo"
          : usageActive
            ? "usage"
            : browserActive
              ? "browser"
              : activeDocPath
                ? "document"
                : "chat";

    return buildDiagnosticUiState({
      surfaceKind: IS_DETACHED_WINDOW ? "detached" : "main",
      page,
      splitPanes: workspaceSplit ? leafCount(splitState) : 1,
      openTabs: openSessionIds.length,
      leftCollapsed,
      rightCollapsed,
      locale: getLocale(),
      theme,
      sessions: availableSessions,
      activeSession: currentSession ?? null,
      activeAgentLabel: currentAgent.label,
      activeModelId,
      activeModeId: sessionCapabilities?.currentMode ?? null,
      activeEffortId: sessionCapabilities?.currentEffortId ?? null,
      agentVersions: getCachedAgentVersions(),
      lastVisibleError,
      lastClientError: lastCapturedUiError(),
    });
  });

  const openDiagnosticDialog = useLatestCallback(() => {
    setDiagnosticSnapshot(buildCurrentDiagnosticSnapshot());
    setDiagnosticOpen(true);
  });

  // 「图片」小节：本对话里给 agent 看过的图（工具读图 / 截图 + 你附的），从现有事件
  // 现算（节流，不新增存储）。能不能看图是三态，只信 agent / 模型目录报的，不按名字猜。
  const seenImages = useSeenImages(currentEvents, displaySession.cwd, displaySession.id);
  const seenModelId = activeModelId ?? sessionCapabilities?.currentModel ?? null;
  const seenInput = useImageInput(seenModelId, sessionCapabilities);
  const seenImageSupport = seenInput === "yes" || seenInput === "unknown" ? seenInput : "no";
  const [seenViewerIndex, setSeenViewerIndex] = useState<number | null>(null);
  const [annotatingSeenImage, setAnnotatingSeenImage] = useState<{
    sessionId: string;
    viewerIndex: number;
    attachment: ImageAttachment;
  } | null>(null);
  const annotatingSeenSavedRef = useRef(false);
  useEffect(() => {
    setSeenViewerIndex(null);
    setAnnotatingSeenImage(null);
    annotatingSeenSavedRef.current = false;
  }, [displaySession.id]);
  const locateSeenImage = useCallback(
    (image: SeenImage) => {
      window.dispatchEvent(
        new CustomEvent("marionette-locate-seen", {
          detail: { sessionId: displaySession.id, ref: image.ref },
        }),
      );
    },
    [displaySession.id],
  );
  const annotateSeenImage = useCallback(
    (image: SeenImage) => {
      let attachment: ImageAttachment | null = null;
      const key = imagePathKey(image.src);
      const pending = (composerImageAttachmentsBySession[displaySession.id] ?? []).find(
        (item) => imagePathKey(item.path) === key,
      );
      if (pending) attachment = { ...pending, marks: pending.marks ?? [] };
      // A user attachment already carries its marks in the transcript. Re-open
      // them instead of starting a blank mark set for the same picture.
      if (!attachment && image.ref.type === "user_message") {
        const eventIndex = findSeenEventIndex(currentEvents, image.ref);
        const event = eventIndex >= 0 ? currentEvents[eventIndex] : undefined;
        if (event?.type === "user_message") {
          const existing = event.attachments?.find((item) => imagePathKey(item.path) === key);
          if (existing) attachment = { ...existing, marks: existing.marks ?? [] };
        }
      }
      if (!attachment) {
        // read_image_data_url and the ACP Image block both need a local file.
        if (/^(?:https?|data|blob):/i.test(image.src)) return;
        attachment = attachmentFromPath(image.src);
      }
      annotatingSeenSavedRef.current = false;
      setAnnotatingSeenImage({
        sessionId: displaySession.id,
        viewerIndex: Math.max(0, seenImages.findIndex((item) => item.key === image.key)),
        attachment,
      });
      setSeenViewerIndex(null);
    },
    [composerImageAttachmentsBySession, currentEvents, displaySession.id, seenImages],
  );

  const sessionRunning =
    displaySession.status === "running" || displaySession.status === "starting";

  // Whole-dialog statistics for the Usage card, folded from the same events the
  // transcript renders — no separate live state to drift out of sync. A running
  // turn is folded against a clock: its elapsed windows and the rate move every
  // second, including while a tool runs silently. An idle dialog settles its
  // last turn instead, so its final step counts even when the card carries no
  // end stamp (older transcripts).
  const [statsTick, setStatsTick] = useState(0);
  useEffect(() => {
    if (!sessionRunning) return;
    const id = window.setInterval(
      () => {
        if (!document.hidden) setStatsTick((tick) => tick + 1);
      },
      1000,
    );
    return () => window.clearInterval(id);
  }, [sessionRunning]);

  // 帧活性探测（2026-12-06）：JS 活着但 WebView2 不再出帧的事故形态，心跳看不见
  // ——那次心跳每 60s 准点、Telegram 问答照常落盘，合成帧却 40 分钟一个像素没变。
  // 每 20s 要一帧（requestAnimationFrame，不是常驻循环：空闲时只多一帧），10s 没
  // 回来就是停摆。结果只报给 Rust 看门狗（webview_recovery），由它在「人在、桌面
  // 没锁、窗口露出来」的闸门后面决定要不要重启 GPU 进程；这里不写日志（太吵）。
  // 页面隐藏 / 被挂起时 rAF 本来就停：作废在途的 ping、不上报。
  useEffect(() => {
    if (!isTauriRuntime() || typeof requestAnimationFrame !== "function") return;
    const report = (state: FrameProbeState) => {
      void invoke("report_ui_frames", { framesAlive: !state.stalled }).catch(() => undefined);
    };
    const probe = createFrameProbe(
      {
        requestFrame: (callback) => requestAnimationFrame(callback),
        cancelFrame: (handle) => cancelAnimationFrame(handle as number),
        now: () => performance.now(),
        setTimeout: (callback, ms) => window.setTimeout(callback, ms),
        clearTimeout: (handle) => window.clearTimeout(handle as number),
      },
      report,
    );
    frameProbeRef.current = probe;
    const tick = () => {
      if (document.visibilityState === "visible") probe.poke();
      else probe.reset();
    };
    const id = window.setInterval(tick, FRAME_PING_INTERVAL_MS);
    document.addEventListener("visibilitychange", tick);
    tick();
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      probe.reset();
      frameProbeRef.current = null;
    };
  }, []);

  // UI 心跳（60s）：下次事故 dev.log 直接可判「前端 JS 活没活」——2026-10-31
  // 事故里前端静默只能靠间接推断（context scan 是事件驱动、不是定时器）。
  // 刻意用英文诊断串，与 dev.log 其它行一样可 grep。frames= 是帧探测的最近结论：
  // `alive` + 画面定格 = 形态 B（GPU 侧不出帧），别再去查 JS。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const id = window.setInterval(() => {
      const frames = frameProbeRef.current?.state().stalled;
      pushDebugRef.current({
        source: "ui-heartbeat",
        summary: `ui alive | visibility=${document.visibilityState} sessions=${sessionsRef.current.length} frames=${frames ? "stalled" : "alive"}`,
      });
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const sessionStats = useMemo(
    () =>
      foldSessionStats(currentEvents, displaySession.id, {
        settled: !sessionRunning,
        now: sessionRunning ? Date.now() : undefined,
        // Grok reports usage once per model call, so a turn that loops through
        // tools has real numbers before it ends. Every other agent reports only
        // when the turn ends, and its running turn is estimated from text.
        liveTokens: sessionRunning
          ? grokTurnUsageToTurnTokens(turns.grokUsage[displaySession.id])
          : null,
        agentId: displaySession.agentId,
      }),
    // statsTick is a clock and sessionUsageById carries the per-call reports:
    // both force the re-fold without being read here.
    [
      currentEvents,
      displaySession.id,
      displaySession.agentId,
      sessionRunning,
      statsTick,
      sessionUsageById,
    ]
  );

  const openSessions = useMemo(
    () => openSessionIds
      .map((sessionId) => availableSessions.find((session) => session.id === sessionId))
      .filter((session): session is Session => Boolean(session)),
    [availableSessions, openSessionIds]
  );

  /**
   * Open a new dialog. When the caller does not pick an agent/prefs, inherit
   * the active dialog's agent + model/mode/effort so a new tab does not snap
   * back to the global default (OpenCode / first model).
   */
  const createAndOpenProjectChat = async (
    projectId: string,
    agentId?: string,
    /** Use when React state has not yet committed a brand-new project. */
    projectHint?: Project,
    prefs?: SessionComposerPrefs | null,
    space?: Space,
  ) => {
    if (blockedByShelfRead(projectId)) return;
    const project =
      projectHint?.id === projectId
        ? projectHint
        : availableProjects.find((item) => item.id === projectId);
    if (!project) return;

    // Prefer the open dialog when it belongs to this project; otherwise the
    // most recent session for the project. Falls back to the first agent.
    const compatible = (s: Session) => s.projectId === projectId && (s.spaceId ?? null) === (space?.id ?? null);
    const source = (currentSession && compatible(currentSession) ? currentSession : null)
      ?? availableSessions.find(compatible) ?? null;
    const resolvedAgentId = space?.defaultAgentId ?? agentId ?? source?.agentId ?? await localAgentAfterScan(agentsRef.current);
    if (!resolvedAgentId) {
      requestOpenSettings("agent-management");
      return;
    }
    // Model/mode/effort only transfer when the agent is the same (or the
    // caller passed prefs explicitly). A different agent has a different catalog.
    const sameAgentAsSource = !source || source.agentId === resolvedAgentId;
    const sourcePrefs: SessionComposerPrefs | null =
      source && sameAgentAsSource
        ? {
            preferredModel: source.preferredModel ?? null,
            preferredMode: source.preferredMode ?? null,
            preferredEffort: source.preferredEffort ?? null,
            preferredEffortId: source.preferredEffortId ?? null,
            preferredSpeed: source.preferredSpeed ?? null,
            preferredAlwaysApprove: source.preferredAlwaysApprove ?? null,
          }
        : null;
    // All-null source prefs mean "this dialog remembers nothing" — inherit from
    // the agent's last-used chips instead of treating the empty row as a choice.
    const hasSourcePrefs = sourcePrefs
      ? Object.values(sourcePrefs).some((value) => value != null)
      : false;
    const resolvedPrefs: SessionComposerPrefs | null =
      prefs !== undefined
        ? prefs
        : hasSourcePrefs
          ? sourcePrefs
          : (() => {
              // No dialog to inherit from — fall back to the agent's last-used
              // chips so a fresh session opens with the model/档位 we left on.
              const last = getLastUsedDefaults(resolvedAgentId);
              return last
                ? {
                    preferredModel: last.modelId,
                    preferredMode: last.modeId,
                    preferredEffort: last.effort,
                    preferredEffortId: last.effortId,
                    preferredAlwaysApprove: last.alwaysApprove,
                  }
                : null;
            })();

    if (projectIsClosing(projectId)) return;
    const book = projectSpaces.books.get(projectId);
    if (space && (!book || !book.spaces.includes(space) || space.archived)) {
      void projectSpaces.refresh(projectId);
      throw new Error(t("space.changed"));
    }
    const newSession = space && book
      ? await createSpaceSession(projectId, space.id, book.revision, resolvedAgentId)
      : await createSessionApi(projectId, resolvedAgentId);
    if (!newSession) return;
    if (space) void projectSpaces.refresh(projectId);

    let sessionWithPrefs = newSession;
    if (resolvedPrefs && !space) {
      const next = {
        ...newSession,
        preferredModel: resolvedPrefs.preferredModel ?? null,
        preferredMode: resolvedPrefs.preferredMode ?? null,
        preferredEffort: resolvedPrefs.preferredEffort ?? null,
        preferredEffortId: resolvedPrefs.preferredEffortId ?? null,
        preferredSpeed: resolvedPrefs.preferredSpeed ?? null,
        preferredAlwaysApprove: resolvedPrefs.preferredAlwaysApprove ?? null,
      };
      sessionWithPrefs = next;
      void updateSessionPrefs(newSession.id, {
        preferredModel: next.preferredModel,
        preferredMode: next.preferredMode,
        preferredEffort: next.preferredEffort,
        preferredEffortId: next.preferredEffortId,
        preferredSpeed: next.preferredSpeed,
        preferredAlwaysApprove: next.preferredAlwaysApprove,
      }).catch((error) => {
        pushDebug({
          sessionId: newSession.id,
          level: "warn",
          source: "session",
          summary: "persist inherited composer prefs failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
    }

    if (displaySession.projectId === projectId) transferEmptyDraft(displaySession.id, sessionWithPrefs.id);
    // A first keystroke can beat React's commit. Send must already know the workspace.
    sessionsRef.current = [sessionWithPrefs, ...sessionsRef.current.filter(s => s.id !== sessionWithPrefs.id)];
    // Newest dialog sits at the top of the project shelf (and left of tabs).
    setAvailableSessions((current) => [
      sessionWithPrefs,
      ...current.filter((s) => s.id !== sessionWithPrefs.id),
    ]);
    const tree = splitStateRef.current;
    // Tree mode for real splits OR any surface tab, the same rule every other
    // opener uses. Without the surface check a single-leaf tree showing the
    // memo box keeps the flat list, and the new conversation never reaches the
    // pane (the flat list cannot be migrated while a surface tab lives there).
    if (
      !IS_DETACHED_WINDOW &&
      (leafCount(tree) > 1 || openTabIds(tree).some(isSurfaceTabId))
    ) {
      commitSplit(addTabToPane(tree, tree.focusedPaneId, sessionWithPrefs.id));
    } else {
      setOpenSessionIds((current) => [
        sessionWithPrefs.id,
        ...current.filter((id) => id !== sessionWithPrefs.id),
      ]);
      setCurrentSessionId(sessionWithPrefs.id);
    }
    setCurrentProjectId(projectId);
    setViewMode("clean");
    setActiveModelId(null);
    setComposerAutoFocus(true);
    return sessionWithPrefs;
  };

  // Every entry point (shelf, palette, memo and keyboard) shares one
  // pending create per project. Ignore repeat taps until the IPC settles.
  const createSessionForProject = async (...args: Parameters<typeof createAndOpenProjectChat>) => {
    const [projectId, , hint] = args;
    if (creatingProjectChats.current.has(projectId)) return;
    creatingProjectChats.current.add(projectId);
    try {
      return await createAndOpenProjectChat(...args);
    } catch (error) {
      if (hint || args[4]) throw error; // The calling dialog owns inline errors.
      pushDebug({ level: "error", source: "project", summary: "new conversation failed", detail: String(error) });
      const name = projectsRef.current.find(project => project.id === projectId)?.name ?? projectId;
      showToast({ text: t("project.createIssue", { name }), tone: "error" });
    } finally {
      creatingProjectChats.current.delete(projectId);
    }
  };

  const handleRefreshExternal = useLatestCallback(async (projectId: string): Promise<void> => {
    const project = projectsRef.current.find(p => p.id === projectId);
    if (!project || scanningProject.current || projectIsClosing(projectId) || blockedByShelfRead(projectId)) return;
    const name = project.name;
    scanningProject.current = projectId;
    setExternalScanning(projectId);
    try {
      const existing = new Set<string>();
      const protect = new Set([...openSessionIdsRef.current, ...detachedOwnedIdsRef.current]);
      for (const row of sessionsRef.current) {
        if (row.projectId !== projectId) continue;
        existing.add(row.id);
        if (pendingDeletesRef.current.has(row.id) || sendQueues.hasDelivery(row.id)
          || sessionTransition(row.id) || preparingPromptsRef.current.has(row.id)
          || transcriptLoadingRef.current.has(row.id)) protect.add(row.id);
      }
      const result = await refreshExternalSessions(projectId, [...protect].filter(id => existing.has(id)));
      const { added, updated, preserved, failed } = result;
      // Only invalidate rows actually extended by the import. Do not replace
      // a live dialog, revive a concurrent deletion, or reorder the tab tree.
      const changed = new Set(result.updatedIds.filter(id => !protect.has(id)));
      const incoming = result.sessions.filter(row => row.projectId === projectId &&
        (row.origin === "import" || row.id.startsWith("ext-")));
      const fresh = new Map(incoming.map(row => [row.id, row]));
      const merge = (live: Session[]) => {
        const known = new Set(live.map(row => row.id));
        const additions = incoming.filter(row => !existing.has(row.id) && !known.has(row.id));
        return [...additions, ...live.map(row => changed.has(row.id) && row.status === "exited"
          ? fresh.get(row.id) ?? row : row)];
      };
      sessionsRef.current = merge(sessionsRef.current);
      setAvailableSessions(merge);
      if (changed.size) {
        for (const id of changed) transcriptLoadedRef.current.delete(id);
        dropSessionRails(changed);
        for (const id of changed) {
          if (openSessionIdsRef.current.includes(id)) void loadSessionTranscriptRef.current(id);
        }
      }
      const text = failed ? t("project.syncIssues", { name, added, updated, failed })
        : added || updated ? t("project.syncUpdated", { name, added, updated })
        : preserved ? t("project.syncProtected", { name, count: preserved })
        : t("project.syncNone", { name });
      showToast({
        text,
        detail: preserved && (added || updated || failed) ? t("project.syncSkip", { count: preserved }) : undefined,
        tone: failed ? "error" : added || updated ? "ok" : "info",
      });
    } catch (error) {
      pushDebug({ sessionId: "", level: "warn", source: "shelf",
        summary: "refresh CLI sessions failed", detail: String(error) });
      showToast({ text: t("project.syncFailed", { name }), tone: "error",
        action: { label: t("common.retry"), run: () => void handleRefreshExternal(projectId) } });
    } finally {
      scanningProject.current = null;
      setExternalScanning(null);
    }
  });

  /** 打开「Token 用量」伪标签页;与其它整页互斥(开它关其它,互为反向)。 */
  const openUsageTab = useCallback(() => {
    setUsageOpen(true);
    setUsageActive(true);
    setCouncilActive(false);
    setDiffTabActive(false);
  }, []);
  // Browser preview only (?scene=ref&ppage=…): open one board on load so the
  // design boards can be compared page by page.
  useEffect(() => {
    if (previewScene() !== "ref") return;
    const page = new URLSearchParams(window.location.search).get("ppage");
    if (!page) return;
    const timer = window.setTimeout(() => {
      if (page === "usage") openUsageTab();
      else if (page === "council") {
        leaveWorkspaceSurface();
        setCouncilOpen(true);
        setCouncilActive(true);
      } else if (page === "memo") activateMemoSurface();
      else if (page === "settings") openModelSettings();
      else if (page === "guide") setGettingStartedOpen(true);
      else if (page === "palette") setPaletteOpen(true);
      else if (page === "perm" || page === "ask" || page === "plan") {
        // Prompt surfaces with fixed sample content, for the design boards.
        const sessionId = currentSessionId || SCENE_SESSION_GREET_ID;
        const requestId = `preview:${page}`;
        if (page === "perm") {
          setPermissionPrompt({
            requestId,
            sessionId,
            title: t("sample.build"),
            detail: "npm run build\n\ncwd: D:\\Projects\\Marionette",
            options: [
              { optionId: "reject", name: t("sample.reject"), kind: "reject_once" },
              { optionId: "always", name: t("sample.always"), kind: "allow_always" },
              { optionId: "once", name: t("sample.once"), kind: "allow_once" },
            ],
          });
        } else if (page === "ask") {
          const prompt: AskQuestionPrompt = {
            requestId,
            sessionId,
            questions: [
              {
                question: t("sample.placement"),
                header: t("sample.position"),
                options: [
                  { label: t("sample.center"), description: t("sample.narrow") },
                  { label: t("sample.right"), description: t("sample.sky") },
                  { label: t("sample.badge"), description: t("sample.expand") },
                ],
              },
            ],
          };
          setAskPrompt(prompt);
          updateSessionEvents(sessionId, (cur) => upsertPromptEvent(cur, askPromptEvent(prompt)), { publish: true });
        } else {
          const planMarkdown = t("sample.plan");
          setPlanApproval({ requestId, sessionId, planMarkdown, title: t("sample.title") });
          updateSessionEvents(
            sessionId,
            (cur) => upsertPromptEvent(cur, planPromptEvent({ sessionId, requestId, source: "plan_approval", title: t("sample.title"), planMarkdown })),
            { publish: true },
          );
        }
      }
    }, 400);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** 打开「改动」伪标签页并选中某个文件；与其它整页互斥。 */
  const openDiffTab = useCallback((path?: string | null) => {
    setDiffTabOpen(true);
    setDiffTabActive(true);
    if (path) setDiffTabPath(path);
    setUsageActive(false);
    setCouncilActive(false);
  }, []);
  // 整页互斥 (surface active 已是树派生,不再需要参与):圆桌/改动/用量三页
  // 互相退位,后到者胜。
  useEffect(() => {
    if (diffTabActive && (councilActive || usageActive)) {
      setDiffTabActive(false);
    }
  }, [diffTabActive, councilActive, usageActive]);
  useEffect(() => {
    if (usageActive && (councilActive || diffTabActive)) {
      setUsageActive(false);
    }
  }, [usageActive, councilActive, diffTabActive]);

  const applyFocusedSession = (nextSession: Session) => {
    setCurrentProjectId(nextSession.projectId);
    setCurrentSessionId(nextSession.id);
    // Selecting any conversation switches the pane back to its flow — surface
    // tabs stay open in the strip (their focus lives in the tree now).
    setCouncilActive(false);
    setUsageActive(false);
    setDiffTabActive(false);
    setViewMode("clean");
    setActiveModelId(null);
    void loadSessionTranscript(nextSession.id);
  };

  /** Open or activate an in-app document tab. */
  const openDocTab = useCallback(
    (absolutePath: string) => {
      const title = absolutePath.split(/[\\/]/).pop() ?? absolutePath;
      setDocTabs((tabs) =>
        tabs.some((tab) => tab.path === absolutePath) ? tabs : [...tabs, { path: absolutePath, title }],
      );
      activateSurfaceTabInFocusedPane(documentSurfaceTabId(absolutePath));
    },
    [activateSurfaceTabInFocusedPane],
  );

  const closeDocTab = useCallback(
    (path: string, force = false) => {
      if (!force && docDirtyPaths.has(path)) {
        setDocCloseConfirmPath(path);
        return false;
      }
      discardDocDraft(path);
      setDocCloseConfirmPath((current) => (current === path ? null : current));
      setDocTabs((tabs) => tabs.filter((tab) => tab.path !== path));
      setDocDirtyPaths((current) => {
        if (!current.has(path)) return current;
        const next = new Set(current);
        next.delete(path);
        return next;
      });
      // Tree removal picks the next active tab in that pane (normalize).
      removeTabFromTree(documentSurfaceTabId(path));
      return true;
    },
    [docDirtyPaths, removeTabFromTree],
  );

  const closeMemoSurface = useCallback(() => {
    removeTabFromTree(MEMO_TAB_ID);
  }, [removeTabFromTree]);

  /** A page tab's × / middle click / Ctrl+W: close the backend page. The
   * tab event removes the tree tab; the last page takes the group with it. */
  const closeBrowserPage = useCallback((pageId: string) => {
    void browserCloseTab(pageId).catch(() => undefined);
  }, []);

  // The doc-tab opener serves deep components (transcript links, delivery
  // card, context panel, memo box). Detached windows never install it, so
  // clicks there keep the OS-handler route — same posture as the memo tab.
  useEffect(() => {
    if (IS_DETACHED_WINDOW) return;
    setDocTabOpener(openDocTab);
    return () => setDocTabOpener(null);
  }, [openDocTab]);

  useEffect(() => {
    if (IS_DETACHED_WINDOW || !isTauriRuntime()) return;
    setBrowserLinkOpener(async (url) => {
      const result = await browserOpenTab(url);
      if (!result) throw new Error("Could not open the browser tab.");
      activateBrowserPage(result.tabId);
    });
    return () => setBrowserLinkOpener(null);
  }, [activateBrowserPage]);

  // Built-in browser tabs: the backend owns the list and emits it whole.
  // Opening a tab is not permission to steal the current workspace. A fresh
  // `display=workspace` tab is the one explicit exception (Web app preview);
  // every other tab lands in the background and its caller selects it after
  // the open command returns.
  useEffect(() => {
    if (IS_DETACHED_WINDOW || !isTauriRuntime()) return;
    let known = new Set<string>();
    let receivedEvent = false;
    let disposed = false;
    void browserListTabs().then((tabs) => {
      if (disposed || receivedEvent) return;
      known = new Set(tabs.map((tab) => tab.id));
      setBrowserTabs(tabs);
    });
    const stop = onBrowserTabs((tabs) => {
      receivedEvent = true;
      setBrowserTabs(tabs);
      const live = new Set(tabs.map((tab) => tab.id));
      setBrowserPickModes((prev) => {
        if (!Object.keys(prev).some((tabId) => !live.has(tabId))) return prev;
        const next = Object.fromEntries(
          Object.entries(prev).filter(([tabId]) => live.has(tabId)),
        ) as BrowserPickModes;
        return next;
      });
      setBrowserPicksByTab((prev) => {
        if (!Object.keys(prev).some((tabId) => !live.has(tabId))) return prev;
        const next = Object.fromEntries(
          Object.entries(prev).filter(([tabId]) => live.has(tabId)),
        ) as BrowserPickRowsByTab;
        return next;
      });
      setBrowserPermission((current) =>
        current && !live.has(current.tabId) ? null : current,
      );
      setBrowserHandoffs((prev) => {
        const stale = Object.values(prev).filter((request) => !live.has(request.tabId));
        if (stale.length === 0) return prev;
        const next = { ...prev };
        for (const request of stale) {
          delete next[request.requestId];
          const timer = browserHandoffTimersRef.current.get(request.requestId);
          if (timer) clearTimeout(timer);
          browserHandoffTimersRef.current.delete(request.requestId);
        }
        return next;
      });
      // Tree reconciliation: page tabs whose backend page vanished leave the
      // strip (the group goes with the last one). Missing ids are closed one
      // by one so the normal next-tab/placeholder-chat rules apply.
      const tree = splitStateRef.current;
      for (const tabId of openTabIds(tree)) {
        const pageId = browserTabPageId(tabId);
        if (pageId && !live.has(pageId)) removeTabFromTree(tabId);
      }

      const fresh = tabs.filter((tab) => !known.has(tab.id));
      known = new Set(tabs.map((tab) => tab.id));
      const workspacePageId = browserTabToOpenInWorkspace(
        fresh,
        browserAutoOpenSuppressActivate,
      );
      if (workspacePageId) {
        activateBrowserPage(workspacePageId);
      } else if (fresh.length > 0) {
        // The browser group is already open somewhere: background pages grow
        // it silently. A closed browser leaves them in the backend only.
        const current = splitStateRef.current;
        const host =
          collectLeaves(current.root).find(
            (leaf) => leaf.id === current.focusedPaneId && leaf.tabIds.some((id) => browserTabPageId(id)),
          ) ??
          collectLeaves(current.root).find((leaf) =>
            leaf.tabIds.some((id) => browserTabPageId(id)),
          ) ??
          null;
        if (host) {
          const next = ensureBrowserGroupInPane(current, host.id, tabs);
          if (next !== current) commitSplit(next);
        }
      }
    });
    return () => {
      disposed = true;
      void stop.then((unlisten) => unlisten());
    };
  }, [activateBrowserPage, removeTabFromTree]);

  // Restore content surfaces only after the focused chat is back. Surface tab
  // POSITIONS come back with the pane tree (restoreSplitFromSnapshot +
  // isKnownTab); this effect only rehydrates the tab-existence state. Browser
  // tabs are deliberately not recreated — a cold start must not build a
  // WebView2 child (restart-loop guard stays).
  useEffect(() => {
    if (
      IS_DETACHED_WINDOW ||
      !startupSurface ||
      surfaceRestoreAppliedRef.current ||
      !currentSessionId ||
      currentSessionId.startsWith("session-empty-")
    ) {
      return;
    }
    surfaceRestoreAppliedRef.current = true;
    for (const doc of startupSurface.documents ?? []) {
      setDocTabs((tabs) =>
        tabs.some((tab) => tab.path === doc.path) ? tabs : [...tabs, doc],
      );
    }
  }, [currentSessionId, startupSurface]);

  useEffect(() => {
    if (IS_DETACHED_WINDOW || !isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onBrowserHandoff((request) => {
      const source = sessionsRef.current.find((session) => session.id === request.sessionId);
      if (source) openSessionRef.current(source);
      activateBrowserPage(request.tabId);
      setBrowserHandoffs((current) => ({ ...current, [request.requestId]: request }));
      const oldTimer = browserHandoffTimersRef.current.get(request.requestId);
      if (oldTimer) clearTimeout(oldTimer);
      const delay = Math.max(500, request.expiresAtMs - Date.now() + 1_000);
      const timer = setTimeout(() => {
        browserHandoffTimersRef.current.delete(request.requestId);
        setBrowserHandoffs((current) => {
          if (!(request.requestId in current)) return current;
          const next = { ...current };
          delete next[request.requestId];
          return next;
        });
      }, delay);
      browserHandoffTimersRef.current.set(request.requestId, timer);
      void raiseDesktopNotify("question", `${request.title} · ${request.origin}`);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
      for (const timer of browserHandoffTimersRef.current.values()) clearTimeout(timer);
      browserHandoffTimersRef.current.clear();
    };
  }, [activateBrowserPage]);

  const openLocalService = useLatestCallback(async (origin: string, owner: string, automatic = false) => {
    const safe = normalizeLoopbackService(origin);
    if (!safe || safe.origin !== origin || readDevServerPreference() === "off") return;
    const available = () => !terminalReadStale.current &&
      servicesForSession(localServicesRef.current, acpTerminalsRef.current, currentSessionIdRef.current)
        .some(service => service.origin === origin && serviceKey(service) === owner);
    const live = available() && await withinShelfDeadline(() => browserProbeLoopbackUrl(origin), 2500);
    if (readDevServerPreference() === "off") return;
    if (!live || !available() || document.hidden) {
      if (!automatic) showToast({ text: t("browser.serviceMoved"), tone: "info" });
      return;
    }
    const existing = browserTabsRef.current.find(tab => tab.origin === origin || tab.url === origin);
    if (existing) {
      activateBrowserPage(existing.id);
      return;
    }
    try {
      const result = await browserOpenTab(origin, "workspace");
      if (result) activateBrowserPage(result.tabId);
    } catch (error) {
      pushDebugRef.current({ level: "warn", source: "browser", summary: "dev-server preview open failed",
        detail: error instanceof Error ? error.message : String(error) });
    }
  });

  // Use only terminal-reported loopback services; never enumerate machine ports.
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let cancelled = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      generation++;
      localServicesRef.current = [];
      setLocalServices([]);
    };
    const preferenceChanged = () => {
      if (readDevServerPreference() === "off") clear();
    };
    window.addEventListener(DEV_SERVER_PREFERENCE_CHANGED, preferenceChanged);
    window.addEventListener("storage", preferenceChanged);
    const tick = async () => {
      try {
        if (readDevServerPreference() === "off") { clear(); return; }
        if (document.hidden) return;
        const stamp = ++generation;
        const terminalsAtStart = acpTerminalsRef.current;
        const outputs = await withinShelfDeadline(listAcpTerminalOutputs, 8000);
        if (cancelled || stamp !== generation || document.hidden) return;
        const found = await reviewLocalServices(terminalReadStale.current ? null : outputs,
          terminalsAtStart, localServicesRef.current, browserProbeLoopbackUrl);
        if (cancelled || stamp !== generation || document.hidden || readDevServerPreference() === "off") return;
        const alive = acpTerminalsRef.current;
        const next = found.filter(service => service.inactive || alive.some(row => row.running && row.sessionId === service.sessionId &&
          row.terminalId === service.terminalId && row.startedAtMs === service.startedAtMs));
        localServicesRef.current = next;
        setLocalServices(next);
        const now = Date.now();
        for (const service of next) {
          if (service.inactive || terminalReadStale.current || service.sessionId !== currentSessionIdRef.current) continue;
          const owner = serviceKey(service);
          if (now - (devServerSeenRef.current.get(owner) ?? 0) < 10 * 60_000) continue;
          devServerSeenRef.current.set(owner, now);
          if (readDevServerPreference() === "open") void openLocalService(service.origin, owner, true);
          else showToast({ text: t("browser.serviceDetected", { url: service.origin }), tone: "info", duration: 10_000,
            action: { label: t("browser.serviceOpen"), run: () => void openLocalService(service.origin, owner) } });
        }
        if (devServerSeenRef.current.size > 200) {
          for (const [origin, at] of devServerSeenRef.current) if (at < now - 10 * 60_000) devServerSeenRef.current.delete(origin);
        }
      } finally {
        if (!cancelled) timer = setTimeout(() => void tick(), 4_000);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      generation++;
      if (timer) clearTimeout(timer);
      window.removeEventListener(DEV_SERVER_PREFERENCE_CHANGED, preferenceChanged);
      window.removeEventListener("storage", preferenceChanged);
    };
  }, [openLocalService, t]);

  // Idle cleanup is a frontend timer over backend-owned timestamps. Backend
  // eligibility also checks busy/waiting/ownership, so a stale render can
  // never close a tab that is currently in use.
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    const tick = () => {
      const minutes = readBrowserIdleMinutes();
      if (minutes === 0) return;
      const keep = [
        ...visibleBrowserPageIdsRef.current,
        ...Object.values(browserHandoffsRef.current).map(
          (request) => request.tabId,
        ),
      ].filter((id): id is string => Boolean(id));
      void browserCleanupIdleTabs(minutes, keep).catch((error) => {
        pushDebugRef.current({
          level: "warn",
          source: "browser",
          summary: "idle tab cleanup failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
    };
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Control-level browser actions ask here (2 minutes of silence denies on
  // the Rust side; this is the answering end).
  useEffect(() => {
    if (IS_DETACHED_WINDOW || !isTauriRuntime()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const timers: number[] = [];
    const trackListen = (p: Promise<() => void>) => {
      void p.then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      });
    };
    trackListen(onBrowserPermission((request) => {
      if (!disposed) setBrowserPermission(request);
    }));
    // Rust test hook (MARIONETTE_AUTO_BROWSER_TAB=1): open a browser tab
    // without a click, for E2E tooling.
    trackListen(listen("marionette-dev-cu-check", () => {
      if (disposed) return;
      // Full Computer Use dialog walkthrough (E2E harness): every step logs
      // under [cu-check]; the panel opens at the end for a visual capture.
      setComputerShareOpen(true);
      void import("../lib/cuWalkthrough").then(({ runCuWalkthrough }) =>
        runCuWalkthrough((step, detail) => {
          pushDebugRef.current({
            source: "cu-check",
            summary: step,
            detail: typeof detail === "string" ? detail : JSON.stringify(detail),
          });
        }),
      );
    }));
    trackListen(listen<{ noActivate: boolean; url?: string | null }>("marionette-dev-open-browser", (event) => {
      if (disposed) return;
      browserAutoOpenSuppressActivate = event.payload?.noActivate === true;
      void browserOpenTab(event.payload?.url || "https://example.com").then((result) => {
        if (result && !disposed) {
          if (!browserAutoOpenSuppressActivate) activateBrowserPage(result.tabId);
          for (const delay of [3000, 9000]) {
            timers.push(window.setTimeout(() => {
              if (!disposed) {
                void invoke("browser_debug_state", { tabId: result.tabId }).catch(() => undefined);
              }
            }, delay));
          }
        }
      });
    }));
    return () => {
      disposed = true;
      for (const id of timers) window.clearTimeout(id);
      for (const unlisten of unlisteners) unlisten();
    };
  }, [activateBrowserPage]);

  const openSession = (nextSession: Session) => {
    if (!IS_DETACHED_WINDOW && detachedOwnedIdsRef.current.has(nextSession.id)) {
      void focusDetachedWindow(nextSession.id);
      return;
    }
    const tree = splitStateRef.current;
    // Tree mode kicks in for real splits OR any surface tab: the focused pane
    // may be showing a surface, so activating the session must be a tree op.
    if (
      !IS_DETACHED_WINDOW &&
      (leafCount(tree) > 1 || openTabIds(tree).some(isSurfaceTabId))
    ) {
      commitSplit(focusSession(tree, nextSession.id));
      applyFocusedSession(nextSession);
      return;
    }
    setOpenSessionIds((current) => current.includes(nextSession.id) ? current : [...current, nextSession.id]);
    applyFocusedSession(nextSession);
  };
  openSessionRef.current = openSession;

  // Unlike arrival of a background question, pressing "Open conversation"
  // explicitly asks to switch. Respect unsaved settings and any new owner.
  const openPromptNotice = useLatestCallback(({ sessionId, requestId }: { sessionId: string; requestId: string }) => {
    if (!sessionId || !requestId) return;
    const open = () => {
      promptCards.prioritizePrompt(sessionId, requestId);
      if (IS_DETACHED_WINDOW) return;
      const target = sessionsRef.current.find(item => item.id === sessionId);
      if (target) openSessionRef.current(target);
    };
    if (IS_DETACHED_WINDOW) open();
    else settingsNav.leave(open);
  });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const ready = listen<{ sessionId: string; requestId: string }>("marionette-open-prompt", event => {
      if (active) openPromptNotice(event.payload);
    }).catch(() => undefined);
    return () => {
      active = false;
      void ready.then(off => off?.());
    };
  }, [openPromptNotice]);

  /** Reopen one entry from the closed-tab history (tab "..." palette / Ctrl+Shift+T). */
  const reopenClosedTab = useLatestCallback((id: string) => {
    const session = sessionsRef.current.find((s) => s.id === id);
    if (!session) return;
    lastClosedTabsRef.current = lastClosedTabsRef.current.filter((tabId) => tabId !== id);
    saveClosedTabs(lastClosedTabsRef.current);
    openSessionRef.current(session);
  });

  /** Closed-tab items for the tab-strip "+" menu, newest first. */
  const getClosedTabItems = useLatestCallback(() => {
    const out: { id: string; label: string; projectName: string }[] = [];
    for (const id of lastClosedTabsRef.current) {
      const session = sessionsRef.current.find((s) => s.id === id);
      if (!session) continue;
      const project = availableProjects.find((p) => p.id === session.projectId);
      const projectName =
        project?.name ??
        (session.projectId === CHAT_PROJECT_ID ? t("tabs.chatProject") : "");
      out.push({ id, label: session.label || id, projectName });
    }
    return out;
  });

  /** Open a chat session from the Chat section. */
  const openChatSession = useCallback((session: Session) => {
    openSessionRef.current(session);
  }, []);
  staffSessionReadyRef.current = async (sessionId, open, current, agentId) => {
    let target = sessionsRef.current.find(session => session.id === sessionId);
    if (!target || (agentId && target.agentId !== agentId)) {
      const loaded = (await listChatSessions()).find(session => session.id === sessionId);
      if (!loaded) throw new Error(t("hire.missing"));
      if (target && loaded.agentId !== target.agentId) clearAgentRuntime(sessionId);
      const next = asIdleOnLoad(loaded);
      const update = (sessions: Session[]) => [next, ...sessions.filter(session => session.id !== next.id)];
      sessionsRef.current = update(sessionsRef.current);
      setAvailableSessions(update);
      target = next;
    }
    if (open && current()) {
      if (settingsSection === "staff") settingsNav.close();
      openChatSession(target);
    }
  };

  /** Tab / shelf 「在右侧打开」/「在下方打开」. Only-tab of the target pane is a no-op. */
  const handleOpenBeside = (session: Session, edge: DropEdge) => {
    if (IS_DETACHED_WINDOW) return;
    if (detachedOwnedIdsRef.current.has(session.id)) {
      void focusDetachedWindow(session.id);
      return;
    }
    const tree =
      leafCount(splitStateRef.current) > 1
        ? splitStateRef.current
        : migrateFromFlat(openSessionIdsRef.current, currentSessionIdRef.current);
    const source = paneOfSession(tree, session.id);
    const targetId = source?.id ?? tree.focusedPaneId;
    const next = splitPane(tree, targetId, edge, session.id, { maxLeaves: MAX_PANES });
    if (next === tree) return;
    commitSplit(next);
    pushDebug({
      sessionId: session.id,
      level: "info",
      source: "split",
      summary: `open-beside edge=${edge} pane=${targetId}`,
    });
  };

  /** Export a dialog as Markdown. Native save-as; success toast offers Copy. */
  const handleExportTranscript = useCallback(async (session?: Session) => {
    const target = session ?? displaySession;
    if (!target?.id || target.id.startsWith("session-empty-")) {
      showToast({ text: t("export.toastNoSession"), tone: "error" });
      return;
    }
    const preparing = showToast({ text: t("export.preparing"), tone: "info", duration: 30_000 });
    try {
      const { fileName, markdown, savedPath } = await exportSessionMarkdown(target.id, target.label);
      dismissToast(preparing);
      if (!savedPath) return;
      showToast({
        text: t("export.toastOk", { name: fileName }),
        tone: "ok",
        duration: 8000,
        action: { label: t("export.copyAction"), run: () => void copyText(markdown) },
      });
    } catch (e) {
      dismissToast(preparing);
      showToast({
        text: t("export.toastError", { error: e instanceof Error ? e.message : String(e) }),
        tone: "error",
      });
    }
  }, [displaySession, t]);

  // Ctrl F = 在当前(主)对话中查找。WebView2 没有原生查找栏,这个键此前无人用;
  // 具体哪个 SessionView 打开浮条由 marionette:open-find 的 sessionId 分发。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!settingsActive.current && chordMatchesEvent(effectiveChord("find"), event)) {
        event.preventDefault();
        window.dispatchEvent(
          new CustomEvent("marionette:open-find", { detail: { sessionId: displaySession.id } }),
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [displaySession.id, settingsActive]);

  const chatPlaceholderId = (!displaySession.projectId || displaySession.projectId === CHAT_PROJECT_ID)
    && displaySession.id.startsWith("session-empty-") ? displaySession.id : null;

  /** Create a new Chat session in the current/default working folder. `origin:
   *  "memo"` files it under the shelf's 收纳盒 group; `"diagnostic"` marks a
   *  triage chat started from the diagnostic bundle. */
  const handleCreateChatSession = useCallback(
    async (agentId?: string, opts?: { origin?: "memo" | "diagnostic"; label?: string }) => {
    if (blockedByShelfRead(CHAT_PROJECT_ID)) return undefined;
    const resolvedAgentId = typeof agentId === "string" && agentId ? agentId : await localAgentAfterScan(agentsRef.current);
    if (!resolvedAgentId) {
      if (agentsRef.current.some(a => a.enabled && a.id.startsWith("web-") && canSelectAgent(a.id))) {
        setGettingStartedOpen(true);
      } else {
        requestOpenSettings("agent-management");
      }
      return undefined;
    }
    if (createChatInFlightRef.current) {
      const pending = await createChatInFlightRef.current;
      return pending?.agentId === resolvedAgentId && (pending.origin ?? undefined) === opts?.origin ? pending : undefined;
    }
    const work = (async (): Promise<Session | undefined> => {
      try {
        const cwd = defaultFolderPath || (await getDefaultFolder());
        const session = await createChatSession(
          resolvedAgentId,
          opts?.label ?? t("app.newConversation"),
          cwd || null,
          opts?.origin,
        );
        if (!session) return undefined;
        if (!defaultFolderPath && session.cwd) {
          setDefaultFolderPath(session.cwd);
        }
        const last = getLastUsedDefaults(resolvedAgentId);
        let sessionWithPrefs = session;
        if (last) {
          sessionWithPrefs = {
            ...session,
            preferredModel: last.modelId,
            preferredMode: last.modeId,
            preferredEffort: last.effort,
            preferredEffortId: last.effortId,
            preferredAlwaysApprove: last.alwaysApprove,
          };
          void updateSessionPrefs(session.id, {
            preferredModel: sessionWithPrefs.preferredModel,
            preferredMode: sessionWithPrefs.preferredMode,
            preferredEffort: sessionWithPrefs.preferredEffort,
            preferredEffortId: sessionWithPrefs.preferredEffortId,
            preferredAlwaysApprove: sessionWithPrefs.preferredAlwaysApprove,
          }).catch(() => undefined);
        }
        if (chatPlaceholderId && !opts?.origin) transferEmptyDraft(chatPlaceholderId, sessionWithPrefs.id);
        sessionsRef.current = [sessionWithPrefs, ...sessionsRef.current.filter(s => s.id !== sessionWithPrefs.id)];
        startupCreatedChatsRef.current = [
          sessionWithPrefs,
          ...startupCreatedChatsRef.current.filter((item) => item.id !== sessionWithPrefs.id),
        ];
        setAvailableSessions((current) => [
          sessionWithPrefs,
          ...current.filter((item) => item.id !== sessionWithPrefs.id),
        ]);
        openSessionRef.current(sessionWithPrefs);
        setComposerAutoFocus(true);
        return sessionWithPrefs;
      } catch (error) {
        pushDebug({
          level: "error",
          source: "chat",
          summary: "create chat failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
    })();
    createChatInFlightRef.current = work;
    try {
      return await work;
    } finally {
      createChatInFlightRef.current = null;
    }
  }, [blockedByShelfRead, chatPlaceholderId, defaultFolderPath, pushDebug, t]);

  // A focus, immediate send and Agent selection may all request the first
  // conversation before the create IPC returns. Resolve only in its own project.
  const openingPlaceholders = useRef(new Map<string, Promise<Session | undefined>>());
  const openPlaceholder = async (id: string, agentId: string) => {
    if (id !== displaySession.id || !id.startsWith("session-empty-")) return;
    const opening = openingPlaceholders.current;
    const pending = opening.get(id);
    if (pending) {
      const created = await pending;
      return created?.agentId === agentId ? created : undefined;
    }
    const work = (async () => {
      try {
        return chatPlaceholderId
          ? await handleCreateChatSession(agentId)
          : await createSessionForProject(displaySession.projectId, agentId);
      } catch {
        return undefined;
      }
    })();
    opening.set(id, work);
    try {
      const created = await work;
      if (!created) showToast({ text: t("draft.creationFailed"), tone: "error" });
      return created;
    } finally {
      opening.delete(id);
    }
  };

  // Ctrl K "Diagnose with agent": build the same redacted bundle as the export
  // dialog, write it under Marionette-owned diagnostics storage, then open an
  // origin:"diagnostic" Chat with the playbook prefilled. Nothing is sent
  // automatically, and the bundle stays local until the user sends it.
  const diagnoseWithAgent = useLatestCallback(async () => {
    if (!isTauriRuntime()) {
      showToast({ text: t("diagnostics.diagnoseNoRuntime"), tone: "error" });
      return;
    }
    const preparing = showToast({
      text: t("diagnostics.diagnosePreparing"),
      tone: "info",
      duration: 30_000,
    });
    try {
      const bundle = await buildDiagnosticBundle({
        schemaVersion: 1,
        summary: "",
        uiState: buildCurrentDiagnosticSnapshot(),
      });
      const created = await handleCreateChatSession(currentAgent.id, {
        origin: "diagnostic",
        label: t("diagnostics.diagnoseChatLabel"),
      });
      if (!created) {
        throw new Error(t("diagnostics.diagnoseCreateFailed"));
      }
      const source = bundle.sourceVersion || t("diagnostics.sourceUnavailable");
      const prompt = t("diagnostics.diagnosePlaybook", {
        installed: bundle.installedVersion,
        source,
        report: bundle.reportPath,
        manifest: bundle.manifestPath,
        logTail: bundle.logTailPath,
        logFiles: bundle.logFiles,
        logTailLines: bundle.logTailLines,
        redactions: bundle.redactions,
      });
      requestPrefill({ sessionId: created.id, text: prompt });
      setComposerAutoFocus(true);
      dismissToast(preparing);
      showToast({
        text: t("diagnostics.diagnoseReady"),
        detail: t("diagnostics.diagnoseReadyDetail", {
          files: bundle.logFiles,
          redactions: bundle.redactions,
        }),
        tone: "ok",
        action: {
          label: t("diagnostics.reveal"),
          run: () => void revealInFileManager(bundle.directory).catch(() => undefined),
        },
      });
    } catch (error) {
      dismissToast(preparing);
      const message = error instanceof Error ? error.message : String(error);
      pushDebug({
        level: "error",
        source: "diagnostics",
        summary: "diagnose with agent failed",
        detail: message,
      });
      showToast({
        text: t("diagnostics.diagnoseFailed", { error: message }),
        tone: "error",
        duration: 8_000,
      });
    }
  });

  const applyPromptLink = usePromptLinks({
    sessions: availableSessions,
    projects: availableProjects,
    agents: availableAgents,
    detached: id => detachedOwnedIdsRef.current.has(id),
    open: session => openSessionRef.current(session),
    newChat: handleCreateChatSession,
    newProjectChat: createSessionForProject,
    propose: request => {
      requestPrefill(request);
      setComposerAutoFocus(true);
    },
    failed: error => pushDebug({
      level: "warn", source: "launch", summary: "prompt link apply failed",
      detail: error instanceof Error ? error.message : String(error),
    }),
  });
  applyPromptLinkRef.current = applyPromptLink;

  const searchJump = useSearchJump({
    currentId: currentSessionId,
    detachedId: DETACHED_SESSION_ID,
    isDetached: id => detachedOwnedIdsRef.current.has(id),
    open: id => {
      const target = sessionsRef.current.find(s => s.id === id);
      if (!target) return false;
      openSessionRef.current(target);
      return true;
    },
    load: id => loadSessionTranscriptRef.current(id),
    head: id => olderHeadsRef.current[id],
    pager: historyPager,
    pageSize: TRANSCRIPT_TAIL_EVENTS,
  });

  // Cold-start prompt links wait for the launch load to land (one paint after
  // the session list changed), then prefill. Second-instance links skip this
  // and route directly through the OPEN_PATH_EVENT listener.
  useEffect(() => {
    const pending = pendingPromptLinkRef.current;
    if (!pending || pending.kind !== "prompt-link") return;
    const timer = window.setTimeout(() => {
      pendingPromptLinkRef.current = null;
      void applyPromptLinkRef.current(pending);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [availableSessions]);

  const sendBrowserPicksToChat = useCallback(
    async (prompt: string, imagePaths: string[]): Promise<boolean> => {
      let sessionId = currentSession?.id ?? "";
      try {
        if (!sessionId) {
          const created = await handleCreateChatSession();
          if (!created) return false;
          sessionId = created.id;
        }
        const attachments: ImageAttachment[] = [];
        for (const path of imagePaths) {
          attachments.push(attachmentFromPath(path));
        }
        requestPrefill({ sessionId, text: prompt, attachments });
        setComposerAutoFocus(true);
        return true;
      } catch (error) {
        pushDebug({
          level: "error",
          source: "browser",
          summary: "send browser annotations failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    [currentSession?.id, handleCreateChatSession, pushDebug],
  );

  // P1-10: the capture dialog hands back file-path attachments plus a bounded
  // accessibility summary. "Current" injects into the focused draft; "new"
  // creates a Chat first — never auto-sent, same pipeline as composer drops.
  const handleWindowCaptureDraft = useCallback(
    async (payload: WindowCaptureDraftPayload) => {
      setWindowCaptureOpen(false);
      try {
        let sessionId = payload.target === "new" ? "" : currentSession?.id ?? "";
        if (!sessionId) {
          const created = await handleCreateChatSession();
          if (!created) return;
          sessionId = created.id;
        }
        requestPrefill({ sessionId, text: payload.text, attachments: payload.attachments });
        setComposerAutoFocus(true);
      } catch (error) {
        pushDebug({
          level: "error",
          source: "capture",
          summary: "insert window capture into draft failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [currentSession?.id, handleCreateChatSession, pushDebug],
  );

  const setSessionStatusById = useCallback((sessionId: string, status: Session["status"]) => {
    if (status === "running") deliveryIssues.recovered(sessionId, "interrupted");
    const apply = (current: Session[]) =>
      current.map((session) => {
        if (session.id !== sessionId) return session;
        if (status === "running" && session.recoveredRunning) {
          return { ...session, status, recoveredRunning: undefined };
        }
        if (status === "exited" || status === "error") {
          return { ...session, status, processId: null };
        }
        return { ...session, status };
      });
    setAvailableSessions(apply);
    // A page coming back from suspension works through whole turns between two
    // renders. The next event in that batch must see this status: judged by the
    // last render, a turn that just started still read as finished, its chunks
    // armed a re-entry and the dialog stayed "running" for good.
    sessionsRef.current = apply(sessionsRef.current);
    // Cross-window (detached) + disk SSOT — list_sessions must match the live turn
    // so a torn-off window shows Interrupt instead of Send mid-reply.
    void broadcastSessionPatch({ sessionId, status });
    sessionStatusWriter.write(sessionId, status);
  }, [sessionStatusWriter]);

  // ── 再次进入对话（agent re-entry, lib/agentReentry.ts）──────────────────
  // The agent resumed on its own after its turn ended (a background command
  // came back). Marionette re-arms the live-turn state so the Working bar,
  // shelf pulse and live timeline come back; the segment ends on turn/complete
  // (adapters that do send a boundary) or on quiet (the rest).
  const finalizeAgentReentryRef = useRef<(sessionId: string, reason: "idle") => void>(
    () => undefined,
  );

  const armAgentReentry = useCallback((sessionId: string) => {
    const now = Date.now();
    const existing = turns.reentry[sessionId];
    if (existing?.timer) clearTimeout(existing.timer);
    if (!existing) {
      setSessionStatusById(sessionId, "running");
      pushDebug({
        sessionId,
        level: "info",
        source: "acp",
        summary: "agent re-entry armed (post-turn continuation)",
      });
    }
    const timer = setTimeout(() => {
      finalizeAgentReentryRef.current(sessionId, "idle");
    }, REENTRY_IDLE_MS);
    turns.reentry[sessionId] = {
      startedAt: existing?.startedAt ?? now,
      lastAt: now,
      timer,
    };
  }, [pushDebug, setSessionStatusById]);
  const armAgentReentryRef = useRef(armAgentReentry);
  armAgentReentryRef.current = armAgentReentry;

  /** What `performSend` sets up for a turn, for a prompt the backend sent. */
  hostTurnStartedRef.current = (sessionId: string, data: unknown) => {
    disarmAgentReentry(sessionId);
    turns.streamSuppressed.delete(sessionId);
    cancelScheduledDesktopNotify(sessionId);
    delete turns.startedAt[sessionId];
    turns.sentAt[sessionId] = Date.now();
    turns.grokUsage[sessionId] = emptyGrokTurnUsage();
    const session = sessionsRef.current.find((row) => row.id === sessionId);
    if (session) startTurnBaseline(sessionId, session.projectId);
    // Delivered by `links.rs`: the prompt has a card, like one sent by hand.
    const { text, relay } = (data ?? {}) as Partial<PreparedSend>;
    if (text && relay) {
      // Same process, same settings as the prompt before it.
      const rail = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
      const card = userMessageEvent(sessionId, text, {
        ...metaFromLastUser(rail, sessionId),
        sentAt: new Date(turns.sentAt[sessionId]!).toISOString(),
        relay,
      });
      updateSessionEvents(sessionId, (current) => [...current, card], { publish: true });
      void flushSessionTranscript(sessionId);
    }
    setSessionStatusById(sessionId, "running");
  };

  /**
   * Quiet end of a re-entry segment (adapter never sent a boundary): seal the
   * tail card like turn/complete does, free the composer and alert the same
   * way a completed turn does. A later chunk simply arms a new segment.
   */
  const finalizeAgentReentry = (sessionId: string, reason: "idle") => {
    const armed = turns.reentry[sessionId];
    if (!armed) return;
    // A persistent goal keeps its turn open across long sleeps. Quiet here is
    // the mode working, not the turn ending — extend the segment instead of
    // sealing a Reply that is still producing.
    if ((goalBySessionRef.current[sessionId]?.status ?? "").toLowerCase() === "active") {
      armAgentReentryRef.current(sessionId);
      return;
    }
    if (armed.timer) clearTimeout(armed.timer);
    delete turns.reentry[sessionId];
    const prev = sessionsRef.current.find((s) => s.id === sessionId);
    if (!prev) return; // deleted while armed — nothing to seal or announce
    const endedAtMs = Date.now();
    updateSessionEvents(
      sessionId,
      (current) =>
        collapseIntermediateAssistantAsThought(
          sealAgentSegmentForIdle(current, sessionId, endedAtMs),
          sessionId,
        ),
      { publish: true },
    );
    // The re-entry still owns the running state only if no prompt took over
    // since (a send disarms first; its own lifecycle owns the status then).
    if (prev.status !== "running") return;
    setSessionStatusById(sessionId, "waiting");
    const label = prev.label?.trim() || "Session";
    const stoppedSilently = turnEndedSilently(
      shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS,
      sessionId,
    );
    scheduleDesktopNotify(
      sessionId,
      stoppedSilently ? "idle" : "reply",
      label,
      DESKTOP_NOTIFY_SETTLE_MS,
    );
    if (sessionId !== currentSessionIdRef.current) {
      setDoneUnreadIds((current) => {
        if (current.has(sessionId)) return current;
        const next = new Set(current);
        next.add(sessionId);
        return next;
      });
    }
    pushDebug({
      sessionId,
      level: "info",
      source: "acp",
      summary: `agent re-entry ended (${reason})`,
    });
  };
  finalizeAgentReentryRef.current = finalizeAgentReentry;

  /**
   * Merge a Composer prefs patch onto the dialog row, publish it to the UI and
   * write it to disk.
   *
   * The row is read from `sessionsRef` (latest render), not from inside a
   * `setAvailableSessions` updater: React may call an updater after this
   * function returns, and capturing the merged value from within it silently
   * dropped the disk write whenever the update was batched.
   */
  const persistComposerPrefs = useCallback(
    (sid: string, patch: SessionComposerPrefs) => {
      if (!sid || sid.startsWith("session-empty-")) return;
      const row = sessionsRef.current.find((session) => session.id === sid);
      if (!row) return;
      const merged: SessionComposerPrefs = {
        preferredModel:
          patch.preferredModel !== undefined ? patch.preferredModel : row.preferredModel,
        preferredMode:
          patch.preferredMode !== undefined ? patch.preferredMode : row.preferredMode,
        preferredEffort:
          patch.preferredEffort !== undefined ? patch.preferredEffort : row.preferredEffort,
        preferredEffortId:
          patch.preferredEffortId !== undefined ? patch.preferredEffortId : row.preferredEffortId,
        preferredSpeed:
          patch.preferredSpeed !== undefined ? patch.preferredSpeed : row.preferredSpeed,
        preferredAlwaysApprove:
          patch.preferredAlwaysApprove !== undefined
            ? patch.preferredAlwaysApprove
            : row.preferredAlwaysApprove,
      };
      setAvailableSessions((current) =>
        current.map((session) => (session.id === sid ? { ...session, ...merged } : session))
      );
      void updateSessionPrefs(sid, merged).catch((error) => {
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "session",
          summary: "persist composer prefs failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
    },
    [pushDebug],
  );

  /**
   * Lazy ACP: start only when the user is about to talk (type/focus/send).
   * Dedupes concurrent warm+send. Never blocks the main UI thread beyond await
   * at the call site (composer stays interactive while this runs).
   */
  const ensureAcpReady = useCallback(
    async (sessionId: string): Promise<CapabilitySnapshot | null> => {
      if (!isTauriRuntime()) return null;

      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return null;
      const agent = agentsRef.current.find(a => a.id === session.agentId);
      if (!agent?.enabled || agent.transport !== "acp" || isMaintainingAgent(session.agentId)) return null;

      const stillBound = () => sessionTransition(sessionId)?.kind !== "agent"
        && sessionsRef.current.find(s => s.id === sessionId)?.agentId === agent.id;
      if (!stillBound()) return null;
      const existing = await getSessionCapabilities(sessionId);
      if (!stillBound()) return null;
      if (existing) {
        const merged = mergeAcpCapabilities(agent.id, existing) ?? existing;
        setCapsById((current) => ({ ...current, [sessionId]: merged }));
        if (session.status === "exited" || session.status === "error" || session.status === "starting") {
          setSessionStatusById(sessionId, "waiting");
        }
        return merged;
      }

      const inflight = acpBootstrapRef.current.get(sessionId);
      if (inflight) return inflight;

      const boot = (async () => {
        // Let the current paint/IME frame finish before status-driven re-renders.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        if (!stillBound()) {
          acpBootstrapRef.current.delete(sessionId);
          return null;
        }
        setSessionStatusById(sessionId, "starting");
        touchActivity(sessionId);
        pushDebug({
          sessionId,
          level: "info",
          source: "acp",
          summary: `lazy warm: ${agent.command} ${agent.args.join(" ")}`.trim(),
        });
        // A fresh session/new has no post-turn continuation yet. Clearing the
        // previous agent's boundary keeps adapter startup diagnostics (such as
        // codex-acp's MCP `mcp_startup.*` tool_call) from arming re-entry while
        // the dialog is still idle.
        disarmAgentReentry(sessionId);
        delete turns.endedAt[sessionId];
        try {
          // Handshake is async + spawn_blocking in Rust — must not stall webview/IME.
          const caps = await startAcpSession(
            sessionId,
            agent.command,
            agent.args,
            session.cwd
          );
          if (!stillBound()) return null;
          const merged = mergeAcpCapabilities(agent.id, caps) ?? caps;
          setCapsById((current) => ({ ...current, [sessionId]: merged }));
          setSessionStatusById(sessionId, "waiting");
          // New ACP session/new → agent has empty memory; reinject local history once.
          acpNeedsHistoryRef.current.add(sessionId);
          pushDebug({
            sessionId,
            level: "info",
            source: "acp",
            summary: "lazy warm ready (history inject armed)",
            detail: merged
              ? `models=${merged.models.length} modes=${merged.modes.length}`
              : undefined,
          });
          return merged;
        } catch (error) {
          if (!stillBound()) return null;
          setSessionStatusById(sessionId, "error");
          pushDebug({
            sessionId,
            level: "error",
            source: "acp",
            summary: "lazy warm failed",
            detail: error instanceof Error ? error.message : String(error),
          });
          throw error;
        } finally {
          acpBootstrapRef.current.delete(sessionId);
        }
      })();

      acpBootstrapRef.current.set(sessionId, boot);
      return boot;
    },
    [disarmAgentReentry, pushDebug, setSessionStatusById, touchActivity]
  );
  ensureAcpReadyRef.current = ensureAcpReady;

  const warmAcp = useCallback((sessionId?: string) => {
    const sid = sessionId ?? currentSessionIdRef.current;
    if (!sid || sessionTransition(sid)) return;
    const session = sessionsRef.current.find((s) => s.id === sid);
    const agent = agentsRef.current.find((a) => a.id === session?.agentId);
    if (agent?.transport !== "acp" || !agent.enabled || !canSelectAgent(agent.id)) return;
    void ensureAcpReady(sid).catch(() => undefined);
  }, [ensureAcpReady]);

  /**
   * Hidden turn: an agent-side slash replay (Grok `/always-approve`) still needs
   * the connection's one turn slot. Marking the session `running` is the whole
   * point — the composer's queue guard, the Working bar and the turn/complete
   * bookkeeping all key off status. Without it the replay was invisible while
   * `acp.rs` refused the user's next send as "already in flight".
   *
   * No user card / history injection / file snapshot: this is a preference sync,
   * not something the user said.
   */
  const sendSilentPrompt = useCallback(
    async (sessionId: string, text: string) => {
      await ensureAcpReady(sessionId);
      setSessionStatusById(sessionId, "running");
      touchActivity(sessionId);
      pushDebug({
        sessionId,
        level: "info",
        source: "acp",
        summary: `silent prompt: ${text}`,
      });
      try {
        turns.silent.add(sessionId);
        return await sendAcpPrompt(sessionId, text, [], false, [], true);
      } catch (error) {
        // Hand the slot back — nothing is running, so "Working" would lie.
        turns.silent.delete(sessionId);
        setSessionStatusById(sessionId, "waiting");
        throw error;
      }
    },
    [ensureAcpReady, pushDebug, setSessionStatusById, touchActivity]
  );

  const closeSessionTab = (sessionId: string) => {
    const nowTs = Date.now();
    if (!tabCloseAllowed(lastTabCloseGuardRef.current, nowTs)) return;
    const treeBefore = splitStateRef.current;
    const sessionTabsBefore = openTabIds(treeBefore).filter((id) => !isSurfaceTabId(id));
    const wasLastSessionTab =
      sessionTabsBefore.length <= 1 && sessionTabsBefore.includes(sessionId);
    if (wasLastSessionTab) {
      lastTabCloseGuardRef.current = nextCloseGuardAt(
        true,
        lastTabCloseGuardRef.current,
        nowTs,
      );
    }
    lastClosedTabsRef.current = [
      sessionId,
      ...lastClosedTabsRef.current.filter((id) => id !== sessionId),
    ].slice(0, 20);
    saveClosedTabs(lastClosedTabsRef.current);
    const tree = splitStateRef.current;
    // Tree mode includes single-leaf-with-surface: the placeholder decision
    // must see the surface tabs (closing the last session while the memo tab
    // stays is NOT an empty workspace).
    if (
      !IS_DETACHED_WINDOW &&
      (leafCount(tree) > 1 || openTabIds(tree).some(isSurfaceTabId))
    ) {
      const result = closeTab(tree, sessionId);
      if (result.needPlaceholderChat) {
        commitSplit(result.state);
        const closing = availableSessions.find((session) => session.id === sessionId);
        if (closing?.projectId === CHAT_PROJECT_ID || currentProjectId === CHAT_PROJECT_ID) {
          void handleCreateChatSession();
        } else {
          void createSessionForProject(currentProject?.id ?? availableProjects[0]?.id ?? "");
        }
        return;
      }
      commitSplit(result.state);
      void pruneColdSessionMemory();
      return;
    }
    const nextOpenIds = openSessionIds.filter((id) => id !== sessionId);
    if (nextOpenIds.length === 0) {
      const closing = availableSessions.find((session) => session.id === sessionId);
      if (closing?.projectId === CHAT_PROJECT_ID || currentProjectId === CHAT_PROJECT_ID) {
        void handleCreateChatSession();
      } else {
        void createSessionForProject(currentProject?.id ?? availableProjects[0]?.id ?? "");
      }
      return;
    }

    setOpenSessionIds(nextOpenIds);
    openSessionIdsRef.current = nextOpenIds;
    if (sessionId === currentSessionId) {
      // Keep the strip in its current project when another tab is available
      // there, even if the last visited tab belongs to a hidden project.
      const sameProject = new Set(availableSessions
        .filter(item => item.projectId === currentProjectId).map(item => item.id));
      const nearby = nextOpenIds.filter(id => sameProject.has(id));
      const candidates = nearby.length ? nearby : nextOpenIds;
      const nextId =
        recentFocusedSessionIdsRef.current.find((id) => candidates.includes(id)) ??
        candidates[candidates.length - 1];
      const nextSession = availableSessions.find((session) => session.id === nextId);
      if (nextSession) {
        // Keep refs current so the prune below doesn't treat the new active as cold.
        currentSessionIdRef.current = nextSession.id;
        openSession(nextSession);
      }
    }
    // Closed tab is no longer hot — free its transcript after flush (disk kept).
    void pruneColdSessionMemory();
  };

  /** Drag project A to a line before/after B — persist array order in projects.json. */
  /**
   * Close several strip tabs in one commit (tab / group right-click menus).
   * Sessions join the Ctrl+Shift+T history; a document with unsaved changes
   * stays open and raises its usual discard confirm; browser pages close
   * through the backend (its tab event then reconciles the tree).
   */
  const closeStripTabs = (tabIds: readonly string[]) => {
    if (IS_DETACHED_WINDOW || tabIds.length === 0) return;
    // A dirty document keeps its page: closing it here would silently drop the
    // draft, so the existing discard confirm handles that one tab instead.
    const { closable, dirtyDocPaths } = planBatchClose({
      tabIds,
      documentPathOf: documentTabPath,
      isDocDirty: (path) => docDirtyPaths.has(path),
    });
    if (dirtyDocPaths[0]) setDocCloseConfirmPath(dirtyDocPaths[0]);
    if (closable.length === 0) return;

    const sessionIds = closable.filter((id) => splitTabKind(id) === "session");
    if (sessionIds.length > 0) {
      lastClosedTabsRef.current = [
        ...sessionIds,
        ...lastClosedTabsRef.current.filter((id) => !sessionIds.includes(id)),
      ].slice(0, 20);
      saveClosedTabs(lastClosedTabsRef.current);
    }

    const closedDocPaths = closable
      .map((id) => documentTabPath(id))
      .filter((path): path is string => Boolean(path));
    if (closedDocPaths.length > 0) {
      for (const path of closedDocPaths) discardDocDraft(path);
      setDocTabs((tabs) => tabs.filter((tab) => !closedDocPaths.includes(tab.path)));
      setDocDirtyPaths((current) => {
        if (!closedDocPaths.some((path) => current.has(path))) return current;
        const next = new Set(current);
        for (const path of closedDocPaths) next.delete(path);
        return next;
      });
      setDocCloseConfirmPath((current) =>
        current && closedDocPaths.includes(current) ? null : current,
      );
    }

    for (const pageId of closable.map((id) => browserTabPageId(id))) {
      if (pageId) void browserCloseTab(pageId).catch(() => undefined);
    }

    const tree = splitStateRef.current;
    const base =
      leafCount(tree) > 1 || openTabIds(tree).some(isSurfaceTabId)
        ? tree
        : migrateFromFlat(openSessionIdsRef.current, currentSessionIdRef.current);
    const result = closeTabs(base, closable);
    commitSplit(result.state);
    if (result.needPlaceholderChat) {
      const closedProject = availableSessions.find((session) =>
        closable.includes(session.id),
      )?.projectId;
      if (closedProject === CHAT_PROJECT_ID || currentProjectIdRef.current === CHAT_PROJECT_ID) {
        void handleCreateChatSession();
      } else {
        void createSessionForProject(currentProject?.id ?? availableProjects[0]?.id ?? "");
      }
      return;
    }
    void pruneColdSessionMemory();
  };

  const projectOrderWriter = useRef<ReturnType<typeof createProjectOrderWriter<Project>>>();
  if (!projectOrderWriter.current) {
    projectOrderWriter.current = createProjectOrderWriter({
      save: reorderProjectsApi,
      read: async () => withoutGhostProjects(await listProjects(true)),
      restore: merge => setAvailableProjects(merge),
      failed: () => showToast({ text: t("shelfRead.orderSaveFailed"), tone: "error" }),
    });
  }

  const handleReorderProjects = useCallback(
    (fromProjectId: string, toProjectId: string, place: "before" | "after") => {
      setAvailableProjects((current) => {
        const from = current.findIndex((p) => p.id === fromProjectId);
        const to = current.findIndex((p) => p.id === toProjectId);
        if (from < 0 || to < 0) return current;
        // Desired index in the original list, then shift left if we remove an earlier item.
        let insertAt = place === "before" ? to : to + 1;
        if (from < insertAt) insertAt -= 1;
        if (insertAt === from) return current; // line sits on an edge that keeps order
        const next = [...current];
        const [item] = next.splice(from, 1);
        next.splice(insertAt, 0, item!);
        projectOrderWriter.current!(next.map((p) => p.id));
        return next;
      });
    },
    []
  );

  /**
   * Detach a dialog into its own OS window.
   * - Click ↗: create/show + focus, then drop the tab.
   * - Drag tear-off: ghost chip already followed; create WebView at cursor on drop.
   */
  const handleTabPopOut = async (session: Session, viaDrag = false) => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    // Flush before the detached SPA loads from disk, so tokens already in
    // this window are not missing for the gap until it claims ownership.
    const pending = persistableEventsForSession(
      shadowBySessionRef.current.get(session.id) ?? EMPTY_EVENTS,
      session.id,
    );
    if (pending.length > 0) {
      try { await persistRailsNow(session.id); }
      catch {
        showToast({ text: t("history.saveFailed"), tone: "error" });
        return;
      }
    }
    await sessionStatusWriter.flush(session.id);
    const ok = await openDetachedSessionWindow(session, { atCursor: viaDrag });
    if (!ok) return;
    // Detached SPA boots async — re-push live status/label so Interrupt matches
    // the main window even if list_sessions races or the shell was about:blank.
    const live = sessionsRef.current.find((s) => s.id === session.id) ?? session;
    void broadcastSessionPatch({
      sessionId: live.id,
      status: live.status,
      label: live.label,
    });
    // A second pulse after the secondary window has time to subscribe.
    window.setTimeout(() => {
      if (!ownsAcpSession(session.id)) return;
      const again = sessionsRef.current.find((s) => s.id === session.id) ?? live;
      void broadcastSessionPatch({
        sessionId: again.id,
        status: again.status,
        label: again.label,
      });
    }, 400);
    const tree = splitStateRef.current;
    if (!IS_DETACHED_WINDOW && leafCount(tree) > 1) {
      const result = popOutTab(tree, session.id);
      if (result.needPlaceholderChat) {
        commitSplit(result.state);
        if (session.projectId === CHAT_PROJECT_ID) {
          void handleCreateChatSession();
        } else {
          void createSessionForProject(
            session.projectId || currentProject?.id || availableProjects[0]?.id || "",
          );
        }
        return;
      }
      commitSplit(result.state);
      return;
    }
    const nextOpenIds = openSessionIds.filter((id) => id !== session.id);
    if (nextOpenIds.length === 0) {
      setOpenSessionIds([]);
      if (session.projectId === CHAT_PROJECT_ID) {
        void handleCreateChatSession();
      } else {
        void createSessionForProject(
          session.projectId || currentProject?.id || availableProjects[0]?.id || ""
        );
      }
      return;
    }
    setOpenSessionIds(nextOpenIds);
    if (session.id === currentSessionId) {
      const nextSession =
        availableSessions.find((s) => s.id === nextOpenIds[nextOpenIds.length - 1]) ??
        availableSessions.find((s) => nextOpenIds.includes(s.id));
      if (nextSession) openSession(nextSession);
    }
  };

  /**
   * Detached window: hand the dialog back to the main window.
   * - Click ⇥: ask main to re-adopt the tab.
   * - Drag over main + drop: same request (viaDrag).
   * Main re-adds the tab, focuses it, then hides this shell.
   */
  const handleMergeBack = async (session: Session, viaDrag = false) => {
    if (!isTauriRuntime() || !IS_DETACHED_WINDOW) return;
    void viaDrag;
    const events = persistableEventsForSession(
      shadowBySessionRef.current.get(session.id) ?? EMPTY_EVENTS,
      session.id,
    );
    if (events.length > 0) {
      try { await persistRailsNow(session.id); }
      catch {
        if (deliveryIssues.current(session.id)?.issue.kind !== "save-failed") {
          showToast({ text: t("history.saveFailed"), tone: "error" });
        }
        return;
      }
    }
    await requestMergeBack(session.id);
  };

  const retryDetachedClose = useLatestCallback((id: string) => {
    if (id !== DETACHED_SESSION_ID) return;
    const session = sessionsRef.current.find(row => row.id === id);
    if (session) void handleMergeBack(session);
  });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const active = IS_DETACHED_WINDOW
      ? listen<string>("marionette-retry-before-hide", event => {
          if (!disposed) retryDetachedClose(event.payload);
        })
      : listen<{ revision: number; sessions: string[] }>("marionette-unsaved-exit", event => {
          if (!disposed) setExitPrompt(event.payload);
        });
    return () => {
      disposed = true;
      void active.then(unlisten => unlisten());
    };
  }, [retryDetachedClose]);

  const shelfVisibleSessions = useMemo(
    () =>
      pendingDeleteIds.size === 0
        ? projectOnlySessions
        : projectOnlySessions.filter((session) => !pendingDeleteIds.has(session.id)),
    [projectOnlySessions, pendingDeleteIds],
  );
  const shelfVisibleChatSessions = useMemo(
    () =>
      pendingDeleteIds.size === 0
        ? chatSessions
        : chatSessions.filter((session) => !pendingDeleteIds.has(session.id)),
    [chatSessions, pendingDeleteIds],
  );
  const shelfVisibleMemoSessions = useMemo(
    () =>
      pendingDeleteIds.size === 0
        ? memoSessions
        : memoSessions.filter((session) => !pendingDeleteIds.has(session.id)),
    [memoSessions, pendingDeleteIds],
  );
  const shelfVisibleWorkerSessions = useMemo(
    () =>
      pendingDeleteIds.size === 0
        ? workerSessions
        : workerSessions.filter((session) => !pendingDeleteIds.has(session.id)),
    [workerSessions, pendingDeleteIds],
  );

  const applySessionRemoval = useLatestCallback((sessionId: string) => {
    const currentSessions = sessionsRef.current;
    const activeSessionId = currentSessionIdRef.current;
    const deletedSession = currentSessions.find((session) => session.id === sessionId);
    if (!deletedSession) return;
    const removal = planDeletedSessionTabs({
      deletedSessionId: sessionId,
      sessions: currentSessions,
      tasks: staffController.tasks,
      workspace: splitStateRef.current,
      openSessionIds: openSessionIdsRef.current,
      currentSessionId: activeSessionId,
      detached: IS_DETACHED_WINDOW,
    });
    // The storage command cascades to legacy @-delegate children in the same
    // store. Newer worker sessions are independent: close their tabs above,
    // but leave their stored conversations and running tasks alone.
    const deletedRows = currentSessions.filter(
      (session) =>
        session.id === sessionId ||
        (session.projectId === deletedSession.projectId && session.parentSessionId === sessionId),
    );
    const deletedIds = new Set(deletedRows.map((session) => session.id));
    for (const session of deletedRows) {
      if (session.id !== sessionId) void stopAcpSession(session.id).catch(() => undefined);
      dropPromptCardsForSession(promptCards, session.id);
      forgetQuestionAttachmentFollowUps(session.id);
      discardComposerDraft(session.id);
      removePromptHistory(session.id);
      void browserCloseTabsForSession(session.id).catch(() => 0);
      manuallyRenamedSessionIdsRef.current.delete(session.id);
      transcriptLoadedRef.current.delete(session.id);
      acpNeedsHistoryRef.current.delete(session.id);
      withdrawDeliveries(pendingSendsRef.current.get(session.id));
      sendQueues.forget(session.id);
      flushingSendRef.current.delete(session.id);
      const saveTimer = transcriptSaveTimers.current.get(session.id);
      if (saveTimer) {
        clearTimeout(saveTimer);
        transcriptSaveTimers.current.delete(session.id);
      }
    }
    startupCreatedChatsRef.current = startupCreatedChatsRef.current.filter(
      (session) => !deletedIds.has(session.id),
    );
    const remainingSessions = currentSessions.filter((session) => !deletedIds.has(session.id));
    sessionsRef.current = remainingSessions;
    setAvailableSessions(remainingSessions);
    dropSessionRails([...deletedIds]);
    deliveryIssues.forget(deletedIds);
    const closedHistory = lastClosedTabsRef.current.filter((id) => !removal.closedSessionIds.has(id));
    if (closedHistory.length !== lastClosedTabsRef.current.length) {
      lastClosedTabsRef.current = closedHistory;
      saveClosedTabs(closedHistory);
    }
    commitSplit(removal.workspace);
    if (!IS_DETACHED_WINDOW && tabIdsFromTree(removal.workspace).length === 0) {
      // The normal restore effect skips an empty current session. Persist this
      // empty state explicitly so a closed worker is not revived on restart.
      const tabs = openTabIds(removal.workspace);
      const activeId = findPane(removal.workspace, removal.workspace.focusedPaneId)?.activeTabId ?? "";
      const activePath = documentTabPath(activeId);
      const checkpointTree = partialWorkspace.current?.tabs.checkpoint(removal.workspace, detachedOwnedIdsRef.current) ?? removal.workspace;
      saveUiRestore({
        sessionId: "",
        projectId: deletedSession.projectId,
        openSessionIds: tabIdsFromTree(checkpointTree),
        splitLayout: serialize(checkpointTree),
        surface: {
          documents: docTabs,
          memoOpen: tabs.includes(MEMO_TAB_ID),
          active: activePath
            ? { kind: "document", path: activePath }
            : activeId === MEMO_TAB_ID
              ? { kind: "memo" }
              : null,
        },
      });
    }
    setSessionUsageById((current) => {
      if (![...deletedIds].some((id) => id in current)) return current;
      const next = { ...current };
      for (const id of deletedIds) delete next[id];
      return next;
    });
    const pruneRecord = <T,>(current: Record<string, T>): Record<string, T> => {
      let changed = false;
      for (const id of deletedIds) {
        if (id in current) {
          changed = true;
          break;
        }
      }
      if (!changed) return current;
      const next = { ...current };
      for (const id of deletedIds) delete next[id];
      return next;
    };
    setCapsById(pruneRecord);
    setSlashCommandsById(pruneRecord);
    setPlanBySessionId(pruneRecord);
    setComposerImageAttachmentsBySession(pruneRecord);
    setQuotePinsById(pruneRecord);
    setTeeHealthBySession(pruneRecord);
    setTeeRetryBySession(pruneRecord);
    setTeeNoticeDismissed(pruneRecord);
    setEventsTick(pruneRecord);
    for (const id of deletedIds) {
      delegateMetaRef.current.delete(id);
      acpSeqBySessionRef.current.delete(id);
      acpSeqSeedRef.current.delete(id);
      forgetTurn(turns, id);
      delete lastUsageRefreshAt.current[id];
    }
    if (removal.closedSessionIds.has(activeSessionId)) {
      const targetProjectId = deletedSession.projectId || currentProject?.id || "";
      const nextSession = remainingSessions.find((session) => session.id === removal.currentSessionId);
      currentSessionIdRef.current = nextSession?.id ?? "";
      setCurrentSessionId(nextSession?.id ?? "");
      setCurrentProjectId(nextSession?.projectId ?? targetProjectId);
      setActiveModelId(null);
      if (!nextSession) {
        setViewMode("clean");
        // A document/memo/browser can remain the selected tab. Only choose or
        // create another conversation when the entire workspace became empty.
        if (openTabIds(removal.workspace).length === 0) {
          const fallback = remainingSessions.find(
            (session) =>
              session.projectId === targetProjectId &&
              !removal.closedSessionIds.has(session.id) &&
              !isDelegatedWorkerSession(session),
          );
          if (fallback) openSession(fallback);
          else if (targetProjectId !== CHAT_PROJECT_ID) void createSessionForProject(targetProjectId);
        }
      }
    }
  });

  const removalRows = (session: Session) => sessionsRef.current.filter(
    s => s.id === session.id || (s.parentSessionId === session.id && s.projectId === session.projectId),
  );

  const canRemove = (rows: Session[]) => {
    for (const row of rows) {
      const { id } = row;
      const busy = maintenanceBlock(row);
      if (busy === "agents.detached") {
        showToast({ text: t("removal.active"), tone: "info" });
        return false;
      }
      if (row.status === "starting" || row.status === "running" || busy === "agents.blocked" ||
        preparingPromptsRef.current.has(id) || flushingSendRef.current.has(id) || sendQueues.hasDelivery(id)) {
        showToast({ text: t("removal.busy"), tone: "info" });
        return false;
      }
      if (editorFor(id).current || !checkpointComposerBeforeClose(id)) {
        showToast({ text: t("project.unfinished"), tone: "info" });
        return false;
      }
    }
    return true;
  };

  const commitSessionRemoval = async (id: string): Promise<void> => {
    const session = sessionsRef.current.find(s => s.id === id);
    if (!session) return;
    const rows = removalRows(session);
    if (!canRemove(rows)) return;
    const releases: (() => void)[] = [];
    try {
      for (const row of rows) {
        const finish = beginSessionTransition(row.id, { kind: "delete" });
        if (!finish) throw new Error(t("removal.retry"));
        releases.push(finish);
      }
      if (isTauriRuntime()) await Promise.all(rows.map(row => persistRailsNow(row.id)));
      await deleteSessionApi(session.projectId, id);
      // Recompute from the live split tree. A new tab may have opened while
      // waiting for the host, especially on a slow or unavailable drive.
      applySessionRemoval(id);
    } catch (error) {
      pushDebug({ source: "session.remove", sessionId: id, level: "error", summary: "Remove failed", detail: String(error) });
      throw error;
    } finally {
      releases.forEach(finish => finish());
    }
  };

  const deleteSession = (sessionId: string) => {
    const session = sessionsRef.current.find(row => row.id === sessionId);
    if (!session || pendingDeletesRef.current.has(sessionId) || !canRemove(removalRows(session))) return;
    scheduleRemoval(sessionId, session.label?.trim() || t("app.queuedSendFallback"));
  };

  const refreshChangedFiles = useCallback(async () => {
    if (!currentProjectId || currentProjectId === CHAT_PROJECT_ID) {
      setChangedFiles([]);
      setChangedFilesNote(null);
      setGitBranch(null);
      return;
    }
    try {
      const [files, branch] = await Promise.all([
        getChangedFiles(currentProjectId),
        getCurrentBranch(currentProjectId),
      ]);
      setChangedFiles(files);
      setChangedFilesNote(files.length === 0 ? "No local changes (or not a git repo)." : null);
      setGitBranch(branch);
    } catch (error) {
      setChangedFiles([]);
      setChangedFilesNote(error instanceof Error ? error.message : String(error));
      setGitBranch(null);
    }
  }, [currentProjectId]);

  useEffect(() => {
    void refreshChangedFiles();
    const timer = window.setInterval(() => {
      // 藏后台暂停 git 扫描（可见即恢复）——Changed Files 没人看时不必
      // 每 12s 起子进程跑 git。
      if (document.hidden) return;
      void refreshChangedFiles();
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [refreshChangedFiles]);

  /**
   * Scan timing: on project switch / add, and on demand — never at startup.
   * It is a handful of file reads, but the launch path stays untouched, and a
   * stale inventory would be worse than no inventory: the user installs a skill
   * in another tool and expects the panel to notice next time they look.
   */
  const {
    context: projectContext, scanning: projectContextScanning, failed: projectContextError,
    refresh: refreshProjectContext, toggle: handleToggleProjectContext,
  } = useProjectSharing(selectedProjectId === CHAT_PROJECT_ID ? "" : selectedProjectId, sharingVisible && !rightCollapsed);

  // Project todos — load when project changes.
  useEffect(() => {
    if (!currentProjectId || currentProjectId === CHAT_PROJECT_ID) {
      setTodoItems([]);
      return;
    }
    let cancelled = false;
    void listTodos(currentProjectId).then((items) => {
      if (!cancelled) setTodoItems(items);
    });
    return () => {
      cancelled = true;
    };
  }, [currentProjectId]);

  const handleTodosChange = useCallback(
    (items: TodoItem[]) => {
      setTodoItems(items);
      if (!currentProjectId || currentProjectId === CHAT_PROJECT_ID) return;
      void saveTodos(currentProjectId, items).catch((error) => {
        pushDebug({
          sessionId: currentSessionIdRef.current || "",
          level: "warn",
          source: "todos",
          summary: "save todos failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
    },
    [currentProjectId, pushDebug],
  );

  const prefillComposer = useCallback((text: string) => {
    requestPrefill({ sessionId: currentSessionIdRef.current, text });
  }, [requestPrefill]);

  // Spec-card action buttons (```spec fences, SpecCard.tsx) only dispatch this
  // event; routing the prompt into the composer happens here. Prefill, never
  // auto-send — the user stays in control of what goes to the agent.
  useEffect(() => {
    const onSpecAction = (event: Event) => {
      const prompt = (event as CustomEvent<string>).detail;
      if (typeof prompt !== "string" || !prompt.trim()) return;
      // Window-level actions are intentionally untargeted (legacy shortcuts).
      // A button in a split pane always belongs to its own conversation.
      if (event.target === window) return prefillComposer(prompt);
      if (!(event.target instanceof Element)) return;
      const id = event.target.closest<HTMLElement>("[data-spec-session]")?.dataset.specSession;
      const origin = id && sessionsRef.current.find(row => row.id === id);
      if (!origin) return;
      const canvas = !!event.target.closest("[data-spec-canvas]");
      requestPrefill({ sessionId: origin.id, text: prompt, pending: canvas,
        notice: canvas ? t("canvas.destination", { name: origin.label || t("app.queuedSendFallback") }) : undefined });
    };
    window.addEventListener(SPEC_ACTION_EVENT, onSpecAction);
    return () => window.removeEventListener(SPEC_ACTION_EVENT, onSpecAction);
  }, [prefillComposer, requestPrefill, t]);

  const handleAbsorbPlan = useCallback(() => {
    const sid = currentSessionIdRef.current;
    const plan = sid ? planBySessionId[sid] : undefined;
    if (!plan?.length) return;
    handleTodosChange(absorbPlanIntoTodos(todoItems, plan, sid));
  }, [planBySessionId, todoItems, handleTodosChange]);

  const handlePrepareAiTodoMerge = useCallback(() => {
    const sid = currentSessionIdRef.current;
    const plan = sid ? planBySessionId[sid] : undefined;
    if (plan && plan.length > 0) {
      return previewMergeFromAi(todoItems, planToProposed(plan));
    }
    // Prefer fenced block from last assistant message in this session.
    const events = sid
      ? (shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS)
      : EMPTY_EVENTS;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.type !== "assistant_message") continue;
      const proposed = parseMarionetteTodoFence(e.text);
      if (proposed) return previewMergeFromAi(todoItems, proposed);
      break;
    }
    return null;
  }, [planBySessionId, todoItems]);

  const handleOpenDiff = useCallback(
    async (path: string) => {
      if (!currentProjectId || currentProjectId === CHAT_PROJECT_ID) return;
      // The main window uses the diff pseudo-tab; detached windows keep the dialog.
      if (!IS_DETACHED_WINDOW) {
        openDiffTab(path);
        return;
      }
      const text = await getFileDiff(currentProjectId, path);
      setDiffPreview({ path, text: text || "(empty diff)" });
    },
    [currentProjectId, openDiffTab]
  );

  const handleAgentChange = async (agentId: string, sessionId?: string) => {
    const sid = sessionId ?? currentSessionId;
    const target = sessionsRef.current.find((s) => s.id === sid);
    if (!sid || sid.startsWith("session-empty-")) {
      await openPlaceholder(sid || displaySession.id, agentId);
      return;
    }
    if (!target || target.agentId === agentId) return;
    const agent = availableAgents.find(item => item.id === agentId);
    if (!agent?.enabled || !canSelectAgent(agentId)) return;
    if (preparingPromptsRef.current.has(sid) || pendingSendsRef.current.get(sid)?.length || flushingSendRef.current.has(sid)) {
      showToast({ text: t("switch.busy"), tone: "info" });
      return;
    }
    const finish = beginSessionTransition(sid, { kind: "agent", label: agent.label });
    if (!finish) return;
    try {
      await replaceSessionAgent(target, agentId);
    } catch (error) {
      pushDebug({ sessionId: sid, source: "session", level: "warn", summary: "Agent switch failed",
        detail: error instanceof Error ? error.message : String(error) });
      showToast({ text: t("switch.failed", { agent: agent.label }), tone: "error" });
    } finally {
      finish();
    }
  };

  const replaceSessionAgent = async (target: Session, agentId: string) => {
    const sid = target.id;
    // HARD RULE: session.agentId is the only source of truth for which agent
    // owns this dialog. Persist it so reopening the tab cannot show OpenCode
    // while still listing Claude models.
    const sourceAgentId = target.agentId;

    // Mid-turn switch: cancel the open prompt first so the old process does
    // not keep running after we tear it down (and so turn/complete frees UI).
    const midTurn =
      target.status === "running" || target.status === "starting";
    if (midTurn) {
      try {
        await cancelAcpSession(sid);
      } catch {
        // stop below still kills the process
      }
      setSessionStatusById(sid, "waiting");
    }

    // Seal the previous agent's last Reply so the next harness's tools / CoT
    // stream cannot demote it to Thinking (same dialog, shared transcript).
    updateSessionEvents(
      sid,
      (current) => sealOpenAssistantReplies(current, sid),
      { publish: true },
    );

    // Flush transcript so handoff can read the latest Clean history.
    try {
      await persistRailsNow(sid);
    } catch {
      throw new Error(t("history.saveFailed"));
    }

    // Drain the old connection before publishing the new binding. The editor
    // remount can warm immediately, and must never see the previous process.
    const warming = acpBootstrapRef.current.get(sid);
    await stopAcpSession(sid);
    if (warming) await warming.catch(() => null);
    setSessionStatusById(sid, "exited");
    if (!sessionsRef.current.some(s => s.id === sid && s.agentId === sourceAgentId)) return;
    // Do not publish the new owner until the old transcript is readable
    // and the handoff has been saved. Null is reserved for a fresh dialog.
    const handoff = await generateHandoff({
      projectId: target.projectId,
      sessionId: sid,
      targetAgentId: agentId,
      sourceAgentId,
    });
    if (!sessionsRef.current.some(s => s.id === sid && s.agentId === sourceAgentId)) return;
    await updateSessionAgent(sid, agentId);
    if (handoff) {
      setLastHandoff({ ...handoff, sessionId: sid });
      // Never prefill the composer: the notes ride along with the next message
      // the user actually sends (see pendingHandoffPrompt in handleSend).
      updateSessionEvents(sid, (current) => [
        ...sealOpenAssistantReplies(current, sid),
        {
          type: "handoff_prepared" as const,
          sessionId: sid,
          sourceAgentId,
          sourceAgentLabel: agentsRef.current.find(a => a.id === sourceAgentId)?.label,
          targetAgentId: agentId,
          targetAgentLabel: agentsRef.current.find(a => a.id === agentId)?.label,
          handoffPath: handoff.handoffPath,
          prompt: handoff.prompt,
          createdAt: new Date().toISOString(),
        },
      ], { publish: true });
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "handoff",
        summary: `handoff → ${agentId}`,
        detail: handoff.handoffPath,
      });
    } else {
      setLastHandoff(null);
    }

    clearAgentRuntime(sid);
    rebindAgent(sid, agentId);
  };

  const clearAgentRuntime = (sid: string) => {
    if (currentSessionIdRef.current === sid) {
      setActiveModelId(null);
      lastProviderProbeKey.current = "";
    }
    forgetCapabilities(sid);
    // Pending cards belonged to the old process — do not answer them after switch.
    dropPromptCardsForSession(promptCards, sid);
    updateSessionEvents(
      sid,
      (current) => expirePendingPrompts(current, sid, "interrupted"),
      { publish: true },
    );
    // Keep Clean history for this dialog; only the agent process is replaced.
    setSessionUsageById((current) => ({ ...current, [sid]: emptySessionUsage() }));
    acpBootstrapRef.current.delete(sid);
    // The old process may have armed a post-turn continuation. Switching
    // agents replaces that lifecycle; never let its quiet timer revive the
    // previous agent after the new one is selected.
    disarmAgentReentry(sid);
    delete turns.endedAt[sid];
    if (currentSessionIdRef.current === sid) setViewMode("clean");
  };

  const rebindAgent = (sid: string, agentId: string) => {
    // New agent, new catalog — but seed it with that agent's last-used chips so
    // switching agents does not snap back to the harness default.
    const agentDefaults = getLastUsedDefaults(agentId);
    const rebind = (s: Session): Session => s.id === sid ? {
      ...s, agentId, status: "exited", processId: null,
      preferredModel: agentDefaults?.modelId ?? null,
      preferredMode: agentDefaults?.modeId ?? null,
      preferredEffort: agentDefaults?.effort ?? null,
      preferredEffortId: agentDefaults?.effortId ?? null,
      preferredSpeed: null,
      preferredAlwaysApprove: null,
    } : s;
    sessionsRef.current = sessionsRef.current.map(rebind);
    setAvailableSessions(current => current.map(rebind));
    if (currentSessionIdRef.current === sid) setComposerAutoFocus(true);
  };

  const handleSessionStatusChange = useCallback((status: Session["status"]) => {
    if (!currentSessionId) return;
    setSessionStatusById(currentSessionId, status);
  }, [currentSessionId, setSessionStatusById]);

  /**
   * Replace a wedged ACP process and make the next prompt carry the transcript.
   * Same dance as the path-grant restart below: a live agent cannot pick up new
   * state, so `session/new` is the only way back.
   */
  const restartAcpProcess = useCallback(async (sid: string, reason: "interrupt" | "edit" | "configuration" = "interrupt") => {
    if (reason === "configuration") await stopAcpSession(sid, { idleOnly: true });
    else if (reason === "edit") await stopAcpSession(sid);
    else await stopAcpSession(sid).catch(() => undefined);
    disarmCancelWatchdog(sid);
    turns.cancelIgnored.delete(sid);
    acpBootstrapRef.current.delete(sid);
    forgetCapabilities(sid);
    setSessionStatusById(sid, "exited");
    acpNeedsHistoryRef.current.add(sid);
    pushDebug({
      sessionId: sid, level: "info", source: reason,
      summary: reason === "configuration" ? "released idle agent for configuration change" :
        reason === "edit" ? "restarting for edited history" : "replaced wedged ACP process",
    });
  }, [disarmCancelWatchdog, pushDebug, setSessionStatusById]);

  const maintenanceBlock = useLatestCallback((s: Session): ReleaseBlock | undefined => {
    if (!ownsAcpSession(s.id)) return "agents.detached";
    const signals = sessionPresentationSignals(s.id);
    if (signals?.scheduledSend || pendingSendsRef.current.get(s.id)?.length) return "agents.queued";
    if (s.status === "running" || s.status === "starting" || signals?.approvalPending ||
        signals?.questionPending || signals?.activeBackgroundWork || needsYouIdsRef.current.includes(s.id) ||
        preparingPromptsRef.current.has(s.id) || flushingSendRef.current.has(s.id) ||
        reloadingSessionsRef.current.has(s.id) || acpBootstrapRef.current.has(s.id) ||
        sessionTransition(s.id) || [...delegateMetaRef.current.values()].some(meta => !meta.finished && meta.parentId === s.id)) {
      return "agents.blocked";
    }
  });
  const { maintenance: agentMaintenance, refresh: refreshAgentConnections, beforeSend: applyAgentChanges } =
    useAgentMaintenance({
      sessions: () => sessionsRef.current,
      current: () => currentSessionIdRef.current,
      block: maintenanceBlock,
      agents: availableAgents,
      viewing: settingsSection === "agent-management",
      setAgents: setAvailableAgents,
      stopIdle: id => restartAcpProcess(id, "configuration"),
      connect: ensureAcpReady,
    });

  /**
   * Re-negotiate the agent connection so newly-reachable MCP servers attach.
   *
   * MCP servers are handed to the agent exactly once, in `session/new`. One that
   * was not listening at that moment — Unity or UE started after Marionette — is
   * recorded as unavailable for the life of that session and never retried, so
   * rescanning the inventory changes nothing on its own: it takes a fresh
   * `session/new`. Conversation context survives, because the replacement
   * session gets the local transcript replayed with the next message.
   */
  const handleReconnectAgent = useCallback(async (sid: string) => {
    if (!sid || reconnectingRef.current.has(sid)) return;
    const session = sessionsRef.current.find((s) => s.id === sid);
    const agent = agentsRef.current.find((a) => a.id === session?.agentId);
    if (!session || agent?.transport !== "acp") return;

    reconnectingRef.current.add(sid);
    setReconnecting(new Set(reconnectingRef.current));
    try {
      await refreshProjectContext(session.projectId);
      const live = sessionsRef.current.find(s => s.id === sid);
      if (!live || live.agentId !== agent.id || live.projectId !== session.projectId) return;
      const reason = maintenanceBlock(live);
      if (reason) {
        showToast({ text: t(reason, { name: live.label }), tone: "info" });
        return;
      }
      await restartAcpProcess(sid, "configuration");
      if (!await ensureAcpReady(sid)) throw new Error(t("agents.reconnectFailed"));
      updateSessionEvents(sid, current => [
        ...current,
        sessionNoticeEvent(sid, { severity: "info", title: t("agents.reconnected"), description: t("agents.replayed") }),
      ], { publish: true });
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "context",
        summary: "reconnected agent to pick up MCP servers",
      });
    } catch (error) {
      showToast({ text: t(String(error).includes("project_session_busy") ? "agents.blocked" : "agents.reconnectFailed"), tone: "error" });
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "context",
        summary: "reconnect failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      reconnectingRef.current.delete(sid);
      setReconnecting(new Set(reconnectingRef.current));
    }
  }, [ensureAcpReady, maintenanceBlock, pushDebug, refreshProjectContext, restartAcpProcess, t]);

  /**
   * Replace the agent process after provider keys were edited, so it re-reads
   * OpenCode's `auth.json`.
   *
   * A key saved from the composer dialog is invisible to a running agent:
   * OpenCode loads auth.json once at startup, so the live session keeps
   * reporting the model list it negotiated before the key existed — the model
   * selector stays empty and the user is back where they started. Same
   * constraint as `handleReconnectAgent` above: only a fresh `session/new`
   * picks up new state.
   */
  const handleProviderKeysChanged = useCallback(async (sid: string) => {
    if (!sid || sid.startsWith("session-empty-")) return;
    const session = sessionsRef.current.find((s) => s.id === sid);
    const agent = agentsRef.current.find((a) => a.id === session?.agentId);
    if (agent?.transport !== "acp") return;
    try {
      await refreshAgentConnections(agent.id, sid);
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "session",
        summary: "scheduled agent refresh for provider key",
      });
    } catch (error) {
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "session",
        summary: "restart after provider key change failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }, [pushDebug, refreshAgentConnections]);

  const handleAgentSignIn = useCallback(
    async (agentId: string) => {
      const spec = agentAuthSpec(agentId);
      if (!spec?.login) return;
      setSignInBusy(true);
      pushDebug({
        level: "info",
        source: "auth",
        summary: `start ${agentId} login`,
      });
      const baseline = await probeAgentAuth(agentId, modelIdForAgentProbe(agentId));
      const result = await startAgentLogin(agentId);
      if (!result?.started) {
        setSignInBusy(false);
        setAuthHintFor(
          agentId,
          result?.message ||
            t("app.loginLaunchFailed", { cmd: spec.loginCommand })
        );
        return;
      }
      setAuthHintFor(
        agentId,
        result.message || t("app.loginPendingHint")
      );
      if (authPollRef.current) {
        clearInterval(authPollRef.current);
        authPollRef.current = null;
      }
      let ticks = 0;
      let inFlight = false;
      let settled = false;
      const loginSucceeded = (probe: { status: string; stamp?: number }) => {
        const becameIn =
          probe.status === "logged_in" && baseline?.status !== "logged_in";
        const stampChanged =
          probe.stamp != null && probe.stamp !== baseline?.stamp;
        return becameIn || stampChanged;
      };
      const finish = async (reconnect: boolean) => {
        if (settled) return;
        settled = true;
        if (authPollRef.current) {
          clearInterval(authPollRef.current);
          authPollRef.current = null;
        }
        if (reconnect) {
          try {
            await refreshAgentConnections(agentId);
          } catch (error) {
            pushDebug({
              level: "warn",
              source: "auth",
              summary: `reconnect after ${agentId} login failed`,
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        }
        await refreshAgentAuth(agentId);
        setSignInBusy(false);
      };
      const tick = () => {
        if (inFlight || settled) return;
        inFlight = true;
        void (async () => {
          try {
            const probe = await probeAgentAuth(
              agentId,
              modelIdForAgentProbe(agentId)
            );
            if (settled) return;
            if (!probe) {
              if (ticks >= 40) await finish(false);
              return;
            }
            if (loginSucceeded(probe)) {
              await finish(true);
              return;
            }
            if (ticks >= 40) {
              await finish(probe.status === "logged_in");
            }
          } finally {
            inFlight = false;
          }
        })();
      };
      tick();
      authPollRef.current = setInterval(() => {
        ticks += 1;
        tick();
      }, 3000);
    },
    [
      modelIdForAgentProbe,
      pushDebug,
      refreshAgentConnections,
      refreshAgentAuth,
      setAuthHintFor,
    ]
  );

  /**
   * Persist the proxy config, then restart the live agent so the new env vars
   * (HTTPS_PROXY / NO_PROXY) actually apply to its next spawned processes.
   */
  const handleSaveProxy = useCallback(
    async (config: ProxyConfig) => {
      // Nothing changed: keep the live agent untouched (no pointless reconnect).
      const sameAsCurrent =
        config.enabled === (proxyConfig?.enabled ?? false) &&
        config.url.trim() === (proxyConfig?.url ?? "").trim();
      if (sameAsCurrent) return;
      await setProxyConfig(config);
      setProxyConfigState(config);
      const sid = currentSessionIdRef.current;
      if (!sid || sid.startsWith("session-empty-")) return;
      const session = sessionsRef.current.find((s) => s.id === sid);
      const agent = agentsRef.current.find((a) => a.id === session?.agentId);
      if (agent?.transport !== "acp") return;
      try {
        await refreshAgentConnections(agent.id, sid);
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "session",
          summary: config.enabled ? "proxy enabled" : "proxy disabled",
        });
      } catch (error) {
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "session",
          summary: "restart after proxy change failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [proxyConfig, pushDebug, refreshAgentConnections]
  );

  /** Verify the proxy path by round-tripping to OpenAI's API. */
  const handleTestProxy = useCallback(
    async (url: string): Promise<ProxyTestResult | null> => {
      try {
        return await testProxy(url);
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
          latencyMs: null,
        };
      }
    },
    []
  );

  /**
   * A locally synthesized turn/complete is not an acknowledgement. Arm
   * before invoking cancel so a real prompt reply cannot beat the timer.
   */
  const armCancelWatchdog = useCallback((sid: string) => {
    disarmCancelWatchdog(sid);
    const timer = setTimeout(() => {
      if (turns.cancelWatchdogs.get(sid) !== timer) return;
      turns.cancelWatchdogs.delete(sid);
      turns.cancelIgnored.add(sid);
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "interrupt",
        summary: "cancel unacknowledged — agent silent, will restart on next send",
      });
      updateSessionEvents(sid, (current) => [
        ...current,
        sessionNoticeEvent(sid, {
          severity: "warning", title: t("stop.noReply"), description: t("stop.restart"),
        }),
      ], { publish: true });
    }, CANCEL_ACK_GRACE_MS);
    turns.cancelWatchdogs.set(sid, timer);
  }, [disarmCancelWatchdog, pushDebug, t, turns]);

  /**
   * Stop the live turn. `announce` paints the Interrupted card (Stop / Esc×2).
   * Mid-turn follow-up sends pass `{ announce: false }` so the user's next
   * You card is the continuation, not a system notice.
   *
   * Seal + suppress *before* `session/cancel`: cancel emits `turn/complete`
   * immediately, which may drain a queued follow-up before this function
   * returns — an unsealed Reply would then absorb the next turn's stream.
   */
  const cancelLiveTurn = useCallback(
    async (sid: string, opts?: { announce?: boolean }) => {
      const announce = opts?.announce === true;
      const session = sessionsRef.current.find((s) => s.id === sid);
      const midTurn = session?.status === "running";
      let failed = false;
      // Stop before the model answered: pull the unanswered You card back
      // into the composer so the user can edit and resend it. A queued
      // follow-up means the cancel is a barge-in, not a stop — leave it.
      const currentEvents =
        shadowBySessionRef.current.get(sid) ??
        eventsBySessionRef.current.get(sid) ??
        EMPTY_EVENTS;
      const pendingCount = sendQueues.first(sid) ? 1 : 0;
      const candidate = announce && midTurn && pendingCount === 0 ? reclaimablePrompt(currentEvents) : null;
      const reclaim = candidate && returnSubmittedDraft(sid, candidate) ? candidate : null;

      turns.streamSuppressed.add(sid);
      updateSessionEvents(sid, (current) => {
        const sealed = sealOpenAssistantReplies(markOpenTools(current, sid, "cancelled"), sid);
        return reclaim ? removeReclaimedPrompt(sealed, reclaim) : sealed;
      }, { publish: true });
      if (reclaim) {
        void flushSessionTranscript(sid);
        showToast({ text: t("app.promptReturned"), duration: 3000 });
      }

      if (midTurn && announce) armCancelWatchdog(sid);
      try {
        if (!(await cancelAcpSession(sid))) {
          disarmCancelWatchdog(sid);
          turns.streamSuppressed.delete(sid);
        }
      } catch (error) {
        disarmCancelWatchdog(sid);
        if (midTurn) turns.cancelIgnored.add(sid);
        failed = true;
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "interrupt",
          summary: "cancel failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }

      setSessionStatusById(sid, "waiting");
      touchActivity(sid);
      if (announce && (!reclaim || failed)) {
        updateSessionEvents(sid, (current) => [
          ...current,
          sessionNoticeEvent(sid, {
            severity: failed ? "warning" : "info",
            localAction: failed ? undefined : "stop",
            title: t(failed ? "stop.noReply" : "stop.requested"),
            description: t(failed ? "stop.restart" : candidate ? "stop.preserved" : "stop.continue"),
          }),
        ], { publish: true });
      }
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "interrupt",
        summary: reclaim
          ? "ACP cancel (prompt reclaimed to composer)"
          : announce
            ? "ACP cancel (interrupt)"
            : "ACP cancel (mid-turn follow-up)",
      });
      queueMicrotask(() => drainQueuedSendRef.current(sid));
    },
    [armCancelWatchdog, disarmCancelWatchdog, pushDebug, setSessionStatusById, touchActivity, flushSessionTranscript, t, turns],
  );

  const handleInterrupt = useCallback(async () => {
    if (!currentSessionId) return;
    const session = sessionsRef.current.find((s) => s.id === currentSessionId);
    const agent =
      agentsRef.current.find((a) => a.id === session?.agentId) ??
      agentsRef.current[0];
    if (!agent) return;
    await cancelLiveTurn(currentSessionId, { announce: true });
  }, [cancelLiveTurn, currentSessionId]);

  // P2-UX-3: double Esc → interrupt (after closing overlays).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || settingsActive.current) {
        lastEscAtRef.current = 0;
        return;
      }
      // 经 ref 读最新提示卡状态：监听器挂一次，不再随提示出现/消失反复卸载重挂。
      const {
        permissionPrompt,
        askPrompt,
        planApproval,
        diffPreview,
        projectDialogOpen,
        projectAdding,
      } = escPromptRef.current;

      // Layered dismiss first — single Esc should not interrupt.
      if (permissionPrompt) {
        // The focused dialog owns Escape. A global handler must never choose
        // a provider's last option as a fallback.
        lastEscAtRef.current = 0;
        return;
      }
      // Escape belongs to the focused conversation only. Guard key repeat so
      // a held Escape cannot cascade through consecutive requests.
      if ((askPrompt || planApproval) && !diffPreview && !projectDialogOpen) {
        lastEscAtRef.current = 0;
        const target = event.target;
        // Escape while editing a reply or another field is local to that
        // editor. Never turn dismissal of a menu into a skipped question.
        if (event.repeat || document.querySelector('[aria-modal="true"]') ||
            (target instanceof HTMLElement && (target.isContentEditable ||
              target.matches("input, textarea, select") ||
              target.closest('[role="menu"], [role="listbox"]')))) return;
        if (askPrompt) void handleAskDecline(askPrompt);
        else if (planApproval?.permissionOptions) {
          const reject = oneTimeRefusal(planApproval.permissionOptions);
          if (reject) void handlePlanPermissionChoose(planApproval, reject.optionId);
        } else if (planApproval) {
          void handlePlanApproval(planApproval, "abandon").catch(() => undefined);
        }
        return;
      }
      if (diffPreview) {
        setDiffPreview(null);
        lastEscAtRef.current = 0;
        return;
      }
      if (projectDialogOpen) {
        if (!projectAdding) setProjectDialogOpen(false);
        lastEscAtRef.current = 0;
        return;
      }

      const now = Date.now();
      if (now - lastEscAtRef.current <= 400) {
        lastEscAtRef.current = 0;
        event.preventDefault();
        void handleInterrupt();
      } else {
        lastEscAtRef.current = now;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleInterrupt,
    handlePermissionChoose,
    handleAskDecline,
    handlePlanApproval,
    handlePlanPermissionChoose,
  ]);

  // Ctrl/Cmd+K toggles the palette; Ctrl/Cmd+1..9 jumps to a tab; Ctrl/Cmd+Shift+T
  // reopens the last closed one; 2026-10-31 补浏览器常用键：Ctrl+W 关当前标签
  // （收纳盒伪标签同样关）、Ctrl+T 新对话、Ctrl(+Shift)+Tab 循环切换标签。
  // 撕窗实例不参与（标签逻辑属于主窗口）。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (settingsActive.current || event.defaultPrevented || !(event.ctrlKey || event.metaKey || event.altKey)) return;
      if (chordMatchesEvent(effectiveChord("palette"), event) && !IS_DETACHED_WINDOW) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (chordMatchesEvent(effectiveChord("settings"), event) && !IS_DETACHED_WINDOW) {
        event.preventDefault();
        navigateSettings("general");
        return;
      }
      // Session / message navigation: next/prev conversation that needs you,
      // walk user prompts, or open the jump-to-message picker.
      const nextNeeds = chordMatchesEvent(effectiveChord("nextNeedsYou"), event);
      const prevNeeds = chordMatchesEvent(effectiveChord("prevNeedsYou"), event);
      if (nextNeeds || prevNeeds) {
        event.preventDefault();
        const ordered = needsYouOrder(
          sessionsRef.current.map((s) => ({
            id: s.id,
            status: s.status,
            needsYou: needsYouIdsRef.current.includes(s.id),
          })),
        );
        const nextId = nextNeedsYouId(ordered, currentSessionIdRef.current, nextNeeds ? 1 : -1);
        if (!nextId) {
          showToast({ text: t("nav.noNeedsYou"), duration: 2200 });
          return;
        }
        const row = sessionsRef.current.find((s) => s.id === nextId);
        if (row) openSessionRef.current(row);
        return;
      }
      const nextPrompt = chordMatchesEvent(effectiveChord("nextPrompt"), event);
      const prevPrompt = chordMatchesEvent(effectiveChord("prevPrompt"), event);
      if (nextPrompt || prevPrompt) {
        const sid = currentSessionIdRef.current;
        if (!sid) return;
        event.preventDefault();
        window.dispatchEvent(
          new CustomEvent("marionette-transcript-nav", {
            detail: { sessionId: sid, action: nextPrompt ? "nextPrompt" : "prevPrompt" },
          }),
        );
        return;
      }
      if (chordMatchesEvent(effectiveChord("jumpMessage"), event)) {
        const sid = currentSessionIdRef.current;
        if (!sid) return;
        event.preventDefault();
        window.dispatchEvent(
          new CustomEvent("marionette-transcript-nav", {
            detail: { sessionId: sid, action: "jump" },
          }),
        );
        return;
      }
      // Ctrl+W：关当前标签。整页接管（圆桌/用量/改动）优先；否则关聚焦窗格
      // 的活动标签（surface 或会话，2026-11-18 起同一棵树）。
      if (chordMatchesEvent(effectiveChord("closeTab"), event) && !IS_DETACHED_WINDOW) {
        if (usageActive) {
          event.preventDefault();
          setUsageOpen(false);
          setUsageActive(false);
          return;
        }
        if (diffTabActive) {
          event.preventDefault();
          setDiffTabOpen(false);
          setDiffTabActive(false);
          return;
        }
        if (councilActive) {
          event.preventDefault();
          setCouncilOpen(false);
          setCouncilActive(false);
          return;
        }
        const tree = splitStateRef.current;
        const focusedPane = findPane(tree, tree.focusedPaneId);
        const activeTab = focusedPane?.activeTabId ?? "";
        if (activeTab && isSurfaceTabId(activeTab)) {
          event.preventDefault();
          const pageId = browserTabPageId(activeTab);
          if (pageId) {
            closeBrowserPage(pageId);
          } else if (focusedActiveTabKind === "document" && activeDocPath) {
            closeDocTab(activeDocPath);
          } else {
            closeMemoSurface();
          }
          return;
        }
        if (currentSessionId) {
          event.preventDefault();
          closeSessionTab(currentSessionId);
        }
        return;
      }
      // Ctrl+T：新对话（浏览器「新标签」的直觉位）。
      if (chordMatchesEvent(effectiveChord("newChat"), event) && !IS_DETACHED_WINDOW) {
        event.preventDefault();
        void handleCreateChatSession();
        return;
      }
      // A scoped strip groups and orders its buttons separately from the
      // durable pane tree. Keyboard shortcuts follow exactly that visual order.
      const visibleTabs = (paneTabs: readonly string[]) => {
        const all = paneTabs.length ? paneTabs : openSessionIds;
        const strip = document.querySelector(".workspace-titlebar:has(.project-tab-filter) .editor-tabs__tablist");
        if (!strip) return all;
        const allowed = new Set(all);
        return Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]'))
          .map(tab => tab.dataset.tabId!).filter(id => allowed.has(id));
      };
      // Ctrl(+Shift)+Tab：在聚焦窗格的标签序列里循环（会话与 surface 混排）。
      if (chordMatchesEvent(effectiveChord("nextTab"), event) && !IS_DETACHED_WINDOW) {
        const tree = splitStateRef.current;
        const paneTabs = findPane(tree, tree.focusedPaneId)?.tabIds ?? [];
        const tabIds = visibleTabs(paneTabs);
        if (tabIds.length < 2) return;
        const current = findPane(tree, tree.focusedPaneId)?.activeTabId ?? currentSessionId ?? "";
        const idx = Math.max(0, tabIds.indexOf(current));
        const nextId = tabIds[(idx + 1) % tabIds.length];
        if (!nextId) return;
        event.preventDefault();
        selectTabById(tree.focusedPaneId, nextId);
        return;
      }
      if (chordMatchesEvent(effectiveChord("prevTab"), event) && !IS_DETACHED_WINDOW) {
        const tree = splitStateRef.current;
        const paneTabs = findPane(tree, tree.focusedPaneId)?.tabIds ?? [];
        const tabIds = visibleTabs(paneTabs);
        if (tabIds.length < 2) return;
        const current = findPane(tree, tree.focusedPaneId)?.activeTabId ?? currentSessionId ?? "";
        const idx = Math.max(0, tabIds.indexOf(current));
        const nextId = tabIds[(idx - 1 + tabIds.length) % tabIds.length];
        if (!nextId) return;
        event.preventDefault();
        selectTabById(tree.focusedPaneId, nextId);
        return;
      }
      if (event.key >= "1" && event.key <= "9" && !event.shiftKey && !event.altKey) {
        const idx = Number(event.key) - 1;
        const tree = splitStateRef.current;
        const paneTabs = findPane(tree, tree.focusedPaneId)?.tabIds ?? [];
        const tabIds = visibleTabs(paneTabs);
        const nextId = tabIds[idx];
        if (!nextId) return;
        event.preventDefault();
        selectTabById(tree.focusedPaneId, nextId);
        return;
      }
      if (chordMatchesEvent(effectiveChord("reopenTab"), event)) {
        const id = lastClosedTabsRef.current[0];
        if (!id) return;
        const session = availableSessions.find((s) => s.id === id);
        if (!session) return;
        event.preventDefault();
        lastClosedTabsRef.current = lastClosedTabsRef.current.slice(1);
        saveClosedTabs(lastClosedTabsRef.current);
        openSession(session);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    availableSessions,
    openSessionIds,
    currentSessionId,
    councilActive,
    focusedActiveTabKind,
    activeDocPath,
    closeBrowserPage,
    closeDocTab,
    closeMemoSurface,
    closeSessionTab,
    handleCreateChatSession,
    diffTabActive,
    usageActive,
    selectTabById,
    settingsActive,
    navigateSettings,
    t,
  ]);

  const confirmMessagePaths = async (
    sid: string, projectId: string, composed: string, droppedPaths: string[],
  ) => {
    // Images are inlined as ACP content blocks. Only explicit file paths and
    // links in the prompt require a project grant. Chat has no project scope.
    if (projectId === CHAT_PROJECT_ID) return true;
    const candidates = [...new Set([
      ...droppedPaths,
      ...findLinkTargets(composed).filter(target => target.kind === "path").map(target => target.raw),
    ])];
    if (!candidates.length) return true;
    let outside: OutsidePath[];
    try {
      outside = await checkOutsideProjectPaths(projectId, candidates);
    } catch {
      showToast({ text: t("perm.checkFailed"), tone: "error" });
      return false;
    }
    if (!outside.length) return true;
    if (grantingRef.current) return false;
    grantingRef.current = true;
    try {
      return await new Promise<boolean>(finish => {
        setPathGrantPrompt({ paths: outside, projectId, sessionId: sid, finish });
      });
    } finally {
      grantingRef.current = false;
    }
  };

  // Resolve against the pane which owns the card. The focused tab may change
  // while a grant dialog, transcript read or Agent restart is in progress.
  const handleEditResend = async (
    sid: string, anchor: UserMessageAnchor, newText: string, keepLegacyHint: boolean,
  ): Promise<boolean> => {
    const blocked = () => {
      const s = sessionsRef.current.find(item => item.id === sid);
      return !s || s.status === "running" || preparingPromptsRef.current.has(sid) ||
        flushingSendRef.current.has(sid) || !!pendingSendsRef.current.get(sid)?.length ||
        reloadingSessionsRef.current.has(sid) || needsYouIdsRef.current.includes(sid);
    };
    const refuse = (key: "edit.busy" | "edit.stale" | "edit.history" | "edit.failed") => {
      showToast({ text: t(key), tone: key === "edit.busy" ? "info" : "error" });
      return false;
    };
    const session = sessionsRef.current.find(item => item.id === sid);
    if (!session || blocked()) return refuse("edit.busy");
    const finish = beginSessionTransition(sid, { kind: "edit" });
    if (!finish) return refuse("edit.busy");
    try {
      if (isHeadTruncated(sid)) {
        try { await ensureFullTranscript(sid); }
        catch { return refuse("edit.history"); }
      }
      if (isHeadTruncated(sid)) return refuse("edit.history");
      const events = () => shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS;
      const edit = planMessageEdit(sid, events(), anchor);
      if (!edit) return refuse("edit.stale");
      const { composed, attachments, filePaths, targets } = editedPrompt(edit.original, newText, keepLegacyHint);
      if (!composed.trim() && !attachments.length) return refuse("edit.failed");
      if (targets.length) {
        const allowed = subagentPolicy(getCachedDelegationSnapshot(), new Set(
          agentsRef.current.filter(a => a.enabled && a.transport === "acp" && canSelectAgent(a.id)).map(a => a.id),
        ));
        const blockedTarget = targets.find(target => !allowed(target.agentId, target.modelId));
        if (blockedTarget) {
          showToast({ text: t("mention.unavailable", { name: blockedTarget.agentLabel }), tone: "error" });
          return false;
        }
      }
      if (!await confirmMessagePaths(sid, session.projectId || currentProjectId, composed, filePaths)) return false;
      if (isTauriRuntime() && !await flushSessionTranscript(sid)) return refuse("edit.history");
      const boot = acpBootstrapRef.current.get(sid);
      if (boot) await boot.catch(() => undefined);
      if (blocked()) return refuse("edit.busy");
      if (!edit.unchanged(events())) return refuse("edit.stale");
      // A live model remembers later turns. Give the replacement process only
      // the history preceding the edited message through the normal send path.
      await restartAcpProcess(sid, "edit");
      if (blocked() || !edit.unchanged(events())) return refuse("edit.stale");
      return await telegramPerformSendRef.current(sid, composed, attachments,
        { filePaths, promptTargets: targets }, { edit }) === true;
    } catch (error) {
      pushDebug({ sessionId: sid, level: "warn", source: "edit-resend", summary: "edit unavailable",
        detail: error instanceof Error ? error.message : String(error) });
      return refuse("edit.failed");
    } finally {
      finish();
    }
  };

  const drainDelegateQueueRef = useRef<(parentId: string) => void>(() => undefined);

  const finalizeDelegateChild = useCallback(
    (
      childId: string,
      status: "done" | "failed" | "cancelled" | "timeout",
      error?: string,
    ) => {
      const meta = delegateMetaRef.current.get(childId);
      if (!meta || meta.finished) return;
      meta.finished = true;
      delegateRetries.release(childId);
      if (meta.idleTimer) clearTimeout(meta.idleTimer);

      const events = shadowBySessionRef.current.get(childId) ?? EMPTY_EVENTS;
      let summary = "";
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i]!;
        if (e.type === "assistant_message" && e.text.trim()) {
          summary = e.text.trim();
          break;
        }
      }
      if (summary.length > 2000) summary = `${summary.slice(0, 2000)}…`;
      if (!summary && status === "done") summary = t("prompt.emptyReply");
      if (!summary && error) summary = error;

      const durationMs = Date.now() - meta.startedAt;
      const result: SessionEvent = {
        type: "subtask_result",
        sessionId: meta.parentId,
        childSessionId: childId,
        agentId: meta.agentId,
        status,
        summary,
        durationMs,
        error,
        createdAt: new Date().toISOString(),
      };
      updateSessionEvents(meta.parentId, (current) => [...current, result], { publish: true });

      void stopAcpSession(childId).catch(() => undefined);

      // Drain queue for this parent.
      const parentId = meta.parentId;
      window.setTimeout(() => {
        drainDelegateQueueRef.current(parentId);
      }, 0);
    },
    [t],
  );

  const armDelegateIdleTimer = useCallback(
    (childId: string) => {
      const meta = delegateMetaRef.current.get(childId);
      if (!meta || meta.finished) return;
      if (meta.idleTimer) clearTimeout(meta.idleTimer);
      meta.idleTimer = setTimeout(() => {
        finalizeDelegateChild(childId, "timeout", t("app.noEvents600s"));
      }, DELEGATE_IDLE_TIMEOUT_MS);
    },
    [finalizeDelegateChild],
  );

  const stopPendingRetry = useCallback((id: string, error: string, cancelled = false) => {
    const job = delegateRetries.release(id);
    if (!job) return;
    updateSessionEvents(job.parentId, current => [...current, {
      type: "subtask_result", sessionId: job.parentId, childSessionId: job.ticket,
      agentId: job.agentId, status: cancelled ? "cancelled" : "failed",
      summary: "", error, createdAt: new Date().toISOString(),
    }], { publish: true });
    queueMicrotask(() => drainDelegateQueueRef.current(job.parentId));
  }, [delegateRetries]);

  const startDelegateChild = useCallback(async (job: RetryJob) => {
    const { parentId, projectId, agentId, agentLabel, modelId, prompt } = job;
    const agent = agentsRef.current.find(a => a.id === agentId);
    if (!agent?.enabled || agent.transport !== "acp" || !canSelectAgent(agentId)) {
      stopPendingRetry(job.ticket, t("agents.unavailableBinding", { name: agentLabel }));
      return;
    }

    const label = `→ ${agentLabel}${modelId ? `/${modelId}` : ""}: ${prompt.slice(0, 32)}`;
    let child: Session | null;
    try {
      child = await createChildSession(projectId, parentId, agentId, label);
    } catch (error) {
      stopPendingRetry(job.ticket, error instanceof Error ? error.message : String(error));
      return;
    }
    if (!child) {
      stopPendingRetry(job.ticket, t("workbench.retryFailed"));
      return;
    }
    const childId = child.id;
    if (!delegateRetries.bind(job, childId)) return;
    const meta = { parentId, agentId, agentLabel, modelId, prompt, startedAt: Date.now(), finished: false };
    delegateMetaRef.current.set(childId, meta);
    updateSessionEvents(parentId, current => bindRetryCard(current, job, childId), { publish: true });
    armDelegateIdleTimer(childId);

    try {
      const caps = await startAcpSession(childId, agent.command, agent.args, child.cwd);
      const active = () => !meta.finished && delegateMetaRef.current.get(childId) === meta;
      const synced = await applyRetryModel(job, caps, patch => updateAcpSession(childId, patch), active);
      if (!active()) {
        void stopAcpSession(childId).catch(() => undefined);
        return;
      }
      if (!synced) throw new Error(t("app.modelSyncFailed", { model: modelId ?? "" }));
      await sendAcpPrompt(childId, prompt);
    } catch (error) {
      finalizeDelegateChild(childId, "failed", error instanceof Error ? error.message : String(error));
    }
  }, [armDelegateIdleTimer, delegateRetries, finalizeDelegateChild, stopPendingRetry, t]);

  drainDelegateQueueRef.current = (parentId: string) => {
    let job: RetryJob | undefined;
    while ((job = delegateRetries.take(parentId))) void startDelegateChild(job);
  };
  finalizeDelegateChildRef.current = finalizeDelegateChild;

  const stopDelegate = useCallback((childId: string) => {
    if (childId.startsWith("queued-")) {
      stopPendingRetry(childId, t("app.stoppedByUser"), true);
      return;
    }
    void cancelAcpSession(childId).catch(() => undefined);
    finalizeDelegateChildRef.current(childId, "cancelled", t("app.stoppedByUser"));
  }, [stopPendingRetry, t]);

  /**
   * Ask about paths outside the project *before* sending.
   *
   * A subagent's approval prompt never reaches us (its runtime handles it
   * in-process and does not forward it over ACP), so it would sit silent
   * forever. The only moment we can widen the scope is `session/new`, which
   * means the answer has to be collected before the turn starts.
   */
  const handleSend = whilePreparingPrompt(async (
    text: string,
    droppedPaths: string[] = [],
    imageAttachments: ImageAttachment[] = [],
    opts?: ComposerChipSnapshot,
    sessionId?: string,
    sendIntent?: "interrupt" | "wait",
    keepScroll?: boolean,
  ) => {
    opts = { ...opts, filePaths: [...new Set(droppedPaths)] };
    let sid = sessionId ?? currentSessionId;
    const row = sessionsRef.current.find((s) => s.id === sid);
    if (!sid || sid.startsWith("session-empty-")) {
      setComposerAutoFocus(true);
      const created = await openPlaceholder(sid || displaySession.id, row?.agentId ?? displaySession.agentId);
      if (!created) return false;
      sid = created.id;
    }

    const sess = sessionsRef.current.find((s) => s.id === sid) ?? row;
    const projectId = sess?.projectId || currentProjectId;
    if (olderHeadsRef.current[sid]?.problem) return false;

    // `@alias` mentions are resolved as structured subagent target hints by Composer
    // and passed to the active conversation's agent (unified delegation UX).

    // Merge quote pins + image mark text + free Composer text.
    const pins = quotePinsById[sid] ?? [];
    let composed = pins.length > 0 ? formatPinsForSend(pins, text) : text;
    const markBlock = formatImageMarksForSend(imageAttachments);
    if (markBlock) {
      composed = composed.trim()
        ? `${markBlock}\n\n${composed.trim()}`
        : markBlock;
    }
    if (!composed.trim() && imageAttachments.length === 0) return false;
    if (!await confirmMessagePaths(sid, projectId, composed, droppedPaths)) return false;
    const bound = sessionsRef.current.find(s => s.id === sid);
    if (!bound || bound.agentId !== sess?.agentId || sessionTransition(sid)) return false;

    const retryDraft = stagedComposerDraft(sid, pins.length ? formatPinsForSend(pins, "") : undefined);
    // The editable draft is consumed when a queue entry or transcript card
    // takes ownership. ACP acceptance is reported separately for relays.
    return new Promise<boolean>((resolve, reject) => {
      void telegramPerformSendRef.current(sid, composed, imageAttachments, opts, {
        waitForTurn: sendIntent === "wait",
        keepScroll,
        retryDraft,
        onStaged: (event) => {
          if (event) rememberSubmittedDraft(sid, event, retryDraft);
          setQuotePinsById(current => {
            if (!(sid in current) || current[sid] !== pins) return current;
            const next = { ...current };
            delete next[sid];
            return next;
          });
          resolve(true);
        },
      }).then(() => resolve(false), reject);
    });
  });

  const handleScheduleSend = async (
    atMs: number,
    text: string,
    droppedPaths: string[] = [],
    imageAttachments: ImageAttachment[] = [],
    opts?: ComposerChipSnapshot,
    sessionId?: string,
  ) => {
    opts = { ...opts, filePaths: [...new Set(droppedPaths)] };
    let sid = sessionId ?? currentSessionId;
    const row = sessionsRef.current.find((s) => s.id === sid);
    if (!sid || sid.startsWith("session-empty-")) {
      setComposerAutoFocus(true);
      const created = await openPlaceholder(sid || displaySession.id, row?.agentId ?? displaySession.agentId);
      if (!created) return false;
      sid = created.id;
    }
    const pins = quotePinsById[sid] ?? [];
    let composed = pins.length > 0 ? formatPinsForSend(pins, text) : text;
    const markBlock = formatImageMarksForSend(imageAttachments);
    if (markBlock) {
      composed = composed.trim() ? `${markBlock}\n\n${composed.trim()}` : markBlock;
    }
    if (!composed.trim() && imageAttachments.length === 0) return false;
    const owner = sessionsRef.current.find(s => s.id === sid) ?? row;
    if (!owner || !ownsSendQueue(sid)) return false;
    if (!await confirmMessagePaths(sid, owner.projectId || currentProjectId, composed, droppedPaths)) return false;
    if (sessionsRef.current.find(s => s.id === sid)?.agentId !== owner.agentId || !ownsSendQueue(sid)) return false;
    // Delayed confirmation must never turn a schedule into an immediate send.
    if (!Number.isFinite(atMs) || atMs <= Date.now()) {
      showToast({ text: t("queue.timePassed"), tone: "info" });
      return false;
    }
    const queue = scheduledSendsRef.current.get(sid) ?? [];
    queue.push({
      id: crypto.randomUUID(), atMs, agentId: owner.agentId,
      retryDraft: stagedComposerDraft(sid, pins.length ? formatPinsForSend(pins, "") : undefined),
      composed, imageAttachments, composerSnap: opts,
    });
    queue.sort((a,b) => a.atMs - b.atMs);
    scheduledSendsRef.current.set(sid, queue);
    if (!sendQueues.persist(sid)) return false;
    setQuotePinsById((current) => {
      if (!(sid in current) || current[sid] !== pins) return current;
      const next = { ...current };
      delete next[sid];
      return next;
    });
    renameSessionFromText(sid, promptSummary({ text: composed, attachments: imageAttachments, promptTargets: opts.promptTargets })
      || (imageAttachments.length ? t("composer.inlineImage", { n: 1 }) : t("app.scheduledSend")));
    pushDebug({
      sessionId: sid,
      level: "info",
      source: "composer",
      summary: `scheduled send at ${new Date(atMs).toLocaleString()}`,
    });
    return true;
  };

  // P1-8: the usage page's "schedule after reset" hands its payload here; the
  // existing scheduled-send queue stays the only scheduler. Target is the
  // focused session; a brand-new Chat is created only when the user had none —
  // the schedule strip in that conversation is the visible, cancellable home.
  const handleScheduleAfterReset = (payload: ScheduleAfterResetPayload) => {
    const args = schedulePayloadSendArgs(payload);
    const focused = currentSessionIdRef.current;
    const sid =
      focused && !focused.startsWith("session-empty-") && sessionsRef.current.some((s) => s.id === focused)
        ? focused
        : undefined;
    pushDebug({
      sessionId: sid,
      level: "info",
      source: "usage",
      summary: `reset-aware send scheduled at ${new Date(args.atMs).toLocaleString()} (${payload.limit.provider}/${payload.limit.windowName})`,
    });
    void handleScheduleSend(args.atMs, args.text, [], [], undefined, sid);
    clearUsageScheduleRequest(payload);
  };

  // Drain requests stashed by a build that had no host handler yet. A request
  // whose send time already passed while the app was closed is dropped, never
  // fired — auto-sending money-spending prompts without fresh consent is a
  // rejected pattern (plan 14.7).
  const drainedUsageScheduleRef = useRef(false);
  useEffect(() => {
    if (drainedUsageScheduleRef.current) return;
    drainedUsageScheduleRef.current = true;
    for (const payload of readUsageScheduleRequests()) {
      clearUsageScheduleRequest(payload);
      if (payload.atMs <= Date.now() + 5_000) {
        pushDebug({
          level: "info",
          source: "usage",
          summary: `dropped expired reset-aware schedule (${payload.limit.provider}/${payload.limit.windowName})`,
        });
        continue;
      }
      handleScheduleAfterReset(payload);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** One-click: ask the active agent to commit local changes and push. */
  const handleCommitAndPush = () => {
    if (changedFiles.length === 0) return;
    const badge = (t: ChangedFile["changeType"]) =>
      t === "added" ? "A" : t === "deleted" ? "D" : t === "untracked" ? "U" : "M";
    const list = changedFiles
      .map((f) => `- ${badge(f.changeType)} ${f.path}`)
      .join("\n");
    const parts = [
      t("app.commitIntro"),
      t("app.commitReview"),
      t("app.commitStage"),
      t("app.commitGuard"),
    ];
    if (gitBranch) parts.push(t("app.commitBranch", { branch: gitBranch }));
    parts.push("", t("app.commitFileList"), list);
    void handleSend(parts.join("\n"));
  };

  /**
   * `session/prompt` can be refused by the ACP concurrency gate ("a turn is
   * already in flight", `acp.rs::send_prompt`) when the connection's single turn
   * slot is held by a turn this side never saw start — a hidden slash replay, or
   * one whose `turn/complete` was missed. The user's card is already on screen,
   * so wait for the boundary and retry the wire write once rather than painting
   * an "Agent 错误" for something that is merely busy.
   */
  const sendPromptWithTurnWait = async (
    sid: string,
    text: string,
    imagePaths: string[],
    filePaths: string[] = [],
    history: { events: SessionEvent[]; included: boolean; beforeRetry: () => Promise<void> },
  ) => {
    let outboundText = text;
    let clearHistoryMarker = false;
    try {
      return await sendAcpPrompt(sid, outboundText, imagePaths, false, filePaths);
    } catch (error) {
      if (!isTurnInFlightError(error)) throw error;
      const cancelPending = isCancelAckPendingError(error);
      const waitMs = cancelPending ? CANCEL_ACK_GRACE_MS : TURN_SLOT_WAIT_MS;
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "composer",
        summary: "session/prompt refused — another turn holds the slot",
        detail: "waiting for the turn boundary, then retrying once",
      });
      const freed = await waitForTurnSlot(
        turns.slotWaiters,
        sid,
        waitMs
      );
      if (!freed && cancelPending) {
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "interrupt",
          summary: "cancel acknowledgement timed out - replacing agent before resend",
        });
        await restartAcpProcess(sid);
        if (!history.included) {
          outboundText = withHistoryInjection(
            buildHistoryInjection(history.events, sid),
            outboundText,
          );
        }
        clearHistoryMarker = true;
      }
      // The first prompt was refused before dispatch. Never apply a config
      // to a different, still-running turn while waiting for a free slot.
      if (freed || clearHistoryMarker) await history.beforeRetry();
      pushDebug({
        sessionId: sid,
        level: freed ? "info" : "warn",
        source: "composer",
        summary: freed
          ? "turn slot freed — retrying session/prompt"
          : `turn still in flight after ${Math.round(waitMs / 1000)}s - retrying anyway`,
      });
      const sent = await sendAcpPrompt(sid, outboundText, imagePaths, false, filePaths);
      if (clearHistoryMarker) acpNeedsHistoryRef.current.delete(sid);
      return sent;
    }
  };

  const performSend = whilePreparingPrompt(async (
    sid: string,
    composed: string,
    imageAttachments: ImageAttachment[] = [],
    composerSnap?: ComposerChipSnapshot,
    options?: {
      onStaged?: (event?: SessionEvent) => void;
      retryDraft?: QueuedSend["retryDraft"];
      delivery?: DeliveryTicket;
      edit?: MessageEdit;
      /** Flushing a queued follow-up: no card exists yet — create it now,
       *  right after the reply that just freed the slot. */
      flushQueued?: boolean;
      /** 远程发送（Telegram 入站）：没有 Composer 快照，也绝不能读主窗口
       *  Composer 的瞬态模型——分屏下 openSession 同步改写 currentSessionIdRef
       *  而 activeModelId 还是上一个 tab 的值，会把所有会话的模型串成一个
       *  并经 persistComposerPrefs 固化。模型只从会话自身偏好解析。 */
      remote?: boolean;
      /** S1「等回合结束」：排队但不打断当前回合，等它自然收尾后由 drain 送出。 */
      waitForTurn?: boolean;
      /** From another dialog: the card shows `composed`, the agent gets the framed text. */
      relay?: PreparedSend;
      /** Alt+Shift+Enter / Shift+click: don't pull a scrolled-up reader to the tail. */
      keepScroll?: boolean;
    },
  ) => {
    let dispatchStarted = false;
    let consumedHistory = false;
    const edit = options?.edit;
    let ownsPreparation = false;
    let stagedMessageId: string | undefined;
    let stagedAt: string | undefined;
    const retryDraft = options?.retryDraft ?? options?.delivery?.retryDraft;
    const transition = sessionTransition(sid);
    if (transition && (!edit || transition.kind !== "edit")) {
      reportDelivery(options?.relay, "failed", t("switch.busy"));
      return false;
    }
    const loading = transcriptLoadingRef.current.get(sid);
    if (loading) {
      const agentBeforeRead = sessionsRef.current.find(row => row.id === sid)?.agentId;
      await loading;
      if (!agentBeforeRead || sessionTransition(sid) !== transition ||
          sessionsRef.current.find(row => row.id === sid)?.agentId !== agentBeforeRead) {
        reportDelivery(options?.relay, "failed", t("switch.busy"));
        return false;
      }
    }
    if (olderHeadsRef.current[sid]?.problem) {
      if (options?.delivery) options.delivery.failure = "history";
      reportDelivery(options?.relay, "failed", t("history.unavailable"));
      return false;
    }
    const readable = promptSummary({ text: composed, attachments: imageAttachments, promptTargets: composerSnap?.promptTargets })
      || (imageAttachments.length ? t("composer.inlineImage", { n: 1 }) : composed);

    try {
      // An agent switch leaves handoff notes waiting — attach them to this send
      // (the composer stays clean; only the wire payload carries them).
      const prepared = pendingHandoff(
        edit?.before ?? shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS,
        sid,
      );

      const sendRow = sessionsRef.current.find((s) => s.id === sid);
      const route = composerSnap?.reviewRoute;
      if (route) checkReviewSession(route, sendRow);
      const sendAgent = agentsRef.current.find(a => a.id === sendRow?.agentId);
      const handoff = prepared && prepared.targetAgentId === sendAgent?.id ? prepared : null;
      if (!sendAgent?.enabled) throw new Error(t("app.agentUnavailable", { id: sendRow?.agentId ?? sid }));
      if (isMaintainingAgent(sendAgent.id)) throw new Error(t("agents.busy"));
      // Prefer Composer chip snapshot (what the user saw at send). Caps.currentMode
      // lags on purpose after a mode switch — agent often still echoes the old mode.
      const caps = capsByIdRef.current[sid] ?? null;
      const modeIdRaw =
        composerSnap?.modeId?.trim() ||
        sendRow?.preferredMode?.trim() ||
        caps?.currentMode ||
        null;
      const modeId = modeIdRaw
        ? normalizeAgentModeId(sendAgent.id, modeIdRaw)
        : null;
      const modeLabel =
        composerSnap?.modeLabel?.trim() ||
        (modeId ? caps?.modes.find((m) => m.id === modeId)?.label ?? modeId : undefined);
      const modelId =
        composerSnap?.modelId?.trim() ||
        (!options?.remote && sid === currentSessionIdRef.current ? modelForSession(sid) : null) ||
        sendRow?.preferredModel?.trim() ||
        caps?.currentModel ||
        null;
      const capsModel = modelId ? caps?.models.find((m) => m.id === modelId) : undefined;
      const modelLabel =
        composerSnap?.modelLabel?.trim() ||
        (capsModel || modelId
          ? prettyModelLabel({
              id: modelId ?? "",
              label: capsModel?.label ?? modelId ?? "",
              description: capsModel?.description,
            })
          : undefined);
      // The chip's effort, not just the disk pref: a dialog that inherited its
      // effort never had a pref written, and the send would silently go out on
      // the agent default while the chip showed something else.
      const effortId =
        composerSnap?.effortId?.trim() ||
        sendRow?.preferredEffortId?.trim() ||
        null;
      const sendEffort =
        typeof composerSnap?.effort === "number" && Number.isFinite(composerSnap.effort)
          ? composerSnap.effort
          : typeof sendRow?.preferredEffort === "number"
            ? sendRow.preferredEffort
            : null;
      const effortLabelVal = composerSnap?.effortLabel?.trim() ||
        effortSummary(caps?.effortOptions, caps?.thinkingEffort, effortId, sendEffort);
      sendMetaRef.current = {
        agentId: sendAgent.id,
        agentLabel: sendAgent.label,
        modelId: modelId ?? undefined,
        modelLabel: modelLabel ?? undefined,
        providerLabel: composerSnap?.providerLabel?.trim() || undefined,
        modeLabel: modeLabel ?? undefined,
        effortLabel: effortLabelVal || undefined,
      };
      // Show the user message immediately; wait for ACP only after that.
      // History injection uses events *before* this message.
      const priorForInject = edit?.before ?? shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS;
      const liveStatus = sessionsRef.current.find((s) => s.id === sid)?.status;
      const priorSend = sendQueues.first(sid);
      const flushing = flushingSendRef.current.has(sid);
      // One ACP prompt at a time. A send while a turn is live (or while a
      // follow-up is already flushing) queues; we then cancel the live turn
      // so the follow-up is wired as soon as the slot frees — not after the
      // agent finishes the current reply on its own.
      const shouldQueue =
        !options?.flushQueued &&
        (liveStatus === "running" || flushing || preparingPromptsRef.current.has(sid) || !!priorSend);

      // Follow-ups wait in a strip above the composer — a timeline card here
      // would sit mid-stream and split the running reply into two bubbles.
      // The card is created when the flush happens, right after cancel.
      if (shouldQueue && edit) {
        showToast({ text: t("edit.busy"), tone: "info" });
        return false;
      }
      if (shouldQueue) {
        const queue = pendingSendsRef.current.get(sid) ?? [];
        queue.push({
          id: options?.delivery?.id ?? crypto.randomUUID(), agentId: sendAgent.id,
          retryDraft,
          composed,
          imageAttachments,
          composerSnap,
          remote: options?.remote,
          waitForTurn: options?.waitForTurn === true,
          keepScroll: options?.keepScroll === true,
          relay: options?.relay,
        });
        pendingSendsRef.current.set(sid, queue);
        if (!sendQueues.persist(sid)) {
          reportDelivery(options?.relay, "failed", t("queue.saveFailed"));
          return false;
        }
        options?.onStaged?.();
        reportDelivery(options?.relay, "queued");
        // Shelf order is recency-only: bump lastActiveAt only when the user sends.
        const activeAt = new Date().toISOString();
        setAvailableSessions((current) =>
          current.map((s) => (s.id === sid ? { ...s, lastActiveAt: activeAt } : s))
        );
        renameSessionFromText(sid, readable);
        touchActivity(sid);
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "composer",
          summary:
            liveStatus === "running"
              ? options?.waitForTurn
                ? `queued (wait for the live turn to end): ${composed.length > 80 ? `${composed.slice(0, 80)}…` : composed}`
                : `mid-turn follow-up (interrupt then send): ${composed.length > 80 ? `${composed.slice(0, 80)}…` : composed}`
              : `queued (agent busy): ${composed.length > 80 ? `${composed.slice(0, 80)}…` : composed}`,
        });
        // S1: the barging default stays; the explicit wait variant lets the
        // live turn finish on its own and flushes at that boundary instead.
        if (liveStatus === "running" && !options?.waitForTurn) {
          void cancelLiveTurn(sid, { announce: false });
        }
        return;
      }

      preparingPromptsRef.current.add(sid);
      ownsPreparation = true;
      // A follow-up is not a new turn until it leaves the queue.
      delete turns.startedAt[sid];
      disarmAgentReentry(sid);
      // The chips are this dialog's own choice even when they were inherited
      // (offline catalog / last-used defaults) and never explicitly picked here.
      // Persist what is actually being sent, or the next launch restores the
      // harness defaults and the selection looks forgotten.
      // Exception: a saved account-scoped model the live catalog does not
      // currently advertise (zcode credential race, see the account check in
      // the config sync above) — the chip fell back to the agent default and
      // persisting it would rewrite the user's choice into that default
      // forever. The chip still rides the wire; only the disk write is skipped.
      // Receiving a forwarded reply is not a new preference selection.
      if (!options?.relay) {
        const prefsPatch: SessionComposerPrefs = {};
        // A saved pref the live catalog cannot show *this spawn* is transient
        // for account-scoped ids (zcode) and for bridge wire ids (engine asleep
        // at spawn => provider absent). Writing the fallback chip there would
        // erase the user's pick forever (2026-11-27 seaglass report).
        const transientPref =
          isAccountPrefTransientlyMissing(sendRow?.preferredModel, caps) ||
          isBridgePrefTransientlyMissing(sendRow?.preferredModel, caps);
        if (modelId && !transientPref) prefsPatch.preferredModel = modelId;
        if (modeId) prefsPatch.preferredMode = modeId;
        if (effortId) {
          // Never persist a level this model's menu does not offer: it would be
          // re-pushed every turn and rejected every time (effort not found).
          prefsPatch.preferredEffortId = clampEffortIdToLiveMenu(effortId, caps);
        }
        if (sendEffort != null) prefsPatch.preferredEffort = sendEffort;
        if (Object.keys(prefsPatch).length > 0) persistComposerPrefs(sid, prefsPatch);
      }

      // TTFT anchor: the moment this prompt is about to go over the wire
      // (queued sends only reach here at flush time, so the anchor is honest).
      if (options?.keepScroll) holdNextSendScroll(sid);
      else clearHoldNextSendScroll(sid);
      turns.sentAt[sid] = Date.now();
      turns.grokUsage[sid] = emptyGrokTurnUsage();

      // Starting a new turn supersedes a delayed completion cue for the
      // previous turn (the same reset OpenCode performs when it sees busy).
      cancelScheduledDesktopNotify(sid);
      const um = userMessageEvent(sid, composed, {
        ...(sendMetaRef.current ?? {}),
        attachments: imageAttachments.length > 0 ? imageAttachments : undefined,
        ...(composerSnap?.promptTargets?.length ? { promptTargets: composerSnap.promptTargets } : {}),
        ...(composerSnap?.filePaths?.length ? { filePaths: composerSnap.filePaths } : {}),
        sentAt: new Date(turns.sentAt[sid] ?? Date.now()).toISOString(),
        ...(options?.relay ? { relay: options.relay.relay } : {}),
      });
      const publishPrompt = () => {
        if (um.type === "user_message") {
          stagedMessageId = um.messageId;
          stagedAt = um.createdAt;
        }
        // A prompt can be durable before the first ACP delivery. Seed only a
        // new local send, never an imported transcript or a worker's tee.
        // Otherwise reload has no cursor and can miss the entire first reply.
        if (!edit && !options?.relay && !acpSeqBySessionRef.current.has(sid) &&
            !acpSeqSeedRef.current.has(sid)) {
          acpSeqSeedRef.current.set(sid, 0);
        }
        // A round handed to a watcher is not the user changing the subject.
        if (options?.relay?.relay.kind !== "round") noteAsk(sid, readable);
        updateSessionEvents(sid, current => [...current, um], { publish: true });
        options?.onStaged?.(um);
        void flushSessionTranscript(sid);
      };
      if (!edit && !options?.relay) publishPrompt();
      // Shelf order is recency-only: bump lastActiveAt only when the user sends
      // (selecting a dialog must not jump it to the top).
      const activeAt = new Date().toISOString();
      setAvailableSessions((current) =>
        current.map((s) => (s.id === sid ? { ...s, lastActiveAt: activeAt } : s))
      );
      if (!edit) renameSessionFromText(sid, readable);
      touchActivity(sid);
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "composer",
        summary: options?.flushQueued
          ? `flush queued: ${composed.length > 80 ? `${composed.slice(0, 80)}…` : composed}`
          : `send: ${composed.length > 80 ? `${composed.slice(0, 80)}…` : composed}`,
      });
      // Sending supersedes any pending verdict on the last interrupt — do not
      // let a stale watchdog fire mid-turn and mark this session for restart.
      disarmCancelWatchdog(sid);
      // Allow a new turn's Thinking/Reply stream after a local cancel.
      turns.streamSuppressed.delete(sid);
      // A cancel the agent never acknowledged leaves the process wedged;
      // prompting it again would just hang. Replace it before sending.
      if (turns.cancelIgnored.has(sid)) {
        await restartAcpProcess(sid);
      }
      // Every fresh process needs the same safety checks, including a replacement
      // launched if the first process exits between configuration and dispatch.
      const syncBeforePrompt = async () => {
        await applyAgentChanges(sid, sendAgent.id);
        await ensureAcpReady(sid);
        if (route) {
          const binding = route.model?.binding ? await bridgeGetBinding(sid) : null;
          checkReviewRoute(route, sessionsRef.current.find(s => s.id === sid), binding);
        }

        // Chips are optimistic. Codex reads sandbox and approval from the mode
        // on every turn, and a fresh session starts at its harness default.
        const agentId = sendAgent.id;
        const live = await getSessionCapabilities(sid).catch(() => null);
        const liveCaps = mergeAcpCapabilities(agentId, live) ?? live;
        // The edit card is still private at this point. The fresh handshake
        // supplies the display name even on the first send after a relaunch.
        if (edit && um.type === "user_message") {
          const model = liveCaps?.models.find(item => item.id === (modelId ?? liveCaps.currentModel));
          if (model) {
            um.modelId = model.id;
            um.modelLabel = prettyModelLabel(model);
          }
          const mode = liveCaps?.modes.find(item => item.id === (modeId ?? liveCaps.currentMode));
          if (mode) um.modeLabel = mode.label;
        }
        const pushConfig = async (patch: Record<string, unknown>) => {
          const attempts = expandAcpConfigAttempts(agentId, patch, liveCaps);
          let lastError: unknown = null;
          for (const attempt of attempts) {
            try {
              await updateAcpSession(sid, attempt);
              return true;
            } catch (error) {
              lastError = error;
              /* try next config shape */
            }
          }
          if (lastError) {
            pushDebug({
              sessionId: sid,
              level: "warn",
              source: "composer",
              summary: "pre-prompt config sync failed",
              detail: formatThrownAcpError(lastError),
            });
          }
          return false;
        };
        // Codex: always re-assert mode before the turn. Local currentMode can
        // claim full access after an optimistic chip paint or a failed restore
        // while the harness is still on default "agent" (workspace sandbox).
        const codexMode = agentId === "codex" || agentId === "codex-acp";
        if (modeId && (codexMode || modeId !== liveCaps?.currentMode)) {
          const ok = await pushConfig({ mode: modeId });
          if (!ok && (options?.relay || isReadOnlyMode(modeId) ||
              liveCaps?.modes.some(m => m.id === modeId && isReadOnlyMode(m.label)))) {
            throw new RelayRefusal("links.modeFailed");
          }
          if (codexMode || modeId !== liveCaps?.currentMode) {
            pushDebug({
              sessionId: sid,
              level: ok ? "info" : "warn",
              source: "composer",
              summary: ok
                ? `pre-prompt mode sync: ${modeId}`
                : `pre-prompt mode sync failed: ${modeId}`,
            });
          }
        }
        if (modelId && modelId !== liveCaps?.currentModel) {
          const synced = await pushConfig({ model: modelId });
          // A stale chip must never turn into a paid request on the agent's
          // unrelated default model. Surface the failed switch and stop before
          // session/prompt; the catch path renders the error on the You card.
          if (!synced) {
            throw new Error(
              t("app.modelSyncFailed", { model: modelLabel || modelId }),
            );
          }
        }
        // Fail closed on a saved account-scoped model the agent does not
        // advertise this spawn (zcode enumerates accounts per credential
        // availability; 2026-11-21 a restart came up without the Start Plan
        // account). Falling through would bill a DIFFERENT account's quota
        // silently — the exact 1113 "insufficient balance" the user chased.
        const savedAccountModel = sendRow?.preferredModel?.trim() || null;
        if (
          savedAccountModel &&
          savedAccountModel !== modelId &&
          isAccountPrefTransientlyMissing(savedAccountModel, liveCaps)
        ) {
          throw new Error(
            t("app.modelAccountUnavailable", {
              model: savedAccountModel,
            }),
          );
        }
        if (
          effortId &&
          effortId !== liveCaps?.currentEffortId &&
          liveCaps?.effortConfigId
        ) {
          await pushConfig({ effortId });
        } else if (
          sendEffort != null &&
          liveCaps?.effortConfigId &&
          sendEffort !== liveCaps.currentEffort
        ) {
          await pushConfig({ thinkingEffort: sendEffort });
        }
        // Speed tier (Codex Fast / Ultrafast). Per-dialog, and the tier set is
        // per-model, so only re-assert when the live session advertises tiers.
        // A switch to a model without tiers implicitly drops back to standard
        // on the adapter side; prefs stay for when a capable model returns.
        const speedOptions = liveCaps?.speedOptions ?? [];
        if (speedOptions.length > 0) {
          const preferredSpeed = sendRow?.preferredSpeed?.trim().toLowerCase() || null;
          const currentSpeed = liveCaps?.currentSpeed?.trim().toLowerCase() || null;
          if (preferredSpeed && speedOptions.some((o) => o.id.toLowerCase() === preferredSpeed)) {
            if (currentSpeed !== preferredSpeed) {
              await pushConfig({ speed: preferredSpeed });
            }
          } else if (currentSpeed) {
            await pushConfig({ speed: null });
          }
        }
      };
      await syncBeforePrompt();
      const beforeRetry = async () => {
        dispatchStarted = false;
        await syncBeforePrompt();
        dispatchStarted = true;
      };

      // Use the compact handoff only when local conversation is actually available.
      const willInjectHistory = acpNeedsHistoryRef.current.has(sid);
      const localHistory = willInjectHistory ? buildHistoryInjection(priorForInject, sid) : null;
      let promptText = withHandoffAttachment(handoff, options?.relay?.wire ?? composed, {
        compact: !!localHistory,
      });
      if (handoff) {
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "handoff",
          summary: `attached pending handoff to this send${localHistory ? " (compact)" : ""}`,
          detail: handoff.handoffPath,
        });
      }
      if (acpNeedsHistoryRef.current.has(sid)) {
        consumedHistory = acpNeedsHistoryRef.current.delete(sid);
        // Skills this agent does not ship with — a pointer list, once per
        // connection, so it can read the SKILL.md itself when relevant.
        const skillsPrefix = sendRow?.spaceId || sendRow?.projectId === CHAT_PROJECT_ID
          ? null
          : await projectContextPrompt(
              sendRow?.projectId || currentProjectId,
              sendAgent.id,
            ).catch(() => null);
        if (skillsPrefix) {
          promptText = `${skillsPrefix}${promptText}`;
          pushDebug({
            sessionId: sid,
            level: "info",
            source: "context",
            summary: "injected project skills list",
            detail: `chars=${skillsPrefix.length}`,
          });
        }
        promptText = withHistoryInjection(localHistory, promptText);
        if (localHistory) {
          pushDebug({
            sessionId: sid,
            level: "info",
            source: "acp",
            summary: "injected local transcript into first prompt after reconnect",
            detail: `prefixChars=${localHistory.length}`,
          });
        }
      }

      if (edit) {
        const current = shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS;
        if (!edit.unchanged(current) || isHeadTruncated(sid) ||
            sessionsRef.current.find(s => s.id === sid)?.agentId !== sendAgent.id) {
          acpNeedsHistoryRef.current.add(sid);
          showToast({ text: t("edit.stale"), tone: "info" });
          return false;
        }
        updateSessionEvents(sid, events => edit.stage(events, um), { publish: false });
        // The old tail is still intact. The staged card anchors any early stream
        // chunks, including replies which beat the IPC acknowledgement.
        void flushSessionTranscript(sid);
      }
      // Writing project context can yield to a change of recipient.
      if (route) checkReviewSession(route, sessionsRef.current.find(s => s.id === sid));
      // Only an authorized relay belongs in the recipient's history.
      if (options?.relay) publishPrompt();
      setSessionStatusById(sid, "running");
      touchActivity(sid);
      armSendSilenceWatchdog(sid);
      const imagePaths = imageAttachments.map((a) => a.path);
      let wireText = promptText;
      const projectId = sendRow?.projectId || currentProjectId;
      // Turn baseline for the end-of-turn delivery card: a worktree tree taken
      // now, so the card can show what *this* turn changed. It never delays the
      // prompt (the tree walk runs off the UI thread and is seeded from the
      // user's index, ~0.1-0.6 s), and a failed baseline publishes nothing
      // instead of the whole dirty workspace (2026-10-23).
      if (sendRow?.projectId !== CHAT_PROJECT_ID && projectId) {
        startTurnBaseline(sid, projectId);
      }
      try {
        dispatchStarted = true;
        await sendPromptWithTurnWait(
          sid,
          wireText,
          imagePaths,
          composerSnap?.filePaths,
          { events: priorForInject, included: willInjectHistory, beforeRetry },
        );
      } catch (wireError) {
        if (!isSessionNotRunningError(wireError)) throw wireError;
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "composer",
          summary: "session/prompt: process gone — respawning and retrying",
          detail: wireError instanceof Error ? wireError.message : String(wireError),
        });
        dispatchStarted = false;
        await restartAcpProcess(sid);
        await syncBeforePrompt();
        // The replacement process starts empty. If this send did not already
        // carry history, replay the pre-message transcript before retrying.
        if (!willInjectHistory) {
          wireText = withHistoryInjection(
            buildHistoryInjection(priorForInject, sid),
            wireText,
          );
        }
        acpNeedsHistoryRef.current.delete(sid);
        consumedHistory = true;
        dispatchStarted = true;
        await sendPromptWithTurnWait(
          sid,
          wireText,
          imagePaths,
          composerSnap?.filePaths,
          { events: priorForInject, included: true, beforeRetry },
        );
      }
      if (edit) {
        const current = shadowBySessionRef.current.get(sid);
        const committed = updateSessionEvents(sid, edit.commit, { publish: true });
        if (committed === current) showToast({ text: t("edit.savedBoth"), tone: "info" });
        noteAsk(sid, readable);
        renameSessionFromText(sid, readable);
        void flushSessionTranscript(sid).then(saved => {
          if (!saved && isTauriRuntime()) showToast({ text: t("edit.saveFailed"), tone: "error" });
        });
      }
      reportDelivery(options?.relay, "accepted");
      const firstRealUser = !priorForInject.some(
        (event) =>
          event.sessionId === sid &&
          event.type === "user_message" &&
          stripInjectedPromptText(event.text).length > 0,
      );
      if (firstRealUser) {
        void requestCheapSessionTitle(sid, readable).catch(() => undefined);
      }
      clearSendSilenceWatchdog(sid);
      touchActivity(sid);
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "composer",
        summary: `session/prompt accepted (streaming…)${imagePaths.length ? ` images=${imagePaths.length}` : ""}`,
      });
      return true;
    } catch (error) {
      if (options?.relay && !ownsPreparation && error instanceof RelayRefusal) {
        // A stale handoff must not disrupt the live turn's baseline or watchdog.
        if (!reportDelivery(options.relay, "failed", t(error.reason), error.reason)) {
          showToast({ text: t(error.reason), tone: "error" });
        }
        return false;
      }
      clearSendSilenceWatchdog(sid);
      flushingSendRef.current.delete(sid);
      dropTurnBaseline(sid);
      const sess = sessionsRef.current.find((s) => s.id === sid);
      const agent = sess
        ? agentsRef.current.find((a) => a.id === sess.agentId)
        : undefined;
      const classified = classifyAgentError(error, {
        agentId: sess?.agentId,
        agentLabel: agent?.label,
        currentModel:
          composerSnap?.modelId?.trim() ||
          (!options?.remote && sid === currentSessionIdRef.current
            ? modelForSession(sid)
            : null) ||
          sess?.preferredModel ||
          capsByIdRef.current[sid]?.currentModel ||
          undefined,
      });
      if (error instanceof PromptNotSent) dispatchStarted = false;
      showQuotaLimitToast(classified, sid, sess?.label);
      if (edit) {
        const uncertain = dispatchStarted && ["timeout", "network", "offline"].includes(classified.kind);
        updateSessionEvents(sid, edit.reject, { publish: true });
        // The replacement was started empty. Restore the history marker for
        // the next send even if composing the wire payload already consumed it.
        acpNeedsHistoryRef.current.add(sid);
        void flushSessionTranscript(sid);
        setSessionStatusById(sid, "error");
        showToast({ text: t(uncertain ? "edit.uncertain" : "edit.failed"), tone: "error" });
        raiseClassifiedBanner(sess?.agentId, classified);
        pushDebug({ sessionId: sid, level: "error", source: "edit-resend",
          summary: "edit failed (" + classified.kind + ")", detail: classified.message });
        return false;
      }
      // The one-turn gate refused us: a live turn this side failed to bookkeep
      // as "running" (missed boundary, reconnect window) still owns the
      // connection. That is the queue condition, not a failure — route into
      // the standard pending queue (the flush after the turn boundary pushes
      // the You card itself, so drop the one this attempt painted) instead of
      // an error card + toast + "error" status, which historically dropped the
      // message AND un-gated every following send into the same refusal.
      const unstage = () => {
        if (!stagedMessageId) return;
        updateSessionEvents(sid, current => current.filter(e =>
          e.type !== "user_message" || e.messageId !== stagedMessageId), { publish: true });
        void flushSessionTranscript(sid);
      };
      if (classified.kind === "busy" && !(error instanceof RelayRefusal)) {
        const queue = pendingSendsRef.current.get(sid) ?? [];
        queue.push({
          id: options?.delivery?.id ?? crypto.randomUUID(), agentId: sess?.agentId,
          retryDraft,
          composed,
          imageAttachments,
          composerSnap,
          remote: options?.remote,
          waitForTurn: options?.waitForTurn === true,
          keepScroll: options?.keepScroll === true,
          relay: options?.relay,
        });
        pendingSendsRef.current.set(sid, queue);
        if (!sendQueues.persist(sid)) {
          reportDelivery(options?.relay, "failed", t("queue.saveFailed"));
          return false;
        }
        unstage();
        reportDelivery(options?.relay, "queued");
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "composer",
          summary: `queued after busy gate: ${composed.length > 80 ? `${composed.slice(0, 80)}…` : composed}`,
        });
        // Same contract as any mid-turn send: interrupt then send, so the
        // follow-up is wired as soon as the slot actually frees.
        if (!options?.waitForTurn) {
          void cancelLiveTurn(sid, { announce: false });
        }
        return;
      }
      const uncertain = dispatchStarted && ["timeout", "network", "offline"].includes(classified.kind);
      if (uncertain && options?.delivery) options.delivery.failure = "uncertain";
      // Refusals happen before the prompt enters the writer. Return an
      // untouched local draft, or hold it for explicit retry if the user
      // already started the next one. Never re-inject it as sent history.
      if (!dispatchStarted && consumedHistory) acpNeedsHistoryRef.current.add(sid);
      if (!dispatchStarted && (options?.relay || options?.delivery)) unstage();
      const refusal = !dispatchStarted && error instanceof RelayRefusal ? error.reason : undefined;
      const reported = reportDelivery(options?.relay, uncertain ? "uncertain" : "failed",
        refusal ? t(refusal) : classified.title, refusal);
      if (options?.relay && refusal) {
        // Nothing left this window. Do not add a fictitious assistant response
        // or mark a healthy recipient as failed. Restored items have no observer.
        if (stagedMessageId) setSessionStatusById(sid, "waiting");
        if (!reported) showToast({ text: t(refusal), tone: "error" });
        return false;
      }
      if (!dispatchStarted && (options?.delivery || options?.relay)) {
        // The queue or the relay receipt owns the rejected request. A local
        // validation error must not appear as the agent's next answer.
        if (stagedMessageId) setSessionStatusById(sid, "error");
        raiseClassifiedBanner(sess?.agentId, classified);
        if (!reported) showToast({
          text: t("queue.notSent"), detail: compactNotifyDetail(classified.message), tone: "error",
        });
        return false;
      }
      if (!dispatchStarted && options?.onStaged && stagedMessageId && stagedAt) {
        const returned = returnSubmittedDraft(sid, { text: composed, createdAt: stagedAt });
        let held = false;
        if (!returned) {
          const queue = pendingSendsRef.current.get(sid) ?? [];
          queue.unshift({
            id: crypto.randomUUID(), agentId: sess?.agentId, paused: "failed",
            composed, imageAttachments, composerSnap, retryDraft,
            waitForTurn: options.waitForTurn, keepScroll: options.keepScroll,
          });
          pendingSendsRef.current.set(sid, queue);
          held = sendQueues.persist(sid);
        }
        if (returned || held) {
          unstage();
          setSessionStatusById(sid, "error");
          raiseClassifiedBanner(sess?.agentId, classified);
          showToast({
            text: t(returned ? "draft.notSent" : "draft.held"),
            detail: compactNotifyDetail(classified.message), tone: "error",
          });
          return false;
        }
      }
      setSessionStatusById(sid, "error");
      const label = sess?.label?.trim() || "Session";
      const sendError = compactNotifyDetail(classified.message);
      void raiseDesktopNotify(
        "error",
        sendError ? `${label} · ${sendError}` : `${label} · Send failed`,
      );
      raiseClassifiedBanner(sess?.agentId, classified);
      updateSessionEvents(sid, (current) => [
        ...current,
        {
          type: "assistant_message" as const,
          sessionId: sid,
          text: formatClassifiedError(classified),
          createdAt: new Date().toISOString(),
        },
      ], { publish: true });
      pushDebug({
        sessionId: sid,
        level: "error",
        source: "composer",
        summary: `send failed (${classified.kind})`,
        detail: classified.message,
      });
      return false;
    } finally {
      if (ownsPreparation) preparingPromptsRef.current.delete(sid);
    }
  });

  // Telegram 入站（手机发来的文字）：先把目标会话切到前台（回来电脑时看得见
  // 刚才在手机上驱动的对话），再走与本地 Composer 相同的 performSend 管线
  // （挂起重连、历史注入、排队、配置回推），完成后回执给 bot。
  // 注意传 remote: true——远程发送没有 Composer 快照，模型必须取会话自身
  // 偏好，不能读主窗口 Composer 的瞬态选择（否则会把别的 tab 的模型串进
  // 本会话并固化）。performSend 内部吞错，所以按会话状态判定成败。
  const telegramPerformSendRef = useRef(performSend);
  telegramPerformSendRef.current = performSend;

  useScheduledDelivery(sendQueues, queuedStripTick, {
    canSend: (sid, item) => {
      if (!ownsSendQueue(sid)) return false;
      const session = sessionsRef.current.find(s => s.id === sid);
      return !!session && session.status !== "starting" && (!item.agentId || item.agentId === session.agentId);
    },
    prepare: sid => loadSessionTranscriptRef.current(sid),
    send: (sid, item, delivery) => telegramPerformSendRef.current(sid, item.composed, item.imageAttachments,
      item.composerSnap, { waitForTurn: true, delivery }),
  });
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let unlisten: (() => void) | undefined;
    void listen<TelegramInbound>(TELEGRAM_INBOUND_EVENT, (event) => {
      const payload = event.payload;
      if (!payload?.sessionId) return;
      const text = typeof payload.text === "string" ? payload.text.trim() : "";
      if (!text) return;
      const sid = payload.sessionId;
      const messageId = typeof payload.messageId === "number" ? payload.messageId : null;
      const session = sessionsRef.current.find((s) => s.id === sid);
      if (!session) {
        void telegramAck(false, t("app.tgSessionMissing"), messageId, sid);
        return;
      }
      // 先把目标切到前台是给用户看的（电脑端能看到手机驱动的对话）；
      // 模型/模式解析走 remote 标记，与会话自身偏好走，不依赖这次切换。
      openSessionRef.current(session);
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "telegram",
        summary: `inbound text from telegram · ${text.length} chars`,
      });
      void telegramPerformSendRef
        .current(sid, text, [], undefined, { remote: true })
        .then(result => {
          const failed = result === false ||
            sessionsRef.current.find((s) => s.id === sid)?.status === "error";
          void telegramAck(
            !failed,
            failed ? t("app.tgSendFailed") : null,
            messageId,
            sid,
          );
        })
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          void telegramAck(false, message, messageId, sid);
        });
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
    // 只订阅一次；回调和会话查找全部走 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── AI 派活卡片（marionette-delegate-event） ───────────────────────────
  // Rust broker 把任务事件发给父会话；哪些事件变成哪张卡片、怎么去重，
  // 全在 lib/delegateCards.ts（纯函数，进回归脚本）。这里只做一件事：
  // 本窗已加载该会话的 rail 才落卡（冷会话跳过——唤醒文本补投时结果
  // 会自然进转录）。
  const delegateCardAppendRef = useRef<(payload: DelegateTaskEventPayload) => void>(() => undefined);
  delegateCardAppendRef.current = (payload) => {
    if (payload.kind.startsWith("task.budget_") || payload.kind === "task.progress" || payload.kind === "task.waiting_user") {
      void staffController.refresh();
    }
    if (!IS_DETACHED_WINDOW) {
      const { task, kind } = payload;
      const warn = kind === "task.budget_warn";
      if (warn || kind === "task.budget_paused") {
        const label = t(warn ? "budget.warn" : "budget.paused");
        const target = sessionsRef.current.find(row => row.id === payload.sessionId);
        showToast({
          text: label, detail: task.title, tone: "info", duration: 9000,
          action: target ? { label: t("budget.open"), run: () => {
            const parent = sessionsRef.current.find(row => row.id === payload.sessionId);
            if (parent) openSessionRef.current(parent);
          } } : undefined,
        });
        scheduleDesktopNotify("worker:" + task.taskId, "question", label + " · " + task.title, 0);
      } else if (kind === "task.completed" || kind === "task.failed") {
        scheduleDesktopNotify("worker:" + task.taskId, kind === "task.completed" ? "reply" : "error", task.title);
      }
    }
    const goal = delegateGoalEventForStartedTask(payload);
    if (goal) {
      updateSessionEvents(
        goal.sessionId,
        (current) => ensureDelegateGoalEvent(current, goal),
        { publish: true },
      );
    }
    const card = delegateCardFor(payload, shadowBySessionRef.current.get(payload.sessionId));
    if (!card) return;
    updateSessionEvents(card.sessionId, (current) => [...current, card], { publish: true });
  };
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen<DelegateTaskEventPayload>(DELEGATE_TASK_EVENT, (event) => {
      if (!disposed) delegateCardAppendRef.current(event.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => { disposed = true; unlisten?.(); };
    // 只订阅一次；回调走 ref。主窗与 detached 窗都听——「本窗已加载该会话」
    // 的 rail 守卫天然保证只有持有会话的窗口落卡。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Telegram 远程命令（/new 建会话、/model 切模型）：Rust 侧向导/菜单选完后
  // 发事件过来，前端走与本地完全相同的创建/偏好管线执行，再回执给 bot。
  const telegramCreateProjectSessionRef = useRef(createSessionForProject);
  telegramCreateProjectSessionRef.current = createSessionForProject;
  const telegramCreateChatSessionRef = useRef(handleCreateChatSession);
  telegramCreateChatSessionRef.current = handleCreateChatSession;
  const telegramPersistPrefsRef = useRef(persistComposerPrefs);
  telegramPersistPrefsRef.current = persistComposerPrefs;
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let unlisten: (() => void) | undefined;
    void listen<TelegramCommand>(TELEGRAM_COMMAND_EVENT, (event) => {
      const payload = event.payload;
      if (!payload?.kind) return;
      void (async () => {
        if (payload.kind === "newSession") {
          const modelId = typeof payload.modelId === "string" && payload.modelId ? payload.modelId : null;
          const modeId = typeof payload.modeId === "string" && payload.modeId ? payload.modeId : null;
          try {
            if (payload.chat) {
              // 聊天区：createChatSession 建行+打开（自动继承该 agent 最近
              // 的模型/档位），远程选中的项在返回的会话上覆盖落盘。
              const session = await telegramCreateChatSessionRef.current(payload.agentId);
              if (!session) {
                await telegramRemoteResult(t("app.tgChatCreateFailed"));
                return;
              }
              if (modelId || modeId) {
                const merged = {
                  preferredModel: modelId ?? session.preferredModel ?? null,
                  preferredMode: modeId ?? session.preferredMode ?? null,
                  preferredEffort: session.preferredEffort ?? null,
                  preferredEffortId: session.preferredEffortId ?? null,
                  preferredSpeed: session.preferredSpeed ?? null,
                  preferredAlwaysApprove: session.preferredAlwaysApprove ?? null,
                };
                setAvailableSessions((current) =>
                  current.map((s) =>
                    s.id === session.id
                      ? {
                          ...s,
                          preferredModel: merged.preferredModel,
                          preferredMode: merged.preferredMode,
                        }
                      : s,
                  ),
                );
                void updateSessionPrefs(session.id, merged).catch(() => undefined);
              }
              await telegramRemoteResult(t("app.tgCreated", { label: session.label }), session.id);
            } else {
              const session = await telegramCreateProjectSessionRef.current(
                payload.projectId || "",
                payload.agentId,
                undefined,
                modelId || modeId
                  ? {
                      preferredModel: modelId,
                      preferredMode: modeId,
                      preferredEffort: null,
                      preferredEffortId: null,
                      preferredSpeed: null,
                      preferredAlwaysApprove: null,
                    }
                  : null,
              );
              if (!session) {
                await telegramRemoteResult(t("app.tgSessionCreateFailed"));
                return;
              }
              await telegramRemoteResult(t("app.tgCreated", { label: session.label }), session.id);
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await telegramRemoteResult(t("app.tgCreateError", { message }));
          }
          return;
        }
        if (payload.kind === "setModel") {
          const sid = payload.sessionId;
          const row = sessionsRef.current.find((s) => s.id === sid);
          if (!row) {
            await telegramRemoteResult(t("app.tgSessionMissing"));
            return;
          }
          // 偏好先落盘：下一次 performSend 的配置回推会带上它。
          telegramPersistPrefsRef.current(sid, { preferredModel: payload.modelId });
          // 会话活着且空闲就直接推给 agent，不等下一条消息。
          const caps = capsByIdRef.current[sid];
          const status = sessionsRef.current.find((s) => s.id === sid)?.status;
          if (caps && status !== "running" && status !== "starting") {
            try {
              await updateAcpSession(sid, { model: payload.modelId });
            } catch {
              // 推不动就留给发送前的配置回推。
            }
          }
          await telegramRemoteResult(
            t("app.tgModelSwitched", { label: row.label, model: payload.modelLabel || payload.modelId }),
          );
        }
      })();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
    // 只订阅一次；回调和会话查找全部走 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Drain follow-ups when a turn frees the session (natural end or cancel).
  drainQueuedSendRef.current = (sessionId: string) => {
    void (async () => {
      if (flushingSendRef.current.has(sessionId)) return;
      const first = sendQueues.first(sessionId);
      if (!first || !ownsSendQueue(sessionId)) return;
      const status = sessionsRef.current.find((s) => s.id === sessionId)?.status;
      // Wait until the live turn slot is free.
      if (status === "running" || status === "starting") return;

      flushingSendRef.current.add(sessionId);
      try {
        await loadSessionTranscriptRef.current(sessionId);
        await sendQueues.deliver(sessionId, "pending", first.id, () => {
          const session = sessionsRef.current.find(s => s.id === sessionId);
          if (!session || !ownsSendQueue(sessionId) ||
              session.status === "running" || session.status === "starting") return false;
          if (!first.relay && first.agentId && first.agentId !== session.agentId) {
            showToast({ text: t("queue.changedAgent"), tone: "info" });
            return false;
          }
          return true;
        }, (next, delivery) => performSend(
          sessionId,
          next.composed,
          next.imageAttachments,
          next.composerSnap,
          {
            flushQueued: true,
            delivery,
            remote: next.remote,
            relay: next.relay,
            waitForTurn: next.waitForTurn,
            keepScroll: next.keepScroll,
          },
        ));
      } finally {
        flushingSendRef.current.delete(sessionId);
      }
    })();
  };

  // A5: per-item queue controls. pendingSendsRef stays the single source of
  // truth; every mutation bumps queuedStripTick so the strip re-renders and
  // the persistence effect (which depends on the tick) writes it out.
  const restoreQueuedSend = useLatestCallback((sid: string, id: string) => {
    const list = pendingSendsRef.current.get(sid);
    const index = list?.findIndex(item => item.id === id) ?? -1;
    const item = list?.[index];
    if (!list || !item?.retryDraft || item.paused !== "failed" || item.relay || item.remote) return;
    if (quotePinsById[sid]?.length || !restoreHeldDraft(sid, item.retryDraft)) {
      showToast({ text: t("queue.editBusy"), tone: "info" });
      return;
    }
    list.splice(index, 1);
    if (!list.length) pendingSendsRef.current.delete(sid);
    sendQueues.persist(sid);
  });

  const removeQueuedSend = useLatestCallback((sessionId: string, index: number) => {
    const list = pendingSendsRef.current.get(sessionId);
    const item = list?.[index];
    if (!list || !item) return;
    list.splice(index, 1);
    if (list.length === 0) pendingSendsRef.current.delete(sessionId);
    if (!sendQueues.persist(sessionId)) return;
    reportDelivery(item.relay, "withdrawn");
    showToast({
      text: t("app.queuedRemoved"),
      duration: 8000,
      action: {
        label: t("common.undo"),
        run: () => {
          const restored = pendingSendsRef.current.get(sessionId) ?? [];
          restored.splice(Math.min(index, restored.length), 0, item);
          pendingSendsRef.current.set(sessionId, restored);
          if (sendQueues.persist(sessionId)) reportDelivery(item.relay, "queued");
        },
      },
    });
  });

  const reorderQueuedSend = useLatestCallback((sessionId: string, from: number, to: number) => {
    const list = pendingSendsRef.current.get(sessionId);
    if (!list || from === to) return;
    if (from < 0 || to < 0 || from >= list.length || to >= list.length) return;
    const [moved] = list.splice(from, 1);
    if (!moved) return;
    list.splice(to, 0, moved);
    sendQueues.persist(sessionId);
  });

  const clearQueuedSends = useLatestCallback((sessionId: string) => {
    const list = pendingSendsRef.current.get(sessionId);
    if (!list?.length) return;
    pendingSendsRef.current.delete(sessionId);
    if (!sendQueues.persist(sessionId)) return;
    withdrawDeliveries(list);
    showToast({
      text: t("app.queueCleared"),
      duration: 8000,
      action: {
        label: t("common.undo"),
        run: () => {
          const current = pendingSendsRef.current.get(sessionId) ?? [];
          pendingSendsRef.current.set(sessionId, [...list, ...current]);
          if (sendQueues.persist(sessionId)) list.forEach(item => reportDelivery(item.relay, "queued"));
        },
      },
    });
  });

  const clearScheduledSends = useLatestCallback((sessionId: string, id?: string) => {
    const rows = scheduledSendsRef.current.get(sessionId) ?? [];
    const list = id ? rows.filter(item => item.id === id) : rows;
    if (!list.length) return;
    if (rows.length === list.length) scheduledSendsRef.current.delete(sessionId);
    else scheduledSendsRef.current.set(sessionId, rows.filter(item => item.id !== id));
    if (!sendQueues.persist(sessionId)) return;
    showToast({
      text: t(id ? "queue.cancelled" : "app.scheduledCleared"),
      duration: 8000,
      action: {
        label: t("common.undo"),
        run: () => {
          const current = scheduledSendsRef.current.get(sessionId) ?? [];
          if (list.some(item => item.atMs <= Date.now())) {
            showToast({ text: t("queue.timePassed"), tone: "info" });
            return;
          }
          scheduledSendsRef.current.set(sessionId, [...list, ...current].sort((a,b) => a.atMs - b.atMs));
          sendQueues.persist(sessionId);
        },
      },
    });
  });

  const sendQueuedSendNow = useLatestCallback((sessionId: string, index: number) => {
    const list = pendingSendsRef.current.get(sessionId);
    const item = list?.[index];
    if (!list || !item) return;
    if (olderHeadsRef.current[sessionId]?.problem) {
      showToast({ text: t("history.unavailable"), tone: "info" });
      return;
    }
    list.splice(index, 1);
    delete item.paused;
    item.waitForTurn = false;
    list.unshift(item);
    pendingSendsRef.current.set(sessionId, list);
    if (!sendQueues.persist(sessionId)) return;
    const status = sessionsRef.current.find((s) => s.id === sessionId)?.status;
    if (status === "running" || status === "starting") {
      void cancelLiveTurn(sessionId, { announce: false });
    } else {
      queueMicrotask(() => drainQueuedSendRef.current(sessionId));
    }
  });

  // Drain only after the idle status is committed. Reading sessionsRef from a
  // microtask right after setSessionStatusById can still see the pre-render
  // "running" value (React commits async updates on a later macrotask), which
  // made the drain above early-return and leave the queue stuck forever.
  // Watching committed transitions is deterministic — it also catches queue
  // items added while a flush was already in flight.
  const lastStatusByIdRef = useRef<Record<string, Session["status"]>>({});
  useEffect(() => {
    const seen = lastStatusByIdRef.current;
    for (const session of availableSessions) {
      const prev = seen[session.id];
      const now = session.status;
      if (prev === undefined) {
        seen[session.id] = now;
        continue;
      }
      if (prev === now) continue;
      seen[session.id] = now;
      const freesSlot =
        (prev === "running" || prev === "starting") && now !== "running" && now !== "starting";
      if (freesSlot) queueMicrotask(() => drainQueuedSendRef.current(session.id));
    }
  }, [availableSessions]);

  const cancelPathGrant = useCallback(() => {
    if (!pathGrantPrompt || pathGrantBusy) return;
    setPathGrantPrompt(null);
    pathGrantPrompt.finish(false);
  }, [pathGrantPrompt, pathGrantBusy]);

  const resolvePathGrant = useCallback(async () => {
    const prompt = pathGrantPrompt;
    if (!prompt || pathGrantBusy) return;
    setPathGrantBusy(true);
    const { sessionId, projectId, paths } = prompt;
    let granted = false;
    try {
      const dirs = [...new Set(paths.map(item => item.dir))];
      const result = await grantWorkspaceRoot(projectId, dirs, sessionId);
      if (result.restartNeeded) {
        try {
          await restartAcpProcess(sessionId, "configuration");
        } catch {
          showToast({ text: t("perm.reconnectFailed"), tone: "error" });
          return;
        }
      }
      granted = true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      pushDebug({ sessionId, level: "warn", source: "context", summary: "grant workspace root failed", detail });
      showToast({ text: t("perm.grantFailed"), tone: "error" });
    } finally {
      void refreshProjectContext(projectId);
      setPathGrantBusy(false);
      setPathGrantPrompt(null);
      prompt.finish(granted);
    }
  }, [pathGrantPrompt, pathGrantBusy, pushDebug, refreshProjectContext, restartAcpProcess, t]);

  const handleAddProject = async (path: string) => {
    const project = await addProject(path);
    if (projectIsClosing(project.id)) return "project.inUse" as const;
    let loaded: Session[];
    try {
      loaded = (await listProjectSessions(project.id)).map(asIdleOnLoad);
    } catch (error) {
      pushDebug({ level: "warn", source: "project", summary: "read project sessions failed", detail: String(error) });
      return "project.readFailed" as const;
    }
    if (projectIsClosing(project.id)) return "project.inUse" as const;
    const next = mergeProjectSessions(sessionsRef.current, loaded, project.id);
    sessionsRef.current = next;
    setAvailableSessions(current => mergeProjectSessions(current, loaded, project.id));
    setAvailableProjects(current => upsertProject(current, project));
    setOpenHereProjectId(project.id);
    const existing = recentProjectSession(next, project.id, currentSessionIdRef.current);
    if (existing) {
      openSession(existing);
    } else {
      try {
        await createSessionForProject(project.id, undefined, project);
      } catch (error) {
        pushDebug({ level: "warn", source: "project", summary: "open first conversation failed", detail: String(error) });
        return "project.chatFailed" as const;
      }
    }
    void refreshProjectContext(project.id);
  };

  const handleDeleteProject = async (projectId: string, ticket: number) => {
    const project = projectsRef.current.find(row => row.id === projectId);
    if (!project || projectId === CHAT_PROJECT_ID || projectIsClosing(projectId)) return;
    if (scanningProject.current === projectId || creatingProjectChats.current.has(projectId) || shelfRecovery.notice?.busy) {
      showToast({ text: t("project.changing"), tone: "info" });
      return;
    }
    const result = await removeProjectRegistration(projectId, {
      sessions: () => sessionsRef.current,
      block: ({ id }) => {
        if (!ownsAcpSession(id)) return "project.detached";
        if (editorFor(id).current || pendingDeletesRef.current.has(id)) return "project.unfinished";
        const signals = sessionPresentationSignals(id);
        if (signals?.scheduledSend || pendingSendsRef.current.get(id)?.length) return "project.pending";
        if (signals?.approvalPending || signals?.questionPending || signals?.activeBackgroundWork ||
          preparingPromptsRef.current.has(id) || flushingSendRef.current.has(id) ||
          reloadingSessionsRef.current.has(id) || acpBootstrapRef.current.has(id) ||
          [...delegateMetaRef.current.values()].some(meta => !meta.finished && meta.parentId === id)) {
          return "project.inUse";
        }
      },
      flush: id => isTauriRuntime() ? flushSessionTranscript(id) : Promise.resolve(true),
      unregister: id => deleteProjectApi(id, ticket),
    });
    if (!result.ok) {
      if (result.error) pushDebug({ level: "warn", source: "project", summary: "remove project failed", detail: String(result.error) });
      showToast({ text: t(result.reason), tone: result.reason === "project.removeFailed" ? "error" : "info" });
      return;
    }

    const { ids } = result;
    shelfRecovery.forgetProject(projectId);
    const remaining = sessionsRef.current.filter(session => session.projectId !== projectId);
    const removedFocus = ids.has(currentSessionIdRef.current);
    const after = closeTabs(surfaceTreeBase(), [...ids]).state;
    sessionsRef.current = remaining;
    setAvailableSessions(current => current.filter(session => session.projectId !== projectId));
    setAvailableProjects(current => current.filter(item => item.id !== projectId));
    lastClosedTabsRef.current = lastClosedTabsRef.current.filter(id => !ids.has(id));
    saveClosedTabs(lastClosedTabsRef.current);
    commitSplit(after);
    dropSessionRails(ids);
    deliveryIssues.forget(ids);
    setSessionUsageById(current => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
    for (const id of ids) {
      transcriptLoadedRef.current.delete(id);
      acpSeqBySessionRef.current.delete(id);
      acpSeqSeedRef.current.delete(id);
      forgetTurn(turns, id);
      void browserCloseTabsForSession(id).catch(() => 0);
    }
    if (removedFocus && !focusedSessionTabIndex(after)) {
      const next = remaining.find(row => tabIdsFromTree(after).includes(row.id));
      currentSessionIdRef.current = next?.id ?? "";
      setCurrentSessionId(next?.id ?? "");
      setCurrentProjectId(next?.projectId ?? "");
      setActiveModelId(null);
      setViewMode("clean");
      if (!openTabIds(after).length) {
        const fallback = remaining.find(row => !isDelegatedWorkerSession(row) && !row.presentation);
        if (fallback) openSession(fallback);
      }
    } else if (currentProjectIdRef.current === projectId && !focusedSessionTabIndex(after)) {
      setCurrentProjectId(remaining.find(row => row.id === currentSessionIdRef.current)?.projectId ?? "");
    }
    showToast({ text: t("project.removed", { name: project.name }), tone: "ok" });
  };

  const tabGhostHint = useMemo(
    () => ghostHintForDrop(tabDropPreview, { atMax: leafCount(splitState) >= MAX_PANES }),
    [tabDropPreview, splitState],
  );

  const handleTabDragPreview = (session: Session, clientX: number, clientY: number) => {
    const drop = hitTestTabDrop(session, clientX, clientY);
    if (dropKindsEqual(tabDropPreviewRef.current, drop)) return;
    tabDropPreviewRef.current = drop;
    setTabDropPreview(drop);
    setDropPanes(dropPanesRef.current);
  };

  const handleTabDragEnd = (session: Session, clientX: number, clientY: number, cancelled: boolean) => {
    const drop = cancelled
      ? ({ kind: "cancel", reason: "miss" } as const)
      : hitTestTabDrop(session, clientX, clientY);
    tabDropPreviewRef.current = null;
    setTabDropPreview(null);
    setDropPanes([]);
    if (cancelled || drop.kind === "cancel") return;
    if (drop.kind === "detach") {
      void handleTabPopOut(session, true);
      return;
    }
    // surfaceTreeBase(): a single pane holding a memo/doc tab is already a
    // tree — a flat migrate here would drop the surface tab.
    const tree = surfaceTreeBase();
    if (drop.kind === "split") {
      commitSplit(splitPane(tree, drop.paneId, drop.edge, session.id, { maxLeaves: MAX_PANES }));
      return;
    }
    if (drop.kind === "activate") {
      commitSplit(moveTab(tree, session.id, { kind: "activate", paneId: drop.paneId }));
      return;
    }
    if (drop.kind === "insert-tab") {
      commitSplit(moveTab(tree, session.id, { kind: "insert-tab", paneId: drop.paneId, index: drop.index }));
    }
  };

  // Surface tab drag (2026-11-18): same commit shape as session tabs. Detach
  // tears memo/document out into their own shell; browser drags out of the
  // window are a no-op (its child WebView lives in the main window).
  const handleSurfaceTabDragPreview = (tabId: string, clientX: number, clientY: number) => {
    const drop = hitTestTabDropByTabId(tabId, clientX, clientY);
    if (dropKindsEqual(tabDropPreviewRef.current, drop)) return;
    tabDropPreviewRef.current = drop;
    setTabDropPreview(drop);
    setDropPanes(dropPanesRef.current);
  };

  const detachSurfaceTab = (tabId: string, atCursor = false) => {
    const kind = splitTabKind(tabId);
    if (kind === "memo") {
      void openDetachedSurfaceWindow(
        { kind: "memo" },
        t("session.memoBox"),
        { atCursor },
      ).then((ok) => {
        if (ok) removeTabFromTree(MEMO_TAB_ID);
      });
      return;
    }
    if (kind === "document") {
      const path = documentTabPath(tabId);
      if (!path) return;
      void openDetachedSurfaceWindow(
        { kind: "document", path },
        path.split(/[\\/]/).pop() || path,
        { atCursor },
      ).then((ok) => {
        if (ok) void closeDocTab(path, true);
      });
    }
  };

  const handleSurfaceTabDragEnd = (tabId: string, clientX: number, clientY: number, cancelled: boolean) => {
    const drop = cancelled
      ? ({ kind: "cancel", reason: "miss" } as const)
      : hitTestTabDropByTabId(tabId, clientX, clientY);
    tabDropPreviewRef.current = null;
    setTabDropPreview(null);
    setDropPanes([]);
    if (cancelled || drop.kind === "cancel") return;
    if (drop.kind === "detach") {
      detachSurfaceTab(tabId, true);
      return;
    }
    const tree = surfaceTreeBase();
    if (drop.kind === "split") {
      commitSplit(splitPane(tree, drop.paneId, drop.edge, tabId, { maxLeaves: MAX_PANES }));
      return;
    }
    if (drop.kind === "activate") {
      commitSplit(moveTab(tree, tabId, { kind: "activate", paneId: drop.paneId }));
      return;
    }
    if (drop.kind === "insert-tab") {
      commitSplit(moveTab(tree, tabId, { kind: "insert-tab", paneId: drop.paneId, index: drop.index }));
    }
  };

  const newTabForSession = (session: Session) => {
    if (!currentSession || session.projectId === CHAT_PROJECT_ID) {
      void handleCreateChatSession();
    } else {
      void createSessionForProject(session.projectId || currentProject?.id || "");
    }
  };

  // ── 侧栏/标签栏稳定回调（审计 2026-10-24 P1-A）─────────────────────────
  // MemoProjectShelf / MemoSessionTabs 靠这些引用稳定的包装器在流式
  // eventsTick（20-50Hz）重渲时跳过整棵侧栏树。useLatestCallback 每次渲染
  // 把最新闭包写进 ref——引用不变、内容不过期，不引入过期闭包风险。
  const shelfStable = {
    onToggleDesktopNotify: useLatestCallback(() => {
      setDesktopNotifyOn((current) => {
        const next = !current;
        setDesktopNotifyEnabled(next);
        return next;
      });
    }),
    onToggleAutoHideClose: useLatestCallback(() => {
      setAutoHideOnClose(toggleAutoHideOnClose());
    }),
    onQuitApp: useLatestCallback(() => {
      void quitApp();
    }),
    onCollapse: useLatestCallback(() => setLeftCollapsed(true)),
    onExpand: useLatestCallback(() => setLeftCollapsed(false)),
    onToggleTheme: useLatestCallback(() => withViewTransition(() => {
      const next = scheme === "system" ? (theme === "white" ? "dark" : "light") : scheme === "light" ? "dark" : "light";
      // Paint the new palette inside the transition, not a frame later in the effect.
      document.documentElement.dataset.theme = next === "light" ? "white" : "dim";
      setScheme(next);
    })),
    onAppearanceOpenChange: useLatestCallback((open: boolean) => setAppearanceOpen(open)),
    onAppearanceStyleChange: useLatestCallback((next: Style) => withViewTransition(() => {
      document.documentElement.dataset.style = next === "classic" ? "classic" : "soft";
      setStyle(next);
    })),
    onAppearanceSchemeChange: useLatestCallback((next: Scheme) => withViewTransition(() => {
      const resolved = next === "light" ? "white" : next === "dark" ? "dim" : window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dim" : "white";
      document.documentElement.dataset.theme = resolved;
      setScheme(next);
    })),
    onAddProject: useLatestCallback(() => {
      if (shelfRecovery.notice?.projects) return shelfRecovery.notice.retry();
      setProjectDialogOpen(true);
    }),
    onNewSpaceSession: useLatestCallback(async (space: Space) => {
      try {
        await createSessionForProject(space.projectId, undefined, undefined, null, space);
      } catch (error) {
        showToast({ text: t("space.createFailed"), detail: String(error), tone: "error" });
      }
    }),
    onNewSession: useLatestCallback((projectId: string) => {
      createSessionForProject(projectId);
    }),
    onProjectSelect: useLatestCallback((projectId: string) => {
      if (projectIsClosing(projectId) || blockedByShelfRead(projectId)) return;
      const nextSession = recentProjectSession(availableSessions, projectId, currentSessionIdRef.current);
      if (nextSession) {
        openSession(nextSession);
      } else {
        // Selecting a project with no sessions should still get a usable dialog.
        void createSessionForProject(projectId);
      }
    }),
    onSessionSelect: useLatestCallback(openSession),
    onDeleteSession: useLatestCallback(deleteSession),
    onDeleteProject: useLatestCallback(handleDeleteProject),
    onProjectShelfChanged: useLatestCallback((project: Project) => {
      setAvailableProjects((current) =>
        current.map((item) => (item.id === project.id ? project : item)),
      );
    }),
    onOpenBeside: useLatestCallback(handleOpenBeside),
    onRevealProject: useLatestCallback((project: Project) => {
      void revealInFileManager(project.rootPath).catch(() => undefined);
    }),
    onNewChat: useLatestCallback(() => {
      void handleCreateChatSession();
    }),
    onOpenCommands: useLatestCallback(() => setPaletteOpen(true)),
    onOpenSettings: useLatestCallback(() => navigateSettings(settingsActive.current ? null : "general")),
    onHome: useLatestCallback(() => {
      setUsageActive(false);
      setDiffTabActive(false);
      setCouncilActive(false);
      leaveWorkspaceSurface();
      if (leftCollapsed) setLeftCollapsed(false);
    }),
    onUsage: useLatestCallback(() => openUsageTab()),
    onExportSession: useLatestCallback((session: Session) => {
      void handleExportTranscript(session);
    }),
    // P1-11: presentation lifecycle (settled/snoozed/archived) — the shelf
    // renders the menu items only when both callbacks exist.
    sessionPresentationSignals: useLatestCallback(sessionPresentationSignals),
    onSetSessionPresentation: useLatestCallback(handleSetSessionPresentation),
    onOpenCouncil: useLatestCallback(() => {
      leaveWorkspaceSurface();
      setCouncilOpen(true);
      setCouncilActive(true);
    }),
    onStaffSelect: useLatestCallback((member: Parameters<typeof staffController.select>[0]) => {
      void staffController.select(member);
    }),
    onToggleStaffPause: useLatestCallback(() => {
      void staffController.togglePause();
    }),
  };

  const tabStable = {
    onTabSelect: useLatestCallback(openSession),
    onTabClose: useLatestCallback(closeSessionTab),
    onCloseTabs: useLatestCallback(closeStripTabs),
    onNewTab: useLatestCallback(() => newTabForSession(displaySession)),
    closedTabItems: useLatestCallback(getClosedTabItems),
    onReopenClosedTab: useLatestCallback(reopenClosedTab),
    onTabPopOut: useLatestCallback((s: Session, viaDrag?: boolean) => void handleTabPopOut(s, viaDrag === true)),
    onTabMergeBack: useLatestCallback((s: Session, viaDrag?: boolean) => void handleMergeBack(s, viaDrag === true)),
    onTabDragPreview: useLatestCallback(handleTabDragPreview),
    onTabDragEnd: useLatestCallback(handleTabDragEnd),
    onCollapsedGroupsChange: useLatestCallback((keys: string[]) => {
      const pane = findPane(splitStateRef.current, splitStateRef.current.focusedPaneId);
      if (!pane) return;
      applyPaneCollapsedGroups(pane.id, keys);
    }),
    onSelectCouncilTab: useLatestCallback(() => {
      setCouncilActive(true);
      setUsageActive(false);
    }),
    onCloseCouncilTab: useLatestCallback(() => {
      setCouncilOpen(false);
      setCouncilActive(false);
    }),
    onSelectDiffTab: useLatestCallback(() => openDiffTab()),
    onCloseDiffTab: useLatestCallback(() => {
      setDiffTabOpen(false);
      setDiffTabActive(false);
    }),
    onSelectUsageTab: useLatestCallback(() => openUsageTab()),
    onCloseUsageTab: useLatestCallback(() => {
      setUsageOpen(false);
      setUsageActive(false);
    }),
  };

  /** A dialog beside `source` whose job is to look at it. */
  const createWatcherBeside = async (source: Session, agentId: string, choice?: ReviewModel) => {
    const agent = agentsRef.current.find(a => a.id === agentId && a.enabled && a.transport === "acp");
    if (!agent || !canSelectAgent(agentId)) throw new Error(t("app.agentUnavailable", { id: agentId }));
    const present = (id: string) => sessionsRef.current.some(s => s.id === id);
    const ready = await prepareReviewSession(source, agent, choice,
      () => present(source.id) && canSelectAgent(agentId) &&
        agentsRef.current.some(a => a.id === agentId && a.enabled), present);
    if (!ready) return null;
    const { session: row, caps } = ready;
    const publish = (current: Session[]) => [row, ...current.filter(s => s.id !== row.id)];
    sessionsRef.current = publish(sessionsRef.current);
    setAvailableSessions(publish);
    setCapsById(current => ({ ...current, [row.id]: caps }));
    if (window.innerWidth >= 1100) {
      const tree = leafCount(splitStateRef.current) > 1
        ? splitStateRef.current
        : migrateFromFlat(openSessionIdsRef.current, currentSessionIdRef.current);
      const pane = paneOfSession(tree, source.id)?.id ?? tree.focusedPaneId;
      const next = splitPane(tree, pane, "right", row.id, { maxLeaves: MAX_PANES });
      if (next === tree) openSession(row);
      else commitSplit(next);
    } else {
      openSession(row);
    }
    return ready;
  };

  const needsYouKey = [...new Set(promptAttention.map(prompt => prompt.sessionId))].join("|");
  const needsYouIds = useMemo(() => needsYouKey.split("|").filter(Boolean), [needsYouKey]);
  needsYouIdsRef.current = needsYouIds;

  const conversationLinks = useConversationLinks({
    mainWindow: !IS_DETACHED_WINDOW,
    projects: availableProjects,
    sessions: availableSessions,
    agents: availableAgents,
    visibleIds: visibleIdsFromTree(splitStateRef.current),
    openIds: openSessionIdsRef.current,
    eventsOf: (id) => eventsBySessionRef.current.get(id) ?? EMPTY_EVENTS,
    isStaffChat: isStaffChatSession,
    open: openSession,
    createWatcher: createWatcherBeside,
    send: async (sid, prepared, route) => {
      // The card must land on the dialog's history, not on an empty rail.
      await loadSessionTranscriptRef.current(sid);
      await performSend(sid, prepared.text, [], route ? {
        reviewRoute: route, modelId: route.model?.id, modelLabel: route.model?.label, modeId: route.mode,
      } : undefined, {
        remote: true,
        waitForTurn: true,
        relay: prepared,
      });
    },
  });

  const cancelSessionWorker = useLatestCallback(async (row: import("../lib/backgroundTasks").BackgroundTaskRow) => {
    const target = stopTarget(row);
    if (target?.type === "ledger") {
      const task = delegateTasksById.get(target.id);
      if (!task || task.chiefSessionId !== row.parentId || (task.workerSessionId ?? undefined) !== row.workerId
        || !["proposed", "starting", "running", "waiting_user"].includes(task.status)) throw new Error(t("crew.stale"));
      if (!(await delegationCancelTask(target.id)).ok) throw new Error(t("workbench.workerControlFailed"));
    } else if (target?.type === "manual") {
      const meta = delegateMetaRef.current.get(target.id);
      const queued = row.parentId && delegateRetries.queued.get(row.parentId)?.some(job => job.ticket === target.id);
      if (!queued && (!meta || meta.finished || meta.parentId !== row.parentId)) throw new Error(t("crew.stale"));
      stopDelegate(target.id);
    } else throw new Error(t("crew.stale"));
  });

  const renderConversation = (session: Session) => {
    const openWorker = (childId: string) => {
      const known = availableSessions.find((item) => item.id === childId);
      if (known) {
        if (
          !IS_DETACHED_WINDOW &&
          window.innerWidth >= 1100 &&
          !paneOfSession(splitStateRef.current, known.id)
        ) {
          handleOpenBeside(known, "right");
        } else {
          openSession(known);
        }
        return;
      }
      const loadWorker = session.projectId && session.projectId !== CHAT_PROJECT_ID
        ? listSessions(session.projectId)
        : listChatSessions();
      void loadWorker.then((sessions) => {
        const loaded = sessions.find((item) => item.id === childId);
        if (!loaded) {
          showToast({ text: t("workbench.workerGone"), tone: "error" });
          return;
        }
        const next = asIdleOnLoad(loaded);
        setAvailableSessions((current) => [
          next,
          ...current.filter((item) => item.id !== next.id),
        ]);
        if (
          !IS_DETACHED_WINDOW &&
          window.innerWidth >= 1100 &&
          !paneOfSession(splitStateRef.current, next.id)
        ) {
          handleOpenBeside(next, "right");
        } else {
          openSession(next);
        }
      }).catch(reportWorkerError);
    };
    void eventsTick[session.id];
    const events = eventsBySessionRef.current.get(session.id) ?? EMPTY_EVENTS;
    // A prompt only removes the composer once its card is actually on the rail;
    // hiding it for a card that never rendered leaves no way to answer.
    const ask = questions.find(item => item.prompt.sessionId === session.id);
    const plan = plans.find(item => item.prompt.sessionId === session.id);
    const askPrompt = ask?.prompt ?? null;
    const planApproval = plan?.prompt ?? null;
    const askOnRail = promptCardOnRail(events, askPrompt?.requestId);
    const planOnRail = promptCardOnRail(events, planApproval?.requestId);
    const hidesComposer = sessionHidesComposer(
      session.id,
      askOnRail ? askPrompt : null,
      planOnRail ? planApproval : null,
    );
    const allEvents = publishedEventsForView(session.id);
    const agent = agentForView(availableAgents, session.agentId);
    const caps = capsById[session.id] ?? null;
    const queuedSends = pendingSendsRef.current.get(session.id) ?? [];
    const scheduledSends = scheduledSendsRef.current.get(session.id) ?? [];
    const prefill = composerPrefills.find(item => item.sessionId === session.id);
    const ownerTask = staffController.tasks.find(
      (task) => task.workerSessionId === session.id,
    );
    const ownerGoal = ownerTask
      ? delegateGoalEventForStartedTask({
          sessionId: session.id,
          kind: "task.started",
          task: ownerTask,
        })
      : null;
    const conversationEvents = ownerGoal
      ? ensureDelegateGoalEvent(events, ownerGoal)
      : events;
    const ownerStaff = ownerTask?.staffId
      ? staffController.profiles.find((profile) => profile.staffId === ownerTask.staffId)
      : null;
    const lineageParentId =
      session.lineage?.relationship === "subagent"
        ? session.lineage.parentSessionId
        : null;
    const delegatedParent =
      (lineageParentId
        ? availableSessions.find((item) => item.id === lineageParentId) ?? null
        : null) ??
      (ownerTask &&
      !ownerStaff &&
      (session.origin === "agent-worker" || session.origin === "chief-worker")
        ? availableSessions.find((item) => item.id === ownerTask.chiefSessionId) ?? null
        : null);
    const staffChat = isStaffChatSession(session);
    const sessionStaff = staffForSession(staffController.profiles, session.id);
    const staffIdentity = staffChat
      ? sessionStaff
        ? { name: sessionStaff.name, title: sessionStaff.title }
        : staffChatIdentity(session.label, agent.label)
      : null;
    // 员工聊天的宿主能力：账本行（工作卡按 taskId 查活状态）、动作回调、首屏说明。
    const staffChatWork: StaffChatWork | null =
      staffChat && sessionStaff
        ? {
            tasks: staffTasksByStaffId.get(sessionStaff.staffId) ?? NO_STAFF_TASKS,
            projectName: staffProjectName,
            onOpen: openStaffTaskWorker,
            onReview: openStaffTaskWorker,
            onStop: stopStaffTask,
            onResume: resumeStaffTask,
            onOpenDeliverable: openStaffDeliverable,
            onExample: (text) => {
              requestPrefill({ sessionId: session.id, text });
              setComposerAutoFocus(true);
            },
            projects: sessionStaff.allowedProjects
              .filter((policy) => policy.enabled)
              .map((policy) => ({ projectId: policy.projectId, mode: policy.remoteMode })),
            onEditProfile: () => staffController.openEdit(sessionStaff),
          }
        : null;
    return (
      <ConversationEntry>
        <div className="conversation-surface" data-spec-session={session.id}>
        {delegatedParent ? (
          <div className="staff-worker-breadcrumb">
            <span>{t("agents.fromParent", { name: delegatedParent.label })}</span>
            <button type="button" onClick={() => openSession(delegatedParent)}>
              {t("agents.backToParent")}
            </button>
          </div>
        ) : null}
        {ownerStaff ? (
          <div className="staff-worker-breadcrumb">
            <span>
              {t("staff.workerFrom", { name: ownerStaff.name })}
            </span>
            <button
              type="button"
              onClick={() => {
                const member = staffController.roster.find(
                  (profile) => profile.staffId === ownerStaff.staffId,
                );
                if (member) void staffController.select(member);
              }}
            >
              {t("staff.backToStaff")}
            </button>
          </div>
        ) : null}
        {(session.origin === "chief-worker" || session.origin === "agent-worker") &&
        !teeNoticeDismissed[session.id] ? (
          <TeeLossNotice
            health={teeHealthBySession[session.id]}
            status={teeRetryBySession[session.id]}
            onRetry={() => void retryTeeBackfillRef.current(session.id)}
            onDismiss={() =>
              setTeeNoticeDismissed((current) => ({
                ...current,
                [session.id]: true,
              }))
            }
          />
        ) : null}
        {searchJump.busy && searchJump.sessionId === session.id && (
          <div className="search-location" role="status">
            <span>{t("palette.locating")}</span>
            <button type="button" onClick={searchJump.cancel}>{t("common.cancel")}</button>
          </div>
        )}
        <DeliveryNotice key={session.id} sessionId={session.id} store={deliveryIssues} retry={acpRetryRef} save={flushSessionTranscript} />
        {olderHeadsRef.current[session.id]?.problem && (
          <div className="conversation-history-error" role="alert">
            <span>{t(olderHeadsRef.current[session.id]?.problem === "incomplete" ? "history.incomplete" : "history.unavailable")}</span>
            <button type="button" disabled={olderHeadsRef.current[session.id]?.loading}
              onClick={() => void retryHistory(session.id)}>
              {t(olderHeadsRef.current[session.id]?.loading ? "history.retrying" : "history.reload")}
            </button>
          </div>
        )}
        <SessionView
          agent={agent}
          events={conversationEvents}
          delegateTasks={delegateTasksById}
          session={session}
          staffIdentity={staffIdentity}
          staffWork={staffChatWork}
          searchAnchor={searchJump.sessionId === session.id ? searchJump.anchor : null}
          olderCount={olderHeadsRef.current[session.id]?.problem ? 0 : olderHeadsRef.current[session.id]?.firstLine ?? 0}
          olderLoading={olderHeadsRef.current[session.id]?.loading ?? false}
          onLoadOlder={() => historyPager.previous(session.id)}
          webReplyWidthPercent={webReplyWidthPercent}
          onWebReplyWidthChange={(value) => {
            setWebReplyWidthPercent(value);
            window.localStorage.setItem("marionette-web-reply-width-percent", String(value));
          }}
          lastActivityAt={lastActivityById[session.id] ?? null}
          goal={goalBySession[session.id] ?? null}
          authBanner={agentBanner[agent.id]?.message ?? null}
          bannerKind={agentBanner[agent.id]?.kind ?? "auth"}
          onSignIn={
            agentAuthSpec(agent.id)?.login
              ? () => void handleAgentSignIn(agent.id)
              : undefined
          }
          signInBusy={signInBusy}
          onManageAgent={() => requestOpenSettings("agent-management")}
          onSessionStatusChange={handleSessionStatusChange}
          promptEditor={editorFor(session.id)}
          onEditResend={(anchor, text, keepHint) => handleEditResend(session.id, anchor, text, keepHint)}
          onForkReply={(anchor) => void handleForkFromReply(session.id, anchor)}
          onShareReply={
            conversationLinks.canShare(session)
              ? (text, at) => conversationLinks.openMenu(session, at, text)
              : undefined
          }
          receiptFor={conversationLinks.receiptFor}
          sendBack={conversationLinks.sendBackFor(session)}
          onOpenRelaySource={conversationLinks.openById}
          quotePins={quotePinsById[session.id] ?? []}
          onQuotePinsChange={(pins) => {
            setQuotePinsById((current) => ({ ...current, [session.id]: pins }));
          }}
          onInterrupt={() => void cancelLiveTurn(session.id, { announce: true })}
          projectId={session.projectId || currentProjectId}
          onFilesRestored={() => void refreshChangedFiles()}
          allEvents={allEvents}
          onSubtaskStop={stopDelegate}
          onAgentSubtaskStop={cancelWorker}
          onAgentSubtaskInterrupt={(taskId) => {
            void delegationInterruptTask(taskId).catch(reportWorkerError);
          }}
          onAgentSubtaskSend={async (taskId, text) => {
            await delegationSendTask(taskId, text, true);
          }}
          onAgentSubtaskOpen={openWorker}
          onSubtaskQuote={(summary) => {
            const block = `> ${summary.replace(/\n/g, "\n> ").slice(0, 2000)}\n\n`;
            requestPrefill({ sessionId: session.id, text: block });
          }}
          onSubtaskRetry={(childId) => {
            const startEv = (
              eventsBySessionRef.current.get(session.id) ?? EMPTY_EVENTS
            ).find(
              (e) =>
                e.type === "subtask_started" &&
                e.childSessionId === childId &&
                e.sessionId === session.id,
            );
            if (!startEv || startEv.type !== "subtask_started") return;
            const job = delegateRetries.enqueue({
              sourceId: childId,
              parentId: session.id,
              projectId: session.projectId || currentProjectId,
              agentId: startEv.agentId,
              agentLabel: startEv.agentLabel || startEv.agentId,
              modelId: startEv.modelId,
              prompt: startEv.prompt,
            });
            if (!job) {
              showToast({ text: t("workbench.retryBusy"), tone: "info" });
              return;
            }
            updateSessionEvents(session.id, current => [...current, retryCard(job)], { publish: true });
            drainDelegateQueueRef.current(session.id);
          }}
          streamPrompt={{
            liveAsk: askPrompt,
            planDraftOwner: planApproval,
            livePlan:
              planApproval?.sessionId === session.id
                ? {
                    ...planApproval,
                    planMarkdown:
                      planApproval.planMarkdown.trim() ||
                      (planBySessionId[planApproval.sessionId] ?? [])
                        .map((e, i) => {
                          const status = e.status ? ` [${e.status}]` : "";
                          return `${i + 1}. ${e.content}${status}`;
                        })
                        .join("\n"),
                  }
                : null,
            askBusy: ask?.busy,
            planBusy: plan?.busy,
            askFailed: ask?.failed,
            planFailed: plan?.failed,
            onAskSubmit: (answers, followUp) => void handleAskSubmit(askPrompt, answers, followUp),
            onAskDecline: () => void handleAskDecline(askPrompt),
            onPlanAnswer: (decision, feedback) => handlePlanApproval(planApproval, decision, feedback),
            onPlanPermissionChoose: (optionId) => void handlePlanPermissionChoose(planApproval, optionId),
          }}
        />
        </div>
        {conversationLinks.stripsFor(session)}
        <div className="composer-slot">
        {(queuedSends.length > 0 || scheduledSends.length > 0) && (
          <div className="composer-slot__notices">
            <PendingMessages key={session.id} session={session} agent={agent.label} revision={queuedStripTick}
              pending={queuedSends} scheduled={scheduledSends}
              send={sendQueuedSendNow} edit={restoreQueuedSend} remove={removeQueuedSend} reorder={reorderQueuedSend}
              clear={clearQueuedSends} cancel={clearScheduledSends} />
          </div>
        )}
        <div
          className={
            hidesComposer
              ? "composer-slot__input is-hidden"
              : "composer-slot__input"
          }
          aria-hidden={hidesComposer}
        >
        {!hidesComposer && <SessionWorkers key={session.id} sessionId={session.id}
          tasks={backgroundTasks} events={conversationEvents} onOpen={openWorker} onCancel={cancelSessionWorker} />}
        <Composer
          key={`${session.id}:${session.agentId}`}
          agent={agent}
          agents={availableAgents}
          sessionId={session.id}
          sessionStatus={session.status}
          staffMode={Boolean(staffIdentity)}
          staffName={staffIdentity?.name ?? null}
          staffTitle={staffIdentity?.title ?? null}
          onMemoSaved={() => {
            setMemoRevision((rev) => rev + 1);
            void memoList().then((rows) => setMemoCount(rows.length));
          }}
          contextUsage={sessionUsageById[session.id]}
          getSessionInfo={() => {
            // The focused dialog reuses the live fold the usage state already
            // drives; another pane's dialog is folded on demand (popover open).
            const stats =
              session.id === displaySession.id
                ? sessionStats
                : foldSessionStats(events, session.id, { settled: true, agentId: session.agentId });
            const lines = sessionChangeLines(events, session.id);
            const recovery = agent.transport !== "acp" || staffIdentity ? undefined
              : pendingHandoff(events, session.id) ? "handoff"
              : events.some(e => e.type === "user_message" && e.sessionId === session.id) ? "local"
              : undefined;
            return { stats, changeAdd: lines?.add ?? null, changeDel: lines?.del ?? null, recovery };
          }}
          onRestartAgentSession={handleRestartAgentSession}
          onReconnectAgent={handleReconnectAgent}
          reconnecting={reconnecting.has(session.id)}
          autoFocus={
            composerAutoFocus &&
            session.id === currentSessionId &&
            !hidesComposer
          }
          isFocused={session.id === currentSessionId}
          onEmptyActivate={() => {
            if ((session.id.startsWith("session-empty-") || !session.id) && canSelectAgent(session.agentId)) {
              void openPlaceholder(session.id, session.agentId);
            }
          }}
          onProviderKeysChanged={() => handleProviderKeysChanged(session.id)}
          capabilities={caps}
          prefill={prefill}
          onPrefill={resolvePrefill}
          imageAttachmentInjection={
            composerImageInjection?.sessionId === session.id
              ? {
                  token: composerImageInjection.token,
                  attachments: composerImageInjection.attachments,
                }
              : null
          }
          onImageAttachmentInjectionApplied={(token) => {
            setComposerImageInjection((current) =>
              current?.token === token ? null : current,
            );
          }}
          onImageAttachmentsChange={handleComposerImageAttachmentsChange}
          sessionPrefs={{
            preferredModel: session.preferredModel,
            preferredMode: session.preferredMode,
            preferredEffort: session.preferredEffort,
            preferredEffortId: session.preferredEffortId,
            preferredSpeed: session.preferredSpeed,
            preferredAlwaysApprove: session.preferredAlwaysApprove,
          }}
          onSessionPrefsChange={(patch: SessionComposerPrefs) => {
            persistComposerPrefs(session.id, patch);
          }}
          onAgentChange={(id) => void handleAgentChange(id, session.id)}
          conversations={conversationLinks.conversationsFor(session)}
          onPasteText={(text) => conversationLinks.notePaste(session, text)}
          onInterrupt={() => void cancelLiveTurn(session.id, { announce: true })}
          onSend={(text, droppedPaths, imageAttachments, opts, _sessionId, sendIntent, keepScroll) =>
            handleSend(text, droppedPaths, imageAttachments, opts, session.id, sendIntent, keepScroll)
          }
          onScheduleSend={(atMs, text, droppedPaths, imageAttachments, opts) =>
            handleScheduleSend(atMs, text, droppedPaths, imageAttachments, opts, session.id)
          }
          onActiveModelChange={session.id === currentSessionId ? setActiveModelId : undefined}
          sessionEvents={events}
          availableCommands={slashCommandsById[session.id] ?? null}
          onWarmAgent={() => warmAcp(session.id)}
          onEnsureAgentReady={async modelSwitch => {
            const active = sessionTransition(session.id);
            if ((active && !(modelSwitch && active.kind === "model")) ||
                sessionsRef.current.find(s => s.id === session.id)?.agentId !== agent.id) return false;
            if (agent.transport !== "acp") return true;
            try {
              await ensureAcpReady(session.id);
              return true;
            } catch {
              return false;
            }
          }}
          onSilentPrompt={(text) => sendSilentPrompt(session.id, text)}
        />
        </div>
        </div>
      </ConversationEntry>
    );
  };

  /** Browser page tabs owned by one pane, in tree order. */
  const browserPagesForPane = (
    leaf: import("../lib/splitWorkspace").PaneLeaf,
  ) =>
    leaf.tabIds
      .map((id) => browserTabPageId(id))
      .filter((id): id is string => Boolean(id))
      .map((pageId) => {
        const page = browserTabs.find((tab) => tab.id === pageId);
        if (!page) return null;
        const owner = page.ownerSessionId
          ? availableSessions.find((s) => s.id === page.ownerSessionId)?.label ??
            page.ownerSessionId
          : null;
        return {
          tabId: browserPageTabId(page.id),
          pageId: page.id,
          title:
            page.chosenId ||
            page.title ||
            page.origin ||
            page.url ||
            t("browser.tabTitle"),
          titleHint: [
            owner ? t("browser.ownerSession", { id: owner }) : null,
            page.title || page.url,
            page.url,
          ]
            .filter(Boolean)
            .join(" · "),
          status: page.status,
          grant: page.grant,
          pinned: page.pinned,
          openedByAgent: page.openedByAgent,
          lastActiveAtMs: page.lastUsedAtMs,
          active: leaf.activeTabId === browserPageTabId(page.id),
          onSelect: () => activateBrowserPage(page.id),
          onClose: () => closeBrowserPage(page.id),
        };
      })
      .filter((page): page is NonNullable<typeof page> => Boolean(page));

  const renderPaneTabs = (
    leaf: import("../lib/splitWorkspace").PaneLeaf,
    session: Session,
    atTop = false,
  ) => {
    const tabs = leaf.tabIds
      .map((id) => availableSessions.find((item) => item.id === id))
      .filter((item): item is Session => Boolean(item));
    const paneDocTabs = docTabs.filter((tab) =>
      leaf.tabIds.includes(documentSurfaceTabId(tab.path)),
    );
    const paneBrowserPages = browserPagesForPane(leaf);
    return (
      <SessionTabs
        openSessions={tabs}
        session={session}
        doneUnreadIds={doneUnreadIds}
        onTabSelect={(s) => {
          commitSplit(activateTab(splitStateRef.current, leaf.id, s.id));
          applyFocusedSession(s);
        }}
        onTabClose={closeSessionTab}
        onCloseTabs={closeStripTabs}
        titlebarDragRegion={atTop}
        onNewTab={() => {
          commitSplit(focusPane(splitStateRef.current, leaf.id));
          newTabForSession(session);
        }}
        closedTabItems={getClosedTabItems}
        onReopenClosedTab={reopenClosedTab}
        onRenameSession={handleRenameSession}
        onTabPopOut={
          IS_DETACHED_WINDOW ? undefined : (s, viaDrag) => void handleTabPopOut(s, viaDrag)
        }
        mergeDropActive={mergeTargetActive}
        onTabDragPreview={IS_DETACHED_WINDOW ? undefined : handleTabDragPreview}
        onTabDragEnd={IS_DETACHED_WINDOW ? undefined : handleTabDragEnd}
        ghostHint={tabGhostHint}
        onOpenBeside={IS_DETACHED_WINDOW ? undefined : handleOpenBeside}
        onWatch={IS_DETACHED_WINDOW ? undefined : conversationLinks.openMenu}
        onSurfaceTabDragPreview={IS_DETACHED_WINDOW ? undefined : handleSurfaceTabDragPreview}
        onSurfaceTabDragEnd={IS_DETACHED_WINDOW ? undefined : handleSurfaceTabDragEnd}
        onSurfaceTabPopOut={IS_DETACHED_WINDOW ? undefined : (tabId) => detachSurfaceTab(tabId)}
        memoTab={
          !leaf.tabIds.includes(MEMO_TAB_ID)
            ? undefined
            : {
                active: leaf.activeTabId === MEMO_TAB_ID,
                count: memoCount,
                onSelect: () => selectSurfaceTabInPane(leaf.id, MEMO_TAB_ID),
                onClose: closeMemoSurface,
              }
        }
        docTabs={
          paneDocTabs.length === 0
            ? undefined
            : paneDocTabs.map((tab) => ({
                path: tab.path,
                title: tab.title + (docDirtyPaths.has(tab.path) ? " *" : ""),
                titleHint: tab.path,
                active: leaf.activeTabId === documentSurfaceTabId(tab.path),
                onSelect: () => selectSurfaceTabInPane(leaf.id, documentSurfaceTabId(tab.path)),
                onClose: () => closeDocTab(tab.path),
              }))
        }
        browserPages={paneBrowserPages.length > 0 ? paneBrowserPages : undefined}
        projects={shelfProjects}
        collapsedGroups={leaf.collapsedGroups}
        onCollapsedGroupsChange={(keys) =>
          applyPaneCollapsedGroups(leaf.id, keys)
        }
      />
    );
  };

  /** Shared document page body. */
  const renderDocPage = (
    path: string,
    close: () => void,
    escToClose: boolean,
  ) => (
    <DocPage
      key={path}
      path={path}
      onClose={close}
      onQuote={(block) => prefillComposer(block)}
      onNavigate={openDocTab}
      onDirtyChange={(dirty) =>
        setDocDirtyPaths((current) => {
          if (dirty === current.has(path)) return current;
          const next = new Set(current);
          if (dirty) next.add(path);
          else next.delete(path);
          return next;
        })
      }
      compareAvailable={false}
      compareActive={false}
      escToClose={escToClose}
    />
  );

  /** Shared Memo Box page body. */
  const renderMemoBox = (close: () => void, embedded = false) => (
    <Suspense fallback={null}>
      <MemoBox
        onClose={close}
        embedded={embedded}
        revision={memoRevision}
        onChanged={setMemoCount}
        onUse={(picked, intent) => {
          // 开新对话 always lands in the shelf's 收纳盒 group; 整理成文档 keeps
          // targeting the project in view (falls back to the group when none is).
          const projectId = currentProjectId && currentProjectId !== CHAT_PROJECT_ID ? currentProjectId : null;
          const create =
            intent === "dialog" || !projectId
              ? handleCreateChatSession(undefined, { origin: "memo" })
              : createSessionForProject(projectId);
          void create.then((session) => {
            if (!session) return;
            requestPrefill({ sessionId: session.id, text: memoPrompt(picked, intent) });
          });
        }}
      />
    </Suspense>
  );

  /** One browser page body; the pane tab id carries the backend page id. */
  const renderBrowserPage = (tabId: string, embedded: boolean) => {
    const pageId = browserTabPageId(tabId);
    const page = pageId ? browserTabs.find((tab) => tab.id === pageId) : null;
    if (!page) return null;
    const pageHandoff =
      Object.values(browserHandoffs).find((request) => request.tabId === page.id) ??
      null;
    return (
      <Suspense fallback={null}>
        <BrowserPage
          key={page.id}
          tab={page}
          visible={tabDropPreview === null}
          embedded={embedded}
          onExit={leaveWorkspaceSurface}
          onSendToChat={sendBrowserPicksToChat}
          onClosePage={closeBrowserPage}
          onNewPage={(url) => {
            void browserOpenTab(url ?? "https://www.bing.com").then((result) => {
              if (result) activateBrowserPage(result.tabId);
            });
          }}
          handoff={pageHandoff}
          onHandoffRespond={respondBrowserHandoff}
          pickModes={browserPickModes}
          picksByTab={browserPicksByTab}
          setPickModes={setBrowserPickModes}
          setPicksByTab={setBrowserPicksByTab}
        />
      </Suspense>
    );
  };

  /** One dispatcher for session and surface tabs; single / split mounts differ only in scoping. */
  const renderPaneBody = (tabId: string, fallback: Session, embedded: boolean) => {
    const kind = splitTabKind(tabId);
    if (kind === "memo") return renderMemoBox(closeMemoSurface, embedded);
    if (kind === "document") {
      const path = documentTabPath(tabId);
      return path
        ? renderDocPage(path, () => closeDocTab(path, true), !embedded)
        : renderConversation(fallback);
    }
    if (kind === "browser") return renderBrowserPage(tabId, embedded);
    const session = availableSessions.find((item) => item.id === tabId);
    return renderConversation(session ?? fallback);
  };

  const singlePaneDropOverlay = (
    <SplitDropOverlay
      preview={tabDropPreview}
      panes={dropPanes}
      geometry="titlebar-plus-center"
      root={splitState.root}
    />
  );

  return (
    <main className={IS_DETACHED_WINDOW ? "app-shell" : "app-shell has-app-dock"}
      style={{ "--app-dock-width": DOCK_WIDTH + "px" } as CSSProperties}>
      {!IS_DETACHED_WINDOW && <nav className="app-dock" ref={setDockHost} aria-label={t("workspace.navigation")} />}
      <div
        {...(settingsSection ? { inert: "", "aria-hidden": true } : {})}
        className={`workspace-grid${leftCollapsed || IS_DETACHED_WINDOW ? " is-left-collapsed" : ""}${rightCollapsed ? " is-right-collapsed" : ""}${IS_DETACHED_WINDOW ? " is-detached" : ""}${workspaceSplit && !(councilOpen && !IS_DETACHED_WINDOW) ? " is-split-lifted" : ""}`}
        style={
          {
            "--left-panel-width": `${leftRail.width}px`,
            "--right-panel-width": `${rightRail.width}px`,
          } as CSSProperties
        }
      >
        {!IS_DETACHED_WINDOW && (
          <button
            className={leftCollapsed && doneUnreadIds.size ? "rail-toggle rail-toggle--left is-done" : "rail-toggle rail-toggle--left"}
            type="button"
            aria-expanded={!leftCollapsed}
            aria-label={t(leftCollapsed ? "palette.expandLeft" : "palette.collapseLeft")}
            title={leftCollapsed && doneUnreadIds.size ? t("app.doneUnreadHint") :
              t(leftCollapsed ? "palette.expandLeft" : "palette.collapseLeft")}
            onClick={() => setLeftCollapsed(!leftCollapsed)}
          >
            <PanelLeft size={15} strokeWidth={1.6} aria-hidden />
          </button>
        )}
        {/* Left sidebar: full height (spans both rows) */}
        <aside className={leftCollapsed || IS_DETACHED_WINDOW ? "left-rail is-collapsed" : "left-rail"}
          {...(leftCollapsed || IS_DETACHED_WINDOW ? { inert: "" } : {})}
          aria-label={t("workspace.sidebar")}>
          {!IS_DETACHED_WINDOW && (
          <MemoProjectShelf
            dockHost={dockHost}
            dockPage={settingsSection ? "settings" : usageActive ? "usage" : councilActive ? "council" : memoActive ? "memo" : "home"}
            leaveSettings={settingsNav.leave}
            onHome={shelfStable.onHome}
            onUsage={shelfStable.onUsage}
            spaces={projectSpaces}
            onNewSpaceSession={shelfStable.onNewSpaceSession}
            recovery={shelfRecovery.notice}
            agents={availableAgents}
            projects={shelfProjects}
            sessions={shelfVisibleSessions}
            currentProjectId={currentProjectId}
            currentSessionId={displaySession.id}
            doneUnreadIds={doneUnreadIds}
            pinnedProjectId={openHereProjectId}
            collapsed={leftCollapsed}
            theme={theme}
            desktopNotifyEnabled={desktopNotifyOn}
            onToggleDesktopNotify={shelfStable.onToggleDesktopNotify}
            onCollapse={shelfStable.onCollapse}
            onExpand={shelfStable.onExpand}
            onToggleTheme={shelfStable.onToggleTheme}
            appearanceOpen={appearanceOpen}
            onAppearanceOpenChange={shelfStable.onAppearanceOpenChange}
            appearanceStyle={style}
            onAppearanceStyleChange={shelfStable.onAppearanceStyleChange}
            appearanceScheme={scheme}
            onAppearanceSchemeChange={shelfStable.onAppearanceSchemeChange}
            appearanceCompactWhenMaximized={compactWhenMaximized}
            onAppearanceCompactWhenMaximizedChange={setCompactWhenMaximized}
            onAddProject={shelfStable.onAddProject}
            onNewSession={shelfStable.onNewSession}
            onProjectSelect={shelfStable.onProjectSelect}
            onSessionSelect={shelfStable.onSessionSelect}
            onOpenBeside={shelfStable.onOpenBeside}
            externalScanning={externalScanning}
            onRefreshExternal={handleRefreshExternal}
            onDeleteSession={shelfStable.onDeleteSession}
            onDeleteProject={shelfStable.onDeleteProject}
            onProjectShelfChanged={shelfStable.onProjectShelfChanged}
            onRenameSession={handleRenameSession}
            onSuspendSession={handleSuspendSession}
            onToggleSessionPin={handleToggleSessionPin}
            onToggleSessionMute={handleToggleSessionMute}
            onToggleSessionUnread={handleToggleSessionUnread}
            onOpenSessionInBackground={handleOpenSessionInBackground}
            onReorderProjects={handleReorderProjects}
            onRevealProject={shelfStable.onRevealProject}
            defaultFolderPath={defaultFolderPath}
            chatSessions={shelfVisibleChatSessions}
            memoSessions={shelfVisibleMemoSessions}
            onChatSessionSelect={openChatSession}
            onNewChat={shelfStable.onNewChat}
            onOpenCommands={shelfStable.onOpenCommands}
            onOpenSettings={shelfStable.onOpenSettings}
            onExportSession={shelfStable.onExportSession}
            sessionPresentationSignals={shelfStable.sessionPresentationSignals}
            needsYouIds={needsYouIds}
            workerSessions={shelfVisibleWorkerSessions}
            onSetSessionPresentation={shelfStable.onSetSessionPresentation}
            memoCount={memoCount}
            onOpenMemo={activateMemoSurface}
            onOpenCouncil={IS_DETACHED_WINDOW ? undefined : shelfStable.onOpenCouncil}
            staffRoster={staffController.roster}
            staffPaused={staffController.paused}
            onStaffSelect={shelfStable.onStaffSelect}
            onHireStaff={staffController.openHire}
            onToggleStaffPause={shelfStable.onToggleStaffPause}
          />
          )}
          {!leftCollapsed && !IS_DETACHED_WINDOW && <RailResizer rail={leftRail} />}
        </aside>

        <ToastStack />
        {conversationLinks.menuNode}
        {searchJump.excerpt && <SearchExcerpt excerpt={searchJump.excerpt} onClose={searchJump.clear} />}
        {paletteOpen && (
          <CommandPalette
            sessions={projectOnlySessions.filter(
              (session) =>
                session.presentation?.state !== "archived" &&
                !pendingDeleteIds.has(session.id),
            )}
            chatSessions={[...chatSessions, ...memoSessions].filter(
              (session) =>
                session.presentation?.state !== "archived" &&
                !pendingDeleteIds.has(session.id),
            )}
            bodySearch={(query, run) =>
              transcriptSearch(
                query,
                [...projectOnlySessions, ...chatSessions, ...memoSessions]
                  .filter(s => s.presentation?.state !== "archived" && !pendingDeleteIds.has(s.id))
                  .sort((a, b) => sessionRecency(b) - sessionRecency(a))
                  .map(({ id, label }) => ({ id, label })),
                12,
                run,
              )
            }
            onOpenBodyHit={searchJump.open}
            sessionLabelById={(id) =>
              projectOnlySessions.find((s) => s.id === id)?.label ??
              chatSessions.find((s) => s.id === id)?.label ??
              memoSessions.find((s) => s.id === id)?.label ??
              id
            }
            projects={shelfProjects}
            currentSessionId={displaySession.id}
            doneUnreadIds={doneUnreadIds}
            agentLabel={(agentId) => availableAgents.find((a) => a.id === agentId)?.label ?? agentId}
            onOpenSession={openSession}
            onOpenChat={openChatSession}
            onSelectProject={shelfStable.onProjectSelect}
            onClose={() => setPaletteOpen(false)}
            actions={[
              // 前两项固定：开始使用（引导）与模型设置（2026-11-27 用户定案）。
              {
                id: "getting-started",
                label: t("guide.paletteLabel"),
                hint: t("guide.paletteHint"),
                group: "settings",
                run: () => setGettingStartedOpen(true),
              },
              {
                id: "open-settings",
                label: t("palette.openSettings"),
                hint: t("palette.openSettingsHint"),
                primary: true,
                group: "settings",
                run: () => requestOpenSettings("general"),
              },
              {
                id: "model-settings",
                label: t("models.settingsTitle"),
                hint: t("shelf.modelsAndSourcesHint"),
                primary: true,
                group: "settings",
                run: () => openModelSettings(),
              },
              {
                id: "agent-management",
                label: t("agents.manage"),
                hint: t("agents.manageHint"),
                group: "settings",
                run: () => requestOpenSettings("agent-management"),
              },
              {
                id: "delegation-routing",
                label: t("palette.delegationRouting"),
                hint: t("palette.delegationRoutingHint"),
                primary: true,
                group: "settings",
                run: () => requestOpenSettings("agents"),
              },
              {
                id: "cheap-text-settings",
                label: t("palette.cheapTextSettings"),
                hint: t("palette.cheapTextSettingsHint"),
                group: "settings",
                run: () => requestOpenSettings("text"),
              },
              ...staffController.roster.map((member) => ({
                id: "staff-" + member.staffId,
                label: member.name + " · " + member.title,
                hint: t("staff.group"),
                group: "staff" as const,
                run: () => void staffController.select(member),
              })),
              ...(currentProjectId && currentProjectId !== CHAT_PROJECT_ID
                ? [
                    {
                      id: "new-session",
                      label: t("palette.newSessionInProject"),
                      hint: availableProjects.find((p) => p.id === currentProjectId)?.name,
                      primary: true,
                      group: "create" as const,
                      run: () => void createSessionForProject(currentProjectId),
                    },
                  ]
                : []),
              ...(currentSession && conversationLinks.canShare(currentSession)
                ? [
                    {
                      id: "watch-conversation",
                      label: t("links.paletteWatch"),
                      hint: t("links.paletteWatchHint"),
                      group: "create" as const,
                      run: () =>
                        conversationLinks.openMenu(currentSession, {
                          x: window.innerWidth / 2 - 110,
                          y: window.innerHeight / 3,
                        }),
                    },
                  ]
                : []),
              { id: "new-chat", label: t("palette.newChat"), primary: true, group: "create", run: () => void handleCreateChatSession() },
              {
                // 插件：装一次全 agent 生效（docs/plans/plan-plugin-layer.md）。
                // 右栏「共享」的插件卡与设置 › 插件是同一份；Ctrl K 先切到
                // 共享标签再滚到卡片（折叠区直接 scrollTo 会落空）。
                id: "open-universal-plugins",
                label: t("allPlugins.paletteOpen"),
                hint: t("allPlugins.paletteOpenHint"),
                group: "workspace",
                run: () => {
                  setRightCollapsed(false, false);
                  window.setTimeout(() => {
                    window.dispatchEvent(new CustomEvent("marionette:reveal-plugins"));
                  }, 160);
                },
              },
              {
                id: "open-council",
                label: t("council.paletteOpen"),
                hint: t("council.paletteOpenHint"),
                group: "workspace",
                run: () => {
                  leaveWorkspaceSurface();
                  setCouncilOpen(true);
                  setCouncilActive(true);
                },
              },
              {
                id: "open-memo",
                label: t("palette.openMemo"),
                hint: t("palette.openMemoHint"),
                primary: true,
                group: "workspace",
                run: () => {
                  activateMemoSurface();
                },
              },
              {
                id: "open-telegram",
                label: t("palette.openTelegram"),
                hint: t("palette.openTelegramHint"),
                group: "settings",
                run: () => requestOpenSettings("remote"),
              },
              {
                id: "open-model-share",
                label: t("palette.openModelShare"),
                hint: t("palette.openModelShareHint"),
                group: "workspace",
                run: () => {
                  if (leftCollapsed) setLeftCollapsed(false, false);
                  window.setTimeout(() => requestOpenEngine(), leftCollapsed ? 80 : 0);
                },
              },
              {
                id: "open-notify",
                label: t("palette.openNotify"),
                hint: t("palette.openNotifyHint"),
                group: "settings",
                run: () => requestOpenSettings("notify"),
              },
              {
                id: "open-proxy",
                label: t("palette.openProxy"),
                hint: t("palette.openProxyHint"),
                group: "settings",
                run: () => requestOpenSettings("proxy"),
              },
              {
                // Token 用量分析:主界面不加按钮。普通窗口开伪标签页;
                id: "open-usage-analysis",
                label: t("usageLedger.paletteOpen"),
                hint: t("usageLedger.paletteOpenHint"),
                primary: true,
                group: "workspace",
                run: () => {
                  if (IS_DETACHED_WINDOW) {
                    setUsageDialogOpen(true);
                    return;
                  }
                  openUsageTab();
                },
              },
              {
                id: "diagnose-with-agent",
                label: t("palette.diagnoseWithAgent"),
                hint: t("palette.diagnoseWithAgentHint"),
                group: "settings",
                run: () => void diagnoseWithAgent(),
              },
              {
                id: "export-diagnostics",
                label: t("palette.exportDiagnostics"),
                hint: t("palette.exportDiagnosticsHint"),
                group: "settings",
                run: openDiagnosticDialog,
              },
              ...(!memoActive && !councilActive && displaySession.id && !displaySession.id.startsWith("session-empty-")
                ? [
                    {
                      id: "export-transcript",
                      label: t("export.paletteAction"),
                      hint: "Markdown",
                      group: "workspace" as const,
                      run: () => void handleExportTranscript(),
                    },
                    {
                      id: "find-in-conversation",
                      label: t("find.paletteOpen"),
                      hint: "Ctrl F",
                      group: "workspace" as const,
                      run: () => {
                        window.dispatchEvent(
                          new CustomEvent("marionette:open-find", { detail: { sessionId: displaySession.id } }),
                        );
                      },
                    },
                  ]
                : []),
              {
                id: "new-browser-tab",
                label: t("palette.newBrowserTab"),
                group: "workspace",
                run: () => {
                  void browserOpenTab("https://www.bing.com").then((result) => {
                    if (result) activateBrowserPage(result.tabId);
                  });
                },
              },
              {
                id: "dev-server-preview-mode",
                label: t("browser.devServerPreference", {
                  mode: t(`browser.devServerMode.${readDevServerPreference()}` as never),
                }),
                hint: t("browser.devServerPreferenceHint"),
                group: "settings",
                run: () => {
                  const current = readDevServerPreference();
                  const next = current === "open" ? "off" : current === "off" ? "notify" : "open";
                  saveDevServerPreference(next);
                  showToast({
                    text: t("browser.devServerChanged", {
                      mode: t(`browser.devServerMode.${next}` as never),
                    }),
                  });
                },
              },
              {
                id: "agent-tab-idle-mode",
                label: t("browser.idleTabsPreference", {
                  mode:
                    readBrowserIdleMinutes() === 0
                      ? t("browser.idleTabsNever")
                      : t("browser.idleTabsMinutes", {
                          minutes: readBrowserIdleMinutes(),
                        }),
                }),
                hint: t("browser.idleTabsPreferenceHint"),
                group: "settings",
                run: () => {
                  const next = nextBrowserIdleMinutes(readBrowserIdleMinutes());
                  saveBrowserIdleMinutes(next);
                  showToast({
                    text: t("browser.idleTabsChanged", {
                      mode:
                        next === 0
                          ? t("browser.idleTabsNever")
                          : t("browser.idleTabsMinutes", { minutes: next }),
                    }),
                  });
                },
              },
              {
                id: "cleanup-agent-tabs",
                label: t("browser.cleanupIdleNow"),
                hint: t("browser.cleanupIdleNowHint"),
                group: "workspace",
                run: () => {
                  const configured = readBrowserIdleMinutes();
                  const minutes = configured === 0 ? 10 : configured;
                  const keep = [
                    ...visibleBrowserPageIdsRef.current,
                    ...Object.values(browserHandoffsRef.current).map(
                      (request) => request.tabId,
                    ),
                  ].filter((id): id is string => Boolean(id));
                  void browserCleanupIdleTabs(minutes, keep).then((closed) => {
                    showToast({
                      text:
                        closed.length === 0
                          ? t("browser.cleanupIdleNone")
                          : t("browser.cleanupIdleClosed", {
                              count: closed.length,
                            }),
                    });
                  });
                },
              },
              {
                id: "computer-share",
                label: t("palette.computerShare"),
                group: "workspace",
                run: () => requestOpenSettings("computer"),
              },
              {
                id: "add-project",
                label: t("palette.addProject"),
                group: "create",
                run: () => {
                  setProjectDialogOpen(true);
                },
              },
              ...(lastClosedTabsRef.current.length > 0
                ? [
                    {
                      id: "reopen-tab",
                      label: t("palette.reopenTab"),
                      hint: "Ctrl Shift T",
                      group: "workspace" as const,
                      run: () => {
                        const id = lastClosedTabsRef.current[0];
                        const session = availableSessions.find((s) => s.id === id);
                        if (!session) return;
                        lastClosedTabsRef.current = lastClosedTabsRef.current.slice(1);
                        saveClosedTabs(lastClosedTabsRef.current);
                        openSession(session);
                      },
                    },
                  ]
                : []),
              {
                id: "toggle-left",
                label: leftCollapsed ? t("palette.expandLeft") : t("palette.collapseLeft"),
                group: "workspace",
                run: () => setLeftCollapsed(!leftCollapsed),
              },
              {
                id: "toggle-right",
                label: rightCollapsed ? t("v2dialogs.expandRight") : t("v2dialogs.collapseRight"),
                group: "workspace",
                run: () => setRightCollapsed(!rightCollapsed),
              },
              {
                id: "appearance",
                label: t("palette.openAppearance"),
                hint: t("palette.openAppearanceHint"),
                group: "settings",
                run: () => setAppearanceOpen(true),
              },
              {
                id: "theme",
                label: t("palette.toggleTheme"),
                group: "settings",
                run: () =>
                  withViewTransition(() => {
                    const next = scheme === "system" ? (theme === "white" ? "dark" : "light") : scheme === "light" ? "dark" : "light";
                    document.documentElement.dataset.theme = next === "light" ? "white" : "dim";
                    setScheme(next);
                  }),
              },
              {
                id: "language",
                // Bilingual label so the entry stays searchable in both locales.
                label: t("palette.languageSwitch"),
                group: "settings",
                run: () => void applyLocale(nextLocale(getLocale())),
              },
              {
                id: "auto-hide-close",
                label: autoHideOnClose
                  ? t("palette.closeBehaviorHide")
                  : t("palette.closeBehaviorExit"),
                group: "system",
                run: shelfStable.onToggleAutoHideClose,
              },
              {
                id: "toggle-delegation",
                label: delegationKitOn
                  ? t("palette.delegationOn")
                  : t("palette.delegationOff"),
                hint: delegationKitOn
                  ? t("palette.delegationOnHint")
                  : t("palette.delegationOffHint"),
                group: "settings",
                run: () => {
                  const next = !delegationKitOn;
                  setDelegationKitOn(next);
                  void setDelegationEnabled(next).catch(() => undefined);
                },
              },
              {
                id: "quit-app",
                label: t("palette.quitApp"),
                hint: t("palette.quitAppHint"),
                group: "system",
                run: shelfStable.onQuitApp,
              },
            ]}
          />
        )}

        <GettingStartedGuide
          agents={availableAgents}
          firstRun={firstRun}
          open={gettingStartedOpen}
          suspended={!!settingsSection}
          onClose={() => { setGettingStartedOpen(false); setFirstRun(false); }}
          onCreateChat={async (id) => {
            const created = await handleCreateChatSession(id);
            return created?.agentId === id;
          }}
        />

        {diagnosticOpen && diagnosticSnapshot && (
          <Suspense fallback={null}>
            <DiagnosticDialog
              uiState={diagnosticSnapshot}
              onClose={() => {
                setDiagnosticOpen(false);
                setDiagnosticSnapshot(null);
              }}
            />
          </Suspense>
        )}

        {/* Shared titlebar across center + right columns */}
        <div className="workspace-titlebar">
          {!workspaceSplit ? (
          <MemoSessionTabs
            projectFilterId={IS_DETACHED_WINDOW ? undefined : displaySession.projectId}
            onProjectFilterChange={IS_DETACHED_WINDOW ? undefined : shelfStable.onProjectSelect}
            openSessions={openSessions}
            session={displaySession}
            doneUnreadIds={doneUnreadIds}
            onTabSelect={tabStable.onTabSelect}
            onTabClose={tabStable.onTabClose}
            onCloseTabs={tabStable.onCloseTabs}
            onNewTab={tabStable.onNewTab}
            closedTabItems={tabStable.closedTabItems}
            onReopenClosedTab={tabStable.onReopenClosedTab}
            onRenameSession={handleRenameSession}
            onTabPopOut={
              IS_DETACHED_WINDOW
                ? undefined
                : tabStable.onTabPopOut
            }
            onTabMergeBack={
              IS_DETACHED_WINDOW
                ? tabStable.onTabMergeBack
                : undefined
            }
            mergeDropActive={IS_DETACHED_WINDOW ? false : mergeTargetActive}
            detachedMode={IS_DETACHED_WINDOW}
            onTabDragPreview={IS_DETACHED_WINDOW ? undefined : tabStable.onTabDragPreview}
            onTabDragEnd={IS_DETACHED_WINDOW ? undefined : tabStable.onTabDragEnd}
            ghostHint={tabGhostHint}
            onOpenBeside={IS_DETACHED_WINDOW ? undefined : shelfStable.onOpenBeside}
            titlebarDragRegion
            onSurfaceTabDragPreview={IS_DETACHED_WINDOW ? undefined : handleSurfaceTabDragPreview}
            onSurfaceTabDragEnd={IS_DETACHED_WINDOW ? undefined : handleSurfaceTabDragEnd}
            onSurfaceTabPopOut={IS_DETACHED_WINDOW ? undefined : (tabId) => detachSurfaceTab(tabId)}
            memoTab={
              IS_DETACHED_WINDOW || !focusedPane?.tabIds.includes(MEMO_TAB_ID)
                ? undefined
                : {
                    active: memoActive,
                    count: memoCount,
                    onSelect: activateMemoSurface,
                    onClose: closeMemoSurface,
                  }
            }
            councilTab={
              IS_DETACHED_WINDOW || !councilOpen
                ? undefined
                : {
                    active: councilActive,
                    onSelect: () => {
                      setCouncilActive(true);
                      setUsageActive(false);
                    },
                    onClose: () => {
                      setCouncilOpen(false);
                      setCouncilActive(false);
                    },
                  }
            }
            diffTab={
              IS_DETACHED_WINDOW || !diffTabOpen
                ? undefined
                : {
                    active: diffTabActive,
                    count: changedFiles.length,
                    onSelect: () => openDiffTab(),
                    onClose: () => {
                      setDiffTabOpen(false);
                      setDiffTabActive(false);
                    },
                  }
            }
            usageTab={
              IS_DETACHED_WINDOW || !usageOpen
                ? undefined
                : {
                    active: usageActive,
                    onSelect: () => openUsageTab(),
                    onClose: () => {
                      setUsageOpen(false);
                      setUsageActive(false);
                    },
                  }
            }
            docTabs={
              IS_DETACHED_WINDOW || docTabs.length === 0
                ? undefined
                : docTabs
                    .filter((tab) =>
                      focusedPane?.tabIds.includes(documentSurfaceTabId(tab.path)),
                    )
                    .map((tab) => ({
                      path: tab.path,
                      title: tab.title + (docDirtyPaths.has(tab.path) ? " *" : ""),
                      titleHint: tab.path,
                      active: activeDocPath === tab.path,
                      onSelect: () =>
                        selectSurfaceTabInPane(
                          splitStateRef.current.focusedPaneId,
                          documentSurfaceTabId(tab.path),
                        ),
                      onClose: () => closeDocTab(tab.path),
                    }))
            }
            browserPages={
              IS_DETACHED_WINDOW || !focusedPane
                ? undefined
                : (() => {
                    const pages = browserPagesForPane(focusedPane);
                    return pages.length > 0 ? pages : undefined;
                  })()
            }
            projects={shelfProjects}
            collapsedGroups={focusedPane?.collapsedGroups}
            onCollapsedGroupsChange={tabStable.onCollapsedGroupsChange}
          />
          ) : (
            <>
              {councilOpen && !IS_DETACHED_WINDOW && (
                <div
                  className={`editor-tab is-council${councilActive ? " is-active" : ""}`}
                  role="tab"
                  aria-selected={councilActive}
                  data-tauri-drag-region="false"
                >
                  <button
                    className="editor-tab__select"
                    type="button"
                    title={t("council.shelfEntryTitle")}
                    onClick={() => setCouncilActive(true)}
                  >
                    <UsersRound size={12} />
                    <span>{t("council.shelfEntry")}</span>
                  </button>
                  <button
                    className="pill-action pill-action--icon pill-action--sm editor-tab__close"
                    type="button"
                    title={t("council.closeTab")}
                    aria-label={t("council.closeTab")}
                    onClick={() => {
                      setCouncilOpen(false);
                      setCouncilActive(false);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              {/* memo / document / browser tabs live in the pane strips now
                  (2026-11-18) — the multi-pane titlebar keeps only the
                  full-page takeovers. */}
              <div className="workspace-titlebar__fill" data-tauri-drag-region />
            </>
          )}
          <div className="workspace-titlebar__spacer" data-tauri-drag-region />
          <WindowControls>
            <button
              className="rail-toggle rail-toggle--right"
              type="button"
              aria-expanded={!rightCollapsed}
              aria-label={t(rightCollapsed ? "v2dialogs.expandRight" : "v2dialogs.collapseRight")}
              title={t(rightCollapsed ? "v2dialogs.expandRight" : "v2dialogs.collapseRight")}
              onClick={() => setRightCollapsed(!rightCollapsed)}
            >
              <PanelRight size={15} strokeWidth={1.6} aria-hidden />
            </button>
          </WindowControls>
        </div>

        {/* Center workspace */}
        <section
          className={`center-workspace${centerUsesSingleSurface ? " is-split" : ""}${mergeTargetActive ? " is-merge-target" : ""}`}
          aria-label={t("workspace.active")}
        >
          {councilActive && !IS_DETACHED_WINDOW ? (
            // 圆桌 as a tab page: only the conversation-flow column switches
            // (shelf and context panel stay). Esc / × closes the tab.
            <div className="council-tab-page" aria-label={t("council.pageLabel")}>
              <Suspense fallback={null}>
                <CouncilPage
                  onClose={() => {
                    setCouncilOpen(false);
                    setCouncilActive(false);
                  }}
                />
              </Suspense>
            </div>
          ) : diffTabActive && !IS_DETACHED_WINDOW ? (
            <div className="diff-tab-page" aria-label={t("v2pages.diffTab")}>
              <Suspense fallback={null}>
                <DiffPage
                  projectId={currentProjectId && currentProjectId !== CHAT_PROJECT_ID ? currentProjectId : null}
                  projectRoot={currentProject?.rootPath ?? null}
                  files={changedFiles}
                  branch={gitBranch}
                  selectedPath={diffTabPath}
                  onSelect={setDiffTabPath}
                  onClose={() => {
                    setDiffTabOpen(false);
                    setDiffTabActive(false);
                  }}
                  onRefresh={() => void refreshChangedFiles()}
                  onCommitAndPush={handleCommitAndPush}
                />
              </Suspense>
            </div>
          ) : usageActive && !IS_DETACHED_WINDOW ? (
            // Token 用量 pseudo-tab: same center-column takeover as 圆桌.
            <div className="usage-tab-page" aria-label={t("usageLedger.analysisTitle")}>
              <Suspense fallback={null}>
                <UsagePage
                  onClose={() => {
                    setUsageOpen(false);
                    setUsageActive(false);
                  }}
                  onOpenSession={(id) => {
                    const target = sessionsRef.current.find((item) => item.id === id);
                    if (target) openSessionRef.current(target);
                  }}
                  onScheduleAfterReset={handleScheduleAfterReset}
                />
              </Suspense>
            </div>
          ) : workspaceSplit ? (
            <SplitWorkspace
              state={splitState}
              paneLabel={(id) => availableSessions.find(s => s.id === id)?.label ??
                (id === "memo" ? t("session.memoBox") : documentTabPath(id)?.split(/[\\/]/).pop() ?? t("browser.tabTitle"))}
              dropPreview={tabDropPreview}
              dropPanes={dropPanes}
              geometry="per-pane"
              onFocusPane={(paneId) => {
                const next = focusPane(splitStateRef.current, paneId);
                commitSplit(next);
                const focused = focusedSessionTabIndex(next);
                const sess = sessionsRef.current.find((s) => s.id === focused);
                if (sess) applyFocusedSession(sess);
              }}
              onResize={(splitId, ratio) => {
                commitSplit(resizeSplit(splitStateRef.current, splitId, ratio));
              }}
              renderLeaf={(leaf, _focused, atTop) => {
                const session =
                  availableSessions.find((s) => s.id === leaf.activeTabId) ??
                  sessionsRef.current.find(
                    (s) => leaf.tabIds.includes(s.id) && splitTabKind(s.id) === "session",
                  ) ??
                  displaySession;
                return {
                  tabs: renderPaneTabs(leaf, session, atTop),
                  body: renderPaneBody(leaf.activeTabId, session, true),
                };
              }}
            />
          ) : memoActive ? (
            <>
              <div className="memo-tab-page" aria-label={t("session.memoBox")}>
                {renderMemoBox(closeMemoSurface)}
              </div>
              {singlePaneDropOverlay}
            </>
          ) : activeDocPath ? (
            <>
              <div className="doc-tab-page" aria-label={activeDocPath}>
                {renderDocPage(activeDocPath, () => closeDocTab(activeDocPath, true), true)}
              </div>
              {singlePaneDropOverlay}
            </>
          ) : browserActive ? (
            <>
              <div className="browser-tab-page" aria-label={t("browser.tabTitle")}>
                {renderBrowserPage(focusedActiveTabId, false)}
              </div>
              {singlePaneDropOverlay}
            </>
          ) : (
            <>
              {renderConversation(displaySession)}
              {singlePaneDropOverlay}
            </>
          )}
        </section>

        {seenViewerIndex != null && seenImages.length > 0 && (
          <Suspense fallback={null}>
            <SeenImageViewer
              images={seenImages}
              startIndex={Math.min(seenViewerIndex, seenImages.length - 1)}
              agentId={currentAgent.id}
              onClose={() => setSeenViewerIndex(null)}
              onLocate={locateSeenImage}
              onAnnotate={annotateSeenImage}
            />
          </Suspense>
        )}

        {annotatingSeenImage && (
          <Suspense fallback={null}>
            <ImageAnnotator
            attachment={annotatingSeenImage.attachment}
            saveLabel={t("seenImages.viewer.attachDone")}
            onClose={() => {
              const wasSaved = annotatingSeenSavedRef.current;
              const pending = annotatingSeenImage;
              annotatingSeenSavedRef.current = false;
              setAnnotatingSeenImage(null);
              if (
                !wasSaved &&
                pending.sessionId === displaySession.id &&
                seenImages.length > 0
              ) {
                setSeenViewerIndex(Math.min(pending.viewerIndex, seenImages.length - 1));
              }
            }}
            onSave={(marks, cropped) => {
              const pending = annotatingSeenImage;
              if (!pending) return;
              annotatingSeenSavedRef.current = true;
              const token = Math.max(Date.now(), imageInjectionTokenRef.current + 1);
              imageInjectionTokenRef.current = token;
              setComposerImageInjection({
                sessionId: pending.sessionId,
                token,
                attachments: [{ ...(cropped ?? pending.attachment), marks }],
              });
              setComposerAutoFocus(true);
            }}
          />
          </Suspense>
        )}

        <ViewBoundary area="rail" owner={currentSessionId}>
        <ContextPanel
          collapsed={rightCollapsed}
          onCollapse={() => setRightCollapsed(true)}
          onExpand={() => setRightCollapsed(false)}
          usage={usage}
          onUsageRefresh={handleUsageRefreshForce}
          usageProbing={usageProbing}
          sessionStats={sessionStats}
          activeModelId={activeModelId ?? sessionCapabilities?.currentModel ?? null}
          changedFiles={changedFiles}
          changedFilesNote={changedFilesNote}
          onRefreshChangedFiles={() => void refreshChangedFiles()}
          gitBranch={gitBranch}
          {...(previewScene() === "ref" && displaySession.id === SCENE_SESSION_GREET_ID
            ? {}
            : {
                sessionInfoEnvironment: railEnvironment({
                  projectName: currentProject?.name ?? null,
                  rootPath: currentProject?.rootPath ?? null,
                  isChat: displaySession.projectId === CHAT_PROJECT_ID,
                  branch: gitBranch,
                  changeCount: changedFiles.length,
                  devServers: serviceRowsForSession(localServices, acpTerminals, displaySession.id, terminalStatus.stale),
                }),
              })}
          onOpenSessionProject={() => {
            if (currentProject?.rootPath) void revealInFileManager(currentProject.rootPath).catch(() => undefined);
          }}
          onOpenSessionChanges={() => openDiffTab()}
          onOpenSessionDevServer={server => {
            if (server.origin && server.serviceKey && !server.unavailable) void openLocalService(server.origin, server.serviceKey);
          }}
          onCommitAndPush={handleCommitAndPush}
          onOpenDiff={(path) => void handleOpenDiff(path)}
          seenImages={seenImages}
          seenImagesSupport={seenImageSupport}
          seenImagesNotSentText={
            seenImageSupport === "no"
              ? seenInput === "agent"
                ? t("seenImages.notSentAgent", { agent: currentAgent.label })
                : t("seenImages.notSentModel", { model: prettyModelTrigger(null, seenModelId) })
              : null
          }
          seenImagesTruncated={isHeadTruncated(displaySession.id)}
          onOpenSeenImage={setSeenViewerIndex}
          projectRoot={currentProject?.rootPath ?? null}
          handoff={lastHandoff?.sessionId === currentSessionId && lastHandoff.projectId === selectedProjectId
            && lastHandoff.targetAgentId === currentAgent.id ? lastHandoff : null}
          contextProjectId={selectedProjectId === CHAT_PROJECT_ID ? undefined : selectedProjectId}
          contextProjectName={selectedProjectId === CHAT_PROJECT_ID ? undefined : currentProject?.name}
          onSharingVisible={setSharingVisible}
          projectContextError={projectContextError}
          projectContext={projectContext}
          projectContextScanning={projectContextScanning}
          onRescanProjectContext={() => void refreshProjectContext(selectedProjectId)}
          onReconnectAgent={() => void handleReconnectAgent(currentSessionId)}
          reconnecting={reconnecting.has(currentSessionId)}
          onToggleProjectContext={(kind, id, enabled) =>
            void handleToggleProjectContext(kind, id, enabled)
          }
          activeAgentId={currentAgent.id}
          activeAgentLabel={currentAgent.label}
          planEntries={currentSessionId ? planBySessionId[currentSessionId] : undefined}
          planModeActive={
            (sessionCapabilities?.currentMode ?? "").toLowerCase() === "plan"
          }
          todoItems={todoItems}
          onTodosChange={handleTodosChange}
          onAbsorbPlan={handleAbsorbPlan}
          onSendTodosToAi={() => prefillComposer(formatTodosForPrompt(todoItems))}
          onRequestAiTodoUpdate={() => prefillComposer(formatAiUpdatePrompt(todoItems))}
          onPrepareAiTodoMerge={handlePrepareAiTodoMerge}
          onCheckAppUpdate={handleCheckAppUpdate}
          checkAppUpdateBusy={appUpdateBusy}
          appUpdateAvailable={Boolean(appUpdate?.updateAvailable)}
          activeSessionId={currentSessionId}
          spaceRevision={projectSpaces.books.get(displaySession.projectId)?.revision}
          ownerLabel={workspaceSplit || councilActive || usageActive || diffTabActive || memoActive ||
            isSurfaceTabId(focusedActiveTabId) ? displaySession.label : undefined}
          activeStaff={activeStaff}
          staffTasks={staffController.tasks}
          onEditStaff={staffController.openEdit}
          onRemoveStaff={async (profile) => {
            const removed = await staffController.remove(profile.staffId, {
              deleteSession: true,
              clearMemory: false,
            });
            const sessionId = profile.sessionId;
            if (!removed || !sessionId) return;
            void browserCloseTabsForSession(sessionId).catch(() => 0);
            startupCreatedChatsRef.current = startupCreatedChatsRef.current.filter(
              (session) => session.id !== sessionId,
            );
            manuallyRenamedSessionIdsRef.current.delete(sessionId);
            setAvailableSessions((current) => current.filter((session) => session.id !== sessionId));
            setOpenSessionIds((current) => current.filter((id) => id !== sessionId));
            dropSessionRails([sessionId]);
            transcriptLoadedRef.current.delete(sessionId);
            acpNeedsHistoryRef.current.delete(sessionId);
            withdrawDeliveries(pendingSendsRef.current.get(sessionId));
            pendingSendsRef.current.delete(sessionId);
            scheduledSendsRef.current.delete(sessionId);
            sendQueues.persist(sessionId);
            flushingSendRef.current.delete(sessionId);
            const saveTimer = transcriptSaveTimers.current.get(sessionId);
            if (saveTimer) {
              clearTimeout(saveTimer);
              transcriptSaveTimers.current.delete(sessionId);
            }
            if (sessionId === currentSessionId) {
              setCurrentProjectId(CHAT_PROJECT_ID);
              setCurrentSessionId("");
              setOpenSessionIds([]);
              setViewMode("clean");
            }
          }}
          onOpenStaffTask={openStaffTaskWorker}
          staffProjectName={staffProjectName}
          onReviewStaffTask={openStaffTaskWorker}
          onStopStaffTask={stopStaffTask}
          onResumeStaffTask={resumeStaffTask}
          onOpenStaffDeliverable={openStaffDeliverable}
          onSendStaffTask={sendStaffTask}
          rightRail={rightRail}
          backgroundTasks={nonAgentBackgroundTasks}
          agentTasks={currentAgentTasks}
          sessionLabels={sessionLabelsForBackground}
          onOpenBackgroundTask={handleOpenBackgroundTask}
          onKillBackgroundTerminal={handleKillBackgroundTerminal}
          terminalStatus={terminalStatus}
          onStopAgentDelegate={cancelWorker}
          onStopDelegate={stopDelegate}
        />
        </ViewBoundary>
      </div>
      {/* Window-level: draw as soon as the prompt exists. Do not wait for pane focus. */}
      {permissionPrompt && (
        <PermissionDialog
          key={permissionPrompt.requestId}
          prompt={permissionPrompt}
          busy={permissions[0]?.busy}
          failed={permissions[0]?.failed}
          onChoose={(optionId) => void handlePermissionChoose(optionId)}
          sourceLabel={(() => {
            const source = availableSessions.find(row => row.id === permissionPrompt.sessionId);
            const agent = availableAgents.find(a => a.id === source?.agentId);
            return source ? [agent?.label ?? source.agentId, source.label].filter(Boolean).join(" · ")
              : permissionPrompt.sessionId;
          })()}
        />
      )}
      {browserPermission && !IS_DETACHED_WINDOW && (
        <Suspense fallback={null}>
          <BrowserPermissionDialog
            request={browserPermission}
            sessionLabel={
              availableSessions.find((session) => session.id === browserPermission.sessionId)?.label ?? null
            }
            onClose={(decision) => {
              const request = browserPermission;
              setBrowserPermission(null);
              // "Remember" flips the tab's own grant; the CU path (tab_id
              // "computer") carries no tab to flip — allow once stands alone.
              if (decision === "remember" && request.tabId !== "computer") {
                void browserShareTab(request.tabId, "control");
              }
              void browserPermissionRespond(
                request.requestId,
                decision !== "deny",
                decision === "remember",
              );
            }}
          />
        </Suspense>
      )}
      {exitPrompt && (
        <ConfirmDialog
          key={exitPrompt.revision}
          title={t("delivery.exitTitle", { count: exitPrompt.sessions.length })}
          itemName={exitPrompt.sessions
            .map(id => sessionsRef.current.find(row => row.id === id)?.label)
            .filter(Boolean).slice(0, 2).join(" · ")}
          description={t("delivery.exitHint")}
          cancelLabel={t("delivery.stay")}
          confirmLabel={t("delivery.exitAnyway")}
          onCancel={() => setExitPrompt(null)}
          onConfirm={() => {
            setExitPrompt(null);
            void quitApp(exitPrompt.revision);
          }}
        />
      )}
      {docCloseConfirmPath && (
        <ConfirmDialog
          title={t("doc.discardTitle")}
          itemName={
            docCloseConfirmPath.split(/[\\/]/).filter(Boolean).pop() ??
            docCloseConfirmPath
          }
          description={t("doc.discardBody")}
          confirmLabel={t("doc.discard")}
          onCancel={() => setDocCloseConfirmPath(null)}
          onConfirm={() => {
            const path = docCloseConfirmPath;
            setDocCloseConfirmPath(null);
            if (path) closeDocTab(path, true);
          }}
        />
      )}
      {usageDialogOpen && (
        <Suspense fallback={null}>
          <UsageAnalysisDialog
            onClose={() => setUsageDialogOpen(false)}
            onScheduleAfterReset={handleScheduleAfterReset}
          />
        </Suspense>
      )}
      {cheapTextSettingsOpen && (
        <Suspense fallback={null}>
          <CheapTextSettingsDialog onClose={() => setCheapTextSettingsOpen(false)} />
        </Suspense>
      )}
      {windowCaptureOpen && !IS_DETACHED_WINDOW && (
        <Suspense fallback={null}>
          <WindowCaptureDialog
            open
            onClose={() => setWindowCaptureOpen(false)}
            onDraftReady={handleWindowCaptureDraft}
          />
        </Suspense>
      )}
      {computerShareOpen && !IS_DETACHED_WINDOW && (
        <Suspense fallback={null}>
          <ComputerShareDialog onClose={() => setComputerShareOpen(false)} />
        </Suspense>
      )}
      {appUpdate && (
        <div className="update-banner" role="region" aria-label={t("app.releaseNotes")}>
          <div className="update-banner__status" role="status">
            {appUpdate.updateAvailable
              ? `${t("app.updateNew", { version: appUpdate.latestVersion })}${
                  appUpdate.currentVersion ? t("app.updateCurrentSuffix", { version: appUpdate.currentVersion }) : ""
                }`
              : appUpdate.note ||
                t("app.upToDate", { version: appUpdate.currentVersion || "" }).trim()}
          </div>
          {(appUpdateError || (appUpdate.updateAvailable && appUpdate.note)) && (
            <div className="update-banner__error" role="alert">
              {appUpdateError ? t("app.updateFailed", { error: appUpdateError }) : appUpdate.note}
            </div>
          )}
          {appUpdate.latestVersion && (
            <section className="update-banner__release">
              <div className="update-banner__heading">{t("app.releaseNotesVersion", { version: appUpdate.latestVersion })}</div>
              {appUpdate.notes ? (
                <div className="update-banner__notes md-body">
                  <ReactMarkdown components={{
                    a: ({ href, children }) => href && /^https?:\/\//i.test(href) ? (
                      <a href={href} onClick={(event) => { event.preventDefault(); void openExternal(href); }}>{children}</a>
                    ) : <span>{children}</span>,
                    img: () => null,
                  }}>{appUpdate.notes}</ReactMarkdown>
                </div>
              ) : <div className="update-banner__empty">{t("app.releaseNotesEmpty")}</div>}
            </section>
          )}
          <div className="update-banner__actions">
            {appUpdate.releaseUrl && (
              <a
                href={appUpdate.releaseUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault();
                  void openExternal(appUpdate.releaseUrl!);
                }}
              >
                {t("app.updateDetails")}
              </a>
            )}
            {appUpdate.updateAvailable && (
              <button
                type="button"
                className="update-banner__btn"
                disabled={appUpdateBusy}
                onClick={handleUpdateAndRelaunch}
              >
                {appUpdatePhase === "restart" ? t("app.updateRestarting") : appUpdateBusy ? t("app.downloading") : t("app.downloadAndRestart")}
              </button>
            )}
            <button
              type="button"
              className="update-banner__btn update-banner__btn--ghost"
              disabled={appUpdateBusy}
              onClick={() => { setAppUpdate(null); setAppUpdateError(null); }}
            >
              {appUpdate.updateAvailable ? t("app.later") : t("common.close")}
            </button>
          </div>
        </div>
      )}
      {pathGrantPrompt && (
        <PathGrantDialog
          paths={pathGrantPrompt.paths}
          source={availableSessions.find(s => s.id === pathGrantPrompt.sessionId)?.label}
          busy={pathGrantBusy}
          onCancel={cancelPathGrant}
          onConfirm={() => void resolvePathGrant()}
        />
      )}
      {diffPreview && (
        <div
          className="project-dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDiffPreview(null);
          }}
        >
          <div className="diff-dialog" role="dialog" aria-modal="true" aria-labelledby="diff-dialog-title">
            <div className="project-dialog__header">
              <div>
                <strong id="diff-dialog-title">Diff</strong>
                <span>{diffPreview.path}</span>
              </div>
              <button className="project-dialog__close" type="button" title={t("common.close")} aria-label={t("common.close")} onClick={() => setDiffPreview(null)}>
                <X size={14} />
              </button>
            </div>
            <UnifiedDiffView className="diff-dialog__body" text={diffPreview.text} />
          </div>
        </div>
      )}
      {settingsSection && !IS_DETACHED_WINDOW && (
        <SettingsWorkspace onClose={settingsNav.close} sidebarWidth={leftRail.width}
          previous={usageActive ? t("usageLedger.analysisTitle") : councilActive ? t("council.shelfEntry")
            : diffTabActive ? t("v2pages.diffTab") : memoActive ? t("session.memoBox")
            : activeDocPath?.split(/[\\/]/).pop() || displaySession.label}>
          <SettingsContent
          maintenance={agentMaintenance}
          section={settingsSection}
          onSectionChange={navigateSettings}
          onUnsavedChange={settingsNav.onUnsavedChange}
          onClose={settingsNav.close}
          agents={availableAgents}
          proxyConfig={proxyConfig}
          onSaveProxy={handleSaveProxy}
          onTestProxy={handleTestProxy}
          general={{
            style,
            scheme,
            compactWhenMaximized,
            onStyleChange: shelfStable.onAppearanceStyleChange,
            onSchemeChange: shelfStable.onAppearanceSchemeChange,
            onCompactWhenMaximizedChange: setCompactWhenMaximized,
            autoHideOnClose,
            onToggleAutoHideClose: shelfStable.onToggleAutoHideClose,
            version: appVersion,
            checkingUpdate: appUpdateBusy,
            onCheckUpdate: handleCheckAppUpdate,
          }}
          archived={availableSessions
            .filter((session) => session.presentation?.state === "archived")
            .map((session) => ({
              id: session.id,
              label: session.label,
              place:
                shelfProjects.find((project) => project.id === session.projectId)?.name ?? "",
            }))}
          onRestoreArchived={(id) => void handleSetSessionPresentation(id, "working")}
          onOpenUsage={openUsageTab}
          delegationOn={delegationKitOn}
          onDelegationChange={(next) => {
            setDelegationKitOn(next);
            void setDelegationEnabled(next).catch(() => undefined);
          }}
          onExportDiagnostics={openDiagnosticDialog}
          onDiagnoseWithAgent={() => void diagnoseWithAgent()}
          staff={{
            profiles: staffController.profiles,
            paused: staffController.paused,
            onTogglePause: () => void staffController.togglePause(),
            onHire: staffController.openHire,
            onEdit: staffController.openEdit,
          }}
        />
        </SettingsWorkspace>
      )}
      {settingsNav.pending && (
        <ConfirmDialog
          title={t("workbench.discardSelection")}
          description={t("workbench.discardSelectionHint")}
          confirmLabel={t("workbench.discard")}
          cancelLabel={t("workbench.keepEditing")}
          onCancel={settingsNav.cancel}
          onConfirm={settingsNav.pending}
        />
      )}
      {delegationRoutingOpen && (
        <Suspense fallback={null}>
          <DelegationRoutingDialog onClose={() => setDelegationRoutingOpen(false)} />
        </Suspense>
      )}
      {staffController.editor ? (
        <Suspense fallback={null}>
          <StaffHireDialog
            key={staffController.editor.profile?.staffId ?? "new"}
            settingsOpen={!!settingsSection}
            onManage={() => navigateSettings("agent-management")}
            bindingBusy={!!staffController.editor.profile && availableSessions.some(s =>
              s.id === staffController.editor?.profile?.sessionId && !!maintenanceBlock(s))}
            agents={availableAgents}
            projects={shelfProjects}
            defaultProjectId={
              currentProjectId && currentProjectId !== CHAT_PROJECT_ID
                ? currentProjectId
                : undefined
            }
            initial={
              staffController.editor.profile
                ? staffDraftFromProfile(staffController.editor.profile)
                : undefined
            }
            busy={staffController.saving}
            error={staffController.saveError}
            onClose={staffController.closeEditor}
            onSave={async draft => {
              const existing = staffController.editor?.profile;
              if (!existing?.sessionId || existing.agentId === draft.agentId) return staffController.save(draft);
              const session = sessionsRef.current.find(s => s.id === existing.sessionId);
              if (session && maintenanceBlock(session)) throw new Error(t("hire.running"));
              const label = availableAgents.find(a => a.id === draft.agentId)?.label ?? draft.agentId;
              const finish = beginSessionTransition(existing.sessionId, { kind: "agent", label });
              if (!finish) throw new Error(t("hire.running"));
              try {
                if (session) await persistRailsNow(session.id);
                await staffController.save(draft);
              } finally {
                finish();
              }
            }}
          />
        </Suspense>
      ) : null}
      {projectDialogOpen && <AddProjectDialog onAdd={handleAddProject}
        onClose={() => setProjectDialogOpen(false)} onBusy={setProjectAdding} />}
    </main>
  );
}

/**
 * Detached surface shell (2026-11-18): a memo/document panel torn out into
 * its own window. No conversations, no ACP ownership — the surface fills the
 * window. 「合并回主窗口」 hands the tab back to the main window's tree and
 * hides this shell (close only ever hides; tao WebView teardown panics).
 */
function DetachedSurfaceShell({ surface }: { surface: DetachedSurfaceRef }) {
  const t = useT();
  const [docPath, setDocPath] = useState(surface.kind === "document" ? surface.path : "");
  useLayoutEffect(() => {
    // The workspace's minimum size does not apply to this window (memo.css).
    document.body.classList.add("is-detached-surface");
  }, []);
  const title =
    surface.kind === "memo"
      ? t("session.memoBox")
      : (docPath.split(/[\/]/).pop() || docPath);
  const hideWindow = useCallback(() => {
    void (async () => {
      try {
        // Hide the host first: hiding this WebView can suspend its own JS
        // before a subsequent window.hide() has a chance to run.
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().hide();
      } catch {
        /* optional */
      }
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        await getCurrentWebview().hide();
      } catch {
        /* optional */
      }
    })();
  }, []);
  const mergeBack = useCallback(() => {
    void requestSurfaceMergeBack(
      surface.kind === "memo" ? surface : { kind: "document", path: docPath },
    );
  }, [docPath, surface]);
  return (
    <main className="detached-surface-shell">
      <div className="detached-surface-shell__bar">
        <span className="detached-surface-shell__title" data-tauri-drag-region title={docPath || title}>
          {title}
        </span>
        <button
          type="button"
          className="pill-action pill-action--icon pill-action--sm editor-tab__mergeback detached-surface-shell__merge"
          title={t("session.mergeBack")}
          aria-label={t("session.mergeBack")}
          onClick={mergeBack}
        >
          <Merge size={11} />
        </button>
        <WindowControls onClose={hideWindow} />
      </div>
      <div className="detached-surface-shell__body">
        {surface.kind === "memo" ? (
          <Suspense fallback={null}>
            <MemoBox
              onClose={hideWindow}
              onChanged={() => undefined}
              onUse={() => undefined}
              hideUseActions
            />
          </Suspense>
        ) : (
          <DocPage
            key={docPath}
            path={docPath}
            onClose={hideWindow}
            onQuote={(block) => void copyText(block)}
            onNavigate={setDocPath}
            compareAvailable={false}
            compareActive={false}
            escToClose={false}
          />
        )}
      </div>
    </main>
  );
}

export function App() {
  // Surface tear-out shells never run the conversation app: no session load,
  // no ACP wiring, no transcript restore.
  if (DETACHED_SURFACE) return <DetachedSurfaceShell surface={DETACHED_SURFACE} />;
  return <AppMain />;
}

/** Keep a removed custom agent's identity visible. It can be replaced manually,
 * but neither the composer nor a queued send may impersonate the first agent. */
function agentForView(list: typeof agents, id: string) {
  return list.find(a => a.id === id) ?? {
    ...agents[0]!, id, label: id, command: "", args: [], enabled: false,
  };
}
