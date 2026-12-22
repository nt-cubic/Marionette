import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { AlarmClock, Archive, Bell, BellOff, Check, ChevronRight, CloudMoon, Copy, Download, Eye, FolderOpen, GripVertical, Library, Mail, MailOpen, MoreHorizontal, Network, Pause, Pencil, Pin, PinOff, Plus, RefreshCw, Search, Send, Settings, SlidersHorizontal, SunMedium, Trash2, UsersRound, X } from "lucide-react";
// Refresh on a project row folds CLI history into the normal session list.
import type { AgentConfig, Project, Session } from "../lib/types";
import { t, useLocale, useT, type DictKey } from "../lib/i18n";
import { agentInkStyle } from "../lib/agentInk";
import { type ThemeMode } from "../lib/theme";
import type { Scheme, Style } from "../lib/appearance";
import { pinStamp, sortSessionsNewestFirst } from "../lib/sessionOrder";
import { loadFamilyFolds, saveFamilyFolds, shelfRows, workerTitle, type ShelfFamily, type ShelfRow } from "../lib/shelfFamily";
import { useLinks } from "../lib/links";
import { FamilyFold, FamilySummary, LinkMark } from "./shelf/ShelfFamily";
import {
  DEFAULT_SESSION_QUIET_MS,
  isSessionHiddenFromShelf,
  resolveSessionPresentation,
  temporaryProjectsForShelf,
  type SessionPresentationSignals,
  type SessionPresentationState,
  type TemporaryProjectReason,
} from "../lib/sessionGroups";
import { suspendControl } from "../lib/sessionSuspend";
import { sessionIsMuted } from "../lib/sessionMarks";
import { copyText } from "../lib/clipboard";
import { showToast } from "../lib/toast";
import { loadCollapsedProjectIds, saveCollapsedProjectIds } from "../lib/uiRestore";
import {
  CHAT_PROJECT_ID,
  setProjectShelf,
  engineCheckUpdate,
  engineEnable,
  engineRestoreFactory,
  engineStatus,
  type EngineDownloadProgress,
  engineStop,
  engineUpdate,
  enginePreferenceGet,
  enginePreferenceSet,
  telegramStatus,
  type EnginePreferenceInfo,
  type EngineStatus,
  type EngineUpdateInfo,
  type TelegramStatus,
} from "../lib/api";
import { ConfirmDialog } from "./ConfirmDialog";
import { SplitBesideMenu, type OpenBesideEdge } from "./SplitBesideMenu";
import { AppearanceMenu } from "./AppearanceMenu";
import { StaffRoster, type StaffRosterItem } from "./StaffRoster";
import { ProjectLibraryDialog } from "./ProjectLibraryDialog";
import { SoftBell, SoftBellOff, SoftCouncil, SoftLibrary, SoftMemo, SoftMoon, SoftNetwork, SoftSearch, SoftSend, SoftSettings, SoftSun, useSoftStyle } from "./soft/softIcons";
import type { DropEdge } from "../lib/splitWorkspace";
import { OPEN_ENGINE_EVENT, requestOpenSettings } from "../lib/shellActions";

/** Visible sessions per project before "Show more". Chat/memo lists use the same count as a scroll window. */
const SESSION_LIST_PREVIEW = 5;
/** Soft shows three loose chats before 更多 (canvas rail). */
const SOFT_CHAT_PREVIEW = 3;
const EMPTY_DONE_UNREAD: ReadonlySet<string> = new Set();
const LIBRARY_HINT_DISMISSED_KEY = "marionette-project-library-hint-dismissed";

function libraryHintDismissed(): boolean {
  try {
    return localStorage.getItem(LIBRARY_HINT_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Shelf popovers open upward from a footer button (`bottom` = distance above
 * the window floor). Their content is list-shaped and unbounded — model share,
 * Telegram settings, a long provider list — so the panel is capped to the
 * space above its anchor; past that the popover scrolls instead of running off
 * the top of the screen where its first rows could never be reached.
 */
function popoverAnchorStyle(anchor: { left: number; top: number }) {
  return {
    left: anchor.left,
    bottom: window.innerHeight - anchor.top + 6,
    maxHeight: Math.max(0, anchor.top - 12),
  };
}

/** Per-project memo cache: a keyed derived value recomputes only when a dep changes. */
function memoPerProject<T>(
  cache: Map<string, { deps: unknown[]; value: unknown }>,
  key: string,
  deps: unknown[],
  compute: () => T,
): T {
  const hit = cache.get(key);
  if (hit && hit.deps.length === deps.length && hit.deps.every((dep, i) => dep === deps[i])) {
    return hit.value as T;
  }
  const value = compute();
  cache.set(key, { deps, value });
  return value;
}

function magpieCredit(version?: string | null): string {
  const raw = version?.trim();
  // 进程内 Rust 引擎不是 magpie 进程，只兼容它的配置格式。
  if (raw?.startsWith("rust-")) return t("shelf.poweredByBuiltin");
  if (!raw) return t("shelf.poweredBy");
  return t("shelf.poweredByVersion", { version: raw.replace(/^v/i, "") });
}

/** Always-visible marker so a pinned row reads as pinned without hovering. */
function PinnedMark({ className }: { className: string }) {
  const t = useT();
  return (
    <span className={className} title={t("shelf.pinned")} aria-hidden>
      <Pin size={10} />
    </span>
  );
}

/** Right-click menu on a project row: the same "move back to library" as the ×. */
function ProjectContextMenu({
  x,
  y,
  onMove,
  onClose,
}: {
  x: number;
  y: number;
  onMove: () => void;
  onClose: () => void;
}) {
  const t = useT();
  useEffect(() => {
    const onDown = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(x, window.innerWidth - 188));
  const top = Math.max(8, Math.min(y, window.innerHeight - 48));
  return createPortal(
    <div
      className="split-beside-menu project-context-menu"
      style={{ left, top }}
      role="menu"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onMove();
          onClose();
        }}
      >
        <Library size={13} aria-hidden />
        {t("shelf.moveToLibrary")}
      </button>
    </div>,
    document.body,
  );
}

const TEMPORARY_REASON_KEY: Record<TemporaryProjectReason, DictKey> = {
  running: "shelf.temporaryRunning",
  waiting: "shelf.temporaryWaiting",
  error: "shelf.temporaryError",
};

/** Overflow menu for a session row: pin, rename, export. Park and delete stay on the row. */
function SessionMoreMenu({
  x,
  y,
  pinned,
  muted = false,
  unread = false,
  presentationState,
  onPin,
  onRename,
  onExport,
  onSettle,
  onSnoozeHour,
  onSnoozeTomorrow,
  onWake,
  onArchive,
  onRestore,
  onToggleMute,
  onToggleUnread,
  onOpenInBackground,
  onCopyId,
  onClose,
}: {
  x: number;
  y: number;
  pinned: boolean;
  muted?: boolean;
  unread?: boolean;
  presentationState: SessionPresentationState;
  onPin?: () => void;
  onRename?: () => void;
  onExport?: () => void;
  onSettle?: () => void;
  onSnoozeHour?: () => void;
  onSnoozeTomorrow?: () => void;
  onWake?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
  onToggleMute?: () => void;
  onToggleUnread?: () => void;
  onOpenInBackground?: () => void;
  onCopyId?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  useEffect(() => {
    const onDown = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(x - 176, window.innerWidth - 188));
  const top = Math.max(8, Math.min(y, window.innerHeight - 520));

  // Three groups: keep / put away / edit. A hairline only between groups that both show.
  const groupKeep =
    Boolean(onPin || onToggleMute || onToggleUnread || onOpenInBackground) ||
    (presentationState === "working" && Boolean(onSettle)) ||
    ((presentationState === "settled" || presentationState === "archived") && Boolean(onRestore));
  const groupAway =
    (presentationState !== "archived" &&
      presentationState !== "snoozed" &&
      Boolean(onSnoozeHour || onSnoozeTomorrow)) ||
    (presentationState === "snoozed" && Boolean(onWake)) ||
    (presentationState !== "archived" && Boolean(onArchive));
  const groupEdit = Boolean(onRename || onExport || onCopyId);
  const sep = <div className="split-beside-menu__sep" role="separator" />;

  return createPortal(
    <div
      className="split-beside-menu"
      style={{ left, top }}
      role="menu"
      onMouseDown={(event) => event.stopPropagation()}
    >
      {onPin && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onPin();
            onClose();
          }}
        >
          {pinned ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
          {pinned ? t("shelf.unpin") : t("shelf.pin")}
        </button>
      )}
      {onToggleMute && (
        <button
          type="button"
          role="menuitem"
          title={t("shelf.muteHint")}
          onClick={() => {
            onToggleMute();
            onClose();
          }}
        >
          {muted ? <Bell size={13} aria-hidden /> : <BellOff size={13} aria-hidden />}
          {muted ? t("shelf.unmute") : t("shelf.mute")}
        </button>
      )}
      {onToggleUnread && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onToggleUnread();
            onClose();
          }}
        >
          {unread ? <MailOpen size={13} aria-hidden /> : <Mail size={13} aria-hidden />}
          {unread ? t("shelf.markRead") : t("shelf.markUnread")}
        </button>
      )}
      {onOpenInBackground && (
        <button
          type="button"
          role="menuitem"
          title={t("shelf.openInBackgroundHint")}
          onClick={() => {
            onOpenInBackground();
            onClose();
          }}
        >
          <Eye size={13} aria-hidden />
          {t("shelf.openInBackground")}
        </button>
      )}
      {presentationState === "working" && onSettle && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onSettle();
            onClose();
          }}
        >
          <Check size={13} aria-hidden />
          {t("shelf.settle")}
        </button>
      )}
      {(presentationState === "settled" || presentationState === "archived") && onRestore && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRestore();
            onClose();
          }}
        >
          <SunMedium size={13} aria-hidden />
          {t("shelf.restore")}
        </button>
      )}
      {groupKeep && groupAway && sep}
      {presentationState !== "archived" &&
        presentationState !== "snoozed" &&
        onSnoozeHour && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onSnoozeHour();
            onClose();
          }}
        >
          <AlarmClock size={13} aria-hidden />
          {t("shelf.snoozeHour")}
        </button>
      )}
      {presentationState !== "archived" &&
        presentationState !== "snoozed" &&
        onSnoozeTomorrow && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onSnoozeTomorrow();
            onClose();
          }}
        >
          <CloudMoon size={13} aria-hidden />
          {t("shelf.snoozeTomorrow")}
        </button>
      )}
      {presentationState === "snoozed" && onWake && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onWake();
            onClose();
          }}
        >
          <SunMedium size={13} aria-hidden />
          {t("shelf.wake")}
        </button>
      )}
      {presentationState !== "archived" && onArchive && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onArchive();
            onClose();
          }}
        >
          <Archive size={13} aria-hidden />
          {t("shelf.archive")}
        </button>
      )}
      {(groupKeep || groupAway) && groupEdit && sep}
      {onRename && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRename();
            onClose();
          }}
        >
          <Pencil size={13} aria-hidden />
          {t("shelf.rename")}
        </button>
      )}
      {onExport && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onExport();
            onClose();
          }}
        >
          <Download size={13} aria-hidden />
          {t("shelf.exportMarkdown")}
        </button>
      )}
      {onCopyId && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCopyId();
            onClose();
          }}
        >
          <Copy size={13} aria-hidden />
          {t("shelf.copyId")}
        </button>
      )}
    </div>,
    document.body,
  );
}

