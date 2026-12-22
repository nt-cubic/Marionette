/**
 * 顶部标签条：会话标签、分组（项目 / 聊天 / 浏览器）、伪标签（收纳盒 / 圆桌 / 用量 / 改动 / 文档 / 浏览器页）、
 * 拖拽分屏与撕出、右键菜单、溢出折叠。
 *
 * 改之前先读 docs/agents/workspace-tabs.md 的「标签分组的折叠不变量」与「标签右键菜单」：当前标签所在的组是渲染期派生、
 * 绝不写回；折叠清单的写入只有用户点组头和溢出策略两个来源；菜单行计划在 lib/tabMenu.ts。
 * 回归：verify-tab-groups.mts、verify-tab-menu.mts、verify-memo-box.mts。
 */
import { BarChart3, ChevronDown, ChevronUp, CircleX, Columns2, ExternalLink, Eye, FileText, Folder, FolderX, Globe, Inbox, Merge, Pin, Plus, Rows2, SquareArrowOutUpRight, UsersRound, X, FileDiff } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { agentInkStyle } from "../lib/agentInk";
import { isCursorOverWindow, setMergeHighlight } from "../lib/detachedWindow";
import { useT } from "../lib/i18n";
import { useSoftStyle } from "./soft/softIcons";
import { TabMenu, type OpenBesideEdge, type TabMenuItem } from "./SplitBesideMenu";
import type { DropEdge } from "../lib/splitWorkspace";
import type { Project, Session } from "../lib/types";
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
  closedTabItems,
  onReopenClosedTab,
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
  onWatch,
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
  /** Newest-first closed tabs for the "+" right-click menu. */
  closedTabItems?: () => { id: string; label: string; projectName: string }[];
  onReopenClosedTab?: (id: string) => void;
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
  /** Find another AI to watch this conversation. */
  onWatch?: (session: Session, at: { x: number; y: number }) => void;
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
  /** Hover card for session tabs (project, full title, cwd). */
  const [tabHover, setTabHover] = useState<{
    session: Session;
    left: number;
    top: number;
  } | null>(null);
  const tabHoverTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (tabHoverTimerRef.current != null) window.clearTimeout(tabHoverTimerRef.current);
    },
    [],
  );
  const showTabHover = (target: Session, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setTabHover({
      session: target,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 300)),
      top: rect.bottom + 6,
    });
  };
  const scheduleTabHover = (target: Session, el: HTMLElement) => {
    if (tabHoverTimerRef.current != null) window.clearTimeout(tabHoverTimerRef.current);
    tabHoverTimerRef.current = window.setTimeout(() => {
      tabHoverTimerRef.current = null;
      showTabHover(target, el);
    }, 450);
  };
  const cancelTabHover = () => {
    if (tabHoverTimerRef.current != null) {
      window.clearTimeout(tabHoverTimerRef.current);
      tabHoverTimerRef.current = null;
    }
    setTabHover(null);
  };
  /** Searchable closed-tab picker opened from the "+" right-click. */
  const [closedMenu, setClosedMenu] = useState<{
    x: number;
    y: number;
    query: string;
  } | null>(null);
  useEffect(() => {
    if (!closedMenu) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".closed-tabs-menu") || target?.closest(".editor-tab__new")) {
        return;
      }
      setClosedMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setClosedMenu(null);
    };
    const id = window.setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [closedMenu]);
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
      onWatch?: () => void;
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
      canWatch: Boolean(actions.onWatch),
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
        case "watch":
          return {
            key: row.id,
            label: t("links.tabWatch"),
            icon: <Eye size={13} aria-hidden />,
            separatorBefore: row.separatorBefore,
            run: () => actions.onWatch?.(),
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
            onWatch: onWatch
              ? () => onWatch(openSession, { x: e.clientX, y: e.clientY })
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
            onMouseEnter={(e) => {
              if (!detachedMode) scheduleTabHover(openSession, e.currentTarget);
            }}
            onMouseLeave={cancelTabHover}
            onFocus={(e) => {
              if (!detachedMode) showTabHover(openSession, e.currentTarget);
            }}
            onBlur={cancelTabHover}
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
        <button
          className="pill-action pill-action--icon pill-action--sm editor-tab__new"
          type="button"
          title={t("tabs.newConversationHint")}
          aria-label={t("tabs.newConversation")}
          data-tauri-drag-region="false"
          onClick={onNewTab}
          onContextMenu={(event) => {
            if (!closedTabItems || !onReopenClosedTab) return;
            event.preventDefault();
            event.stopPropagation();
            setClosedMenu({
              x: event.clientX,
              y: event.clientY,
              query: "",
            });
          }}
        >
          <Plus size={13} />
        </button>
      )}
    </div>
    {tabHover &&
      createPortal(
        <div
          className="tab-hover-card"
          role="tooltip"
          style={{
            left: tabHover.left,
            top: Math.min(tabHover.top, window.innerHeight - 110),
          }}
        >
          <div className="tab-hover-card__project">
            {projects?.find((p) => p.id === tabHover.session.projectId)?.name ??
              (tabHover.session.origin === "memo"
                ? t("shelf.memoBox")
                : t("tabs.chatProject"))}
          </div>
          <div className="tab-hover-card__title">{tabHover.session.label}</div>
          <div className="tab-hover-card__cwd">{tabHover.session.cwd}</div>
        </div>,
        document.body,
      )}
    {closedMenu &&
      closedTabItems &&
      onReopenClosedTab &&
      createPortal(
        <div
          className="split-beside-menu closed-tabs-menu"
          role="menu"
          style={{
            left: Math.max(8, Math.min(closedMenu.x - 180, window.innerWidth - 380)),
            top: Math.max(8, Math.min(closedMenu.y, window.innerHeight - 300)),
          }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <input
            className="closed-tabs-menu__search"
            autoFocus
            value={closedMenu.query}
            placeholder={t("tabs.closedTabsFilter")}
            aria-label={t("tabs.closedTabsFilter")}
            onChange={(event) =>
              setClosedMenu((current) =>
                current ? { ...current, query: event.target.value } : current,
              )
            }
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setClosedMenu(null);
              }
            }}
          />
          {(() => {
            const items = closedTabItems().filter((item) => {
              const needle = closedMenu.query.trim().toLowerCase();
              return (
                !needle ||
                item.label.toLowerCase().includes(needle) ||
                item.projectName.toLowerCase().includes(needle)
              );
            });
            if (items.length === 0) {
              return (
                <div className="closed-tabs-menu__empty">{t("tabs.closedTabsEmpty")}</div>
              );
            }
            return items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className="closed-tabs-menu__row"
                onClick={() => {
                  onReopenClosedTab(item.id);
                  setClosedMenu(null);
                }}
              >
                <span className="closed-tabs-menu__label">{item.label}</span>
                {item.projectName ? (
                  <small className="closed-tabs-menu__project">{item.projectName}</small>
                ) : null}
              </button>
            ));
          })()}
        </div>,
        document.body,
      )}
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
