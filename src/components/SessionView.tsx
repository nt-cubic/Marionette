import { BarChart3, Check, ChevronDown, ChevronUp, CircleX, Columns2, Copy, ExternalLink, FileText, Folder, FolderX, Globe, Inbox, Merge, MessageSquareQuote, Pencil, Pin, Plus, Rows2, Search, Split, Square, SquareArrowOutUpRight, UsersRound, X, FileDiff } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  compactGrokWaitDetail,
  isAssistantNotice,
  userMessageAnchorId,
} from "../lib/acpTranscript";
import { agentDisplayName, agentInkStyle } from "../lib/agentInk";
import { formatTokenCount } from "../lib/sessionStats";
import { findConversationMatches } from "../lib/conversationFind";
import {
  ACTIVITY_THRESHOLDS,
  activityHealth,
  formatAgo,
  isSubagentTool,
  isSubagentWaitTool,
  isToolInProgress,
  stallBannerCopy,
} from "../lib/activityHealth";
import { isLiveSubagentEvent, sessionProcessAlive } from "../lib/liveSubagents";
import { codexGoalControl, delegationRollbackTask, getFileDiff, type ChiefTask } from "../lib/api";
import { goalStatusLabel, type CodexGoalSnapshot } from "../lib/acpMeta";
import { detectForceWebSearchInText, stripForceWebSearchPrefix } from "../lib/forceWebSearch";
import { collectToolImageSrcs, fileNameFromPath } from "../lib/imageAttachments";
import { cleanAssistantText } from "../lib/markdownText";
import { resolveToolCallBody } from "../lib/acpTranscript";
import { type ForkAnchor } from "../lib/sessionFork";
import { newQuotePinId, type QuotePin } from "../lib/quoteComment";
import { buildMessagePresentation } from "../lib/messagePresentation";
import { buildTurnDeliveries, type TurnDeliveryUnit } from "../lib/turnDelivery";
import { modeTone } from "../lib/modeTone";
import { delegateModelCaption, modelRouteLabel } from "../lib/modelLabel";
import { useModelLibrary, type ModelSource } from "../lib/modelLibrary";
import {
  isStaffChatSession,
  isStaffDialogueEvent,
  selectStaffChatEvents,
  staffChatAwaitingReply,
  staffChatIdentity,
  staffMonogram,
  type StaffChatEvent,
  type StaffChatIdentity,
} from "../lib/staffChat";
import { mergeStaffTaskUnits, type StaffTaskUnit } from "../lib/staffWorkbench";
import { StaffChatStarter, StaffTaskCard, type StaffChatWork } from "./staff/StaffTaskCard";
import { diffTargetPath, isImagePath, isWorkspaceDiffPath, splitToolBody } from "../lib/toolBody";
import {
  activityRunStartedMs,
  activityRunUntilMs,
  activityTimeline,
  classifyToolCall,
  clusterActivityRuns,
  extractDiffStats,
  formatStepDuration,
  groupConsecutiveByKind,
  summarizeActivity,
  tailActivityFoldKey,
  summarizeKindGroup,
  toolKindVerb,
  toolMainText,
  type ActivityClusterUnit,
} from "../lib/turnActivity";
import {
  applyScrollSnap,
  applyTranscriptStickOnScroll,
  applyTranscriptStickOnWheelUp,
  captureScrollAnchor,
  captureScrollSnap,
  distanceFromTranscriptBottom,
  isOwnScrollEvent,
  readerMovedUpUnreported,
  followReserve,
  followRoomLimit,
  TRANSCRIPT_RESTICK_PX,
  readTranscriptScrollSnap,
  rememberTranscriptScrollSnap,
  resolveScrollAnchorTop,
  stepFollow,
  type FollowState,
  type TranscriptAnchorRect,
  type TranscriptScrollAnchor,
} from "../lib/transcriptScroll";
import { READING_CLASS } from "../lib/useVirtualWindow";
import { VirtualRows, type VirtualRow, type VirtualRowsHandle } from "./VirtualRows";
import { useLatestCallback } from "../lib/useLatestCallback";
import { isSelectionDrag } from "../lib/selectionGesture";
import { observeSubagent, type SubagentObservationState } from "../lib/subagentObservation";
import { isCursorOverWindow, setMergeHighlight } from "../lib/detachedWindow";
import { useLocale, useT } from "../lib/i18n";
import { useSoftStyle } from "./soft/softIcons";
import { TabMenu, type OpenBesideEdge, type TabMenuItem } from "./SplitBesideMenu";
import type { DropEdge } from "../lib/splitWorkspace";
import type { AgentConfig, Project, Session, SessionEvent, SessionStatus } from "../lib/types";
import { documentSurfaceTabId } from "../lib/workspaceSurface";
import { MEMO_TAB_ID } from "../lib/splitWorkspace";
import { closeOthersIds, groupMenuRows, tabMenuRows } from "../lib/tabMenu";
import {
  groupForTab,
  groupTabs,
  nextAutoCollapseKey,
  withoutActiveGroup,
  type TabGroup,
  type TabLookupEntry,
} from "../lib/tabGroups";
import { ActivityKindGroup, ActivityPanel, ActivityTimeline, LiveActivityTimeline, LiveThoughtPreview, LiveTrace } from "./ActivityPanel";
import { StreamPromptCard, type StreamPromptHandlers } from "./StreamPromptCard";
import { ClippedBody } from "./ClippedBody";
import { ExpandableBody } from "./ExpandableBody";
import { JsonTree, splitJsonTail } from "./JsonTree";
import { LinkCwdContext, LinkedText } from "./LinkedText";
import { MarkdownBody, MarkdownImageCwdContext, PreviewImage } from "./MarkdownBody";
import { PacedMarkdown } from "./PacedMarkdown";
import { WebReplyBody } from "./WebReplyBody";
import { MessageOutline } from "./MessageOutline";
import { MessageTimestamp } from "./MessageTimestamp";
import { ToolImageStrip } from "./ToolImageStrip";
import { findSeenEventIndex, type SeenImageRef } from "../lib/seenImages";
import { prefersReducedMotion } from "../lib/reducedMotion";
import { isRevealSettled } from "../lib/revealCatchUp";
import { showToast } from "../lib/toast";
import { ToolImageThumbs } from "./ToolImageThumbs";
import { TurnDeliveryCard } from "./TurnDeliveryCard";
import { UnifiedDiffView } from "./UnifiedDiffView";
import { UserImageCard } from "./UserImageCard";
import { SubagentObservationCard } from "./SubagentObservationCard";

function subagentCardLabels(t: ReturnType<typeof useT>) {
  return {
    states: {
      starting: t("session.subagentStateStarting"),
      running: t("session.subagentStateRunning"),
      waiting_user: t("session.subagentStateWaitingUser"),
      completed: t("session.subagentStateCompleted"),
      failed: t("session.subagentStateFailed"),
      cancelled: t("session.subagentStateCancelled"),
    } as Record<SubagentObservationState, string>,
    steps: (count: number) => t("session.subagentSteps", { count }),
    tools: (count: number) => t("session.subagentToolCalls", { count }),
    duration: (ms: number) =>
      ms < 60_000
        ? t("session.durationSeconds", { n: Math.round(ms / 1000) })
        : t("session.durationMinutesSeconds", {
            n: Math.floor(ms / 60_000),
            m: Math.round((ms % 60_000) / 1000),
          }),
    noActionYet: t("session.subagentNoAction"),
    emptySummary: t("session.subagentNoSummary"),
    waitingHint: t("session.subagentWaitingHint"),
    openWorker: t("session.subtaskOpen"),
  };
}


export type UserMessageAnchor = {
  messageId?: string;
  createdAt: string;
  text: string;
};

export type { ForkAnchor };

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

/** Drag a tab far enough / off the strip → ghost chip; full window on release. */
/** Tab-group order after a header drag (group keys, left to right). */
const TAB_GROUP_ORDER_KEY = "marionette-tab-group-order";
const TAB_DETACH_SLOP_PX = 28;
const TAB_DRAG_ARM_PX = 10;
/** Ghost chip sits slightly above/left of the cursor (label grab feel). */
const GHOST_OFFSET_X = 28;
const GHOST_OFFSET_Y = 14;

type TearGhost = {
  /** Tab id (session id or surface tab id) — drives the is-tear-source dim. */
  sourceId: string;
  label: string;
  x: number;
  y: number;
};

function pointerOutsideTabStrip(
  clientX: number,
  clientY: number,
  strip: DOMRect | undefined
): boolean {
  if (!strip) return true;
  const outsideStrip =
    clientY < strip.top - TAB_DETACH_SLOP_PX ||
    clientY > strip.bottom + TAB_DETACH_SLOP_PX ||
    clientX < strip.left - 40 ||
    clientX > strip.right + 40;
  const outsideWindow =
    clientX < 0 ||
    clientY < 0 ||
    clientX > window.innerWidth ||
    clientY > window.innerHeight;
  return outsideStrip || outsideWindow;
}

/** One built-in browser page rendered as a first-class pane tab. */
export type BrowserPageTab = {
  /** Split-tree tab id: `browser:<pageId>`. */
  tabId: string;
  pageId: string;
  title: string;
  /** Extra tooltip detail (URL, owner session). */
  titleHint?: string;
  status: "idle" | "running" | "waiting_user" | "failed";
  grant: "none" | "read" | "control";
  pinned: boolean;
  openedByAgent: boolean;
  lastActiveAtMs: number;
  active: boolean;
  onSelect: () => void;
  onClose: () => void;
};

