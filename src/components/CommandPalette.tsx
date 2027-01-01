import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, CornerDownRight, Folder, Plus, Search, Settings2, UserRound } from "lucide-react";
import { useLocale, useT } from "../lib/i18n";
import { sessionRecency } from "../lib/sessionOrder";
import { shortRecency } from "../lib/shortRecency";
import type { TranscriptSearchHit } from "../lib/api";
import { matchSpans, type BodyProgress, type SearchRun } from "../lib/transcriptSearch";
import { previewScene } from "../lib/mockScene";
import type { Project, Session } from "../lib/types";
import { useModalFocus } from "./DialogShell";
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
  bodySearch?: (query: string, run: SearchRun) => Promise<TranscriptSearchHit[]>;
  onOpenBodyHit?: (hit: TranscriptSearchHit) => void;
  sessionLabelById?: (id: string) => string;
};

const NO_HITS: TranscriptSearchHit[] = [];
const RECENT_SHOWN = 4;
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
  const spans = matchSpans(text, query);
  if (!spans.length) return text;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of spans) {
    if (start > from) parts.push(text.slice(from, start));
    parts.push(<b key={start}>{text.slice(start, end)}</b>);
    from = end;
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
  const [result, setResult] = useState<{
    query: string; hits: TranscriptSearchHit[]; failed?: boolean; progress?: BodyProgress;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef, onClose);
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

  // Keep the provider fresh without restarting the debounce on each stream
  // tick. Only render hits for the exact query that produced them.
  const bodySearchRef = useRef(bodySearch);
  bodySearchRef.current = bodySearch;
  const search = query.trim();
  const bodyQuery = bodySearch && !showPreview && search.length >= 2 ? search : "";
  const resolved = bodyQuery && result?.query === bodyQuery ? result : null;
  const bodyHits = resolved?.hits ?? NO_HITS;
  const pending = !!bodyQuery && (!resolved || !!resolved.progress);
  const staffQuery = search.startsWith("@") ? search.slice(1).trim() : null;
  const hasStaff = actions.some(action => action.group === "staff");

  useEffect(() => {
    if (!bodyQuery) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      let partial = NO_HITS;
      const progress = (page: BodyProgress) => {
        if (signal.aborted) return;
        partial = page.hits;
        setResult({ query: bodyQuery, hits: page.hits, progress: page });
      };
      try {
        const hits = await bodySearchRef.current?.(bodyQuery, { signal, progress }) ?? [];
        if (!signal.aborted) setResult({ query: bodyQuery, hits });
      } catch {
        if (!signal.aborted) setResult({ query: bodyQuery, hits: partial, failed: true });
      }
    }, 220);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [bodyQuery, retry]);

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
      .filter(({session}) => !session.id.startsWith("session-empty-") && (q || session.presentation?.state !== "archived"))
      .map((entry) => ({
        ...entry,
        score: Math.max(
          matchScore(entry.session.label, q),
          q ? matchScore(projectName(entry.session.projectId), q) - 1 : 0,
        ),
      }))
      .filter((entry) => entry.score > 0 && (q || entry.session.id !== currentSessionId))
      .sort((a, b) => b.score - a.score || sessionRecency(b.session) - sessionRecency(a.session))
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
    const matchingActions = actions.filter((action) => {
      if (action.group === "staff" && staffQuery != null) {
        return matchScore(action.label, staffQuery.toLowerCase()) > 0;
      }
      return matchScore(`${action.label} ${action.hint ?? ""} ${action.id === "agent-management" ? translate("palette.agentWords") : ""}`, q) > 0;
    });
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
      ...(q ? actionGroups : []),
      { title: q ? translate("palette.groupConversations") : translate("palette.groupRecent"), rows: sessionRows },
      ...(quickGroup ? [quickGroup] : []),
      // Async hits append after all synchronous matches. Arrow-key selection
      // must not move to a different destination as the transcript arrives.
      { title: translate("palette.groupProjects"), rows: projectRows },
      ...(bodyRows.length > 0
        ? [{ title: translate("palette.groupBody"), rows: bodyRows }]
        : []),
      ...(!q ? actionGroups : []),
    ].filter((group) => group.rows.length > 0);
    // `locale` is a dep because translated group titles live in this memo.
  }, [query, staffQuery, showAllActions, sessions, chatSessions, projects, actions, currentSessionId, projectName, translate, locale, bodyHits, bodySearch, sessionLabelById]);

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
        title: translate("sample.actions"),
        rows: [
          row("pv:usage", "bars", translate("sample.usage")),
          row("pv:export", "list", translate("sample.export")),
        ],
      },
      {
        title: translate("palette.groupConversations"),
        rows: [
          row("pv:battle", "circle", translate("sample.camera"), {
            meta: "Claude Code · Seaside",
            recency: "2h",
          }),
          row("pv:token", "circle", translate("sample.tokens"), {
            meta: "Codex · Marionette",
            recency: "3d",
          }),
        ],
      },
      {
        title: translate("sample.common"),
        rows: [
          row("pv:guide", "star", translate("sample.guide")),
          row("pv:model", "settings", translate("sample.settings")),
          row("pv:new", "plus", translate("sample.new"), { kbd: "Ctrl N" }),
        ],
      },
    ];
  }, [showPreview, previewQuery, translate]);

  const groups = previewGroups ?? computedGroups;
  const flat = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const activeIndex = flat.length === 0 ? -1 : Math.min(active, flat.length - 1);
  useSlidingIndicator(listRef, activeIndex >= 0 ? flat[activeIndex]?.key : null);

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
      <div ref={dialogRef} tabIndex={-1} className="command-palette" role="dialog" aria-modal="true" aria-label={translate("palette.dialogAria")}>
        <label className="command-palette__search">
          <Search size={14} aria-hidden />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder={translate("palette.searchPlaceholder")}
            aria-label={translate("palette.searchAria")}
            role="combobox"
            aria-controls="palette-results"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? `palette-row-${activeIndex}` : undefined}
            onChange={(event) => {
              setActive(0);
              setShowAllActions(false);
              if (event.target.value.trim() !== search) setResult(null);
              setQuery(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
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
        <div ref={listRef} id="palette-results" className="command-palette__list custom-scrollbar scrollbar-autohide"
          role="listbox" aria-label={translate("palette.searchAria")} aria-busy={pending}>
          <span className="command-palette__indicator" aria-hidden />
          {flat.length === 0 && !resolved?.failed && <div className="command-palette__empty" role="status">
            {translate(pending ? "palette.searchingBody" : "palette.noMatches")}
          </div>}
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
                    tabIndex={-1}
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
                        <span className="command-palette__title">{highlightText(row.session.label, search)}</span>
                        <span className="command-palette__meta">
                          {[row.chat ? translate("common.chat") : projectName(row.session.projectId), agentLabel(row.session.agentId)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        <span className="command-palette__hint">{shortRecency(sessionRecency(row.session), now)}</span>
                      </>
                    ) : row.kind === "project" ? (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          <Folder size={13} strokeWidth={1.6} />
                        </span>
                        <span className="command-palette__title">{highlightText(row.project.name, search)}</span>
                        <span className="command-palette__meta">{row.project.rootPath}</span>
                      </>
                    ) : row.kind === "body" ? (
                      <>
                        <span className="command-palette__glyph" aria-hidden>
                          <Search size={12} strokeWidth={1.5} />
                        </span>
                        <span className="command-palette__title">{row.label}</span>
                        <span className="command-palette__meta">{highlightText(row.hit.snippet, search)}</span>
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
                          {row.action.group === "staff" ? <UserRound size={14} />
                            : row.action.group === "settings" ? <Settings2 size={14} />
                            : row.action.group === "create" ? <Plus size={14} />
                            : <CornerDownRight size={14} />}
                        </span>
                        <span className="command-palette__title">
                          {highlightText(row.action.label, row.action.group === "staff" ? staffQuery ?? search : search)}
                        </span>
                        {row.action.hint && <span className="command-palette__hint">{row.action.hint}</span>}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        {resolved?.progress && <div className="command-palette__progress" role="status">
          {translate("palette.searchProgress", { checked: resolved.progress.checked, total: resolved.progress.total })}
        </div>}
        {resolved?.failed && <div className="command-palette__error" role="alert">
          {translate(bodyHits.length ? "palette.bodyPartial" : "palette.bodyFailed")}
          <button type="button" onClick={() => {
            setResult(null);
            setRetry(n => n + 1);
            inputRef.current?.focus();
          }}>{translate("common.retry")}</button>
        </div>}
        <div className="command-palette__foot">
          <span>
            <b>↑↓</b> {translate("palette.footSelect")}
          </span>
          <span>
            <b>Enter</b> {translate("palette.footOpen")}
          </span>
          {showPreview ? (
            <span>
              <b>Tab</b> {translate("palette.chatsOnly")}
            </span>
          ) : hasStaff ? (
            <span><b>@</b> {translate("palette.findStaff")}</span>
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
