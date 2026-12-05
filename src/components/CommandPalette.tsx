import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, CornerDownRight, Search } from "lucide-react";
import { t as baseT, useLocale, useT } from "../lib/i18n";
import type { TranscriptSearchHit } from "../lib/api";
import { previewScene } from "../lib/mockScene";
import type { Project, Session } from "../lib/types";
import { useSlidingIndicator } from "../lib/useSlidingIndicator";

export type PaletteAction = {
  id: string;
  label: string;
  /** Shortcut or short context, shown quiet on the right. */
  hint?: string;
  /** Empty-query shortcut. Everything else stays searchable and folds away. */
  primary?: boolean;
  group?: "create" | "workspace" | "settings" | "staff" | "system";
  run: () => void;
};

type PaletteRow =
  | { kind: "session"; key: string; session: Session; chat: boolean }
  | { kind: "project"; key: string; project: Project }
  | { kind: "action"; key: string; action: PaletteAction }
  | { kind: "body"; key: string; hit: TranscriptSearchHit; label: string }
  | { kind: "more"; key: string; expand: boolean; count: number }
  | {
      kind: "preview";
      key: string;
      icon: PreviewIcon;
      title: ReactNode;
      meta?: string;
      recency?: string;
      kbd?: string;
    };

type CommandPaletteProps = {
  sessions: Session[];
  chatSessions: Session[];
  projects: Project[];
  currentSessionId?: string | null;
  doneUnreadIds?: ReadonlySet<string>;
  agentLabel: (agentId: string) => string;
  actions: PaletteAction[];
  onOpenSession: (session: Session) => void;
  onOpenChat: (session: Session) => void;
  onSelectProject: (projectId: string) => void;
  onClose: () => void;
  /** S10: debounced transcript body search (Rust sidecar index). */
  bodySearch?: (query: string) => Promise<TranscriptSearchHit[]>;
  onOpenBodyHit?: (hit: TranscriptSearchHit) => void;
  sessionLabelById?: (id: string) => string;
};

const RECENT_SHOWN = 6;
const SESSIONS_SHOWN = 12;
const PROJECTS_SHOWN = 5;
const ACTION_GROUP_ORDER = ["create", "workspace", "settings", "staff", "system"] as const;

function readPreviewQuery(): string | null {
  if (previewScene() !== "ref" || typeof window === "undefined") return null;
  try {
    return new URLSearchParams(window.location.search).get("pquery");
  } catch {
    return null;
  }
}

type PreviewIcon = "bars" | "list" | "circle" | "star" | "settings" | "plus";

function PreviewGlyph({ icon }: { icon: PreviewIcon }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      aria-hidden="true"
    >
      {icon === "bars" && <path d="M2.5 13.5h11M4.5 11V7.5M8 11V4M11.5 11V9" />}
      {icon === "list" && <path d="M3 4h10M3 8h10M3 12h6" />}
      {icon === "circle" && <circle cx="8" cy="8" r="2.5" />}
      {icon === "star" && (
        <path d="M8 2.5l1.6 3.4 3.7.4-2.8 2.5.8 3.7L8 10.6l-3.3 1.9.8-3.7-2.8-2.5 3.7-.4z" />
      )}
      {icon === "settings" && (
        <>
          <circle cx="8" cy="8" r="2" />
          <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
        </>
      )}
      {icon === "plus" && <path d="M8 3v10M3 8h10" />}
    </svg>
  );
}

/** Bold the parts of `text` that the query matched, as the canvas does. */
function highlightText(text: string, query: string): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const hay = text.toLowerCase();
  const q = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let at = hay.indexOf(q, from);
  let n = 0;
  while (at !== -1) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(<b key={`h${n++}`}>{text.slice(at, at + q.length)}</b>);
    from = at + q.length;
    at = hay.indexOf(q, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts.length > 0 ? <>{parts}</> : text;
}

function actionGroupTitle(
  group: NonNullable<PaletteAction["group"]>,
  translate: ReturnType<typeof useT>,
): string {
  if (group === "create") return translate("palette.groupCreate");
  if (group === "workspace") return translate("palette.groupWorkspace");
  if (group === "settings") return translate("palette.groupSettings");
  if (group === "staff") return translate("palette.groupStaff");
  return translate("palette.groupSystem");
}

