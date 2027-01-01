import type { Session } from "./types";

export const INDEX_CONFLICT = "session-index-conflict";
export type ShelfGroup = { id: string; rootPath: string };
export type IndexResult = { revision: string; sessions: Session[] | null };
export type Invalidation = { projects: string[]; lost: boolean; rescan: boolean };

function metadata(row: Session, other: Session): Session {
  const a = row.presentation;
  const b = other.presentation;
  if (row.label === other.label && row.labelSource == other.labelSource && row.pinnedAt == other.pinnedAt &&
    !!row.muted === !!other.muted && row.lastActiveAt === other.lastActiveAt &&
    a?.state === b?.state && a?.updatedAt === b?.updatedAt && a?.snoozedUntil == b?.snoozedUntil) return row;
  // Never let directory events swap out a live process, model, transcript or space.
  return { ...row, label: other.label, labelSource: other.labelSource, pinnedAt: other.pinnedAt,
    muted: other.muted, presentation: b, lastActiveAt: other.lastActiveAt };
}

/** A background scan has no authority over local edits, the tab tree or drafts. */
export function indexMerge(projectId: string, before: readonly Session[], incoming: readonly Session[],
  locked: ReadonlySet<string>, keep: ReadonlySet<string>) {
  const original = new Map(before.map(row => [row.id, row]));
  const fresh = new Map(incoming.map(row => [row.id, row]));
  if (fresh.size !== incoming.length || incoming.some(row => !row.id || row.projectId !== projectId ||
    row.parentSessionId || (original.has(row.id) && original.get(row.id)?.projectId !== projectId))) {
    throw new Error(INDEX_CONFLICT);
  }
  return (current: Session[]) => {
    const known = new Set(current.map(row => row.id));
    let changed = false;
    const next: Session[] = [];
    for (const row of current) {
      if (row.projectId !== projectId || locked.has(row.id) || original.get(row.id) !== row) {
        next.push(row);
        continue;
      }
      const item = fresh.get(row.id);
      // Typing can warm an agent and put it into "waiting". Its title can
      // still change, but a disappearing row must never discard its process.
      if (!item && !keep.has(row.id) && (row.status === "exited" || row.status === "error")) {
        changed = true;
        continue;
      }
      const merged = item ? metadata(row, item) : row;
      if (row !== merged) changed = true;
      next.push(merged);
    }
    const additions = incoming.filter(row => !locked.has(row.id) && !known.has(row.id) && !original.has(row.id));
    return additions.length ? [...additions, ...next] : changed ? next : current;
  };
}

type Entry = {
  group: ShelfGroup;
  revision?: string;
  checked?: number;
  running: boolean;
  dirty: boolean;
  force: boolean;
  failures: number;
  due: number;
  retry?: ReturnType<typeof setTimeout>;
};
type Probe = { revision: string; apply: () => void };
const FRESH_MS = 5000;
const BURST_MS = 130;

/** No interval. Visible work starts on a notification, a mount or a stale focus.
 * A batch has a fixed deadline even when new events keep arriving. */
export function liveShelfQueue(options: {
  read: (group: ShelfGroup, since: string | null, force: boolean) => Promise<Probe>;
  failed: (group: ShelfGroup, conflict: boolean) => void;
  selected: () => string;
  visible: boolean;
}) {
  const entries = new Map<string, Entry>();
  let visible = options.visible;
  let active = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function schedule() {
    clearTimeout(timer);
    if (disposed || !visible || active >= 2) return;
    let due = Infinity;
    for (const row of entries.values()) {
      if (row.dirty && !row.running) due = Math.min(due, row.due);
    }
    if (Number.isFinite(due)) timer = setTimeout(drain, Math.max(0, due - Date.now()));
  }
  function enqueue(row: Entry, force: boolean, wait = 0) {
    clearTimeout(row.retry);
    row.due = Math.min(row.dirty ? row.due : Infinity, Date.now() + wait);
    row.dirty = true;
    row.force ||= force;
  }
  function drain() {
    const now = Date.now();
    const preferred = options.selected();
    const ready = [...entries.values()].filter(row => row.dirty && !row.running && row.due <= now)
      .sort((a, b) => Number(b.group.id === preferred) - Number(a.group.id === preferred));
    for (const row of ready) {
      if (active >= 2 || !visible || disposed) break;
      void run(row);
    }
    schedule();
  }
  async function run(row: Entry) {
    const force = row.force;
    const current = () => entries.get(row.group.id) === row;
    row.running = true;
    row.dirty = row.force = false;
    active++;
    try {
      const result = await options.read(row.group, row.revision ?? null, force);
      if (!current()) return;
      if (!visible || row.dirty) {
        enqueue(row, force, BURST_MS);
        return;
      }
      result.apply();
      row.revision = result.revision;
      row.checked = Date.now();
      row.failures = 0;
    } catch (error) {
      if (!current()) return;
      row.force ||= force;
      row.checked = undefined;
      if (row.dirty) return;
      if (++row.failures === 1) {
        row.retry = setTimeout(() => {
          if (current()) { enqueue(row, force); schedule(); }
        }, 550);
      } else if (row.failures === 2) options.failed(row.group, error instanceof Error && error.message === INDEX_CONFLICT);
    } finally {
      row.running = false;
      active--;
      schedule();
    }
  }
  return {
    mount(groups: readonly ShelfGroup[]) {
      if (disposed) return;
      const roots = new Map(groups.map(group => [group.id, group.rootPath]));
      for (const [id, row] of entries) {
        if (roots.get(id) !== row.group.rootPath) {
          clearTimeout(row.retry);
          entries.delete(id);
        }
      }
      for (const group of groups) {
        if (entries.has(group.id)) continue;
        entries.set(group.id, { group, dirty: true, running: false, force: false, failures: 0, due: 0 });
      }
      schedule();
    },
    invalidate(ids: readonly string[], force = true) {
      for (const id of ids) {
        const row = entries.get(id);
        if (row) enqueue(row, force, BURST_MS);
      }
      schedule();
    },
    retry() {
      for (const row of entries.values()) {
        if (row.failures < 1) continue;
        row.failures = 0;
        enqueue(row, true);
      }
      schedule();
    },
    visible(value: boolean) {
      visible = value;
      if (visible) {
        const now = Date.now();
        for (const row of entries.values()) {
          if (!row.running && (row.dirty || row.checked === undefined || now - row.checked >= FRESH_MS ||
              now < row.checked)) enqueue(row, false);
        }
      }
      schedule();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const row of entries.values()) clearTimeout(row.retry);
      entries.clear();
    },
  };
}
