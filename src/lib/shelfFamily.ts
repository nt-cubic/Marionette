/**
 * Who sits under whom in the left shelf.
 *
 * A dialog that hands work to another agent gets that worker's dialog indented
 * below it (`lineage`, written when the worker is created). Only the shelf
 * knows about this: workers stay ordinary stored dialogs everywhere else.
 *
 * Rules worth keeping:
 * - Workers must not flood the shelf. Left alone, a family is open only while
 *   something in it needs a look, and then shows just those rows; finished
 *   work folds to a number on the parent. An explicit fold / unfold wins.
 * - One level of indent. A worker's own worker goes under the same top dialog.
 * - Folding never hides the dialog the user is looking at.
 * - A worker whose parent is gone or archived stays off the shelf, unless it is
 *   still live: running work is never invisible.
 * - The preview cap counts top rows only, and never hides a live family.
 *
 * Checked by scripts/verify-shelf-family.mts.
 */
import { collapsedShelfSessions } from "./sessionOrder";
import type { Session } from "./types";

const sessionIsBusy = (status: Session["status"]) => status === "running" || status === "starting";

/** `broker.rs` ends a worker's title with its origin; the indent already says it. */
export const workerTitle = (label: string) => label.replace(/\uFF08AI \u6D3E\u6D3B\uFF09$/, "");

/** Finished workers shown under a parent the user opened, before "N more". */
export const WORKER_PREVIEW = 4;

export type ShelfFamily = {
  total: number;
  running: number;
  /** An approval or a question is on screen for this worker. */
  needsYou: number;
  folded: boolean;
};

export type ShelfRow =
  | { kind: "session"; session: Session; nested: boolean; family: ShelfFamily | null }
  | { kind: "more"; parentId: string; count: number };

export type ShelfRowsInput = {
  /** The user's own dialogs, already in shelf order. */
  sessions: readonly Session[];
  /** Dialogs created by delegation, newest first. */
  workers: readonly Session[];
  /** Top rows to show; Infinity = all of them. */
  preview: number;
  unread: ReadonlySet<string>;
  needsYou: ReadonlySet<string>;
  currentId?: string;
  /** The user's own choice per parent: true = folded. */
  folds: ReadonlyMap<string, boolean>;
  /** Parents whose finished workers were all asked for. */
  opened: ReadonlySet<string>;
  /** Search / status filter: a missing parent is only filtered out, not gone. */
  filtering?: boolean;
};

export function shelfRows(input: ShelfRowsInput): {
  rows: ShelfRow[];
  topCount: number;
  hiddenTop: number;
} {
  const { sessions, needsYou, unread, currentId } = input;
  const live = (s: Session) => sessionIsBusy(s.status) || needsYou.has(s.id);
  const topIds = new Set(sessions.map((s) => s.id));
  const workerById = new Map(input.workers.map((s) => [s.id, s]));

  const topOf = (worker: Session): string | null => {
    const seen = new Set<string>();
    for (let at: Session | undefined = worker; at && !seen.has(at.id); ) {
      seen.add(at.id);
      if (!at.lineage) return null;
      const { parentSessionId, rootSessionId } = at.lineage;
      if (topIds.has(parentSessionId)) return parentSessionId;
      if (topIds.has(rootSessionId)) return rootSessionId;
      at = workerById.get(parentSessionId);
    }
    return null;
  };

  const families = new Map<string, Session[]>();
  const strays: Session[] = [];
  for (const worker of input.workers) {
    const parentId = topOf(worker);
    if (parentId) families.set(parentId, [...(families.get(parentId) ?? []), worker]);
    else if (!input.filtering && live(worker)) strays.push(worker);
  }

  const keep = new Set(unread);
  // A restored tab or search result can be older than every recent row.
  // Keep its position in the existing order without changing the saved pin.
  if (currentId && topIds.has(currentId)) keep.add(currentId);
  for (const [parentId, list] of families) {
    if (list.some((s) => live(s) || s.id === currentId)) keep.add(parentId);
  }
  const shown = collapsedShelfSessions([...sessions], input.preview, keep);

  const rows: ShelfRow[] = strays.map((session) => ({
    kind: "session",
    session,
    nested: false,
    family: null,
  }));
  for (const session of shown) {
    const list = families.get(session.id) ?? [];
    const choice = input.folds.get(session.id);
    const folded = choice ?? !list.some(live);
    rows.push({
      kind: "session",
      session,
      nested: false,
      family:
        list.length === 0
          ? null
          : {
              total: list.length,
              running: list.filter((s) => sessionIsBusy(s.status) && !needsYou.has(s.id)).length,
              needsYou: list.filter((s) => needsYou.has(s.id)).length,
              folded,
            },
    });
    const cap = input.opened.has(session.id) ? Infinity : choice === false ? WORKER_PREVIEW : 0;
    let finished = 0;
    let hidden = 0;
    for (const worker of list) {
      const visible =
        worker.id === currentId || (!folded && (live(worker) || (finished += 1) <= cap));
      if (visible) rows.push({ kind: "session", session: worker, nested: true, family: null });
      else hidden += 1;
    }
    if (hidden > 0 && !folded) rows.push({ kind: "more", parentId: session.id, count: hidden });
  }
  return { rows, topCount: sessions.length, hiddenTop: sessions.length - shown.length };
}

const FOLD_KEY = "marionette-shelf-family-folds";
const FOLD_LIMIT = 300;

export function loadFamilyFolds(): Map<string, boolean> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(FOLD_KEY) ?? "[]");
    return new Map(
      (Array.isArray(raw) ? raw : []).filter(
        (row): row is [string, boolean] =>
          Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "boolean",
      ),
    );
  } catch {
    return new Map();
  }
}

export function saveFamilyFolds(folds: ReadonlyMap<string, boolean>): void {
  try {
    window.localStorage.setItem(FOLD_KEY, JSON.stringify([...folds].slice(-FOLD_LIMIT)));
  } catch {
    // Storage off or full: folding still works for this run.
  }
}