/** 3 = starts with the query, 2 = a word starts with it, 1 = contains it / every word does. */
function matchScore(text: string, query: string): number {
  if (!query) return 1;
  const hay = text.toLowerCase();
  const at = hay.indexOf(query);
  if (at === 0) return 3;
  if (at > 0) return /[\s/\\·_-]/.test(hay[at - 1]!) ? 2 : 1;
  const words = query.split(/\s+/).filter(Boolean);
  return words.length > 1 && words.every((w) => hay.includes(w)) ? 1 : 0;
}

function recencyMs(session: Session): number {
  const ms = Date.parse(session.lastActiveAt);
  return Number.isFinite(ms) ? ms : 0;
}

function shortRecency(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const min = Math.floor((nowMs - ms) / 60_000);
  if (min < 1) return baseT("v2chrome.recencyNow");
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * Ctrl+K: one keyboard surface for every dialog, project and shell action.
 * Empty query lists the most recent dialogs, then the actions; typing ranks
 * titles (prefix → word start → contains), newest first within a rank.
 */
export function CommandPalette({
  sessions,
  chatSessions,
  projects,
  currentSessionId,
  doneUnreadIds,
  agentLabel,
  actions,
  onOpenSession,
  onOpenChat,
  onSelectProject,
  onClose,
  bodySearch,
  onOpenBodyHit,
  sessionLabelById,
}: CommandPaletteProps) {
  const [query, setQuery] = useState(() => readPreviewQuery() ?? "");
  const [active, setActive] = useState(0);
  const [showAllActions, setShowAllActions] = useState(false);
  const [bodyHits, setBodyHits] = useState<TranscriptSearchHit[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const now = useMemo(() => Date.now(), []);
  const translate = useT();
  const locale = useLocale();
  const previewQuery = useMemo(readPreviewQuery, []);
  const showPreview =
    previewQuery !== null && previewQuery !== "" && query === previewQuery;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // S10: debounce the body search so typing stays snappy; a query under two
  // chars never reaches the index. The latest call wins.
  const bodySearchRef = useRef(bodySearch);
  bodySearchRef.current = bodySearch;
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    if (!bodySearchRef.current) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setBodyHits([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      void bodySearchRef.current?.(trimmed).then((hits) => {
        if (alive && queryRef.current.trim() === trimmed) setBodyHits(hits);
      }).catch(() => undefined);
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query, bodySearch]);

  const projectName = useMemo(() => {
    const names = new Map(projects.map((p) => [p.id, p.name]));
    return (id: string) => names.get(id) ?? "";
  }, [projects]);

  const computedGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [
      ...sessions.map((session) => ({ session, chat: false })),
      ...chatSessions.map((session) => ({ session, chat: true })),
    ];
    const ranked = all
      .map((entry) => ({
        ...entry,
        score: Math.max(
          matchScore(entry.session.label, q),
          q ? matchScore(projectName(entry.session.projectId), q) - 1 : 0,
        ),
      }))
      .filter((entry) => entry.score > 0 && (q || entry.session.id !== currentSessionId))
      .sort((a, b) => b.score - a.score || recencyMs(b.session) - recencyMs(a.session))
      .slice(0, q ? SESSIONS_SHOWN : RECENT_SHOWN);
    const sessionRows: PaletteRow[] = ranked.map(({ session, chat }) => ({
      kind: "session",
      key: `s:${session.id}`,
      session,
      chat,
    }));
    const projectRows: PaletteRow[] = q
      ? projects
          .map((project) => ({ project, score: matchScore(project.name, q) }))
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, PROJECTS_SHOWN)
          .map(({ project }) => ({ kind: "project", key: `p:${project.id}`, project }))
      : [];
    const actionRows = (list: PaletteAction[]): PaletteRow[] =>
      list.map((action) => ({ kind: "action", key: `a:${action.id}`, action }));
    const groupedActions = (list: PaletteAction[]) =>
      ACTION_GROUP_ORDER.map((group) => ({
        title: actionGroupTitle(group, translate),
        rows: actionRows(list.filter((action) => (action.group ?? "workspace") === group)),
      })).filter((group) => group.rows.length > 0);
    const matchingActions = actions.filter((action) =>
      matchScore(`${action.label} ${action.hint ?? ""}`, q) > 0,
    );
    const hiddenActionCount = actions.filter((action) => !action.primary).length;
    let actionGroups: { title: string; rows: PaletteRow[] }[] = [];
    let quickGroup: { title: string; rows: PaletteRow[] } | null = null;
    if (q) {
      actionGroups = groupedActions(matchingActions);
    } else if (showAllActions) {
      actionGroups = groupedActions(actions);
    } else {
      const quickRows = actionRows(actions.filter((action) => action.primary));
      if (hiddenActionCount > 0) {
        quickRows.push({
          kind: "more",
          key: "more",
          expand: true,
          count: hiddenActionCount,
        });
      }
      quickGroup = { title: translate("palette.groupQuick"), rows: quickRows };
    }
    if (!q && showAllActions && hiddenActionCount > 0 && actionGroups.length > 0) {
      actionGroups[actionGroups.length - 1]!.rows.push({
        kind: "more",
        key: "more",
        expand: false,
        count: hiddenActionCount,
      });
    }
    const bodyRows: PaletteRow[] =
      q && bodySearch && bodyHits.length > 0
        ? bodyHits.map((hit, i) => ({
            kind: "body" as const,
            key: `b:${hit.sessionId}:${hit.createdAt}:${i}`,
            hit,
            label: sessionLabelById?.(hit.sessionId) ?? hit.sessionId,
          }))
        : [];
    return [
      ...(quickGroup ? [quickGroup] : []),
      { title: q ? translate("palette.groupConversations") : translate("palette.groupRecent"), rows: sessionRows },
      ...(bodyRows.length > 0
        ? [{ title: translate("palette.groupBody"), rows: bodyRows }]
        : []),
      { title: translate("palette.groupProjects"), rows: projectRows },
      ...actionGroups,
    ].filter((group) => group.rows.length > 0);
    // `locale` is a dep because translated group titles live in this memo.
  }, [query, showAllActions, sessions, chatSessions, projects, actions, currentSessionId, projectName, translate, locale, bodyHits, bodySearch, sessionLabelById]);

  // The design canvas pins the palette to a fixed "token" query result set.
  // Reproduce that copy in the ref preview so screenshots match the source.
  const previewGroups = useMemo<{ title: string; rows: PaletteRow[] }[] | null>(() => {
    if (!showPreview) return null;
    const title = (text: string) => highlightText(text, previewQuery ?? "");
    const row = (
      key: string,
      icon: PreviewIcon,
      label: string,
      extra: { meta?: string; recency?: string; kbd?: string } = {},
    ): PaletteRow => ({
      kind: "preview",
      key,
      icon,
      title: title(label),
      ...extra,
    });
    return [
      {
        title: "动作",
        rows: [
          row("pv:usage", "bars", "Token 用量分析"),
          row("pv:export", "list", "导出诊断报告（含 token 统计）"),
        ],
      },
      {
        title: "对话",
        rows: [
          row("pv:battle", "circle", "把 BattleStage 的相机抖动换成曲线配置", {
            meta: "Claude Code · Seaside",
            recency: "2h",
          }),
          row("pv:token", "circle", "token 估算改成 chars ÷ 4", {
            meta: "Codex · Marionette",
            recency: "3d",
          }),
        ],
      },
      {
        title: "常用",
        rows: [
          row("pv:guide", "star", "开始使用（引导）"),
          row("pv:model", "settings", "模型设置"),
          row("pv:new", "plus", "新建对话", { kbd: "Ctrl N" }),
        ],
      },
    ];
  }, [showPreview, previewQuery]);

  const groups = previewGroups ?? computedGroups;
  const flat = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const activeIndex = flat.length === 0 ? -1 : Math.min(active, flat.length - 1);
  useSlidingIndicator(listRef, activeIndex >= 0 ? flat[activeIndex]?.key : null);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    setShowAllActions(false);
  }, [query]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const run = (row: PaletteRow) => {
    if (row.kind === "preview") {
      onClose();
      return;
    }
    if (row.kind === "more") {
      setShowAllActions(row.expand);
      setActive(0);
      return;
    }
    onClose();
    if (row.kind === "session") {
      if (row.chat) onOpenChat(row.session);
      else onOpenSession(row.session);
    } else if (row.kind === "project") {
      onSelectProject(row.project.id);
    } else if (row.kind === "body") {
      onOpenBodyHit?.(row.hit);
    } else {
      row.action.run();
    }
  };

  let index = -1;
  return (
    <div
      className="command-palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="command-palette" role="dialog" aria-modal="true" aria-label={translate("palette.dialogAria")}>
        <label className="command-palette__search">
          <Search size={14} aria-hidden />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder={translate("palette.searchPlaceholder")}
            aria-label={translate("palette.searchAria")}
            aria-activedescendant={activeIndex >= 0 ? `palette-row-${activeIndex}` : undefined}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                // Keep the app's double-Esc interrupt from seeing this one.
                event.preventDefault();
                event.stopPropagation();
                onClose();
              } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (flat.length === 0) return;
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((activeIndex + step + flat.length) % flat.length);
              } else if (event.key === "Enter") {
                event.preventDefault();
                const row = flat[activeIndex];
                if (row) run(row);
              }
            }}
          />
          <span className="command-palette__kbd">Esc</span>
        </label>
        <div ref={listRef} className="command-palette__list custom-scrollbar scrollbar-autohide" role="listbox">
          <span className="command-palette__indicator" aria-hidden />
          {flat.length === 0 && <div className="command-palette__empty">{translate("palette.noMatches")}</div>}
          {groups.map((group) => (
            <div key={group.title} className="command-palette__group">
              <div className="command-palette__label">{group.title}</div>
              {group.rows.map((row) => {
                index += 1;
                const i = index;
                const isActive = i === activeIndex;
                return (
                  <button
                    key={row.key}
                    id={`palette-row-${i}`}
                    data-index={i}
                    data-key={row.key}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`command-palette__row${isActive ? " is-active" : ""}`}
                    onMouseMove={() => {
                      if (!isActive) setActive(i);
                    }}
                    onClick={() => run(row)}
                  >
                    {row.kind === "session" ? (
                      <>
                        <span
                          className={
                            row.session.status === "running" || row.session.status === "starting"
                              ? `session-row__pulse is-${row.session.status}`
                              : doneUnreadIds?.has(row.session.id)
                                ? "session-row__dot is-done"
                                : `session-row__dot is-${row.session.status}`
                          }
                          aria-hidden
                        />
                        <span className="command-palette__title">{row.session.label}</span>
                        <span className="command-palette__meta">
                          {[row.chat ? translate("common.chat") : projectName(row.session.projectId), agentLabel(row.session.agentId)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        <span className="command-palette__hint">{shortRecency(row.session.lastActiveAt, now)}</span>
                      </>
                    ) : row.kind === "project" ? (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          <ChevronRight size={12} strokeWidth={1.5} />
                        </span>
                        <span className="command-palette__title">{row.project.name}</span>
                        <span className="command-palette__meta">{row.project.rootPath}</span>
                      </>
                    ) : row.kind === "body" ? (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          <Search size={12} strokeWidth={1.5} />
                        </span>
                        <span className="command-palette__title">{row.label}</span>
                        <span className="command-palette__meta">{row.hit.snippet}</span>
                      </>
                    ) : row.kind === "preview" ? (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          <PreviewGlyph icon={row.icon} />
                        </span>
                        <span className="command-palette__title command-palette__title--fill">
                          {row.title}
                          {row.meta && <span className="command-palette__meta">{row.meta}</span>}
                        </span>
                        {row.recency && <span className="command-palette__hint">{row.recency}</span>}
                        {row.kbd && <span className="command-palette__kbd">{row.kbd}</span>}
                      </>
                    ) : row.kind === "more" ? (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          {row.expand ? (
                            <ChevronRight size={12} strokeWidth={1.5} />
                          ) : (
                            <ChevronDown size={12} strokeWidth={1.5} />
                          )}
                        </span>
                        <span className="command-palette__title">
                          {row.expand ? translate("palette.showMore") : translate("palette.hideMore")}
                        </span>
                        <span className="command-palette__hint">
                          {translate("palette.moreHint", { count: row.count })}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          <CornerDownRight size={12} strokeWidth={1.5} />
                        </span>
                        <span className="command-palette__title">{row.action.label}</span>
                        {row.action.hint && <span className="command-palette__hint">{row.action.hint}</span>}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="command-palette__foot">
          <span>
            <b>↑↓</b> {translate("palette.footSelect")}
          </span>
          <span>
            <b>Enter</b> {translate("palette.footOpen")}
          </span>
          {showPreview ? (
            <span>
              <b>Tab</b> 只看对话
            </span>
          ) : (
            <span>
              <b>Ctrl K</b> {translate("palette.footSummon")}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