/** Tabs-only for the shared workspace-titlebar (rendered by App.tsx). */
export function SessionTabs({
  openSessions,
  session,
  doneUnreadIds,
  onTabSelect,
  onTabClose,
  onCloseTabs,
  onNewTab,
  onRenameSession,
  onTabPopOut,
  onTabMergeBack,
  mergeDropActive = false,
  /** Detached window: single dialog, no new-tab / pop-out chrome. */
  detachedMode = false,
  onTabDragPreview,
  onTabDragEnd,
  ghostHint,
  onOpenBeside,
  titlebarDragRegion = false,
  memoTab,
  councilTab,
  usageTab,
  diffTab,
  docTabs,
  browserPages,
  onSurfaceTabDragPreview,
  onSurfaceTabDragEnd,
  onSurfaceTabPopOut,
  projects,
  collapsedGroups,
  onCollapsedGroupsChange,
}: {
  openSessions: Session[];
  session: Session;
  /** Dialogs that finished a turn while this window was looking elsewhere. */
  doneUnreadIds?: ReadonlySet<string>;
  onTabSelect: (session: Session) => void;
  onTabClose: (sessionId: string) => void;
  /**
   * Close a set of strip tabs in one commit (tab / group menu). Session tabs
   * join the Ctrl+Shift+T history; a document with unsaved changes keeps its
   * page and raises the usual confirm instead.
   */
  onCloseTabs?: (tabIds: readonly string[]) => void;
  onNewTab: () => void;
  onRenameSession?: (sessionId: string, label: string) => void;
  /**
   * Open a detached dialog window and drop the tab from the main bar.
   * - `viaDrag: false` (default): ↗ click.
   * - `viaDrag: true`: ghost tear-off just finished — open at cursor.
   */
  onTabPopOut?: (session: Session, viaDrag?: boolean) => void | Promise<void>;
  /**
   * Detached window: hand the dialog back to the main window.
   * - `viaDrag: false` (default): ⇥ merge button.
   * - `viaDrag: true`: tab dragged over the main window and released.
   */
  onTabMergeBack?: (session: Session, viaDrag?: boolean) => void | Promise<void>;
  /** Main window: a detached tab drag is hovering the strip (drop glow). */
  mergeDropActive?: boolean;
  detachedMode?: boolean;
  /**
   * Armed tab drag is moving. Parent hit-tests and paints a drop overlay.
   * Not used in detachedMode.
   */
  onTabDragPreview?: (session: Session, clientX: number, clientY: number) => void;
  /**
   * Armed tab drag ended. `cancelled` covers Esc, pointercancel, and the
   * parent treating the drop as a no-op. Parent hit-tests on pointerup and
   * only then splits / inserts / tears off.
   */
  onTabDragEnd?: (
    session: Session,
    clientX: number,
    clientY: number,
    cancelled: boolean,
  ) => void;
  /** Hint under the ghost chip (split / insert / detach / cancel). */
  ghostHint?: string;
  /** Split this tab to the right or below its pane. Hidden in detachedMode. */
  onOpenBeside?: (session: Session, edge: DropEdge) => void;
  /** Titlebar mount: empty strip area drags the window (data-tauri-drag-region). */
  titlebarDragRegion?: boolean;
  /** Memo Box pseudo-tab. It can move between panes or pop out. */
  memoTab?: {
    active: boolean;
    count: number;
    onSelect: () => void;
    onClose: () => void;
  };
  /**
   * 圆桌 pseudo-tab: same strip semantics as 收纳盒. No badge.
   */
  councilTab?: {
    active: boolean;
    onSelect: () => void;
    onClose: () => void;
  };
  /**
   * Token 用量 pseudo-tab: same strip semantics as 圆桌 (a page, not a
   * session — no drag/tear-off/split). No badge.
   */
  usageTab?: {
    active: boolean;
    onSelect: () => void;
    onClose: () => void;
  };
  /** 「改动」pseudo-tab (changed files + diff), same strip semantics as 用量. */
  diffTab?: {
    active: boolean;
    count: number;
    onSelect: () => void;
    onClose: () => void;
  };
  /** Document pseudo-tabs shown after Memo Box in strip order. */
  docTabs?: {
    path: string;
    title: string;
    /** Full path for the tooltip. */
    titleHint?: string;
    active: boolean;
    onSelect: () => void;
    onClose: () => void;
  }[];
  /**
   * Built-in browser pages (2026-12-08): one first-class tab per page, shown
   * inside the fixed 浏览器 group. Absent = no browser tab in this pane.
   */
  browserPages?: BrowserPageTab[];
  /**
   * Surface tab drag (2026-11-18): memo / document:<path> / browser tabs
   * live in the split tree and drag exactly like session tabs. Absent = the
   * pseudo-tabs keep plain click semantics (detached windows never pass it).
   */
  onSurfaceTabDragPreview?: (tabId: string, clientX: number, clientY: number) => void;
  onSurfaceTabDragEnd?: (tabId: string, clientX: number, clientY: number, cancelled: boolean) => void;
  /** Open a surface tab (for example the memo box) in its own window. */
  onSurfaceTabPopOut?: (tabId: string) => void | Promise<void>;
  /** Projects used to group tabs by owner (PL4). Absent = no grouping. */
  projects?: Project[];
  /** Folded project-group keys for this pane (persisted on the pane). */
  collapsedGroups?: string[];
  onCollapsedGroupsChange?: (keys: string[]) => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const t = useT();
  const softTabs = useSoftStyle();
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  /** Lightweight floating chip while tearing off (no WebView yet). */
  const [ghost, setGhost] = useState<TearGhost | null>(null);
  const ghostRef = useRef<TearGhost | null>(null);
  ghostRef.current = ghost;
  /** Detached drag is currently over the main window → merge affordance. */
  const [mergeHover, setMergeHover] = useState(false);
  const mergeHoverRef = useRef(false);
  /** Floating strip menu: one tab's rows or a group's rows, built on open. */
  const [stripMenu, setStripMenu] = useState<{
    x: number;
    y: number;
    items: TabMenuItem[];
  } | null>(null);
  const tabDragRef = useRef<{
    session: Session;
    pointerId: number;
    startX: number;
    startY: number;
    armed: boolean;
  } | null>(null);
  const mergePollRef = useRef<{ last: number; inFlight: boolean }>({
    last: 0,
    inFlight: false,
  });
  const mergeHighlightSentRef = useRef(false);

  /** Survivor width frozen while the pointer stays on the strip (next × under the cursor). */
  const [frozenTabWidth, setFrozenTabWidth] = useState<number | null>(null);
  const frozenTabWidthRef = useRef<number | null>(null);
  frozenTabWidthRef.current = frozenTabWidth;
  const tabMetaRef = useRef<Map<string, { width: number; label: string }>>(new Map());
  const prevIdsRef = useRef<string[]>([]);

  // A removed tab leaves a hole of the same width: freeze survivors so they
  // cannot grow into it until the pointer leaves the strip (Chrome-style).
  useLayoutEffect(() => {
    const currentIds = openSessions.map((s) => s.id);
    const prevIds = prevIdsRef.current;
    const removed = prevIds.filter((id) => !currentIds.includes(id));
    const widthOf = (id: string) => tabMetaRef.current.get(id)?.width;

    if (removed.length > 0) {
      const fallbackWidth =
        currentIds.map(widthOf).find((w) => typeof w === "number" && w > 0) ??
        removed.map(widthOf).find((w) => typeof w === "number" && w > 0) ??
        undefined;
      setFrozenTabWidth((current) => current ?? fallbackWidth ?? null);
    }

    prevIdsRef.current = currentIds;

    // The frame that just lost a tab still has unfrozen flex layout; measuring
    // it would bake the grown width in and the next × would miss the cursor.
    if (removed.length > 0 || frozenTabWidth != null) return;

    const listEl = tablistRef.current;
    if (!listEl) return;
    listEl.querySelectorAll<HTMLElement>("[data-tab-id]").forEach((el) => {
      const tabId = el.dataset.tabId;
      if (!tabId) return;
      const s = openSessions.find((item) => item.id === tabId);
      if (!s) return;
      tabMetaRef.current.set(s.id, {
        width: el.getBoundingClientRect().width,
        label: s.label,
      });
    });
  }, [openSessions, frozenTabWidth]);

  useEffect(() => {
    if (!renamingId) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renamingId]);

  const commitRename = () => {
    if (!renamingId || !onRenameSession) {
      setRenamingId(null);
      return;
    }
    onRenameSession(renamingId, renameDraft.trim() || "New session");
    setRenamingId(null);
  };

  const clearTabDragUi = useCallback(() => {
    setDraggingTabId(null);
    setGhost(null);
    ghostRef.current = null;
    mergeHoverRef.current = false;
    setMergeHover(false);
    if (mergeHighlightSentRef.current) {
      mergeHighlightSentRef.current = false;
      void setMergeHighlight(false);
    }
    document.body.classList.remove("is-tab-detaching");
  }, [setDraggingTabId, setGhost, setMergeHighlight]);

  /** Throttled check: is the pointer over the main window (merge drop target)? */
  const pollMergeTarget = useCallback(() => {
    const poll = mergePollRef.current;
    const now = Date.now();
    if (poll.inFlight || now - poll.last < 100) return;
    poll.inFlight = true;
    poll.last = now;
    void isCursorOverWindow("main")
      .then((over) => {
        // Drag may have ended while the poll was in flight — drop stale result.
        if (!tabDragRef.current) return;
        if (over === mergeHoverRef.current) return;
        mergeHoverRef.current = over;
        setMergeHover(over);
        mergeHighlightSentRef.current = over;
        void setMergeHighlight(over);
      })
      .finally(() => {
        poll.inFlight = false;
      });
  }, [setMergeHover, setMergeHighlight]);

  const placeGhost = useCallback((sourceId: string, label: string, clientX: number, clientY: number) => {
    const next: TearGhost = {
      sourceId,
      label,
      x: clientX - GHOST_OFFSET_X,
      y: clientY - GHOST_OFFSET_Y,
    };
    ghostRef.current = next;
    setGhost(next);
  }, [setGhost]);

  const onTabPointerDown = useCallback((openSession: Session, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (renamingId || event.button !== 0) return;
    if (detachedMode) {
      if (!onTabMergeBack) return;
    } else if (!onTabPopOut && !onTabDragEnd) {
      return;
    }
    tabDragRef.current = {
      session: openSession,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      armed: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* optional */
    }
  }, [renamingId, detachedMode, onTabMergeBack, onTabPopOut, onTabDragEnd]);

  const onTabPointerMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = tabDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const dist = Math.hypot(dx, dy);
    if (!drag.armed) {
      if (dist < TAB_DRAG_ARM_PX) return;
      drag.armed = true;
      setDraggingTabId(drag.session.id);
      document.body.classList.add("is-tab-detaching");
    }

    const strip = tablistRef.current?.getBoundingClientRect();
    const outside = pointerOutsideTabStrip(event.clientX, event.clientY, strip);

    if (onTabDragPreview && !onTabMergeBack) {
      // Split-workspace: ghost follows the pointer once armed, even inside the window.
      placeGhost(drag.session.id, drag.session.label, event.clientX, event.clientY);
      onTabDragPreview(drag.session, event.clientX, event.clientY);
      return;
    }

    if (outside) {
      // Ghost only — real WebView (or merge) waits for mouse-up.
      placeGhost(drag.session.id, drag.session.label, event.clientX, event.clientY);
      if (onTabMergeBack) pollMergeTarget();
    } else if (ghostRef.current) {
      // Brought back over the strip → cancel tear-off preview.
      setGhost(null);
      ghostRef.current = null;
      mergeHoverRef.current = false;
      setMergeHover(false);
      if (mergeHighlightSentRef.current) {
        mergeHighlightSentRef.current = false;
        void setMergeHighlight(false);
      }
    }
  }, [onTabDragPreview, onTabMergeBack, placeGhost, pollMergeTarget, setDraggingTabId, setGhost, setMergeHover, setMergeHighlight]);

  const onTabPointerUp = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = tabDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }

    const wasArmed = drag.armed;
    const target = drag.session;
    const liveGhost = ghostRef.current;
    const wasOverMain = mergeHoverRef.current;
    const clientX = event.clientX;
    const clientY = event.clientY;
    tabDragRef.current = null;
    clearTabDragUi();

    if (onTabMergeBack) {
      if (liveGhost && wasOverMain) void onTabMergeBack(target, true);
      else if (!wasArmed) onTabSelect(target);
      return;
    }

    if (onTabDragEnd && wasArmed) {
      onTabDragEnd(target, clientX, clientY, false);
      return;
    }

    if (liveGhost) {
      void onTabPopOut?.(target, true);
      return;
    }

    // Pure click (no drag) → select.
    if (!wasArmed) onTabSelect(target);
  }, [clearTabDragUi, onTabDragEnd, onTabMergeBack, onTabPopOut, onTabSelect]);

  const onTabPointerCancel = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = tabDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const target = drag.session;
    const wasArmed = drag.armed;
    tabDragRef.current = null;
    clearTabDragUi();
    if (wasArmed) onTabDragEnd?.(target, event.clientX, event.clientY, true);
  }, [clearTabDragUi, onTabDragEnd]);

  // Surface tabs (memo / document / browser): same arm/ghost/commit shape as
  // session tabs, but the payload is a split-tree tab id, never a Session.
  const surfaceDragRef = useRef<{
    tabId: string;
    label: string;
    pointerId: number;
    startX: number;
    startY: number;
    armed: boolean;
    onSelect: () => void;
  } | null>(null);

  const onSurfaceTabPointerDown = useCallback(
    (tabId: string, label: string, onSelect: () => void, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || detachedMode) return;
      if (!onSurfaceTabDragEnd) return;
      surfaceDragRef.current = {
        tabId,
        label,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        armed: false,
        onSelect,
      };
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* optional */
      }
    },
    [detachedMode, onSurfaceTabDragEnd],
  );

  const onSurfaceTabPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = surfaceDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (!drag.armed) {
        if (dist < TAB_DRAG_ARM_PX) return;
        drag.armed = true;
        setDraggingTabId(drag.tabId);
        document.body.classList.add("is-tab-detaching");
      }
      placeGhost(drag.tabId, drag.label, event.clientX, event.clientY);
      onSurfaceTabDragPreview?.(drag.tabId, event.clientX, event.clientY);
    },
    [onSurfaceTabDragPreview, placeGhost, setDraggingTabId],
  );

  const onSurfaceTabPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = surfaceDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      const wasArmed = drag.armed;
      const { tabId, onSelect } = drag;
      surfaceDragRef.current = null;
      clearTabDragUi();
      if (wasArmed) {
        onSurfaceTabDragEnd?.(tabId, event.clientX, event.clientY, false);
        return;
      }
      // Pure click → the pseudo-tab's own select.
      onSelect();
    },
    [clearTabDragUi, onSurfaceTabDragEnd],
  );

  const onSurfaceTabPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = surfaceDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      surfaceDragRef.current = null;
      clearTabDragUi();
      onSurfaceTabDragEnd?.(drag.tabId, event.clientX, event.clientY, true);
    },
    [clearTabDragUi, onSurfaceTabDragEnd],
  );

  useEffect(() => {
    if (!draggingTabId || detachedMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const drag = tabDragRef.current;
      if (!drag?.armed) {
        const surface = surfaceDragRef.current;
        if (surface?.armed) {
          event.preventDefault();
          event.stopImmediatePropagation();
          const tabId = surface.tabId;
          surfaceDragRef.current = null;
          clearTabDragUi();
          onSurfaceTabDragEnd?.(tabId, 0, 0, true);
        }
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = drag.session;
      tabDragRef.current = null;
      clearTabDragUi();
      onTabDragEnd?.(target, 0, 0, true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [draggingTabId, detachedMode, onTabDragEnd, onSurfaceTabDragEnd, clearTabDragUi]);

  const releaseCloseFreeze = useCallback(() => {
    if (frozenTabWidthRef.current == null) return;
    setFrozenTabWidth(null);
  }, [setFrozenTabWidth]);

  const tabClassById = useMemo(() => {
    const map = new Map<string, string>();
    // 任一伪标签（收纳盒 / 圆桌 / 用量 / 文档 / 浏览器）占用中栏时，对话标签
    // 全部退成未选中——current session id 仍记着，点回去即切回；两边同时
    // is-active 会看起来像两个当前页。
    const extraOwnsStrip = Boolean(
      memoTab?.active ||
        councilTab?.active ||
        usageTab?.active ||
        diffTab?.active ||
        (browserPages ?? []).some((tab) => tab.active) ||
        (docTabs ?? []).some((tab) => tab.active),
    );
    for (const openSession of openSessions) {
      map.set(
        openSession.id,
        [
          "editor-tab",
          `is-${openSession.status}`,
          openSession.id === session.id && !extraOwnsStrip ? "is-active" : "",
          draggingTabId === openSession.id ? "is-dragging-out" : "",
          ghost?.sourceId === openSession.id ? "is-tear-source" : "",
          doneUnreadIds?.has(openSession.id) ? "is-done" : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    }
    return map;
  }, [
    openSessions,
    session.id,
    draggingTabId,
    ghost,
    doneUnreadIds,
    memoTab?.active,
    councilTab?.active,
    usageTab?.active,
    diffTab?.active,
    browserPages,
    docTabs,
  ]);

  const documentTabs = docTabs ?? [];
  const pageTabs = browserPages ?? [];
  const groupingEnabled =
    !detachedMode && ((projects?.length ?? 0) > 0 || pageTabs.length > 0);
  const [localCollapsed, setLocalCollapsed] = useState<string[]>(collapsedGroups ?? []);
  // Group order only changes when the user drags a group header (browser-style).
  const [groupOrder, setGroupOrder] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(TAB_GROUP_ORDER_KEY) ?? "[]");
      return Array.isArray(raw) ? raw.filter((key): key is string => typeof key === "string") : [];
    } catch {
      return [];
    }
  });
  const [groupDrag, setGroupDrag] = useState<{ key: string; dx: number } | null>(null);
  const groupDragMovedRef = useRef(false);
  const collapsedKey = (collapsedGroups ?? []).join("|");

  const surfaceTabIds = [
    ...(memoTab ? ["memo"] : []),
    ...(councilTab ? ["council"] : []),
    ...(usageTab ? ["usage"] : []),
    ...(diffTab ? ["diff"] : []),
  ];
  const docTabIds = documentTabs.map((tab) => documentSurfaceTabId(tab.path));
  const pageTabIds = pageTabs.map((tab) => tab.tabId);
  const stripTabIds = [
    ...openSessions.map((item) => item.id),
    ...docTabIds,
    ...pageTabIds,
    ...surfaceTabIds,
  ];
  const sessionById = new Map(openSessions.map((item) => [item.id, item]));
  const docByTabId = new Map(
    documentTabs.map((tab) => [documentSurfaceTabId(tab.path), tab]),
  );
  const pageByTabId = new Map(pageTabs.map((tab) => [tab.tabId, tab]));
  const lookupTab = (tabId: string): TabLookupEntry | undefined => {
    const sessionTab = sessionById.get(tabId);
    if (sessionTab) {
      return {
        kind: "session",
        projectId: sessionTab.projectId,
        lastActiveAt: sessionTab.lastActiveAt,
        label: sessionTab.label,
      };
    }
    const docTab = docByTabId.get(tabId);
    if (docTab) return { kind: "document", path: docTab.path, label: docTab.title };
    const pageTab = pageByTabId.get(tabId);
    if (pageTab) {
      return {
        kind: "browser",
        lastActiveAt: pageTab.lastActiveAtMs,
        label: pageTab.title,
      };
    }
    if (surfaceTabIds.includes(tabId)) return { kind: "surface" };
    return undefined;
  };
  const activePageTab = pageTabs.find((tab) => tab.active);
  const activeStripTabId =
    memoTab?.active
      ? "memo"
      : councilTab?.active
        ? "council"
        : usageTab?.active
          ? "usage"
          : diffTab?.active
            ? "diff"
            : documentTabs.find((tab) => tab.active)
              ? documentSurfaceTabId(documentTabs.find((tab) => tab.active)!.path)
              : activePageTab
                ? activePageTab.tabId
                : session.id;
  const groups = groupingEnabled
    ? groupTabs(stripTabIds, lookupTab, {
        activeTabId: activeStripTabId,
        groupOrder,
        projects,
        chatLabel: t("session.tabGroupChat"),
        otherLabel: t("session.tabGroupOther"),
        browserLabel: t("browser.tabTitle"),
        groupProjects: (projects?.length ?? 0) > 0,
      })
    : [];
  /**
   * Fold set that is actually drawn: the active tab's group is always open.
   *
   * This is derived at render, never written back. Writing it (the 2026-12-14
   * attempt) meant every tab switch unfolded one group and the overflow policy
   * folded another, so the strip re-laid itself out under the pointer on every
   * click and read as constant flicker. A folded group the pane still records
   * simply pops shut again once the active tab leaves it.
   */
  const effectiveCollapsed = groupingEnabled
    ? withoutActiveGroup(localCollapsed, groups, activeStripTabId)
    : localCollapsed;
  const collapsedSet = new Set(effectiveCollapsed);
  const lastTabByGroupRef = useRef(new Map<string, string>());
  useEffect(() => {
    if (!activeStripTabId) return;
    const activeGroup = groupForTab(groups, activeStripTabId);
    if (activeGroup) lastTabByGroupRef.current.set(activeGroup.key, activeStripTabId);
  }, [activeStripTabId, groups]);

  // Keep the selected tab reachable after switching surfaces or folding a
  // group. Overflow stays on the strip; groups themselves never overlap.
  useLayoutEffect(() => {
    const list = tablistRef.current;
    if (!list || !activeStripTabId) return;
    const target = list.querySelector<HTMLElement>(
      `[data-tab-id="${CSS.escape(activeStripTabId)}"]`,
    );
    if (!target) return;
    const keepVisible = () => {
      const listRect = list.getBoundingClientRect();
      if (listRect.width <= 0) return;
      const targetRect = target.getBoundingClientRect();
      // Clear of the 20px edge fade.
      const padding = 22;
      const leftEdge = listRect.left + padding;
      const rightEdge = listRect.right - padding;
      if (targetRect.left < leftEdge) {
        list.scrollLeft -= leftEdge - targetRect.left;
      } else if (targetRect.right > rightEdge) {
        list.scrollLeft += targetRect.right - rightEdge;
      }
    };
    // A row that still scrolls at every tab's minimum fades at the cut edge,
    // so a half tab reads as "more this way", not as a broken one.
    const markEdges = () => {
      list.toggleAttribute("data-cut-left", list.scrollLeft > 1);
      list.toggleAttribute(
        "data-cut-right",
        list.scrollLeft + list.clientWidth < list.scrollWidth - 1,
      );
    };
    const sync = () => {
      keepVisible();
      markEdges();
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(list);
    observer.observe(target);
    list.addEventListener("scroll", markEdges, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", markEdges);
    };
  }, [activeStripTabId, collapsedKey, stripTabIds.length]);

  const updateCollapsed = (next: string[]) => {
    setLocalCollapsed(next);
    onCollapsedGroupsChange?.(next);
  };

  /**
   * The pane's fold list is the truth; the local copy exists only so a click
   * paints before the parent echoes it. Adoption never writes back — a write
   * inside adoption is a second writer, and two writers chasing each other is
   * exactly what made the strip chatter (2026-12-14). Adopting an empty list
   * is right too: the single-leaf tree is rebuilt from the flat tab list when
   * that list changes, and the pane is the one that knows.
   */
  useEffect(() => {
    if (collapsedKey === localCollapsed.join("|")) return;
    setLocalCollapsed(collapsedGroups ?? []);
  }, [collapsedKey]);

  /**
   * Overflow policy: fold the least recently used group that is neither the
   * active one nor a surface group, one per pass, until the row fits.
   *
   * The strip must not move under the pointer just because the user picked a
   * tab (the 2026-12-14 flicker), so the commit that switched tabs never folds
   * and nothing folds while the pointer is on the strip. It waits: the pointer
   * leaving, and the strip changing width, each ask for another pass.
   */
  const autoFoldActiveRef = useRef<string | null | undefined>(activeStripTabId);
  const [foldPass, askFoldPass] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const list = tablistRef.current;
    if (!list) return;
    let width = list.clientWidth;
    const observer = new ResizeObserver(() => {
      if (list.clientWidth === width) return;
      width = list.clientWidth;
      askFoldPass();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!groupingEnabled) return;
    const activeChanged = autoFoldActiveRef.current !== activeStripTabId;
    autoFoldActiveRef.current = activeStripTabId;
    if (activeChanged) askFoldPass();
    if (activeChanged) return;
    // Wait for any pending external adoption (restore / a rebuilt leaf):
    // folding on the stale list overwrites what that write carries.
    if (collapsedKey !== localCollapsed.join("|")) return;
    const listEl = tablistRef.current;
    if (!listEl || listEl.clientWidth <= 0 || listEl.matches(":hover")) return;
    // The effect re-runs after each fold, so groups fold one at a time, least
    // recently used first, only until the row fits. Soft tabs have a floor, so
    // a row over its width is real overflow; Classic squeezes on, so it
    // estimates.
    let estimate = 0;
    for (const group of groups) {
      const headless = group.kind === "surface" || group.kind === "flat";
      if (!headless) estimate += 92;
      if (headless || !collapsedSet.has(group.key)) {
        estimate += group.tabIds.length * 104;
      }
    }
    const overflowing = softTabs
      ? listEl.scrollWidth > listEl.clientWidth + 1
      : estimate > listEl.clientWidth;
    if (!overflowing) return;
    const key = nextAutoCollapseKey(groups, activeStripTabId, collapsedSet);
    if (!key) return;
    updateCollapsed([...localCollapsed, key]);
  }, [groupingEnabled, groups, activeStripTabId, localCollapsed, softTabs, collapsedKey, foldPass]);

  const selectStripTab = (tabId: string) => {
    const sessionTab = sessionById.get(tabId);
    if (sessionTab) {
      onTabSelect(sessionTab);
      return;
    }
    const docTab = docByTabId.get(tabId);
    if (docTab) {
      docTab.onSelect();
      return;
    }
    const pageTab = pageByTabId.get(tabId);
    if (pageTab) {
      pageTab.onSelect();
      return;
    }
    if (tabId === "memo") memoTab?.onSelect();
    else if (tabId === "council") councilTab?.onSelect();
    else if (tabId === "usage") usageTab?.onSelect();
    else if (tabId === "diff") diffTab?.onSelect();
  };

  /** Drag a group header sideways to move the whole group; a plain click
   *  (under 4px of travel) still folds / unfolds it. */
  const startGroupDrag = (event: ReactPointerEvent<HTMLButtonElement>, group: TabGroup) => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    const label = event.currentTarget;
    const groupEl = label.closest<HTMLElement>(".editor-tab-group");
    if (!groupEl) return;
    groupDragMovedRef.current = false;
    let dx = 0;
    const onMove = (move: PointerEvent) => {
      dx = move.clientX - startX;
      if (!groupDragMovedRef.current && Math.abs(dx) < 4) return;
      groupDragMovedRef.current = true;
      setGroupDrag({ key: group.key, dx });
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (!groupDragMovedRef.current) return;
      const listEl = tablistRef.current;
      const rect = groupEl.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const keys = groups
        .filter((item) => item.kind !== "surface" && item.kind !== "flat")
        .map((item) => item.key);
      const others = keys.filter((key) => key !== group.key);
      let index = 0;
      for (const key of others) {
        const el = listEl?.querySelector<HTMLElement>(
          `.editor-tab-group[data-group-key="${CSS.escape(key)}"]`,
        );
        if (!el) continue;
        const box = el.getBoundingClientRect();
        if (box.left + box.width / 2 < center) index += 1;
      }
      const next = [...others.slice(0, index), group.key, ...others.slice(index)];
      setGroupOrder(next);
      try {
        localStorage.setItem(TAB_GROUP_ORDER_KEY, JSON.stringify(next));
      } catch {
        /* storage full or blocked: the order lasts for this window only */
      }
      setGroupDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const toggleGroup = (group: TabGroup) => {
    if (groupDragMovedRef.current) {
      groupDragMovedRef.current = false;
      return;
    }
    // Toggle on the stored list (the pane's truth), not on what is drawn: the
    // active group is always drawn open, so probing the drawn set would make
    // its header inert.
    const stored = new Set(localCollapsed);
    if (stored.has(group.key)) {
      updateCollapsed(localCollapsed.filter((key) => key !== group.key));
      const target = lastTabByGroupRef.current.get(group.key) ?? group.tabIds[0];
      if (target) selectStripTab(target);
      return;
    }
    // The tab the pane is showing keeps its group open; folding it here would
    // only store a fold that cannot be drawn (it pops shut when you leave).
    if (activeStripTabId && group.tabIds.includes(activeStripTabId)) return;
    updateCollapsed([...localCollapsed, group.key]);
  };

  /** Close strip tabs through the parent (it routes sessions / documents /
   *  browser pages and keeps the Ctrl+Shift+T history). */
  const closeMany = (tabIds: readonly string[]) => {
    const ids = tabIds.filter(Boolean);
    if (ids.length === 0) return;
    if (onCloseTabs) {
      onCloseTabs(ids);
      return;
    }
    for (const id of ids) {
      const target = sessionById.get(id);
      if (target) onTabClose(target.id);
    }
  };

  /** The tab's named group. Surface / flat groups have no header, so they never
   *  offer "close the group" and their tabs keep to their own row.
   */
  const namedGroupOf = (tabId: string): TabGroup | null => {
    if (!groupingEnabled) return null;
    const group = groupForTab(groups, tabId);
    if (!group || group.kind === "surface" || group.kind === "flat") return null;
    return group;
  };

  /** Row list and the actions each row runs, for any strip tab. */
  const openTabMenu = (
    event: ReactMouseEvent,
    tabId: string,
    actions: {
      canSplit?: boolean;
      canPopOut?: boolean;
      onSplit?: (edge: OpenBesideEdge) => void;
      onPopOut?: () => void;
    } = {},
  ) => {
    event.preventDefault();
    event.stopPropagation();
    tabDragRef.current = null;
    clearTabDragUi();
    const group = namedGroupOf(tabId);
    const rows = tabMenuRows({
      tabId,
      group: group ? { key: group.key, label: group.label, tabIds: group.tabIds } : null,
      canSplit: Boolean(actions.canSplit && actions.onSplit),
      canPopOut: Boolean(actions.canPopOut && actions.onPopOut),
    });
    const items: TabMenuItem[] = rows.map((row) => {
      switch (row.id) {
        case "close":
          return {
            key: row.id,
            label: t("session.tabMenuClose"),
            icon: <X size={13} aria-hidden />,
            danger: true,
            separatorBefore: row.separatorBefore,
            run: () => closeMany([tabId]),
          };
        case "close-others":
          return {
            key: row.id,
            label: t("session.tabMenuCloseOthers"),
            icon: <CircleX size={13} aria-hidden />,
            danger: true,
            separatorBefore: row.separatorBefore,
            run: () =>
              closeMany(
                closeOthersIds({
                  tabId,
                  group: group ? { tabIds: group.tabIds } : null,
                }),
              ),
          };
        case "close-group":
          return {
            key: row.id,
            label: t("session.tabMenuCloseGroup", { name: group?.label ?? "" }),
            icon: <FolderX size={13} aria-hidden />,
            danger: true,
            separatorBefore: row.separatorBefore,
            run: () => closeMany(group?.tabIds ?? []),
          };
        case "open-right":
          return {
            key: row.id,
            label: t("split.openRight"),
            icon: <Columns2 size={13} aria-hidden />,
            separatorBefore: row.separatorBefore,
            run: () => actions.onSplit?.("right"),
          };
        case "open-bottom":
          return {
            key: row.id,
            label: t("split.openBottom"),
            icon: <Rows2 size={13} aria-hidden />,
            separatorBefore: row.separatorBefore,
            run: () => actions.onSplit?.("bottom"),
          };
        default:
          return {
            key: row.id,
            label: t("split.openWindow"),
            icon: <SquareArrowOutUpRight size={13} aria-hidden />,
            separatorBefore: row.separatorBefore,
            run: () => actions.onPopOut?.(),
          };
      }
    });
    setStripMenu({ x: event.clientX, y: event.clientY, items });
  };

  /** Whole-page tabs (roundtable / usage / changes) hold no tree tab: one close row. */
  const openPageTabMenu = (event: ReactMouseEvent, onClose: () => void) => {
    event.preventDefault();
    event.stopPropagation();
    setStripMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          key: "close",
          label: t("session.tabMenuClose"),
          icon: <X size={13} aria-hidden />,
          danger: true,
          run: onClose,
        },
      ],
    });
  };

  /** Right-click on a group header: close everything in it, or fold it. */
  const openGroupMenu = (event: ReactMouseEvent, group: TabGroup) => {
    event.preventDefault();
    event.stopPropagation();
    groupDragMovedRef.current = false;
    // The row describes the *stored* fold, not what is drawn: the group holding
    // the active tab is always drawn open, so folding it would be a dead click.
    const collapsed = localCollapsed.includes(group.key);
    const holdsActive = Boolean(activeStripTabId && group.tabIds.includes(activeStripTabId));
    const items: TabMenuItem[] = groupMenuRows().map((row) =>
      row.id === "toggle-group"
        ? {
            key: row.id,
            label: collapsed
              ? t("session.tabMenuExpandGroup")
              : t("session.tabMenuCollapseGroup"),
            icon: collapsed ? (
              <ChevronDown size={13} aria-hidden />
            ) : (
              <ChevronUp size={13} aria-hidden />
            ),
            separatorBefore: row.separatorBefore,
            disabled: holdsActive && !collapsed,
            run: () => toggleGroup(group),
          }
        : {
            key: row.id,
            label: t("session.tabMenuCloseGroup", { name: group.label }),
            icon: <FolderX size={13} aria-hidden />,
            danger: true,
            disabled: group.tabIds.length === 0,
            separatorBefore: row.separatorBefore,
            run: () => closeMany(group.tabIds),
          },
    );
    setStripMenu({ x: event.clientX, y: event.clientY, items });
  };

  const renderSessionTab = (openSession: Session) => {
    const busy = openSession.status === "running" || openSession.status === "starting";
    const isRenaming = renamingId === openSession.id;
    const doneUnread = doneUnreadIds?.has(openSession.id) ?? false;
    return (
      <div
        key={openSession.id}
        data-tab-id={openSession.id}
        className={tabClassById.get(openSession.id)}
        role="tab"
        style={agentInkStyle(openSession.agentId)}
        aria-selected={openSession.id === session.id && !memoTab?.active && !councilTab?.active}
        data-tauri-drag-region="false"
        onContextMenu={(e) => {
          if (detachedMode) return;
          openTabMenu(e, openSession.id, {
            canSplit: Boolean(onOpenBeside) && openSessions.length > 1,
            canPopOut: Boolean(onTabPopOut),
            onSplit: onOpenBeside
              ? (edge) => onOpenBeside(openSession, edge)
              : undefined,
            onPopOut: onTabPopOut
              ? () => void onTabPopOut(openSession, false)
              : undefined,
          });
        }}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={(e) => {
          if (e.button === 1 && !detachedMode) {
            e.preventDefault();
            onTabClose(openSession.id);
          }
        }}
      >
        {busy ? (
          <span className={`editor-tab__pulse is-${openSession.status}`} aria-hidden />
        ) : doneUnread ? (
          <span
            className="editor-tab__done"
            title={t("session.taskDone")}
            aria-label={t("session.taskDone")}
          />
        ) : softTabs ? (
          <span className="editor-tab__dot" aria-hidden />
        ) : null}
        {isRenaming ? (
          <input
            ref={renameInputRef}
            className="editor-tab__rename"
            value={renameDraft}
            aria-label="Rename tab"
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => commitRename()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setRenamingId(null);
              }
            }}
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <button
            className="editor-tab__select"
            type="button"
            title={
              doneUnread
                ? `${openSession.label} · ${t("session.taskDone")}`
                : onTabPopOut && !detachedMode
                  ? `${openSession.label} · drag out to tear off · double-click to rename`
                  : onTabMergeBack
                    ? `${openSession.label} · drag out to merge back · double-click to rename`
                    : `${openSession.cwd} · double-click to rename`
            }
            onPointerDown={(e) => onTabPointerDown(openSession, e)}
            onPointerMove={onTabPointerMove}
            onPointerUp={onTabPointerUp}
            onPointerCancel={onTabPointerCancel}
            onDoubleClick={(e) => {
              if (!onRenameSession) return;
              e.preventDefault();
              e.stopPropagation();
              tabDragRef.current = null;
              clearTabDragUi();
              setRenamingId(openSession.id);
              setRenameDraft(openSession.label);
            }}
          >
            <span>{openSession.label}</span>
          </button>
        )}
        {onTabMergeBack && (
          <button
            className="pill-action pill-action--icon pill-action--sm editor-tab__mergeback"
            type="button"
            title="Merge back to main window"
            aria-label="Merge back to main window"
            onClick={(e) => {
              e.stopPropagation();
              onTabMergeBack(openSession, false);
            }}
          >
            <Merge size={11} />
          </button>
        )}
        {!detachedMode && (
          <button
            className="pill-action pill-action--icon pill-action--sm editor-tab__close"
            type="button"
            title={`Close ${openSession.label}`}
            aria-label={`Close ${openSession.label}`}
            data-tauri-drag-region="false"
            onClick={() => onTabClose(openSession.id)}
          >
            <X size={12} />
          </button>
        )}
      </div>
    );
  };

  const renderDocTab = (tab: NonNullable<typeof docTabs>[number]) => (
    <div
      key={tab.path}
      data-tab-id={documentSurfaceTabId(tab.path)}
      className={`editor-tab is-doc${tab.active ? " is-active" : ""}${draggingTabId === `document:${tab.path}` ? " is-dragging-out" : ""}`}
      role="tab"
      aria-selected={tab.active}
      data-tauri-drag-region="false"
      onContextMenu={(e) => {
        if (detachedMode) return;
        openTabMenu(e, documentSurfaceTabId(tab.path), {
          canPopOut: Boolean(onSurfaceTabPopOut),
          onPopOut: onSurfaceTabPopOut
            ? () => void onSurfaceTabPopOut(documentSurfaceTabId(tab.path))
            : undefined,
        });
      }}
    >
      <button
        className="editor-tab__select"
        type="button"
        title={tab.titleHint ?? tab.title}
        onClick={onSurfaceTabDragEnd ? undefined : tab.onSelect}
        onPointerDown={(e) => onSurfaceTabPointerDown(`document:${tab.path}`, tab.title, tab.onSelect, e)}
        onPointerMove={onSurfaceTabPointerMove}
        onPointerUp={onSurfaceTabPointerUp}
        onPointerCancel={onSurfaceTabPointerCancel}
      >
        <FileText size={12} />
        <span>{tab.title}</span>
      </button>
      <button
        className="pill-action pill-action--icon pill-action--sm editor-tab__close"
        type="button"
        title={t("doc.close")}
        aria-label={t("doc.close")}
        data-tauri-drag-region="false"
        onClick={(e) => {
          e.stopPropagation();
          tab.onClose();
        }}
      >
        <X size={12} />
      </button>
    </div>
  );

  const renderMemoTab = () =>
    memoTab && !detachedMode ? (
      <div
        key="memo"
        data-tab-id="memo"
        className={`editor-tab is-memo${memoTab.active ? " is-active" : ""}${draggingTabId === "memo" ? " is-dragging-out" : ""}`}
        role="tab"
        aria-selected={memoTab.active}
        data-tauri-drag-region="false"
        onContextMenu={(e) => {
          if (detachedMode) return;
          openTabMenu(e, MEMO_TAB_ID, {
            canPopOut: Boolean(onSurfaceTabPopOut),
            onPopOut: onSurfaceTabPopOut ? () => void onSurfaceTabPopOut(MEMO_TAB_ID) : undefined,
          });
        }}
      >
        <button
          className="editor-tab__select"
          type="button"
          title={t("session.memoBox")}
          onClick={onSurfaceTabDragEnd ? undefined : memoTab.onSelect}
          onPointerDown={(e) => onSurfaceTabPointerDown("memo", t("session.memoBox"), memoTab.onSelect, e)}
          onPointerMove={onSurfaceTabPointerMove}
          onPointerUp={onSurfaceTabPointerUp}
          onPointerCancel={onSurfaceTabPointerCancel}
        >
          <Inbox size={12} />
          <span>{t("session.memoBox")}</span>
          {memoTab.count > 0 && <b className="editor-tab__memo-count">{memoTab.count}</b>}
        </button>
        {onSurfaceTabPopOut && (
          <button
            className="pill-action pill-action--icon pill-action--sm editor-tab__popout"
            type="button"
            title={t("session.openInWindow")}
            aria-label={t("session.openInWindow")}
            data-tauri-drag-region="false"
            onClick={(e) => {
              e.stopPropagation();
              void onSurfaceTabPopOut("memo");
            }}
          >
            <ExternalLink size={11} />
          </button>
        )}
        <button
          className="pill-action pill-action--icon pill-action--sm editor-tab__close"
          type="button"
          title={`Close ${t("session.memoBox")}`}
          aria-label={`Close ${t("session.memoBox")}`}
          data-tauri-drag-region="false"
          onClick={(e) => {
            e.stopPropagation();
            memoTab.onClose();
          }}
        >
          <X size={12} />
        </button>
      </div>
    ) : null;

  const renderCouncilTab = () =>
    councilTab && !detachedMode ? (
      <div
        key="council"
        data-tab-id="council"
        className={`editor-tab is-council${councilTab.active ? " is-active" : ""}`}
        role="tab"
        aria-selected={councilTab.active}
        data-tauri-drag-region="false"
        onContextMenu={(e) => openPageTabMenu(e, councilTab.onClose)}
      >
        <button
          className="editor-tab__select"
          type="button"
          title={t("council.shelfEntryTitle")}
          onClick={councilTab.onSelect}
        >
          <UsersRound size={12} />
          <span>{t("council.shelfEntry")}</span>
        </button>
        <button
          className="pill-action pill-action--icon pill-action--sm editor-tab__close"
          type="button"
          title={t("council.closeTab")}
          aria-label={t("council.closeTab")}
          data-tauri-drag-region="false"
          onClick={(e) => {
            e.stopPropagation();
            councilTab.onClose();
          }}
        >
          <X size={12} />
        </button>
      </div>
    ) : null;

  const renderUsageTab = () =>
    usageTab && !detachedMode ? (
      <div
        key="usage"
        data-tab-id="usage"
        className={`editor-tab is-usage${usageTab.active ? " is-active" : ""}`}
        role="tab"
        aria-selected={usageTab.active}
        data-tauri-drag-region="false"
        onContextMenu={(e) => openPageTabMenu(e, usageTab.onClose)}
      >
        <button
          className="editor-tab__select"
          type="button"
          title={t("usageLedger.analysisTitle")}
          onClick={usageTab.onSelect}
        >
          <BarChart3 size={12} />
          <span>{t("usageLedger.tabTitle")}</span>
        </button>
        <button
          className="pill-action pill-action--icon pill-action--sm editor-tab__close"
          type="button"
          title={t("common.close")}
          aria-label={t("common.close")}
          data-tauri-drag-region="false"
          onClick={(e) => {
            e.stopPropagation();
            usageTab.onClose();
          }}
        >
          <X size={12} />
        </button>
      </div>
    ) : null;

  const renderDiffTab = () =>
    diffTab && !detachedMode ? (
      <div
        key="diff"
        data-tab-id="diff"
        className={`editor-tab is-diff${diffTab.active ? " is-active" : ""}`}
        role="tab"
        aria-selected={diffTab.active}
        data-tauri-drag-region="false"
        onContextMenu={(e) => openPageTabMenu(e, diffTab.onClose)}
      >
        <button
          className="editor-tab__select"
          type="button"
          title={t("v2pages.diffTab")}
          onClick={diffTab.onSelect}
        >
          <FileDiff size={12} />
          <span>{t("v2pages.diffTab")}</span>
          {diffTab.count > 0 ? <span className="editor-tab__memo-count">{diffTab.count}</span> : null}
        </button>
        <button
          className="pill-action pill-action--icon pill-action--sm editor-tab__close"
          type="button"
          title={t("common.close")}
          aria-label={t("common.close")}
          data-tauri-drag-region="false"
          onClick={(e) => {
            e.stopPropagation();
            diffTab.onClose();
          }}
        >
          <X size={12} />
        </button>
      </div>
    ) : null;

  const renderBrowserPageTab = (tab: BrowserPageTab) => (
    <div
      key={tab.tabId}
      data-tab-id={tab.tabId}
      className={`editor-tab is-browser${tab.active ? " is-active" : ""}${draggingTabId === tab.tabId ? " is-dragging-out" : ""}`}
      role="tab"
      aria-selected={tab.active}
      data-tauri-drag-region="false"
      onContextMenu={(e) => {
        if (detachedMode) return;
        openTabMenu(e, tab.tabId);
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          tab.onClose();
        }
      }}
    >
      <button
        className="editor-tab__select"
        type="button"
        title={tab.titleHint ?? tab.title}
        onClick={onSurfaceTabDragEnd ? undefined : tab.onSelect}
        onPointerDown={(e) => onSurfaceTabPointerDown(tab.tabId, tab.title, tab.onSelect, e)}
        onPointerMove={onSurfaceTabPointerMove}
        onPointerUp={onSurfaceTabPointerUp}
        onPointerCancel={onSurfaceTabPointerCancel}
      >
        <Globe size={12} />
        <span>{tab.title}</span>
        {tab.pinned && (
          <i className="editor-tab__pinned" title={t("browser.pinned")}>
            <Pin size={10} />
          </i>
        )}
        {tab.status !== "idle" && (
          <small
            className={`editor-tab__browser-status is-${tab.status}`}
            title={t(`browser.status.${tab.status}` as never)}
          >
            {t(("browser.statusShort." + tab.status) as never)}
          </small>
        )}
        {tab.grant !== "none" && (
          <i
            className={`editor-tab__grant is-${tab.grant}`}
            title={t(`browser.shareLabel.${tab.grant}` as never)}
          />
        )}
      </button>
      <button
        className="pill-action pill-action--icon pill-action--sm editor-tab__close"
        type="button"
        title={t("browser.closeTab")}
        aria-label={t("browser.closeTab")}
        data-tauri-drag-region="false"
        onClick={(e) => {
          e.stopPropagation();
          tab.onClose();
        }}
      >
        <X size={12} />
      </button>
    </div>
  );

  const renderStripTab = (tabId: string): ReactNode => {
    const sessionTab = sessionById.get(tabId);
    if (sessionTab) return renderSessionTab(sessionTab);
    const docTab = docByTabId.get(tabId);
    if (docTab) return renderDocTab(docTab);
    const pageTab = pageByTabId.get(tabId);
    if (pageTab) return renderBrowserPageTab(pageTab);
    if (tabId === "memo") return renderMemoTab();
    if (tabId === "council") return renderCouncilTab();
    if (tabId === "usage") return renderUsageTab();
    if (tabId === "diff") return renderDiffTab();
    return null;
  };

  const renderGroupedTabs = (): ReactNode => {
    if (!groupingEnabled) return stripTabIds.map(renderStripTab);
    return groups.map((group) => {
      if (group.kind === "surface" || group.kind === "flat") {
        return group.tabIds.map(renderStripTab);
      }
      const collapsed = collapsedSet.has(group.key);
      const dragging = groupDrag?.key === group.key;
      return (
        <div
          key={group.key}
          className={`editor-tab-group is-${group.kind}${collapsed ? " is-collapsed" : ""}${dragging ? " is-dragging" : ""}`}
          data-group-key={group.key}
          style={
            {
              // Grid tracks, because a track's floor is what the group may
              // shrink to: long titles give way first, short ones stay whole.
              "--tab-cols": [
                "minmax(58px, max-content)",
                ...(collapsed
                  ? []
                  : group.tabIds.map((id) =>
                      id === activeStripTabId
                        ? "minmax(120px, max-content)"
                        : "minmax(80px, max-content)",
                    )),
              ].join(" "),
              ...(dragging ? { transform: `translateX(${groupDrag.dx}px)` } : null),
            } as CSSProperties
          }
        >
          <button
            type="button"
            className="editor-tab-group__label"
            aria-expanded={!collapsed}
            title={t("session.tabGroupToggle", { name: group.label })}
            data-tauri-drag-region="false"
            onPointerDown={(event) => startGroupDrag(event, group)}
            onContextMenu={(event) => openGroupMenu(event, group)}
            onClick={() => toggleGroup(group)}
          >
            {group.kind === "browser" ? (
              <Globe size={12} aria-hidden />
            ) : (
              <Folder size={12} aria-hidden />
            )}
            <span className="editor-tab-group__name">{group.label}</span>
            {collapsed && <b className="editor-tab-group__count">{group.tabIds.length}</b>}
          </button>
          {!collapsed && group.tabIds.map(renderStripTab)}
        </div>
      );
    });
  };

  return (
    <>
    <div
      className={`editor-tabs__tablist${mergeDropActive ? " is-merge-target" : ""}${frozenTabWidth != null ? " is-closing-burst" : ""}`}
      role="tablist"
      aria-label="Session tabs"
      ref={tablistRef}
      onPointerLeave={() => {
        releaseCloseFreeze();
        askFoldPass();
      }}
      onWheel={(event) => {
        const list = event.currentTarget;
        if (
          list.scrollWidth > list.clientWidth + 1 &&
          Math.abs(event.deltaY) > Math.abs(event.deltaX)
        ) {
          list.scrollLeft += event.deltaY;
        }
      }}
      style={
        frozenTabWidth != null
          ? ({ "--frozen-tab-w": `${frozenTabWidth}px` } as CSSProperties)
          : undefined
      }
    >
      {titlebarDragRegion && (
        <div className="titlebar-drag-layer" data-tauri-drag-region aria-hidden />
      )}
      {renderGroupedTabs()}
      {!detachedMode && (
        <button className="pill-action pill-action--icon pill-action--sm editor-tab__new" type="button" title="New conversation" aria-label="New conversation" data-tauri-drag-region="false" onClick={onNewTab}>
          <Plus size={13} />
        </button>
      )}
    </div>
    {ghost &&
      createPortal(
        <div
          className={`tab-tear-ghost${mergeHover ? " is-merge-target" : ""}`}
          style={{ left: ghost.x, top: ghost.y }}
          aria-hidden
        >
          <span className="tab-tear-ghost__label">{ghost.label}</span>
          <span className="tab-tear-ghost__hint">
            {onTabMergeBack
              ? mergeHover
                ? t("session.releaseToMergeBack")
                : t("session.dragToMerge")
              : ghostHint ?? t("session.releaseToNewWindow")}
          </span>
        </div>,
        document.body
      )}
    {stripMenu && (
      <TabMenu
        x={stripMenu.x}
        y={stripMenu.y}
        items={stripMenu.items}
        onClose={() => setStripMenu(null)}
      />
    )}
    </>
  );
}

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
  const [expandedChildId, setExpandedChildId] = useState<string | null>(null);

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
          <CleanPlaceholder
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
            lastActivityAt={lastActivityAt}
            longRunning={goal?.status === "active"}
            quotePins={quotePins}
            onQuotePinsChange={onQuotePinsChange}
            onInterrupt={onInterrupt}
            projectId={projectId}
            onFilesRestored={onFilesRestored}
            allEvents={allEvents}
            expandedChildId={expandedChildId}
            setExpandedChildId={setExpandedChildId}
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