type ProjectShelfProps = {
  agents: AgentConfig[];
  projects: Project[];
  sessions: Session[];
  currentProjectId: string;
  currentSessionId?: string;
  /** Dialogs that finished a turn while this window was looking elsewhere. */
  doneUnreadIds?: ReadonlySet<string>;
  /**
   * Project opened via Explorer "在此处打开 Marionette" — always listed first
   * with a small "此处" badge for this app session.
   */
  pinnedProjectId?: string | null;
  collapsed: boolean;
  theme: ThemeMode;
  onCollapse: () => void;
  onExpand: () => void;
  onToggleTheme: () => void;
  appearanceOpen: boolean;
  onAppearanceOpenChange: (open: boolean) => void;
  appearanceStyle: Style;
  onAppearanceStyleChange: (style: Style) => void;
  appearanceScheme: Scheme;
  onAppearanceSchemeChange: (scheme: Scheme) => void;
  appearanceCompactWhenMaximized: boolean;
  onAppearanceCompactWhenMaximizedChange: (value: boolean) => void;
  /** Desktop attention (taskbar flash + sound) for agent events and stalls. */
  desktopNotifyEnabled?: boolean;
  onToggleDesktopNotify?: () => void;
  onAddProject: () => void;
  onNewSession: (projectId: string) => void;
  onProjectSelect: (projectId: string) => void;
  onSessionSelect: (session: Session) => void;
  /** Split this session to the right or below the focused pane. */
  onOpenBeside?: (session: Session, edge: DropEdge) => void;
  onDeleteSession: (sessionId: string) => void;
  /** Pin / unpin a dialog so it sorts to the top of its project. */
  onToggleSessionPin?: (sessionId: string, pinned: boolean) => void;
  /** Mute / unmute one dialog's desktop alerts. */
  onToggleSessionMute?: (sessionId: string, muted: boolean) => void;
  /** Manual mark read / unread on one dialog. */
  onToggleSessionUnread?: (sessionId: string, unread: boolean) => void;
  /** Add the dialog to the tab strip without switching to it. */
  onOpenSessionInBackground?: (session: Session) => void;
  /**
   * P1-11 presentation signals supplied by App. Missing signals fall back to
   * the stored session status; absent callback keeps the persisted overrides
   * read-only (no settle/snooze/archive actions are rendered).
   */
  sessionPresentationSignals?: (sessionId: string) => SessionPresentationSignals | undefined;
  /** Dialogs with an approval / question / plan card up right now. */
  needsYouIds?: readonly string[];
  /** Dialogs created by AI delegation; drawn under the dialog that sent them. */
  workerSessions?: readonly Session[];
  /** Persist a shelf-only presentation state. Must never stop the agent process. */
  onSetSessionPresentation?: (
    sessionId: string,
    state: SessionPresentationState,
    snoozedUntil?: string | null,
  ) => void;
  /** Quiet period before App may auto-settle; defaults to 15 minutes. */
  presentationQuietMs?: number;
  onDeleteProject: (projectId: string) => void;
  /** Apply the project returned by `setProjectShelf` to the parent's list. */
  onProjectShelfChanged?: (project: Project) => void;
  /** Manual rename — always persists (like first-message auto-title). */
  onRenameSession?: (sessionId: string, label: string) => void;
  /** Park an idle dialog: stop its agent process, reconnect on the next send. */
  onSuspendSession?: (sessionId: string) => void;
  /**
   * Drag reorder. `place` is where the dragged row lands relative to the target:
   * before = insert above the line, after = insert below the line.
   */
  onReorderProjects?: (
    fromProjectId: string,
    toProjectId: string,
    place: "before" | "after"
  ) => void;
  /** Reveal project folder in the OS file manager. */
  onRevealProject?: (project: Project) => void;
  /** Default folder path for the Chat section. */
  defaultFolderPath?: string;
  /** Chat sessions to display in the Chat section. */
  chatSessions?: Session[];
  /** 收纳盒-grown dialogs (origin "memo") — their own section below 聊天. */
  memoSessions?: Session[];
  /** Open a chat session from the Chat section. */
  onChatSessionSelect?: (session: Session) => void;
  /** Create a new chat session. */
  onNewChat?: () => void;
  /** Open the memo page from the entry above the Chat section. */
  onOpenMemo?: () => void;
  /** How many items are in the memo box — always shown on the entry, like the tab badge. */
  memoCount?: number;
  /** Council Mode(多模型审议)整页入口。 */
  onOpenCouncil?: () => void;
  /** Open the Ctrl+K command palette (footer settings button). */
  onOpenPalette?: () => void;
  /** Export this dialog as Markdown (row ⋯ menu). */
  onExportSession?: (session: Session) => void;
  /** Scan this project's agent CLI stores into the normal session list. */
  externalScanning?: boolean;
  onRefreshExternal?: (projectId: string) => void;
  /** People-first staff rows above projects; never mixed into session counts. */
  staffRoster?: StaffRosterItem[];
  staffPaused?: boolean;
  onStaffSelect?: (staff: StaffRosterItem) => void;
  onHireStaff?: () => void;
  onToggleStaffPause?: () => void;
};

type DropHint = { targetId: string; place: "before" | "after" };

