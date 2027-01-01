import { calendarDay, compactDate } from "../lib/localDates";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, Folder, Plus, Search, X } from "lucide-react";
import type { Project, Session } from "../lib/types";
import { useLocale, useT } from "../lib/i18n";
import { withoutGhostProjects } from "../lib/sessionGroups";
import { sessionRecency, stampMs } from "../lib/sessionOrder";
import { DialogShell } from "./DialogShell";

/** Activity inside this window lands in “Recent”; everything older goes to “Earlier”. */
const RECENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export type ProjectLibraryDialogProps = {
  open: boolean;
  onClose(): void;
  projects: Project[];
  sessions: Session[];
  onOpenProject(id: string): void;
  onAddFolder(): void;
};

type LibraryEntry = {
  project: Project;
  activity: number;
  loaded: boolean;
  waiting: boolean;
  recent: boolean;
  index: number;
};

/**
 * PL3 project library: every project the user has ever added, split into
 * recently active and older rows. Opening a row loads it into the left shelf;
 * the row itself is the only control, so keyboard focus reveals the same
 * “Open” affordance as hover.
 */
export function ProjectLibraryDialog({
  open,
  onClose,
  projects,
  sessions,
  onOpenProject,
  onAddFolder,
}: ProjectLibraryDialogProps) {
  const t = useT();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // A fresh dialog starts with an empty search and the caret in the field.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const now = Date.now();

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const waitingProjects = new Set<string>();
    const latestByProject = new Map<string, number>();

    for (const session of sessions) {
      if (session.status === "waiting") waitingProjects.add(session.projectId);
      const ms = sessionRecency(session);
      if (!ms) continue;
      const previous = latestByProject.get(session.projectId);
      if (previous === undefined || ms > previous) {
        latestByProject.set(session.projectId, ms);
      }
    }

    return withoutGhostProjects(projects)
      .filter(
        (project) =>
          !q ||
          project.name.toLowerCase().includes(q) ||
          project.rootPath.toLowerCase().includes(q),
      )
      .map((project) => {
        const fallback = stampMs(project.lastOpenedAt) ?? stampMs(project.createdAt) ?? 0;
        const activity = Math.max(
          latestByProject.get(project.id) ?? 0,
          fallback,
        );
        return {
          project,
          activity,
          loaded: project.shelf !== "library",
          waiting: waitingProjects.has(project.id),
        };
      })
      .sort((a, b) => b.activity - a.activity)
      .map<LibraryEntry>((entry, index) => ({
        ...entry,
        index,
        recent: now - entry.activity <= RECENT_WINDOW_MS,
      }));
  }, [projects, sessions, query, now]);

  const formatActivity = (ms: number): string => {
    if (!Number.isFinite(ms) || ms <= 0) return "";
    const delta = Math.max(0, now - ms);
    const minutes = Math.floor(delta / 60_000);
    if (minutes < 1) return t("projectLibrary.justNow");
    if (minutes < 60) return t("projectLibrary.minutesAgo", { n: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t("projectLibrary.hoursAgo", { n: hours });
    const date = new Date(ms), today = new Date(now);
    const days = calendarDay(today) - calendarDay(date);
    if (days === 1) return t("projectLibrary.yesterday");
    if (days < 7) return t("projectLibrary.daysAgo", { n: days });
    return compactDate(date, today, locale);
  };

  const focusRow = (offset: number | "first" | "last") => {
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>(".project-library__row") ?? [],
    );
    if (rows.length === 0) return;
    const current = rows.findIndex((row) => row === document.activeElement);
    let nextIndex = 0;
    if (offset === "last") nextIndex = rows.length - 1;
    else if (offset === "first") nextIndex = 0;
    else if (current < 0) nextIndex = offset > 0 ? 0 : rows.length - 1;
    else nextIndex = Math.min(rows.length - 1, Math.max(0, current + offset));
    rows[nextIndex]?.focus();
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusRow(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusRow(-1);
        break;
      case "Home":
        event.preventDefault();
        focusRow("first");
        break;
      case "End":
        event.preventDefault();
        focusRow("last");
        break;
      default:
        break;
    }
  };

  const openProject = (id: string) => {
    onOpenProject(id);
    onClose();
  };

  const addFolder = () => {
    onAddFolder();
    onClose();
  };

  const groups = [
    {
      key: "recent",
      label: t("projectLibrary.recent"),
      entries: entries.filter((entry) => entry.recent),
    },
    {
      key: "earlier",
      label: t("projectLibrary.earlier"),
      entries: entries.filter((entry) => !entry.recent),
    },
  ].filter((group) => group.entries.length > 0);

  if (!open) return null;

  return (
    <DialogShell
      className="project-dialog-backdrop"
      dialogClassName="project-dialog project-library-dialog"
      label={t("projectLibrary.title")}
      onClose={onClose}
    >
      <div className="project-library__header">
        <span className="project-library__title">{t("projectLibrary.title")}</span>
        <button
          type="button"
          className="project-library__close"
          aria-label={t("common.close")}
          onClick={onClose}
        >
          <X size={14} aria-hidden />
        </button>
      </div>

      <label className="project-library__search">
        <Search size={13} aria-hidden />
        <input
          ref={searchRef}
          value={query}
          spellCheck={false}
          placeholder={t("projectLibrary.searchPlaceholder")}
          aria-label={t("projectLibrary.searchPlaceholder")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              focusRow("first");
            }
          }}
        />
      </label>

      <div
        ref={listRef}
        className="project-library__list"
        role="listbox"
        aria-label={t("projectLibrary.title")}
        onKeyDown={onListKeyDown}
      >
        {groups.length === 0 ? (
          <p className="project-library__empty">{t("projectLibrary.empty")}</p>
        ) : (
          groups.map((group) => (
            <div key={group.key} className="project-library__group" role="group" aria-label={group.label}>
              <div className="project-library__group-title" aria-hidden>
                {group.label}
              </div>
              {group.entries.map((entry) => (
                <button
                  key={entry.project.id}
                  type="button"
                  role="option"
                  aria-selected={entry.loaded}
                  data-row-index={entry.index}
                  className={`project-library__row${entry.loaded ? " is-loaded" : ""}`}
                  title={entry.project.rootPath}
                  onClick={() => openProject(entry.project.id)}
                >
                  <Folder className="project-library__folder" size={14} aria-hidden />
                  <span className="project-library__name">{entry.project.name}</span>
                  {entry.waiting && (
                    <span
                      className="project-library__waiting"
                      title={t("projectLibrary.waiting")}
                      aria-label={t("projectLibrary.waiting")}
                    />
                  )}
                  <span className="project-library__time">{formatActivity(entry.activity)}</span>
                  {entry.loaded ? (
                    <span className="project-library__loaded">
                      <Check size={11} aria-hidden />
                      {t("projectLibrary.loaded")}
                    </span>
                  ) : (
                    <span className="project-library__open" aria-hidden>
                      {t("projectLibrary.open")}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ))
        )}
      </div>

      <div className="project-library__footer">
        <button type="button" className="project-library__add" onClick={addFolder}>
          <Plus size={11} aria-hidden />
          {t("projectLibrary.addFolder")}
        </button>
        <span className="project-library__note">{t("projectLibrary.moveNote")}</span>
      </div>
    </DialogShell>
  );
}