function FileChangeCard({
  path,
  changeType,
  projectId,
  createdAt,
  index,
  revision,
  onLineComment,
}: {
  path: string;
  changeType: string;
  projectId?: string;
  createdAt: string;
  index: number;
  revision?: number;
  /** Click a line → pin a line annotation for the next send. */
  onLineComment?: (args: {
    filePath: string;
    side: "old" | "new";
    lineNumber: number;
    quoted: string;
    comment: string;
  }) => void;
}) {
  const [open, setOpen] = useState(false);
  const t = useT();
  const [diff, setDiff] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commenting, setCommenting] = useState<{
    side: "old" | "new";
    lineNumber: number;
    quoted: string;
  } | null>(null);
  const [commentDraft, setCommentDraft] = useState("");

  // A tool can edit the same file more than once in a turn. Reset the lazy
  // preview so an already-open card refreshes instead of showing stale lines.
  useEffect(() => {
    if (revision == null) return;
    setDiff(null);
    setError(null);
    setLoading(false);
    setCommenting(null);
    setCommentDraft("");
  }, [revision]);

  useEffect(() => {
    if (!open || diff !== null || loading) return;
    if (!projectId || !path) {
      setError("No project context for diff");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getFileDiff(projectId, path)
      .then((text) => {
        if (!cancelled) setDiff(text || "(empty diff)");
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, path, diff, loading]);

  const fileName = path.split(/[\\/]/).filter(Boolean).pop() ?? path;

  return (
    <details
      className="event-card event-card--collapsible event-card--file_change"
      key={`file_change-${createdAt}-${index}`}
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="event-card__summary" title={`${changeType}: ${path}`}>
        <span className="event-card__type">File</span>
        <span className="event-card__preview-wrap">
          <span className="event-card__preview">
            {changeType} · {fileName}
          </span>
        </span>
      </summary>
      <div className="event-card__expand-slot">
        <div className="file-diff-card">
          <div className="file-diff-card__path" title={path}>
            {path}
          </div>
          {loading && <div className="file-diff-card__muted">Loading diff…</div>}
          {error && <div className="file-diff-card__muted">{error}</div>}
          {diff !== null && (
            <UnifiedDiffView
              className="file-diff-card__body custom-scrollbar scrollbar-autohide"
              text={diff}
              elideUnchanged
              onLineComment={
                onLineComment
                  ? ({ side, lineNumber, quoted }) => {
                      setCommenting({ side, lineNumber, quoted });
                      setCommentDraft("");
                    }
                  : undefined
              }
            />
          )}
          {commenting && onLineComment && (
            <div className="file-diff-card__comment">
              <div className="file-diff-card__comment-meta">
                {path}:{commenting.lineNumber}({commenting.side === "new" ? t("session.sideNew") : t("session.sideOld")})
              </div>
              <input
                className="file-diff-card__comment-input"
                value={commentDraft}
                placeholder={t("session.commentPlaceholder")}
                autoFocus
                onChange={(e) => setCommentDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setCommenting(null);
                    return;
                  }
                  if (e.key === "Enter" && commentDraft.trim()) {
                    e.preventDefault();
                    onLineComment({
                      filePath: path,
                      side: commenting.side,
                      lineNumber: commenting.lineNumber,
                      quoted: commenting.quoted,
                      comment: commentDraft.trim(),
                    });
                    setCommenting(null);
                    setCommentDraft("");
                  }
                }}
              />
              <div className="file-diff-card__comment-actions">
                <button
                  type="button"
                  className="pill-action subtask-card__btn"
                  onClick={() => setCommenting(null)}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="pill-action subtask-card__btn"
                  disabled={!commentDraft.trim()}
                  onClick={() => {
                    if (!commentDraft.trim()) return;
                    onLineComment({
                      filePath: path,
                      side: commenting.side,
                      lineNumber: commenting.lineNumber,
                      quoted: commenting.quoted,
                      comment: commentDraft.trim(),
                    });
                    setCommenting(null);
                    setCommentDraft("");
                  }}
                >
                  {t("session.add")}
                </button>
              </div>
            </div>
          )}
          <div className="file-diff-card__note">
            {t("session.diffNote")}
          </div>
        </div>
      </div>
    </details>
  );
}

/** One-click copy of a Reply's full source text (markdown, not rendered HTML). */
function CopyReplyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const onCopy = useCallback(() => {
    const value = text;
    void (async () => {
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        // Fallback for blocked clipboard APIs (rare in Tauri WebView2).
        try {
          const ta = document.createElement("textarea");
          ta.value = value;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.left = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        } catch {
          return;
        }
      }
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    })();
  }, [text]);

  return (
    <button
      type="button"
      className={`pill-action pill-action--icon event-card__copy${copied ? " is-copied" : ""}`}
      title={copied ? "Copied" : "Copy reply"}
      aria-label={copied ? "Copied" : "Copy reply"}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onCopy}
    >
      {copied ? (
        <span className="copy-tick" aria-hidden>
          <Check size={13} />
        </span>
      ) : (
        <Copy size={13} aria-hidden />
      )}
    </button>
  );
}

type ToolCallEvent = Extract<SessionEvent, { type: "tool_call" }>;

function hasUnifiedDiff(text: string): boolean {
  return /^@@\s+-\d+/m.test(text) && /^(?:\+\+\+|---|[+-])\s?/m.test(text);
}

/**
 * Drop `[image]` / `[image] foo.png` and `[resource C:\…\x.png]` placeholder
 * lines once the real picture is shown next to the tool output.
 */
function stripImagePlaceholders(text: string): string {
  return text
    .replace(/^\s*\[image\](?:\s+\S+)?\s*$/gm, "")
    .replace(/^\s*\[resource\s+([^\]\r\n]+)\]\s*$/gm, (line, path: string) =>
      isImagePath(path.trim()) ? "" : line,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** PNG/JPEG dumps and similar binary noise that should not sit under a preview. */
function looksLikeNonTextPayload(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /^\[image\](?:\s+\S+)?$/i.test(trimmed)) return true;
  const sample = trimmed.slice(0, 400);
  let weird = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i);
    if (code === 0xfffd || code < 9 || (code > 13 && code < 32)) weird += 1;
  }
  return weird > sample.length * 0.08;
}

/**
 * OpenCode-style 3×3 activity grid. Pure CSS — no React state clock, so parent
 * transcript cards do not re-render every frame (selection-safe).
 */
function NineDotSpinner({
  label,
  compact = false,
}: {
  label?: string;
  /** Smaller grid for summary rows. */
  compact?: boolean;
}) {
  return (
    <div
      className={`nine-dot-spinner${compact ? " is-compact" : ""}${label ? " has-label" : ""}`}
      role="status"
      aria-live="polite"
      aria-label={label ?? "Working"}
    >
      <div className="nine-dot-spinner__grid" aria-hidden>
        {Array.from({ length: 9 }, (_, i) => (
          <span
            key={i}
            className="nine-dot-spinner__dot"
            style={{ animationDelay: `${(i % 3) * 0.12 + Math.floor(i / 3) * 0.08}s` }}
          />
        ))}
      </div>
      {label ? <span className="nine-dot-spinner__label">{label}</span> : null}
    </div>
  );
}

/**
 * Only shell / long process / nested-agent tools get the tall OpenCode-style
 * working block. Ordinary read/edit/grep stay collapsed — expanding them is noise.
 */
function isLongRunningToolKind(event: ToolCallEvent): boolean {
  if (isSubagentTool(event.toolName, event.title, event.input)) return true;
  const name = (event.toolName ?? "").trim().toLowerCase();
  // ACP tool names seen in the wild for process execution.
  if (
    /^(bash|shell|cmd|powershell|pwsh|terminal|exec|execute|run_terminal|run_command|run_shell|command)$/i.test(
      name,
    )
  ) {
    return true;
  }
  // Some adapters put the verb only in the title ("Run bash", "Shell: …").
  const title = (event.title ?? "").toLowerCase();
  return /\b(bash|shell|powershell|pwsh)\b/.test(title) && !/\b(read|edit|write|grep|glob|search)\b/.test(title);
}

/** Stable id for tool expand state (prefer toolCallId; fall back to createdAt+index). */
function toolExpandKey(event: ToolCallEvent, index: number): string {
  return `${event.toolCallId ?? event.createdAt}-${index}`;
}

type TranscriptUnit = ActivityClusterUnit;

/** The event a unit opens with: it keeps its identity when history is put in front. */
function unitFirstEvent(unit: TranscriptUnit | TurnDeliveryUnit | StaffTaskUnit | undefined): SessionEvent | null {
  if (unit?.kind === "activity") return unit.items[0]?.event ?? null;
  return unit?.kind === "row" ? unit.event : null;
}
/** 员工聊天的平铺行（未聚类的 row 单元）：工作卡按事件下标并进这一列。 */
type StaffChatRowUnit = Extract<TranscriptUnit, { kind: "row" }>;
type TranscriptActivity = Extract<ActivityClusterUnit, { kind: "activity" }>;

/** Latest in-flight thought/tool in a clustered run, if the session is still live. */
function findLiveDetail(
  items: { event: SessionEvent; index: number }[],
  visibleEvents: SessionEvent[],
  sessionId: string,
  running: boolean,
): { event: SessionEvent; index: number } | null {
  if (!running) return null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]!;
    const { event, index } = item;
    if (event.type === "tool_call" && isToolInProgress(event.status)) return item;
    if (event.type !== "thought") continue;
    let followed = false;
    for (let j = index + 1; j < visibleEvents.length; j += 1) {
      const next = visibleEvents[j]!;
      if (next.sessionId !== sessionId) continue;
      if (
        next.type === "thought" ||
        next.type === "assistant_message" ||
        next.type === "tool_call" ||
        next.type === "user_message"
      ) {
        followed = true;
        break;
      }
    }
    if (!followed) return item;
  }
  return null;
}

function toggleSetKey(
  setter: (updater: (current: Set<string>) => Set<string>) => void,
  key: string,
  isOpen: boolean,
) {
  setter((current) => {
    const has = current.has(key);
    if (isOpen === has) return current;
    const next = new Set(current);
    if (isOpen) next.add(key);
    else next.delete(key);
    return next;
  });
}

function transcriptUnitTop(list: HTMLElement, node: HTMLElement): number {
  return node.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
}

function mountedTranscriptUnitRects(list: HTMLElement): TranscriptAnchorRect[] {
  return [...list.querySelectorAll<HTMLElement>("[data-unit-index]")]
    .map((node) => {
      const index = Number(node.dataset.unitIndex);
      if (!Number.isFinite(index)) return null;
      return {
        index,
        ...(node.dataset.unitKey ? { key: node.dataset.unitKey } : {}),
        top: transcriptUnitTop(list, node),
      };
    })
    .filter((item): item is TranscriptAnchorRect => item != null);
}

/** A card body opened by hand unfolds inside this window (in-place reveal). */
const OPEN_REVEAL_MS = 420;

/**
 * Rune's `motion::GLIDE` spring (`Spring::new(0.32, 0.0)`, critically
 * damped), used for an explicit jump to the bottom: the viewport glides on a
 * spring instead of teleporting, and retargets every frame so rows measured
 * during the trip extend it. A longer trip cuts first, then glides the last
 * `GLIDE_REACH` viewports (Rune's `GLIDE_REACH`).
 */
const GLIDE_SECONDS = 0.32;
const GLIDE_REACH = 2;
/** Whether the reply at `index` is the last one before the reader's next message. */
function closesTurn(events: readonly SessionEvent[], index: number): boolean {
  for (let next = index + 1; next < events.length; next += 1) {
    const type = events[next]!.type;
    if (type === "user_message") return true;
    if (type === "assistant_message") return false;
  }
  return true;
}

/** Landing tolerance in points (and 40× of it in points a second), as in Rune. */
const GLIDE_LAND = 0.1;


/**
 * Older transcripts only persisted the one-line diff summary. For those
 * cards, retrieve the current workspace diff when the tool card is opened.
 * New ACP events already carry the full diff from acpTranscript.ts.
 */