/** Shelf recency: `now`, `5m`, `3h`, `2d`, then `Oct 18` — fits the row's tail. */
function shelfRecency(iso: string | undefined, nowMs: number): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return "";
  const min = Math.floor((nowMs - ms) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function sessionIsBusy(status: Session["status"]): boolean {
  return status === "running" || status === "starting";
}

/**
 * Row status as a shape (WP17): running is a thin breathing ring around the agent
 * dot; waiting / error / unread-done are a tail dot. Words live only in the tooltip.
 */
type RowStatusTone = "running" | "waiting" | "error" | "done";

function sessionStatusShape(
  session: Session,
  doneUnread: boolean,
): { tone: RowStatusTone; labelKey: DictKey } | null {
  if (sessionIsBusy(session.status)) return { tone: "running", labelKey: "shelf.running" };
  if (session.status === "error") return { tone: "error", labelKey: "shelf.errorDot" };
  if (doneUnread) return { tone: "done", labelKey: "shelf.done" };
  if (session.status === "waiting") return { tone: "waiting", labelKey: "shelf.waitingDot" };
  return null;
}

const SESSION_STATUS_WORD: Record<string, DictKey> = {
  starting: "shelf.starting",
  running: "shelf.running",
  waiting: "shelf.waiting",
  exited: "shelf.idle",
  error: "shelf.error",
};

/** Shelf-top filter: which dialogs need a look right now. */
type ShelfStatusFilter = "running" | "waiting" | "done" | "error";

const SHELF_STATUS_ORDER: { id: ShelfStatusFilter; label: DictKey }[] = [
  { id: "running", label: "shelf.running" },
  { id: "waiting", label: "shelf.waiting" },
  { id: "done", label: "shelf.done" },
  { id: "error", label: "shelf.error" },
];

function sessionMatchesStatus(
  session: Session,
  filter: ShelfStatusFilter,
  doneUnread: ReadonlySet<string>,
): boolean {
  switch (filter) {
    case "running":
      return sessionIsBusy(session.status);
    case "waiting":
      return session.status === "waiting";
    case "done":
      return doneUnread.has(session.id) && !sessionIsBusy(session.status);
    case "error":
      return session.status === "error";
  }
}

export function ProjectShelf({
  agents,
  projects,
  sessions,
  currentProjectId,
  currentSessionId,
  doneUnreadIds,
  pinnedProjectId = null,
  onProjectSelect,
  onSessionSelect,
  onOpenBeside,
  onAddProject,
  onNewSession,
  theme,
  appearanceOpen,
  onAppearanceOpenChange,
  appearanceStyle,
  onAppearanceStyleChange,
  appearanceScheme,
  onAppearanceSchemeChange,
  appearanceCompactWhenMaximized,
  onAppearanceCompactWhenMaximizedChange,
  desktopNotifyEnabled = true,
  onToggleDesktopNotify,
  onDeleteSession,
  onToggleSessionPin,
  onToggleSessionMute,
  onToggleSessionUnread,
  onOpenSessionInBackground,
  sessionPresentationSignals,
  needsYouIds,
  workerSessions,
  onSetSessionPresentation,
  presentationQuietMs = DEFAULT_SESSION_QUIET_MS,
  onDeleteProject,
  onProjectShelfChanged,
  onRenameSession,
  onSuspendSession,
  onReorderProjects,
  onRevealProject,
  defaultFolderPath = "",
  chatSessions = [],
  memoSessions = [],
  onChatSessionSelect,
  onNewChat,
  onOpenMemo,
  memoCount = 0,
  onOpenCouncil,
  onOpenPalette,
  onExportSession,
  externalScanning = false,
  onRefreshExternal,
  staffRoster,
  staffPaused,
  onStaffSelect,
  onHireStaff,
  onToggleStaffPause,
}: ProjectShelfProps) {
  const unreadDone = doneUnreadIds ?? EMPTY_DONE_UNREAD;
  const t = useT();
  const soft = useSoftStyle();
  const locale = useLocale();
  /** Minute clock so an expired snooze surfaces without any other re-render. */
  const [presentationNow, setPresentationNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setPresentationNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const presentationPolicy = useMemo(
    () => ({ quietMs: presentationQuietMs }),
    [presentationQuietMs],
  );
  const presentationSignalFor = (session: Session) =>
    sessionPresentationSignals?.(session.id);
  const presentationStateFor = (session: Session) =>
    resolveSessionPresentation(
      session,
      presentationSignalFor(session),
      presentationPolicy,
      presentationNow,
    );
  const isHiddenByPresentation = (session: Session) =>
    isSessionHiddenFromShelf(
      session,
      presentationSignalFor(session),
      presentationPolicy,
      presentationNow,
    );
  /**
   * All dialog rows the shelf knows about, de-duplicated. Archived/snoozed
   * rows are pulled out of the normal lists into their own restore sections.
   */
  const presentationSessions = useMemo(() => {
    const byId = new Map<string, Session>();
    for (const session of [...sessions, ...chatSessions, ...memoSessions]) {
      byId.set(session.id, session);
    }
    return [...byId.values()];
  }, [sessions, chatSessions, memoSessions]);
  const shelfSessions = useMemo(
    () => sessions.filter((session) => !isHiddenByPresentation(session)),
    // presentationSignalFor is a render-local closure over these deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, sessionPresentationSignals, presentationPolicy, presentationNow],
  );
  const temporaryProjects = useMemo(() => {
    const signalsById = new Map<string, SessionPresentationSignals>();
    for (const session of sessions) {
      const signals = presentationSignalFor(session);
      if (signals) signalsById.set(session.id, signals);
    }
    return temporaryProjectsForShelf(projects, sessions, signalsById);
    // presentationSignalFor is a render-local closure over these deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, sessions, sessionPresentationSignals, presentationPolicy, presentationNow]);
  const temporaryByProject = useMemo(
    () => new Map(temporaryProjects.map((entry) => [entry.project.id, entry])),
    [temporaryProjects],
  );
  /** Loaded rows plus the library projects that must temporarily surface. */
  const shelfProjects = useMemo(
    () => [
      ...projects.filter((project) => project.shelf !== "library"),
      ...temporaryProjects.map((entry) => entry.project),
    ],
    [projects, temporaryProjects],
  );
  const libraryProjectCount = useMemo(
    () => projects.filter((project) => project.shelf === "library").length,
    [projects],
  );
  const archivedSessions = useMemo(
    () =>
      presentationSessions.filter(
        (session) => presentationStateFor(session) === "archived",
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [presentationSessions, sessionPresentationSignals, presentationPolicy, presentationNow],
  );
  const snoozedSessions = useMemo(
    () =>
      presentationSessions.filter(
        (session) => presentationStateFor(session) === "snoozed",
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [presentationSessions, sessionPresentationSignals, presentationPolicy, presentationNow],
  );
  const setPresentation = (
    session: Session,
    state: SessionPresentationState,
    snoozedUntil?: string | null,
  ) => onSetSessionPresentation?.(session.id, state, snoozedUntil ?? null);
  /** Two explicit snooze presets keep a wake time on every snooze. */
  const snoozeUntil = (preset: "hour" | "tomorrow"): string => {
    const now = Date.now();
    if (preset === "hour") return new Date(now + 60 * 60_000).toISOString();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    return tomorrow.toISOString();
  };
  /** Collapsed project ids (persisted). Default for unknown ids is expanded. */
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => loadCollapsedProjectIds());

  const applyShelfMove = async (
    projectId: string,
    shelf: "loaded" | "library",
  ) => {
    try {
      const project = await setProjectShelf(projectId, shelf);
      onProjectShelfChanged?.(project);
      if (shelf === "loaded") {
        setCollapsedProjects((current) => {
          if (!current.has(projectId)) return current;
          const next = new Set(current);
          next.delete(projectId);
          return next;
        });
      }
    } catch (error) {
      showToast({
        text: t("shelf.shelfMoveFailed"),
        detail: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
      throw error;
    }
  };

  const moveProjectToLibrary = (projectId: string) => {
    if (leavingProjectIds.has(projectId)) return;
    setLeavingProjectIds((current) => new Set(current).add(projectId));
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    window.setTimeout(() => {
      void applyShelfMove(projectId, "library").finally(() => {
        setLeavingProjectIds((current) => {
          const next = new Set(current);
          next.delete(projectId);
          return next;
        });
      });
    }, reduced ? 0 : 120);
  };

  /** Dialog "open": load it, then make sure the project is expanded in the shelf. */
  const openProjectFromLibrary = (projectId: string) => {
    setCollapsedProjects((current) => {
      if (!current.has(projectId)) return current;
      const next = new Set(current);
      next.delete(projectId);
      return next;
    });
    void applyShelfMove(projectId, "loaded").catch(() => undefined);
  };

  const [query, setQuery] = useState("");
  const [chatsExpanded, setChatsExpanded] = useState(false);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const [besideMenu, setBesideMenu] = useState<{
    session: Session;
    x: number;
    y: number;
  } | null>(null);
  const [moreMenu, setMoreMenu] = useState<{
    session: Session;
    x: number;
    y: number;
  } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{
    project: Project;
    x: number;
    y: number;
  } | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [leavingProjectIds, setLeavingProjectIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [hintDismissed, setHintDismissed] = useState(libraryHintDismissed);

  /**
   * Cross-use gateway (engine) popover. The engine auto-starts with the app
   * (2026-10-16 product decision: open the app and everything works); this
   * button is its always-visible status + one-click start, NOT a dialog —
   * models, sharing and keys live one hop deeper (footer link → the single
   * 模型设置 dialog, 2026-11-27).
   */
  const [engineOpen, setEngineOpen] = useState(false);
  const [engineUpdateInfo, setEngineUpdateInfo] = useState<EngineUpdateInfo | null>(null);
  const [enginePref, setEnginePref] = useState<EnginePreferenceInfo | null>(null);
  const [enginePrefBusy, setEnginePrefBusy] = useState<"rust" | "magpie" | null>(null);
  const [engineUpdateBusy, setEngineUpdateBusy] = useState<"check" | "update" | "restore" | null>(
    null,
  );
  const [engineUpdateError, setEngineUpdateError] = useState("");
  const [engineAnchor, setEngineAnchor] = useState<{ left: number; top: number } | null>(null);
  const [engineState, setEngineState] = useState<EngineStatus | null>(null);
  const engineBtnRef = useRef<HTMLButtonElement | null>(null);
  const enginePopRef = useRef<HTMLDivElement | null>(null);

  /**
   * Telegram 远程桥（docs/plans/telegram-bridge.md）。按钮常显状态，浮层承担：
   * token 粘贴（getMe 校验）→ 配对确认（bot 收到第一条私聊消息后挂起，
   * 1Hz 轮询把它带进浮层）→ 通知偏好开关。所有动作直连 api，不经 App。
   */
  const [tgState, setTgState] = useState<TelegramStatus | null>(null);
  // The panel itself is 设置 → 远程; the footer only mirrors on/off. A cheap
  // local status read every few seconds keeps it in step with edits there.
  useEffect(() => {
    const refresh = () => {
      void telegramStatus().then((next) => {
        if (next) setTgState(next);
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, []);

  /** Ctrl+K / settings button can open these popovers without deleting the footer icons. */
  useEffect(() => {
    const openEngine = () => {
      const rect = engineBtnRef.current?.getBoundingClientRect();
      setEngineAnchor(rect ? { left: rect.left, top: rect.top } : null);
      setEngineOpen(true);
    };
    window.addEventListener(OPEN_ENGINE_EVENT, openEngine);
    return () => {
      window.removeEventListener(OPEN_ENGINE_EVENT, openEngine);
    };
  }, []);

  const refreshEngine = useCallback(() => {
    void engineStatus().then(setEngineState);
    void enginePreferenceGet().then(setEnginePref);
  }, []);
  useEffect(refreshEngine, [refreshEngine]);

  // 引擎在后台起步/就绪/回收时状态行自动跟随——曾经只在挂载时拉一次，
  // 后台拉起完成后 UI 停在「启动中」，要手动点一下才刷（2026-10-31 用户
  // 实锤）。下载进度是独立事件，合并进 downloading 态。
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const keep = (fn: () => void) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    };
    void listen<EngineStatus>("engine-state-changed", (event) => {
      if (event.payload) setEngineState(event.payload);
    }).then(keep);
    void listen<EngineDownloadProgress>("engine-download-progress", (event) => {
      setEngineState((prev) =>
        prev?.state === "downloading" && event.payload
          ? { ...prev, downloaded: event.payload.downloaded, total: event.payload.total }
          : prev,
      );
    }).then(keep);
    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, []);

  const handleEngineCheckUpdate = useCallback(async () => {
    setEngineUpdateBusy("check");
    setEngineUpdateError("");
    try {
      const info = await engineCheckUpdate();
      if (!info) {
        setEngineUpdateError(t("shelf.updateCheckUnavailable"));
        return;
      }
      setEngineUpdateInfo(info);
      if (info.note) setEngineUpdateError(info.note);
    } catch (error) {
      setEngineUpdateError(error instanceof Error ? error.message : String(error));
    } finally {
      setEngineUpdateBusy(null);
    }
  }, []);

  const handleEngineUpdate = useCallback(async () => {
    setEngineUpdateBusy("update");
    setEngineUpdateError("");
    try {
      const snapshot = await engineUpdate();
      if (snapshot) setEngineState(snapshot);
      setEngineUpdateInfo((prev) =>
        prev
          ? {
              ...prev,
              updateAvailable: false,
              currentVersion: prev.latestVersion ?? prev.currentVersion,
            }
          : prev,
      );
      refreshEngine();
    } catch (error) {
      setEngineUpdateError(error instanceof Error ? error.message : String(error));
    } finally {
      setEngineUpdateBusy(null);
    }
  }, [refreshEngine]);

  const handleEngineRestoreFactory = useCallback(async () => {
    setEngineUpdateBusy("restore");
    setEngineUpdateError("");
    try {
      const snapshot = await engineRestoreFactory();
      if (snapshot) setEngineState(snapshot);
      setEngineUpdateInfo((prev) =>
        prev
          ? {
              ...prev,
              canRestoreFactory: false,
              currentVersion: prev.embeddedVersion ?? prev.currentVersion,
              updateAvailable: Boolean(
                prev.latestVersion &&
                  prev.embeddedVersion &&
                  prev.latestVersion !== prev.embeddedVersion,
              ),
            }
          : prev,
      );
      refreshEngine();
    } catch (error) {
      setEngineUpdateError(error instanceof Error ? error.message : String(error));
    } finally {
      setEngineUpdateBusy(null);
    }
  }, [refreshEngine]);

  /** Open popover: anchor + 1 Hz status polling (catches download/start transitions). */
  useEffect(() => {
    if (!engineOpen) return;
    refreshEngine();
    const timer = window.setInterval(refreshEngine, 1000);
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (enginePopRef.current?.contains(target) || engineBtnRef.current?.contains(target)) return;
      setEngineOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setEngineOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [engineOpen, refreshEngine]);

  /** Project ids whose session list is fully expanded past the preview cap. */
  const [sessionsExpandedByProject, setSessionsExpandedByProject] = useState<Set<string>>(() => new Set());

  // A finished dialog behind a collapsed project would be invisible — open it.
  useEffect(() => {
    if (unreadDone.size === 0) return;
    const projectIds = new Set<string>();
    for (const session of sessions) {
      if (unreadDone.has(session.id)) projectIds.add(session.projectId);
    }
    if (projectIds.size === 0) return;
    setCollapsedProjects((current) => {
      let changed = false;
      const next = new Set(current);
      for (const id of projectIds) {
        if (next.delete(id)) changed = true;
      }
      if (!changed) return current;
      saveCollapsedProjectIds(next);
      return next;
    });
  }, [unreadDone, sessions]);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  /** Hover preview: which row, anchored where. Opens after a short dwell. */
  const [hoverCard, setHoverCard] = useState<{ session: Session; top: number; left: number } | null>(null);
  const hoverTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hoverTimerRef.current), []);
  const hoverRow = (session: Session, el: HTMLElement | null) => {
    window.clearTimeout(hoverTimerRef.current);
    if (!el) {
      setHoverCard(null);
      return;
    }
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = el.getBoundingClientRect();
      setHoverCard({ session, top: rect.top, left: rect.right + 8 });
    }, 350);
  };
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  /** Pending destructive action — rendered as an in-app window instead of window.confirm. */
  const [pendingDelete, setPendingDelete] = useState<
    { kind: "project" | "session" | "chat"; id: string; label: string } | null
  >(null);
  /**
   * 内联删除确认（2026-10-31）：会话/对话行的删除不再弹窗——第一次点删除
   * 按钮原地变红进入「确认删除」态，再点即删，鼠标离开该行自动复位。连点
   * 多行清理时不用反复关弹窗。项目移除仍走弹窗（低频且更重）。
   */
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  /**
   * Pointer-based reorder (not HTML5 DnD).
   * WebView2 often won't start a drag from nested <button>s, and React state
   * set in dragstart is too late for dragover preventDefault — both broke order.
   */
  const [draggingProjectId, setDraggingProjectId] = useState<string | null>(null);
  /** Insertion line: which row edge the drop will land on. */
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const projectDragRef = useRef<{
    fromId: string;
    pointerId: number;
    startX: number;
    startY: number;
    armed: boolean;
  } | null>(null);
  const dropHintRef = useRef<DropHint | null>(null);
  dropHintRef.current = dropHint;
  /** Latest grip pointer position; the drop-target check runs once per frame. */
  const gripPointRef = useRef({ clientX: 0, clientY: 0 });
  const dragFrameRef = useRef(0);
  /** Per-project derived-list cache (filter+sort once per input change, not per render). */
  const projectShelfCacheRef = useRef(new Map<string, { deps: unknown[]; value: unknown }>());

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
    const next = renameDraft.trim() || "New session";
    onRenameSession(renamingId, next);
    setRenamingId(null);
  };

  const agentLabel = (agentId: string) =>
    agents.find((a) => a.id === agentId)?.label ?? agentId;

  const [statusFilter, setStatusFilter] = useState<ShelfStatusFilter | null>(null);
  /** 「待我处理」是独立于会话状态过滤的一维：只收窄员工行，不碰项目过滤。 */
  const [staffAttentionOnly, setStaffAttentionOnly] = useState(false);
  const statusCounts = useMemo(() => {
    const counts: Record<ShelfStatusFilter, number> = { running: 0, waiting: 0, done: 0, error: 0 };
    for (const session of presentationSessions) {
      // Archived / actively snoozed rows are not on the normal shelf, so the
      // filter chips must not count them either (counts and rows stay equal).
      if (isSessionHiddenFromShelf(session, sessionPresentationSignals?.(session.id), presentationPolicy, presentationNow)) {
        continue;
      }
      for (const { id } of SHELF_STATUS_ORDER) {
        if (sessionMatchesStatus(session, id, unreadDone)) counts[id] += 1;
      }
    }
    return counts;
  }, [presentationSessions, sessionPresentationSignals, presentationPolicy, presentationNow, unreadDone]);
  // A filter whose count drops to zero (the run finished) lets go by itself.
  const activeStatusFilter = statusFilter && statusCounts[statusFilter] > 0 ? statusFilter : null;
  // 归零不只是显示上放手——状态本身也要清掉。旧实现把 statusFilter 留在
  // state 里：下次任何对话再进入该状态，过滤会一声不响地重新挂上，用户
  // 看到的就是「列表突然又少了一截」（2026-10-25 反馈）。
  useEffect(() => {
    if (statusFilter && statusCounts[statusFilter] === 0) setStatusFilter(null);
  }, [statusFilter, statusCounts]);

  /** Search / status filter always reveal matching projects; otherwise respect saved collapse. */
  const isProjectExpanded = (projectId: string) =>
    Boolean(query.trim()) || activeStatusFilter != null || !collapsedProjects.has(projectId);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    // 纯状态过滤（无搜索词）：项目行全部保留，没有匹配的置灰——把项目整行
    // 藏掉会让用户以为项目/对话丢了（2026-10-25 反馈）。搜索仍然只留命中项。
    if (!q && activeStatusFilter) {
      const sessionsByProject = new Map<string, Session[]>();
      for (const session of shelfSessions) {
        if (sessionMatchesStatus(session, activeStatusFilter, unreadDone)) {
          const list = sessionsByProject.get(session.projectId) ?? [];
          list.push(session);
          sessionsByProject.set(session.projectId, list);
        }
      }
      return { projects: shelfProjects, sessionsByProject };
    }
    if (!q && !activeStatusFilter) {
      return { projects: shelfProjects, sessionsByProject: null as Map<string, Session[]> | null };
    }
    const statusOk = (session: Session) =>
      !activeStatusFilter || sessionMatchesStatus(session, activeStatusFilter, unreadDone);
    const sessionsByProject = new Map<string, Session[]>();
    const projectIds = new Set<string>();

    // Titles only: the box filters the names drawn in the shelf (project name,
    // session title). Transcript content is out of scope here — matching it
    // meant reading every transcript on each keystroke.
    for (const session of shelfSessions) {
      if (statusOk(session) && (!q || session.label.toLowerCase().includes(q))) {
        projectIds.add(session.projectId);
        const list = sessionsByProject.get(session.projectId) ?? [];
        list.push(session);
        sessionsByProject.set(session.projectId, list);
      }
    }

    for (const project of shelfProjects) {
      if (q && project.name.toLowerCase().includes(q)) {
        const own = shelfSessions.filter((s) => s.projectId === project.id && statusOk(s));
        // Under a status filter a name match alone does not list the project.
        if (activeStatusFilter && own.length === 0) continue;
        projectIds.add(project.id);
        if (!sessionsByProject.has(project.id)) sessionsByProject.set(project.id, own);
      }
    }

    return {
      projects: shelfProjects.filter((p) => projectIds.has(p.id)),
      sessionsByProject,
    };
  }, [shelfProjects, query, shelfSessions, activeStatusFilter, unreadDone]);

  const toggleProject = (projectId: string) => {
    setCollapsedProjects((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      saveCollapsedProjectIds(next);
      return next;
    });
  };

  const endProjectDrag = (commit: boolean) => {
    const drag = projectDragRef.current;
    projectDragRef.current = null;
    if (dragFrameRef.current) {
      window.cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = 0;
    }
    const fromId = drag?.fromId ?? null;
    const hint = dropHintRef.current;
    setDraggingProjectId(null);
    setDropHint(null);
    dropHintRef.current = null;
    document.body.classList.remove("is-project-reordering");
    if (
      !commit ||
      !drag?.armed ||
      !fromId ||
      !hint ||
      !onReorderProjects
    ) {
      return;
    }
    // No-op if the line sits on an edge that leaves order unchanged.
    onReorderProjects(fromId, hint.targetId, hint.place);
  };

  const onProjectGripPointerDown = (projectId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!onReorderProjects || searching || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* capture optional */
    }
    projectDragRef.current = {
      fromId: projectId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      armed: false,
    };
    setDraggingProjectId(projectId);
    setDropHint(null);
    dropHintRef.current = null;
    document.body.classList.add("is-project-reordering");
    if (dragFrameRef.current) {
      window.cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = 0;
    }
  };

  const computeGripDropHint = () => {
    dragFrameRef.current = 0;
    const drag = projectDragRef.current;
    if (!drag || !drag.armed) return;
    const { clientX, clientY } = gripPointRef.current;
    // elementFromPoint under capture still sees targets below the grip.
    const el = document.elementFromPoint(clientX, clientY);
    const group = el?.closest("[data-project-id]") as HTMLElement | null;
    const overId = group?.dataset.projectId ?? null;
    if (!overId || overId === drag.fromId) {
      // Still over self (or gap): clear line so we don't lie about the drop.
      if (dropHintRef.current) {
        dropHintRef.current = null;
        setDropHint(null);
      }
      return;
    }
    // Half-row rule: top half → insert before, bottom half → insert after.
    const rowEl = group?.querySelector(".project-row") as HTMLElement | null;
    const box = (rowEl ?? group)!.getBoundingClientRect();
    const place: "before" | "after" =
      clientY < box.top + box.height / 2 ? "before" : "after";
    const next: DropHint = { targetId: overId, place };
    const prev = dropHintRef.current;
    if (!prev || prev.targetId !== next.targetId || prev.place !== next.place) {
      dropHintRef.current = next;
      setDropHint(next);
    }
  };

  const onProjectGripPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = projectDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (!drag.armed && dist < 4) return;
    drag.armed = true;
    // Keep the latest pointer position; the drop-target computation coalesces per frame.
    gripPointRef.current = { clientX: event.clientX, clientY: event.clientY };
    if (dragFrameRef.current === 0) {
      dragFrameRef.current = window.requestAnimationFrame(computeGripDropHint);
    }
  };

  const onProjectGripPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = projectDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    endProjectDrag(true);
  };

  const onProjectGripPointerCancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = projectDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endProjectDrag(false);
  };

  const themeButton = (
    <button
      className="pill-action pill-action--icon pill-action--sm sidebar-footer__button"
      type="button"
      title={t("appearance.title")}
      aria-label={t("appearance.title")}
      aria-haspopup="dialog"
      aria-expanded={appearanceOpen}
      data-appearance-trigger=""
      onClick={() => onAppearanceOpenChange(!appearanceOpen)}
    >
      {soft ? (theme === "dim" ? <SoftMoon /> : <SoftSun />) : theme === "dim" ? <CloudMoon size={13} /> : <SunMedium size={13} />}
    </button>
  );

  const notifyButton = onToggleDesktopNotify ? (
    <button
      className={
        desktopNotifyEnabled
          ? "pill-action pill-action--icon pill-action--sm sidebar-footer__button is-notify-on"
          : "pill-action pill-action--icon pill-action--sm sidebar-footer__button is-notify-off"
      }
      type="button"
      title={desktopNotifyEnabled ? t("v2shelf.notifyOn") : t("v2shelf.notifyOff")}
      aria-label={t("palette.openNotify")}
      aria-haspopup="dialog"
      onClick={() => requestOpenSettings("notify")}
    >
      {soft ? (desktopNotifyEnabled ? <SoftBell /> : <SoftBellOff />) : desktopNotifyEnabled ? <Bell size={13} /> : <BellOff size={13} />}
    </button>
  ) : null;

  const engineRunning = engineState?.state === "running";
  const engineBusyTransient =
    engineState?.state === "downloading" || engineState?.state === "starting";
  const engineStatusLine = (() => {
    if (!engineState) return t("shelf.engineStateUnknown");
    switch (engineState.state) {
      case "running":
        return t("shelf.engineRunningAt", { port: engineState.port });
      case "downloading": {
        const { downloaded, total } = engineState;
        const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
        return total > 0
          ? t("shelf.engineDownloading", {
              done: mb(downloaded),
              total: mb(total),
              pct: Math.min(100, Math.round((downloaded / total) * 100)),
            })
          : t("shelf.downloadingSoon");
      }
      case "starting":
        return t("shelf.startingSoon");
      case "failed":
        return t("shelf.engineFailedWith", { error: engineState.error.slice(0, 120) });
      default:
        return t("shelf.engineOff");
    }
  })();

  /** running → on, downloading/starting → busy, failed → fail, else off. */
  const engineTone =
    engineState?.state === "running"
      ? "on"
      : engineBusyTransient
        ? "busy"
        : engineState?.state === "failed"
          ? "fail"
          : "off";
  const engineHeadline =
    engineTone === "on"
      ? t("shelf.running")
      : engineState?.state === "downloading"
        ? t("shelf.downloading")
        : engineState?.state === "starting"
          ? t("shelf.starting")
          : engineTone === "fail"
            ? t("shelf.engineFailed")
            : t("shelf.engineOff");
  const engineEntryHint = (() => {
    if (!engineState) return "";
    switch (engineState.state) {
      case "running":
        return t("shelf.engineRunningPort", { port: engineState.port });
      case "downloading":
        return engineState.total > 0
          ? t("shelf.engineDownloadPct", {
              pct: Math.min(100, Math.round((engineState.downloaded / engineState.total) * 100)),
            })
          : t("shelf.downloadingSoon");
      case "starting":
        return t("shelf.startingSoon");
      case "failed":
        return t("shelf.engineFailed");
      default:
        return t("shelf.engineClickToStart");
    }
  })();

  const gatewayRow = (
    <button
      ref={engineBtnRef}
      type="button"
      className={`engine-entry is-${engineTone}${engineOpen ? " is-open" : ""}`}
      aria-label={t("shelf.modelShareStatus", { state: engineHeadline })}
      aria-haspopup="dialog"
      aria-expanded={engineOpen}
      title={engineEntryHint || undefined}
      onClick={() => {
        const rect = engineBtnRef.current?.getBoundingClientRect();
        setEngineAnchor(rect ? { left: rect.left, top: rect.top } : null);
        setEngineOpen((open) => !open);
        // 一键启动：不在运行（且不在下载/启动中）时，点击即拉起网关；
        // 弹层只负责展示状态，凭据管理退到弹层底部入口。
        if (!engineRunning && !engineBusyTransient) {
          void engineEnable().then((snapshot) => {
            if (snapshot) setEngineState(snapshot);
            // The popover may be gone by now; say how the start went.
            if (snapshot?.state === "running") showToast({ text: t("shelf.modelShareStarted"), tone: "ok" });
            else if (snapshot === null || snapshot.state === "failed")
              showToast({ text: t("shelf.modelShareFailed"), detail: t("shelf.modelShareFailedDetail"), tone: "error" });
          });
        }
      }}
    >
      {soft ? <SoftNetwork className="engine-entry__icon" /> : <Network size={14} aria-hidden className="engine-entry__icon" />}
      <span className="engine-entry__label">{t("shelf.modelShare")}</span>
      <span className="engine-entry__dot" aria-hidden />
    </button>
  );

  const tgActive = Boolean(tgState?.enabled);
  const telegramButton = (
    <button
      type="button"
      className={
        tgActive
          ? "pill-action pill-action--icon pill-action--sm sidebar-footer__button is-notify-on"
          : "pill-action pill-action--icon pill-action--sm sidebar-footer__button is-notify-off"
      }
      title={
        tgActive
          ? t("shelf.tgTitleOn", {
              bot: tgState?.botUsername ? ` · @${tgState.botUsername}` : "",
            })
          : t("shelf.tgTitleOff")
      }
      aria-label={tgActive ? t("shelf.tgAriaOn") : t("shelf.tgAriaOff")}
      aria-pressed={tgActive}
      aria-haspopup="dialog"
      onClick={() => requestOpenSettings("remote")}
    >
      {soft ? <SoftSend /> : <Send size={13} />}
    </button>
  );

  const shelfFooter = (
    <div className="sidebar-bottom">
      {gatewayRow}
      <div className="sidebar-footer" ref={footerRef}>
        {onOpenPalette && (
          <button
            className="pill-action pill-action--icon pill-action--sm sidebar-footer__button"
            type="button"
            title={t("palette.openSettingsHint")}
            aria-label={t("palette.openSettings")}
            aria-haspopup="dialog"
            onClick={onOpenPalette}
          >
            {soft ? <SoftSettings /> : <Settings size={13} />}
          </button>
        )}
        {themeButton}
        {notifyButton}
        {telegramButton}
      </div>
    </div>
  );

  const searching = Boolean(query.trim()) || activeStatusFilter != null;

  // Workers under the dialog that sent them: lib/shelfFamily.ts.
  const needsYou = useMemo(() => new Set(needsYouIds ?? []), [needsYouIds]);
  const [familyFolds, setFamilyFolds] = useState<ReadonlyMap<string, boolean>>(loadFamilyFolds);
  const [openedFamilies, setOpenedFamilies] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFamily = (id: string, folded: boolean) => {
    const next = new Map(familyFolds);
    next.delete(id); // re-add at the end: the oldest choices are trimmed first
    next.set(id, folded);
    saveFamilyFolds(next);
    setFamilyFolds(next);
  };
  const shelfWorkers = useMemo(() => {
    const byProject = new Map<string, Session[]>();
    for (const worker of sortSessionsNewestFirst([...(workerSessions ?? [])])) {
      byProject.set(worker.projectId, [...(byProject.get(worker.projectId) ?? []), worker]);
    }
    return byProject;
  }, [workerSessions]);
  const rowsFor = (projectId: string, sorted: readonly Session[], preview: number) =>
    shelfRows({
      sessions: sorted,
      workers: shelfWorkers.get(projectId) ?? [],
      preview: searching ? Infinity : preview,
      unread: unreadDone,
      needsYou,
      currentId: currentSessionId,
      folds: familyFolds,
      opened: openedFamilies,
      filtering: searching,
    });
  const renderMoreRow = (row: Extract<ShelfRow, { kind: "more" }>) => (
    <button
      key={`${row.parentId}:more`}
      type="button"
      className="shelf-family__more"
      onClick={() => setOpenedFamilies((current) => new Set(current).add(row.parentId))}
    >
      {t("shelf.familyMore", { n: row.count })}
    </button>
  );
  const links = useLinks();
  const linkTitles = useMemo(() => {
    const label = new Map(presentationSessions.map((s) => [s.id, s.label]));
    const lines = new Map<string, string[]>();
    const add = (id: string, line: string) => lines.set(id, [...(lines.get(id) ?? []), line]);
    for (const link of links) {
      const source = label.get(link.sourceId);
      const watcher = label.get(link.watcherId);
      if (source == null || watcher == null) continue;
      add(link.watcherId, t("shelf.linkWatching", { name: source }));
      add(link.sourceId, t("shelf.linkWatched", { name: watcher }));
    }
    return new Map([...lines].map(([id, parts]) => [id, parts.join("\n")]));
    // `locale` stands in for `t`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [links, presentationSessions, locale]);
  const visibleChatSessions = useMemo(() => {
    const visible = chatSessions.filter((session) => !isHiddenByPresentation(session));
    if (!searching) return visible;
    const q = query.trim().toLowerCase();
    return visible.filter(
      (session) =>
        (!q || session.label.toLowerCase().includes(q)) &&
        (!activeStatusFilter || sessionMatchesStatus(session, activeStatusFilter, unreadDone)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatSessions, query, searching, activeStatusFilter, unreadDone, sessionPresentationSignals, presentationPolicy, presentationNow]);
  const sortedChatSessions = useMemo(
    () => sortSessionsNewestFirst(visibleChatSessions),
    [visibleChatSessions],
  );
  const chatPreviewCount = soft ? SOFT_CHAT_PREVIEW : SESSION_LIST_PREVIEW;
  const {
    rows: chatRows,
    topCount: chatTopCount,
    hiddenTop: hiddenChatCount,
  } = rowsFor(CHAT_PROJECT_ID, sortedChatSessions, chatsExpanded ? Infinity : chatPreviewCount);
  const visibleMemoSessions = useMemo(() => {
    const visible = memoSessions.filter((session) => !isHiddenByPresentation(session));
    if (!searching) return visible;
    const q = query.trim().toLowerCase();
    return visible.filter(
      (session) =>
        (!q || session.label.toLowerCase().includes(q)) &&
        (!activeStatusFilter || sessionMatchesStatus(session, activeStatusFilter, unreadDone)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoSessions, query, searching, activeStatusFilter, unreadDone, sessionPresentationSignals, presentationPolicy, presentationNow]);
  const staffQuery = query.trim().toLowerCase();
  const staffPendingTotal = useMemo(
    () => (staffRoster ?? []).reduce((sum, member) => sum + Math.max(0, member.pendingCount ?? 0), 0),
    [staffRoster],
  );
  const visibleStaff = useMemo(() => {
    let staff = staffRoster ?? [];
    if (staffAttentionOnly) staff = staff.filter((member) => (member.pendingCount ?? 0) > 0);
    if (!staffQuery) return staff;
    return staff.filter((member) =>
      [member.name, member.title, member.primaryTaskTitle ?? ""].some((value) =>
        value.toLowerCase().includes(staffQuery),
      ),
    );
  }, [staffRoster, staffQuery, staffAttentionOnly]);
  // 等待中的事项清零后过滤自动解除（与状态过滤自清同口径），不留一个空名单。
  useEffect(() => {
    if (staffAttentionOnly && staffPendingTotal === 0) setStaffAttentionOnly(false);
  }, [staffAttentionOnly, staffPendingTotal]);
  const hasStaffPath = Boolean(onStaffSelect || onHireStaff || onToggleStaffPause);
  // StaffRoster owns its empty state. Only expose it while hiring is possible,
  // and never turn "no search hit" into the misleading "hire your first".
  const showStaffRoster =
    hasStaffPath &&
    (visibleStaff.length > 0 || (!staffQuery && (staffRoster?.length ?? 0) === 0 && Boolean(onHireStaff)));

  const openRowMore = (session: Session, button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    setBesideMenu(null);
    setConfirmDeleteId(null);
    setMoreMenu({ session, x: rect.right, y: rect.bottom + 4 });
  };

  /** Park + delete stay on the row; pin / rename / export live in ⋯. */
  const renderRowActions = (session: Session, prefix: "chat-row" | "session-row") => {
    const park = suspendControl(session, session.label);
    const isRenaming = renamingId === session.id;
    if (isRenaming) return null;
    return (
      <span className={`${prefix}__actions`}>
        {park.shown && onSuspendSession && (
          <button
            className={`${prefix}__action`}
            type="button"
            title={t("shelf.park")}
            aria-label={t("shelf.park")}
            onClick={(event) => {
              event.stopPropagation();
              onSuspendSession(session.id);
            }}
          >
            <Pause size={12} />
          </button>
        )}
        <button
          className={`${prefix}__action ${prefix}__action--danger${confirmDeleteId === session.id ? " is-armed" : ""}`}
          type="button"
          title={confirmDeleteId === session.id ? t("shelf.confirmDelete") : t("common.delete")}
          aria-label={confirmDeleteId === session.id ? t("shelf.confirmDelete") : t("common.delete")}
          onClick={(event) => {
            event.stopPropagation();
            if (confirmDeleteId === session.id) {
              setConfirmDeleteId(null);
              onDeleteSession(session.id);
            } else {
              setConfirmDeleteId(session.id);
            }
          }}
        >
          {confirmDeleteId === session.id ? (
            <span className="row-action-confirm">{t("shelf.confirmDelete")}</span>
          ) : (
            <Trash2 size={12} />
          )}
        </button>
        <button
          className={`${prefix}__action${moreMenu?.session.id === session.id ? " is-open" : ""}`}
          type="button"
          title={t("shelf.more")}
          aria-label={t("shelf.more")}
          aria-haspopup="menu"
          aria-expanded={moreMenu?.session.id === session.id}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            if (moreMenu?.session.id === session.id) {
              setMoreMenu(null);
              return;
            }
            openRowMore(session, event.currentTarget);
          }}
        >
          <MoreHorizontal size={12} />
        </button>
      </span>
    );
  };

  /** One chat-row, shared by the 聊天 section and the 收纳盒 dialog group. */
  const renderChatRow = (session: Session, nested = false, family: ShelfFamily | null = null) => {
    const busy = sessionIsBusy(session.status);
    const isActive = session.id === currentSessionId;
    const isRenaming = renamingId === session.id;
    const pinned = pinStamp(session) != null;
    const doneUnread = unreadDone.has(session.id);
    const presentationState = presentationStateFor(session);
    const beginRename = () => {
      if (!onRenameSession) return;
      setRenamingId(session.id);
      setRenameDraft(session.label);
    };
    const chatStatus = sessionStatusShape(session, doneUnread);
    const chatDot = (
      <span
        className={`chat-row__dot${busy ? " is-busy" : ""}`}
        aria-hidden={busy ? undefined : true}
        role={busy ? "img" : undefined}
        aria-label={busy ? t("shelf.running") : undefined}
        title={busy ? t("shelf.running") : undefined}
      />
    );
    return (
      <div
        className={[
          "chat-row",
          nested ? "is-nested" : "",
          family ? "has-family" : "",
          isActive ? "is-active" : "",
          busy ? "is-running" : "",
          `is-${session.status}`,
          pinned ? "is-pinned" : "",
          doneUnread ? "is-done" : "",
          moreMenu?.session.id === session.id ? "is-more-open" : "",
        ].filter(Boolean).join(" ")}
        key={session.id}
        style={agentInkStyle(session.agentId)}
        onContextMenu={(event) => {
          if (!onOpenBeside) return;
          event.preventDefault();
          event.stopPropagation();
          setBesideMenu({ session, x: event.clientX, y: event.clientY });
        }}
        onMouseLeave={() => {
          setConfirmDeleteId((cur) => (cur === session.id ? null : cur));
        }}
      >
        {family && <FamilyFold family={family} label={session.label} onToggle={() => toggleFamily(session.id, !family.folded)} />}
        {isRenaming ? (
          <form
            className="chat-row__rename"
            onSubmit={(event) => {
              event.preventDefault();
              commitRename();
            }}
          >
            {chatDot}
            <input
              ref={renameInputRef}
              className="chat-row__rename-input"
              value={renameDraft}
                              aria-label={t("v2shelf.renameChat")}
              onChange={(event) => setRenameDraft(event.target.value)}
              onBlur={() => commitRename()}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setRenamingId(null);
                }
              }}
            />
          </form>
        ) : (
          <button
            className="chat-row__select"
            type="button"
            onClick={() => {
              setStatusFilter(null);
              onChatSessionSelect?.(session);
            }}
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              beginRename();
            }}
          >
            {chatDot}
            <span className="chat-row__content" title={session.label}>
              {pinned && <PinnedMark className="chat-row__pin" />}
              <strong>{nested ? workerTitle(session.label) : session.label}</strong>
            </span>
            <LinkMark title={linkTitles.get(session.id)} />
            {family && <FamilySummary family={family} />}
            {session.origin === "chief" && (
              <span className="shelf-origin-chip">{t("shelf.chiefOrigin")}</span>
            )}
            {session.origin === "chief-worker" && (
              <span className="shelf-origin-chip">{t("shelf.chiefWorkerOrigin")}</span>
            )}
            {session.origin === "agent-worker" && !nested && (
              <span className="shelf-origin-chip">{t("shelf.agentWorkerOrigin")}</span>
            )}
            {presentationState === "snoozed" && (
              <span className="shelf-origin-chip">{t("shelf.snoozed")}</span>
            )}
            {presentationState === "archived" && (
              <span className="shelf-origin-chip">{t("shelf.archived")}</span>
            )}
            {chatStatus && chatStatus.tone !== "running" && (
              <span
                className={`shelf-row-status is-${chatStatus.tone}`}
                role="img"
                aria-label={t(chatStatus.labelKey)}
                title={t(chatStatus.labelKey)}
              />
            )}
            <span className="chat-row__recency">{shelfRecency(session.lastActiveAt, Date.now())}</span>
          </button>
        )}
        {renderRowActions(session, "chat-row")}
      </div>
    );
  };
  const hasStatusCounts = SHELF_STATUS_ORDER.some(({ id }) => statusCounts[id] > 0);
  // Pin the Explorer "open here" project to the top of the shelf (still filterable).
  const allVisibleProjects = useMemo(() => {
    const list = filtered.projects;
    if (!pinnedProjectId) return list;
    const pinned = list.find((p) => p.id === pinnedProjectId);
    if (!pinned) return list;
    return [pinned, ...list.filter((p) => p.id !== pinnedProjectId)];
  }, [filtered.projects, pinnedProjectId]);
  // Projects always fully listed; only sessions inside a project use Show more/less.

  /**
   * A query that matched nothing anywhere in the shelf. The "no match" line is
   * shelf-wide but lives in the project list, so it must stay quiet while the
   * Chat list below is showing its own hits.
   */
  const noShelfMatch =
    searching &&
    allVisibleProjects.length === 0 &&
    visibleChatSessions.length === 0 &&
    visibleMemoSessions.length === 0 &&
    !(staffQuery && showStaffRoster && visibleStaff.length > 0);

  return (
    <>
    <section className="project-tree">
      {/* Same height as center tabs / right Information — flush to window top like Zed. */}
      <div className="sidebar-title titlebar-row">
        {/* Full-bleed drag layer behind the field; input sits above so typing still works. */}
        <div className="titlebar-drag-layer" data-tauri-drag-region />
        <label className="sidebar-search sidebar-search--input sidebar-search--titlebar">
          {soft ? <SoftSearch /> : <Search size={14} aria-hidden />}
          <input
            type="search"
            value={query}
            placeholder={t("v2shelf.search")}
            aria-label={t("v2shelf.searchAria")}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span className="shelf-search__hint" aria-hidden>{t("v2shelf.searchHint")}</span>
        </label>
      </div>

      <div
        className={`project-tree__body custom-scrollbar scrollbar-autohide${chatsExpanded ? " has-expanded-chats" : ""}`}
      >
      {staffPendingTotal > 0 && (
        <div className="shelf-status shelf-status--staff" role="toolbar" aria-label={t("staff.needsYou")}>
          <button
            type="button"
            className={`shelf-status__chip is-waiting${staffAttentionOnly ? " is-active" : ""}`}
            aria-pressed={staffAttentionOnly}
            title={staffAttentionOnly ? t("shelf.showAll") : t("staff.needsYou")}
            onClick={() => setStaffAttentionOnly((current) => !current)}
          >
            {t("staff.needsYou")}
            <span className="shelf-status__count">{staffPendingTotal}</span>
          </button>
        </div>
      )}
      {showStaffRoster && (
        <StaffRoster
          staff={visibleStaff}
          activeSessionId={currentSessionId}
          paused={staffPaused}
          onSelect={(member) => onStaffSelect?.(member)}
          onHire={() => onHireStaff?.()}
          onTogglePause={onToggleStaffPause}
        />
      )}
      {showStaffRoster && <div className="shelf-divider" aria-hidden />}
      {hasStatusCounts && (
        <div className="shelf-status" role="toolbar" aria-label={t("shelf.filterByStatus")}>
          {SHELF_STATUS_ORDER.filter(({ id }) => statusCounts[id] > 0).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`shelf-status__chip is-${id}${activeStatusFilter === id ? " is-active" : ""}`}
              aria-pressed={activeStatusFilter === id}
              title={activeStatusFilter === id ? t("shelf.showAll") : t("shelf.showOnly", { label: t(label) })}
              onClick={() => setStatusFilter(activeStatusFilter === id ? null : id)}
            >
              <span className="shelf-status__dot" aria-hidden />
              {t(label)}
              <span className="shelf-status__count">{statusCounts[id]}</span>
            </button>
          ))}
        </div>
      )}
      {activeStatusFilter && (
        <div className="shelf-filter-note">
          <span className="shelf-filter-note__text">
            {t("shelf.filterNote", {
              label: t(SHELF_STATUS_ORDER.find(({ id }) => id === activeStatusFilter)!.label),
              n: statusCounts[activeStatusFilter],
            })}
          </span>
          <button
            type="button"
            className="shelf-filter-note__clear"
            title={t("shelf.clearFilterAll")}
            aria-label={t("shelf.clearFilter")}
            onClick={() => setStatusFilter(null)}
          >
            <X size={12} />
          </button>
        </div>
      )}
      <div className="shelf-group">
        <span className="shelf-group__label">{t("v2shelf.projects")}</span>
        <span className="shelf-group__actions">
          <button
            className="shelf-group__library"
            type="button"
            title={t("shelf.projectLibrary")}
            aria-label={t("shelf.projectLibrary")}
            aria-haspopup="dialog"
            aria-expanded={libraryOpen}
            onClick={() => setLibraryOpen(true)}
          >
            <Library size={13} />
          </button>
          <button
            className="shelf-group__add"
            type="button"
            title={t("v2shelf.addProject")}
            aria-label={t("v2shelf.addProject")}
            onClick={onAddProject}
          >
            <Plus size={12} />
          </button>
        </span>
      </div>

      <div className="project-list custom-scrollbar scrollbar-autohide" aria-label={t("v2shelf.projectsAria")}>
        {!hintDismissed && libraryProjectCount > 0 && !searching && (
          <div className="shelf-library-hint" role="status">
            <span className="shelf-library-hint__text">
              {t("shelf.libraryHint", { n: libraryProjectCount })}
            </span>
            <button
              className="shelf-library-hint__open"
              type="button"
              onClick={() => setLibraryOpen(true)}
            >
              {t("shelf.openProjectLibrary")}
            </button>
            <button
              className="shelf-library-hint__close"
              type="button"
              title={t("common.close")}
              aria-label={t("shelf.dismissLibraryHint")}
              onClick={() => {
                setHintDismissed(true);
                try {
                  localStorage.setItem(LIBRARY_HINT_DISMISSED_KEY, "1");
                } catch {
                  /* storage denied */
                }
              }}
            >
              <X size={12} />
            </button>
          </div>
        )}
        {allVisibleProjects.length === 0 && !searching && (
          <div className="project-list__empty">{t("v2shelf.noProjects")}</div>
        )}
        {noShelfMatch && (
          <div className="project-list__empty">
            {query.trim() ? t("v2shelf.noMatchQuery", { name: query.trim() }) : t("shelf.noMatchInFilter")}
          </div>
        )}
        {allVisibleProjects.map((project) => {
          const temporary = temporaryByProject.get(project.id);
          const temporarySessions = temporary
            ? activeStatusFilter
              ? temporary.sessions.filter((session) =>
                  sessionMatchesStatus(session, activeStatusFilter, unreadDone),
                )
              : temporary.sessions
            : [];
          const derivedShelf = temporary
            ? {
                projectSessions: temporarySessions,
                ...rowsFor(project.id, sortSessionsNewestFirst(temporarySessions), Infinity),
              }
            : memoPerProject(
            projectShelfCacheRef.current,
            project.id,
            [filtered.sessionsByProject, shelfSessions, unreadDone, sessionsExpandedByProject, searching, activeStatusFilter, needsYou, currentSessionId, shelfWorkers, familyFolds, openedFamilies, Math.floor(Date.now() / 60000), locale],
            () => {
              const rawSessions = activeStatusFilter
                ? // ç¶æè¿æ»¤ä¸åä¸å° = æ²¡æå¹éï¼é¡¹ç®è¡ç½®ç°ãä¸åä¼è¯ï¼ï¼æç´¢ä¸
                  // æ è¿æ»¤æåéå¨éãæç´¢è·¯å¾ filtered åªå«å½ä¸­é¡¹ç®ï¼ä¸ä¼å°è¿ã
                  (filtered.sessionsByProject?.get(project.id) ?? [])
                : shelfSessions.filter((session) => session.projectId === project.id);
              // Pinned first, then recency — click-to-select must not jump the row.
              const projectSessions = sortSessionsNewestFirst(rawSessions);
              const preview = sessionsExpandedByProject.has(project.id) ? Infinity : SESSION_LIST_PREVIEW;
              return { projectSessions, ...rowsFor(project.id, projectSessions, preview) };
            },
          );
          const { projectSessions, rows: shownRows, topCount, hiddenTop: hiddenSessionCount } = derivedShelf;
          const projectExpanded = temporary ? true : isProjectExpanded(project.id);
          const filteredOutByStatus = activeStatusFilter != null && projectSessions.length === 0;
          const isLeaving = leavingProjectIds.has(project.id);

          const showLineBefore =
            dropHint?.targetId === project.id &&
            dropHint.place === "before" &&
            draggingProjectId != null &&
            draggingProjectId !== project.id;
          const showLineAfter =
            dropHint?.targetId === project.id &&
            dropHint.place === "after" &&
            draggingProjectId != null &&
            draggingProjectId !== project.id;

          const isPinnedHere = pinnedProjectId === project.id;
          const hasDoneUnread = projectSessions.some((session) => unreadDone.has(session.id));
          const rowClass = [
            "project-row",
            project.id === currentProjectId ? "is-active" : "",
            draggingProjectId === project.id ? "is-dragging" : "",
            isPinnedHere ? "is-open-here" : "",
            hasDoneUnread ? "is-done" : "",
            filteredOutByStatus ? "is-filtered-out" : "",
            temporary ? "is-temporary" : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <div
              className={`project-group${filteredOutByStatus ? " is-filtered-out" : ""}${temporary ? " is-temporary" : ""}${isLeaving ? " is-leaving" : ""}`}
              key={project.id}
              data-project-id={project.id}
              title={temporary ? t(TEMPORARY_REASON_KEY[temporary.reason]) : undefined}
            >
              {showLineBefore && (
                <div className="project-drop-line" aria-hidden>
                  <span className="project-drop-line__dot" />
                  <span className="project-drop-line__bar" />
                </div>
              )}
              <div
                className={rowClass}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setProjectMenu({ project, x: event.clientX, y: event.clientY });
                }}
              >
                {onReorderProjects && !searching ? (
                  <button
                    className="project-row__grip"
                    type="button"
                    title={t("v2shelf.dragReorder")}
                    aria-label={t("v2shelf.reorder", { name: project.name })}
                    onPointerDown={(e) => onProjectGripPointerDown(project.id, e)}
                    onPointerMove={onProjectGripPointerMove}
                    onPointerUp={onProjectGripPointerUp}
                    onPointerCancel={onProjectGripPointerCancel}
                  >
                    <GripVertical size={13} />
                  </button>
                ) : (
                  <span className="project-row__grip project-row__grip--spacer" aria-hidden />
                )}
                <button className="project-row__toggle" type="button" disabled={Boolean(temporary)} title={projectExpanded ? t("v2shelf.collapseProject") : t("v2shelf.expandProject")} aria-label={projectExpanded ? t("v2shelf.collapseNamed", { name: project.name }) : t("v2shelf.expandNamed", { name: project.name })} aria-expanded={projectExpanded} onClick={() => toggleProject(project.id)}>
                  <ChevronRight size={14} className={`project-row__chev${projectExpanded ? " is-open" : ""}`} />
                </button>
                <button
                  className="project-row__select"
                  type="button"
                  title={
                    temporary
                      ? t(TEMPORARY_REASON_KEY[temporary.reason])
                      : isPinnedHere
                        ? t("shelf.hereTitle", { path: project.rootPath })
                        : project.rootPath
                  }
                  onClick={() => {
                    // 点具体项目/对话 = 「带我去这里」，状态过滤随之解除——
                    // 过滤是用来找东西的，不是要一直留着的视图（2026-10-25）。
                    setStatusFilter(null);
                    if (temporary) void applyShelfMove(project.id, "loaded").catch(() => undefined);
                    onProjectSelect(project.id);
                  }}
                >
                  <span className="project-row__content">
                    <strong>{project.name}</strong>
                    {temporary && (
                      <em className="project-row__temp-badge">
                        {t("shelf.temporary")}
                      </em>
                    )}
                    {isPinnedHere && (
                      <em className="project-row__here-badge" title={t("shelf.hereBadgeTitle")}>
                        {t("shelf.here")}
                      </em>
                    )}
                    {hasDoneUnread && (
                      <em className="project-row__done-badge" title={t("shelf.doneBadgeTitle")}>
                        {t("shelf.doneBadge")}
                      </em>
                    )}
                  </span>
                </button>
                <span className="project-row__actions">
                  {!temporary && (
                    <button
                      className="project-row__action project-row__action--move"
                      type="button"
                      title={t("shelf.moveToLibrary")}
                      aria-label={t("shelf.moveToLibrary")}
                      disabled={isLeaving}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveProjectToLibrary(project.id);
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                  <button className="project-row__action" type="button" title={t("v2shelf.newSession")} aria-label={t("v2shelf.newSession")} onClick={() => onNewSession(project.id)}>
                    <Plus size={13} />
                  </button>
                  {onRefreshExternal && (
                    <button
                      className="project-row__action"
                      type="button"
                      title={t("shelf.refreshExternal")}
                      aria-label={t("v2shelf.refreshConversations", { name: project.name })}
                      disabled={externalScanning}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRefreshExternal(project.id);
                      }}
                    >
                      <RefreshCw size={12} className={externalScanning && project.id === currentProjectId ? "is-spinning" : undefined} />
                    </button>
                  )}
                  <button
                    className="project-row__action project-row__action--danger"
                    type="button"
                    title={t("v2shelf.removeProject", { name: project.name })}
                    aria-label={t("v2shelf.removeProject", { name: project.name })}
                    onClick={() => {
                      setPendingDelete({ kind: "project", id: project.id, label: project.name });
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                  {onRevealProject && (
                    <button
                      className="project-row__action"
                      type="button"
                      title={t("v2shelf.revealProject", { name: project.name })}
                      aria-label={t("v2shelf.revealProject", { name: project.name })}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRevealProject(project);
                      }}
                    >
                      <FolderOpen size={13} />
                    </button>
                  )}
                </span>
              </div>
              {showLineAfter && (
                <div className="project-drop-line" aria-hidden>
                  <span className="project-drop-line__dot" />
                  <span className="project-drop-line__bar" />
                </div>
              )}

              {projectExpanded && (
                <div className="project-sessions">
                  {projectSessions.length === 0 && !activeStatusFilter && (
                    <div className="session-row session-row--empty">{t("v2shelf.noSessions")}</div>
                  )}
                  {shownRows.map((row) => {
                    if (row.kind === "more") return renderMoreRow(row);
                    const { session, nested, family } = row;
                    const busy = sessionIsBusy(session.status);
                    const isRenaming = renamingId === session.id;
                    const pinned = pinStamp(session) != null;
                    const doneUnread = unreadDone.has(session.id);
                    const presentationState = presentationStateFor(session);
                    const beginRename = () => {
                      if (!onRenameSession) return;
                      setRenamingId(session.id);
                      setRenameDraft(session.label);
                    };
                    // Dot = which agent (its ink); status is a shape, never a word.
                    const statusMark = (
                      <span
                        className={`session-row__dot is-ink${busy ? " is-busy" : ""}`}
                        aria-hidden={busy ? undefined : true}
                        role={busy ? "img" : undefined}
                        aria-label={busy ? t("shelf.running") : undefined}
                        title={busy ? t("shelf.running") : undefined}
                      />
                    );
                    const statusShape = sessionStatusShape(session, doneUnread);
                    const recency = shelfRecency(session.lastActiveAt, Date.now());
                    const rowAria = [agentLabel(session.agentId), session.label, statusShape ? t(statusShape.labelKey) : "", recency]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <Fragment key={session.id}>
                      <div
                        className={[
                          "session-row",
                          nested ? "is-nested" : "",
                          family ? "has-family" : "",
                          session.id === currentSessionId ? "is-active" : "",
                          `is-${session.status}`,
                          pinned ? "is-pinned" : "",
                          doneUnread ? "is-done" : "",
                          moreMenu?.session.id === session.id ? "is-more-open" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={agentInkStyle(session.agentId)}
                        onMouseEnter={(event) => {
                          if (!isRenaming) hoverRow(session, event.currentTarget);
                        }}
                        onMouseLeave={() => {
                          hoverRow(session, null);
                          setConfirmDeleteId((cur) => (cur === session.id ? null : cur));
                        }}
                        onMouseDown={() => hoverRow(session, null)}
                        onContextMenu={(event) => {
                          if (!onOpenBeside) return;
                          event.preventDefault();
                          event.stopPropagation();
                          setBesideMenu({ session, x: event.clientX, y: event.clientY });
                        }}
                      >
                        {family && (
                          <FamilyFold family={family} label={session.label} onToggle={() => toggleFamily(session.id, !family.folded)} />
                        )}
                        {isRenaming ? (
                          <form
                            className="session-row__rename"
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitRename();
                            }}
                          >
                            {statusMark}
                            <input
                              ref={renameInputRef}
                              className="session-row__rename-input"
                              value={renameDraft}
                              aria-label={t("v2shelf.renameSession")}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => commitRename()}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  setRenamingId(null);
                                }
                              }}
                            />
                          </form>
                        ) : (
                          <button
                            className="session-row__select"
                            type="button"
                            aria-label={rowAria}
                            onClick={() => {
                              setStatusFilter(null);
                              if (temporary) void applyShelfMove(project.id, "loaded").catch(() => undefined);
                              onSessionSelect(session);
                            }}
                            onDoubleClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              beginRename();
                            }}
                          >
                            {statusMark}
                            <span className="session-row__content">
                              {pinned && <PinnedMark className="session-row__pin" />}
                              <strong>{nested ? workerTitle(session.label) : session.label}</strong>
                            </span>
                            <span className="session-row__time">
                              <LinkMark title={linkTitles.get(session.id)} />
                              {family && <FamilySummary family={family} />}
                              {session.origin === "chief" && (
                                <span className="shelf-origin-chip">{t("shelf.chiefOrigin")}</span>
                              )}
                              {session.origin === "chief-worker" && (
                                <span className="shelf-origin-chip">{t("shelf.chiefWorkerOrigin")}</span>
                              )}
                              {session.origin === "agent-worker" && !nested && (
                                <span className="shelf-origin-chip">{t("shelf.agentWorkerOrigin")}</span>
                              )}
                              {presentationState === "snoozed" && (
                                <span className="shelf-origin-chip">{t("shelf.snoozed")}</span>
                              )}
                              {presentationState === "archived" && (
                                <span className="shelf-origin-chip">{t("shelf.archived")}</span>
                              )}
                              {statusShape && statusShape.tone !== "running" && (
                                <span
                                  className={`shelf-row-status is-${statusShape.tone}`}
                                  role="img"
                                  aria-label={t(statusShape.labelKey)}
                                  title={t(statusShape.labelKey)}
                                />
                              )}
                              <span className="session-row__recency">{recency}</span>
                            </span>
                          </button>
                        )}
                        {renderRowActions(session, "session-row")}
                      </div>
                      </Fragment>
                    );
                  })}

                  {hiddenSessionCount > 0 && (
                    <div className="shelf-clip shelf-clip--sessions">
                      <div className="shelf-clip__fade" aria-hidden />
                      <button
                        className="shelf-clip__more"
                        type="button"
                        title={t("v2shelf.showMoreSessions", { n: hiddenSessionCount })}
                        aria-label={t("v2shelf.showMoreSessions", { n: hiddenSessionCount })}
                        onClick={() => {
                          setSessionsExpandedByProject((current) => {
                            const next = new Set(current);
                            next.add(project.id);
                            return next;
                          });
                        }}
                      >
                        {t("shelf.more")}
                      </button>
                    </div>
                  )}
                  {!searching &&
                    sessionsExpandedByProject.has(project.id) &&
                    topCount > SESSION_LIST_PREVIEW && (
                      <div className="shelf-clip shelf-clip--sessions shelf-clip--expanded">
                        <button
                          className="shelf-clip__more"
                          type="button"
                          title={t("v2shelf.showFewer")}
                          aria-label={t("v2shelf.showFewer")}
                          onClick={() => {
                            setSessionsExpandedByProject((current) => {
                              const next = new Set(current);
                              next.delete(project.id);
                              return next;
                            });
                          }}
                        >
                          {t("v2shelf.showLess")}
                        </button>
                      </div>
                    )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <button
        className="shelf-library-entry"
        type="button"
        title={t("shelf.projectLibrary")}
        aria-haspopup="dialog"
        aria-expanded={libraryOpen}
        onClick={() => setLibraryOpen(true)}
      >
        {soft ? <SoftLibrary size={13} /> : <Library size={13} aria-hidden />}
        <span>{t("shelf.projectLibrary")}</span>
      </button>

      {onOpenMemo && (
        <button
          className="shelf-memo-entry"
          type="button"
          onClick={onOpenMemo}
          aria-label={`${t("shelf.memoBox")} ${memoCount}`}
        >
          {soft ? <SoftMemo /> : <Archive size={13} aria-hidden />}
          <span className="shelf-memo-entry__label">{t("shelf.memoBox")}</span>
        </button>
      )}
      {onOpenCouncil && (
        <button className="shelf-memo-entry" type="button" onClick={onOpenCouncil} title={t("council.shelfEntryTitle")}>
          {soft ? <SoftCouncil /> : <UsersRound size={13} aria-hidden />}
          {t("council.shelfEntry")}
        </button>
      )}

      {/* ── Chat section ── */}
      {onChatSessionSelect && (
        <section className="chat-section">
          <div
            className="chat-section__header"
            title={defaultFolderPath ? t("shelf.chatWorkdir", { path: defaultFolderPath }) : t("shelf.chatWorkdirDefault")}
          >
            <span className="chat-section__title">
              <ChevronRight size={11} className="chat-section__chev" aria-hidden />
              {t("v2shelf.chats")}
            </span>
            {onNewChat && (
              <button
                className="pill-action pill-action--icon pill-action--sm chat-section__new"
                type="button"
                title={t("shelf.newChat")}
                aria-label={t("v2shelf.newChatAria")}
                onClick={() => onNewChat()}
              >
                <Plus size={12} />
              </button>
            )}
          </div>
          <div
            className={`chat-list custom-scrollbar scrollbar-autohide${chatsExpanded ? " is-expanded" : ""}`}
            aria-label={t("v2shelf.chatListAria")}
            style={{ ["--chat-list-preview" as string]: String(searching ? chatPreviewCount : Math.max(chatPreviewCount, chatRows.length)) }}
          >
            {chatRows.map((row) =>
              row.kind === "more" ? renderMoreRow(row) : renderChatRow(row.session, row.nested, row.family),
            )}
          </div>
          {hiddenChatCount > 0 && (
            <button
              className="shelf-clip__more shelf-clip__more--faint"
              type="button"
              title={t("v2shelf.showMoreSessions", { n: hiddenChatCount })}
              onClick={() => setChatsExpanded(true)}
            >
              {t("shelf.more")}
            </button>
          )}
          {!searching && chatsExpanded && chatTopCount > chatPreviewCount && (
            <button
              className="shelf-clip__more shelf-clip__more--faint"
              type="button"
              title={t("v2shelf.showFewer")}
              aria-label={t("v2shelf.showFewer")}
              onClick={() => setChatsExpanded(false)}
            >
              {t("v2shelf.showLess")}
            </button>
          )}
        </section>
      )}

      {/* ── 收纳盒 dialogs: conversations grown from memo materials ── */}
      {onChatSessionSelect && visibleMemoSessions.length > 0 && (
        <section className="chat-section chat-section--memo" aria-label={t("shelf.memoChats")}>
          <div className="chat-section__header" title={t("shelf.memoChatsTitle")}>
            <span className="chat-section__title">
              <Archive size={13} aria-hidden />
              {t("shelf.memoChats")}
            </span>
          </div>
          <div
            className="chat-list custom-scrollbar scrollbar-autohide"
            aria-label={t("shelf.memoChats")}
            style={{ ["--chat-list-preview" as string]: String(SESSION_LIST_PREVIEW) }}
          >
            {sortSessionsNewestFirst(visibleMemoSessions).map((session) => renderChatRow(session))}
          </div>
        </section>
      )}

      {/* P1-11: snoozed / archived rows leave the normal lists but keep a
          visible restore path. Hidden while searching (archive is search-out). */}
      {!searching && snoozedSessions.length > 0 && (
        <section className="chat-section chat-section--memo" aria-label={t("shelf.snoozedGroup")}>
          <div className="chat-section__header" title={t("shelf.snoozedGroupTitle")}>
            <span className="chat-section__title">
              <CloudMoon size={13} aria-hidden />
              {t("shelf.snoozedGroup")}
            </span>
            <span className="shelf-status__count">{snoozedSessions.length}</span>
          </div>
          <div className="chat-list custom-scrollbar scrollbar-autohide">
            {sortSessionsNewestFirst(snoozedSessions).map((session) => renderChatRow(session))}
          </div>
        </section>
      )}
      {!searching && archivedSessions.length > 0 && (
        <section className="chat-section chat-section--memo" aria-label={t("shelf.archivedGroup")}>
          <div className="chat-section__header" title={t("shelf.archivedGroupTitle")}>
            <span className="chat-section__title">
              <Archive size={13} aria-hidden />
              {t("shelf.archivedGroup")}
            </span>
            <span className="shelf-status__count">{archivedSessions.length}</span>
          </div>
          <div className="chat-list custom-scrollbar scrollbar-autohide">
            {sortSessionsNewestFirst(archivedSessions).map((session) => renderChatRow(session))}
          </div>
        </section>
      )}
      <ProjectLibraryDialog
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        projects={projects}
        sessions={presentationSessions}
        onOpenProject={openProjectFromLibrary}
        onAddFolder={onAddProject}
      />
      {projectMenu && (
        <ProjectContextMenu
          x={projectMenu.x}
          y={projectMenu.y}
          onMove={() => moveProjectToLibrary(projectMenu.project.id)}
          onClose={() => setProjectMenu(null)}
        />
      )}
      {shelfFooter}
      {engineOpen && engineAnchor && (
        <div
          ref={enginePopRef}
          className="proxy-popover engine-panel"
          role="dialog"
          aria-label={t("shelf.modelShare")}
          style={popoverAnchorStyle(engineAnchor)}
        >
          <div className="proxy-popover__header">
            <span className="proxy-popover__title">{t("shelf.modelShare")}</span>
            <button
              type="button"
              className="pill-action pill-action--icon pill-action--sm"
              aria-label={t("common.close")}
              onClick={() => setEngineOpen(false)}
            >
              <X size={12} />
            </button>
          </div>

          {/* Status, and the one action that matters right now. */}
          <section className={`engine-panel__status is-${engineTone}`}>
            <div className="engine-panel__state">
              <span className="engine-panel__dot" aria-hidden />
              <strong>{engineHeadline}</strong>
              {engineRunning && !engineState?.reused && (
                <button
                  type="button"
                  className="engine-panel__link engine-panel__stop"
                  title={t("shelf.engineStopTitle")}
                  onClick={() => {
                    void engineStop().then(() => refreshEngine());
                  }}
                >
                  {t("shelf.engineStop")}
                </button>
              )}
            </div>
            {engineState?.state === "running" && (
              <p className="engine-panel__where">
                127.0.0.1:{engineState.port}
                {engineState.version ? ` · ${engineState.version}` : ""}
              </p>
            )}
            {engineState?.state === "running" && engineState.reused && (
              <p className="engine-panel__note">{t("shelf.engineReused")}</p>
            )}
            {engineState?.state === "downloading" && (
              <div className="engine-panel__progress" aria-label={engineStatusLine}>
                <i
                  style={{
                    width: `${engineState.total > 0 ? Math.min(100, (engineState.downloaded / engineState.total) * 100) : 8}%`,
                  }}
                />
              </div>
            )}
            {engineState?.state === "failed" && (
              <p className="engine-panel__error">{engineState.error.slice(0, 240)}</p>
            )}
            {(!engineState || engineState.state === "absent") && (
              <p className="engine-panel__note">{t("shelf.engineIntro")}</p>
            )}
            {engineRunning ? null : (
              <button
                type="button"
                className="engine-panel__action"
                disabled={engineBusyTransient}
                onClick={() => {
                  void engineEnable().then((snapshot) => {
                    if (snapshot) setEngineState(snapshot);
                    refreshEngine();
                  });
                }}
              >
                {engineBusyTransient ? t("shelf.enginePreparing") : engineState?.state === "failed" ? t("shelf.engineRetryStart") : t("shelf.engineStart")}
              </button>
            )}
          </section>

          {/* Engine form (escape hatch): in-process Rust by default, magpie child as the fallback. */}
          <section className="engine-panel__section">
            <div className="engine-panel__section-head">
              <span>{t("shelf.engineFormTitle")}</span>
              <button
                type="button"
                className="engine-panel__link"
                disabled={engineUpdateBusy !== null || engineBusyTransient}
                onClick={() => void handleEngineCheckUpdate()}
              >
                <RefreshCw size={11} aria-hidden className={engineUpdateBusy === "check" ? "is-spinning" : undefined} />
                {engineUpdateBusy === "check" ? t("shelf.checking") : t("shelf.checkUpdate")}
              </button>
            </div>
            <div className="engine-panel__pref" title={t("shelf.engineFormNote")}>
              <button
                type="button"
                className="engine-panel__pref-row"
                aria-pressed={enginePref?.choice !== "magpie"}
                disabled={enginePrefBusy !== null || (enginePref?.choice !== "magpie" && enginePref !== null)}
                onClick={() => {
                  setEnginePrefBusy("rust");
                  void enginePreferenceSet("rust")
                    .then((info) => {
                      if (info) setEnginePref(info);
                    })
                    .catch(() => {})
                    .finally(() => {
                      setEnginePrefBusy(null);
                      refreshEngine();
                    });
                }}
              >
                <span className="engine-panel__pref-dot" data-on={enginePref?.choice !== "magpie"} aria-hidden />
                <span className="engine-panel__pref-label">
                  {t("shelf.engineFormRust")}
                  {enginePref?.running && enginePref.choice !== "magpie" && enginePref.runningVersion ? (
                    <small> {enginePref.runningVersion}</small>
                  ) : null}
                </span>
                {enginePrefBusy === "rust" ? <span className="proxy-popover__spinner" aria-hidden /> : null}
              </button>
              <button
                type="button"
                className="engine-panel__pref-row"
                aria-pressed={enginePref?.choice === "magpie"}
                disabled={enginePrefBusy !== null || enginePref?.choice === "magpie"}
                onClick={() => {
                  setEnginePrefBusy("magpie");
                  void enginePreferenceSet("magpie")
                    .then((info) => {
                      if (info) setEnginePref(info);
                    })
                    .catch(() => {})
                    .finally(() => {
                      setEnginePrefBusy(null);
                      refreshEngine();
                      // magpie 没装时，「检查更新」会给出下载按钮。
                      void handleEngineCheckUpdate();
                    });
                }}
              >
                <span className="engine-panel__pref-dot" data-on={enginePref?.choice === "magpie"} aria-hidden />
                <span className="engine-panel__pref-label">
                  {t("shelf.engineFormMagpie")}
                  {enginePref?.magpieInstalled ? (
                    enginePref.magpieVersion ? <small> {enginePref.magpieVersion}</small> : null
                  ) : (
                    <small> {t("shelf.engineFormMagpieMissing")}</small>
                  )}
                </span>
                {enginePrefBusy === "magpie" ? <span className="proxy-popover__spinner" aria-hidden /> : null}
              </button>
            </div>
            {engineUpdateInfo ? (
              <dl className="engine-panel__kv">
                <dt>{t("shelf.engineLocal")}</dt>
                <dd>{engineUpdateInfo.currentVersion ?? t("shelf.engineNotInstalled")}</dd>
                {engineUpdateInfo.latestVersion && (
                  <>
                    <dt>{t("shelf.engineLatest")}</dt>
                    <dd className={engineUpdateInfo.updateAvailable ? "is-new" : undefined}>
                      {engineUpdateInfo.latestVersion}
                    </dd>
                  </>
                )}
                {engineUpdateInfo.embeddedVersion && (
                  <>
                    <dt>{t("shelf.engineFactory")}</dt>
                    <dd>{engineUpdateInfo.embeddedVersion}</dd>
                  </>
                )}
              </dl>
            ) : null}
            {(engineUpdateInfo?.updateAvailable || engineUpdateInfo?.canRestoreFactory) && (
              <div className="engine-panel__row">
                {engineUpdateInfo?.updateAvailable && (
                  <button
                    type="button"
                    className="engine-panel__action is-small"
                    disabled={engineUpdateBusy !== null || engineBusyTransient}
                    title={t("shelf.engineUpdateTitle")}
                    onClick={() => void handleEngineUpdate()}
                  >
                    {engineUpdateBusy === "update" ? t("shelf.updating") : t("shelf.updateTo", { version: engineUpdateInfo.latestVersion })}
                  </button>
                )}
                {engineUpdateInfo?.canRestoreFactory && (
                  <button
                    type="button"
                    className="engine-panel__link"
                    disabled={engineUpdateBusy !== null || engineBusyTransient}
                    title={t("shelf.engineRestoreTitle")}
                    onClick={() => void handleEngineRestoreFactory()}
                  >
                    {engineUpdateBusy === "restore" ? t("shelf.restoring") : t("shelf.engineRestore")}
                  </button>
                )}
              </div>
            )}
            {engineUpdateError && (
              <p className="engine-panel__error" role="status">
                {engineUpdateError}
              </p>
            )}
          </section>

          {/* Where the models and keys are managed. */}
          <nav className="engine-panel__nav">
            <button
              type="button"
              className="engine-panel__nav-row"
              onClick={() => {
                setEngineOpen(false);
                requestOpenSettings("models");
              }}
            >
              <SlidersHorizontal size={12} aria-hidden />
              <span title={t("shelf.modelsAndSourcesHint")}>{t("shelf.modelsAndSources")}</span>
              <ChevronRight size={12} aria-hidden />
            </button>
          </nav>
          {engineRunning && !(engineState?.state === "running" && engineState.version?.startsWith("rust-")) && (
            <p className="engine-panel__credit">
              {magpieCredit(engineState?.state === "running" ? engineState.version : undefined)}
            </p>
          )}
        </div>
      )}
      </div>
    </section>
    {pendingDelete && (
      <ConfirmDialog
        title={
          pendingDelete.kind === "project"
            ? t("shelf.removeProject")
            : pendingDelete.kind === "chat"
              ? t("shelf.deleteConversation")
              : "Delete session"
        }
        itemName={pendingDelete.label}
        description={
          pendingDelete.kind === "project"
            ? t("shelf.removeProjectDesc")
            : pendingDelete.kind === "chat"
              ? t("shelf.deleteConversationDesc")
              : "This removes its local transcript and cannot be undone."
        }
        confirmLabel={
          pendingDelete.kind === "project"
            ? t("common.remove")
            : pendingDelete.kind === "session"
              ? "Delete"
              : t("common.delete")
        }
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (target.kind === "project") onDeleteProject(target.id);
          else onDeleteSession(target.id);
        }}
      />
    )}
    {hoverCard && !besideMenu && (
        <div
          className="shelf-peek"
          role="tooltip"
          style={{ top: Math.min(hoverCard.top, window.innerHeight - 190), left: hoverCard.left }}
        >
          <div className="shelf-peek__title">{hoverCard.session.label}</div>
          <div className="shelf-peek__row">
            <span
              className={`shelf-peek__status is-${hoverCard.session.status}${
                unreadDone.has(hoverCard.session.id) && !sessionIsBusy(hoverCard.session.status) ? " is-done" : ""
              }`}
            >
              {unreadDone.has(hoverCard.session.id) && !sessionIsBusy(hoverCard.session.status)
                ? t("shelf.done")
                : SESSION_STATUS_WORD[hoverCard.session.status]
                  ? t(SESSION_STATUS_WORD[hoverCard.session.status]!)
                  : hoverCard.session.status}
            </span>
            <span>{agentLabel(hoverCard.session.agentId)}</span>
          </div>
          {(hoverCard.session.preferredModel || hoverCard.session.preferredMode) && (
            <div className="shelf-peek__meta">
              {[hoverCard.session.preferredModel, hoverCard.session.preferredMode].filter(Boolean).join(" · ")}
            </div>
          )}
          <div className="shelf-peek__meta">
            {projects.find((p) => p.id === hoverCard.session.projectId)?.name ??
              (hoverCard.session.origin === "memo" ? t("shelf.memoBox") : t("common.chat"))}
            {hoverCard.session.origin === "import" ? t("shelf.importedSuffix") : ""}
          </div>
          <div className="shelf-peek__meta">
            {t("shelf.started")}{" "}
            {new Date(hoverCard.session.startedAt).toLocaleString(undefined, {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
            {" · "}{t("shelf.recent")}{" "}
            {new Date(hoverCard.session.lastActiveAt).toLocaleString(undefined, {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
          <div className="shelf-peek__meta shelf-peek__hint">{t("shelf.peekHint")}</div>
        </div>
      )}
    {appearanceOpen && (
      <AppearanceMenu
        style={appearanceStyle}
        scheme={appearanceScheme}
        compactWhenMaximized={appearanceCompactWhenMaximized}
        onStyleChange={onAppearanceStyleChange}
        onSchemeChange={onAppearanceSchemeChange}
        onCompactWhenMaximizedChange={onAppearanceCompactWhenMaximizedChange}
        onClose={() => onAppearanceOpenChange(false)}
      />
    )}
    {besideMenu && onOpenBeside && (
      <SplitBesideMenu
        x={besideMenu.x}
        y={besideMenu.y}
        onPick={(edge: OpenBesideEdge) => onOpenBeside(besideMenu.session, edge)}
        onClose={() => setBesideMenu(null)}
      />
    )}
    {moreMenu && (
      <SessionMoreMenu
        key={moreMenu.session.id}
        x={moreMenu.x}
        y={moreMenu.y}
        pinned={pinStamp(moreMenu.session) != null}
        muted={sessionIsMuted(moreMenu.session)}
        unread={unreadDone.has(moreMenu.session.id)}
        presentationState={presentationStateFor(moreMenu.session)}
        onSettle={
          onSetSessionPresentation
            ? () => setPresentation(moreMenu.session, "settled")
            : undefined
        }
        onToggleMute={
          onToggleSessionMute
            ? () =>
                onToggleSessionMute(
                  moreMenu.session.id,
                  !sessionIsMuted(moreMenu.session),
                )
            : undefined
        }
        onToggleUnread={
          onToggleSessionUnread
            ? () =>
                onToggleSessionUnread(
                  moreMenu.session.id,
                  !unreadDone.has(moreMenu.session.id),
                )
            : undefined
        }
        onOpenInBackground={
          onOpenSessionInBackground
            ? () => onOpenSessionInBackground(moreMenu.session)
            : undefined
        }
        onCopyId={() => {
          void copyText(moreMenu.session.id).then((ok) => {
            showToast({
              text: ok ? t("shelf.copyIdDone") : t("shelf.copyIdFailed"),
              tone: ok ? "ok" : "error",
              duration: 2200,
            });
          });
        }}
        onSnoozeHour={
          onSetSessionPresentation
            ? () => setPresentation(moreMenu.session, "snoozed", snoozeUntil("hour"))
            : undefined
        }
        onSnoozeTomorrow={
          onSetSessionPresentation
            ? () => setPresentation(moreMenu.session, "snoozed", snoozeUntil("tomorrow"))
            : undefined
        }
        onWake={
          onSetSessionPresentation
            ? () => setPresentation(moreMenu.session, "working")
            : undefined
        }
        onArchive={
          onSetSessionPresentation
            ? () => setPresentation(moreMenu.session, "archived")
            : undefined
        }
        onRestore={
          onSetSessionPresentation
            ? () => setPresentation(moreMenu.session, "working")
            : undefined
        }
        onPin={
          onToggleSessionPin
            ? () =>
                onToggleSessionPin(
                  moreMenu.session.id,
                  pinStamp(moreMenu.session) == null,
                )
            : undefined
        }
        onRename={
          onRenameSession
            ? () => {
                setRenamingId(moreMenu.session.id);
                setRenameDraft(moreMenu.session.label);
              }
            : undefined
        }
        onExport={onExportSession ? () => onExportSession(moreMenu.session) : undefined}
        onClose={() => setMoreMenu(null)}
      />
    )}
    </>
  );
}
