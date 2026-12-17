import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { ChevronLeft, ChevronRight, FolderOpen, Merge, UsersRound, X } from "lucide-react";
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
  beginRevealCatchUp,
  CATCH_UP_FALLBACK_END_MS,
  endRevealCatchUpSoon,
  extendRevealCatchUp,
  isRevealSettled,
} from "../lib/revealCatchUp";
import {
  chunkKindFromRole,
  flushShadowsIntoPaintSet,
  paintSet,
  shouldPublishChunk,
  unfinishedDelegateChildrenFromMeta,
} from "../lib/acpRenderBudget";
import { engineQuota as fetchEngineQuota, type EngineQuotaEntry } from "../lib/api";
import { cacheEngineQuota, cachedEngineQuota } from "../lib/quotaCache";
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
import { noteAsk, type PreparedSend } from "../lib/links";
import { useConversationLinks } from "./useConversationLinks";
import { getCachedAgentVersions } from "../lib/agentVersionCache";
import { buildDiagnosticUiState, type DiagnosticUiState } from "../lib/diagnostics";
import { lastCapturedUiError } from "../lib/diagnosticCapture";
import { addProject, appendDebugLog, loadTranscriptPageStrict, settleStaleSessions, buildDiagnosticBundle, applyAppUpdateAndRelaunch, beginWorkspaceSnapshot, cancelAcpSession, checkAppUpdate, checkOutsideProjectPaths, createChildSession, createSession as createSessionApi, createChatSession, deleteProject as deleteProjectApi, deleteSession as deleteSessionApi, discardWorkspaceSnapshot, downloadAppUpdate, endWorkspaceSnapshot, engineModelImages, getDefaultFolder, generateHandoff, getProxyConfig, getChangedFiles, getCurrentBranch, getFileDiff, getSessionCapabilities, grantWorkspaceRoot, isTauriRuntime, killAcpTerminal, listAcpTerminals, listAcpTerminalOutputs, listAgentCommands, listAgents, listProjects, listSessions, listTodos, loadTranscript, loadTranscriptPage, loadTranscriptWindow, listChatSessions, OPEN_PATH_EVENT, openHere, pickFolder, probeAcpBilling, probeAgentAuth, probeProviderUsage, projectContextPrompt, quitApp, refreshExternalSessions, reorderProjects as reorderProjectsApi, respondAcpPermission, respondAcpPlanApproval, respondAcpQuestion, revealInFileManager, openExternal, saveTodos, scanProjectContext, setUiLocale, sendAcpPrompt, setProjectContextEnabled, setProxyConfig, setSessionPinned, setSessionPresentation, startAcpSession, startAgentLogin, TELEGRAM_INBOUND_EVENT, telegramAck, type TelegramInbound, startGrokUpdate, stopAcpSession, takeLaunchOpenPath, testProxy, trimSessionWorkingSet, updateAcpSession, updateSessionAgent, updateSessionLabel, updateSessionPrefs, updateSessionStatus, writeTranscript, chiefTeeConsume, chiefTeeCursor, chiefTeeReplay, chiefTeeHealth, chiefTeeReplaySegment, chiefTaskCancel, chiefTaskResume, chiefTaskSend, resolveLinkTarget, type ChiefTask, requestCheapSessionTitle, keepAwakeSet, transcriptSearch, type AppUpdateInfo, type OutsidePath, type PlanApprovalDecision, type TranscriptSearchHit, type TurnSnapshotEnd, type TurnSnapshotStart, CHAT_PROJECT_ID, DELEGATE_TASK_EVENT, type DelegateTaskEventPayload, delegationEnabled, setDelegationEnabled, delegationCancelTask, delegationInterruptTask, delegationSendTask } from "../lib/api";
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
import {
  coldSessionIdsFromMap,
  collectHotSessionIds,
} from "../lib/memoryHygiene";
import { agentAuthSpec } from "../lib/agentAuth";
import type { AcpEvent, AvailableCommand, CapabilitySnapshot, ChangedFile, HandoffResult, Project, ProjectContext, ProxyConfig, ProxyTestResult, Session, SessionComposerPrefs, SessionEvent, SessionViewMode, TurnStats, UsageSnapshot, UsageWindow } from "../lib/types";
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
  type GrokTurnUsage,
  type SessionUsageState,
} from "../lib/usage";
import { runUsageProbe } from "../lib/usageRefresh";
import { recordTurnUsage, appendTurnSessionRow, applyTurnGitEdits } from "../lib/usageLedger";
import { isDeepSeekPeak } from "../lib/tokenPrices";
import { digestTurn } from "../lib/usageDigest";
import { useSeenImages } from "../lib/useSeenImages";
import { bridgeCatalogId, resolveImageSupport } from "../lib/imageSupport";
import { findSeenEventIndex, type SeenImage, type SeenImageRef } from "../lib/seenImages";
import { prettyModelTrigger } from "../lib/modelLabel";
const SeenImageViewer = lazy(() =>
  import("../components/seen/SeenImageViewer").then((m) => ({ default: m.SeenImageViewer })),
);
const ImageAnnotator = lazy(() =>
  import("../components/ImageAnnotator").then((m) => ({ default: m.ImageAnnotator })),
);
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
import { useStaffController } from "./useStaffController";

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
  scanDevServerUrls,
  type DevServerCandidate,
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
import { parseAvailableCommandsUpdate } from "../lib/slashCommands";
import type { PlanEntry } from "../lib/acpPlan";
import { parseAcpPlanUpdate } from "../lib/acpPlan";
import { extractPermissionPlanMarkdown } from "../lib/permissionPlan";
import {
  askPromptEvent,
  expirePendingPrompts,
  patchPromptEvent,
  planDecisionLabel,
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
} from "../lib/errors";
import { prettyEffortLabel, prettyModelLabel } from "../lib/modelLabel";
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
  forgetQuestionAttachmentDrafts,
  forgetQuestionAttachmentFollowUps,
  sendQuestionAttachmentFollowUp,
  type QuestionAttachmentFollowUp,
} from "../lib/questionAttachments";
import { parseLaunchHandoffPayload, type LaunchHandoff } from "../lib/launchHandoff";
import { useWorkspaceAreaFocus } from "../lib/areaFocus";
import type { PromptLink } from "../lib/promptLink";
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
  saveUiRestore,
  saveQueuedSends,
  loadQueuedSends,
  saveScheduledSends,
  loadScheduledSends,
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
import { listLiveSubagents, sessionHasLiveSubagents, sessionProcessAlive } from "../lib/liveSubagents";
import { forkCopyEvents, forkCutIndex } from "../lib/sessionFork";
import { type AskQuestionPrompt } from "../components/AskQuestionCard";
import { buildBackgroundTaskRows } from "../lib/backgroundTasks";
import {
  delegateCardFor,
  delegateGoalEventForStartedTask,
  ensureDelegateGoalEvent,
} from "../lib/delegateCards";
import type { AcpTerminalRow } from "../lib/api";
import { Composer, transferEmptyDraft } from "../components/Composer";
import { isAcpTranscriptMethod, parseCodexGoalSnapshot, type CodexGoalSnapshot } from "../lib/acpMeta";
import { ContextPanel } from "../components/ContextPanel";
import { PermissionDialog, type PermissionPrompt } from "../components/PermissionDialog";
import { type PlanApprovalPrompt } from "../components/PlanApprovalCard";
import { UnifiedDiffView } from "../components/UnifiedDiffView";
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
import { parseAskQuestionPrompt } from "../lib/askQuestion";
import { initScrollbarAutoHide } from "../lib/scrollbarAutoHide";
import { applyLocale, getLocale, nextLocale, useLocale, useT } from "../lib/i18n";
import { showToast, dismissToast } from "../lib/toast";
import { copyText } from "../lib/clipboard";
import { exportSessionMarkdown } from "../lib/exportTranscript";
import { OPEN_SETTINGS_EVENT, requestOpenEngine, requestOpenSettings, type SettingsSection } from "../lib/shellActions";
const SettingsDialog = lazy(() =>
  import("../components/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);
import { useAppearance, type Scheme, type Style } from "../lib/appearance";

const LEFT_PANEL_MIN = 180;
const LEFT_PANEL_MAX = 420;
/** Soft (relaxed / compact) opens wider rails, matching the design canvas (248 / 292). */
const SOFT_STYLE_ON_LOAD =
  typeof document !== "undefined" && document.documentElement.getAttribute("data-style") === "soft";
const LEFT_PANEL_DEFAULT = SOFT_STYLE_ON_LOAD ? 248 : 224;
const RIGHT_PANEL_MIN = 220;
/** Soft puts the 当前/共享/图片 tabs and the three window buttons in the rail's
 *  top row; narrower than this the tabs slid under the minimize button. */
const RIGHT_PANEL_MIN_SOFT = 280;
function rightPanelMin(): number {
  return document.documentElement.getAttribute("data-style") === "soft" ? RIGHT_PANEL_MIN_SOFT : RIGHT_PANEL_MIN;
}
const RIGHT_PANEL_MAX = 480;
const RIGHT_PANEL_DEFAULT = SOFT_STYLE_ON_LOAD ? 292 : 270;
const LAYOUT_STORAGE_KEY = "marionette-layout";

/** Popped-out dialog windows load `?detached=<sessionId>`. */
const DETACHED_SESSION_ID = readDetachedSessionId();
/** Torn-out memo/document panels load `?detachedSurface=…` (2026-11-18). */
const DETACHED_SURFACE = readDetachedSurface();
const IS_DETACHED_WINDOW = Boolean(DETACHED_SESSION_ID);

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function readStoredPanelWidth(key: "leftWidth" | "rightWidth", fallback: number, min: number, max: number): number {
  try {
    const raw =
      window.localStorage.getItem(LAYOUT_STORAGE_KEY) ??
      window.localStorage.getItem("agentshell-layout");
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { leftWidth?: number; rightWidth?: number };
    const value = parsed[key];
    return typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;
  } catch (err) {
    console.warn("[layout] persisted layout read failed — using fallback", err);
    return fallback;
  }
}

type AgentBannerKind = "auth" | "upgrade";

/**
 * Composer chip snapshot taken at send time. The parent must not re-derive
 * mode/model from stale sessionCapabilities — a chip may already show a pick
 * whose `set_config` echo has not landed. Effort rides along so a dialog whose
 * effort was inherited (never explicitly picked here) can persist it.
 */
type ComposerChipSnapshot = {
  /** Explicitly picked/dropped files; preserve through grants and queued sends. */
  filePaths?: string[];
  modeId?: string | null;
  modeLabel?: string | null;
  modelId?: string | null;
  modelLabel?: string | null;
  providerLabel?: string | null;
  effortId?: string | null;
  effort?: number | null;
  effortLabel?: string | null;
};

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
 * How long an agent may stay silent after `session/cancel` before we call the
 * turn unrecoverable. Cancel gets no reply, so renewed output is the only ack;
 * most agents react quickly; Antigravity can take about nine seconds.
 */
// Antigravity 1.5.0 measured 9.2s between session/cancel and the old prompt's
// JSON-RPC response. A 6s watchdog declared a healthy cancel wedged, and the
// follow-up raced the still-unwinding turn. Wait past the measured tail before
// replacing a process; faster agents still clear this on their first event.
const CANCEL_ACK_GRACE_MS = 15_000;

/**
 * How long a `session/prompt` refused by the ACP concurrency gate waits for the
 * occupying turn to end before retrying once. Generous on purpose: the turn in
 * flight may be one the UI never saw start (a hidden slash replay), and giving
 * up early is what produced the bogus "Agent 错误: a turn is already in flight".
 */
const TURN_SLOT_WAIT_MS = 120_000;

/** Wake every send parked on `sessionId`'s turn slot (see `waitForTurnSlot`). */
function releaseTurnSlotWaiters(
  waiters: Map<string, Set<() => void>>,
  sessionId: string
) {
  const list = waiters.get(sessionId);
  if (!list?.size) return;
  waiters.delete(sessionId);
  for (const wake of list) wake();
}

/**
 * Resolve once `sessionId` reports a turn boundary (`turn/complete` or process
 * end), or `false` when `timeoutMs` passes first — a turn that never ends must
 * not park the send forever.
 */
function waitForTurnSlot(
  waiters: Map<string, Set<() => void>>,
  sessionId: string,
  timeoutMs: number
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const list = waiters.get(sessionId) ?? new Set<() => void>();
    function finish(freed: boolean) {
      if (settled) return;
      settled = true;
      list.delete(wake);
      if (list.size === 0 && waiters.get(sessionId) === list) {
        waiters.delete(sessionId);
      }
      resolve(freed);
    }
    function wake() {
      finish(true);
    }
    list.add(wake);
    waiters.set(sessionId, list);
    setTimeout(() => finish(false), timeoutMs);
  });
}

/**
 * True turn boundary (Codeg-aligned). Generic `rpc/response` is used for
 * set_config / model / mode / probes and must NOT end a turn.
 */
function isTurnCompleteMethod(method: string | null | undefined): boolean {
  return method === "turn/complete";
}