function ToolCallBody({
  event,
  body,
  projectId,
  cwd,
  open,
  running = false,
}: {
  event: ToolCallEvent;
  body: string;
  projectId?: string;
  /** Session working directory — resolves relative image paths a tool reports. */
  cwd?: string | null;
  open: boolean;
  /** Tool still in_progress — tall panel + 9-dot spinner until it settles. */
  running?: boolean;
}) {
  const [workspaceDiff, setWorkspaceDiff] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const toolLabel = `${event.toolName ?? ""} ${event.title ?? ""}`.toLowerCase();
  const isFileEditTool = /edit|write|patch|apply|replace|file/.test(toolLabel);
  const needsWorkspaceDiff = Boolean(
    projectId &&
      event.path &&
      !hasUnifiedDiff(body) &&
      (isFileEditTool || /\[diff\]/i.test(body)) &&
      isWorkspaceDiffPath(event.path, cwd),
  );
  const isSubagent = isSubagentTool(event.toolName, event.title, event.input);

  useEffect(() => {
    setWorkspaceDiff(null);
    setDiffError(null);
    setRequested(false);
  }, [event.createdAt, event.toolCallId, event.path]);

  useEffect(() => {
    if (!open || !needsWorkspaceDiff || requested || !projectId || !event.path) return;
    let cancelled = false;
    let timeoutId: number | undefined;
    setRequested(true);
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => reject(new Error("Diff request timed out")), 8000);
    });
    void Promise.race([getFileDiff(projectId, event.path), timeout])
      .then((text) => {
        if (!cancelled) setWorkspaceDiff(text.trim() || "(empty diff)");
      })
      .catch((error) => {
        if (!cancelled) setDiffError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (timeoutId != null) window.clearTimeout(timeoutId);
      });
    return () => {
      cancelled = true;
    };
  }, [event.path, getFileDiff, needsWorkspaceDiff, open, projectId, requested]);

  const waitCompact = isSubagentWaitTool(event.toolName, event.title)
    ? compactGrokWaitDetail(event.detail ?? body)
    : null;
  const displayBody = hasUnifiedDiff(body)
    ? body
    : waitCompact
      ? waitCompact
      : workspaceDiff
        ? `${body}\n\n${workspaceDiff}`
        : diffError
          ? `${body}\n\n[full diff unavailable] ${diffError}`
          : body;
  // Images and the diff are pulled out of the text blob: a read card shows the
  // image the model saw, an edit card shows a numbered diff instead of prose.
  const parts = useMemo(
    () => splitToolBody(displayBody, { toolPath: event.path, cwd }),
    [displayBody, event.path, cwd],
  );
  const diffPath = parts.diff ? diffTargetPath(parts.diff, event.path) : "";
  const isDiff = Boolean(parts.diff) || needsWorkspaceDiff;
  const imageSrcs = collectToolImageSrcs(event);
  const textBody = imageSrcs.length > 0 ? stripImagePlaceholders(parts.text) : parts.text;
  const remoteImageSrcs = imageSrcs.filter((src) => /^https?:\/\//i.test(src));
  const localImageSrcs = imageSrcs.filter((src) => !/^https?:\/\//i.test(src) && !/^data:/i.test(src));
  const stripImages = useMemo(() => {
    const seen = new Set(
      parts.images.map((image) =>
        image.kind === "data" ? image.dataUrl : image.path.replace(/\\/g, "/").toLowerCase(),
      ),
    );
    const extra = localImageSrcs
      .filter((src) => !seen.has(src.replace(/\\/g, "/").toLowerCase()))
      .map((src) => ({ kind: "path" as const, path: src, label: fileNameFromPath(src) }));
    return extra.length > 0 ? [...parts.images, ...extra] : parts.images;
  }, [parts.images, localImageSrcs]);
  const hasImages = stripImages.length > 0 || remoteImageSrcs.length > 0;
  const hideText =
    hasImages && !isDiff && looksLikeNonTextPayload(event.detail ?? "");
  const hasBody = Boolean(textBody.trim()) || hasImages || Boolean(parts.diff);

  // Running with no output yet: reserve a tall OpenCode-style working block.
  if (running && !hasBody) {
    return (
      <div className="tool-running-panel">
        <NineDotSpinner
          label={isSubagent ? "Subagent working…" : "Running…"}
        />
        <p className="tool-running-panel__hint">
          {isSubagent
            ? "Nested agent is running inside this tool. Output shows up when it reports back over ACP."
            : "Long command in progress. Live output appears here as the agent streams it."}
        </p>
        {(event.title || event.path) && (
          <p className="tool-running-panel__meta" title={event.title || event.path}>
            {[event.title, event.path].filter(Boolean).join(" · ")}
          </p>
        )}
      </div>
    );
  }

  // Running with partial output: keep the tall clip so the block stays large.
  const maxHeight = running ? 420 : isDiff ? 560 : hasImages ? 440 : 220;
  // Settled JSON output reads as a tree; streaming text stays raw until it lands.
  const jsonTail = useMemo(
    () => (running || isSubagent ? null : splitJsonTail(textBody)),
    [running, isSubagent, textBody],
  );

  return (
    <div className="tool-body">
      {running && (
        <div className="tool-running-panel__inline">
          <NineDotSpinner
            compact
            label={isSubagent ? "Subagent working…" : "Running…"}
          />
        </div>
      )}
      {stripImages.length > 0 && <ToolImageStrip images={stripImages} cwd={cwd} />}
      {remoteImageSrcs.length > 0 && (
        <div className="tool-read-images">
          {remoteImageSrcs.map((src) => (
            <PreviewImage key={src} src={src} alt={fileNameFromPath(src)} />
          ))}
        </div>
      )}
      {!hideText && (textBody.trim() || (open && needsWorkspaceDiff && !workspaceDiff && !diffError)) && (
        <ClippedBody
          className={`event-card__clip${running ? " is-tool-running-tall" : ""}`}
          maxHeight={maxHeight}
        >
          {isSubagent ? (
            <MarkdownBody text={textBody} className="event-card__body" />
          ) : jsonTail ? (
            <div className="event-card__body event-card__body--tool">
              {jsonTail.lead && (
                <pre className="event-card__json-lead">
                  <LinkedText text={jsonTail.lead} />
                </pre>
              )}
              <JsonTree value={jsonTail.value} />
            </div>
          ) : (
            <pre className="event-card__body event-card__body--tool">
              <LinkedText text={textBody} />
              {open && needsWorkspaceDiff && !workspaceDiff && !diffError && "\n\nLoading full diff…"}
            </pre>
          )}
        </ClippedBody>
      )}
      {parts.diff && (
        <div className="file-diff-card file-diff-card--tool">
          {diffPath && (
            <div className="file-diff-card__path" title={diffPath}>
              {diffPath}
            </div>
          )}
          <UnifiedDiffView
            className="file-diff-card__body custom-scrollbar scrollbar-autohide"
            text={parts.diff}
            elideUnchanged
          />
        </div>
      )}
    </div>
  );
}

const EMPTY_STAFF_TASKS: readonly ChiefTask[] = [];

/** 员工聊天里的工作卡行：与员工消息同一列对齐（头像位留空），卡在右边。 */
function StaffChatTaskRow({
  task,
  work,
}: {
  task: ChiefTask | undefined;
  work: StaffChatWork | null;
}) {
  if (!task || !work) return null;
  return (
    <div className="staff-chat__row is-staff staff-chat__row--task">
      <span className="staff-chat__avatar-spacer" aria-hidden />
      <StaffTaskCard
        task={task}
        projectName={work.projectName}
        onOpen={work.onOpen}
        onReview={work.onReview}
        onStop={work.onStop}
        onResume={work.onResume}
        onOpenDeliverable={work.onOpenDeliverable}
      />
    </div>
  );
}

function sameStaffChatRun(left: StaffChatEvent, right: StaffChatEvent): boolean {
  if (!isStaffDialogueEvent(left) || !isStaffDialogueEvent(right)) return false;
  if (left.type !== right.type) return false;
  const leftAt = Date.parse(left.createdAt);
  const rightAt = Date.parse(right.createdAt);
  return !Number.isFinite(leftAt) || !Number.isFinite(rightAt) || Math.abs(rightAt - leftAt) <= 120_000;
}

function StaffChatMessage({
  event,
  index,
  events,
  staffName,
  staffTitle,
  live,
}: {
  event: SessionEvent;
  index: number;
  events: readonly StaffChatEvent[];
  staffName: string;
  staffTitle: string;
  /** The dialog is running: a reply without a duration is then still streaming. */
  live: boolean;
}) {
  const t = useT();
  const previous = index > 0 ? events[index - 1] : undefined;
  const next = index + 1 < events.length ? events[index + 1] : undefined;
  const groupedWithPrevious = Boolean(
    previous && isStaffDialogueEvent(event) && sameStaffChatRun(previous, event),
  );
  const groupEndsHere = !next || !isStaffDialogueEvent(event) || !sameStaffChatRun(event, next);

  if (event.type === "notice") {
    const body = event.description.trim() || event.text.trim();
    return (
      <div
        className={`staff-chat__system is-${event.severity}`}
        role={event.severity === "error" ? "alert" : "status"}
      >
        {event.title.trim() && <strong>{event.title}</strong>}
        {body && <span>{body}</span>}
      </div>
    );
  }

  if (
    (event.type !== "user_message" && event.type !== "assistant_message") ||
    !isStaffDialogueEvent(event)
  ) {
    return null;
  }

  const isUser = event.type === "user_message";
  const rawBody = isUser ? stripForceWebSearchPrefix(event.text) : cleanAssistantText(event.text);
  if (!rawBody.trim() && !(isUser && event.attachments?.length)) return null;

  if (!isUser && isAssistantNotice(event.text)) {
    return (
      <div className="staff-chat__system is-info" role="status">
        <span>{rawBody}</span>
      </div>
    );
  }

  let content: ReactNode = null;
  if (!isUser && event.webReply) {
    content = <WebReplyBody reply={event.webReply} text={event.text} />;
  } else if (rawBody.trim()) {
    // A staff reply streams at the display's pace like any other (PacedMarkdown).
    content = !isUser ? (
      <PacedMarkdown
        text={rawBody}
        live={event.durationMs == null && live}
        messageKey={`${event.type}-${event.createdAt}-${index}`}
      />
    ) : (
      <MarkdownBody text={rawBody} />
    );
  }

  return (
    <article
      className={`staff-chat__row${isUser ? " is-user" : " is-staff"}${groupedWithPrevious ? " is-grouped" : ""}`}
      aria-label={
        isUser
          ? undefined
          : t("staff.chatMessageFrom", { name: staffName })
      }
    >
      {!isUser &&
        (groupedWithPrevious ? (
          <span className="staff-chat__avatar-spacer" aria-hidden />
        ) : (
          <span className="staff-chat__avatar" aria-hidden>
            {staffMonogram(staffName)}
          </span>
        ))}
      <div className="staff-chat__message">
        {!isUser && !groupedWithPrevious && (
          <header className="staff-chat__identity">
            <strong>{staffName}</strong>
            {staffTitle && <span>{staffTitle}</span>}
          </header>
        )}
        <div className="staff-chat__bubble" {...(!isUser ? { "data-message-id": event.messageId } : {})}>
          {isUser && event.attachments && event.attachments.length > 0 && (
            <UserImageCard attachments={event.attachments} />
          )}
          {content && (isUser ? <ExpandableBody>{content}</ExpandableBody> : content)}
        </div>
        {groupEndsHere && (
          <footer className="staff-chat__meta">
            <MessageTimestamp createdAt={event.createdAt} />
            {!isUser && rawBody.trim() && <CopyReplyButton text={rawBody} />}
          </footer>
        )}
      </div>
    </article>
  );
}

function StaffTypingIndicator({
  staffName,
}: {
  staffName: string;
}) {
  const t = useT();
  return (
    <div className="staff-chat__row is-staff staff-chat__typing" role="status" aria-live="polite">
      <span className="staff-chat__avatar" aria-hidden>
        {staffMonogram(staffName)}
      </span>
      <div className="staff-chat__typing-bubble">
        <span>{t("staff.chatTyping", { name: staffName })}</span>
        <i aria-hidden />
        <i aria-hidden />
        <i aria-hidden />
      </div>
    </div>
  );
}

function SubtaskReplyBox({
  onSend,
}: {
  onSend: (text: string) => void | Promise<void>;
}) {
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
        onChange={(event) => setText(event.target.value)}
        placeholder={t("session.subtaskReplyPlaceholder")}
        aria-label={t("session.subtaskReplyPlaceholder")}
        disabled={busy}
      />
      <button type="submit" disabled={busy || !text.trim()}>
        {busy ? "…" : t("session.subtaskReplySend")}
      </button>
    </form>
  );
}

