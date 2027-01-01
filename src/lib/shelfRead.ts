/** A timed-out source is unavailable, never an authoritative empty list. */
export async function withinShelfDeadline<T>(read: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read).catch(() => null),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const SHELF_READ_BUDGET_MS = 1800;
const SHELF_READ_CONCURRENCY = 8;

type ProjectKey = { id: string };
export type ShelfReadIssue<P> = { projects: boolean; chats: boolean; groups: P[] };

/** A single bounded pass. Late replies cannot mutate its returned snapshot.
 * A stalled project consumes at most one worker until the shared deadline. */
export async function readShelfCollections<P extends ProjectKey, S>(args: {
  groups: readonly P[];
  readChats: boolean;
  missingCatalog: boolean;
  project: (project: P) => Promise<S[]>;
  chats: () => Promise<S[]>;
  timeoutMs?: number;
  concurrency?: number;
}): Promise<{ sessions: S[]; issue: ShelfReadIssue<P> | null }> {
  const rows: Array<S[] | null> = args.groups.map(() => null);
  let chatRows: S[] | null = args.readChats ? null : [];
  const jobs: Array<() => Promise<void>> = [];
  if (args.readChats) jobs.push(async () => {
    const result = await args.chats();
    if (!done && Array.isArray(result)) chatRows = result;
  });
  args.groups.forEach((group, index) => jobs.push(async () => {
    const result = await args.project(group);
    if (!done && Array.isArray(result)) rows[index] = result;
  }));
  let done = false;
  let cursor = 0;
  const workers = Math.min(Math.max(1, args.concurrency ?? SHELF_READ_CONCURRENCY), jobs.length);
  const run = async () => {
    while (!done && cursor < jobs.length) {
      const job = jobs[cursor++]!;
      try { await job(); } catch { /* The source remains missing. */ }
    }
  };
  await withinShelfDeadline(() => Promise.all(Array.from({ length: workers }, run)), args.timeoutMs ?? SHELF_READ_BUDGET_MS);
  done = true;
  const missing: ShelfReadIssue<P> = {
    projects: args.missingCatalog,
    chats: chatRows === null,
    groups: args.groups.filter((_, index) => rows[index] === null),
  };
  const failed = missing.projects || missing.chats || missing.groups.length > 0;
  return { sessions: [...rows.flatMap(row => row ?? []), ...(chatRows ?? [])], issue: failed ? missing : null };
}

/** Share a timed-out IPC until it settles, so repeated retries do not spawn more work. */
export function shareShelfRead<T>(read: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => {
    if (pending) return pending;
    const flight = Promise.resolve().then(read);
    pending = flight;
    void flight.finally(() => { if (pending === flight) pending = undefined; }).catch(() => {});
    return flight;
  };
}

/** Project identity includes its root; removal or a move invalidates old work. */
export function createShelfReadFlights<P extends ProjectKey & { rootPath?: string }, S>(read: (project: P) => Promise<S[]>) {
  const flights = new Map<string, { root: string; promise: Promise<S[]> }>();
  return {
    read(project: P) {
      const root = project.rootPath ?? "";
      const existing = flights.get(project.id);
      if (existing?.root === root) return existing.promise;
      const flight = Promise.resolve().then(() => read(project));
      flights.set(project.id, { root, promise: flight });
      void flight.finally(() => { if (flights.get(project.id)?.promise === flight) flights.delete(project.id); }).catch(() => {});
      return flight;
    },
    forget(id: string) { flights.delete(id); },
  };
}

/** A reply for an old path cannot attach to a moved or replaced project. */
export function shelfProjectStillCurrent<P extends ProjectKey & { rootPath?: string }>(
  captured: P, before: ReadonlyMap<string, P>, current: ReadonlyMap<string, P>,
  allowUnchangedBaseline = false,
): boolean {
  const live = current.get(captured.id);
  if (live) return live.rootPath === captured.rootPath || (allowUnchangedBaseline && live === before.get(captured.id));
  return !before.has(captured.id);
}