function turnStopReason(data: unknown): string {
  if (!data || typeof data !== "object") return "end_turn";
  const d = data as Record<string, unknown>;
  const raw = d.stopReason ?? d.stop_reason;
  return typeof raw === "string" && raw.trim() ? raw.trim() : "end_turn";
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

function effortLabel(value: number): string {
  if (value <= 0.1) return "Low";
  if (value >= 0.9) return "High";
  if (Math.abs(value - 0.5) < 0.1) return "Auto";
  return value < 0.5 ? "Medium" : "High";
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
  const staffSessionReadyRef = useRef<(sessionId: string) => void>(() => undefined);
  const staffController = useStaffController({
    onSessionReady: (sessionId) => staffSessionReadyRef.current(sessionId),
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
  useEffect(() => {
    const missingProjectIds = [
      ...new Set(
        staffController.tasks
          .filter(
            (task) =>
              Boolean(task.workerSessionId) &&
              !availableSessions.some((session) => session.id === task.workerSessionId),
          )
          .map((task) => task.projectId),
      ),
    ];
    if (missingProjectIds.length === 0) return;
    let cancelled = false;
    void Promise.all(missingProjectIds.map((projectId) => listSessions(projectId)))
      .then((groups) => {
        if (cancelled) return;
        const loaded = groups.flat().map(asIdleOnLoad);
        if (loaded.length === 0) return;
        setAvailableSessions((current) => {
          const known = new Set(current.map((session) => session.id));
          const additions = loaded.filter((session) => !known.has(session.id));
          return additions.length > 0 ? [...additions, ...current] : current;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [availableSessions, staffController.tasks]);
  const [externalScanning, setExternalScanning] = useState(false);
  const [openSessionIds, setOpenSessionIds] = useState<string[]>([]);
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
  const [leftCollapsed, setLeftCollapsed] = useState(IS_DETACHED_WINDOW);
  /** Ctrl+K palette: jump to any dialog / project, or run a shell action. */
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  /** 首次启动引导：Ctrl K「开始使用」可随时重开；首次无会话时自动弹一次。 */
  const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const [diagnosticSnapshot, setDiagnosticSnapshot] = useState<DiagnosticUiState | null>(null);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const rightCollapsedRef = useRef(rightCollapsed);
  rightCollapsedRef.current = rightCollapsed;
  /** Whether the mouse is hovering near the collapsed sidebar edge — shows the floating trigger */
  const [leftEdgeHover, setLeftEdgeHover] = useState(false);
  const [rightEdgeHover, setRightEdgeHover] = useState(false);
  const edgeHoverTimers = useRef<{ left?: ReturnType<typeof setTimeout>; right?: ReturnType<typeof setTimeout> }>({});
  const wasNearLeft = useRef(false);
  const wasNearRight = useRef(false);

  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredPanelWidth("leftWidth", LEFT_PANEL_DEFAULT, LEFT_PANEL_MIN, LEFT_PANEL_MAX)
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredPanelWidth("rightWidth", RIGHT_PANEL_DEFAULT, RIGHT_PANEL_MIN, RIGHT_PANEL_MAX)
  );
  /** Which rail is being dragged — set once per gesture (not every mouse move). */
  const [resizingSide, setResizingSide] = useState<"left" | "right" | null>(null);
  const workspaceGridRef = useRef<HTMLDivElement>(null);
  const leftWidthRef = useRef(leftWidth);
  const rightWidthRef = useRef(rightWidth);
  leftWidthRef.current = leftWidth;
  rightWidthRef.current = rightWidth;
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [delegationRoutingOpen, setDelegationRoutingOpen] = useState(false);
  const [projectPath, setProjectPath] = useState("");
  const [projectError, setProjectError] = useState("");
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
  /** 设置 dialog page; null = closed (gear, Ctrl ,, Ctrl K, footer bell / Telegram). */
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [appVersion, setAppVersion] = useState("");
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void getVersion().then(setAppVersion).catch(() => undefined);
  }, []);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<SettingsSection | undefined>).detail;
      setSettingsSection(detail ?? "general");
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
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
  const applyPromptLinkRef = useRef<(link: PromptLink) => Promise<void>>(async () => {});
  /** The Computer Use share panel (Ctrl K entry). */
  const [computerShareOpen, setComputerShareOpen] = useState(false);
  /** P1-10: the user's capture-window-into-draft dialog. */
  const [windowCaptureOpen, setWindowCaptureOpen] = useState(false);
  /** Sessions that finished a turn while this window was looking at another dialog. */
  const [doneUnreadIds, setDoneUnreadIds] = useState<Set<string>>(() => new Set());
  /** Ref mirror for the presentation projection (60s tick reads, never re-subscribes). */
  const doneUnreadIdsRef = useRef(doneUnreadIds);
  doneUnreadIdsRef.current = doneUnreadIds;
  /** Agent proxy config (single exit address), loaded on mount. */
  const [proxyConfig, setProxyConfigState] = useState<ProxyConfig | null>(null);
  /** Main window only: a detached tab drag is hovering the tab strip. */
  const [mergeTargetActive, setMergeTargetActive] = useState(false);
  // TEMP-VERIFY: fake caps so the Composer model menu renders in the plain
  // browser harness. Revert before commit.
  const [sessionCapabilities, setSessionCapabilities] = useState<CapabilitySnapshot | null>(() => {
    if (isTauriRuntime()) return null;
    if (previewScene() === "ref") return sceneGreetingCapabilities;
    const providers = ["DeepSeek", "Local", "OpenCode", "xAI", "Z.AI", "ChatGPT", "GLM"];
    const models = [] as import("../lib/types").ModelDef[];
    for (const p of providers) {
      for (let i = 1; i <= 6; i++) models.push({ id: `${p.toLowerCase()}-m${i}`, label: `${p} Model ${i}` });
    }
    return {
      modes: [],
      models,
      thinkingEffort: null,
      effortOptions: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
        { id: "max", label: "Max" },
      ],
      supportsCancel: true,
      currentMode: null,
      currentModel: "deepseek-m1",
      currentEffort: null,
      currentEffortId: "high",
      modelConfigId: "model",
      modeConfigId: null,
      effortConfigId: "effort",
    } as unknown as CapabilitySnapshot;
  });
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
  /**
   * Usage-ledger live inputs (2026-11-09): whether this turn's context reading
   * was actually live-updated (usage_update / Grok per-call — a frozen seeded
   * value must not enter the occupancy chart), compactions observed mid-turn
   * (ACP compaction_update completed), Grok's previous turn-cost snapshot
   * (costUsdTicks is session-lifetime; the ledger records the delta), the last
   * recorded turn end (agent re-entry digest dedupe), and the turn's pending
   * git finalize promise (its rows back-fill git-truth edit lines).
   */
  const ctxFreshTurnRef = useRef<Record<string, boolean>>({});
  const turnCompactionsRef = useRef<Record<string, number>>({});
  const grokPrevCostUsdRef = useRef<Record<string, number>>({});
  const ledgerLastRecordRef = useRef<Record<string, number>>({});
  const turnFinalizeRef = useRef<Record<string, Promise<Array<{ add: number | null; del: number | null }> | null>>>({});
  /** Per-session ACP-advertised slash commands (`available_commands_update`). */
  const [slashCommandsById, setSlashCommandsById] = useState<Record<string, AvailableCommand[]>>({});
  /**
   * Per-session ACP `plan` update (full-replace). Session-scoped only —
   * not persisted; restart clears it (honest: live turn state).
   */
  const [planBySessionId, setPlanBySessionId] = useState<Record<string, PlanEntry[]>>(() =>
    previewScene() === "ref" ? scenePlanBySession : {},
  );
  /** Project-level todos (`.marionette/todos.json`). */
  const [todoItems, setTodoItems] = useState<TodoItem[]>([]);
  /** Active model id from Composer (`provider/model` for OpenCode). */
  const [activeModelId, setActiveModelId] = useState<string | null>(null);
  const activeModelIdRef = useRef(activeModelId);
  activeModelIdRef.current = activeModelId;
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
  /** When the current turn's first assistant_message chunk arrived (for duration tracking). */
  const turnStartedAtRef = useRef<Record<string, number>>({});
  /** When the current turn's prompt was handed to ACP (for TTFT). */
  const turnSentAtRef = useRef<Record<string, number>>({});
  /** Per-turn Grok `response_completed` accumulation (one per model call). */
  const grokTurnUsageRef = useRef<Record<string, GrokTurnUsage>>({});
  /** Fresh ACP process needs local transcript injected once (no session/load yet). */
  const acpNeedsHistoryRef = useRef<Set<string>>(new Set());
  /** When each session's turn last actually finished (`turn/complete` / process end). */
  const turnEndedAtRef = useRef<Record<string, number>>({});
  /**
   * Re-entry segments（再次进入对话）: the agent resumed on its own after
   * `turn/complete` (a background command came back). Keyed by session;
   * the timer ends the segment on quiet because several adapters never send
   * a boundary for it (see lib/agentReentry.ts).
   */
  const agentReentryRef = useRef<
    Record<string, { startedAt: number; lastAt: number; timer: ReturnType<typeof setTimeout> }>
  >({});
  /** Drop a re-entry segment's bookkeeping (timer included) — turn boundary, send, or teardown. */
  /** Set below, once the session setters exist (see `turn/start`). */
  const hostTurnStartedRef = useRef<(sessionId: string, data: unknown) => void>(() => undefined);
  const disarmAgentReentry = useCallback((sessionId: string) => {
    const armed = agentReentryRef.current[sessionId];
    if (!armed) return;
    if (armed.timer) clearTimeout(armed.timer);
    delete agentReentryRef.current[sessionId];
  }, []);
  /**
   * Sessions whose `session/cancel` went unanswered. Cancel is a fire-and-forget
   * notification, so an agent wedged inside a tool or a model call never reads
   * it — the process is unrecoverable from that point and the next send has to
   * replace it rather than write into a pipe nobody drains.
   */
  const cancelIgnoredRef = useRef<Set<string>>(new Set());
  /**
   * After the user interrupts, late agent_message / thought chunks must not
   * append onto the sealed "**Interrupted.**" card (or open a new Thought).
   * Cleared on turn/complete, process end, or the next send.
   */
  const streamSuppressedRef = useRef<Set<string>>(new Set());
  const cancelWatchdogsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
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
  const pendingSendsRef = useRef<
    Map<
      string,
      Array<{
        composed: string;
        imageAttachments: import("../lib/imageAttachments").ImageAttachment[];
        composerSnap?: ComposerChipSnapshot;
        /** true = Telegram 入站（无 Composer 快照）：flush 时继续走会话自身偏好，不读主窗口 Composer 态。 */
        remote?: boolean;
        /** S1: queued WITHOUT barging into the live turn — flush at its natural end. */
        waitForTurn?: boolean;
        relay?: PreparedSend;
      }>
    >
  >(new Map());
  /** Bumps to re-render the queued-strip (source of truth is pendingSendsRef). */
  const [queuedStripTick, setQueuedStripTick] = useState(0);
  const scheduledSendsRef = useRef<
    Map<
      string,
      Array<{
        id: string;
        atMs: number;
        composed: string;
        imageAttachments: ImageAttachment[];
        composerSnap?: ComposerChipSnapshot;
      }>
    >
  >(new Map());
  const runningTerminalSessionIdsRef = useRef<Set<string>>(new Set());
  const lastClosedTabsRef = useRef<string[]>(loadClosedTabs());
  const flushingSendRef = useRef<Set<string>>(new Set());
  /**
   * Sends parked on a session's single ACP turn slot — see
   * `sendPromptWithTurnWait`. Woken by the acp-event listener on turn boundary.
   */
  const turnSlotWaitersRef = useRef<Map<string, Set<() => void>>>(new Map());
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
  /**
   * Sessions whose live turn is a silent prompt (`sendSilentPrompt`). Consumed
   * on turn/complete so that turn's invisible end stays quiet.
   */
  const silentTurnRef = useRef<Set<string>>(new Set());
  /**
   * Sessions whose live turn is a usage probe (`/status` / `/usage` sent by the
   * usage panel refresh). Consumed on turn/complete: no chime / desktop notice,
   * and no after-turn usage re-probe (the probe itself just delivered fresh
   * data — re-probing made every refresh click fire twice).
   */
  const probeTurnRef = useRef<Set<string>>(new Set());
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
  /** Parent id → queued delegate jobs waiting for a free concurrency slot. */
  const delegateQueueRef = useRef<
    Map<
      string,
      Array<{
        agentId: string;
        agentLabel: string;
        modelId?: string;
        prompt: string;
        projectId: string;
      }>
    >
  >(new Map());
  const MAX_DELEGATE_CONCURRENT = 2;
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
  const [updateBusy, setUpdateBusy] = useState(false);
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
        const grok = agentId === "grok-build" || agentId === "grok";
        setAuthHintFor(
          agentId,
          grok
            ? t("app.versionTooLowGrok")
            : classified.actionHint || t("app.versionTooLow"),
          "upgrade"
        );
      }
    },
    [setAuthHintFor]
  );
  const [composerPrefill, setComposerPrefill] = useState<{
    sessionId?: string;
    text: string;
    token: number;
  } | null>(null);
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
      setComposerImageAttachmentsBySession((current) => ({
        ...current,
        [sessionId]: attachments,
      }));
    },
    [],
  );
  /** Inline Clean quote-comments (numbered pins) per dialog. */
  const [quotePinsById, setQuotePinsById] = useState<Record<string, QuotePin[]>>({});
  const [lastHandoff, setLastHandoff] = useState<HandoffResult | null>(null);
  const [changedFiles, setChangedFiles] = useState<ChangedFile[]>([]);
  const [changedFilesNote, setChangedFilesNote] = useState<string | null>(null);
  /** Current git branch for the active project (null = none / unknown). */
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [diffPreview, setDiffPreview] = useState<{ path: string; text: string } | null>(null);
  const [permissionPrompt, setPermissionPrompt] = useState<PermissionPrompt | null>(null);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [askPrompt, setAskPrompt] = useState<AskQuestionPrompt | null>(null);
  const [askBusy, setAskBusy] = useState(false);
  const [planApproval, setPlanApproval] = useState<PlanApprovalPrompt | null>(null);
  const [planApprovalBusy, setPlanApprovalBusy] = useState(false);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [appUpdateBusy, setAppUpdateBusy] = useState(false);
  const [appUpdatePhase, setAppUpdatePhase] = useState<"download" | "restart" | null>(null);
  const [appUpdateError, setAppUpdateError] = useState<string | null>(null);
  /** MCP servers + skills found for the active project (needs 5). */
  const [projectContext, setProjectContext] = useState<ProjectContext | null>(null);
  const [projectContextScanning, setProjectContextScanning] = useState(false);
  /** A reconnect tears down and re-warms the agent — the button must show it. */
  const [reconnecting, setReconnecting] = useState(false);
  /** Draft held back because it points outside the project. */
  const [pathGrantPrompt, setPathGrantPrompt] = useState<{
    paths: OutsidePath[];
    text: string;
    sessionId: string;
    imageAttachments?: ImageAttachment[];
    /** Composer chips at original submit — mode lags on caps, so keep the snapshot. */
    composerSnap?: ComposerChipSnapshot;
    /** Preserve the user's mid-turn choice while the path grant is pending. */
    sendIntent?: "interrupt" | "wait";
  } | null>(null);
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
  const loadOlderTranscriptRef = useRef<(id: string) => Promise<void>>(async () => undefined);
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
      setSessionCapabilities(capsByIdRef.current[focused] ?? null);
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
  const olderHeadsRef = useRef<Record<string, { firstLine: number; loading: boolean }>>({});
  const [, bumpOlderHeadsTick] = useReducer((tick: number) => tick + 1, 0);
  const writeOlderHead = (sessionId: string, head: { firstLine: number; loading: boolean } | null) => {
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
    (sessionId: string) => (olderHeadsRef.current[sessionId]?.firstLine ?? 0) > 0,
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
    dropSessionRails,
    applyStreamPart,
    publishedEventsForView,
    notePersisted,
    isPersistClean,
    flushSessionTranscript,
  } = useSessionRails({
    transcriptSaveTimers,
    ownsAcpSession,
    reloadingSessionsRef,
    pushDebugRef,
    bumpEventsTick,
    delegateMetaRef,
    turnStartedAtRef,
    sendMetaRef,
    isHeadTruncated,
    ensureHeadForPersist,
    appliedSeq: (sessionId: string) =>
      acpSeqBySessionRef.current.get(sessionId) ?? acpSeqSeedRef.current.get(sessionId) ?? null,
  });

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
  const [engineQuotaRows, setEngineQuotaRows] = useState<EngineQuotaEntry[]>(
    () => cachedEngineQuota()?.entries ?? [],
  );
  const [engineQuotaFetchedAt, setEngineQuotaFetchedAt] = useState<number | null>(
    () => cachedEngineQuota()?.savedAt ?? null,
  );
  const engineQuotaFetchedAtRef = useRef<number | null>(engineQuotaFetchedAt);
  engineQuotaFetchedAtRef.current = engineQuotaFetchedAt;
  const lastEngineQuotaTurnRefreshRef = useRef(0);
  const [engineOnline, setEngineOnline] = useState(false);
  const engineOnlineRef = useRef(false);
  // 上一次 engine_quota 应答是「两侧失败退回的旧快照」（2026-11-13 全量
  // 审计批：断网/引擎崩时旧数字冒充实时值；stale 时 fetchedAt 不刷新，
  // 面板按旧时间戳标注快照）。
  const [engineQuotaStale, setEngineQuotaStale] = useState(false);
  const setEngineOnlineTracked = (online: boolean) => {
    engineOnlineRef.current = online;
    setEngineOnline(online);
  };
  const refreshEngineQuota = useCallback((force = false): Promise<void> => {
    const apply = (rows: EngineQuotaEntry[] | null | undefined, replaceEmpty: boolean, stale = false) => {
      if (rows && rows.length > 0) {
        setEngineQuotaRows(rows);
        if (stale) {
          // 旧快照：行照显示，但时间戳/在线状态/本地缓存都不动——
          // 它们只描述「上一次真正取到的时刻」。
          setEngineQuotaStale(true);
          return;
        }
        const now = Date.now();
        setEngineQuotaStale(false);
        engineQuotaFetchedAtRef.current = now;
        setEngineQuotaFetchedAt(now);
        setEngineOnlineTracked(true);
        cacheEngineQuota(rows);
      } else if (replaceEmpty && engineOnlineRef.current) {
        // 引擎在线却说没有配额行（订阅真没了/被清）才清空；引擎停着时
        // engine_quota 空是「不在运行」，不是「没有配额」——保留快照。
        setEngineQuotaRows([]);
      }
    };
    if (force) {
      return fetchEngineQuota(true)
        .then((res) => apply(res.entries, true, res.stale))
        .catch(() => undefined);
    }
    return fetchEngineQuota(false)
      .then((res) => apply(res.entries, true, res.stale))
      .catch(() => undefined);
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
      const last = engineQuotaFetchedAtRef.current ?? 0;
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
      globalQuota,
    });
  }, [availableAgents, availableSessions, currentSessionId, sessionUsageById, engineQuotaRows, engineQuotaFetchedAt, engineOnline, engineQuotaStale, globalQuota]);

  // Portable app update check — delayed so it never stalls first paint.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const t = window.setTimeout(() => {
      void checkAppUpdate().then((info) => {
        if (info?.updateAvailable || info?.note) setAppUpdate(info);
      });
    }, 4000);
    return () => window.clearTimeout(t);
  }, []);

  const handleCheckAppUpdate = useCallback(() => {
    if (!isTauriRuntime() || appUpdateBusy) return;
    setAppUpdateError(null);
    setAppUpdateBusy(true);
    void (async () => {
      try {
        const info = await checkAppUpdate();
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
          note: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setAppUpdateBusy(false);
      }
    })();
  }, [appUpdateBusy, pushDebug]);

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
  const openProjectAtPath = useCallback(async (rawPath: string) => {
    if (IS_DETACHED_WINDOW) return;
    const path = rawPath.trim();
    if (!path) return;
    try {
      const agentId =
        agentsRef.current[0]?.id ??
        availableAgents[0]?.id ??
        agents[0]!.id;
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
        const projectSessions = (await listSessions(project.id)).map(asIdleOnLoad);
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
    }
  // createSessionForProject / refreshProjectContext are stable enough via refs+latest render
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableAgents, pushDebug]);

  useEffect(() => {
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
        listProjects(),
        listAgents(),
        getProxyConfig(),
      ]);
      let resolvedProjects = withoutGhostProjects(
        nextProjects.length > 0 || isTauriRuntime() ? nextProjects : projects
      );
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
        const [projectSessionGroups, chats] = await Promise.all([
          Promise.all(projectList.map((project) => listSessions(project.id))),
          listChatSessions(),
        ]);
        return [
          ...projectSessionGroups.flat(),
          ...chats,
        ].map(asIdleOnLoad);
      };
      // A user can click “新建对话” while the initial storage reads are still
      // in flight. Keep any such Chat rows that were not present in the read
      // result; otherwise the later restore pass would erase the new dialog.
      const setLoadedSessions = (loaded: Session[]): Session[] => {
        const loadedById = new Map(loaded.map((session) => [session.id, session]));
        // Prefer the in-memory row for a Chat created during startup: the
        // backend read may have raced the create, and the async prefs write
        // may not have landed yet.
        for (const session of startupCreatedChatsRef.current) {
          loadedById.set(session.id, session);
        }
        const loadedIds = new Set(loaded.map((session) => session.id));
        const pendingChats = startupCreatedChatsRef.current.filter(
          (session) => !loadedIds.has(session.id),
        );
        const merged = [...pendingChats, ...loadedById.values()];
        setAvailableSessions(merged);
        void repairInjectedLabels(merged);
        return merged;
      };

      // Cold start from Explorer / CLI. A folder that already owns
      // `.marionette` is a project; a plain folder becomes one Chat session.
      if (launchPath) {
        try {
          const agentId = resolvedAgents[0]?.id ?? agents[0]!.id;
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
            setAvailableProjects(resolvedProjects);
            setOpenHereProjectId(project.id);
            setCurrentProjectId(project.id);

            const loadedSessions = await loadAllSessions(resolvedProjects);
            setLoadedSessions(loadedSessions);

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
              setOpenSessionIds([sessionWithPrefs.id]);
              setCurrentSessionId(sessionWithPrefs.id);
              setViewMode("clean");
            }
          } else {
            const session = asIdleOnLoad(result.session);
            const loadedSessions = await loadAllSessions(resolvedProjects);
            setAvailableProjects(resolvedProjects);
            setLoadedSessions([
              session,
              ...loadedSessions.filter((item) => item.id !== session.id),
            ]);
            setOpenHereProjectId(null);
            setCurrentProjectId(CHAT_PROJECT_ID);
            setCurrentSessionId(session.id);
            setOpenSessionIds([session.id]);
            setViewMode("clean");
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
          // Fall through to normal restore.
        }
      }

      setAvailableProjects(resolvedProjects);
      if (resolvedProjects.length > 0) {
        setCurrentProjectId((current) =>
          resolvedProjects.some((project) => project.id === current)
            ? current
            : resolvedProjects[0]!.id,
        );
      } else {
        setCurrentProjectId("");
      }

      const loadedSessions = await loadAllSessions(resolvedProjects);
      const effectiveSessions = setLoadedSessions(loadedSessions);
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
              // Surface tabs ride the serialized tree; the gate trusts the
              // snapshot's existence state. Browser NEVER restores — a cold
              // start must not create a child WebView2.
              isKnownTab: (tabId: string) => {
                if (tabId === "memo") return Boolean(startupSurface?.memoOpen);
                if (tabId.startsWith("document:")) {
                  return (startupSurface?.documents ?? []).some(
                    (tab) => tab.path === tabId.slice("document:".length),
                  );
                }
                // Browser pages (and the legacy singleton) never restore.
                if (tabId === "browser" || browserTabPageId(tabId) !== null) return false;
                return false;
              },
            });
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

    })();
  }, [pushDebug]);

  // Second Marionette process handed us a folder while this UI is already open.
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let unlisten: (() => void) | undefined;
    void listen<string>(OPEN_PATH_EVENT, (event) => {
      const raw = typeof event.payload === "string" ? event.payload.trim() : "";
      if (!raw) return;
      const handoff = parseLaunchHandoffPayload(raw);
      if (handoff.kind === "open-path") void openProjectAtPath(handoff.path);
      else if (handoff.kind === "prompt-link") void applyPromptLinkRef.current(handoff.link);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [openProjectAtPath]);

  // Keep "last window" fresh so a crash / quit mid-session still restores.
  // Detached shells must not overwrite the main window's restore target.
  useEffect(() => {
    if (IS_DETACHED_WINDOW) return;
    if (!currentSessionId || currentSessionId.startsWith("session-empty-")) return;
    if (startupSurface && !surfaceRestoreAppliedRef.current) return;
    saveUiRestore({
      sessionId: currentSessionId,
      projectId: currentProjectId,
      openSessionIds,
      splitLayout: serialize(splitState),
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
    const hot = collectHotSessionIds({
      currentSessionId: currentSessionIdRef.current,
      openSessionIds: openSessionIdsRef.current,
      visibleSessionIds: visibleIdsFromTree(splitStateRef.current),
      recentSessionIds: recentFocusedSessionIdsRef.current,
      sessions: sessionsRef.current,
      delegateMeta: delegateMetaRef.current,
    });
    const cold = coldSessionIdsFromMap(shadowBySessionRef.current, hot);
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

    const drop = new Set(flushed);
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
    let disposed = false;
    let unlistenAcp: (() => void) | undefined;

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
        const watchdog = cancelWatchdogsRef.current.get(sid);
        if (watchdog) clearTimeout(watchdog);
        cancelWatchdogsRef.current.delete(sid);
        cancelIgnoredRef.current.delete(sid);
        releaseTurnSlotWaiters(turnSlotWaitersRef.current, sid);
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
          releaseTurnSlotWaiters(turnSlotWaitersRef.current, payload.sessionId);
        }
        turnEndedAtRef.current[payload.sessionId] = Date.now();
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
        cancelIgnoredRef.current.delete(payload.sessionId);
        // Keep suppressing late Thinking/Reply until a queued follow-up is
        // actually wired — cancel emits turn/complete immediately, before
        // drain creates the next You card. Process death drops the queue.
        const keepSuppressed =
          payload.method !== "process/ended" &&
          payload.method !== "process/stopped" &&
          (pendingSendsRef.current.get(payload.sessionId) ?? []).length > 0;
        if (!keepSuppressed) {
          streamSuppressedRef.current.delete(payload.sessionId);
        }
        turnFinalizeRef.current[payload.sessionId] = finalizeTurnFileChangesRef.current(payload.sessionId);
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
          ctxFreshTurnRef.current[payload.sessionId] = true;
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
        // count completions for the turn's ledger entry. No summary text is kept.
        if (update && getSessionUpdateKind(update) === "compaction_update" && (update as { status?: unknown }).status === "completed") {
          turnCompactionsRef.current[payload.sessionId] = (turnCompactionsRef.current[payload.sessionId] ?? 0) + 1;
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
            streamSuppressedRef.current.has(payload.sessionId) &&
            (extracted.role === "assistant" || extracted.role === "thought");
          if (!streamSuppressed) {
            // 再次进入对话: the agent is producing again while Marionette
            // considers the session idle (post-turn background continuation).
            // Arm on text, thoughts or a new tool call; once armed, any
            // transcript chunk (tool status included) refreshes the quiet timer.
            const reentryArmed = agentReentryRef.current[payload.sessionId];
            const probeTurn = probeTurnRef.current.has(payload.sessionId);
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
                  turnEndedAtRef.current[payload.sessionId] ?? null,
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
              const probeTurn = probeTurnRef.current.has(payload.sessionId);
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
          grokTurnUsageRef.current[sid] = mergeGrokCallUsage(
            grokTurnUsageRef.current[sid],
            call
          );
          const tokens = grokTurnUsageToTurnTokens(grokTurnUsageRef.current[sid]);
          if (tokens) {
            // Grok's per-call numbers ARE a live context reading for this turn.
            ctxFreshTurnRef.current[sid] = true;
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
          grokTurnUsageRef.current[payload.sessionId]
        );
        const promptTokens = extractTurnTokens(payload.data);
        const usedGrokAccum = grokAccum != null;
        const turnTokens = grokAccum ?? promptTokens;
        delete grokTurnUsageRef.current[payload.sessionId];
        const firstChunkAt = turnStartedAtRef.current[payload.sessionId] ?? null;
        const sentAt = turnSentAtRef.current[payload.sessionId] ?? null;
        delete turnSentAtRef.current[payload.sessionId];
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
            const prevCost = grokPrevCostUsdRef.current[payload.sessionId];
            grokPrevCostUsdRef.current[payload.sessionId] = turnCostUsd;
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
          const ctxFresh = ctxFreshTurnRef.current[payload.sessionId] ?? false;
          delete ctxFreshTurnRef.current[payload.sessionId];
          const compactions = turnCompactionsRef.current[payload.sessionId] ?? 0;
          delete turnCompactionsRef.current[payload.sessionId];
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
              sinceMs: ledgerLastRecordRef.current[payload.sessionId] ?? null,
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
          ledgerLastRecordRef.current[payload.sessionId] = endedAt;
          appendTurnSessionRow(ledgerSession?.id ?? payload.sessionId, ledgerEntry);
          // Git-truth edit lines: the turn finalize diff (started at turn end)
          // resolves after this point; its rows overwrite the tool-text estimate.
          void turnFinalizeRef.current[payload.sessionId]?.then((rows) => {
            delete turnFinalizeRef.current[payload.sessionId];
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
          delete turnStartedAtRef.current[payload.sessionId];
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
          const probeTurn = probeTurnRef.current.has(payload.sessionId);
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
        const silentTurnEnded = silentTurnRef.current.delete(payload.sessionId);
        const probeTurnEnded = probeTurnRef.current.delete(payload.sessionId);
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
        const endedHard = payload.method === "process/ended";
        const detail =
          payload.data && typeof payload.data === "object"
            ? String((payload.data as { message?: unknown }).message ?? "Agent process ended")
            : endedHard
              ? "Agent process ended"
              : "Agent process stopped";
        // Drop queued follow-ups — the process cannot receive them anymore.
        pendingSendsRef.current.delete(payload.sessionId);
        flushingSendRef.current.delete(payload.sessionId);
        silentTurnRef.current.delete(payload.sessionId);
        probeTurnRef.current.delete(payload.sessionId);
        setQueuedStripTick((t) => t + 1);
        // Zombie Ask / Plan / Permission cards block the composer — clear for this session.
        setAskPrompt((cur) => (cur?.sessionId === payload.sessionId ? null : cur));
        setPlanApproval((cur) => (cur?.sessionId === payload.sessionId ? null : cur));
        setPlanApprovalBusy(false);
        setPermissionPrompt((cur) => (cur?.sessionId === payload.sessionId ? null : cur));
        updateSessionEvents(
          payload.sessionId,
          (current) => expirePendingPrompts(current, payload.sessionId, "timeout"),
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
          const exitTitle = benignIdleExit ? t("app.agentIdleExited") : t("app.agentExited");
          updateSessionEvents(
            sid,
            (current) => [
              ...current,
              {
                type: "assistant_message" as const,
                sessionId: sid,
                text: `**${exitTitle}**\n\n${t("app.agentExitedDesc", { detail })}`,
                createdAt: new Date().toISOString(),
              },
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
        if (payload.sessionId === currentSessionIdRef.current) {
          setSessionCapabilities(null);
        }
        if (endedHard) {
          // Mid-turn crashes are announced by the native `turn/complete(error)`
          // path. An idle CLI self-exit deliberately stays quiet.
          cancelScheduledDesktopNotify(payload.sessionId);
        }
        // Drop dead process bookkeeping so the next warm can respawn cleanly.
        void stopAcpSession(payload.sessionId).catch(() => undefined);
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
        if (errText) {
          const sess = sessionsRef.current.find((s) => s.id === payload.sessionId);
          const sessAgentId = sess?.agentId;
          const sessAgent = sessAgentId
            ? agentsRef.current.find((a) => a.id === sessAgentId)
            : undefined;
          const caps = capsByIdRef.current[payload.sessionId];
          const currentModel =
            (payload.sessionId === currentSessionIdRef.current
              ? activeModelIdRef.current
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

      // ACP permission prompt (P1-D) — not auto-allowed.
      if (payload.method === "permission/prompt" && payload.data && typeof payload.data === "object") {
        const data = payload.data as Record<string, unknown>;
        const requestId = typeof data.requestId === "string" ? data.requestId : "";
        if (requestId) {
          const rawOptions = Array.isArray(data.options) ? data.options : [];
          const options = rawOptions
            .map((opt) => {
              if (!opt || typeof opt !== "object") return null;
              const o = opt as Record<string, unknown>;
              const optionId = typeof o.optionId === "string" ? o.optionId : "";
              if (!optionId) return null;
              return {
                optionId,
                name: typeof o.name === "string" ? o.name : optionId,
                kind: typeof o.kind === "string" ? o.kind : "",
              };
            })
            .filter((o): o is NonNullable<typeof o> => o != null);
          const title = typeof data.title === "string" ? data.title : "Permission required";
          const detail = typeof data.detail === "string" ? data.detail : null;
          const planMarkdown = extractPermissionPlanMarkdown({
            title,
            detail,
            options,
            params: data.params,
            planMarkdown: data.planMarkdown ?? data.plan_markdown,
          });
          if (planMarkdown) {
            setPlanApproval({
              requestId,
              sessionId: payload.sessionId,
              planMarkdown,
              title,
              permissionOptions: options,
            });
            updateSessionEvents(
              payload.sessionId,
              (current) =>
                upsertPromptEvent(
                  current,
                  planPromptEvent({
                    sessionId: payload.sessionId,
                    requestId,
                    source: "permission",
                    title,
                    planMarkdown,
                    options,
                  }),
                ),
              { publish: true },
            );
          } else {
            setPermissionPrompt({
              requestId,
              sessionId: payload.sessionId,
              title,
              detail,
              planMarkdown,
              options,
            });
          }
          stealFocusForPrompt(payload.sessionId);
          cancelScheduledDesktopNotify(payload.sessionId);
        }
      }
      // resolved = 另一个面（Telegram 按钮）已解答；与本窗口的点击、超时一样收卡片。
      if (payload.method === "permission/timeout" || payload.method === "permission/resolved") {
        const data = payload.data as { requestId?: string } | null;
        const requestId = data?.requestId;
        const timedOut = payload.method === "permission/timeout";
        setPermissionPrompt((current) => {
          if (!current) return current;
          if (requestId && requestId === current.requestId) return null;
          return current;
        });
        setPlanApproval((current) => {
          if (!current) return current;
          if (requestId && requestId === current.requestId) return null;
          return current;
        });
        if (requestId) {
          updateSessionEvents(
            payload.sessionId,
            (current) =>
              patchPromptEvent(current, requestId, {
                status: timedOut ? "timeout" : "answered",
                decisionLabel: timedOut ? t("app.timedOut") : t("app.answeredElsewhere"),
              }),
            { publish: true },
          );
        }
      }

      // Grok `_x.ai/ask_user_question` → interactive choice card
      if (payload.method === "question/prompt" && payload.data) {
        const parsed = parseAskQuestionPrompt(payload.sessionId, payload.data);
        if (parsed) {
          setAskPrompt(parsed);
          updateSessionEvents(
            payload.sessionId,
            (current) => upsertPromptEvent(current, askPromptEvent(parsed)),
            { publish: true },
          );
          stealFocusForPrompt(payload.sessionId);
          // Receipt on disk: an ask that never reaches the screen is otherwise
          // invisible in dev.log (Rust only logs that it emitted the request).
          pushDebug({
            sessionId: payload.sessionId,
            level: "info",
            source: "question",
            summary: `ask card ready · ${parsed.questions.length} question(s)`,
            detail: parsed.requestId,
          });
          cancelScheduledDesktopNotify(payload.sessionId);
        } else {
          pushDebug({
            sessionId: payload.sessionId,
            level: "warn",
            source: "question",
            summary: "question/prompt arrived but did not parse — no card shown",
            detail: JSON.stringify(payload.data).slice(0, 800),
          });
        }
      }
      if (payload.method === "question/timeout" || payload.method === "question/resolved") {
        const data = payload.data as { requestId?: string } | null;
        const requestId = data?.requestId;
        const timedOut = payload.method === "question/timeout";
        setAskPrompt((current) => {
          if (!current) return current;
          if (requestId && requestId === current.requestId) return null;
          return current;
        });
        if (requestId) {
          updateSessionEvents(
            payload.sessionId,
            (current) =>
              patchPromptEvent(current, requestId, {
                status: timedOut ? "timeout" : "answered",
                decisionLabel: timedOut ? t("app.timedOut") : t("app.answeredElsewhere"),
              }),
            { publish: true },
          );
        }
      }

      // Grok `_x.ai/exit_plan_mode` → plan approval card (Codeg wire format)
      if (payload.method === "plan/approval" && payload.data && typeof payload.data === "object") {
        const data = payload.data as Record<string, unknown>;
        const requestId = typeof data.requestId === "string" ? data.requestId : "";
        if (requestId) {
          const planMarkdown =
            typeof data.planMarkdown === "string"
              ? data.planMarkdown
              : typeof data.plan_markdown === "string"
                ? data.plan_markdown
                : "";
          setPlanApproval({
            requestId,
            sessionId: payload.sessionId,
            toolCallId:
              typeof data.toolCallId === "string"
                ? data.toolCallId
                : typeof data.tool_call_id === "string"
                  ? data.tool_call_id
                  : null,
            planMarkdown,
          });
          updateSessionEvents(
            payload.sessionId,
            (current) =>
              upsertPromptEvent(
                current,
                planPromptEvent({
                  sessionId: payload.sessionId,
                  requestId,
                  source: "plan_approval",
                  planMarkdown,
                }),
              ),
            { publish: true },
          );
          stealFocusForPrompt(payload.sessionId);
          cancelScheduledDesktopNotify(payload.sessionId);
        }
      }
      if (payload.method === "plan/timeout" || payload.method === "plan/resolved") {
        const data = payload.data as { requestId?: string } | null;
        const requestId = data?.requestId;
        const timedOut = payload.method === "plan/timeout";
        setPlanApproval((current) => {
          if (!current) return current;
          if (requestId && requestId === current.requestId) return null;
          return current;
        });
        if (requestId) {
          updateSessionEvents(
            payload.sessionId,
            (current) =>
              patchPromptEvent(current, requestId, {
                status: timedOut ? "timeout" : "answered",
                decisionLabel: timedOut ? t("app.timedOut") : t("app.answeredElsewhere"),
              }),
            { publish: true },
          );
        }
      }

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
          if (modeId && payload.sessionId === currentSessionIdRef.current) {
            setSessionCapabilities((caps) =>
              caps ? { ...caps, currentMode: modeId } : caps,
            );
          }
        }
      }
    };

    // ── acp-event stream batching ──────────────────────────────────────────
    // 2026-10-16 假死根因:两个 agent 并发流式输出时 acp-event 以 60–80 条/秒
    // 到达,每条事件各自触发根组件 setState(整条聊天栏重建),渲染主线程被
    // 打满,暂停/关闭按钮再也无法响应,只能杀进程。改为先收进缓冲、每
    // ACP_EVENT_FLUSH_MS 统一应用一次:同一次 flush 里的全部 setState 会被
    // React 18 合并成一个渲染批次,而文本到达延迟仍远低于感知阈值。
    const ACP_EVENT_FLUSH_MS = 50;
    // 每片最多同步消化的事件数：重放/追赶可能一次塞进几千条，单循环照旧
    // 打满主线程（假死根因的变体）——每片之间让出事件循环。
    const ACP_FLUSH_CHUNK = 200;
    const acpInbox: AcpEvent[] = [];
    let acpFlushTimer: number | undefined;
    /** 这一轮 flush 是什么时候排上的：定时器明显晚到 = 页面刚被冻过。 */
    let acpFlushScheduledAt = 0;
    /** 页面离开 / 回来的时刻：回来一瞬到达的事件属于补账，不是直播。 */
    let hiddenAt = 0;
    let resumedAt = 0;
    // ── 恢复补账（2026-12-14，lib/revealCatchUp.ts）───────────────────────
    // 最小化 / 托盘隐藏会冻住页面，整场回合的事件在 WebView2 里排队，回来
    // 时一次灌入。按 200 条一片演出，用户看到的是「已完成的内容从头到尾
    // 再流一遍」。恢复窗口内整批落定、一次渲染：补账要么一次吃完（3000
    // 条以内），要么下一轮继续，全程静止；窗口关闭后新到的字才恢复节拍。
    const ACP_CATCH_UP_CHUNK = 3000;
    /** flush 定时器比排定时间晚这么多，说明主线程/页面停过。 */
    const ACP_LATE_FLUSH_MS = 1000;
    /** 回到可见后这段时间内到达的事件算挂起期间积压的。 */
    const RESUME_BACKLOG_MS = 800;
    /** 真的离开过（不是一闪而过），且刚回来——这批是积压。 */
    const wasAway = (now: number): boolean =>
      resumedAt > 0 &&
      hiddenAt > 0 &&
      resumedAt - hiddenAt > 500 &&
      now - resumedAt < RESUME_BACKLOG_MS;
    // ── 投递缺口恢复（2026-11-18：主线程冻结静默吞掉一条完整回复）──
    // 后端给每条 acp-event 盖了按会话递增的 seq；看到 seq 跳跃 = 有投递被
    // 丢（emit 卡死 / 主线程冻结 / 页面重载。**挂起不算**：被 TrySuspend 的页面
    // 由 WebView2 代为排队，恢复时原样送达——2026-12-06 实测）。处理方式：扣住
    // 该会话的后续事件，向后端补齐缺口后按序回灌 inbox；重复投递（seq ≤ 已见）
    // 直接丢弃。
    //
    // 基线（2026-12-06）：第一次见到某会话的事件时，转录装载若留了游标
    // （`acpSeqSeedRef`）就从游标起算——窗口重载 / 撕窗合并边界**要**对账：
    // 「处理到哪了」以磁盘为准（转录末行带着游标），漏掉的是游标之后的那
    // 一段，装载时已主动补收过一次。没有游标（旧转录）才退回「第一条到达
    // 的事件」当基线。
    const lastSeqBySession = acpSeqBySessionRef.current;
    const holdBySession = new Map<string, AcpEvent[]>();
    const replayInflight = new Set<string>();
    const replayAttempts = new Map<string, number>();
    /** 一次补发要一页；页面是满的就说明后面可能还有。 */
    const REPLAY_PAGE = 2048;
    /** 等着要下一页的会话——上一页应用完（inbox 排空）再要。 */
    const drainAgain = new Set<string>();
    const requestAcpReplay = (sessionId: string, sinceSeq: number) => {
      if (replayInflight.has(sessionId)) return;
      replayInflight.add(sessionId);
      const target =
        IS_DETACHED_WINDOW && DETACHED_SESSION_ID
          ? `detached-${DETACHED_SESSION_ID}`
          : "main";
      void invoke<AcpEvent[]>("acp_replay_events", {
        sessionId,
        sinceSeq,
        target,
        limit: REPLAY_PAGE,
      })
        .then((missed) => {
          const held = holdBySession.get(sessionId) ?? [];
          holdBySession.delete(sessionId);
          acpInbox.unshift(...(missed ?? []), ...held);
          if ((missed ?? []).length >= REPLAY_PAGE) drainAgain.add(sessionId);
        })
        .catch(() => {
          // 后端拒绝（旧版本二进制等）：放行扣住的事件——宁可残缺不要卡死。
          drainAgain.delete(sessionId);
          const held = holdBySession.get(sessionId) ?? [];
          holdBySession.delete(sessionId);
          acpInbox.unshift(...held);
        })
        .finally(() => {
          replayInflight.delete(sessionId);
          scheduleAcpFlush();
        });
    };
    acpReplayRef.current = requestAcpReplay;

    // ── 转录未就绪的对话：先扣住，装完再叠上去（2026-12-06）──
    // rail 里只有新事件、没有磁盘上的历史时，下一次落盘是「整份重写」，
    // 会把历史吃掉——页面重载后在后台跑着的对话、被冷淘汰后又来事件的
    // 对话、装载途中恰好有事件到达的对话都中招。所以一个对话的事件只在
    // 它的转录装载完成之后才应用。
    const historyHold = new Map<string, AcpEvent[]>();
    const transcriptReady = (sessionId: string): boolean =>
      transcriptLoadedRef.current.has(sessionId) &&
      !transcriptLoadingRef.current.has(sessionId);
    const holdForHistory = (sessionId: string, payload: AcpEvent) => {
      let held = historyHold.get(sessionId);
      if (!held) historyHold.set(sessionId, (held = []));
      held.push(payload);
      if (held.length > 1) return;
      void transcriptReadyRef
        .current(sessionId)
        .catch(() => undefined)
        .finally(() => {
          const waiting = historyHold.get(sessionId);
          historyHold.delete(sessionId);
          if (waiting && waiting.length > 0) {
            acpInbox.unshift(...waiting);
            scheduleAcpFlush();
          }
        });
    };
    const flushAcpInbox = () => {
      acpFlushTimer = undefined;
      if (disposed) {
        acpInbox.length = 0;
        return;
      }
      if (acpInbox.length === 0) {
        // 补发全部结束、也没有积压：给一小段安静期后恢复演出。
        if (isRevealSettled() && replayInflight.size === 0) endRevealCatchUpSoon();
        return;
      }
      const flushNow = performance.now();
      // 定时器明显晚到且堆积成山：页面刚被冻过（没等到 visibilitychange 的
      // 兜底——主线程长阻塞、极长挂起都走这条）。
      if (
        !isRevealSettled(flushNow) &&
        acpInbox.length >= 40 &&
        flushNow - acpFlushScheduledAt > ACP_LATE_FLUSH_MS
      ) {
        beginRevealCatchUp(flushNow);
        endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, flushNow);
      }
      const catchingUp = isRevealSettled(flushNow);
      if (catchingUp) extendRevealCatchUp(flushNow);
      const batch = acpInbox.splice(
        0,
        catchingUp ? Math.min(acpInbox.length, ACP_CATCH_UP_CHUNK) : ACP_FLUSH_CHUNK,
      );
      livePaintSetRef.current = currentPaintSet();
      // One bad event must not drop the rest of the batch.
      for (const payload of batch) {
        // Any event for a session proves its agent is alive — retire the
        // send-silence watchdog before guards can skip the event.
        if (payload.sessionId) clearSendSilenceWatchdog(payload.sessionId);
        try {
          // Guards run at processing time, exactly as they did pre-batching —
          // ownership / reload state may flip while events sit in the inbox.
          if (payload.sessionId && !ownsAcpSession(payload.sessionId)) continue;
          if (payload.sessionId && reloadingSessionsRef.current.has(payload.sessionId)) continue;
          // Its transcript is not in the rail (never loaded, still loading, or
          // evicted): applying now would build a rail of events without the
          // history under them — and the next flush rewrites the file from it.
          if (payload.sessionId && !transcriptReady(payload.sessionId)) {
            holdForHistory(payload.sessionId, payload);
            continue;
          }
          // Seq gap recovery — see the block comment above acpInbox.
          const seq =
            typeof payload.seq === "number" && payload.seq > 0 ? payload.seq : 0;
          if (payload.sessionId && seq > 0) {
            const sid = payload.sessionId;
            if (holdBySession.has(sid)) {
              // A refill for this session is in flight; keep order intact.
              holdBySession.get(sid)!.push(payload);
              continue;
            }
            const last = lastSeqBySession.get(sid) ?? acpSeqSeedRef.current.get(sid);
            if (last === undefined) {
              lastSeqBySession.set(sid, seq);
            } else if (seq <= last) {
              continue; // duplicate delivery
            } else if (seq === last + 1) {
              acpSeqSeedRef.current.delete(sid);
              lastSeqBySession.set(sid, seq);
            } else {
              const gapKey = `${sid}:${last}`;
              if ((replayAttempts.get(gapKey) ?? 0) >= 1) {
                // One refill already tried and missed (neither the ring nor the
                // journal reaches back that far). Accept the loss rather than
                // wedge the session.
                replayAttempts.delete(gapKey);
                acpSeqSeedRef.current.delete(sid);
                lastSeqBySession.set(sid, seq);
              } else {
                replayAttempts.set(gapKey, 1);
                holdBySession.set(sid, [payload]);
                requestAcpReplay(sid, last);
                continue;
              }
            }
          }
          handleAcpEvent(payload);
        } catch (err) {
          pushDebug({
            sessionId: payload.sessionId,
            level: "error",
            source: "acp",
            summary: `event handler failed: ${String(err)}`,
          });
        }
      }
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
      // 还有积压：下一片在事件循环里继续（0ms 让出主线程）。
      if (acpInbox.length > 0) {
        acpFlushTimer = window.setTimeout(flushAcpInbox, 0);
      } else {
        // 排空了：上一页补发是满页的会话可能还有下一页。回合若已经结束，
        // 就不会再有「下一条事件」来触发缺口补收——这里主动要。
        for (const sessionId of drainAgain) {
          if (
            replayInflight.has(sessionId) ||
            holdBySession.has(sessionId) ||
            historyHold.has(sessionId)
          ) {
            continue;
          }
          drainAgain.delete(sessionId);
          const last = lastSeqBySession.get(sessionId);
          if (last !== undefined) requestAcpReplay(sessionId, last);
        }
        // 补账落定：再给一小段安静期（后面的投递波次还在路上），然后恢复
        // 正常的流式演出。只缩短不延长——持续输出的回合不会把窗口撑大。
        // 还有补发在飞就先等它：缺口那批也属于「没人在看时到的」。
        if (catchingUp && replayInflight.size === 0) endRevealCatchUpSoon();
      }
    };
    const scheduleAcpFlush = () => {
      if (acpFlushTimer === undefined) {
        acpFlushScheduledAt = performance.now();
        acpFlushTimer = window.setTimeout(flushAcpInbox, ACP_EVENT_FLUSH_MS);
      }
    };

    void listen<AcpEvent>("acp-event", (event) => {
      if (disposed) return;
      const now = performance.now();
      // 回到可见后一瞬到达 = 挂起期间排队的那批：补账，不演出。投递分几波
      // 到也接得住（每次都在窗口内重新计时）。
      if (!isRevealSettled(now) && wasAway(now)) {
        beginRevealCatchUp(now);
        endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, now);
      }
      acpInbox.push(event.payload);
      scheduleAcpFlush();
    }).then((dispose) => {
      if (disposed) {
        dispose();
        return;
      }
      unlistenAcp = dispose;
      if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID) {
        void setDetachedSessionOwner(DETACHED_SESSION_ID, true);
        void emit(DETACHED_READY_EVENT, {
          sessionId: DETACHED_SESSION_ID,
        } satisfies DetachedReadyPayload);
      }
    });

    // 回到可见（2026-12-14）：先把挂起期间的积压按「最终态」落定（见
    // lib/revealCatchUp.ts），再对账投递缺口。挂起本身不丢事件（WebView2
    // 代为排队）；这里的 replay 只兜队列溢出 / 极长挂起。
    const onVisibilityChange = () => {
      const now = performance.now();
      if (document.visibilityState !== "visible") {
        hiddenAt = now;
        return;
      }
      resumedAt = now;
      // 一闪而过的隐藏不算「没人在看」：没冻住、也没错过什么，不压演出。
      if (hiddenAt > 0 && now - hiddenAt > 500) {
        beginRevealCatchUp(now);
        endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, now);
      }
      for (const [sessionId, last] of lastSeqBySession) requestAcpReplay(sessionId, last);
      scheduleAcpFlush();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      // Drain whatever is still in the inbox so teardown (unmount / detached
      // hide) cannot silently drop up to one flush window of stream. Also
      // clears the pending timer slot; a late callback on an empty inbox is a
      // no-op.
      flushAcpInbox();
      disposed = true;
      if (acpReplayRef.current === requestAcpReplay) acpReplayRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (IS_DETACHED_WINDOW && DETACHED_SESSION_ID) {
        void setDetachedSessionOwner(DETACHED_SESSION_ID, false);
      }
      unlistenAcp?.();
      for (const t of cancelWatchdogsRef.current.values()) clearTimeout(t);
      cancelWatchdogsRef.current.clear();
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
      void persistRailsNow(DETACHED_SESSION_ID).finally(release);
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
    const next = label.trim() || "New session";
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
      void stopAcpSession(sessionId)
        .catch(() => undefined)
        .then(() => {
          acpBootstrapRef.current.delete(sessionId);
          acpNeedsHistoryRef.current.add(sessionId);
          setSessionStatusById(sessionId, "exited");
          if (sessionId === currentSessionIdRef.current) setSessionCapabilities(null);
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
        streamSuppressedRef.current.add(sessionId);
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
    (sessionId: string, banner: string) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || !canPark(session)) return;
      const midTurn = session.status === "running" || session.status === "starting";
      if (midTurn) {
        streamSuppressedRef.current.add(sessionId);
        updateSessionEvents(sessionId, (current) =>
          sealOpenAssistantReplies(markOpenTools(current, sessionId, "cancelled"), sessionId),
        { publish: true });
      }
      parkSessionProcess(sessionId, {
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
  const escPromptRef = useRef({
    permissionPrompt,
    askPrompt,
    planApproval,
    diffPreview,
    projectDialogOpen,
    projectAdding,
  });
  const layoutPersistWarnedRef = useRef(false);
  useEffect(() => {
    escPromptRef.current = {
      permissionPrompt,
      askPrompt,
      planApproval,
      diffPreview,
      projectDialogOpen,
      projectAdding,
    };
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
      const { permissionPrompt, askPrompt, planApproval } = escPromptRef.current;
      const events = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
      const delegateBusy = [...delegateMetaRef.current.values()].some(
        (meta) => !meta.finished && meta.parentId === sessionId,
      );
      return {
        status: session.status,
        delegated: delegateBusy || isDelegatedWorkerSession(session),
        unreadAttention: doneUnreadIdsRef.current.has(sessionId),
        approvalPending:
          permissionPrompt?.sessionId === sessionId || planApproval?.sessionId === sessionId,
        questionPending: askPrompt?.sessionId === sessionId,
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

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = setInterval(() => {
      const { permissionPrompt, askPrompt, planApproval } = escPromptRef.current;
      const now = Date.now();
      const pendingSessionIds = new Set(
        [permissionPrompt, askPrompt, planApproval]
          .map((prompt) => prompt?.sessionId)
          .filter((id): id is string => Boolean(id)),
      );
      const queuedSessionIds = new Set(pendingSendsRef.current.keys());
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
        [...pendingSendsRef.current.values()].some((items) => items.length > 0) ||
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
      if (isHeadTruncated(sessionId)) await ensureFullTranscript(sessionId);
      const events = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
      // Nothing to copy means the anchor is gone (the reply was truncated or
      // the transcript reloaded) — bail before creating a dialog.
      if (forkCutIndex(events, anchor) < 0) return;

      const label = t("app.forkLabel", { label: source.label });
      const created =
        source.projectId === CHAT_PROJECT_ID
          ? await createChatSession(source.agentId, label, source.cwd || null)
          : await createSessionApi(source.projectId, source.agentId);
      if (!created) return;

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
      setSessionCapabilities(capsByIdRef.current[forked.id] ?? null);
      setActiveModelId(null);

      // Subtask cards and handoffs point at the old dialog's children and
      // paths, so the copy drops them.
      const copied = forkCopyEvents(events, anchor, forked.id);
      if (!copied) return;
      updateSessionEvents(forked.id, () => copied, { publish: true });
      // The agent starts empty; the first send carries this transcript.
      acpNeedsHistoryRef.current.add(forked.id);

      try {
        await writeTranscript(forked.id, persistableEventsForSession(copied, forked.id));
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
      notePersisted(sessionId, []);
      pushDebugRef.current({
        sessionId,
        level: "info",
        source: "transcript",
        summary: "transcript load failed; new events will be appended, not rewritten",
        detail: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    // 投递基线以磁盘为准（2026-12-06）：末行带着游标就丢掉内存里的旧基线
    // 改用游标，并立刻补收游标之后的事件——页面重载 / 渲染进程被杀 / 撕窗
    // 合并期间漏掉的那一段在这里回灌（补发结果走 inbox，叠加在刚装载的转录
    // 之上）；没有漏就是一次空往返。旧转录没有游标：退回「第一条到达的事件」。
    acpSeqBySessionRef.current.delete(sessionId);
    acpSeqSeedRef.current.delete(sessionId);
    if (typeof page.appliedSeq === "number" && page.appliedSeq > 0) {
      acpSeqSeedRef.current.set(sessionId, page.appliedSeq);
      acpReplayRef.current?.(sessionId, page.appliedSeq);
    }
    let parsed = parseTranscriptEvents(page.events);
    const truncated = page.firstLine > 0;
    writeOlderHead(sessionId, truncated ? { firstLine: page.firstLine, loading: false } : null);
    // If the agent process is gone, close orphan pending/in_progress tools so
    // Clean View does not treat a multi-hundred-tool history as still working
    // (that path used to force-open shell cards and freeze the WebView).
    const sess = sessionsRef.current.find((s) => s.id === sessionId);
    // Chief tee 回填：chief/worker 的离线跨度在 tee 里，空转录也要走回填。
    const chiefOrigin = isChiefOrigin(sess?.origin);
    if (parsed.length === 0 && !chiefOrigin) return;
    const live =
      sess != null &&
      (sess.status === "running" ||
        sess.status === "starting" ||
        sess.status === "waiting");
    if (
      !live &&
      parsed.some(
        (e) => e.type === "tool_call" && isToolInProgress(e.status),
      )
    ) {
      parsed = markOpenTools(parsed, sessionId, "cancelled");
      // 截断态只改内存 rail、不回写磁盘——宁留旧的开放工具标记，也不为它
      // 全量重写文件（回写守卫见 rails 的 flush 路径）。
      if (!truncated) {
        const marked = persistableEventsForSession(parsed, sessionId);
        notePersisted(sessionId, marked);
        // P0-2: this load-time rewrite must land before tee replay starts.
        // Otherwise the older full rewrite can race the replay append and drop
        // the very cards the replay just materialized.
        await writeTranscript(sessionId, marked, page.appliedSeq ?? null).catch(() => undefined);
      }
    }
    const existing = shadowBySessionRef.current.get(sessionId);
    if (!existing || existing.length === 0) {
      updateSessionEvents(sessionId, () => parsed, { publish: true });
      // 播种 append 账本：文件里已有的 = 这段尾部的 persistable 视图。
      notePersisted(sessionId, persistableEventsForSession(parsed, sessionId));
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

  /** 向上翻页：SessionView 顶部「加载更早」→ 前插一段历史到 rail。 */
  const loadOlderTranscript = useCallback(
    async (sessionId: string) => {
      const head = olderHeadsRef.current[sessionId];
      if (!head || head.firstLine <= 0 || head.loading) return;
      const first = Math.max(0, head.firstLine - TRANSCRIPT_TAIL_EVENTS);
      const count = head.firstLine - first;
      writeOlderHead(sessionId, { ...head, loading: true });
      try {
        const page = await loadTranscriptWindow(sessionId, first, count);
        const parsed = parseTranscriptEvents(page.events);
        if (parsed.length > 0) {
          updateSessionEvents(sessionId, (current) => [...parsed, ...current], { publish: true });
        }
        writeOlderHead(
          sessionId,
          page.firstLine <= 0 ? null : { firstLine: page.firstLine, loading: false },
        );
      } catch (error) {
        writeOlderHead(sessionId, { ...head, loading: false });
        pushDebug({
          sessionId,
          level: "warn",
          source: "transcript",
          summary: "load older transcript failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [updateSessionEvents, pushDebug],
  );
  loadOlderTranscriptRef.current = loadOlderTranscript;

  /**
   * 补齐截断的头部（一次性把 [0, firstLine) 全部装入 rail）。全量回写前的
   * 守卫：rail 只装了尾部，直接 writeTranscript 会把磁盘上的历史头吃掉。
   * 编辑重发 / agent 交接 / 冷热淘汰这些结构性改动前必须先经过它。
   */
  const ensureFullTranscript = useCallback(
    async (sessionId: string) => {
      let head = olderHeadsRef.current[sessionId];
      while (head && head.firstLine > 0) {
        const page = await loadTranscriptWindow(sessionId, 0, head.firstLine);
        const parsed = parseTranscriptEvents(page.events);
        if (parsed.length > 0) {
          // publish: true —— 补头必须立刻反映到视图：曾经静默进 shadow，装
          // 完清掉 olderHeads 后哨兵消失、界面却还停在尾部窗口（2026-10-31
          // 哨兵缺失的根因形态）。
          updateSessionEvents(sessionId, (current) => [...parsed, ...current], { publish: true });
        }
        if (page.firstLine <= 0) {
          writeOlderHead(sessionId, null);
          head = undefined;
        } else {
          // 窗口没吃满（上游异常）——防死循环，标记到位后退出。
          const nextHead = { firstLine: page.firstLine, loading: false };
          writeOlderHead(sessionId, nextHead);
          head = page.firstLine < head.firstLine ? nextHead : undefined;
        }
      }
    },
    [updateSessionEvents],
  );
  ensureHeadForPersistRef.current = ensureFullTranscript;

  /**
   * 统一的「立即落盘当前 rail」入口：显式全量写之前的截断守卫 + append 账本
   * 同步。交接 / 撕窗 / 编辑重发 / 冷淘汰等直接写盘的路径一律走它。
   */
  const persistRailsNow = useCallback(
    async (sessionId: string) => {
      if (!isTauriRuntime()) return;
      let events = persistableEventsForSession(
        shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS,
        sessionId,
      );
      if (events.length === 0) return;
      if (isHeadTruncated(sessionId)) {
        await ensureFullTranscript(sessionId);
        events = persistableEventsForSession(
          shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS,
          sessionId,
        );
        if (events.length === 0) return;
      }
      notePersisted(sessionId, events);
      await writeTranscript(
        sessionId,
        events,
        acpSeqBySessionRef.current.get(sessionId) ?? null,
      );
    },
    [isHeadTruncated, ensureFullTranscript],
  );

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
        activeModelIdRef.current ||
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

  const probedAgentId =
    availableSessions.find((s) => s.id === currentSessionId)?.agentId ??
    availableAgents[0]?.id ??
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

  const handleGrokUpdate = useCallback(
    async (agentId: string) => {
      setUpdateBusy(true);
      pushDebug({
        level: "info",
        source: "auth",
        summary: "start grok update",
      });
      const result = await startGrokUpdate();
      setUpdateBusy(false);
      setAuthHintFor(
        agentId,
        result?.started
          ? t("app.updateLaunched")
          : result?.message || t("app.updateLaunchFailed"),
        "upgrade"
      );
    },
    [pushDebug, setAuthHintFor]
  );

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
            probeTurnRef.current.add(sid);
            try {
              await sendAcpPrompt(sid, limitCommand, [], true);
            } catch (error) {
              probeTurnRef.current.delete(sid);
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
      if (probeTurnRef.current.has(sessionId)) return;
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
    if (typeof size !== "number") return;
    setSessionUsageById((current) => {
      const next = applyModelContextSize(current[sid], size);
      if (!next) return current;
      return { ...current, [sid]: next };
    });
  }, [currentSessionId, sessionCapabilities, activeModelId]);

  // Drag-resize: mutate CSS vars on the grid during move (no React re-render).
  // Commit width to state + localStorage only on mouseup.
  useEffect(() => {
    if (!resizingSide) return;

    let raf = 0;
    const side = resizingSide;

    const applyCss = (left: number, right: number) => {
      const el = workspaceGridRef.current;
      if (!el) return;
      el.style.setProperty("--left-panel-width", `${left}px`);
      el.style.setProperty("--right-panel-width", `${right}px`);
    };

    const onMove = (event: MouseEvent) => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (side === "left") {
          leftWidthRef.current = clamp(event.clientX, LEFT_PANEL_MIN, LEFT_PANEL_MAX);
        } else {
          rightWidthRef.current = clamp(
            window.innerWidth - event.clientX,
            rightPanelMin(),
            RIGHT_PANEL_MAX
          );
        }
        applyCss(leftWidthRef.current, rightWidthRef.current);
      });
    };

    const onUp = () => {
      if (raf) cancelAnimationFrame(raf);
      const nextLeft = leftWidthRef.current;
      const nextRight = rightWidthRef.current;
      setLeftWidth(nextLeft);
      setRightWidth(nextRight);
      try {
        window.localStorage.setItem(
          LAYOUT_STORAGE_KEY,
          JSON.stringify({ leftWidth: nextLeft, rightWidth: nextRight })
        );
      } catch (err) {
        // ignore quota / private mode — but say it once, not per pointermove.
        if (!layoutPersistWarnedRef.current) {
          layoutPersistWarnedRef.current = true;
          console.warn("[layout] persist failed (quota / private mode)", err);
        }
      }
      setResizingSide(null);
    };

    document.body.classList.add("is-panel-resizing");
    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mouseup", onUp);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.body.classList.remove("is-panel-resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizingSide]);

  const currentProject = useMemo(
    () => {
      const selected = availableProjects.find((project) => project.id === currentProjectId);
      if (selected || currentProjectId === CHAT_PROJECT_ID) return selected;
      return availableProjects[0] ?? (isTauriRuntime() ? undefined : projects[0]);
    },
    [availableProjects, currentProjectId]
  );

  const projectSessions = useMemo(
    () => availableSessions.filter((session) => session.projectId === currentProject?.id),
    [availableSessions, currentProject]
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

  const [acpTerminals, setAcpTerminals] = useState<AcpTerminalRow[]>([]);
  const [backgroundTick, setBackgroundTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const pull = () => {
      void listAcpTerminals().then((rows) => {
        if (!alive) return;
        const running = new Set<string>();
        for (const row of rows) {
          if (row.running) running.add(row.sessionId);
        }
        runningTerminalSessionIdsRef.current = running;
        setAcpTerminals((prev) => (sameTerminals(prev, rows) ? prev : rows));
      });
    };
    const gatedPull = () => {
      // 窗口藏后台时暂停轮询（可见即恢复）——终端列表不是藏后台时要新鲜的。
      if (document.hidden) return;
      pull();
    };
    pull();
    const id = window.setInterval(gatedPull, 3000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  useEffect(() => {
    // delegateMeta/delegateQueue/pendingSends 都是 ref——子代理启动/结束、
    // 排队入列都会 bump queuedStripTick，会话状态翻转走这里重算。
    setBackgroundTick((t) => t + 1);
  }, [queuedStripTick, availableSessions, permissionPrompt, askPrompt, planApproval]);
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
      if (items.length > 0) queuedSends.set(sessionId, items.length);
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
      for (const item of items) {
        scheduledSends.push({
          sessionId,
          id: item.id,
          atMs: item.atMs,
          preview: item.composed.length > 48 ? `${item.composed.slice(0, 48)}…` : item.composed,
        });
      }
    }
    // AI 自主派活行（staffId=null 的任务即普通会话派出的；员工任务留在
    // 员工面板，不进这里——两处消费同一账本，各管各的族）。
    return buildBackgroundTaskRows({
      delegateMeta: delegateMetaRef.current,
      delegateQueue: delegateQueueRef.current,
      terminals: acpTerminals,
      liveSubagents,
      queuedSends,
      queuedSendLabels,
      scheduledSends,
      agentDelegates: agentDelegateSnapshots,
      currentSessionId,
      permissionSessionId: permissionPrompt?.sessionId,
      permissionTitle: permissionPrompt?.title ?? null,
      askSessionId: askPrompt?.sessionId,
      planSessionId: planApproval?.sessionId,
      sessionLabels,
    });
  }, [backgroundTick, acpTerminals, availableSessions, currentSessionId, permissionPrompt, askPrompt, planApproval, locale, agentDelegateSnapshots]);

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

  const handleKillBackgroundTerminal = useCallback((terminalId: string) => {
    void killAcpTerminal(terminalId).catch(() => undefined);
  }, []);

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

  const currentSession = useMemo(
    () =>
      availableSessions.find((session) => session.id === currentSessionId) ??
      (currentSessionId ? projectSessions[0] : undefined),
    [availableSessions, currentSessionId, projectSessions]
  );

  const displaySession = useMemo((): Session => {
    return (
      currentSession ?? {
        id: `session-empty-${currentProjectId || currentProject?.id || "none"}`,
        projectId: currentProject?.id ?? currentProjectId,
        agentId: availableAgents[0]?.id ?? agents[0]!.id,
        label: "New session",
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
  }, [availableAgents, currentProject, currentProjectId, currentSession, defaultFolderPath]);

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
  const openStaffTaskWorker = (task: ChiefTask) => {
    void (async () => {
      let worker = task.workerSessionId
        ? availableSessions.find((session) => session.id === task.workerSessionId)
        : null;
      if (!worker && task.workerSessionId) {
        const loaded = (await listSessions(task.projectId)).map(asIdleOnLoad);
        const additions = loaded.filter(
          (session) =>
            session.id === task.workerSessionId &&
            !availableSessions.some((current) => current.id === session.id),
        );
        if (additions.length > 0) {
          setAvailableSessions((current) => {
            const known = new Set(current.map((session) => session.id));
            return [
              ...additions.filter((session) => !known.has(session.id)),
              ...current,
            ];
          });
        }
        worker = loaded.find((session) => session.id === task.workerSessionId) ?? null;
      }
      if (worker) openSessionRef.current(worker);
    })().catch(() => undefined);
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
      showToast({ text: result.note ?? result.error ?? "", tone: "error" });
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
    () => availableAgents.find((agent) => agent.id === displaySession.agentId) ?? availableAgents[0] ?? agents[0]!,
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
  const [engineImages, setEngineImages] = useState<Record<string, boolean>>({});
  useEffect(() => {
    // 只有桥接模型（marionette/…）要查引擎目录；读缓存目录，不会拉起引擎。
    if (!bridgeCatalogId(seenModelId)) return;
    let alive = true;
    void engineModelImages().then((flags) => {
      if (alive) setEngineImages(flags);
    });
    return () => {
      alive = false;
    };
  }, [seenModelId]);
  const seenImageSupport = useMemo(
    () =>
      resolveImageSupport({
        agentPromptImage: sessionCapabilities?.agentPromptImage ?? null,
        modelId: seenModelId,
        modelImages: sessionCapabilities?.modelImages ?? null,
        engineImages,
      }),
    [sessionCapabilities?.agentPromptImage, sessionCapabilities?.modelImages, seenModelId, engineImages],
  );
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
          ? grokTurnUsageToTurnTokens(grokTurnUsageRef.current[displaySession.id])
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
  const createSessionForProject = async (
    projectId: string,
    agentId?: string,
    /** Use when React state has not yet committed a brand-new project. */
    projectHint?: Project,
    prefs?: SessionComposerPrefs | null,
  ) => {
    const project =
      projectHint?.id === projectId
        ? projectHint
        : availableProjects.find((item) => item.id === projectId);
    if (!project) return;

    // Prefer the open dialog when it belongs to this project; otherwise the
    // most recent session for the project. Falls back to the first agent.
    const source =
      (currentSession && currentSession.projectId === projectId ? currentSession : null) ??
      availableSessions.find((s) => s.projectId === projectId) ??
      null;
    const resolvedAgentId =
      agentId ??
      source?.agentId ??
      (availableAgents[0] ?? agents[0])!.id;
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

    const newSession = await createSessionApi(projectId, resolvedAgentId);
    if (!newSession) return;

    let sessionWithPrefs = newSession;
    if (resolvedPrefs) {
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
    setSessionCapabilities(capsByIdRef.current[sessionWithPrefs.id] ?? null);
    setActiveModelId(null);
    return sessionWithPrefs;
  };

  const handleRefreshExternal = useCallback(async (projectId: string) => {
    if (!isTauriRuntime() || !projectId) return;
    setExternalScanning(true);
    try {
      const result = await refreshExternalSessions(projectId);
      const importedIds = new Set(
        result.sessions.filter((s) => s.id.startsWith("ext-")).map((s) => s.id),
      );
      const redirectTo = new Map(result.redirected.map((item) => [item.from, item.to]));
      for (const id of importedIds) transcriptLoadedRef.current.delete(id);
      for (const from of redirectTo.keys()) transcriptLoadedRef.current.delete(from);
      dropSessionRails([...importedIds, ...redirectTo.keys()]);
      setAvailableSessions((current) => [
        ...current.filter((s) => s.projectId !== projectId),
        ...result.sessions,
      ]);
      setOpenSessionIds((current) => {
        const next: string[] = [];
        for (const id of current) {
          const mapped = redirectTo.get(id) ?? id;
          if (!next.includes(mapped)) next.push(mapped);
        }
        return next;
      });
      const activeId = currentSessionIdRef.current;
      const mappedActive = (activeId && redirectTo.get(activeId)) || activeId;
      if (mappedActive && mappedActive !== activeId) {
        setCurrentSessionId(mappedActive);
        void loadSessionTranscriptRef.current(mappedActive);
      } else if (activeId && importedIds.has(activeId)) {
        void loadSessionTranscriptRef.current(activeId);
      }
    } catch (error) {
      pushDebug({
        sessionId: "",
        level: "warn",
        source: "shelf",
        summary: "refresh CLI sessions failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setExternalScanning(false);
    }
  }, [pushDebug]);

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
            title: "运行命令：npm run build",
            detail: "npm run build\n\ncwd: D:\\Projects\\Marionette",
            options: [
              { optionId: "reject", name: "拒绝", kind: "reject_once" },
              { optionId: "always", name: "总是允许", kind: "allow_always" },
              { optionId: "once", name: "允许一次", kind: "allow_once" },
            ],
          });
        } else if (page === "ask") {
          const prompt: AskQuestionPrompt = {
            requestId,
            sessionId,
            questions: [
              {
                question: "左上角的回合标牌放在哪里，才不挡住左侧主角？",
                header: "标牌位置",
                options: [
                  { label: "挪到顶部正中 (Recommended)", description: "做成纤细的横向标牌，完全让出左侧主角位" },
                  { label: "挪到右上角", description: "放进蓝天空白处，保持原版块结构" },
                  { label: "平时只留小角标", description: "只在回合切换时展开完整提示" },
                ],
              },
            ],
          };
          setAskPrompt(prompt);
          updateSessionEvents(sessionId, (cur) => upsertPromptEvent(cur, askPromptEvent(prompt)), { publish: true });
        } else {
          const planMarkdown = "## 计划\n\n1. 把回合标牌挪到顶部正中\n2. 给标牌加 1px 细边和浅色底\n3. 跑一遍截图对比";
          setPlanApproval({ requestId, sessionId, planMarkdown, title: "实施计划" });
          updateSessionEvents(
            sessionId,
            (cur) => upsertPromptEvent(cur, planPromptEvent({ sessionId, requestId, source: "plan_approval", title: "实施计划", planMarkdown })),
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
    setSessionCapabilities(capsByIdRef.current[nextSession.id] ?? null);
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
    if (IS_DETACHED_WINDOW) return;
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
    if (IS_DETACHED_WINDOW) return;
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

  // Dev-server discovery: terminal output is only a claim. Probe the
  // loopback socket before offering anything, then honor the explicit
  // `open / notify / off` preference. The same origin is not re-offered for
  // ten minutes unless the user opens it.
  useEffect(() => {
    if (!isTauriRuntime() || IS_DETACHED_WINDOW) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const openService = (service: DevServerCandidate) => {
      const existing = browserTabsRef.current.find(
        (tab) => tab.url === service.url || tab.origin === service.origin,
      );
      if (existing) {
        activateBrowserPage(existing.id);
        return;
      }
      // The backend tab event also activates a fresh display=workspace page;
      // calling again after the open returns is idempotent and covers the
      // event/promise race. Never paint a BrowserPage before WebView2 exists.
      void browserOpenTab(service.url, "workspace")
        .then((result) => {
          if (result) activateBrowserPage(result.tabId);
        })
        .catch((error) => {
          pushDebugRef.current({
            level: "warn",
            source: "browser",
            summary: "dev-server preview open failed",
            detail: error instanceof Error ? error.message : String(error),
          });
        });
    };

    const tick = async () => {
      // Nothing to offer while the preference is off or the window is hidden:
      // skip the terminal-tail dump every 4s (other polling ticks pause when
      // hidden too).
      if (document.hidden || readDevServerPreference() === "off") {
        if (!cancelled) timer = setTimeout(() => void tick(), 4_000);
        return;
      }
      const outputs = await listAcpTerminalOutputs();
      if (cancelled) return;
      const now = Date.now();
      for (const row of outputs) {
        if (!row.running) continue;
        for (const service of scanDevServerUrls(row.output, row.terminalId, row.sessionId)) {
          const preference = readDevServerPreference();
          if (preference === "off") continue;
          const previous = devServerSeenRef.current.get(service.origin) ?? 0;
          if (now - previous < 10 * 60_000) continue;
          if (!(await browserProbeLoopbackUrl(service.url))) continue;
          if (cancelled) return;
          devServerSeenRef.current.set(service.origin, now);
          if (preference === "open") {
            openService(service);
            continue;
          }
          showToast({
            text: t("browser.serviceDetected", { url: service.origin }),
            tone: "info",
            duration: 10_000,
            action: {
              label: t("browser.serviceOpen"),
              run: () => openService(service),
            },
          });
        }
      }
      if (devServerSeenRef.current.size > 200) {
        const cutoff = now - 10 * 60_000;
        for (const [origin, at] of devServerSeenRef.current) {
          if (at < cutoff) devServerSeenRef.current.delete(origin);
        }
      }
      if (!cancelled) timer = setTimeout(() => void tick(), 4_000);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activateBrowserPage, t]);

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
    if (IS_DETACHED_WINDOW) return;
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

  /** Open a chat session from the Chat section. */
  const openChatSession = useCallback((session: Session) => {
    openSessionRef.current(session);
  }, []);
  staffSessionReadyRef.current = (sessionId) => {
    const known = availableSessions.find((session) => session.id === sessionId);
    if (known) {
      openChatSession(known);
      return;
    }
    void listChatSessions().then((chats) => {
      const loaded = chats.find((session) => session.id === sessionId);
      if (!loaded) return;
      const next = asIdleOnLoad(loaded);
      setAvailableSessions((current) => [
        next,
        ...current.filter((session) => session.id !== next.id),
      ]);
      openChatSession(next);
    });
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
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        (event.key === "f" || event.key === "F")
      ) {
        event.preventDefault();
        window.dispatchEvent(
          new CustomEvent("marionette:open-find", { detail: { sessionId: displaySession.id } }),
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [displaySession.id]);

  /** Create a new Chat session in the current/default working folder. `origin:
   *  "memo"` files it under the shelf's 收纳盒 group; `"diagnostic"` marks a
   *  triage chat started from the diagnostic bundle. */
  const handleCreateChatSession = useCallback(
    async (agentId?: string, opts?: { origin?: "memo" | "diagnostic"; label?: string }) => {
    if (createChatInFlightRef.current) return createChatInFlightRef.current;
    const work = (async (): Promise<Session | undefined> => {
      try {
        const resolvedAgentId =
          typeof agentId === "string" && agentId
            ? agentId
            : (availableAgents[0]?.id ?? agents[0]!.id);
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
        transferEmptyDraft(sessionWithPrefs.id);
        startupCreatedChatsRef.current = [
          sessionWithPrefs,
          ...startupCreatedChatsRef.current.filter((item) => item.id !== sessionWithPrefs.id),
        ];
        setAvailableSessions((current) => [
          sessionWithPrefs,
          ...current.filter((item) => item.id !== sessionWithPrefs.id),
        ]);
        openSessionRef.current(sessionWithPrefs);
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
  }, [availableAgents, defaultFolderPath, pushDebug]);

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
      setComposerPrefill({ sessionId: created.id, text: prompt, token: Date.now() });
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

  // 批注抽屉的「发给对话」：Rust 已落盘的截图转附件药丸 + prompt 预填当前
  // 会话（没有真实会话时先建一个，memo「开新对话」同路）。预填不自动发送，
  // 用户在输入框里过目后再发。
  /**
   * P1-9: route a prompt link into a draft. The link may name a session, a
   * project (path or id), an agent and a model. Nothing auto-sends and
   * permissions are not representable in the link type (promptLink.ts
   * contract); prefill replaces the target draft, like every other producer.
   */
  const applyPromptLink = useCallback(
    async (link: PromptLink) => {
      try {
        let sessionId = "";
        if (link.session) {
          const found = sessionsRef.current.find((s) => s.id === link.session);
          if (found) {
            sessionId = found.id;
            openSessionRef.current(found);
          }
        }
        if (!sessionId && link.project) {
          const wanted = link.project.toLowerCase();
          const project =
            projectsRef.current.find((p) => p.id === link.project) ??
            projectsRef.current.find((p) => p.rootPath.toLowerCase() === wanted);
          if (project) {
            setCurrentProjectId(project.id);
            const first = sessionsRef.current.find(
              (s) => s.projectId === project.id && !isDelegatedWorkerSession(s),
            );
            if (first) {
              sessionId = first.id;
              openSessionRef.current(first);
            } else {
              const created = await createSessionForProject(project.id);
              if (created) sessionId = created.id;
            }
          }
        }
        if (!sessionId) {
          const created = await handleCreateChatSession(link.agent ?? undefined);
          if (!created) return;
          sessionId = created.id;
        }
        if (link.model) {
          // Best-effort model hint; the send-side fail-closed guards still own
          // the truth (an unavailable model refuses to send with a reason).
          // Merge the row's other prefs: `update_session_prefs` writes every
          // field it is given, and an omitted one comes back as null.
          const row = sessionsRef.current.find((s) => s.id === sessionId);
          void updateSessionPrefs(sessionId, {
            preferredModel: link.model,
            preferredMode: row?.preferredMode ?? null,
            preferredEffort: row?.preferredEffort ?? null,
            preferredEffortId: row?.preferredEffortId ?? null,
            preferredSpeed: row?.preferredSpeed ?? null,
            preferredAlwaysApprove: row?.preferredAlwaysApprove ?? null,
          }).catch((error) => {
            pushDebug({
              sessionId,
              level: "warn",
              source: "launch",
              summary: "prompt link model hint rejected",
              detail: error instanceof Error ? error.message : String(error),
            });
          });
        }
        const token = Math.max(Date.now(), imageInjectionTokenRef.current + 1);
        imageInjectionTokenRef.current = token;
        setComposerPrefill({ sessionId, text: link.prompt, token });
        setComposerAutoFocus(true);
      } catch (error) {
        pushDebug({
          level: "warn",
          source: "launch",
          summary: "prompt link apply failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleCreateChatSession, pushDebug],
  );

  applyPromptLinkRef.current = applyPromptLink;

  // S10: open the hit's conversation, then nudge the transcript to the event.
  // The locate handler flashes the card; a hit older than the loaded tail
  // simply opens the session (the locate path reports its absence honestly).
  const handleOpenBodyHit = useCallback((hit: TranscriptSearchHit) => {
    const target = sessionsRef.current.find((s) => s.id === hit.sessionId);
    if (target) openSessionRef.current(target);
    const ref: SeenImageRef =
      hit.kind === "user_message"
        ? { type: "user_message", messageId: hit.messageId, createdAt: hit.createdAt }
        : hit.kind === "tool_call"
          ? { type: "tool_call", createdAt: hit.createdAt }
          : ({ type: hit.kind, messageId: hit.messageId, createdAt: hit.createdAt } as SeenImageRef);
    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent("marionette-locate-seen", { detail: { sessionId: hit.sessionId, ref } }),
      );
    }, 450);
  }, []);


  // Cold-start prompt links wait for the launch load to land (one paint after
  // the session list changed), then prefill. Second-instance links skip this
  // and route directly through the OPEN_PATH_EVENT listener.
  useEffect(() => {
    const pending = pendingPromptLinkRef.current;
    if (!pending || pending.kind !== "prompt-link") return;
    const timer = window.setTimeout(() => {
      pendingPromptLinkRef.current = null;
      void applyPromptLinkRef.current(pending.link);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [availableSessions]);

  const sendBrowserPicksToChat = useCallback(    async (prompt: string, imagePaths: string[]): Promise<boolean> => {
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
        const token = Math.max(Date.now(), imageInjectionTokenRef.current + 1);
        imageInjectionTokenRef.current = token;
        if (attachments.length > 0) {
          setComposerImageInjection({ sessionId, token, attachments });
        }
        setComposerPrefill({ sessionId, text: prompt, token });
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
        const token = Math.max(Date.now(), imageInjectionTokenRef.current + 1);
        imageInjectionTokenRef.current = token;
        if (payload.attachments.length > 0) {
          setComposerImageInjection({ sessionId, token, attachments: payload.attachments });
        }
        setComposerPrefill({ sessionId, text: payload.text, token });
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
    const apply = (current: Session[]) =>
      current.map((session) => {
        if (session.id !== sessionId) return session;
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
    if (ownsAcpSession(sessionId)) {
      void updateSessionStatus(sessionId, status).catch(() => undefined);
    }
  }, []);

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
    const existing = agentReentryRef.current[sessionId];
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
    agentReentryRef.current[sessionId] = {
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
    streamSuppressedRef.current.delete(sessionId);
    cancelScheduledDesktopNotify(sessionId);
    delete turnStartedAtRef.current[sessionId];
    turnSentAtRef.current[sessionId] = Date.now();
    grokTurnUsageRef.current[sessionId] = emptyGrokTurnUsage();
    const session = sessionsRef.current.find((row) => row.id === sessionId);
    if (session) startTurnBaseline(sessionId, session.projectId);
    // Delivered by `links.rs`: the prompt has a card, like one sent by hand.
    const { text, relay } = (data ?? {}) as Partial<PreparedSend>;
    if (text && relay) {
      // Same process, same settings as the prompt before it.
      const rail = shadowBySessionRef.current.get(sessionId) ?? EMPTY_EVENTS;
      const card = userMessageEvent(sessionId, text, {
        ...metaFromLastUser(rail, sessionId),
        sentAt: new Date(turnSentAtRef.current[sessionId]!).toISOString(),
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
    const armed = agentReentryRef.current[sessionId];
    if (!armed) return;
    // A persistent goal keeps its turn open across long sleeps. Quiet here is
    // the mode working, not the turn ending — extend the segment instead of
    // sealing a Reply that is still producing.
    if ((goalBySessionRef.current[sessionId]?.status ?? "").toLowerCase() === "active") {
      armAgentReentryRef.current(sessionId);
      return;
    }
    if (armed.timer) clearTimeout(armed.timer);
    delete agentReentryRef.current[sessionId];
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
      const agent =
        agentsRef.current.find((a) => a.id === session.agentId) ??
        agentsRef.current[0] ??
        agents[0]!;
      if (agent.transport !== "acp") return null;

      // Already bootstrapped?
      const existing = await getSessionCapabilities(sessionId);
      if (existing) {
        const merged = mergeAcpCapabilities(agent.id, existing) ?? existing;
        setCapsById((current) => ({ ...current, [sessionId]: merged }));
        if (sessionId === currentSessionIdRef.current) {
          setSessionCapabilities(merged);
        }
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
        setSessionStatusById(sessionId, "starting");
        touchActivity(sessionId);
        pushDebug({
          sessionId,
          level: "info",
          source: "acp",
          summary: `lazy warm: ${agent.command} ${agent.args.join(" ")}`.trim(),
        });
        try {
          // Handshake is async + spawn_blocking in Rust — must not stall webview/IME.
          const caps = await startAcpSession(
            sessionId,
            agent.command,
            agent.args,
            session.cwd
          );
          const merged = mergeAcpCapabilities(agent.id, caps) ?? caps;
          setCapsById((current) => ({ ...current, [sessionId]: merged }));
          if (sessionId === currentSessionIdRef.current) {
            setSessionCapabilities(merged);
          }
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
    [pushDebug, setSessionStatusById, touchActivity]
  );
  ensureAcpReadyRef.current = ensureAcpReady;

  const warmAcp = useCallback((sessionId?: string) => {
    const sid = sessionId ?? currentSessionIdRef.current;
    if (!sid) return;
    const session = sessionsRef.current.find((s) => s.id === sid);
    const agent = agentsRef.current.find((a) => a.id === session?.agentId);
    if (agent?.transport !== "acp") return;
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
        silentTurnRef.current.add(sessionId);
        return await sendAcpPrompt(sessionId, text, [], false, [], true);
      } catch (error) {
        // Hand the slot back — nothing is running, so "Working" would lie.
        silentTurnRef.current.delete(sessionId);
        setSessionStatusById(sessionId, "waiting");
        throw error;
      }
    },
    [ensureAcpReady, pushDebug, setSessionStatusById, touchActivity]
  );

  const closeSessionTab = (sessionId: string) => {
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
      const nextId =
        recentFocusedSessionIdsRef.current.find((id) => nextOpenIds.includes(id)) ??
        nextOpenIds[nextOpenIds.length - 1];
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
        void reorderProjectsApi(next.map((p) => p.id)).catch(() => {
          void listProjects().then((projects) => {
            const visible = withoutGhostProjects(projects);
            if (visible.length > 0) setAvailableProjects(visible);
          });
        });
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
      void persistRailsNow(session.id).catch(() => undefined);
    }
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
      await persistRailsNow(session.id).catch(() => undefined);
    }
    await requestMergeBack(session.id);
  };

  const deleteSession = (sessionId: string) => {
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
      if (session.status === "starting" || session.status === "running" || session.status === "waiting") {
        void stopAcpSession(session.id).catch(() => undefined);
      }
      forgetQuestionAttachmentDrafts(session.id);
      forgetQuestionAttachmentFollowUps(session.id);
      void browserCloseTabsForSession(session.id).catch(() => 0);
      manuallyRenamedSessionIdsRef.current.delete(session.id);
      transcriptLoadedRef.current.delete(session.id);
      acpNeedsHistoryRef.current.delete(session.id);
      pendingSendsRef.current.delete(session.id);
      scheduledSendsRef.current.delete(session.id);
      flushingSendRef.current.delete(session.id);
      const saveTimer = transcriptSaveTimers.current.get(session.id);
      if (saveTimer) {
        clearTimeout(saveTimer);
        transcriptSaveTimers.current.delete(session.id);
      }
    }
    void deleteSessionApi(deletedSession.projectId, sessionId).catch((error) => {
      pushDebug({
        sessionId,
        level: "warn",
        source: "session",
        summary: "delete session failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    });
    startupCreatedChatsRef.current = startupCreatedChatsRef.current.filter(
      (session) => !deletedIds.has(session.id),
    );
    const remainingSessions = currentSessions.filter((session) => !deletedIds.has(session.id));
    sessionsRef.current = remainingSessions;
    setAvailableSessions(remainingSessions);
    dropSessionRails([...deletedIds]);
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
      saveUiRestore({
        sessionId: "",
        projectId: deletedSession.projectId,
        openSessionIds: [],
        splitLayout: serialize(removal.workspace),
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
      delete turnEndedAtRef.current[id];
      delete lastUsageRefreshAt.current[id];
      delete grokPrevCostUsdRef.current[id];
      delete ledgerLastRecordRef.current[id];
    }
    if (removal.closedSessionIds.has(activeSessionId)) {
      const targetProjectId = deletedSession.projectId || currentProject?.id || "";
      const nextSession = remainingSessions.find((session) => session.id === removal.currentSessionId);
      currentSessionIdRef.current = nextSession?.id ?? "";
      setCurrentSessionId(nextSession?.id ?? "");
      setCurrentProjectId(nextSession?.projectId ?? targetProjectId);
      setSessionCapabilities(nextSession ? capsByIdRef.current[nextSession.id] ?? null : null);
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
  const refreshProjectContext = useCallback(
    async (projectId: string) => {
      if (!projectId) {
        setProjectContext(null);
        return;
      }
      if (projectId === CHAT_PROJECT_ID) {
        setProjectContext(null);
        setProjectContextScanning(false);
        return;
      }
      setProjectContextScanning(true);
      try {
        const scanned = await scanProjectContext(projectId);
        setProjectContext(scanned);
        if (scanned) {
          pushDebug({
            level: "info",
            source: "context",
            summary: `scan: ${scanned.inventory.mcpServers.length} mcp · ${scanned.inventory.skills.length} skills`,
          });
        }
      } finally {
        setProjectContextScanning(false);
      }
    },
    [pushDebug]
  );

  useEffect(() => {
    if (rightCollapsed) return; // nothing on screen to feed
    void refreshProjectContext(currentProjectId);
  }, [currentProjectId, rightCollapsed, refreshProjectContext]);

  // Settings › MCP global switches filter the project inventory too.
  useEffect(() => {
    const refresh = () => {
      if (currentProjectId && currentProjectId !== CHAT_PROJECT_ID) {
        void refreshProjectContext(currentProjectId);
      }
    };
    window.addEventListener("marionette:project-context-changed", refresh);
    return () =>
      window.removeEventListener("marionette:project-context-changed", refresh);
  }, [currentProjectId, refreshProjectContext]);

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
    setComposerPrefill({ text, token: Date.now() });
  }, []);

  // Spec-card action buttons (```spec fences, SpecCard.tsx) only dispatch this
  // event; routing the prompt into the composer happens here. Prefill, never
  // auto-send — the user stays in control of what goes to the agent.
  useEffect(() => {
    const onSpecAction = (event: Event) => {
      const prompt = (event as CustomEvent<string>).detail;
      if (typeof prompt === "string" && prompt.trim()) prefillComposer(prompt);
    };
    window.addEventListener(SPEC_ACTION_EVENT, onSpecAction);
    return () => window.removeEventListener(SPEC_ACTION_EVENT, onSpecAction);
  }, [prefillComposer]);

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

  const handleToggleProjectContext = useCallback(
    async (kind: "mcp" | "skill", id: string, enabled: boolean) => {
      if (!currentProjectId || currentProjectId === CHAT_PROJECT_ID) return;
      // Optimistic: the checkbox must not lag behind a disk write.
      setProjectContext((current) => {
        if (!current) return current;
        const selection = { ...current.selection };
        if (kind === "skill") {
          selection.skills = { ...selection.skills, [id]: enabled };
        } else {
          selection.mcpServers = { ...selection.mcpServers, [id]: enabled };
        }
        return { ...current, selection };
      });
      try {
        await setProjectContextEnabled(currentProjectId, kind, id, enabled);
      } catch (error) {
        pushDebug({
          level: "warn",
          source: "context",
          summary: "persist context selection failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        void refreshProjectContext(currentProjectId);
      }
    },
    [currentProjectId, pushDebug, refreshProjectContext]
  );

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

  const handlePermissionChoose = useCallback(async (optionId: string) => {
    if (!permissionPrompt) return;
    setPermissionBusy(true);
    const requestId = permissionPrompt.requestId;
    const sessionId = permissionPrompt.sessionId;
    try {
      await respondAcpPermission(requestId, optionId);
      pushDebug({
        sessionId,
        level: "info",
        source: "permission",
        summary: `permission ${optionId}`,
        detail: permissionPrompt.title,
      });
      setPermissionPrompt(null);
    } catch (error) {
      pushDebug({
        sessionId,
        level: "error",
        source: "permission",
        summary: "respond permission failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setPermissionBusy(false);
    }
  }, [permissionPrompt, pushDebug]);

  const handleAskSubmit = useCallback(
    async (
      answers: { question: string; selected: string[] }[],
      followUp?: QuestionAttachmentFollowUp,
    ) => {
      if (!askPrompt) return;
      setAskBusy(true);
      const requestId = askPrompt.requestId;
      const sessionId = askPrompt.sessionId;
      try {
        await respondAcpQuestion(requestId, answers, false);
        updateSessionEvents(
          sessionId,
          (current) =>
            patchPromptEvent(current, requestId, {
              status: "answered",
              answers,
            }),
          { publish: true },
        );
        setAskPrompt(null);
        pushDebug({
          sessionId,
          level: "info",
          source: "question",
          summary: `answered ${answers.length} question(s)`,
        });
        // P1-2: attachments ride beside the answer, never inside the answer
        // schema. The ACP slot is still held by the answered turn, so this
        // normally lands in the queue; the turn/complete boundary delivers it.
        const delivery = await sendQuestionAttachmentFollowUp(sessionId, followUp);
        if (delivery !== "skipped") {
          pushDebug({
            sessionId,
            level: "info",
            source: "question",
            summary:
              delivery === "sent"
                ? "attachment follow-up sent"
                : "attachment follow-up queued for the turn boundary",
          });
        }
      } catch (error) {
        pushDebug({
          sessionId,
          level: "error",
          source: "question",
          summary: "respond question failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setAskBusy(false);
      }
    },
    [askPrompt, pushDebug],
  );

  const handleAskDecline = useCallback(async () => {
    if (!askPrompt) return;
    setAskBusy(true);
    const requestId = askPrompt.requestId;
    const sessionId = askPrompt.sessionId;
    try {
      await respondAcpQuestion(requestId, [], true);
      updateSessionEvents(
        sessionId,
        (current) =>
          patchPromptEvent(current, requestId, {
            status: "declined",
          }),
        { publish: true },
      );
      setAskPrompt(null);
    } catch (error) {
      pushDebug({
        sessionId,
        level: "error",
        source: "question",
        summary: "decline question failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setAskBusy(false);
    }
  }, [askPrompt, pushDebug]);

  /**
   * Resolve Grok exit_plan_mode. For `request_changes`, Grok keeps plan mode
   * but discards reply feedback — mirror Codeg/TUI by also sending notes as a
   * follow-up user prompt so the agent revises the plan.
   */
  const handlePlanApproval = useCallback(
    async (decision: PlanApprovalDecision, feedback?: string) => {
      if (!planApproval) return;
      setPlanApprovalBusy(true);
      const requestId = planApproval.requestId;
      const sessionId = planApproval.sessionId;
      try {
        await respondAcpPlanApproval(
          requestId,
          decision,
          feedback ?? null,
        );
        updateSessionEvents(
          sessionId,
          (current) =>
            patchPromptEvent(current, requestId, {
              status: decision === "abandon" ? "declined" : "answered",
              decision,
              decisionLabel: planDecisionLabel(decision),
              ...(feedback?.trim() ? { feedback: feedback.trim() } : {}),
            }),
          { publish: true },
        );
        pushDebug({
          sessionId,
          level: "info",
          source: "plan",
          summary: `plan approval: ${decision}`,
          detail: feedback?.trim() || undefined,
        });
        setPlanApproval(null);

        if (decision === "request_changes" && feedback?.trim()) {
          const sid = sessionId;
          const notes = feedback.trim();
          // Small delay so the keep_planning turn can settle before the next prompt.
          window.setTimeout(() => {
            void sendAcpPrompt(sid, notes, [])
              .then(() => {
                pushDebug({
                  sessionId: sid,
                  level: "info",
                  source: "plan",
                  summary: "sent plan revision notes as follow-up prompt",
                });
              })
              .catch((error) => {
                pushDebug({
                  sessionId: sid,
                  level: "warn",
                  source: "plan",
                  summary: "follow-up revision prompt failed — paste notes manually",
                  detail: error instanceof Error ? error.message : String(error),
                });
              });
          }, 400);
        }
      } catch (error) {
        pushDebug({
          sessionId: planApproval.sessionId,
          level: "error",
          source: "plan",
          summary: "respond plan approval failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        setPlanApprovalBusy(false);
      }
    },
    [planApproval, pushDebug],
  );

  const handlePlanPermissionChoose = useCallback(
    async (optionId: string) => {
      if (!planApproval) return;
      setPlanApprovalBusy(true);
      const requestId = planApproval.requestId;
      const sessionId = planApproval.sessionId;
      const option = (planApproval.permissionOptions ?? []).find((o) => o.optionId === optionId);
      try {
        await respondAcpPermission(requestId, optionId);
        updateSessionEvents(
          sessionId,
          (current) =>
            patchPromptEvent(current, requestId, {
              status: "answered",
              decision: optionId,
              decisionLabel: planDecisionLabel(optionId, planApproval.permissionOptions),
            }),
          { publish: true },
        );
        setPlanApproval(null);
        pushDebug({
          sessionId,
          level: "info",
          source: "permission",
          summary: `plan permission ${optionId}`,
          detail: option?.name || planApproval.title,
        });
      } catch (error) {
        pushDebug({
          sessionId,
          level: "error",
          source: "permission",
          summary: "respond plan permission failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setPlanApprovalBusy(false);
      }
    },
    [planApproval, pushDebug],
  );

  const handleAgentChange = async (agentId: string, sessionId?: string) => {
    const sid = sessionId ?? currentSessionId;
    const target = sessionsRef.current.find((s) => s.id === sid);
    // If no current session, create one bound to this agent
    if (!target || !sid || sid.startsWith("session-empty-")) {
      if (currentProject) {
        void createSessionForProject(currentProject.id, agentId);
      } else {
        setComposerAutoFocus(true);
        void handleCreateChatSession(agentId);
      }
      return;
    }

    if (target.agentId === agentId) return;

    // HARD RULE: session.agentId is the only source of truth for which agent
    // owns this dialog. Persist it so reopening the tab cannot show OpenCode
    // while still listing Claude models.
    const sourceAgentId = target.agentId;
    const oldAgent = availableAgents.find((a) => a.id === sourceAgentId);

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
      // still attempt handoff from whatever is on disk
    }

    // P1-B: handoff.md + composer prefill (never auto-send).
    try {
      const handoff = await generateHandoff({
        projectId: target.projectId,
        sessionId: sid,
        targetAgentId: agentId,
        sourceAgentId,
      });
      if (handoff) {
        setLastHandoff(handoff);
        // Never prefill the composer: the notes ride along with the next message
        // the user actually sends (see pendingHandoffPrompt in handleSend).
        updateSessionEvents(sid, (current) => [
          ...sealOpenAssistantReplies(current, sid),
          {
            type: "handoff_prepared" as const,
            sessionId: sid,
            targetAgentId: agentId,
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
        // Fresh dialog (no messages yet) or generation failed: nothing to
        // attach — drop the previous dialog's handoff card.
        setLastHandoff(null);
      }
    } catch (error) {
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "handoff",
        summary: "generate handoff failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    setSessionCapabilities(null);
    setActiveModelId(null);
    lastProviderProbeKey.current = "";
    // Pending cards belonged to the old process — do not answer them after switch.
    setAskPrompt((cur) => (cur?.sessionId === sid ? null : cur));
    setPlanApproval((cur) => (cur?.sessionId === sid ? null : cur));
    setPlanApprovalBusy(false);
    setPermissionPrompt((cur) => (cur?.sessionId === sid ? null : cur));
    updateSessionEvents(
      sid,
      (current) => expirePendingPrompts(current, sid, "timeout"),
      { publish: true },
    );
    // Keep Clean history for this dialog; only the agent process is replaced.
    setSessionUsageById((current) => ({ ...current, [sid]: emptySessionUsage() }));
    acpBootstrapRef.current.delete(sid);
    setViewMode("clean");
    // New agent, new catalog — but seed it with that agent's last-used chips so
    // switching agents does not snap back to the harness default.
    const agentDefaults = getLastUsedDefaults(agentId);
    setAvailableSessions((current) =>
      current.map((s) =>
        s.id === sid
          ? {
              ...s,
              agentId,
              status: "exited" as const,
              processId: null,
              preferredModel: agentDefaults?.modelId ?? null,
              preferredMode: agentDefaults?.modeId ?? null,
              preferredEffort: agentDefaults?.effort ?? null,
              preferredEffortId: agentDefaults?.effortId ?? null,
              preferredAlwaysApprove: null,
            }
          : s
      )
    );
    void updateSessionAgent(sid, agentId).catch((error) => {
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "session",
        summary: "persist agentId failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    });

    // Tear down previous transport (also unparks Ask/Plan/Permission with cancel).
    if (oldAgent) {
      void stopAcpSession(sid).catch(() => undefined);
    }
  };

  const handleSessionStatusChange = useCallback((status: Session["status"]) => {
    if (!currentSessionId) return;
    setSessionStatusById(currentSessionId, status);
  }, [currentSessionId, setSessionStatusById]);

  const disarmCancelWatchdog = useCallback((sid: string) => {
    const timer = cancelWatchdogsRef.current.get(sid);
    if (timer) clearTimeout(timer);
    cancelWatchdogsRef.current.delete(sid);
  }, []);

  /**
   * Replace a wedged ACP process and make the next prompt carry the transcript.
   * Same dance as the path-grant restart below: a live agent cannot pick up new
   * state, so `session/new` is the only way back.
   */
  const restartAcpProcess = useCallback(async (sid: string) => {
    disarmCancelWatchdog(sid);
    cancelIgnoredRef.current.delete(sid);
    await stopAcpSession(sid).catch(() => undefined);
    acpBootstrapRef.current.delete(sid);
    setSessionCapabilities(null);
    setSessionStatusById(sid, "exited");
    acpNeedsHistoryRef.current.add(sid);
    pushDebug({
      sessionId: sid,
      level: "info",
      source: "interrupt",
      summary: "replaced wedged ACP process",
    });
  }, [disarmCancelWatchdog, pushDebug, setSessionStatusById]);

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
  const handleReconnectAgent = useCallback(async () => {
    const sid = currentSessionIdRef.current;
    if (!sid) return;
    const session = sessionsRef.current.find((s) => s.id === sid);
    const agent = agentsRef.current.find((a) => a.id === session?.agentId);
    if (agent?.transport !== "acp") return;

    setReconnecting(true);
    try {
      await refreshProjectContext(currentProjectId);
      await restartAcpProcess(sid);
      await ensureAcpReady(sid);
      updateSessionEvents(sid, (current) => [
        ...current,
        {
          type: "assistant_message" as const,
          sessionId: sid,
          text:
            "**Reconnected.**\n\nMCP servers were re-negotiated for this session, so anything that started after the agent (Unity, UE, …) should be attached now. Your conversation is kept — it is replayed to the new session with your next message.",
          createdAt: new Date().toISOString(),
        },
      ], { publish: true });
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "context",
        summary: "reconnected agent to pick up MCP servers",
      });
    } catch (error) {
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "context",
        summary: "reconnect failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setReconnecting(false);
    }
  }, [currentProjectId, ensureAcpReady, pushDebug, refreshProjectContext, restartAcpProcess]);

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
  const handleProviderKeysChanged = useCallback(async () => {
    const sid = currentSessionIdRef.current;
    if (!sid || sid.startsWith("session-empty-")) return;
    const session = sessionsRef.current.find((s) => s.id === sid);
    const agent = agentsRef.current.find((a) => a.id === session?.agentId);
    if (agent?.transport !== "acp") return;
    try {
      await restartAcpProcess(sid);
      await ensureAcpReady(sid);
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "session",
        summary: "restarted agent to load new provider key",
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
  }, [ensureAcpReady, pushDebug, restartAcpProcess]);

  /**
   * After native login, the live ACP child still holds the old auth. Current
   * session gets a fresh `session/new`; other same-agent sessions stop so the
   * next send respawns. Do not clear current-session caps for those others.
   */
  const reconnectSessionsAfterLogin = useCallback(
    async (agentId: string) => {
      const currentSid = currentSessionIdRef.current;
      const rows = sessionsRef.current.filter(
        (s) => s.agentId === agentId && !s.id.startsWith("session-empty-")
      );
      const current = rows.find((s) => s.id === currentSid);
      const others = rows.filter((s) => s.id !== currentSid);
      for (const s of others) {
        disarmCancelWatchdog(s.id);
        cancelIgnoredRef.current.delete(s.id);
        await stopAcpSession(s.id).catch(() => undefined);
        acpBootstrapRef.current.delete(s.id);
        setSessionStatusById(s.id, "exited");
        acpNeedsHistoryRef.current.add(s.id);
      }
      if (current) {
        await restartAcpProcess(current.id);
        await ensureAcpReady(current.id);
      }
      pushDebug({
        sessionId: current?.id,
        level: "info",
        source: "auth",
        summary: `reconnected ${agentId} after login`,
      });
    },
    [disarmCancelWatchdog, ensureAcpReady, pushDebug, restartAcpProcess, setSessionStatusById]
  );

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
            await reconnectSessionsAfterLogin(agentId);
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
      reconnectSessionsAfterLogin,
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
        await restartAcpProcess(sid);
        await ensureAcpReady(sid);
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "session",
          summary: config.enabled
            ? `restarted agent with proxy ${config.url}`
            : "restarted agent (proxy off)",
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
    [ensureAcpReady, proxyConfig, pushDebug, restartAcpProcess]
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
   * Composer install/upgrade path: stop the live process so the binary can be
   * replaced, then start a fresh ACP session so the dialog uses the new build
   * without quitting the app.
   */
  const handleAgentBinaryUpdated = useCallback(
    async (agentId: string, phase: "stop" | "restart") => {
      const sid = currentSessionIdRef.current;
      if (!sid || sid.startsWith("session-empty-")) return;
      const session = sessionsRef.current.find((s) => s.id === sid);
      if (session?.agentId !== agentId) return;
      const agent = agentsRef.current.find((a) => a.id === agentId);
      if (agent?.transport !== "acp") return;

      if (phase === "stop") {
        await restartAcpProcess(sid);
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "session",
          summary: "stopped agent before CLI upgrade",
        });
        return;
      }

      try {
        await restartAcpProcess(sid);
        await ensureAcpReady(sid);
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "session",
          summary: "restarted agent after CLI upgrade",
        });
      } catch (error) {
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "session",
          summary: "restart after CLI upgrade failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [ensureAcpReady, pushDebug, restartAcpProcess],
  );

  /**
   * `session/cancel` is a notification the agent never replies to, so the only
   * evidence it landed is the turn actually ending. If the turn is still open
   * after the grace period, it is stuck inside the agent process where nothing
   * on this side can reach it — flag the session so the next send starts over.
   */
  const armCancelWatchdog = useCallback((sid: string, cancelAt: number) => {
    const previous = cancelWatchdogsRef.current.get(sid);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      cancelWatchdogsRef.current.delete(sid);
      if ((turnEndedAtRef.current[sid] ?? 0) > cancelAt) return; // cancel honoured
      cancelIgnoredRef.current.add(sid);
      pushDebug({
        sessionId: sid,
        level: "warn",
        source: "interrupt",
        summary: "cancel unacknowledged — agent silent, will restart on next send",
      });
      updateSessionEvents(sid, (current) => [
        ...current,
        {
          type: "assistant_message" as const,
          sessionId: sid,
          text:
            "**The agent did not answer the cancel.**\n\nIt has stayed silent since the interrupt, so the turn is stuck inside the agent process — a hung tool or model call, which nothing on this side can reach.\n\nSend your next message as usual: Marionette will replace the agent process first and replay this conversation to the new one.",
          createdAt: new Date().toISOString(),
        },
      ], { publish: true });
    }, CANCEL_ACK_GRACE_MS);
    cancelWatchdogsRef.current.set(sid, timer);
  }, [pushDebug]);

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
      const cancelAt = Date.now();
      let cancelNote = "Cancel request sent to the agent.";

      streamSuppressedRef.current.add(sid);
      updateSessionEvents(sid, (current) =>
        sealOpenAssistantReplies(markOpenTools(current, sid, "cancelled"), sid),
      { publish: true });

      try {
        await cancelAcpSession(sid);
        if (midTurn && announce) armCancelWatchdog(sid, cancelAt);
      } catch (error) {
        if (midTurn) cancelIgnoredRef.current.add(sid);
        cancelNote = `Cancel request failed (${error instanceof Error ? error.message : String(error)}).${
          midTurn ? " The agent will be restarted on your next message." : ""
        }`;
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
      if (announce) {
        updateSessionEvents(sid, (current) => [
          ...current,
          {
            type: "assistant_message" as const,
            sessionId: sid,
            text: `**Interrupted.**\n\n${cancelNote}\n\nYou can send a new message now.`,
            createdAt: new Date().toISOString(),
            durationMs: 0,
          },
        ], { publish: true });
      }
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "interrupt",
        summary: announce ? "ACP cancel (interrupt)" : "ACP cancel (mid-turn follow-up)",
      });
      queueMicrotask(() => drainQueuedSendRef.current(sid));
    },
    [armCancelWatchdog, pushDebug, setSessionStatusById, touchActivity],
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

  useEffect(() => {
    const stored = loadQueuedSends();
    let restored = 0;
    for (const [id, items] of Object.entries(stored)) {
      if (!items.length) continue;
      pendingSendsRef.current.set(
        id,
        items.map((item) => ({
          composed: item.composed,
          imageAttachments: (item.imageAttachments ?? []) as ImageAttachment[],
          composerSnap: item.composerSnap,
          waitForTurn: item.waitForTurn === true,
        })),
      );
      restored += 1;
    }
    const scheduled = loadScheduledSends();
    for (const [id, items] of Object.entries(scheduled)) {
      if (!items.length) continue;
      scheduledSendsRef.current.set(
        id,
        items.map((item) => ({
          id: item.id,
          atMs: item.atMs,
          composed: item.composed,
          imageAttachments: (item.imageAttachments ?? []) as ImageAttachment[],
          composerSnap: item.composerSnap,
        })),
      );
      restored += 1;
    }
    if (restored > 0) setQueuedStripTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const map: Record<string, ReturnType<typeof loadQueuedSends>[string]> = {};
    pendingSendsRef.current.forEach((items, id) => {
      map[id] = items;
    });
    saveQueuedSends(map);
    const scheduled: Record<string, ReturnType<typeof loadScheduledSends>[string]> = {};
    scheduledSendsRef.current.forEach((items, id) => {
      scheduled[id] = items;
    });
    saveScheduledSends(scheduled);
  }, [queuedStripTick]);

  // P2-UX-3: double Esc → interrupt (after closing overlays).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;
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
        // Prefer a reject option if present; otherwise clear UI only.
        const reject =
          permissionPrompt.options.find((o) =>
            /reject|deny|cancel/i.test(`${o.kind} ${o.name} ${o.optionId}`)
          ) ?? permissionPrompt.options[permissionPrompt.options.length - 1];
        if (reject) {
          void handlePermissionChoose(reject.optionId);
        } else {
          setPermissionPrompt(null);
        }
        lastEscAtRef.current = 0;
        return;
      }
      // Ask / Plan occupy the composer — Esc = skip / abandon (do not leave zombie cards).
      if (askPrompt) {
        void handleAskDecline();
        lastEscAtRef.current = 0;
        return;
      }
      if (planApproval) {
        const reject = (planApproval.permissionOptions ?? []).find((o) =>
          /reject|deny|cancel|no[, ]|keep planning/i.test(`${o.kind} ${o.name} ${o.optionId}`),
        );
        if (reject) {
          void handlePlanPermissionChoose(reject.optionId);
        } else if (planApproval.permissionOptions?.length) {
          const last = planApproval.permissionOptions[planApproval.permissionOptions.length - 1]!;
          void handlePlanPermissionChoose(last.optionId);
        } else {
          void handlePlanApproval("abandon");
        }
        lastEscAtRef.current = 0;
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
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (!event.shiftKey && (event.key === "k" || event.key === "K") && !IS_DETACHED_WINDOW) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (!event.shiftKey && event.key === "," && !IS_DETACHED_WINDOW) {
        event.preventDefault();
        setSettingsSection((open) => (open ? null : "general"));
        return;
      }
      // Ctrl+W：关当前标签。整页接管（圆桌/用量/改动）优先；否则关聚焦窗格
      // 的活动标签（surface 或会话，2026-11-18 起同一棵树）。
      if (!event.shiftKey && (event.key === "w" || event.key === "W") && !IS_DETACHED_WINDOW) {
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
      if (!event.shiftKey && (event.key === "t" || event.key === "T") && !IS_DETACHED_WINDOW) {
        event.preventDefault();
        void handleCreateChatSession();
        return;
      }
      // Ctrl(+Shift)+Tab：在聚焦窗格的标签序列里循环（会话与 surface 混排）。
      if (event.key === "Tab" && !IS_DETACHED_WINDOW) {
        const tree = splitStateRef.current;
        const paneTabs = findPane(tree, tree.focusedPaneId)?.tabIds ?? [];
        const tabIds = paneTabs.length > 0 ? paneTabs : openSessionIds;
        if (tabIds.length < 2) return;
        const current = findPane(tree, tree.focusedPaneId)?.activeTabId ?? currentSessionId ?? "";
        const idx = Math.max(0, tabIds.indexOf(current));
        const dir = event.shiftKey ? -1 : 1;
        const nextId = tabIds[(idx + dir + tabIds.length * 2) % tabIds.length];
        if (!nextId) return;
        event.preventDefault();
        selectTabById(tree.focusedPaneId, nextId);
        return;
      }
      if (event.key >= "1" && event.key <= "9" && !event.shiftKey) {
        const idx = Number(event.key) - 1;
        const tree = splitStateRef.current;
        const paneTabs = findPane(tree, tree.focusedPaneId)?.tabIds ?? [];
        const tabIds = paneTabs.length > 0 ? paneTabs : openSessionIds;
        const nextId = tabIds[idx];
        if (!nextId) return;
          event.preventDefault();
          selectTabById(tree.focusedPaneId, nextId);
        return;
      }
      if (event.shiftKey && (event.key === "T" || event.key === "t")) {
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
  ]);

  /** P2-UX-4: edit You → truncate following events for this session + resend. */
  const handleEditResend = useCallback(
    async (anchor: UserMessageAnchor, newText: string) => {
      const sid = currentSessionIdRef.current;
      if (!sid || !newText.trim()) return;
      const session = sessionsRef.current.find((s) => s.id === sid);
      const agent = agentsRef.current.find((a) => a.id === session?.agentId);
      if (!session || !agent) return;

      // Cancel in-flight turn first. Suppress late chunks until the new prompt
      // goes out, or they would land after the resent You card.
      if (session.status === "running") {
        streamSuppressedRef.current.add(sid);
        try {
          await cancelAcpSession(sid);
        } catch {
          // continue with local truncate
        }
      }

      const findCutIndex = (events: SessionEvent[]) => {
        if (anchor.messageId) {
          return events.findIndex(
            (e) =>
              e.sessionId === sid &&
              e.type === "user_message" &&
              e.messageId === anchor.messageId
          );
        }
        return events.findIndex(
          (e) =>
            e.sessionId === sid &&
            e.type === "user_message" &&
            e.createdAt === anchor.createdAt &&
            e.text === anchor.text
        );
      };

      const current = shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS;
      const cut = findCutIndex(current);
      if (cut < 0) {
        streamSuppressedRef.current.delete(sid);
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "edit-resend",
          summary: "could not find message to edit",
        });
        return;
      }
      const kept = current.slice(0, cut);
      const original = current[cut];
      const fromOriginal =
        original?.type === "user_message"
          ? {
              agentId: original.agentId,
              agentLabel: original.agentLabel,
              modelId: original.modelId,
              modelLabel: original.modelLabel,
              providerLabel: original.providerLabel,
              modeLabel: original.modeLabel,
              effortLabel: original.effortLabel,
            }
          : {};
      const sendMeta = {
        agentId: fromOriginal.agentId || session.agentId,
        agentLabel: fromOriginal.agentLabel || agent.label,
        modelId: fromOriginal.modelId || session.preferredModel || undefined,
        modelLabel: fromOriginal.modelLabel,
        providerLabel: fromOriginal.providerLabel,
        modeLabel: fromOriginal.modeLabel,
        effortLabel: fromOriginal.effortLabel,
      };
      // sendMetaRef is cleared on the first assistant chunk of a turn, so the
      // resend path must not read it — that is how later Replies lost agentId
      // and rendered as Notification.
      sendMetaRef.current = sendMeta;
      delete turnStartedAtRef.current[sid];
      disarmAgentReentry(sid);
      turnSentAtRef.current[sid] = Date.now();
      grokTurnUsageRef.current[sid] = emptyGrokTurnUsage();
      cancelScheduledDesktopNotify(sid);
      const nextEvents = [
        ...kept,
        userMessageEvent(sid, newText.trim(), {
          ...sendMeta,
          sentAt: new Date(turnSentAtRef.current[sid]).toISOString(),
        }),
      ];
      updateSessionEvents(sid, () => nextEvents, { publish: true });

      // Persist truncated transcript immediately.
      try {
        await persistRailsNow(sid);
      } catch (error) {
        pushDebug({
          sessionId: sid,
          level: "warn",
          source: "edit-resend",
          summary: "write truncated transcript failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }

      renameSessionFromText(sid, newText.trim());
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "edit-resend",
        summary: `edit&resend: ${newText.trim().slice(0, 80)}`,
      });

      try {
        disarmCancelWatchdog(sid);
        if (cancelIgnoredRef.current.has(sid)) {
          await restartAcpProcess(sid);
        }
        await ensureAcpReady(sid);
        let promptText = newText.trim();
        if (acpNeedsHistoryRef.current.has(sid)) {
          acpNeedsHistoryRef.current.delete(sid);
          // History is everything kept before the resend user message.
          const prefix = buildHistoryInjection(kept, sid);
          promptText = withHistoryInjection(prefix, promptText);
        }
        setSessionStatusById(sid, "running");
        streamSuppressedRef.current.delete(sid);
        await sendAcpPrompt(sid, promptText);
      } catch (error) {
        streamSuppressedRef.current.delete(sid);
        setSessionStatusById(sid, "error");
        const sess = sessionsRef.current.find((s) => s.id === sid);
        const agent = sess
          ? agentsRef.current.find((a) => a.id === sess.agentId)
          : undefined;
        const classified = classifyAgentError(error, {
          agentId: sess?.agentId,
          agentLabel: agent?.label,
          currentModel:
            (sid === currentSessionIdRef.current
              ? activeModelIdRef.current
              : null) ||
            sess?.preferredModel ||
            capsByIdRef.current[sid]?.currentModel ||
            undefined,
        });
        showQuotaLimitToast(classified, sid, sess?.label);
        raiseClassifiedBanner(sess?.agentId, classified);
        updateSessionEvents(sid, (events) => [
          ...events,
          {
            type: "assistant_message" as const,
            sessionId: sid,
            text: formatClassifiedError(classified),
            createdAt: new Date().toISOString(),
          },
        ], { publish: true });
      }
    },
    [ensureAcpReady, pushDebug, raiseClassifiedBanner, renameSessionFromText, setSessionStatusById]
  );

  const countRunningDelegates = useCallback((parentId: string) => {
    let n = 0;
    for (const meta of delegateMetaRef.current.values()) {
      if (meta.parentId === parentId && !meta.finished) n += 1;
    }
    return n;
  }, []);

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
      if (!summary && status === "done") summary = "(no assistant reply)";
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
    [],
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

  const startDelegateChild = useCallback(
    async (job: {
      parentId: string;
      projectId: string;
      agentId: string;
      agentLabel: string;
      modelId?: string;
      prompt: string;
      queuedCard?: boolean;
    }) => {
      const { parentId, projectId, agentId, agentLabel, modelId, prompt } = job;
      const agent =
        availableAgents.find((a) => a.id === agentId) ??
        agents.find((a) => a.id === agentId);
      if (!agent || agent.transport !== "acp") {
        updateSessionEvents(parentId, (current) => [
          ...current,
          {
            type: "subtask_result" as const,
            sessionId: parentId,
            childSessionId: `failed-${Date.now()}`,
            agentId,
            status: "failed" as const,
            summary: "",
            error: t("app.agentUnavailable", { id: agentId }),
            createdAt: new Date().toISOString(),
          },
        ], { publish: true });
        return;
      }

      // Install check
      try {
        const statuses = await listAgentCommands();
        const st = statuses.find((s) => s.id === agentId);
        if (st && st.status !== "installed") {
          updateSessionEvents(parentId, (current) => [
            ...current,
            {
              type: "subtask_started" as const,
              sessionId: parentId,
              childSessionId: `fail-${Date.now()}`,
              agentId,
              agentLabel,
              modelId,
              prompt,
              createdAt: new Date().toISOString(),
            },
            {
              type: "subtask_result" as const,
              sessionId: parentId,
              childSessionId: `fail-${Date.now()}`,
              agentId,
              status: "failed" as const,
              summary: "",
              error: t("app.agentNotInstalled"),
              createdAt: new Date().toISOString(),
            },
          ], { publish: true });
          return;
        }
      } catch {
        /* proceed; start will fail loudly */
      }

      const label = `→ ${agentLabel}${modelId ? `/${modelId}` : ""}: ${prompt.slice(0, 32)}`;
      let child: Session | null = null;
      try {
        child = await createChildSession(projectId, parentId, agentId, label);
      } catch (error) {
        updateSessionEvents(parentId, (current) => [
          ...current,
          {
            type: "subtask_result" as const,
            sessionId: parentId,
            childSessionId: `fail-${Date.now()}`,
            agentId,
            status: "failed" as const,
            summary: "",
            error: error instanceof Error ? error.message : String(error),
            createdAt: new Date().toISOString(),
          },
        ], { publish: true });
        return;
      }
      if (!child) return;

      const startedAt = Date.now();
      delegateMetaRef.current.set(child.id, {
        parentId,
        agentId,
        agentLabel,
        modelId,
        prompt,
        startedAt,
        finished: false,
      });

      const started: SessionEvent = {
        type: "subtask_started",
        sessionId: parentId,
        childSessionId: child.id,
        agentId,
        agentLabel,
        modelId,
        prompt,
        createdAt: new Date().toISOString(),
      };
      updateSessionEvents(parentId, (current) => [...current, started], { publish: true });

      armDelegateIdleTimer(child.id);

      try {
        const caps = await startAcpSession(child.id, agent.command, agent.args, child.cwd);
        if (modelId && caps) {
          const attempts = expandAcpConfigAttempts(agentId, { model: modelId }, caps);
          for (const attempt of attempts) {
            try {
              await updateAcpSession(child.id, attempt);
              break;
            } catch {
              /* try next shape */
            }
          }
        }
        // Child has no parent history by design.
        await sendAcpPrompt(child.id, prompt);
      } catch (error) {
        finalizeDelegateChild(
          child.id,
          "failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [availableAgents, armDelegateIdleTimer, finalizeDelegateChild],
  );

  const drainDelegateQueue = useCallback(
    async (parentId: string) => {
      while (countRunningDelegates(parentId) < MAX_DELEGATE_CONCURRENT) {
        const q = delegateQueueRef.current.get(parentId);
        if (!q?.length) break;
        const job = q.shift()!;
        await startDelegateChild({
          parentId,
          projectId: job.projectId,
          agentId: job.agentId,
          agentLabel: job.agentLabel,
          modelId: job.modelId,
          prompt: job.prompt,
        });
      }
    },
    [countRunningDelegates, startDelegateChild],
  );
  drainDelegateQueueRef.current = (parentId: string) => {
    void drainDelegateQueue(parentId);
  };
  finalizeDelegateChildRef.current = finalizeDelegateChild;

  const handleDelegate = useCallback(
    async (
      parentId: string,
      projectId: string,
      parsed: { agentId: string; modelId?: string; prompt: string },
    ) => {
      const agent =
        availableAgents.find((a) => a.id === parsed.agentId) ??
        agents.find((a) => a.id === parsed.agentId);
      const agentLabel = agent?.label ?? parsed.agentId;

      if (countRunningDelegates(parentId) >= MAX_DELEGATE_CONCURRENT) {
        const q = delegateQueueRef.current.get(parentId) ?? [];
        q.push({
          agentId: parsed.agentId,
          agentLabel,
          modelId: parsed.modelId,
          prompt: parsed.prompt,
          projectId,
        });
        delegateQueueRef.current.set(parentId, q);
        // Placeholder card so the user sees "排队中"
        updateSessionEvents(parentId, (current) => [
          ...current,
          {
            type: "subtask_started" as const,
            sessionId: parentId,
            childSessionId: `queued-${Date.now()}-${q.length}`,
            agentId: parsed.agentId,
            agentLabel,
            modelId: parsed.modelId,
            prompt: `${t("app.queuedPromptPrefix")}${parsed.prompt}`,
            createdAt: new Date().toISOString(),
          },
        ], { publish: true });
        return;
      }

      await startDelegateChild({
        parentId,
        projectId,
        agentId: parsed.agentId,
        agentLabel,
        modelId: parsed.modelId,
        prompt: parsed.prompt,
      });
    },
    [availableAgents, countRunningDelegates, startDelegateChild],
  );

  /**
   * Ask about paths outside the project *before* sending.
   *
   * A subagent's approval prompt never reaches us (its runtime handles it
   * in-process and does not forward it over ACP), so it would sit silent
   * forever. The only moment we can widen the scope is `session/new`, which
   * means the answer has to be collected before the turn starts.
   */
  const handleSend = async (
    text: string,
    droppedPaths: string[] = [],
    imageAttachments: ImageAttachment[] = [],
    opts?: ComposerChipSnapshot,
    sessionId?: string,
    sendIntent?: "interrupt" | "wait",
  ) => {
    opts = { ...opts, filePaths: [...new Set(droppedPaths)] };
    let sid = sessionId ?? currentSessionId;
    const row = sessionsRef.current.find((s) => s.id === sid);
    if (!sid || sid.startsWith("session-empty-")) {
      setComposerAutoFocus(true);
      const created = await handleCreateChatSession(row?.agentId ?? displaySession.agentId);
      if (!created) return;
      sid = created.id;
    }

    const sess = sessionsRef.current.find((s) => s.id === sid) ?? row;
    const projectId = sess?.projectId || currentProjectId;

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
    if (!composed.trim() && imageAttachments.length === 0) return;
    // Image attachments are inlined as ACP `ContentBlock::Image` (base64);
    // the agent never reads those files from disk, so their folders must
    // not trigger a workspace grant / session/new. DSH rejects a non-empty
    // `additionalDirectories` list.
    const candidates = [
      ...new Set([
        ...droppedPaths,
        ...findLinkTargets(composed)
          .filter((target) => target.kind === "path")
          .map((target) => target.raw),
      ]),
    ];
    // Chat has a real cwd but no project-level `.marionette` scope. Its agent
    // is already started in that cwd, so do not ask to persist a project grant.
    const outside = (sess?.projectId ?? displaySession.projectId) === CHAT_PROJECT_ID
      ? []
      : await checkOutsideProjectPaths(projectId, candidates).catch(() => []);
    if (outside.length > 0) {
      setPathGrantPrompt({
        paths: outside,
        text: composed,
        sessionId: sid,
        imageAttachments,
        composerSnap: opts ? { ...opts } : undefined,
        sendIntent,
      });
      return;
    }

    setQuotePinsById((current) => {
      if (!(sid in current)) return current;
      const next = { ...current };
      delete next[sid];
      return next;
    });
    await performSend(sid, composed, imageAttachments, opts, {
      waitForTurn: sendIntent === "wait",
    });
  };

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
      const created = await handleCreateChatSession(row?.agentId ?? displaySession.agentId);
      if (!created) return;
      sid = created.id;
    }
    const pins = quotePinsById[sid] ?? [];
    let composed = pins.length > 0 ? formatPinsForSend(pins, text) : text;
    const markBlock = formatImageMarksForSend(imageAttachments);
    if (markBlock) {
      composed = composed.trim() ? `${markBlock}\n\n${composed.trim()}` : markBlock;
    }
    if (!composed.trim() && imageAttachments.length === 0) return;
    if (!Number.isFinite(atMs) || atMs <= Date.now() + 5_000) {
      await handleSend(text, droppedPaths, imageAttachments, opts, sid);
      return;
    }
    setQuotePinsById((current) => {
      if (!(sid in current)) return current;
      const next = { ...current };
      delete next[sid];
      return next;
    });
    const queue = scheduledSendsRef.current.get(sid) ?? [];
    queue.push({
      id: `sched-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      atMs,
      composed,
      imageAttachments,
      composerSnap: opts,
    });
    scheduledSendsRef.current.set(sid, queue);
    setQueuedStripTick((t) => t + 1);
    renameSessionFromText(sid, composed || imageAttachments[0]?.name || t("app.scheduledSend"));
    pushDebug({
      sessionId: sid,
      level: "info",
      source: "composer",
      summary: `scheduled send at ${new Date(atMs).toLocaleString()}`,
    });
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
    history?: { events: SessionEvent[]; included: boolean },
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
        turnSlotWaitersRef.current,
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
        await ensureAcpReady(sid);
        if (history) {
          if (!history.included) {
            outboundText = withHistoryInjection(
              buildHistoryInjection(history.events, sid),
              outboundText,
            );
          }
          clearHistoryMarker = true;
        }
      }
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

  const performSend = async (
    sid: string,
    composed: string,
    imageAttachments: ImageAttachment[] = [],
    composerSnap?: ComposerChipSnapshot,
    options?: {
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
    },
  ) => {
    try {
      // An agent switch leaves handoff notes waiting — attach them to this send
      // (the composer stays clean; only the wire payload carries them).
      const handoff = pendingHandoff(
        shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS,
        sid,
      );

      const sendRow = sessionsRef.current.find((s) => s.id === sid);
      const sendAgent =
        agentsRef.current.find((a) => a.id === sendRow?.agentId) ??
        agentsRef.current[0] ??
        agents[0]!;
      // Prefer Composer chip snapshot (what the user saw at send). Caps.currentMode
      // lags on purpose after a mode switch — agent often still echoes the old mode.
      const caps = capsByIdRef.current[sid] ?? (sid === currentSessionIdRef.current ? sessionCapabilities : null);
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
        (!options?.remote && sid === currentSessionIdRef.current ? activeModelId : null) ||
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
      const effortLabelVal =
        composerSnap?.effortLabel?.trim() ||
        (effortId
          ? prettyEffortLabel(
              caps?.effortOptions?.find((o) => o.id === effortId)?.label,
              effortId,
            )
          : sendEffort != null
            ? effortLabel(sendEffort)
            : undefined);
      sendMetaRef.current = {
        agentId: sendAgent.id,
        agentLabel: sendAgent.label,
        modelId: modelId ?? undefined,
        modelLabel: modelLabel ?? undefined,
        providerLabel: composerSnap?.providerLabel?.trim() || undefined,
        modeLabel: modeLabel ?? undefined,
        effortLabel: effortLabelVal || undefined,
      };
      delete turnStartedAtRef.current[sid];
      // A user prompt takes over the turn lifecycle — any armed re-entry
      // segment must stop owning the status (its quiet timer must not fire
      // mid-prompt and free the composer under a live turn).
      disarmAgentReentry(sid);

      // Show the user message immediately; wait for ACP only after that.
      // History injection uses events *before* this message.
      const priorForInject = shadowBySessionRef.current.get(sid) ?? EMPTY_EVENTS;
      const liveStatus = sessionsRef.current.find((s) => s.id === sid)?.status;
      const pendingQueue = pendingSendsRef.current.get(sid) ?? [];
      const flushing = flushingSendRef.current.has(sid);
      // One ACP prompt at a time. A send while a turn is live (or while a
      // follow-up is already flushing) queues; we then cancel the live turn
      // so the follow-up is wired as soon as the slot frees — not after the
      // agent finishes the current reply on its own.
      const shouldQueue =
        !options?.flushQueued &&
        (liveStatus === "running" || flushing || pendingQueue.length > 0);

      // Follow-ups wait in a strip above the composer — a timeline card here
      // would sit mid-stream and split the running reply into two bubbles.
      // The card is created when the flush happens, right after cancel.
      if (shouldQueue) {
        const queue = pendingSendsRef.current.get(sid) ?? [];
        queue.push({
          composed,
          imageAttachments,
          composerSnap,
          remote: options?.remote,
          waitForTurn: options?.waitForTurn === true,
          relay: options?.relay,
        });
        pendingSendsRef.current.set(sid, queue);
        // Shelf order is recency-only: bump lastActiveAt only when the user sends.
        const activeAt = new Date().toISOString();
        setAvailableSessions((current) =>
          current.map((s) => (s.id === sid ? { ...s, lastActiveAt: activeAt } : s))
        );
        renameSessionFromText(sid, composed || imageAttachments[0]?.name || "Image");
        touchActivity(sid);
        setQueuedStripTick((t) => t + 1);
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

      // The chips are this dialog's own choice even when they were inherited
      // (offline catalog / last-used defaults) and never explicitly picked here.
      // Persist what is actually being sent, or the next launch restores the
      // harness defaults and the selection looks forgotten.
      // Exception: a saved account-scoped model the live catalog does not
      // currently advertise (zcode credential race, see the account check in
      // the config sync above) — the chip fell back to the agent default and
      // persisting it would rewrite the user's choice into that default
      // forever. The chip still rides the wire; only the disk write is skipped.
      {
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
      turnSentAtRef.current[sid] = Date.now();
      grokTurnUsageRef.current[sid] = emptyGrokTurnUsage();

      // Starting a new turn supersedes a delayed completion cue for the
      // previous turn (the same reset OpenCode performs when it sees busy).
      cancelScheduledDesktopNotify(sid);
      const um = userMessageEvent(sid, composed, {
        ...(sendMetaRef.current ?? {}),
        attachments: imageAttachments.length > 0 ? imageAttachments : undefined,
        sentAt: new Date(turnSentAtRef.current[sid] ?? Date.now()).toISOString(),
        ...(options?.relay ? { relay: options.relay.relay } : {}),
      });
      // A round handed to a watcher is not the user changing the subject.
      if (options?.relay?.relay.kind !== "round") noteAsk(sid, composed);
      updateSessionEvents(sid, (current) => [...current, um], { publish: true });
      // The prompt goes to disk now, not 450ms later: a page that dies inside
      // the debounce window would otherwise come back to a reply with no
      // question above it (the agent's events are journaled, the user's own
      // row is not). The turn-end flush is the other half of this.
      void flushSessionTranscript(sid);
      // Shelf order is recency-only: bump lastActiveAt only when the user sends
      // (selecting a dialog must not jump it to the top).
      const activeAt = new Date().toISOString();
      setAvailableSessions((current) =>
        current.map((s) => (s.id === sid ? { ...s, lastActiveAt: activeAt } : s))
      );
      renameSessionFromText(sid, composed || imageAttachments[0]?.name || "Image");
      touchActivity(sid);
      setQueuedStripTick((t) => t + 1);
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
      streamSuppressedRef.current.delete(sid);
      // A cancel the agent never acknowledged leaves the process wedged;
      // prompting it again would just hang. Replace it before sending.
      if (cancelIgnoredRef.current.has(sid)) {
        await restartAcpProcess(sid);
      }
      // Ensure agent is up (may already be warming from keystrokes).
      await ensureAcpReady(sid);

      // Codex (and friends) take approval+sandbox from the session mode on
      // each turn. The chip is optimistic: Composer paints preferredMode /
      // a menu pick before set_config finishes, and a fresh session/new
      // always starts at the harness default ("agent" = workspace sandbox).
      // If we prompt without re-pushing the chip, full access shows in the UI
      // while Codex still asks for every shell/edit. Same pattern as child
      // delegates: start → set config → prompt.
      {
        const agentId = sendAgent.id;
        const live = await getSessionCapabilities(sid).catch(() => null);
        const liveCaps = mergeAcpCapabilities(agentId, live) ?? live;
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
      }

      // The reconnect send already carries the whole transcript — then the
      // handoff shrinks to a pointer instead of repeating the same context.
      const willInjectHistory = acpNeedsHistoryRef.current.has(sid);
      let promptText = withHandoffAttachment(handoff, options?.relay?.wire ?? composed, {
        compact: willInjectHistory,
      });
      if (handoff) {
        pushDebug({
          sessionId: sid,
          level: "info",
          source: "handoff",
          summary: `attached pending handoff to this send${willInjectHistory ? " (compact)" : ""}`,
          detail: handoff.handoffPath,
        });
      }
      if (acpNeedsHistoryRef.current.has(sid)) {
        acpNeedsHistoryRef.current.delete(sid);
        // Skills this agent does not ship with — a pointer list, once per
        // connection, so it can read the SKILL.md itself when relevant.
        const skillsPrefix = sendRow?.projectId === CHAT_PROJECT_ID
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
        const prefix = buildHistoryInjection(priorForInject, sid);
        promptText = withHistoryInjection(prefix, promptText);
        if (prefix) {
          pushDebug({
            sessionId: sid,
            level: "info",
            source: "acp",
            summary: "injected local transcript into first prompt after reconnect",
            detail: `prefixChars=${prefix.length}`,
          });
        }
      }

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
        await sendPromptWithTurnWait(
          sid,
          wireText,
          imagePaths,
          composerSnap?.filePaths,
          { events: priorForInject, included: willInjectHistory },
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
        await restartAcpProcess(sid);
        await ensureAcpReady(sid);
        // The replacement process starts empty. If this send did not already
        // carry history, replay the pre-message transcript before retrying.
        if (!willInjectHistory) {
          wireText = withHistoryInjection(
            buildHistoryInjection(priorForInject, sid),
            wireText,
          );
        }
        acpNeedsHistoryRef.current.delete(sid);
        await sendPromptWithTurnWait(
          sid,
          wireText,
          imagePaths,
          composerSnap?.filePaths,
          { events: priorForInject, included: true },
        );
      }
      const firstRealUser = !priorForInject.some(
        (event) =>
          event.sessionId === sid &&
          event.type === "user_message" &&
          stripInjectedPromptText(event.text).length > 0,
      );
      if (firstRealUser) {
        void requestCheapSessionTitle(sid, composed).catch(() => undefined);
      }
      clearSendSilenceWatchdog(sid);
      touchActivity(sid);
      pushDebug({
        sessionId: sid,
        level: "info",
        source: "composer",
        summary: `session/prompt accepted (streaming…)${imagePaths.length ? ` images=${imagePaths.length}` : ""}`,
      });
    } catch (error) {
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
            ? activeModelIdRef.current
            : null) ||
          sess?.preferredModel ||
          capsByIdRef.current[sid]?.currentModel ||
          undefined,
      });
      showQuotaLimitToast(classified, sid, sess?.label);
      // The one-turn gate refused us: a live turn this side failed to bookkeep
      // as "running" (missed boundary, reconnect window) still owns the
      // connection. That is the queue condition, not a failure — route into
      // the standard pending queue (the flush after the turn boundary pushes
      // the You card itself, so drop the one this attempt painted) instead of
      // an error card + toast + "error" status, which historically dropped the
      // message AND un-gated every following send into the same refusal.
      if (classified.kind === "busy") {
        updateSessionEvents(sid, (current) => {
          for (let i = current.length - 1; i >= 0; i -= 1) {
            const e = current[i]!;
            if (e.type === "user_message" && e.text === composed) {
              return [...current.slice(0, i), ...current.slice(i + 1)];
            }
          }
          return current;
        }, { publish: true });
        const queue = pendingSendsRef.current.get(sid) ?? [];
        queue.push({
          composed,
          imageAttachments,
          composerSnap,
          remote: options?.remote,
          waitForTurn: options?.waitForTurn === true,
          relay: options?.relay,
        });
        pendingSendsRef.current.set(sid, queue);
        setQueuedStripTick((t) => t + 1);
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
    }
  };

  // Telegram 入站（手机发来的文字）：先把目标会话切到前台（回来电脑时看得见
  // 刚才在手机上驱动的对话），再走与本地 Composer 相同的 performSend 管线
  // （挂起重连、历史注入、排队、配置回推），完成后回执给 bot。
  // 注意传 remote: true——远程发送没有 Composer 快照，模型必须取会话自身
  // 偏好，不能读主窗口 Composer 的瞬态选择（否则会把别的 tab 的模型串进
  // 本会话并固化）。performSend 内部吞错，所以按会话状态判定成败。
  const telegramPerformSendRef = useRef(performSend);
  telegramPerformSendRef.current = performSend;

  useEffect(() => {
    const fireDue = () => {
      const now = Date.now();
      let fired = false;
      for (const [sessionId, items] of [...scheduledSendsRef.current.entries()]) {
        const due = items.filter((item) => item.atMs <= now);
        if (due.length === 0) continue;
        const rest = items.filter((item) => item.atMs > now);
        if (rest.length === 0) scheduledSendsRef.current.delete(sessionId);
        else scheduledSendsRef.current.set(sessionId, rest);
        fired = true;
        for (const item of due) {
          void telegramPerformSendRef.current(
            sessionId,
            item.composed,
            item.imageAttachments,
            item.composerSnap,
          );
        }
      }
      if (fired) setQueuedStripTick((t) => t + 1);
    };
    fireDue();
    const id = window.setInterval(fireDue, 1000);
    return () => window.clearInterval(id);
  }, []);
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
        .then(() => {
          const failed =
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
    void listen<DelegateTaskEventPayload>(DELEGATE_TASK_EVENT, (event) => {
      delegateCardAppendRef.current(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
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
      const queue = pendingSendsRef.current.get(sessionId);
      if (!queue?.length) return;
      const status = sessionsRef.current.find((s) => s.id === sessionId)?.status;
      // Wait until the live turn slot is free.
      if (status === "running" || status === "starting") return;

      flushingSendRef.current.add(sessionId);
      try {
        const next = queue.shift()!;
        if (queue.length === 0) pendingSendsRef.current.delete(sessionId);
        else pendingSendsRef.current.set(sessionId, queue);
        await performSend(
          sessionId,
          next.composed,
          next.imageAttachments,
          next.composerSnap,
          { flushQueued: true, remote: next.remote, relay: next.relay },
        );
      } finally {
        flushingSendRef.current.delete(sessionId);
      }
    })();
  };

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

  /** Dismiss outside-project prompt without sending; restore draft to Composer. */
  const cancelPathGrant = useCallback(() => {
    const prompt = pathGrantPrompt;
    if (!prompt || pathGrantBusy) return;
    setPathGrantPrompt(null);
    // Composer already cleared the draft on submit — put the held text back.
    setComposerPrefill({ text: prompt.text, token: Date.now() });
  }, [pathGrantPrompt, pathGrantBusy]);

  /** Grant the folders, restart the agent if it is live, then send the held draft. */
  const resolvePathGrant = useCallback(
    async () => {
      const prompt = pathGrantPrompt;
      if (!prompt || pathGrantBusy) return;
      setPathGrantBusy(true);
      try {
        let mustRestart = false;
        const projectId =
          sessionsRef.current.find((s) => s.id === prompt.sessionId)?.projectId ||
          currentProjectId;
        for (const item of prompt.paths) {
          try {
            const result = await grantWorkspaceRoot(projectId, item.dir, prompt.sessionId);
            mustRestart = mustRestart || result.restartNeeded;
          } catch (error) {
            pushDebug({
              sessionId: prompt.sessionId,
              level: "warn",
              source: "context",
              summary: "grant workspace root failed",
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (mustRestart) {
          // Scope is fixed at session/new — the live process cannot learn it.
          await stopAcpSession(prompt.sessionId).catch(() => undefined);
          acpBootstrapRef.current.delete(prompt.sessionId);
          setSessionCapabilities(null);
          setSessionStatusById(prompt.sessionId, "exited");
          acpNeedsHistoryRef.current.add(prompt.sessionId);
          pushDebug({
            sessionId: prompt.sessionId,
            level: "info",
            source: "context",
            summary: "reconnecting to apply new workspace roots",
          });
        }
        void refreshProjectContext(projectId);
        setQuotePinsById((current) => {
          const sid = prompt.sessionId;
          if (!(sid in current)) return current;
          const next = { ...current };
          delete next[sid];
          return next;
        });
        setPathGrantPrompt(null);
        // 经 ref 走最新 performSend（闭包不随渲染过期；telegram 管线同款做法）。
        await telegramPerformSendRef.current(
          prompt.sessionId,
          prompt.text,
          prompt.imageAttachments ?? [],
          prompt.composerSnap,
          { waitForTurn: prompt.sendIntent === "wait" },
        );
      } finally {
        setPathGrantBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pathGrantPrompt, pathGrantBusy, currentProjectId, pushDebug, refreshProjectContext, setSessionStatusById]
  );

  const handleAddProject = async () => {
    const path = projectPath.trim();
    if (!path) {
      setProjectError("Enter a project folder path.");
      return;
    }
    setProjectAdding(true);
    setProjectError("");
    try {
      const project = await addProject(path);
      setAvailableProjects((current) => [...current.filter((item) => item.id !== project.id), project]);
      setCurrentProjectId(project.id);
      setProjectDialogOpen(false);
      setProjectPath("");
      // Auto-open a conversation so ACP/composer are usable immediately.
      await createSessionForProject(project.id, availableAgents[0]?.id ?? agents[0]!.id, project);
      // First look at a new folder: show what this machine can lend it.
      void refreshProjectContext(project.id);
    } catch (error) {
      setProjectError(String(error));
    } finally {
      setProjectAdding(false);
    }
  };

  const handleDeleteProject = (projectId: string) => {
    const project = availableProjects.find((item) => item.id === projectId);
    if (!project) return;

    const projectSessions = availableSessions.filter((session) => session.projectId === projectId);
    for (const session of projectSessions) {
      if (session.status === "starting" || session.status === "running" || session.status === "waiting") {
        void stopAcpSession(session.id).catch(() => undefined);
      }
      // P1-2: same teardown as single-session delete.
      forgetQuestionAttachmentDrafts(session.id);
      forgetQuestionAttachmentFollowUps(session.id);
      void deleteSessionApi(projectId, session.id).catch(() => undefined);
      void browserCloseTabsForSession(session.id).catch(() => 0);
    }

    void deleteProjectApi(projectId).catch(() => undefined);

    const remainingProjects = availableProjects.filter((item) => item.id !== projectId);
    const removedSessionIds = new Set(projectSessions.map((session) => session.id));

    setAvailableProjects(remainingProjects);
    setAvailableSessions((current) => current.filter((session) => session.projectId !== projectId));
    setOpenSessionIds((current) => current.filter((id) => !removedSessionIds.has(id)));
    setSessionUsageById((current) => {
      let changed = false;
      const next = { ...current };
      for (const id of removedSessionIds) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : current;
    });

    if (currentProjectId === projectId) {
      const nextProject = remainingProjects[0];
      if (nextProject) {
        setCurrentProjectId(nextProject.id);
        const nextSession = availableSessions.find(
          (session) => session.projectId === nextProject.id && !removedSessionIds.has(session.id)
        );
        if (nextSession) {
          openSession(nextSession);
        } else {
          void createSessionForProject(nextProject.id);
        }
      } else {
        setCurrentProjectId("");
        setCurrentSessionId("");
        setOpenSessionIds([]);
        setViewMode("clean");
        setSessionCapabilities(null);
      }
    }
  };

  // ── Center-workspace edge hover — detects mouse near chat area edges ──
  const handleCenterMove = useCallback((e: React.MouseEvent) => {
    // Selecting / dragging: never pop rail toggles under the pointer — that
    // steals hit-testing and jumps the text selection (esp. right→left drags).
    if (e.buttons !== 0) {
      wasNearLeft.current = false;
      wasNearRight.current = false;
      if (edgeHoverTimers.current.left) clearTimeout(edgeHoverTimers.current.left);
      if (edgeHoverTimers.current.right) clearTimeout(edgeHoverTimers.current.right);
      setLeftEdgeHover(false);
      setRightEdgeHover(false);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const distLeft = e.clientX - rect.left;
    const distRight = rect.right - e.clientX;
    const nearLeft = distLeft < 32;
    const nearRight = distRight < 32;

    if (nearLeft) {
      if (edgeHoverTimers.current.left) clearTimeout(edgeHoverTimers.current.left);
      setLeftEdgeHover(true);
      wasNearLeft.current = true;
    } else if (wasNearLeft.current) {
      wasNearLeft.current = false;
      edgeHoverTimers.current.left = setTimeout(() => setLeftEdgeHover(false), 600);
    }

    if (nearRight) {
      if (edgeHoverTimers.current.right) clearTimeout(edgeHoverTimers.current.right);
      setRightEdgeHover(true);
      wasNearRight.current = true;
    } else if (wasNearRight.current) {
      wasNearRight.current = false;
      edgeHoverTimers.current.right = setTimeout(() => setRightEdgeHover(false), 600);
    }
  }, []);

  const handleCenterLeave = useCallback(() => {
    wasNearLeft.current = false;
    wasNearRight.current = false;
    if (edgeHoverTimers.current.left) clearTimeout(edgeHoverTimers.current.left);
    if (edgeHoverTimers.current.right) clearTimeout(edgeHoverTimers.current.right);
    edgeHoverTimers.current.left = setTimeout(() => setLeftEdgeHover(false), 600);
    edgeHoverTimers.current.right = setTimeout(() => setRightEdgeHover(false), 600);
  }, []);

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
      setProjectDialogOpen(true);
      setProjectError("");
    }),
    onNewSession: useLatestCallback((projectId: string) => {
      createSessionForProject(projectId);
    }),
    onProjectSelect: useLatestCallback((projectId: string) => {
      setCurrentProjectId(projectId);
      const nextSession = availableSessions.find((session) => session.projectId === projectId);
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
    onOpenPalette: useLatestCallback(() => setSettingsSection("general")),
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
  const createWatcherBeside = async (source: Session, agentId: string) => {
    const label = t("links.newLabel", { label: source.label });
    const created =
      source.projectId === CHAT_PROJECT_ID
        ? await createChatSession(agentId, label, source.cwd || null)
        : await createSessionApi(source.projectId, agentId);
    if (!created) return null;
    // Model and effort as last used with this agent. Permissions are not
    // carried over: a reviewer has no business inheriting a bypass.
    const last = getLastUsedDefaults(agentId);
    const prefs: SessionComposerPrefs = last
      ? {
          preferredModel: last.modelId,
          preferredEffort: last.effort,
          preferredEffortId: last.effortId,
        }
      : {};
    const row: Session = { ...created, label, labelSource: "manual", ...prefs };
    void updateSessionLabel(row.id, label, "manual").catch(() => undefined);
    if (last) void updateSessionPrefs(row.id, prefs).catch(() => undefined);
    // `ensureAcpReady` reads the ref; the state commit comes a render later.
    sessionsRef.current = [row, ...sessionsRef.current];
    setAvailableSessions((current) => [row, ...current.filter((s) => s.id !== row.id)]);
    if (window.innerWidth >= 1100) {
      const tree =
        leafCount(splitStateRef.current) > 1
          ? splitStateRef.current
          : migrateFromFlat(openSessionIdsRef.current, currentSessionIdRef.current);
      const pane = paneOfSession(tree, source.id)?.id ?? tree.focusedPaneId;
      const next = splitPane(tree, pane, "right", row.id, { maxLeaves: MAX_PANES });
      if (next === tree) openSession(row);
      else commitSplit(next);
    } else {
      openSession(row);
    }
    const caps = await ensureAcpReady(row.id);
    // Only a real read-only mode. Plan modes end in an approval card, which is
    // not what a reviewer is for.
    const readOnly = caps?.modes.find((mode) => /read[-_ ]?only|只读/i.test(`${mode.id} ${mode.label}`));
    if (readOnly) persistComposerPrefs(row.id, { preferredMode: readOnly.id });
    return { session: row, readOnly: Boolean(readOnly) };
  };

  const conversationLinks = useConversationLinks({
    mainWindow: !IS_DETACHED_WINDOW,
    sessions: availableSessions,
    agents: availableAgents,
    visibleIds: visibleIdsFromTree(splitStateRef.current),
    openIds: openSessionIdsRef.current,
    eventsOf: (id) => eventsBySessionRef.current.get(id) ?? EMPTY_EVENTS,
    isStaffChat: isStaffChatSession,
    open: openSession,
    createWatcher: createWatcherBeside,
    send: async (sid, prepared) => {
      // The card must land on the dialog's history, not on an empty rail.
      await loadSessionTranscriptRef.current(sid);
      await performSend(sid, prepared.text, [], undefined, {
        remote: true,
        waitForTurn: true,
        relay: prepared,
      });
    },
  });

  const renderConversation = (session: Session) => {
    void eventsTick[session.id];
    const events = eventsBySessionRef.current.get(session.id) ?? EMPTY_EVENTS;
    // A prompt only removes the composer once its card is actually on the rail;
    // hiding it for a card that never rendered leaves no way to answer.
    const askOnRail = promptCardOnRail(events, askPrompt?.requestId);
    const planOnRail = promptCardOnRail(events, planApproval?.requestId);
    const hidesComposer = sessionHidesComposer(
      session.id,
      askOnRail ? askPrompt : null,
      planOnRail ? planApproval : null,
    );
    const allEvents = publishedEventsForView(session.id);
    const agent =
      availableAgents.find((item) => item.id === session.agentId) ??
      availableAgents[0] ??
      agents[0]!;
    const caps = capsById[session.id] ?? (session.id === currentSessionId ? sessionCapabilities : null);
    const queuedSends = pendingSendsRef.current.get(session.id) ?? [];
    const scheduledSends = scheduledSendsRef.current.get(session.id) ?? [];
    const prefill =
      composerPrefill &&
      (composerPrefill.sessionId
        ? composerPrefill.sessionId === session.id
        : session.id === currentSessionId)
        ? composerPrefill
        : null;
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
              setComposerPrefill({ sessionId: session.id, text, token: Date.now() });
              setComposerAutoFocus(true);
            },
            projects: sessionStaff.allowedProjects
              .filter((policy) => policy.enabled)
              .map((policy) => ({ projectId: policy.projectId, mode: policy.remoteMode })),
            onEditProfile: () => staffController.openEdit(sessionStaff),
          }
        : null;
    return (
      <>
        <div className="conversation-surface">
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
        <SessionView
          agent={agent}
          events={conversationEvents}
          delegateTasks={delegateTasksById}
          backgroundTasks={backgroundTasks}
          session={session}
          staffIdentity={staffIdentity}
          staffWork={staffChatWork}
          olderCount={olderHeadsRef.current[session.id]?.firstLine ?? 0}
          olderLoading={olderHeadsRef.current[session.id]?.loading ?? false}
          onLoadOlder={() => void loadOlderTranscriptRef.current(session.id)}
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
          onUpdate={
            agent.id === "grok-build" || agent.id === "grok"
              ? () => void handleGrokUpdate(agent.id)
              : undefined
          }
          updateBusy={updateBusy}
          onSessionStatusChange={handleSessionStatusChange}
          onEditResend={(anchor, text) => void handleEditResend(anchor, text)}
          onForkReply={(anchor) => void handleForkFromReply(session.id, anchor)}
          onShareReply={
            conversationLinks.canShare(session)
              ? (text, at) => conversationLinks.openMenu(session, at, text)
              : undefined
          }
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
          onSubtaskStop={(childId) => {
            void cancelAcpSession(childId).catch(() => undefined);
            finalizeDelegateChildRef.current(childId, "cancelled", t("app.stoppedByUser"));
          }}
          onAgentSubtaskStop={(taskId) => {
            void delegationCancelTask(taskId).catch(() => undefined);
          }}
          onAgentSubtaskInterrupt={(taskId) => {
            void delegationInterruptTask(taskId).catch(() => undefined);
          }}
          onAgentSubtaskSend={(taskId, text) => {
            void delegationSendTask(taskId, text, true).catch(() => undefined);
          }}
          onAgentSubtaskOpen={(childId) => {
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
              if (!loaded) return;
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
            }).catch(() => undefined);
          }}
          onSubtaskQuote={(summary) => {
            const block = `> ${summary.replace(/\n/g, "\n> ").slice(0, 2000)}\n\n`;
            setComposerPrefill({ sessionId: session.id, text: block, token: Date.now() });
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
            const projectId = session.projectId || currentProjectId;
            void handleDelegate(session.id, projectId, {
              agentId: startEv.agentId,
              modelId: startEv.modelId,
              prompt: startEv.prompt.replace(t("app.queuedPromptPrefix"), ""),
            });
          }}
          streamPrompt={{
            liveAsk: askPrompt?.sessionId === session.id ? askPrompt : null,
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
            askBusy,
            planBusy: planApprovalBusy,
            onAskSubmit: (answers) => void handleAskSubmit(answers),
            onAskDecline: () => void handleAskDecline(),
            onPlanAnswer: (decision, feedback) => handlePlanApproval(decision, feedback),
            onPlanPermissionChoose: (optionId) => void handlePlanPermissionChoose(optionId),
          }}
        />
        </div>
        {conversationLinks.stripsFor(session)}
        <div className="composer-slot">
        <div className="composer-slot__notices">
        {queuedSends.length > 0 && (() => {
          const preview = queuedSends
            .map((q) => (q.composed.length > 36 ? `${q.composed.slice(0, 36)}…` : q.composed))
            .join(t("common.listSep"));
          const waitsForTurn = queuedSends.every((q) => q.waitForTurn === true);
          return (
            <div
              className="queued-strip"
              title={t(waitsForTurn ? "app.queuedWaitTitle" : "app.interjectTitle")}
            >
              <span className="queued-strip__badge">
                {t(waitsForTurn ? "app.queuedWaitCount" : "app.interjectCount", {
                  n: queuedSends.length,
                })}
              </span>
              <span className="queued-strip__text">{preview}</span>
              <button
                type="button"
                className="queued-strip__dismiss"
                title={t(waitsForTurn ? "app.cancelQueuedWait" : "app.cancelInterject")}
                onClick={() => {
                  pendingSendsRef.current.delete(session.id);
                  setQueuedStripTick((t) => t + 1);
                }}
              >
                {t("common.cancel")}
              </button>
            </div>
          );
        })()}
        {scheduledSends.length > 0 && (() => {
          const pad = (n: number) => String(n).padStart(2, "0");
          const fmt = (ms: number) => {
            const d = new Date(ms);
            return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
          };
          const preview = scheduledSends
            .map((item) => `${fmt(item.atMs)} ${item.composed.length > 28 ? `${item.composed.slice(0, 28)}…` : item.composed}`)
            .join(t("common.listSep"));
          return (
            <div className="queued-strip" title={t("app.scheduledTitle")}>
              <span className="queued-strip__badge">{t("app.scheduledCount", { n: scheduledSends.length })}</span>
              <span className="queued-strip__text">{preview}</span>
              <button
                type="button"
                className="queued-strip__dismiss"
                title={t("app.cancelSchedule")}
                onClick={() => {
                  scheduledSendsRef.current.delete(session.id);
                  setQueuedStripTick((t) => t + 1);
                }}
              >
                {t("common.cancel")}
              </button>
            </div>
          );
        })()}
        </div>
        <div
          className={
            hidesComposer
              ? "composer-slot__input is-hidden"
              : "composer-slot__input"
          }
          aria-hidden={hidesComposer}
        >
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
          contextUsed={sessionUsageById[session.id]?.contextUsed ?? null}
          contextSize={sessionUsageById[session.id]?.contextSize ?? null}
          getSessionInfo={() => {
            // The focused dialog reuses the live fold the usage state already
            // drives; another pane's dialog is folded on demand (popover open).
            const stats =
              session.id === displaySession.id
                ? sessionStats
                : foldSessionStats(events, session.id, { settled: true, agentId: session.agentId });
            const lines = sessionChangeLines(events, session.id);
            return { stats, changeAdd: lines?.add ?? null, changeDel: lines?.del ?? null };
          }}
          onRestartAgentSession={handleRestartAgentSession}
          autoFocus={
            composerAutoFocus &&
            session.id === currentSessionId &&
            !hidesComposer
          }
          isFocused={session.id === currentSessionId}
          onEmptyActivate={() => {
            if (session.id.startsWith("session-empty-") || !session.id) {
              setComposerAutoFocus(true);
              void handleCreateChatSession(session.agentId);
            }
          }}
          onProviderKeysChanged={handleProviderKeysChanged}
          onAgentBinaryUpdated={handleAgentBinaryUpdated}
          onAgentsReload={async () => {
            try {
              const next = await listAgents();
              if (next.length > 0) setAvailableAgents(next);
            } catch {
              /* ignore */
            }
          }}
          capabilities={caps}
          prefillText={prefill?.text ?? null}
          prefillToken={prefill?.token ?? 0}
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
          initialImageAttachments={composerImageAttachmentsBySession[session.id] ?? []}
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
          onSend={(text, droppedPaths, imageAttachments, opts, _sessionId, sendIntent) =>
            void handleSend(text, droppedPaths, imageAttachments, opts, session.id, sendIntent)
          }
          onScheduleSend={(atMs, text, droppedPaths, imageAttachments, opts) =>
            void handleScheduleSend(atMs, text, droppedPaths, imageAttachments, opts, session.id)
          }
          onActiveModelChange={session.id === currentSessionId ? setActiveModelId : undefined}
          sessionEvents={events}
          availableCommands={slashCommandsById[session.id] ?? null}
          onWarmAgent={() => warmAcp(session.id)}
          onEnsureAgentReady={async () => {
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
      </>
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
            setComposerPrefill({ sessionId: session.id, text: memoPrompt(picked, intent), token: Date.now() });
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
    <main className="app-shell">
      <div
        ref={workspaceGridRef}
        className={`workspace-grid${leftCollapsed || IS_DETACHED_WINDOW ? " is-left-collapsed" : ""}${rightCollapsed ? " is-right-collapsed" : ""}${IS_DETACHED_WINDOW ? " is-detached" : ""}${workspaceSplit && !(councilOpen && !IS_DETACHED_WINDOW) ? " is-split-lifted" : ""}`}
        style={
          {
            "--left-panel-width": `${leftWidth}px`,
            "--right-panel-width": `${style === "classic" ? rightWidth : Math.max(rightWidth, RIGHT_PANEL_MIN_SOFT)}px`,
          } as CSSProperties
        }
      >
        {/* Left sidebar: full height (spans both rows) */}
        <aside className={leftCollapsed || IS_DETACHED_WINDOW ? "left-rail is-collapsed" : "left-rail"} aria-label="Projects and sessions">
          {!IS_DETACHED_WINDOW && (
          <MemoProjectShelf
            agents={availableAgents}
            projects={shelfProjects}
            sessions={projectOnlySessions}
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
            onReorderProjects={handleReorderProjects}
            onRevealProject={shelfStable.onRevealProject}
            defaultFolderPath={defaultFolderPath}
            chatSessions={chatSessions}
            memoSessions={memoSessions}
            onChatSessionSelect={openChatSession}
            onNewChat={shelfStable.onNewChat}
            onOpenPalette={shelfStable.onOpenPalette}
            onExportSession={shelfStable.onExportSession}
            sessionPresentationSignals={shelfStable.sessionPresentationSignals}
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
          {!leftCollapsed && !IS_DETACHED_WINDOW && (
            <button
              type="button"
              className={resizingSide === "left" ? "panel-resizer panel-resizer--left is-dragging" : "panel-resizer panel-resizer--left"}
              aria-label="Resize projects panel"
              title="Drag to resize"
              onMouseDown={(event) => {
                event.preventDefault();
                setResizingSide("left");
              }}
            />
          )}
        </aside>

        <ToastStack />
        {conversationLinks.menuNode}
        {paletteOpen && (
          <CommandPalette
            sessions={projectOnlySessions.filter(
              (session) => session.presentation?.state !== "archived",
            )}
            chatSessions={[...chatSessions, ...memoSessions].filter(
              (session) => session.presentation?.state !== "archived",
            )}
            bodySearch={(query) =>
              transcriptSearch(
                query,
                [...projectOnlySessions, ...chatSessions, ...memoSessions].map((s) => ({
                  id: s.id,
                  label: s.label,
                })),
              )
            }
            onOpenBodyHit={handleOpenBodyHit}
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
            onSelectProject={(projectId) => {
              setCurrentProjectId(projectId);
              const nextSession = availableSessions.find((session) => session.projectId === projectId);
              if (nextSession) openSession(nextSession);
              else void createSessionForProject(projectId);
            }}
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
                  setRightCollapsed(false);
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
                  if (leftCollapsed) setLeftCollapsed(false);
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
                  setProjectError("");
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
                run: () => setLeftCollapsed((value) => !value),
              },
              {
                id: "toggle-right",
                label: rightCollapsed ? t("v2dialogs.expandRight") : t("v2dialogs.collapseRight"),
                group: "workspace",
                run: () => setRightCollapsed((value) => !value),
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
                label: "切换语言 / Switch language",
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
          hasSessions={availableSessions.length > 0 || chatSessions.length > 0 || memoSessions.length > 0}
          open={gettingStartedOpen}
          onClose={() => setGettingStartedOpen(false)}
          onCreateChat={() => void handleCreateChatSession()}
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
            openSessions={openSessions}
            session={displaySession}
            doneUnreadIds={doneUnreadIds}
            onTabSelect={tabStable.onTabSelect}
            onTabClose={tabStable.onTabClose}
            onCloseTabs={tabStable.onCloseTabs}
            onNewTab={tabStable.onNewTab}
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
          <WindowControls />
        </div>

        {/* Center workspace — hover edges to reveal sidebar toggle buttons */}
        <section
          className={`center-workspace${centerUsesSingleSurface ? " is-split" : ""}${mergeTargetActive ? " is-merge-target" : ""}`}
          aria-label="Active workspace"
          onMouseMove={handleCenterMove}
          onMouseLeave={handleCenterLeave}
        >
          {/* Absolute inside center: always inset from the seam, never overlaps the rail border */}
          {(leftCollapsed || leftEdgeHover) && (
            <button
              type="button"
              className={`floating-trigger floating-trigger--center-left${leftEdgeHover ? " is-visible" : ""}${leftCollapsed && doneUnreadIds.size > 0 ? " is-done" : ""}`}
              onClick={() => setLeftCollapsed(!leftCollapsed)}
              aria-label={leftCollapsed ? "Show projects and sessions" : "Hide projects and sessions"}
              title={
                leftCollapsed && doneUnreadIds.size > 0
                  ? t("app.doneUnreadHint")
                  : leftCollapsed
                    ? "Show projects and sessions"
                    : "Hide projects and sessions"
              }
            >
              {leftCollapsed ? <ChevronRight size={12} /> : <ChevronLeft size={12} />}
            </button>
          )}
          {(rightCollapsed || rightEdgeHover) && (
            <button
              type="button"
              className={`floating-trigger floating-trigger--center-right${rightEdgeHover ? " is-visible" : ""}`}
              onClick={() => setRightCollapsed(!rightCollapsed)}
              aria-label={rightCollapsed ? "Show information panel" : "Hide information panel"}
              title={rightCollapsed ? "Show information panel" : "Hide information panel"}
            >
              {rightCollapsed ? <ChevronLeft size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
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
          {...(previewScene() === "ref"
            ? {}
            : {
                sessionInfoEnvironment: railEnvironment({
                  projectName: currentProject?.name ?? null,
                  rootPath: currentProject?.rootPath ?? null,
                  isChat: displaySession.projectId === CHAT_PROJECT_ID,
                  branch: gitBranch,
                  changeCount: changedFiles.length,
                }),
              })}
          onOpenSessionProject={() => {
            if (currentProject?.rootPath) void revealInFileManager(currentProject.rootPath).catch(() => undefined);
          }}
          onOpenSessionChanges={() => openDiffTab()}
          onCommitAndPush={handleCommitAndPush}
          onOpenDiff={(path) => void handleOpenDiff(path)}
          seenImages={seenImages}
          seenImagesSupport={seenImageSupport}
          seenImagesNotSentText={
            seenImageSupport === "no"
              ? sessionCapabilities?.agentPromptImage === false
                ? t("seenImages.notSentAgent", { agent: currentAgent.label })
                : t("seenImages.notSentModel", { model: prettyModelTrigger(null, seenModelId) })
              : null
          }
          seenImagesTruncated={isHeadTruncated(displaySession.id)}
          onOpenSeenImage={setSeenViewerIndex}
          projectRoot={currentProject?.rootPath ?? null}
          handoff={lastHandoff}
          projectContext={projectContext}
          projectContextScanning={projectContextScanning}
          onRescanProjectContext={() => void refreshProjectContext(currentProjectId)}
          onReconnectAgent={() => void handleReconnectAgent()}
          reconnecting={reconnecting}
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
            pendingSendsRef.current.delete(sessionId);
            scheduledSendsRef.current.delete(sessionId);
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
              setSessionCapabilities(null);
            }
          }}
          onOpenStaffTask={openStaffTaskWorker}
          staffProjectName={staffProjectName}
          onReviewStaffTask={openStaffTaskWorker}
          onStopStaffTask={stopStaffTask}
          onResumeStaffTask={resumeStaffTask}
          onOpenStaffDeliverable={openStaffDeliverable}
          onSendStaffTask={sendStaffTask}
          resizeDragging={resizingSide === "right"}
          onResizeStart={() => setResizingSide("right")}
          backgroundTasks={nonAgentBackgroundTasks}
          agentTasks={currentAgentTasks}
          sessionLabels={sessionLabelsForBackground}
          onOpenBackgroundTask={handleOpenBackgroundTask}
          onKillBackgroundTerminal={handleKillBackgroundTerminal}
          onStopAgentDelegate={(taskId) => {
            void delegationCancelTask(taskId).catch(() => undefined);
          }}
        />
      </div>
      {/* Window-level: draw as soon as the prompt exists. Do not wait for pane focus. */}
      {permissionPrompt && (
        <PermissionDialog
          prompt={permissionPrompt}
          busy={permissionBusy}
          onChoose={(optionId) => void handlePermissionChoose(optionId)}
          // 不是当前对话在问（后台 worker / 别的标签）时标出处。
          sourceLabel={
            permissionPrompt.sessionId !== currentSessionId
              ? (availableSessions.find((session) => session.id === permissionPrompt.sessionId)?.label ??
                null)
              : null
          }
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
        <div className="project-dialog-backdrop" role="presentation">
          <div className="project-dialog" role="dialog" aria-modal="true" aria-labelledby="path-grant-title">
            <div className="project-dialog__header">
              <div>
                <strong id="path-grant-title">{t("app.pathGrantTitle")}</strong>
                <span>{t("app.pathGrantSubtitle")}</span>
              </div>
            </div>
            <ul className="path-grant__list">
              {pathGrantPrompt.paths.map((item) => (
                <li key={item.dir} title={item.path}>
                  <code>{item.dir}</code>
                  {!item.isDirectory && <span className="path-grant__from">from {item.path.split(/[\\/]/).pop()}</span>}
                </li>
              ))}
            </ul>
            <p className="path-grant__hint">
              {t("app.pathGrantHintA")}
              <strong>{t("app.pathGrantNoRelay")}</strong>
              {t("app.pathGrantHintB")}
            </p>
            <div className="project-dialog__actions">
              <button
                type="button"
                className="project-dialog__cancel"
                disabled={pathGrantBusy}
                onClick={cancelPathGrant}
              >
                {t("app.cancelSend")}
              </button>
              <button
                type="button"
                className="project-dialog__submit"
                disabled={pathGrantBusy}
                onClick={() => void resolvePathGrant()}
              >
                {pathGrantBusy ? t("app.authorizing") : t("app.authorizeAndSend")}
              </button>
            </div>
          </div>
        </div>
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
              <button className="project-dialog__close" type="button" title="Close" aria-label="Close" onClick={() => setDiffPreview(null)}>
                <X size={14} />
              </button>
            </div>
            <UnifiedDiffView className="diff-dialog__body" text={diffPreview.text} />
          </div>
        </div>
      )}
      {settingsSection && !IS_DETACHED_WINDOW && (
        <Suspense fallback={null}>
          <SettingsDialog
          section={settingsSection}
          onSectionChange={setSettingsSection}
          onClose={() => setSettingsSection(null)}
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
        </Suspense>
      )}
      {delegationRoutingOpen && (
        <Suspense fallback={null}>
          <DelegationRoutingDialog onClose={() => setDelegationRoutingOpen(false)} />
        </Suspense>
      )}
      {staffController.editor ? (
        <Suspense fallback={null}>
          <StaffHireDialog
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
            error={staffController.error}
            onClose={staffController.closeEditor}
            onSave={staffController.save}
          />
        </Suspense>
      ) : null}
      {projectDialogOpen && (
        <div className="project-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !projectAdding) setProjectDialogOpen(false); }}>
          <form className="project-dialog" role="dialog" aria-modal="true" aria-labelledby="project-dialog-title" onSubmit={(event) => { event.preventDefault(); void handleAddProject(); }}>
            <div className="project-dialog__header">
              <div>
                <strong id="project-dialog-title">{t("v2dialogs.addProject")}</strong>
              </div>
              <button className="project-dialog__close" type="button" title="Close" aria-label="Close" onClick={() => setProjectDialogOpen(false)} disabled={projectAdding}><X size={14} /></button>
            </div>
            <label className="project-dialog__field">
              <span>{t("v2dialogs.folder")}</span>
              <div className="project-dialog__path-row">
                <input
                  autoFocus
                  value={projectPath}
                  onChange={(event) => setProjectPath(event.target.value)}
                  placeholder="D:\\Projects\\MyProject"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="project-dialog__browse"
                  title="Browse…"
                  aria-label="Browse for folder"
                  disabled={projectAdding}
                  onClick={() => {
                    void (async () => {
                      const picked = await pickFolder();
                      if (picked) {
                        setProjectPath(picked);
                        setProjectError("");
                      }
                    })();
                  }}
                >
                  <FolderOpen size={13} strokeWidth={1.5} />
                  <span>{t("v2dialogs.browse")}</span>
                </button>
              </div>
            </label>
            <p className="project-dialog__helper">{t("v2dialogs.folderHelper")}</p>
            {projectError && <p className="project-dialog__error">{projectError}</p>}
            <div className="project-dialog__actions">
              <button type="button" className="project-dialog__cancel" onClick={() => setProjectDialogOpen(false)} disabled={projectAdding}>{t("common.cancel")}</button>
              <button type="submit" className="project-dialog__submit" disabled={projectAdding}>{projectAdding ? t("v2dialogs.adding") : t("v2dialogs.add")}</button>
            </div>
          </form>
        </div>
      )}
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
