const SIZE_CACHE_LIMIT = 24;

/**
 * Per-transcript measured heights. Switching tabs used to wipe the map,
 * which collapsed the list to 48px estimates and left a restored "bottom"
 * pin stranded near the real top after remeasure.
 */
const sizeCache = new Map<string, Map<number, number>>();

/**
 * Persisted row heights (S10 fix for the chronic "can't scroll to the
 * bottom"): the memory cache dies with the app, and a cold cache makes every
 * unmounted row count at the 48px estimate while real cards run hundreds of
 * px — scrolling to the end of a long transcript then chases a bottom that
 * recedes with each measurement. Heights only (no content) go to
 * localStorage, keyed per transcript, capped; a restart restores them and
 * the estimated geometry is right from the first frame.
 */
const PERSIST_KEY = "marionette-virt-sizes:v1";
const PERSIST_SESSION_LIMIT = 40;
const PERSIST_ROW_LIMIT = 800;
const PERSIST_DELAY_MS = 2000;

let persistedStore: Map<string, Map<number, number>> | null | undefined;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** Parse one persisted store; malformed rows are dropped, never thrown. */
export function parseSizeStore(raw: unknown): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, flat] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(flat)) continue;
    const rows = new Map<number, number>();
    for (let i = 0; i + 1 < flat.length && rows.size < PERSIST_ROW_LIMIT; i += 2) {
      const index = flat[i]!;
      const height = flat[i + 1]!;
      if (!Number.isFinite(index) || !Number.isFinite(height) || height <= 0) continue;
      rows.set(Math.floor(index), height);
    }
    if (rows.size > 0) out.set(key, rows);
    if (out.size >= PERSIST_SESSION_LIMIT) break;
  }
  return out;
}

/** Flat [index, height, …] pairs keep the payload small. */
export function serializeSizeStore(
  store: Map<string, Map<number, number>>,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  let sessions = 0;
  for (const [key, rows] of store) {
    if (sessions >= PERSIST_SESSION_LIMIT) break;
    const flat: number[] = [];
    let count = 0;
    for (const [index, height] of rows) {
      if (count >= PERSIST_ROW_LIMIT) break;
      flat.push(index, Math.round(height));
      count += 1;
    }
    out[key] = flat;
    sessions += 1;
  }
  return out;
}

function readPersistedStore(): Map<string, Map<number, number>> | null {
  if (persistedStore !== undefined) return persistedStore;
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    // Node scripts / non-browser: no persistence layer at all.
    persistedStore = null;
    return null;
  }
  try {
    const raw = window.localStorage.getItem(PERSIST_KEY);
    persistedStore = raw ? parseSizeStore(JSON.parse(raw)) : new Map();
  } catch {
    persistedStore = new Map();
  }
  return persistedStore;
}

function flushNow(): void {
  if (persistTimer != null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const store = persistedStore;
  if (!store || typeof localStorage === "undefined") return;
  try {
    window.localStorage.setItem(PERSIST_KEY, JSON.stringify(serializeSizeStore(store)));
  } catch {
    // Quota / private mode: persistence is best effort, the memory cache
    // still carries the session.
  }
}

/** Debounced write-through from the measure batch. */
export function persistSizeMap(key: string, map: Map<number, number>): void {
  const store = readPersistedStore();
  if (!store) return;
  store.delete(key);
  store.set(key, new Map(map));
  while (store.size > PERSIST_SESSION_LIMIT) {
    const oldest = store.keys().next().value;
    if (oldest == null) break;
    store.delete(oldest);
  }
  if (persistTimer != null) return;
  persistTimer = setTimeout(flushNow, PERSIST_DELAY_MS);
}

/** Flush pending heights now (tab unmount / app teardown). */
export function flushVirtualSizes(): void {
  if (persistTimer == null) return;
  flushNow();
}

export function sizeMapForKey(key: string): Map<number, number> {
  const existing = sizeCache.get(key);
  if (existing) {
    sizeCache.delete(key);
    sizeCache.set(key, existing);
    return existing;
  }
  const saved = readPersistedStore()?.get(key);
  const next = saved ? new Map(saved) : new Map<number, number>();
  cacheVirtualSizes(key, next);
  return next;
}

export function cacheVirtualSizes(key: string, sizes: Map<number, number>) {
  sizeCache.delete(key);
  sizeCache.set(key, sizes);
  while (sizeCache.size > SIZE_CACHE_LIMIT) {
    const oldest = sizeCache.keys().next().value;
    if (oldest == null) break;
    sizeCache.delete(oldest);
  }
}

/** A prepended row keeps the height of its own content, not its old index. */
export function shiftVirtualSizes(sizes: Map<number, number>, added: number) {
  if (!added) return sizes;
  const next = new Map<number, number>();
  for (const [index, height] of sizes) if (index + added >= 0) next.set(index + added, height);
  return next;
}

/** Test helper — not used by the app. */
export function resetVirtualSizeCache() {
  sizeCache.clear();
}