function CleanPlaceholder({
  agent,
  session,
  events,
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
  lastActivityAt = null,
  longRunning = false,
  quotePins = [],
  onQuotePinsChange,
  onInterrupt,
  projectId,
  onFilesRestored,
  allEvents = [],
  expandedChildId = null,
  setExpandedChildId,
  subtaskResults,
  onSubtaskStop,
  onAgentSubtaskStop,
  onAgentSubtaskInterrupt,
  onAgentSubtaskSend,
  onAgentSubtaskOpen,
  delegateTasks,
  modelSources,
  onSubtaskQuote,
  onSubtaskRetry,
  streamPrompt,
  webReplyWidthPercent = 85,
  onWebReplyWidthChange,
  olderCount = 0,
  olderLoading = false,
  onLoadOlder,
}: {
  agent: AgentConfig;
  session: Session;
  events: SessionEvent[];
  staffIdentity?: StaffChatIdentity | null;
  staffWork?: StaffChatWork | null;
  authBanner?: string | null;
  bannerKind?: "auth" | "upgrade";
  onSignIn?: () => void | Promise<void>;
  signInBusy?: boolean;
  onUpdate?: () => void | Promise<void>;
  updateBusy?: boolean;
  onEditResend?: (anchor: UserMessageAnchor, newText: string) => void | Promise<void>;
  onForkReply?: (anchor: ForkAnchor) => void;
  lastActivityAt?: number | null;
  /** Long-running work (persistent goal): quiet is expected, do not cry stuck early. */
  longRunning?: boolean;
  quotePins?: QuotePin[];
  onQuotePinsChange?: (pins: QuotePin[]) => void;
  onInterrupt?: () => void | Promise<void>;
  projectId?: string;
  onFilesRestored?: () => void;
  allEvents?: SessionEvent[];
  expandedChildId?: string | null;
  setExpandedChildId?: (id: string | null) => void;
  subtaskResults?: Map<string, Extract<SessionEvent, { type: "subtask_result" }>>;
  onSubtaskStop?: (childSessionId: string) => void;
  onAgentSubtaskStop?: (taskId: string) => void;
  onAgentSubtaskInterrupt?: (taskId: string) => void | Promise<void>;
  onAgentSubtaskSend?: (taskId: string, text: string) => void | Promise<void>;
  onAgentSubtaskOpen?: (childSessionId: string) => void;
  delegateTasks?: ReadonlyMap<string, ChiefTask>;
  modelSources?: readonly ModelSource[];
  onSubtaskQuote?: (summary: string) => void;
  onSubtaskRetry?: (childSessionId: string) => void;
  streamPrompt?: StreamPromptHandlers;
  webReplyWidthPercent?: number;
  onWebReplyWidthChange?: (width: number) => void;
  olderCount?: number;
  olderLoading?: boolean;
  onLoadOlder?: () => void;
}) {
  /** Always clustered. The global eye toggle is gone — per-card expand remains. */
  const listRef = useRef<HTMLDivElement>(null);
  /** A button-driven bottom jump owns the camera until virtual tail growth settles. */
  const bottomJumpUntilRef = useRef(0);
  const bottomJumpFrameRef = useRef<number | null>(null);
  const bottomJumpTokenRef = useRef(0);
  /** The view following the end of the list (see followFrame); null until the first pin and after the reader took over. */
  const followRef = useRef<FollowState | null>(null);
  const followFrameRef = useRef<number | null>(null);
  const stopFollow = useCallback(() => {
    if (followFrameRef.current != null) window.cancelAnimationFrame(followFrameRef.current);
    followFrameRef.current = null;
    followRef.current = null;
  }, []);
  const cancelBottomJump = useCallback(() => {
    stopFollow();
    bottomJumpUntilRef.current = 0;
    bottomJumpTokenRef.current += 1;
    if (bottomJumpFrameRef.current != null) {
      window.cancelAnimationFrame(bottomJumpFrameRef.current);
      bottomJumpFrameRef.current = null;
    }
  }, [stopFollow]);
  useEffect(() => () => cancelBottomJump(), [cancelBottomJump]);
  /**
   * 「加载更早」的滚动锚定：记下视口顶部那张卡（按事件对象认，单元的 key 带
   * 下标、前插后会变）和它在屏幕上的位置；历史前插进来之后把同一张卡放回原处。
   */
  const pendingPrependScrollRef = useRef<{ event: SessionEvent; index: number; offset: number } | null>(null);
  const handleLoadOlder = useCallback(() => {
    cancelBottomJump();
    pendingScrollRestoreRef.current = null;
    const el = listRef.current;
    const anchor = el ? captureScrollAnchor(mountedTranscriptUnitRects(el), el.scrollTop) : undefined;
    const event = anchor ? unitFirstEvent(renderUnitsRef.current[anchor.index]) : null;
    pendingPrependScrollRef.current = anchor && event ? { event, index: anchor.index, offset: anchor.offset } : null;
    onLoadOlder?.();
  }, [cancelBottomJump, onLoadOlder]);
  /** When true, new content may stick the viewport to the bottom. */
  const stickToBottomRef = useRef(true);
  /**
   * Wheel-up hold-off: stay unstuck inside the 80px slack until the user
   * leaves it or scrolls back to the true end. Stops onListScroll from
   * immediately re-sticking and letting layout pin eat the first notches.
   */
  const releasedStickRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  /**
   * Where the app's own last pin left the list. The scroll event of that
   * write is not the reader's (see onListScroll); -1 until the first pin.
   */
  const pinnedScrollTopRef = useRef(-1);
  /** A scroll the app wrote itself (a pin or a row-size compensation). */
  const markOwnScroll = useCallback(() => {
    const el = listRef.current;
    if (el) pinnedScrollTopRef.current = el.scrollTop;
  }, []);
  /** State mirror of stickToBottom so the jump-to-bottom chip can re-render. */
  const [atBottom, setAtBottom] = useState(true);
  const writeStick = useCallback((stick: boolean, released = false) => {
    stickToBottomRef.current = stick;
    releasedStickRef.current = released;
    setAtBottom(stick);
  }, []);
  /** Tracks the active anchor restore; the snapshot map itself is module-level. */
  const pendingScrollRestoreRef = useRef<{
    sessionId: string;
    anchor?: TranscriptScrollAnchor;
    fallbackTop: number;
  } | null>(null);
  const cancelTranscriptNavigation = useCallback(() => {
    pendingScrollRestoreRef.current = null;
    cancelBottomJump();
  }, [cancelBottomJump]);
  const isRunning = session.status === "running";

  /**
   * Selection freeze: while the user is dragging a selection (or keeps one)
   * inside the transcript, pin a snapshot of events so stream/tool updates
   * cannot rewrite DOM under the caret and clear the browser highlight.
   *
   * Use a ref (not useState) to pin on pointerdown — a freeze setState mid-drag
   * would itself re-render and wipe the highlight we are trying to protect.
   * Thaw bumps freezeGen so the list catches up to the live stream.
   */
  const eventsRef = useRef(events);
  useLayoutEffect(() => {
    eventsRef.current = events;
  }, [events]);
  const selectingRef = useRef(false);
  const frozenEventsRef = useRef<SessionEvent[] | null>(null);
  const [freezeGen, setFreezeGen] = useState(0);
  void freezeGen;
  const displayEvents = frozenEventsRef.current ?? events;
  const selectionLocked = frozenEventsRef.current != null;
  /**
   * Liveness as the rail should see it during a selection. A live fold closes
   * when its turn settles, and the live thought card folds back to one line —
   * both would tear the DOM out from under a caret mid-copy. Freezing the flag
   * (the events are already frozen) keeps the open state as it was; thawing
   * re-evaluates and the fold collapses then.
   */
  const liveRunningRef = useRef(isRunning);
  useEffect(() => {
    if (selectionLocked) return;
    liveRunningRef.current = isRunning;
  }, [isRunning, selectionLocked]);
  const viewRunning = selectionLocked ? liveRunningRef.current : isRunning;
  const staffChat = isStaffChatSession(session);
  const resolvedStaff = staffIdentity ?? staffChatIdentity(session.label, agent.label);
  const staffName = resolvedStaff.name;
  const staffTitle = resolvedStaff.title;

  // Workspace file changes already live in the right-side Changed Files panel.
  // Keep them in the transcript/history data, but do not create an empty
  // collapsible "File" row after every turn in the conversation rail.
  const visibleEvents = useMemo(
    () => displayEvents.filter((event) => event.type !== "file_change"),
    [displayEvents],
  );
  const staffChatEvents = useMemo(
    () => selectStaffChatEvents(visibleEvents, session.id),
    [session.id, visibleEvents],
  );
  const staffConversationEvents = staffChat ? staffChatEvents : visibleEvents;
  const presentationItems = useMemo(
    () => buildMessagePresentation(staffConversationEvents, session.id),
    [session.id, staffConversationEvents],
  );
  /**
   * Flat render units (reply parts expanded). Consecutive thought+tool runs
   * collapse into one nested fold. Per-card expand remains; there is no
   * global "show every card" toggle. End-of-turn delivery cards interleave
   * after clustering, anchored before the next turn's opening card.
   */
  const renderUnits = useMemo<(TranscriptUnit | TurnDeliveryUnit | StaffTaskUnit)[]>(() => {
    const flat: { key: string; event: SessionEvent; index: number }[] = [];
    for (const item of presentationItems) {
      if (item.kind === "reply_group") {
        for (const part of item.parts) {
          const ev = part.event.event;
          const idx = part.event.index;
          flat.push({
            key: `u-${item.key}-${part.type}-${idx}`,
            event: ev,
            index: idx,
          });
        }
      } else {
        flat.push({
          key: item.key,
          event: item.event,
          index: item.index,
        });
      }
    }
    // Employee chat is a people-facing message stream. Technical traces stay
    // in the raw transcript and the worker session, never in this rail. The
    // one exception is the work card: a ledger projection merged in by task
    // creation time (same mechanism as delivery cards), never a transcript event.
    if (staffChat) {
      return mergeStaffTaskUnits(
        flat as StaffChatRowUnit[],
        staffConversationEvents,
        staffWork?.tasks ?? EMPTY_STAFF_TASKS,
      );
    }
    const clustered: TranscriptUnit[] = clusterActivityRuns(flat);
    const deliveries = buildTurnDeliveries(displayEvents, session.id, session.cwd, viewRunning);
    if (deliveries.length === 0) return clustered;
    const merged: (TranscriptUnit | TurnDeliveryUnit)[] = [];
    let di = 0;
    const pushDue = (minIndex: number) => {
      while (di < deliveries.length && deliveries[di]!.anchorIndex <= minIndex) {
        merged.push(deliveries[di]!);
        di += 1;
      }
    };
    for (const unit of clustered) {
      pushDue(unit.kind === "row" ? unit.index : unit.items[0]!.index);
      merged.push(unit);
    }
    pushDue(Number.MAX_SAFE_INTEGER);
    return merged;
  }, [
    presentationItems,
    displayEvents,
    session.id,
    session.cwd,
    staffChat,
    viewRunning,
    visibleEvents,
    staffWork?.tasks,
  ]);
  /** 员工任务的活状态：工作卡按 taskId 查这里（卡片本身只是渲染期投影）。 */
  const staffTasksById = useMemo(
    () => new Map((staffWork?.tasks ?? []).map((task) => [task.taskId, task] as const)),
    [staffWork?.tasks],
  );
  /** 用户还没发过第一句：首屏示例留着（员工的开场白来了也还在，收成一行）。 */
  const staffNeedsStarter = Boolean(
    staffChat &&
      staffWork &&
      // The empty state already carries the full starter; this compact row is
      // only for after the employee has spoken first.
      staffConversationEvents.length > 0 &&
      !staffConversationEvents.some((event) => event.type === "user_message"),
  );
  /**
   * Virtual window for long rails only. Short chats stay fully mounted (simpler
   * selection / stick-to-bottom). Threshold matches heavy tool-heavy sessions
   * (hundreds of cards) that otherwise freeze WebView2 on open.
   */
  const useVirtual = renderUnits.length >= 48;
  const isLongTranscript = useVirtual;
  const rowsRef = useRef<VirtualRowsHandle>(null);
  /** The mounted rows' geometry; inert while the list is short enough to mount whole. */
  const virtual = useMemo<VirtualRowsHandle>(
    () => ({
      offsetOf: (index) => rowsRef.current?.offsetOf(index) ?? 0,
      syncFromDom: () => rowsRef.current?.syncFromDom(),
      forceRemeasure: () => rowsRef.current?.forceRemeasure(),
      shiftSizes: (added) => rowsRef.current?.shiftSizes(added),
    }),
    [],
  );
  const renderUnitsRef = useRef(renderUnits);
  renderUnitsRef.current = renderUnits;
  /** Where this dialog is about to be scrolled: its first render mounts those rows, not the top ones. */
  const initialListTop = useLatestCallback(() => {
    const snap = readTranscriptScrollSnap(session.id);
    return !snap || snap.stickToBottom ? Number.MAX_SAFE_INTEGER : snap.scrollTop;
  });
  // 「加载更早」前插后的滚动复位（见 handleLoadOlder 的注释）。
  useLayoutEffect(() => {
    const pending = pendingPrependScrollRef.current;
    const el = listRef.current;
    if (!pending || !el) return;
    const index = renderUnits.findIndex((unit) => unitFirstEvent(unit) === pending.event);
    if (index === pending.index) return;
    pendingPrependScrollRef.current = null;
    if (index < 0) return;
    virtual.shiftSizes(index - pending.index);
    const settle = () => {
      const top = resolveVirtualUnitTop(index);
      if (top == null) return;
      el.scrollTop = top + pending.offset;
      markOwnScroll();
      virtual.syncFromDom();
    };
    settle();
    const frame = window.requestAnimationFrame(settle);
    return () => window.cancelAnimationFrame(frame);
  }, [markOwnScroll, renderUnits, virtual]);

  // ── 对话内查找(Ctrl F / 命令面板 marionette:open-find) ───────────────
  // v1 只搜主干卡(你/回复/计划/提问/交接/子代理/改动,见 conversationFind.ts);
  // thought/tool 在折叠簇内,簇开合是卡片局部 state,自动展开留待后续。
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findHitPos, setFindHitPos] = useState(0);
  const [findHitKey, setFindHitKey] = useState<string | null>(null);
  // 「在对话中定位」（图片查看器）：滚到那张卡所在的渲染单元并闪一下，1.4 秒后恢复。
  const [locateKey, setLocateKey] = useState<string | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const findMatches = useMemo(
    () => findConversationMatches(staffConversationEvents, findQuery),
    [findQuery, staffConversationEvents],
  );

  /** Actual content-space top for a virtual unit, calibrated against one mounted row. */
  const resolveVirtualUnitTop = useLatestCallback(
    (index: number, key?: string): number | null => {
      const el = listRef.current;
      if (!el) return null;
      const direct = key
        ? el.querySelector<HTMLElement>(`[data-unit-key="${CSS.escape(key)}"]`)
        : el.querySelector<HTMLElement>(`[data-unit-index="${index}"]`);
      if (direct) return transcriptUnitTop(el, direct);
      if (!useVirtual) return null;

      // Virtual rows outside the mounted window use the measured offset map.
      // Calibrate against one mounted row so spacer gaps / the older-history
      // button are included without duplicating the virtual list's math.
      const probe = el.querySelector<HTMLElement>("[data-unit-index]");
      const probeIndex = probe ? Number(probe.dataset.unitIndex) : NaN;
      const probeDelta =
        probe && Number.isFinite(probeIndex)
          ? transcriptUnitTop(el, probe) - virtual.offsetOf(probeIndex)
          : 0;
      return virtual.offsetOf(index) + probeDelta;
    },
  );

  const jumpToFindHit = useCallback(
    (pos: number) => {
      if (findMatches.length === 0) return;
      const wrapped = ((pos % findMatches.length) + findMatches.length) % findMatches.length;
      setFindHitPos(wrapped);
      const eventIndex = findMatches[wrapped]!;
      // 命中事件 → 覆盖它的渲染单元:行单元 index 精确相等,交付卡按锚点区间。
      let unitIdx = -1;
      let unitKey: string | null = null;
      for (let i = 0; i < renderUnits.length; i += 1) {
        const unit = renderUnits[i]!;
        const start =
          unit.kind === "activity"
            ? unit.items[0]!.index
            : unit.kind === "delivery"
              ? unit.anchorIndex
              : unit.index;
        if (start <= eventIndex) {
          unitIdx = i;
          unitKey = unit.key;
        } else break;
      }
      if (unitIdx < 0 || !unitKey) return;
      setFindHitKey(unitKey);
      const el = listRef.current;
      if (!el) return;
      cancelTranscriptNavigation();
      if (useVirtual) {
        const top = resolveVirtualUnitTop(unitIdx, unitKey);
        el.scrollTop = Math.max(0, (top ?? virtual.offsetOf(unitIdx)) - el.clientHeight / 4);
      } else {
        el.querySelector(`[data-unit-key="${CSS.escape(unitKey)}"]`)?.scrollIntoView({ block: "center" });
      }
    },
    [cancelTranscriptNavigation, findMatches, renderUnits, resolveVirtualUnitTop, useVirtual, virtual],
  );
  // 经 ref 转发跳转:findMatches 每次流式更新都会变,直接进 effect 依赖会在
  // 流式期间反复劫持滚动位置。
  const findJumpRef = useRef(jumpToFindHit);
  useLayoutEffect(() => {
    findJumpRef.current = jumpToFindHit;
  });

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindHitKey(null);
  }, []);

  // 查询/开关变化:回到第一个命中并跳过去(经 ref,不随流式重跳)。
  useEffect(() => {
    if (!findOpen) return;
    if (findQuery.trim() && findMatches.length > 0) findJumpRef.current(0);
    else setFindHitKey(null);
    setFindHitPos(0);
    // eslint 化的窄依赖是有意的:findMatches/jump 随转录流式更新,不该触发重跳。
  }, [findOpen, findQuery, findMatches.length]);

  useEffect(() => {
    const onOpenFind = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      // 主窗/撕窗/分屏各挂一份监听:只响应召唤自己这个会话的事件。
      if (detail?.sessionId && detail.sessionId !== session.id) return;
      setFindOpen(true);
      setFindHitPos(0);
    };
    window.addEventListener("marionette:open-find", onOpenFind as EventListener);
    return () => window.removeEventListener("marionette:open-find", onOpenFind as EventListener);
  }, [session.id]);

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const t = useT();
  // Soft names the user's card in the UI language (canvas "你"); Classic keeps "You".
  const softStyle = useSoftStyle();
  const uiLocale = useLocale();
  const youLabel = softStyle && uiLocale.startsWith("zh") ? "你" : "You";
  /** User-toggled tool cards only — never store force-open (running) keys here. */
  const [expandedToolKeys, setExpandedToolKeys] = useState<Set<string>>(() => new Set());
  /** Delivery cards the user undid this session — survives virtual remounts. */
  const [undoneDeliveryKeys, setUndoneDeliveryKeys] = useState<Set<string>>(() => new Set());
  /** User-expanded thought cards (lazy body mount). */
  const [expandedThoughtKeys, setExpandedThoughtKeys] = useState<Set<string>>(() => new Set());
  /** Last row the user opened — only that body plays the reveal, never a remount. */
  const justOpenedRef = useRef<{ key: string; at: number } | null>(null);
  /**
   * Explicit detail-fold choices, independent of the live timeline above.
   * Bodies stay closed until clicked and reset when the turn ends.
   */
  const [activityFoldPins, setActivityFoldPins] = useState<Map<string, boolean>>(
    () => new Map(),
  );
  const [expandedKindKeys, setExpandedKindKeys] = useState<Set<string>>(() => new Set());
  const previousRunningRef = useRef(viewRunning);
  useEffect(() => {
    const finished = previousRunningRef.current && !viewRunning;
    previousRunningRef.current = viewRunning;
    if (!finished) return;
    setActivityFoldPins(new Map());
    setExpandedKindKeys(new Set());
    setExpandedThoughtKeys(new Set());
    setExpandedToolKeys(new Set());
  }, [viewRunning]);

  /** toolKey set that was force-open (working/stall) on the previous events pass. */
  const prevForcedToolKeysRef = useRef<Set<string>>(new Set());

  /**
   * Trailing run keeps the live chart (clock + thought preview) until a
   * Reply or idle follows. Then the chart hides with the fold — click the
   * tally to see the same occupancy freeze-frame. Selections freeze
   * liveness, see `viewRunning`.
   */
  const tailFoldKey = useMemo(() => tailActivityFoldKey(renderUnits), [renderUnits]);

  // After send: last card is still You → show ghost "Waiting for agent…"
  const lastVisible = visibleEvents[visibleEvents.length - 1];
  const lastConversationEvent =
    staffConversationEvents[staffConversationEvents.length - 1];
  const awaitingFirstChunk =
    isRunning &&
    (staffChat
      ? staffChatAwaitingReply(staffChatEvents, true)
      : !lastVisible ||
        lastVisible.type === "user_message" ||
        lastVisible.type === "handoff_prepared");

  // StallBanner owns its own clock so transcript cards are not re-rendered every
  // 2s (that rebuild wiped browser text selection). Tool stall styling uses
  // lastActivityAt snapshots when events update, not a parent ticker.
  const processAlive = sessionProcessAlive(session.status);
  const openTool = useMemo(() => {
    // Live nested agents still own the process after the parent turn
    // completes (Grok background spawn). Ignore orphan tools once parked.
    for (let i = visibleEvents.length - 1; i >= 0; i -= 1) {
      const e = visibleEvents[i]!;
      if (e.type !== "tool_call") continue;
      if (isLiveSubagentEvent(e, { processAlive })) return e;
      if (isRunning && isToolInProgress(e.status)) return e;
    }
    return null;
  }, [isRunning, processAlive, visibleEvents]);
  const openToolIsSubagent = Boolean(
    openTool && isSubagentTool(openTool.toolName, openTool.title, openTool.input),
  );

  // When a shell/subagent tool leaves force-open (running → done), drop any
  // sticky expand key. Browsers fire <details onToggle> on controlled open,
  // which used to leave the card permanently expanded after completion.
  useEffect(() => {
    const forcedNow = new Set<string>();
    for (let i = 0; i < visibleEvents.length; i += 1) {
      const e = visibleEvents[i]!;
      if (e.type !== "tool_call") continue;
      if (!isToolInProgress(e.status)) continue;
      if (!isLongRunningToolKind(e)) continue;
      forcedNow.add(toolExpandKey(e, i));
    }
    const prev = prevForcedToolKeysRef.current;
    const released: string[] = [];
    for (const k of prev) {
      if (!forcedNow.has(k)) released.push(k);
    }
    prevForcedToolKeysRef.current = forcedNow;
    if (released.length === 0) return;
    setExpandedToolKeys((current) => {
      let changed = false;
      const next = new Set(current);
      for (const k of released) {
        if (next.delete(k)) changed = true;
      }
      return changed ? next : current;
    });
  }, [visibleEvents]);
  const midTurn = isRunning && !awaitingFirstChunk;
  // Mount banner only while a turn is live; it returns null when healthy mid-turn.
  const showStallBanner = isRunning && !staffChat;

  // Content fingerprint — only real transcript changes should pin-scroll (never a clock tick / health).
  const scrollKey = useMemo(() => {
    const last = staffChat ? lastConversationEvent : lastVisible;
    const lastSig = last
      ? `${last.type}:${last.createdAt}:${"text" in last ? String(last.text).length : ""}:${"status" in last ? last.status : ""}`
      : "empty";
    const count = staffChat ? staffConversationEvents.length : visibleEvents.length;
    return `${session.id}|c|${count}|${lastSig}|wait:${awaitingFirstChunk}`;
  }, [
    awaitingFirstChunk,
    lastConversationEvent,
    lastVisible,
    session.id,
    staffChat,
    staffConversationEvents.length,
    visibleEvents.length,
  ]);

  const prevAwaitingRef = useRef(false);
  const awaitingRef = useRef(awaitingFirstChunk);
  awaitingRef.current = awaitingFirstChunk;

  const liveAskPromptId = streamPrompt?.liveAsk?.requestId ?? null;
  const livePlanPromptId = streamPrompt?.livePlan?.requestId ?? null;
  const prevLivePromptRef = useRef<string | null>(null);

  // Own send → jump back to live tail (even if you were reading history).
  useEffect(() => {
    if (awaitingFirstChunk && !prevAwaitingRef.current) {
      writeStick(true);
    }
    prevAwaitingRef.current = awaitingFirstChunk;
  }, [awaitingFirstChunk, writeStick]);

  // A live Ask/Plan card lands at the tail and the composer hides for it, so
  // the card is the only surface left to answer on. Pin the rail down when a
  // prompt becomes live; otherwise a reader who had scrolled up sees the
  // composer vanish with the options still below the fold.
  useEffect(() => {
    const liveId = liveAskPromptId ?? livePlanPromptId;
    const became = Boolean(liveId) && liveId !== prevLivePromptRef.current;
    prevLivePromptRef.current = liveId;
    if (!became) return;
    writeStick(true);
    const frame = window.requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [liveAskPromptId, livePlanPromptId, writeStick]);

  const rememberScrollSnapFor = useCallback((sessionId: string) => {
    const el = listRef.current;
    if (!el) return;
    // At the live tail the card identity is irrelevant: rememberScrollSnap is
    // called on every stream tick and scanning every mounted row there forced
    // a full layout read while the next chunk was already waiting.
    const anchor = stickToBottomRef.current
      ? undefined
      : captureScrollAnchor(mountedTranscriptUnitRects(el), el.scrollTop);
    rememberTranscriptScrollSnap(
      sessionId,
      captureScrollSnap(el, stickToBottomRef.current, anchor),
    );
  }, []);
  const rememberScrollSnap = useCallback(
    () => rememberScrollSnapFor(session.id),
    [rememberScrollSnapFor, session.id],
  );

  const resolveRestoredAnchorTop = useLatestCallback(
    (anchor: TranscriptScrollAnchor): number | null => {
      let index = anchor.index;
      if (anchor.key) {
        const keyedIndex = renderUnits.findIndex((unit) => unit.key === anchor.key);
        if (keyedIndex >= 0) index = keyedIndex;
      }
      const top = resolveVirtualUnitTop(index, anchor.key);
      return resolveScrollAnchorTop(anchor, () => top ?? undefined) ?? null;
    },
  );

  const restorePendingScroll = useLatestCallback(() => {
    const pending = pendingScrollRestoreRef.current;
    const el = listRef.current;
    if (!pending || pending.sessionId !== session.id || !el) return;
    if (stickToBottomRef.current) {
      pendingScrollRestoreRef.current = null;
      return;
    }
    const top =
      (pending.anchor ? resolveRestoredAnchorTop(pending.anchor) : null) ??
      pending.fallbackTop;
    const next = Math.max(0, top);
    if (Math.abs(el.scrollTop - next) > 0.5) {
      el.scrollTop = next;
      lastScrollTopRef.current = el.scrollTop;
    }
  });

  // Capture the old session against its own layout id before a tab switch (or
  // a surface-tab unmount) swaps the transcript DOM out from under the list.
  useLayoutEffect(() => {
    const mountedSessionId = session.id;
    return () => rememberScrollSnapFor(mountedSessionId);
  }, [rememberScrollSnapFor, session.id]);

  // Switching dialog → restore that tab's camera. First visit / last-seen-at-tail
  // pins to the live end. Always-jump-to-tail used to fire once against 48px
  // virtual estimates, then real card heights grew and left the reader at the top.
  // Also drop leftover text selection so QuoteOverlay chrome / WebView2
  // selection ghosts cannot hide the next dialog's transcript until a click.
  useLayoutEffect(() => {
    cancelBottomJump();
    const el = listRef.current;
    const snap = readTranscriptScrollSnap(session.id);
    const anchorTop =
      snap && !snap.stickToBottom && snap.anchor
        ? resolveRestoredAnchorTop(snap.anchor)
        : null;
    const mode = el
      ? applyScrollSnap(el, snap, anchorTop ?? undefined)
      : !snap || snap.stickToBottom
        ? "bottom"
        : "offset";
    pendingScrollRestoreRef.current =
      mode === "offset"
        ? {
            sessionId: session.id,
            anchor: snap?.anchor,
            fallbackTop: snap?.scrollTop ?? 0,
          }
        : null;
    writeStick(mode === "bottom");
    if (el) lastScrollTopRef.current = el.scrollTop;
    virtual.syncFromDom();
    selectingRef.current = false;
    frozenEventsRef.current = null;
    setFreezeGen((g) => g + 1);
    setExpandedToolKeys(new Set());
    setExpandedThoughtKeys(new Set());
    setActivityFoldPins(new Map());
    setExpandedKindKeys(new Set());
    prevAwaitingRef.current = awaitingRef.current;
    window.getSelection()?.removeAllRanges();
  }, [cancelBottomJump, resolveRestoredAnchorTop, session.id, virtual.syncFromDom, writeStick]);

  // Freeze transcript DOM while selecting so stream ticks cannot clear the highlight.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;

    const selectionInList = (): boolean => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
      const anchor = sel.anchorNode;
      const focus = sel.focusNode;
      return Boolean(
        (anchor && list.contains(anchor)) || (focus && list.contains(focus)),
      );
    };

    /** Pin without setState — safe mid-drag. */
    const freeze = () => {
      if (!frozenEventsRef.current) {
        frozenEventsRef.current = eventsRef.current;
      }
    };
    /** Drop the pin; re-render only if we actually were frozen. */
    const thaw = () => {
      selectingRef.current = false;
      if (!frozenEventsRef.current) return;
      frozenEventsRef.current = null;
      setFreezeGen((g) => g + 1);
    };
    const sync = () => {
      if (selectingRef.current || selectionInList()) freeze();
      else thaw();
    };

    let pendingSelect: {
      pointerId: number;
      x: number;
      y: number;
    } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!(e.target instanceof Element) || !list.contains(e.target)) return;
      // Buttons/inputs/summary chrome — never freeze on chrome clicks.
      if (
        e.target.closest(
          "button, a, input, textarea, select, summary, .quote-pop, .quote-draft, .quote-pin, .event-card__edit-form",
        )
      ) {
        return;
      }
      // A click is not a text drag. Freezing on pointerdown made every plain
      // click thaw into a fresh stream render on pointerup, which could move
      // the transcript by a few pixels. Arm selection only after real motion.
      pendingSelect = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
    };
    const onPointerMove = (e: PointerEvent) => {
      const pending = pendingSelect;
      if (!pending || e.pointerId !== pending.pointerId) return;
      if ((e.buttons & 1) === 0) {
        pendingSelect = null;
        return;
      }
      if (!isSelectionDrag(pending.x, pending.y, e.clientX, e.clientY)) return;
      pendingSelect = null;
      selectingRef.current = true;
      cancelTranscriptNavigation();
      freeze();
    };
    const finishPointer = () => {
      pendingSelect = null;
      if (!selectingRef.current && !frozenEventsRef.current) return;
      selectingRef.current = false;
      // Browser finalizes the range after pointerup.
      window.requestAnimationFrame(sync);
    };
    const onSelectionChange = () => {
      // Mid-drag: keep freeze. Idle: freeze only while a range remains in list.
      if (selectingRef.current) {
        freeze();
        return;
      }
      sync();
    };

    // Capture so we pin before a stream paint lands in the same frame.
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", finishPointer, true);
    document.addEventListener("pointercancel", finishPointer, true);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", finishPointer, true);
      document.removeEventListener("pointercancel", finishPointer, true);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [cancelTranscriptNavigation, session.id]);

  const onListScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const before = lastScrollTopRef.current;
    const scrolledDown = el.scrollTop >= before - 0.5;
    // The event for a pin the app wrote itself. By the time it arrives, the
    // next chunk may already have grown below that pin — content the pin is
    // about to catch, not the reader leaving. Judged by distance alone it
    // unstuck the list mid-stream, and the rest of the reply streamed on
    // below the fold (4,450px of it on a 32ms cadence).
    // One write, one event: a later scroll at the same place is the reader's.
    const ownPin = isOwnScrollEvent(el.scrollTop, pinnedScrollTopRef.current);
    pinnedScrollTopRef.current = -1;
    // Following, and the view did not go up: content changed length under it
    // (a fold clamps the offset by a few pixels, a page of room opens below).
    // However far that leaves the end, nobody scrolled away. The place it is
    // measured from stays, so a slow scrollbar drag still adds up to leaving.
    if (!ownPin && stickToBottomRef.current && el.scrollTop > before - TRANSCRIPT_RESTICK_PX) {
      if (el.scrollTop > before) lastScrollTopRef.current = el.scrollTop;
      return;
    }
    lastScrollTopRef.current = el.scrollTop;
    if (ownPin) return;
    // A scroll that is not the app's own while a jump glides: the reader took
    // the camera, so the glide lets go (Rune: a hand leaves Glide at once).
    if (bottomJumpFrameRef.current != null || followRef.current) cancelBottomJump();
    const dist = distanceFromTranscriptBottom(el);
    const wasStuck = stickToBottomRef.current;
    const next = applyTranscriptStickOnScroll(
      { stickToBottom: wasStuck, released: releasedStickRef.current },
      // Coming down, the end is the end of the content, not of the room under it.
      scrolledDown ? Math.max(0, dist - spareHeightRef.current) : dist,
      scrolledDown,
      bottomJumpUntilRef.current > Date.now(),
    );
    stickToBottomRef.current = next.stickToBottom;
    releasedStickRef.current = next.released;
    if (next.stickToBottom !== wasStuck) setAtBottom(next.stickToBottom);
    // Once the reader scrolls well above a finished turn's leftover headroom,
    // clear the offscreen spacer silently (zero visible shift).
    if (
      !viewRunningRef.current &&
      !next.stickToBottom &&
      spareHeightRef.current > 0 &&
      dist > spareHeightRef.current + 20
    ) {
      setSpare(0);
    }
    // Do not query every row here. Snapshots are captured at wheel-up,
    // explicit navigation, and unmount; a 60-120Hz layout scan during stream
    // pinning was itself a jank source.
  }, [cancelBottomJump]);

  // 滚轮朝上立刻进入 released 持守：后续 scroll 在离开 80px 区之前不得回贴。
  // 2026-11-13 只把 stick 置 false，onListScroll 仍按 80px 写回 true，
  // 布局效应再把这一格吃掉。触控板每帧几像素，永远出不了区。
  const onListWheelUp = useCallback((e: ReactWheelEvent) => {
    cancelTranscriptNavigation();
    const next = applyTranscriptStickOnWheelUp(
      { stickToBottom: stickToBottomRef.current, released: releasedStickRef.current },
      e.deltaY,
    );
    if (
      next.stickToBottom === stickToBottomRef.current &&
      next.released === releasedStickRef.current
    ) {
      return;
    }
    stickToBottomRef.current = next.stickToBottom;
    releasedStickRef.current = next.released;
    setAtBottom(next.stickToBottom);
    rememberScrollSnap();
  }, [cancelTranscriptNavigation, rememberScrollSnap]);

  /**
   * Room under the last card while the view follows a turn (see stepFollow).
   * It takes up the difference between the view's even movement and content
   * that arrives in lines and cards, and what a folding card gives back. When
   * the turn ends it stays: pulling the finished answer down would move it
   * under the reader's eyes. Jump-to-bottom, switching dialogs or scrolling
   * away clears it.
   */
  const spareRef = useRef<HTMLDivElement>(null);
  const spareHeightRef = useRef(0);
  const viewRunningRef = useRef(viewRunning);
  viewRunningRef.current = viewRunning;
  const setSpare = (height: number) => {
    const node = spareRef.current;
    const next = Math.max(0, Math.round(height));
    if (!node || next === spareHeightRef.current) return;
    spareHeightRef.current = next;
    node.style.height = `${next}px`;
  };
  useEffect(() => {
    // Another dialog: none of this one's room carries over.
    stopFollow();
    setSpare(0);
  }, [session.id, stopFollow]);

  const jumpToBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    cancelBottomJump();
    // Explicit jump lands on the true end of content, not below leftover headroom.
    setSpare(0);
    const token = bottomJumpTokenRef.current;
    bottomJumpUntilRef.current = Date.now() + 700;
    pendingScrollRestoreRef.current = null;
    stickToBottomRef.current = true;
    releasedStickRef.current = false;
    virtual.forceRemeasure();

    // Port of Rune's Tx::scroll_to_bottom: a GLIDE spring (0.32s, critically
    // damped) toward the bottom, retargeted every frame so rows still being
    // measured extend the trip instead of cutting it short; a trip longer
    // than two viewports cuts first (`GLIDE_REACH`) and glides the rest.
    const viewport = el.clientHeight || 1;
    const bottomOf = (list: HTMLElement) => Math.max(0, list.scrollHeight - list.clientHeight);
    if (bottomOf(el) - el.scrollTop > GLIDE_REACH * viewport) {
      el.scrollTop = bottomOf(el) - GLIDE_REACH * viewport;
      pinnedScrollTopRef.current = el.scrollTop;
      lastScrollTopRef.current = el.scrollTop;
      virtual.syncFromDom();
    }

    const omega = (2 * Math.PI) / GLIDE_SECONDS;
    let velocity = 0;
    let last = performance.now();
    let landedFrames = 0;
    const step = () => {
      if (token !== bottomJumpTokenRef.current) return;
      const list = listRef.current;
      if (!list) {
        bottomJumpUntilRef.current = 0;
        return;
      }
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const target = bottomOf(list);
      // Critically damped spring sampled on the displacement (offset − target).
      const x = list.scrollTop - target;
      const decay = Math.exp(-omega * dt);
      const glideV = velocity;
      velocity = (glideV - omega * (glideV + omega * x) * dt) * decay;
      const displacement = (x + (glideV + omega * x) * dt) * decay;

      if (Math.abs(displacement) < GLIDE_LAND && Math.abs(velocity) < 40 * GLIDE_LAND) {
        // Landed: hand the camera back to the pin. A few frames of pinning
        // absorb rows measured while the glide was running.
        list.scrollTop = list.scrollHeight;
        pinnedScrollTopRef.current = list.scrollTop;
        lastScrollTopRef.current = list.scrollTop;
        stickToBottomRef.current = true;
        releasedStickRef.current = false;
        virtual.syncFromDom();
        landedFrames += 1;
        if (landedFrames >= 3) {
          bottomJumpFrameRef.current = null;
          bottomJumpUntilRef.current = 0;
          writeStick(true);
          rememberScrollSnap();
          return;
        }
      } else {
        list.scrollTop = Math.max(0, Math.min(target, target + displacement));
        pinnedScrollTopRef.current = list.scrollTop;
        lastScrollTopRef.current = list.scrollTop;
        bottomJumpUntilRef.current = Date.now() + 400;
      }
      bottomJumpFrameRef.current = window.requestAnimationFrame(step);
    };
    bottomJumpFrameRef.current = window.requestAnimationFrame(step);
  }, [cancelBottomJump, rememberScrollSnap, virtual.forceRemeasure, virtual.syncFromDom, writeStick]);

  // Stick to bottom only while the user is already near the end (chat apps pattern).
  // Never key this off the activity clock / health — that caused jump/flicker bugs.
  // Never while selection is locked — scroll jumps clear the caret/highlight.
  // Re-pin when virtual measurements (totalSize) or row count change — a single
  // post-paint pin against estimate heights is what sent tab-restores to the top.
  const writeOwnScroll = (el: HTMLElement, top: number) => {
    el.scrollTop = top;
    // Read back: the browser may clamp the write.
    pinnedScrollTopRef.current = el.scrollTop;
    lastScrollTopRef.current = el.scrollTop;
  };
  /** Where the content ends, without the room under it. A short list is shorter than its scrollHeight. */
  const contentHeight = (el: HTMLElement) => {
    const spare = spareRef.current;
    if (!spare) return Math.max(0, el.scrollHeight - spareHeightRef.current);
    return spare.offsetTop + (Number.parseFloat(getComputedStyle(el).paddingBottom) || 0);
  };
  /** Give the list enough room for the view to be at `at`. In coarse steps: it is below the edge, nobody sees it. */
  const makeRoom = (el: HTMLElement, natural: number, at: number) => {
    const needed = Math.ceil(Math.max(0, at + el.clientHeight - natural) / 64) * 64;
    const reserve = viewRunningRef.current && natural > el.clientHeight / 2 ? followReserve(el.clientHeight) : 0;
    setSpare(Math.max(needed, reserve));
  };
  const placeAt = (el: HTMLElement, natural: number, at: number) => {
    const state = followRef.current;
    followRef.current = {
      at: Math.max(0, at),
      velocity: 0,
      rate: state?.rate ?? 0,
      smoothRate: state?.smoothRate ?? 0,
      natural,
    };
    makeRoom(el, natural, Math.max(0, at));
    writeOwnScroll(el, Math.max(0, at));
  };
  /**
   * Account for what happened to the list since the last step, and put the
   * view where it was: rows measured above it moved it, content that shrank
   * let the browser pull it up. False when the reader has the list.
   */
  const reconcileFollow = (el: HTMLElement, state: FollowState, natural: number): boolean => {
    const moved = el.scrollTop - state.at;
    if (Math.abs(moved) > 1.5) {
      const clamped = moved < 0 && distanceFromTranscriptBottom(el) < 2;
      if (!clamped) {
        if (readerMovedUpUnreported(el, lastScrollTopRef.current)) return false;
        state.at = el.scrollTop;
        state.natural += moved;
      }
    }
    makeRoom(el, natural, state.at);
    if (Math.abs(el.scrollTop - state.at) > 1.5) writeOwnScroll(el, state.at);
    return true;
  };
  const followLastRef = useRef(0);
  const followFrame = useLatestCallback(() => {
    followFrameRef.current = null;
    const el = listRef.current;
    const state = followRef.current;
    if (!el || !state || selectionLocked || !stickToBottomRef.current) return;
    const natural = contentHeight(el);
    if (!reconcileFollow(el, state, natural)) return;
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - followLastRef.current) / 1000));
    followLastRef.current = now;
    const streaming = viewRunningRef.current;
    const next = stepFollow(state, { natural, clientHeight: el.clientHeight, dt, streaming });
    followRef.current = next;
    if (next.at !== state.at) {
      makeRoom(el, natural, next.at);
      writeOwnScroll(el, next.at);
    }
    if (streaming || next.velocity > 1) followFrameRef.current = window.requestAnimationFrame(followFrame);
  });
  /**
   * Keep the end of the list in view. The first time, after a trip too long to
   * watch, and when nobody is watching it is simply put there; otherwise
   * followFrame moves it, and this only keeps the place between two frames.
   */
  const pinToBottom = useLatestCallback(() => {
    const el = listRef.current;
    if (!el || el.clientHeight === 0) return;
    // The reader is already on the way up: their scroll event decides.
    if (readerMovedUpUnreported(el, lastScrollTopRef.current)) return;
    const natural = contentHeight(el);
    const state = followRef.current;
    const still = prefersReducedMotion();
    const reserve = viewRunningRef.current && !still ? followReserve(el.clientHeight) : 0;
    if (!state) {
      // Opening a dialog lands at its end. A reader coming back to the end of
      // a running turn is there already: go on from where they are.
      const end = natural - el.clientHeight;
      placeAt(el, natural, viewRunningRef.current && el.scrollTop > end - 100 ? el.scrollTop : end);
    } else {
      if (!reconcileFollow(el, state, natural)) return;
      const gap = natural - el.clientHeight - state.at;
      if (
        -gap > followRoomLimit(el.clientHeight) ||
        gap > el.clientHeight * 1.5 ||
        (gap > 0 && (still || document.hidden || isRevealSettled()))
      ) {
        placeAt(el, natural, natural + reserve - el.clientHeight);
      }
    }
    if (followFrameRef.current == null && !still) {
      const ahead = followRef.current!;
      if (viewRunningRef.current || natural - el.clientHeight - ahead.at > 0.5) {
        followLastRef.current = performance.now();
        followFrameRef.current = window.requestAnimationFrame(followFrame);
      }
    }
  });

  /** After rows changed or measured: keep the tail (or the place being restored) where it belongs. */
  const followTail = useLatestCallback(() => {
    if (selectionLocked) return;
    // A jump-to-bottom glide owns the camera until it lands (Rune's Glide mode:
    // the viewport does not follow its content while it glides).
    if (bottomJumpFrameRef.current != null) return;
    if (!listRef.current) return;
    if (!stickToBottomRef.current) {
      restorePendingScroll();
      return;
    }
    pinToBottom();
    rememberScrollSnap();
  });
  useLayoutEffect(followTail, [followTail, scrollKey, selectionLocked, session.id]);

  // Non-virtual cards (markdown / images) grow after first layout. Observe
  // children so a tail pin survives that growth the same way ClippedBody does.
  const pinIfNeeded = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    if (selectionLocked) return;
    // While a glide runs, the glide frame owns the offset (see jumpToBottom).
    if (bottomJumpFrameRef.current != null) return;
    if (!stickToBottomRef.current) {
      restorePendingScroll();
      return;
    }
    pinToBottom();
  }, [pinToBottom, restorePendingScroll, selectionLocked]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    pinIfNeeded();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(pinIfNeeded);
    ro.observe(el);
    for (const child of el.children) {
      if (child !== spareRef.current) ro.observe(child);
    }
    return () => ro.disconnect();
  }, [session.id, renderUnits.length, pinIfNeeded]);

  /**
   * The reader sends: the dialog goes to its end, where the You card lands and
   * the reply streams under it — wherever they were reading. Everything the
   * agent does on its own still leaves a reader who scrolled up where they
   * are. (Until 2026-12-10 nothing did this; a message sent while reading
   * higher up landed out of sight.)
   */
  const latestPromptKey = useMemo(() => {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.type === "user_message" && !event.synthetic) return event.messageId ?? event.createdAt;
    }
    return "";
  }, [events]);
  /**
   * When the turn now running began (the last prompt's time), and when each
   * reply's footer settled. A reply's footer — route, time, tokens, fork and
   * copy — belongs to a finished answer: while its turn still runs it stays
   * away, instead of keeping the streaming card company and re-laying out
   * under every chunk; when the turn ends it fades in once. Footers that
   * were already settled when the card mounted (history, a remount) just
   * show, with no animation.
   */
  const currentTurnStartedAt = useMemo(() => {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.type === "user_message" && !event.synthetic) return Date.parse(event.createdAt) || 0;
    }
    return 0;
  }, [events]);
  const footerSettleRef = useRef(new Map<string, number>());
  const footerState = (key: string, createdAt: string, stamped: boolean): "hidden" | "arriving" | "shown" => {
    const inRunningTurn = viewRunning && !stamped && (Date.parse(createdAt) || 0) >= currentTurnStartedAt;
    const settled = footerSettleRef.current;
    if (inRunningTurn) {
      settled.set(key, -1);
      return "hidden";
    }
    const at = settled.get(key);
    if (at === -1) {
      // The turn ended while the page was hidden (minimized / tray): the
      // footer belongs to a finished answer the moment the user comes back —
      // it just appears, no unfold. See lib/revealCatchUp.ts.
      if (isRevealSettled()) {
        settled.set(key, performance.now() - 600);
        return "shown";
      }
      settled.set(key, performance.now());
      return "arriving";
    }
    if (at != null && performance.now() - at < 600) return "arriving";
    return "shown";
  };
  const seenPromptRef = useRef<{ sessionId: string; key: string } | null>(null);
  /**
   * The prompt that just landed while this dialog showed, lit for a moment
   * (Rune's arrival glow, arrivals.rs): it says "this is what you sent" without
   * the card growing or sliding in. History, a dialog opened or switched to,
   * and earlier pages land as they are.
   */
  const [arrivedPrompt, setArrivedPrompt] = useState<string | null>(null);
  useEffect(() => {
    if (!arrivedPrompt) return;
    const timer = window.setTimeout(() => setArrivedPrompt(null), 1000);
    return () => window.clearTimeout(timer);
  }, [arrivedPrompt]);
  useLayoutEffect(() => {
    const seen = seenPromptRef.current;
    // First look at a dialog (opened, switched to, restored): it stays where it was.
    if (!seen || seen.sessionId !== session.id || seen.key === latestPromptKey) {
      seenPromptRef.current = { sessionId: session.id, key: latestPromptKey };
      return;
    }
    seenPromptRef.current = { sessionId: session.id, key: latestPromptKey };
    if (latestPromptKey) setArrivedPrompt(`${session.id}:${latestPromptKey}`);
    // Already at the end: the You card lands there by itself, nothing to move.
    if (!stickToBottomRef.current) {
      cancelTranscriptNavigation();
      // Glide to the end (Rune's scroll_to_bottom): the You card is in this
      // commit already, so the trip targets it and lands on it.
      jumpToBottom();
    }
  }, [cancelTranscriptNavigation, jumpToBottom, latestPromptKey, session.id]);

  // Outline jump when the target card is not mounted (virtual window).
  useEffect(() => {
    const onJump = (ev: Event) => {
      const id = (ev as CustomEvent<{ id?: string }>).detail?.id;
      if (!id || !listRef.current) return;
      const idx = renderUnits.findIndex(
        (u) =>
          u.kind === "row" &&
          u.event.type === "user_message" &&
          userMessageAnchorId(u.event) === id
      );
      if (idx < 0) return;
      cancelTranscriptNavigation();
      writeStick(false);
      const resolved = useVirtual ? resolveVirtualUnitTop(idx) : null;
      const top = useVirtual ? (resolved ?? virtual.offsetOf(idx)) - 24 : 0;
      if (useVirtual) {
        listRef.current.scrollTop = Math.max(0, top);
      }
      // After the window mounts the card, flash it.
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const el = document.getElementById(id);
          if (!el) return;
          el.scrollIntoView({ behavior: "smooth", block: "start" });
          el.classList.add("is-outline-flash");
          window.setTimeout(() => el.classList.remove("is-outline-flash"), 900);
        });
      });
    };
    window.addEventListener("marionette-outline-jump", onJump);
    return () => window.removeEventListener("marionette-outline-jump", onJump);
  }, [cancelTranscriptNavigation, renderUnits, resolveVirtualUnitTop, useVirtual, virtual.offsetOf, writeStick]);

  // 图片查看器的「在对话中定位」：滚到该图最近一次出现的那张卡（或它所在的过程卡）并闪一下。
  useEffect(() => {
    const onLocate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sessionId?: string; ref?: SeenImageRef }>).detail;
      if (!detail?.ref || detail.sessionId !== session.id) return;
      const locateEvents = staffChat ? staffConversationEvents : visibleEvents;
      const eventIndex = findSeenEventIndex(locateEvents, detail.ref);
      if (eventIndex < 0) {
        showToast({ text: t("seenImages.locateMissing"), tone: "info" });
        return;
      }
      // 与查找命中同一套：渲染单元按起始事件下标排序，取最后一个起点不超过目标的单元。
      let unitIdx = -1;
      let unitKey: string | null = null;
      for (let i = 0; i < renderUnits.length; i += 1) {
        const unit = renderUnits[i]!;
        const start =
          unit.kind === "activity"
            ? unit.items[0]!.index
            : unit.kind === "delivery"
              ? unit.anchorIndex
              : unit.index;
        if (start <= eventIndex) {
          unitIdx = i;
          unitKey = unit.key;
        } else break;
      }
      const el = listRef.current;
      if (unitIdx < 0 || !unitKey || !el) return;
      cancelTranscriptNavigation();
      writeStick(false);
      setLocateKey(unitKey);
      if (useVirtual) {
        const top = resolveVirtualUnitTop(unitIdx, unitKey);
        el.scrollTop = Math.max(0, (top ?? virtual.offsetOf(unitIdx)) - el.clientHeight / 4);
      } else {
        el.querySelector(`[data-unit-key="${CSS.escape(unitKey)}"]`)?.scrollIntoView({ block: "center" });
      }
      const key = unitKey;
      window.setTimeout(() => setLocateKey((cur) => (cur === key ? null : cur)), 1400);
    };
    window.addEventListener("marionette-locate-seen", onLocate);
    return () => window.removeEventListener("marionette-locate-seen", onLocate);
  }, [
    renderUnits,
    session.id,
    staffChat,
    staffConversationEvents,
    t,
    useVirtual,
    cancelTranscriptNavigation,
    resolveVirtualUnitTop,
    virtual.offsetOf,
    visibleEvents,
    writeStick,
  ]);

  return (
    // Relative paths in agent text resolve against this dialog's project root.
    <LinkCwdContext.Provider value={session.cwd || null}>
    <div className={staffChat ? "clean-surface clean-surface--staff-chat" : "clean-surface"}>
      {agent.id === "web-chatgpt" && (
      <div className="clean-surface__tools">
          <label className="web-reply-width-control" title={t("session.webReplyWidthTitle", { n: webReplyWidthPercent })}>
            <input
              type="range"
              min={25}
              max={100}
              step={1}
              value={webReplyWidthPercent}
              aria-label={t("session.webReplyWidth")}
              onChange={(event) => {
                const value = Number(event.currentTarget.value);
                onWebReplyWidthChange?.(value);
              }}
            />
            <output>{webReplyWidthPercent}%</output>
          </label>
      </div>
      )}
      <div className={findOpen ? "clean-surface__body is-finding" : "clean-surface__body"}>
      {findOpen && (
        <div className="find-bar" role="search">
          <Search size={12} aria-hidden />
          <input
            ref={findInputRef}
            className="find-bar__input"
            type="text"
            value={findQuery}
            placeholder={t("find.placeholder")}
            aria-label={t("find.placeholder")}
            autoFocus
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                closeFind();
              } else if (event.key === "Enter") {
                event.preventDefault();
                findJumpRef.current(findHitPos + (event.shiftKey ? -1 : 1));
              }
            }}
          />
          <span
            className={`find-bar__count${findQuery.trim() && findMatches.length === 0 ? " is-empty" : ""}`}
            title={t("find.hint")}
          >
            {findQuery.trim()
              ? findMatches.length > 0
                ? t("find.counter", { i: findHitPos + 1, n: findMatches.length })
                : t("find.noMatch")
              : ""}
          </span>
          <button
            type="button"
            className="find-bar__btn"
            title={t("find.prev")}
            aria-label={t("find.prev")}
            disabled={findMatches.length === 0}
            onClick={() => findJumpRef.current(findHitPos - 1)}
          >
            <ChevronUp size={12} aria-hidden />
          </button>
          <button
            type="button"
            className="find-bar__btn"
            title={t("find.next")}
            aria-label={t("find.next")}
            disabled={findMatches.length === 0}
            onClick={() => findJumpRef.current(findHitPos + 1)}
          >
            <ChevronDown size={12} aria-hidden />
          </button>
          <button
            type="button"
            className="find-bar__btn"
            title={t("find.close")}
            aria-label={t("find.close")}
            onClick={closeFind}
          >
            <X size={12} aria-hidden />
          </button>
        </div>
      )}
      {!atBottom && staffConversationEvents.length > 0 && (
        <button
          type="button"
          className="scroll-to-bottom"
          title="Jump to latest message"
          aria-label="Jump to latest message"
          onClick={jumpToBottom}
        >
          <ChevronDown size={16} />
          <span>Latest</span>
        </button>
      )}
      <div
        ref={listRef}
        className={`event-list${isLongTranscript ? " is-long" : ""}${staffChat ? " event-list--staff-chat" : ""}${atBottom ? "" : ` ${READING_CLASS}`} scrollbar-hidden`}
        onScroll={onListScroll}
        onWheel={onListWheelUp}
        onPointerDown={cancelBottomJump}
        onTouchMove={cancelTranscriptNavigation}
        onKeyDown={cancelTranscriptNavigation}
      >
        {/* Quote UI is isolated so its setState does not re-render cards (keeps selection).
            key=session.id remounts overlay state (评论 button / draft) per dialog. */}
        {!staffChat && onQuotePinsChange && (
          <QuoteOverlay
            key={session.id}
            sessionId={session.id}
            listRef={listRef}
            pins={quotePins}
            onPinsChange={onQuotePinsChange}
          />
        )}
        {/* No connect card here on purpose: warming shows as a floating pill on
            the composer, so the transcript never reflows while reconnecting. */}
        {(staffChat ? staffConversationEvents.length === 0 : visibleEvents.length === 0) && (
          <div className="clean-empty" role="status">
            <p className="clean-empty__title">
              {authBanner
                ? bannerKind === "upgrade"
                  ? t("v2transcript.emptyUpdate")
                  : t("v2transcript.emptySignIn")
                : staffChat
                  ? t("staff.chatEmptyTitle", { name: staffName })
                  : t("v2transcript.emptyTitle", { agent: agent.label })}
            </p>
            <p className="clean-empty__hint">
              {authBanner
                ? bannerKind === "upgrade"
                  ? t("v2transcript.emptyUpdateHint")
                  : t("v2transcript.emptySignInHint", { agent: agent.label })
                : staffChat
                  ? t("staff.chatEmptyHint", { name: staffName })
                  : t("v2transcript.emptyHint")}
            </p>
            {staffChat && staffWork && <StaffChatStarter work={staffWork} />}
            {authBanner && bannerKind === "upgrade" && onUpdate ? (
              <button
                className="session-auth-banner__button"
                type="button"
                disabled={updateBusy}
                onClick={() => void onUpdate()}
              >
                {updateBusy ? "Opening update…" : `Update ${agent.label}`}
              </button>
            ) : authBanner && onSignIn ? (
              <button
                className="session-auth-banner__button"
                type="button"
                disabled={signInBusy}
                onClick={() => void onSignIn()}
              >
                {signInBusy ? "Opening login…" : `Sign in with ${agent.label}`}
              </button>
            ) : null}
          </div>
        )}
        {staffNeedsStarter && staffWork && (
          <div className="event-list__virt-item">
            <StaffChatStarter work={staffWork} compact />
          </div>
        )}
        {(() => {
          const renderEvent = (
            event: SessionEvent,
            index: number,
            /** Compact feed row: never force a live thought body open; the
             *  trace stays one line per step. */
            compact = false,
          ) => {
          if (
            staffChat &&
            (event.type === "user_message" ||
              event.type === "assistant_message" ||
              event.type === "notice")
          ) {
            return (
              <StaffChatMessage
                event={event}
                index={index}
                events={staffChatEvents}
                staffName={staffName}
                staffTitle={staffTitle}
                live={viewRunning}
              />
            );
          }
          // @-delegate cards: skip started if we already have a result for the same child.
          if (event.type === "subtask_started") {
            if (subtaskResults?.has(event.childSessionId)) return null;
            // agent 自主派活（marionette_delegate_task）：卡片带「AI 派活」
            // 标识、meta 换成「干完会回来汇报」、不提供前端 stop（取消走
            // 任务账本 / 让 agent 自己 cancel）。
            const agentInitiated = event.initiatedBy === "agent";
            const agentTaskId = agentInitiated ? event.taskId : undefined;
            const task = event.taskId ? delegateTasks?.get(event.taskId) : undefined;
            const displayModel = delegateModelCaption(
              event.providerLabel ?? task?.displayProvider,
              event.modelLabel ?? task?.displayModelName ?? event.displayModel ?? event.modelId,
              event.effortLabel ?? task?.displayEffort ?? task?.preferredEffort,
              t("session.subtaskDefaultEffort"),
            );
            const workspaceLabel =
              task?.workspaceMode === "worktree"
                ? `worktree: ${task.workspaceBranch || task.workspacePath || "isolated"}`
                : "";
            const unsupportedLabel = task?.unsupportedOptions?.length
              ? t("session.subtaskUnsupportedOptions", {
                  options: task.unsupportedOptions.join(", "),
                })
              : "";
            const target = agentInitiated
              ? [
                  event.agentLabel || event.agentId,
                  displayModel,
                  workspaceLabel,
                  unsupportedLabel,
                ]
                  .filter(Boolean).join(" · ")
              : event.modelId
                ? `@${event.agentId}/${event.modelId}`
                : `@${event.agentId}`;
            const childStream = allEvents.filter((e) => e.sessionId === event.childSessionId);
            const expanded = expandedChildId === event.childSessionId;
            const promptLabel = event.taskTitle?.trim() || event.prompt;
            const observation = observeSubagent({
              events: childStream,
              sessionId: event.childSessionId,
              lifecycle: {
                status: task?.status ?? "running",
                startedAtMs: task?.createdAt ?? Date.parse(event.createdAt),
                waitingReason: task?.waitingReason ?? null,
              },
            });
            const labels = subagentCardLabels(t);
            return (
              <div
                className={`event-card event-card--subtask is-running${agentInitiated ? " is-agent-initiated" : ""}${expanded ? " is-open" : ""}`}
                key={`subtask-${event.childSessionId}-run`}
                style={agentInkStyle(event.agentId)}
              >
                <div className="subtask-card__row">
                  <NineDotSpinner compact />
                  <span className="subtask-card__title" title={event.prompt}>
                    {promptLabel.slice(0, 72)}
                    {event.prompt.length > 72 ? "…" : ""}
                  </span>
                  <span className="subtask-card__meta"
                    title={task?.routingReason ? t(`delegationRouting.reason.${task.routingReason}`) : undefined}>
                    {target} ·{" "}
                    {agentInitiated
                      ? t("session.subtaskAgentRunning")
                      : t("session.subtaskRunning")}
                  </span>
                  <span className="subtask-card__actions">
                  {onAgentSubtaskOpen && (
                    <button
                      type="button"
                      className="pill-action subtask-card__btn"
                      onClick={() => onAgentSubtaskOpen(event.childSessionId)}
                    >
                      {t("session.subtaskOpen")}
                    </button>
                  )}
                  {agentInitiated && agentTaskId && onAgentSubtaskInterrupt && (
                    <button
                      type="button"
                      className="pill-action subtask-card__btn"
                      onClick={() => void onAgentSubtaskInterrupt(agentTaskId)}
                    >
                      {t("session.subtaskInterrupt")}
                    </button>
                  )}
                  {agentInitiated
                    ? agentTaskId &&
                      onAgentSubtaskStop && (
                        <button
                          type="button"
                          className="pill-action subtask-card__btn"
                          onClick={() => onAgentSubtaskStop(agentTaskId)}
                        >
                          {t("session.subtaskStop")}
                        </button>
                      )
                    : onSubtaskStop && (
                        <button
                          type="button"
                          className="pill-action subtask-card__btn"
                          onClick={() => onSubtaskStop(event.childSessionId)}
                        >
                          {t("session.subtaskStop")}
                        </button>
                      )}
                  </span>
                  <button
                    type="button"
                    className="subtask-card__toggle"
                    aria-label={expanded ? t("session.collapse") : t("session.expand")}
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedChildId?.(expanded ? null : event.childSessionId)
                    }
                  >
                    <ChevronDown
                      size={13}
                      strokeWidth={1.5}
                      className={expanded ? "is-open" : ""}
                      aria-hidden
                    />
                  </button>
                </div>
                <SubagentObservationCard
                  snapshot={observation.card}
                  labels={labels}
                />
                {expanded && (childStream.length === 0 ? (
                  <div className="tool-running-panel tool-running-panel--subtask">
                    <NineDotSpinner label="Subagent working…" />
                    <p className="tool-running-panel__hint">
                      Nested session is running. Stream appears here when the child reports.
                    </p>
                  </div>
                ) : (
                  <div className="subtask-card__stream subtask-card__stream--live custom-scrollbar scrollbar-autohide">
                    <div className="tool-running-panel__inline">
                      <NineDotSpinner compact label="Subagent working…" />
                    </div>
                    {childStream.map((ce, ci) =>
                      ce.type === "assistant_message" ||
                      ce.type === "user_message" ||
                      ce.type === "thought" ||
                      ce.type === "tool_call" ? (
                        <div key={`${ce.type}-${ci}`} className="subtask-card__stream-line">
                          <strong>
                            {ce.type === "assistant_message"
                              ? "Reply"
                              : ce.type === "thought"
                                ? "Thinking"
                                : ce.type === "tool_call"
                                  ? "Tool"
                                  : "You"}
                          </strong>
                          <span>{(ce.text || "").slice(0, 400)}</span>
                        </div>
                      ) : null,
                    )}
                  </div>
                ))}
                {expanded && agentInitiated && agentTaskId && onAgentSubtaskSend && (
                  <SubtaskReplyBox
                    onSend={(text) => onAgentSubtaskSend(agentTaskId, text)}
                  />
                )}
              </div>
            );
          }

          if (event.type === "subtask_result") {
            const startEv = events.find(
              (e) =>
                e.type === "subtask_started" && e.childSessionId === event.childSessionId,
            );
            const prompt =
              startEv && startEv.type === "subtask_started" ? startEv.prompt : "";
            const taskTitle =
              startEv && startEv.type === "subtask_started" ? startEv.taskTitle : undefined;
            const promptLabel = taskTitle?.trim() || prompt;
            const modelId =
              startEv && startEv.type === "subtask_started" ? startEv.modelId : undefined;
            const task = event.taskId ? delegateTasks?.get(event.taskId) : undefined;
            const displayModel = delegateModelCaption(
              event.providerLabel ?? task?.displayProvider,
              event.modelLabel ??
                task?.displayModelName ??
                (startEv?.type === "subtask_started" ? startEv.modelLabel : undefined) ??
                (startEv?.type === "subtask_started" ? startEv.displayModel : undefined) ??
                event.displayModel ??
                modelId,
              event.effortLabel ??
                task?.displayEffort ??
                task?.preferredEffort ??
                (startEv?.type === "subtask_started" ? startEv.effortLabel : undefined),
              t("session.subtaskDefaultEffort"),
            );
            const agentLabel =
              startEv && startEv.type === "subtask_started"
                ? startEv.agentLabel || startEv.agentId
                : event.agentId;
            const agentInitiated = event.initiatedBy === "agent";
            const workspaceLabel =
              task?.workspaceMode === "worktree"
                ? `worktree: ${task.workspaceBranch || task.workspacePath || "isolated"}`
                : "";
            const unsupportedLabel = task?.unsupportedOptions?.length
              ? t("session.subtaskUnsupportedOptions", {
                  options: task.unsupportedOptions.join(", "),
                })
              : "";
            const target = agentInitiated
              ? [
                  agentLabel,
                  displayModel,
                  workspaceLabel,
                  unsupportedLabel,
                ]
                  .filter(Boolean).join(" · ")
              : modelId
                ? `@${event.agentId}/${modelId}`
                : `@${event.agentId}`;
            const ok = event.status === "done";
            const glyph = ok ? "✓" : "✕";
            const duration =
              event.durationMs != null
                ? event.durationMs < 60_000
                  ? t("session.durationSeconds", { n: Math.round(event.durationMs / 1000) })
                  : t("session.durationMinutesSeconds", { n: Math.floor(event.durationMs / 60_000), m: Math.round((event.durationMs % 60_000) / 1000) })
                : "";
            const outcomeLabel = ok
              ? duration
              : event.error ||
                (event.status === "timeout"
                  ? t("session.subtaskTimeout")
                  : event.status === "cancelled"
                    ? t("session.subtaskCancelled")
                    : t("session.subtaskFailed"));
            const expanded = expandedChildId === event.childSessionId;
            const childStream = allEvents.filter((e) => e.sessionId === event.childSessionId);
            const lifecycleStatus: SubagentObservationState =
              event.status === "done"
                ? "completed"
                : event.status === "cancelled"
                  ? "cancelled"
                  : "failed";
            const observation = observeSubagent({
              events: childStream,
              sessionId: event.childSessionId,
              lifecycle: {
                status: lifecycleStatus,
                startedAtMs: startEv ? Date.parse(startEv.createdAt) : null,
                endedAtMs: Date.parse(event.createdAt),
              },
            });
            const resultSnapshot = {
              ...observation.card,
              state: lifecycleStatus,
              active: false,
              durationMs: event.durationMs ?? observation.card.durationMs,
              summaryText: observation.card.summaryText ?? (event.summary || null),
            };
            const labels = subagentCardLabels(t);
            return (
              <div
                className={`event-card event-card--subtask is-${event.status}${expanded ? " is-open" : ""}`}
                key={`subtask-${event.childSessionId}-done`}
                style={agentInkStyle(event.agentId)}
              >
                <SubagentObservationCard
                  snapshot={resultSnapshot}
                  labels={labels}
                />
                <div className="subtask-card__row">
                  <span className="subtask-card__glyph" aria-hidden>
                    {glyph}
                  </span>
                  <span className="subtask-card__title" title={prompt}>
                    {agentInitiated
                      ? (promptLabel || agentLabel).slice(0, 72)
                      : `${target} \u00b7 ${(promptLabel || agentLabel).slice(0, 48)}`}
                    {(promptLabel || agentLabel).length > (agentInitiated ? 72 : 48) ? "\u2026" : ""}
                  </span>
                  <span className="subtask-card__meta"
                    title={task?.routingReason ? t(`delegationRouting.reason.${task.routingReason}`) : undefined}>
                    {agentInitiated ? [target, outcomeLabel].filter(Boolean).join(" \u00b7 ") : outcomeLabel}
                  </span>
                  <span className="subtask-card__actions">
                  {onAgentSubtaskOpen && (
                    <button
                      type="button"
                      className="pill-action subtask-card__btn"
                      onClick={() => onAgentSubtaskOpen(event.childSessionId)}
                    >
                      {t("session.subtaskOpen")}
                    </button>
                  )}
                  {ok && onSubtaskQuote && event.summary && (
                    <button
                      type="button"
                      className="pill-action subtask-card__btn"
                      onClick={() => onSubtaskQuote(event.summary)}
                    >
                      {t("session.quote")}
                    </button>
                  )}
                  {!ok && !agentInitiated && onSubtaskRetry && (
                    <button
                      type="button"
                      className="pill-action subtask-card__btn"
                      onClick={() => onSubtaskRetry(event.childSessionId)}
                    >
                      {t("common.retry")}
                    </button>
                  )}
                  {agentInitiated && event.taskId && event.checkpointBase && (
                    <button
                      type="button"
                      className="pill-action subtask-card__btn"
                      title={t("session.subtaskRollbackHint")}
                      onClick={() => {
                        if (!window.confirm(t("session.subtaskRollbackConfirm"))) return;
                        void delegationRollbackTask(event.taskId!)
                          .then((result) => {
                            window.alert(t("session.subtaskRollbackDone", { count: result.restored.length }));
                          })
                          .catch((error: unknown) => {
                            window.alert(
                              error instanceof Error ? error.message : String(error),
                            );
                          });
                      }}
                    >
                      {t("session.subtaskRollback")}
                    </button>
                  )}
                  </span>
                  <button
                    type="button"
                    className="subtask-card__toggle"
                    aria-label={expanded ? t("session.collapse") : t("session.expand")}
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedChildId?.(expanded ? null : event.childSessionId)
                    }
                  >
                    <ChevronDown
                      size={13}
                      strokeWidth={1.5}
                      className={expanded ? "is-open" : ""}
                      aria-hidden
                    />
                  </button>
                </div>
                {expanded && (
                  <div className="subtask-card__stream custom-scrollbar scrollbar-autohide">
                    {event.summary && (
                      <div className="subtask-card__stream-line">
                        <strong>Summary</strong>
                        <MarkdownBody text={event.summary} className="event-card__body" />
                      </div>
                    )}
                    {childStream.map((ce, ci) =>
                      ce.type === "assistant_message" ||
                      ce.type === "thought" ||
                      ce.type === "tool_call" ? (
                        <div key={`${ce.type}-${ci}`} className="subtask-card__stream-line">
                          <strong>
                            {ce.type === "assistant_message"
                              ? "Reply"
                              : ce.type === "thought"
                                ? "Thinking"
                                : "Tool"}
                          </strong>
                          <span>{(ce.text || "").slice(0, 600)}</span>
                        </div>
                      ) : null,
                    )}
                  </div>
                )}
              </div>
            );
          }

          if (event.type === "plan_prompt" || event.type === "ask_prompt") {
            return (
              <StreamPromptCard
                key={`${event.type}-${event.requestId}-${index}`}
                event={event}
                handlers={streamPrompt}
              />
            );
          }

          const isCollapsible = event.type === "thought" || event.type === "tool_call";
          // Orphan "pending" tools in a saved transcript must not look live after
          // the process died — that forced open shell cards and froze long chats.
          const toolRunning =
            event.type === "tool_call" &&
            (isLiveSubagentEvent(event, { processAlive }) ||
              (isToolInProgress(event.status) && viewRunning));

          // Thought is "live" only while the session is running and nothing
          // (tool / reply / newer thought) has followed it in this turn.
          // Duration for finished thoughts is fixed (next-event wall clock).
          // Live duration ticks inside ThoughtDurationLabel so the list does not re-render.
          let thoughtLive = false;
          let thoughtDurationSec: number | undefined;
          let thoughtStartMs: number | undefined;
          if (event.type === "thought") {
            const startMs = Date.parse(event.createdAt);
            let endMs: number | null = null;
            let followed = false;
            for (let j = index + 1; j < visibleEvents.length; j++) {
              const n = visibleEvents[j]!;
              if (n.sessionId !== session.id) continue;
              if (
                n.type === "thought" ||
                n.type === "assistant_message" ||
                n.type === "tool_call" ||
                n.type === "user_message"
              ) {
                followed = true;
                const t = Date.parse(n.createdAt);
                if (Number.isFinite(t)) endMs = t;
                break;
              }
            }
            thoughtLive = viewRunning && !followed;
            if (Number.isFinite(startMs) && startMs > 0) {
              thoughtStartMs = startMs;
              if (endMs != null) {
                thoughtDurationSec = Math.max(0, Math.round((endMs - startMs) / 1000));
              }
            }
          }

          // Stall styling without a 2s list clock: quiet only after the shared
          // 5-minute silence bar. Re-evaluated when lastActivityAt / stream
          // events update, not on a ticker.
          const toolQuietMs =
            toolRunning && lastActivityAt != null ? Date.now() - lastActivityAt : 0;
          const toolStalled = toolRunning && toolQuietMs >= ACTIVITY_THRESHOLDS.quietMs;
          const toolStuck = toolRunning && toolQuietMs >= ACTIVITY_THRESHOLDS.stuckMs;

          const toolStatusLabel = toolStalled
            ? toolStuck
              ? "no updates · appears stuck"
              : "no updates · may be stuck"
            : event.type === "tool_call"
              ? event.status
              : undefined;

          // Collapsed summary: fixed short type + SHORT one-line teaser.
          // Full body only lives in the expanded clip box (never in the summary).
          // Tool type is a Claude-Code-style verb (Read / Edited / Ran a command…).
          const toolKind = event.type === "tool_call" ? classifyToolCall(event) : null;
          const labelNode =
            event.type === "thought" ? (
              thoughtLive && thoughtStartMs != null ? (
                <ThoughtDurationLabel startMs={thoughtStartMs} live />
              ) : (
                "Thought"
              )
            ) : event.type === "tool_call" && isSubagentTool(event.toolName, event.title, event.input) ? (
              "Subagent"
            ) : event.type === "tool_call" ? (
              toolKindVerb(toolKind ?? "other")
            ) : event.type === "user_message" ? (
              event.synthetic === "delegate_goal" ? t("session.delegateGoal") : youLabel
            ) : event.type === "assistant_message" ? (
              isAssistantNotice(event.text) ? "Notification" : "Reply"
            ) : event.type === "notice" ? (
              t("v2transcript.notice")
            ) : event.type === "handoff_prepared" ? (
              "Handoff"
            ) : (
              event.type.replace(/_/g, " ")
            );
          const label =
            typeof labelNode === "string" ? labelNode : thoughtLive ? "Thinking…" : "Thought";

          if (event.type === "file_change") {
            return (
              <FileChangeCard
                key={`file_change-${event.createdAt}-${index}`}
                path={event.path}
                changeType={event.changeType}
                projectId={projectId}
                createdAt={event.createdAt}
                index={index}
                revision={event.revision}
                onLineComment={
                  onQuotePinsChange
                    ? ({ filePath, side, lineNumber, quoted, comment }) => {
                        const sideLabel = side === "new" ? t("session.sideNew") : t("session.sideOld");
                        const pin: QuotePin = {
                          id: newQuotePinId(),
                          quoted: `${filePath}:${lineNumber}(${sideLabel})\n${quoted}`,
                          comment,
                          x: 0,
                          y: 0,
                        };
                        onQuotePinsChange([...(quotePins ?? []), pin]);
                      }
                    : undefined
                }
              />
            );
          }

          // Handoff is a hairline divider with one line of text (ui-language v2);
          // the dot is the one place an agent dot is allowed.
          if (event.type === "handoff_prepared" && softStyle) {
            // Soft (canvas): ● From → ● 交接给 To · 带上摘要和 N 处改动.
            const at = displayEvents.indexOf(event);
            let fromAgent: string | undefined;
            const changed = new Set<string>();
            for (let j = at - 1; j >= 0; j -= 1) {
              const prev = displayEvents[j]!;
              if (!fromAgent && prev.type === "assistant_message" && prev.agentId) fromAgent = prev.agentId;
              if (prev.type === "file_change") changed.add(prev.path);
            }
            return (
              <div
                className="handoff-rule handoff-rule--soft"
                key={`handoff-${event.createdAt}-${index}`}
                role="separator"
                title={event.handoffPath}
              >
                <span className="handoff-rule__line" aria-hidden />
                {fromAgent && fromAgent !== event.targetAgentId && (
                  <>
                    <i className="handoff-rule__dot" style={agentInkStyle(fromAgent)} aria-hidden />
                    <span>{agentDisplayName(fromAgent)}</span>
                    <svg className="handoff-rule__arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                      <path d="M3 8h10M9 4l4 4-4 4" />
                    </svg>
                  </>
                )}
                <i className="handoff-rule__dot" style={agentInkStyle(event.targetAgentId)} aria-hidden />
                <b className="handoff-rule__target">
                  {t("session.handoffSoftTarget", { agent: agentDisplayName(event.targetAgentId) })}
                </b>
                <span>
                  {changed.size > 0
                    ? t("session.handoffSoftCarry", { count: changed.size })
                    : t("session.handoffSoftCarryNone")}
                </span>
                <span className="handoff-rule__line" aria-hidden />
              </div>
            );
          }
          if (event.type === "handoff_prepared") {
            return (
              <div
                className="handoff-rule"
                key={`handoff-${event.createdAt}-${index}`}
                role="separator"
                title={event.handoffPath}
                style={agentInkStyle(event.targetAgentId)}
              >
                <span className="handoff-rule__line" aria-hidden />
                <span className="handoff-rule__text">
                  <i className="handoff-rule__dot" aria-hidden />
                  {t("session.handoffRule", { agent: agentDisplayName(event.targetAgentId) })}
                </span>
                <span className="handoff-rule__line" aria-hidden />
              </div>
            );
          }

          // (Handoff notes ride along with the next message the user sends —
          // never shown here or pasted into the composer; see the divider above.)
          // Assistant/thought only: strip transport footers. Never touch user
          // messages — their You card must stay intact even if they paste status.
          const body =
            event.type === "assistant_message" || event.type === "thought"
              ? cleanAssistantText(event.text)
              : event.text;

          // Status-only /status chunks clean to empty — do not render a hollow Reply.
          if (
            (event.type === "assistant_message" || event.type === "thought") &&
            typeof body === "string" &&
            !body.trim()
          ) {
            return null;
          }

          const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
          const clipTeaser = (s: string, max = 42) => {
            const t = oneLine(s);
            if (!t) return "";
            return t.length > max ? `${t.slice(0, max - 1)}…` : t;
          };

          // Tools: keep the summary compact (Claude-Code-style one-liner:
          // verb + file/command/query); the expanded body carries the complete
          // diff/output when the agent provided it. "completed" stays quiet.
          let previewFull = "";
          let toolDiff: { add: number; del: number } | null = null;
          let toolOutcome: { failed: boolean; text: string } | null = null;
          if (event.type === "tool_call") {
            const main = toolMainText(event);
            const statusText = String(event.status ?? "");
            // failed → a red word in its own slot at the row's end; only states
            // that need a sentence stay inline.
            const statusBit =
              toolStalled
                ? toolStatusLabel
                : statusText &&
                    statusText !== "completed" &&
                    statusText !== "pending" &&
                    statusText !== "failed"
                  ? statusText
                  : "";
            previewFull = [main, statusBit].filter(Boolean).join(" · ");
            // A finished tool shows no duration (2026-12-10): only a failure
            // earns the row's end slot.
            if (statusText === "failed") toolOutcome = { failed: true, text: "failed" };
            if (toolKind === "edit" || toolKind === "write") {
              toolDiff = extractDiffStats(event.detail);
            }
          } else if (typeof body === "string") {
            previewFull = oneLine(body);
          }
          const preview = clipTeaser(previewFull, 48) || "…";

          const useMarkdown =
            event.type === "assistant_message" ||
            event.type === "notice" ||
            event.type === "user_message" ||
            event.type === "thought";

          // Thought: open while streaming; collapsed when done (user can expand).
          // Tool: collapsed by default. Only shell / subagent tools auto-expand
          // into a tall "working" block while in_progress; ordinary read/edit stay
          // one-line. Stall still forces open so the user can see what hung.
          // Clustered view keeps every finished row to one line, but the
          // live thought still streams — otherwise the text appears all at once
          // when the step completes, which reads as a layout snap.
          // Bodies are lazy-mounted: closed cards keep only the one-line summary
          // (critical for tool-heavy Grok sessions with 500+ tools).
          // User / assistant: always fully visible.
          if (isCollapsible) {
            const foldAll = true;
            const isToolEvent = event.type === "tool_call" ? event : null;
            const longRunningTool =
              isToolEvent != null && isLongRunningToolKind(isToolEvent);
            // Only the latest in-flight shell/subagent tool gets the tall block —
            // older pending rows (stale status) stay one-line summaries.
            const isLatestOpenTool =
              toolRunning &&
              openTool != null &&
              isToolEvent != null &&
              ((isToolEvent.toolCallId &&
                openTool.toolCallId &&
                isToolEvent.toolCallId === openTool.toolCallId) ||
                (!isToolEvent.toolCallId &&
                  isToolEvent.createdAt === openTool.createdAt &&
                  isToolEvent.text === openTool.text));
            const liveSubagent =
              isToolEvent != null &&
              isLiveSubagentEvent(isToolEvent, { processAlive });
            // Every live nested agent keeps its working card — parallel
            // spawns must all stay visible, including in the collapsed view.
            const showWorkingBlock = Boolean(
              longRunningTool &&
                (liveSubagent || (!foldAll && isLatestOpenTool)),
            );
            const forceOpen =
              (!compact && thoughtLive) ||
              showWorkingBlock ||
              (!foldAll && isLatestOpenTool && (toolStuck || toolStalled));
            const toolKey =
              event.type === "tool_call" ? toolExpandKey(event, index) : null;
            const thoughtKey =
              event.type === "thought"
                ? `thought-${event.createdAt}-${index}`
                : null;
            // forceOpen wins while running; expanded*Keys is user-only after.
            const toolOpen =
              event.type === "tool_call" &&
              (forceOpen || (toolKey != null && expandedToolKeys.has(toolKey)));
            const thoughtOpen =
              event.type === "thought" &&
              (forceOpen ||
                (thoughtKey != null && expandedThoughtKeys.has(thoughtKey)));
            const detailOpen =
              event.type === "tool_call" ? toolOpen : thoughtOpen;
            return (
              <details
                className={`event-card event-card--collapsible event-card--${event.type}${toolRunning ? " is-tool-running" : ""}${showWorkingBlock ? " is-tool-working-block" : ""}${toolStalled && isLatestOpenTool ? " is-tool-stalled" : ""}${toolStuck && isLatestOpenTool ? " is-tool-stuck" : ""}${thoughtLive ? " is-thought-live" : ""}${
                  detailOpen &&
                  justOpenedRef.current != null &&
                  justOpenedRef.current.key === (toolKey ?? thoughtKey) &&
                  Date.now() - justOpenedRef.current.at < OPEN_REVEAL_MS
                    ? " is-revealing"
                    : ""
                }`}
                style={agentInkStyle(session.agentId)}
                // Remount when thought/tool leaves "live force-open" so the
                // browser details widget cannot keep a stale open=true.
                key={`${event.type}-${event.createdAt}-${index}${
                  event.type === "thought"
                    ? thoughtLive
                      ? "-live"
                      : "-done"
                    : event.type === "tool_call"
                      ? forceOpen
                        ? "-forced"
                        : "-settled"
                      : ""
                }`}
                open={detailOpen}
                onToggle={(e) => {
                  if (forceOpen) return;
                  const isOpen = (e.currentTarget as HTMLDetailsElement).open;
                  const rowKey = toolKey ?? thoughtKey;
                  // Remounted open rows fire toggle too — only a real open reveals.
                  if (
                    isOpen &&
                    rowKey &&
                    !expandedToolKeys.has(rowKey) &&
                    !expandedThoughtKeys.has(rowKey)
                  ) {
                    justOpenedRef.current = { key: rowKey, at: Date.now() };
                  }
                  if (event.type === "tool_call" && toolKey != null) {
                    setExpandedToolKeys((current) => {
                      const next = new Set(current);
                      if (isOpen) next.add(toolKey);
                      else next.delete(toolKey);
                      return next;
                    });
                  } else if (event.type === "thought" && thoughtKey != null) {
                    setExpandedThoughtKeys((current) => {
                      const next = new Set(current);
                      if (isOpen) next.add(thoughtKey);
                      else next.delete(thoughtKey);
                      return next;
                    });
                  }
                }}
              >
                <summary
                  className="event-card__summary"
                  title={previewFull || label}
                  onClick={(e) => {
                    // Force-open (live) rows own their state: a click must not
                    // leave the DOM closed while React still renders it open.
                    if (forceOpen) e.preventDefault();
                  }}
                >
                  <span className="event-card__type">
                    {labelNode}
                    {thoughtLive && <span className="event-card__live-dot" aria-hidden />}
                    {showWorkingBlock && !toolStalled && (
                      <NineDotSpinner compact />
                    )}
                    {toolRunning && !showWorkingBlock && !toolStalled && (
                      <span className="event-card__live-dot" aria-hidden />
                    )}
                    {toolStalled && isLatestOpenTool && (
                      <span className="event-card__stall-dot" aria-hidden />
                    )}
                  </span>
                  <span className="event-card__preview-wrap">
                    <span className="event-card__preview">
                      {event.type === "thought" && thoughtLive
                        ? "…"
                        : preview}
                    </span>
                  </span>
                  {toolDiff && (
                    <span className="event-card__tool-diff">
                      <span className="event-card__tool-diff-add">+{toolDiff.add}</span>
                      <span className="event-card__tool-diff-del">−{toolDiff.del}</span>
                    </span>
                  )}
                  {event.type === "thought" &&
                    !thoughtLive &&
                    thoughtDurationSec != null &&
                    thoughtDurationSec > 0 && (
                      <span className="event-card__outcome">{`${thoughtDurationSec}s`}</span>
                    )}
                  {toolOutcome && (
                    <span className={`event-card__outcome${toolOutcome.failed ? " is-failed" : ""}`}>
                      {toolOutcome.text}
                    </span>
                  )}
                  {event.type === "tool_call" ? (
                    <ToolImageThumbs
                      srcs={collectToolImageSrcs(event)}
                      cwd={session.cwd}
                      max={3}
                      className="event-card__thumbs"
                    />
                  ) : null}
                </summary>
                {/* Lazy body: closed cards mount summary only — 500+ tool rows stay cheap. */}
                {detailOpen && (
                  <div className="event-card__expand-slot">
                    {event.type === "tool_call" ? (
                      <ToolCallBody
                        event={event}
                        body={resolveToolCallBody(event)}
                        projectId={projectId}
                        cwd={session.cwd}
                        open={toolOpen}
                        running={showWorkingBlock}
                      />
                    ) : (
                      <ClippedBody
                        className="event-card__clip"
                        maxHeight={260}
                        stickToBottom
                      >
                        {useMarkdown && typeof body === "string" ? (
                          /* The live thought folds open here too: same Rune
                             text motion as the preview above and a reply —
                             pacer, tail patch, per-unit fade. A finished
                             thought mounts whole (live=false). */
                          <PacedMarkdown
                            text={body}
                            live={thoughtLive}
                            messageKey={thoughtKey ?? `thought-${event.createdAt}-${index}`}
                            className="event-card__body event-card__body--clipped-md"
                          />
                        ) : (
                          <pre className="event-card__body event-card__body--tool">
                            {typeof body === "string" ? <LinkedText text={body} /> : body}
                          </pre>
                        )}
                      </ClippedBody>
                    )}
                  </div>
                )}
              </details>
            );
          }

          const isUser = event.type === "user_message";
          const editableUser = isUser && event.synthetic !== "delegate_goal";
          // Reply footer numbers: this turn's generation time and output tokens
          // (only when the agent reported them; never invented).
          const replyDurationMs =
            event.type === "assistant_message"
              ? (event.durationMs ?? event.turnStats?.durationMs ?? null)
              : null;
          const replyTokensRaw =
            event.type === "assistant_message" ? event.turnStats?.output : null;
          const replyTokens =
            replyTokensRaw != null && replyTokensRaw > 0 ? replyTokensRaw : null;
          const replyModel =
            event.type === "assistant_message"
              ? modelRouteLabel({
                  modelId: event.modelId,
                  modelLabel: event.modelLabel,
                  providerLabel: event.providerLabel,
                  sources: modelSources,
                })
              : "";
          const userKey = isUser
            ? userMessageAnchorId(event)
            : `${event.type}-${event.createdAt}-${index}`;
          const isEditing = isUser && editingKey === userKey;

          // Mode tone for color accent (You card bar + Reply mode tag)
          const tone =
            isUser && "modeLabel" in event
              ? modeTone(event.modeLabel)
              : !isUser && "modeLabel" in event
                ? modeTone(event.modeLabel)
                : undefined;

          return (
            <article
              className={`event-card event-card--${event.type}${event.type === "assistant_message" && event.webReply ? " is-web-reply" : ""}${event.type === "notice" ? ` is-notice is-notice--${event.severity}` : ""}${isEditing ? " is-editing" : ""}${
                event.type === "user_message" &&
                arrivedPrompt === `${session.id}:${event.messageId ?? event.createdAt}`
                  ? " is-arrived"
                  : ""
              }`}
              style={
                event.type === "assistant_message"
                  ? {
                      ...agentInkStyle(event.agentId ?? session.agentId),
                      ...(event.webReply ? { "--web-reply-width": `${webReplyWidthPercent}%` } : null),
                    } as CSSProperties
                  : undefined
              }
              key={`${event.type}-${event.createdAt}-${index}`}
              id={isUser ? userKey : undefined}
              {...(tone ? { "data-mode-tone": tone } : {})}
            >
              {event.type !== "user_message" && event.type !== "assistant_message" && (
                <div className="event-card__icon">
                  <FileText size={15} />
                </div>
              )}
              <div className="event-card__main">
                <div className="event-card__type-row">
                  <span className="event-card__type">
                    {event.type === "assistant_message" && !isAssistantNotice(event.text) ? (
                      <>
                        <span className="event-card__who">
                          {event.agentLabel || event.agentId || session.agentId}
                        </span>
                      </>
                    ) : (
                      label
                    )}
                    {isUser &&
                      (("forceWebSearch" in event && event.forceWebSearch) ||
                        detectForceWebSearchInText(event.text)) && (
                        <span
                          className="event-card__web-badge"
                          title={t("session.webSearchSentTitle")}
                          aria-label={t("session.webSearchBadge")}
                        >
                          <Globe size={12} aria-hidden />
                        </span>
                      )}
                    {isUser && "queued" in event && event.queued && (
                      <span
                        className="event-card__queued-badge"
                          title={t("session.queuedTitle")}
                          aria-label={t("session.interjectingWaiting")}
                        >
                          {t("session.interjectingBadge")}
                      </span>
                    )}
                  </span>
                  <span className="event-card__type-row__right">
                    <span className="event-card__time-edit">
                      <MessageTimestamp createdAt={event.createdAt} />
                      {editableUser && onEditResend && !isEditing && (
                        <button
                          type="button"
                          className="pill-action pill-action--icon event-card__edit"
                          title="Edit & resend (drops later messages)"
                          aria-label="Edit and resend this message"
                          onClick={() => {
                            setEditingKey(userKey);
                            setEditDraft(stripForceWebSearchPrefix(event.text));
                          }}
                        >
                          <Pencil size={13} aria-hidden />
                        </button>
                      )}
                    </span>
                  </span>
                </div>
                {isEditing ? (
                  <div className="event-card__edit-form">
                    <textarea
                      className="event-card__edit-input"
                      value={editDraft}
                      rows={Math.min(12, Math.max(3, editDraft.split("\n").length + 1))}
                      disabled={editBusy}
                      autoFocus
                      onChange={(e) => setEditDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingKey(null);
                        }
                        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault();
                          const next = editDraft.trim();
                          if (!next || editBusy) return;
                          setEditBusy(true);
                          void Promise.resolve(
                            onEditResend?.(
                              {
                                messageId: event.messageId,
                                createdAt: event.createdAt,
                                text: event.text,
                              },
                              next
                            )
                          ).finally(() => {
                            setEditBusy(false);
                            setEditingKey(null);
                          });
                        }
                      }}
                    />
                    <p className="event-card__edit-hint">
                      Resend truncates everything after this message. Ctrl+Enter to confirm.
                    </p>
                    <div className="event-card__edit-actions">
                      <button
                        type="button"
                        className="pill-action event-card__edit-cancel"
                        disabled={editBusy}
                        onClick={() => setEditingKey(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="pill-action event-card__edit-confirm"
                        disabled={editBusy || !editDraft.trim()}
                        onClick={() => {
                          const next = editDraft.trim();
                          if (!next) return;
                          setEditBusy(true);
                          void Promise.resolve(
                            onEditResend?.(
                              {
                                messageId: event.messageId,
                                createdAt: event.createdAt,
                                text: event.text,
                              },
                              next
                            )
                          ).finally(() => {
                            setEditBusy(false);
                            setEditingKey(null);
                          });
                        }}
                      >
                        {editBusy ? "Resending…" : "Resend from here"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {isUser &&
                      "attachments" in event &&
                      Array.isArray(event.attachments) &&
                      event.attachments.length > 0 && (
                        <UserImageCard
                          attachments={event.attachments}
                        />
                      )}
                    {(() => {
                      const displayBody =
                        isUser && typeof body === "string"
                          ? stripForceWebSearchPrefix(body)
                          : body;
                      let content: ReactNode = null;
                      if (event.type === "assistant_message" && event.webReply) {
                        content = <WebReplyBody reply={event.webReply} text={event.text} />;
                      } else if (useMarkdown && typeof displayBody === "string" && displayBody.trim()) {
                        content =
                          event.type === "assistant_message" ? (
                            <PacedMarkdown
                              text={displayBody}
                              // Still streaming: no duration stamped yet, and
                              // the dialog is running (a reply restored without
                              // one must not be typed out again).
                              live={event.durationMs == null && viewRunning}
                              messageKey={`${event.type}-${event.createdAt}-${index}`}
                            />
                          ) : (
                            <MarkdownBody text={displayBody} />
                          );
                      } else if (typeof displayBody === "string" && displayBody.trim()) {
                        content = (
                          <pre className="event-card__plain">
                            <LinkedText text={displayBody} />
                          </pre>
                        );
                      }
                      // A long paste folds; replies stay whole (they are what you came to read).
                      return isUser && content ? <ExpandableBody>{content}</ExpandableBody> : content;
                    })()}
                  </>
                )}
                {/* Reply footer: meta tags + one-click full-text copy. Only once
                    the reply's turn has finished. While the turn runs it is
                    not there at all — no reserved strip under the streaming
                    text; at the turn's end it unfolds out of the card's
                    bottom edge (the growth spring's curve) and fades in. */}
                {event.type === "assistant_message" &&
                  (() => {
                    const footer = footerState(
                      `${session.id}:${event.messageId ?? event.createdAt}`,
                      event.createdAt,
                      event.durationMs != null,
                    );
                    if (footer === "hidden") return null;
                    // One footer per turn, on the reply that closes it. The
                    // replies between two tool runs keep fork and copy, laid
                    // over the card on hover: they take no room, so a finished
                    // turn does not grow a strip in every one of its cards.
                    const closing = closesTurn(visibleEvents, index);
                    return (
                      <div
                        className={`event-card__footer-slot${closing ? "" : " is-overlay"}${closing && footer === "arriving" ? " is-arriving" : ""}`}
                      >
                        <div className="event-card__footer-slot__inner">
                          <div
                            className="event-card__footer"
                          >
                            {closing && event.agentId && softStyle ? (
                              <div className="event-card__meta event-card__meta--soft">
                                {[event.modeLabel, event.modelLabel || replyModel, event.effortLabel].some(Boolean) && (
                                  <span className="meta-soft__route">
                                    {[event.modeLabel, event.modelLabel || replyModel, event.effortLabel]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </span>
                                )}
                                {(replyDurationMs != null || replyTokens != null) && (
                                  <>
                                    <span className="meta-soft__sep" aria-hidden />
                                    <span className="meta-soft__stats">
                                      {[
                                        replyDurationMs != null
                                          ? replyDurationMs < 60_000
                                            ? `${(replyDurationMs / 1000).toFixed(1)}s`
                                            : formatStepDuration(replyDurationMs)
                                          : null,
                                        replyTokens != null
                                          ? t("session.replyTokens", { tokens: formatTokenCount(replyTokens) })
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </span>
                                  </>
                                )}
                              </div>
                            ) : closing && event.agentId ? (
                              <div className="event-card__meta">
                                {event.modeLabel && (
                                  <>
                                    <span
                                      className="meta-tag__symbol"
                                      data-mode-tone={modeTone(event.modeLabel)}
                                    >
                                      ▣
                                    </span>
                                    <span
                                      className="meta-tag meta-tag--mode"
                                      data-mode-tone={modeTone(event.modeLabel)}
                                    >
                                      {event.modeLabel}
                                    </span>
                                  </>
                                )}
                                {replyModel && (
                                  <span className="meta-tag meta-tag--model">{replyModel}</span>
                                )}
                                {event.effortLabel && (
                                  <span className="meta-tag meta-tag--effort">{event.effortLabel}</span>
                                )}
                                {replyDurationMs != null && (
                                  <span className="meta-tag meta-tag--stat">{formatStepDuration(replyDurationMs)}</span>
                                )}
                                {replyTokens != null && (
                                  <span className="meta-tag meta-tag--stat">
                                    {t("session.replyTokens", { tokens: formatTokenCount(replyTokens) })}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="event-card__footer-spacer" />
                            )}
                            {onForkReply && (
                              <button
                                type="button"
                                className="pill-action pill-action--icon event-card__fork"
                                title={t("session.forkHereTitle")}
                                aria-label="Fork from this reply"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() =>
                                  onForkReply({ text: event.text, messageId: event.messageId })
                                }
                              >
                                <Split size={13} aria-hidden />
                              </button>
                            )}
                            {typeof body === "string" && body.trim() && (
                              <CopyReplyButton text={body} />
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
              </div>
            </article>
          );
        };

          const renderActivity = (unit: TranscriptActivity) => {
            const liveItem = findLiveDetail(
              unit.items,
              visibleEvents,
              session.id,
              viewRunning,
            );
            const liveEvent = liveItem?.event ?? null;
            // Live chart sits ABOVE a separate, closed detail fold so bars
            // can update without opening the body. After the run the chart
            // hides with the fold; opening the tally shows the same
            // occupancy freeze-frame, not a short-axis tick chart.
            const live = liveItem != null || (unit.key === tailFoldKey && viewRunning);
            const open = activityFoldPins.get(unit.key) ?? false;
            const groups = groupConsecutiveByKind(unit.items);
            const startedAtMs = activityRunStartedMs(unit.items, visibleEvents, session.id);
            const untilMs = activityRunUntilMs(unit.items, visibleEvents, session.id);
            const timeline = open && !live
              ? activityTimeline(unit.items, undefined, untilMs, startedAtMs)
              : null;
            const liveIcon = <NineDotSpinner compact />;
            // The rail takes the ink of the agent that did the work: the
            // reply that closes this run, else the session's agent.
            let runAgentId = session.agentId;
            const lastItem = unit.items[unit.items.length - 1];
            if (lastItem && visibleEvents[lastItem.index] === lastItem.event) {
              for (let j = lastItem.index + 1; j < visibleEvents.length; j += 1) {
                const next = visibleEvents[j]!;
                if (next.type === "assistant_message") {
                  if (next.agentId) runAgentId = next.agentId;
                  break;
                }
                if (next.type === "user_message") break;
              }
            }
            return (
              <ActivityPanel
                key={unit.key}
                summary={summarizeActivity(unit.items, { liveEvent, untilMs, startedAtMs })}
                open={open}
                live={live}
                agentId={runAgentId}
                liveIcon={liveIcon}
                cwd={session.cwd}
                trace={live ? (
                  <LiveTrace>
                    <LiveActivityTimeline
                      items={unit.items}
                      live
                      untilMs={untilMs}
                      startedAtMs={startedAtMs}
                    />
                    <LiveThoughtPreview items={unit.items} thinking={liveEvent?.type === "thought"} />
                  </LiveTrace>
                ) : null}
                onToggle={(isOpen) =>
                  setActivityFoldPins((current) => {
                    const next = new Map(current);
                    next.set(unit.key, isOpen);
                    return next;
                  })
                }
              >
                {timeline ? <ActivityTimeline data={timeline} /> : null}
                {unit.items.length === 1
                  ? unit.items.map((item) => (
                      <div key={`${unit.key}-step-${item.index}`} className="activity-panel__items">
                        {renderEvent(item.event, item.index, true)}
                      </div>
                    ))
                  : groups.map((group) => {
                      const groupKey = `${unit.key}-${group.bucket}-${group.items[0]!.index}`;
                      const groupOpen = expandedKindKeys.has(groupKey);
                      const cards = group.items.map((it) =>
                        renderEvent(it.event, it.index, true),
                      );
                      if (!(groups.length > 1 && group.items.length > 1)) {
                        return (
                          <div key={groupKey} className="activity-panel__items">
                            {cards}
                          </div>
                        );
                      }
                      return (
                        <ActivityKindGroup
                          key={groupKey}
                          summary={summarizeKindGroup(group)}
                          open={groupOpen}
                          live={false}
                          liveIcon={liveIcon}
                          cwd={session.cwd}
                          onToggle={(isOpen) =>
                            toggleSetKey(setExpandedKindKeys, groupKey, isOpen)
                          }
                        >
                          {cards}
                        </ActivityKindGroup>
                      );
                    })}
              </ActivityPanel>
            );
          };

          const renderRow = (unitIndex: number): VirtualRow | null => {
            const unit = renderUnits[unitIndex];
            if (!unit) return null;
            let rowClass = "";
            if (unit.key === findHitKey) {
              rowClass = rowClass ? `${rowClass} is-find-hit` : "is-find-hit";
            }
            if (unit.key === locateKey) {
              rowClass = rowClass ? `${rowClass} is-locate-hit` : "is-locate-hit";
            }
            const node =
              unit.kind === "staff_task" ? (
                staffChat ? (
                  <StaffChatTaskRow key={unit.key} task={staffTasksById.get(unit.taskId)} work={staffWork} />
                ) : null
              ) : unit.kind === "delivery" ? (
              <TurnDeliveryCard
                  key={unit.key}
                  delivery={unit.delivery}
                  projectId={projectId}
                  cwd={session.cwd || null}
                  undone={undoneDeliveryKeys.has(`${session.id}:${unit.key}`)}
                  onUndone={() =>
                    setUndoneDeliveryKeys((current) => {
                      const next = new Set(current);
                      next.add(`${session.id}:${unit.key}`);
                      return next;
                    })
                  }
                  onRestored={onFilesRestored}
                />
              ) : unit.kind === "activity" ? (
                renderActivity(unit)
              ) : (
                renderEvent(unit.event, unit.index)
              );
            return node ? { key: unit.key, className: rowClass, node } : null;
          };

          return (
            <>
              {olderCount > 0 ? (
                <div className="event-list__older">
                  <button
                    type="button"
                    className="event-list__older-btn"
                    onClick={handleLoadOlder}
                    disabled={olderLoading}
                  >
                    {olderLoading
                      ? t("transcript.loadingOlder")
                      : t("transcript.loadOlder", { count: olderCount })}
                  </button>
                </div>
              ) : null}
              <VirtualRows
                handleRef={rowsRef}
                listRef={listRef}
                count={renderUnits.length}
                estimate={48}
                overscan={12}
                // The list is a flex column with a 6px gap: offsets include it.
                gap={6}
                windowed={useVirtual}
                // Keyed per dialog so tab switches reuse measured heights.
                resetKey={`${session.id}|clean|v`}
                renderRow={renderRow}
                initialTop={initialListTop}
                onCompensate={markOwnScroll}
                onTotalSize={followTail}
              />
            </>
          );
        })()}
        {staffChat && isRunning && awaitingFirstChunk && (
          <StaffTypingIndicator staffName={staffName} />
        )}
        {showStallBanner && (
          <StallBanner
            status={session.status}
            midTurn={midTurn}
            awaitingFirstChunk={awaitingFirstChunk}
            openToolTitle={openTool != null && openTool.type === "tool_call" ? openTool.title : null}
            openToolIsSubagent={openToolIsSubagent}
            lastActivityAt={lastActivityAt}
            longRunning={longRunning}
            onInterrupt={onInterrupt}
          />
        )}
        <div ref={spareRef} className="event-list__spare" aria-hidden />
      </div>
      {!staffChat && <MessageOutline events={visibleEvents} sessionId={session.id} />}
      </div>
    </div>
    </LinkCwdContext.Provider>
  );
}

/**
 * Floating quote / comment UI. Own state only — never re-renders event cards,
 * so browser text selection highlight stays after mouseup.
 */
function QuoteOverlay({
  sessionId,
  listRef,
  pins,
  onPinsChange,
}: {
  sessionId: string;
  listRef: React.RefObject<HTMLDivElement | null>;
  pins: QuotePin[];
  onPinsChange: (pins: QuotePin[]) => void;
}) {
  const [btn, setBtn] = useState<{ quoted: string; x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<{
    quoted: string;
    x: number;
    y: number;
    comment: string;
  } | null>(null);
  const draftRootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const committingRef = useRef(false);
  const t = useT();

  // Belt-and-suspenders with key={sessionId}: clear popover if identity changes
  // without a full remount (or if parent reuses the instance).
  useEffect(() => {
    setBtn(null);
    setDraft(null);
    window.getSelection()?.removeAllRanges();
  }, [sessionId]);

  /** Clamp a center-anchored overlay so translate(-50%) stays inside the list. */
  const clampOverlay = useCallback(
    (
      centerX: number,
      anchorY: number,
      kind: "pop" | "draft",
    ): { x: number; y: number } => {
      const list = listRef.current;
      if (!list) return { x: centerX, y: anchorY };
      const hostW = list.clientWidth;
      const hostH = list.clientHeight;
      const scrollTop = list.scrollTop;
      const pad = 10;
      const halfW =
        kind === "draft"
          ? Math.min(280, Math.max(120, hostW - 24)) / 2
          : 48;
      const boxH = kind === "draft" ? 150 : 36;
      const x = Math.min(Math.max(halfW + pad, centerX), Math.max(halfW + pad, hostW - halfW - pad));
      // Prefer above selection for pop; keep draft fully visible in the viewport.
      let y = anchorY;
      if (kind === "pop") {
        if (y - boxH < scrollTop + pad) {
          y = Math.min(scrollTop + hostH - pad, anchorY + 28);
        }
      } else {
        const maxY = scrollTop + hostH - boxH - pad;
        const minY = scrollTop + pad;
        if (y > maxY) y = Math.max(minY, maxY);
        if (y < minY) y = minY;
      }
      return { x, y };
    },
    [listRef],
  );

  const readSelection = useCallback(() => {
    const list = listRef.current;
    if (!list) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = sel.toString().replace(/\r\n/g, "\n").trim();
    if (text.length < 1) return null;
    const range = sel.getRangeAt(0);
    if (!list.contains(range.commonAncestorContainer)) return null;
    const rect = range.getBoundingClientRect();
    // Ignore zero-size (can happen after reflow)
    if (rect.width < 1 && rect.height < 1) return null;
    const host = list.getBoundingClientRect();
    const rawX = rect.left - host.left + rect.width / 2;
    const rawY = rect.top - host.top + list.scrollTop;
    const clamped = clampOverlay(rawX, rawY, "pop");
    return {
      quoted: text,
      x: clamped.x,
      y: clamped.y,
    };
  }, [listRef, clampOverlay]);

  // Attach to the list element so we don't rely on React bubble (and avoid parent setState).
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onUp = (e: MouseEvent) => {
      if (draftRef.current) return;
      // Ignore mouseup that originated on our own chrome
      if (e.target instanceof Node) {
        const t = e.target as HTMLElement;
        if (t.closest(".quote-pop, .quote-draft, .quote-pin")) return;
      }
      const pos = readSelection();
      setBtn(pos);
    };
    list.addEventListener("mouseup", onUp);
    return () => list.removeEventListener("mouseup", onUp);
  }, [listRef, readSelection]);

  const commit = useCallback(
    (d: { quoted: string; x: number; y: number; comment: string }) => {
      if (committingRef.current) return;
      const comment = d.comment.trim();
      if (!comment) {
        setDraft(null);
        return;
      }
      committingRef.current = true;
      const pin: QuotePin = {
        id: newQuotePinId(),
        quoted: d.quoted,
        comment,
        x: d.x,
        y: d.y + 36,
      };
      onPinsChange([...pinsRef.current, pin]);
      setDraft(null);
      setBtn(null);
      window.setTimeout(() => {
        committingRef.current = false;
      }, 250);
    },
    [onPinsChange]
  );

  // Focus input when draft opens — do NOT use onBlur-to-cancel (that ate the empty box).
  useEffect(() => {
    if (!draft) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [draft]);

  // Click outside draft → pin if has text, else close (mousedown so we don't fight focus).
  useEffect(() => {
    if (!draft) return;
    const onDocDown = (e: MouseEvent) => {
      const root = draftRootRef.current;
      if (root && e.target instanceof Node && root.contains(e.target)) return;
      const d = draftRef.current;
      if (!d) return;
      if (d.comment.trim()) commit(d);
      else setDraft(null);
    };
    // Delay so the 评论 button click that opened the draft doesn't immediately close it.
    const t = window.setTimeout(() => {
      document.addEventListener("mousedown", onDocDown);
    }, 0);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onDocDown);
    };
  }, [draft, commit]);

  return (
    <>
      {pins.map((pin, index) => (
        <button
          key={pin.id}
          type="button"
          className="quote-pin"
          style={{ left: pin.x, top: pin.y }}
          title={`${index + 1}. ${pin.comment}`}
          aria-label={`Comment ${index + 1}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const clamped = clampOverlay(pin.x, Math.max(12, pin.y - 36), "draft");
            setDraft({
              quoted: pin.quoted,
              x: clamped.x,
              y: clamped.y,
              comment: pin.comment,
            });
            onPinsChange(pins.filter((p) => p.id !== pin.id));
            setBtn(null);
          }}
        >
          {index + 1}
        </button>
      ))}

      {btn && !draft && (
        <div className="quote-pop" style={{ left: btn.x, top: btn.y }} role="toolbar">
          <button
            type="button"
            className="quote-pop__btn"
            onMouseDown={(e) => {
              // Critical: preventDefault keeps the text selection highlight.
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const pos = readSelection() ?? btn;
              const clamped = clampOverlay(pos.x, pos.y, "draft");
              setDraft({
                quoted: pos.quoted,
                x: clamped.x,
                y: clamped.y,
                comment: "",
              });
              setBtn(null);
            }}
          >
            <MessageSquareQuote size={13} />
            {t("session.comment")}
          </button>
        </div>
      )}

      {draft && (
        <div
          ref={draftRootRef}
          className="quote-draft"
          style={{ left: draft.x, top: draft.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="quote-draft__quote" title={draft.quoted}>
            {draft.quoted.length > 120 ? `${draft.quoted.slice(0, 120)}…` : draft.quoted}
          </div>
          <textarea
            ref={inputRef}
            className="quote-draft__input"
            rows={3}
            placeholder={t("session.commentDraftPlaceholder")}
            value={draft.comment}
            onChange={(e) => setDraft((d) => (d ? { ...d, comment: e.target.value } : d))}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setDraft(null);
              }
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                commit(draft);
              }
            }}
          />
          <div className="quote-draft__actions">
            <button
              type="button"
              className="quote-draft__cancel"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setDraft(null)}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="quote-draft__ok"
              onMouseDown={(e) => e.preventDefault()}
              disabled={!draft.comment.trim()}
              onClick={() => commit(draft)}
            >
              {t("session.pinComment")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Live "Thought · Ns" label. Own 1s clock so the transcript list does not
 * re-render every second while thinking (selection-safe).
 */
const ThoughtDurationLabel = memo(function ThoughtDurationLabel({
  startMs,
  live,
}: {
  startMs: number;
  live?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [live]);
  if (live) {
    const sec = Math.max(0, Math.round((now - startMs) / 1000));
    return <>Thinking…{sec > 0 ? ` · ${sec}s` : ""}</>;
  }
  return <>Thought</>;
});

/** Mid-turn / first-chunk stall card with clear severity + interrupt CTA. */

function StallBanner({
  status,
  midTurn,
  awaitingFirstChunk = false,
  openToolTitle,
  openToolIsSubagent = false,
  lastActivityAt,
  longRunning = false,
  onInterrupt,
}: {
  status: SessionStatus;
  midTurn: boolean;
  awaitingFirstChunk?: boolean;
  openToolTitle?: string | null;
  openToolIsSubagent?: boolean;
  lastActivityAt: number | null;
  /** Persistent goal: sleeping between checks is the expected shape. */
  longRunning?: boolean;
  onInterrupt?: () => void | Promise<void>;
}) {
  const t = useT();
  // Own clock — never lift a ticker into the event list (selection wipe).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 2000);
    return () => window.clearInterval(id);
  }, []);
  const healthOpts = openToolIsSubagent
    ? { openSubagent: true as const }
    : longRunning
      ? { longRunning: true as const }
      : undefined;
  const health = activityHealth(status, lastActivityAt, now, healthOpts);
  // First-chunk waiting always shows; mid-turn only when quiet/stalled/stuck.
  // Subagent "live" silence is intentional — no banner until quiet+ (90s).
  const shouldShow =
    awaitingFirstChunk ||
    health === "quiet" ||
    health === "stalled" ||
    health === "stuck";
  if (!shouldShow) return null;

  const ago = lastActivityAt != null ? formatAgo(lastActivityAt, now) : undefined;
  const copy =
    stallBannerCopy(health, { midTurn, openToolTitle, openToolIsSubagent, ago }) ??
    (midTurn
      ? null
      : {
          title: t("v2transcript.waitingTitle"),
          body: t("v2transcript.waitingBody"),
        });
  if (!copy) return null;

  const severity =
    health === "stuck" ? "stuck" : health === "stalled" ? "stalled" : health === "quiet" ? "stale" : "";
  const showInterrupt =
    Boolean(onInterrupt) && (health === "quiet" || health === "stalled" || health === "stuck");

  return (
    <article
      className={`event-card event-card--waiting${severity ? ` is-${severity}` : ""}`}
      role="status"
      aria-live="polite"
    >
      <div className="event-card__icon">
        {health === "live" || health === "idle" ? (
          <span className="activity-dots" aria-hidden>
            <i /><i /><i />
          </span>
        ) : (
          <span className={`event-card__stall-mark is-${severity || "stale"}`} aria-hidden>
            !
          </span>
        )}
      </div>
      <div className="event-card__main">
        <span className="event-card__type">{copy.title}</span>
        <p className="event-card__waiting-copy">{copy.body}</p>
        {showInterrupt && (
          <div className="event-card__stall-actions">
            <button
              type="button"
              className="pill-action event-card__interrupt"
              onClick={() => void onInterrupt?.()}
            >
              <Square size={11} fill="currentColor" />
              Interrupt turn
            </button>
            <span className="event-card__stall-hint">or press Esc twice</span>
          </div>
        )}
      </div>
    </article>
  );
}


