/**
 * WebView2 may keep successful localStorage writes in memory for many seconds.
 * Keep the most recent small, local snapshots in strict IndexedDB transactions.
 * Sync readers still use the existing schema. No image bytes or transcripts go
 * here, and a cleared draft leaves only a timestamp, never its previous text.
 */
const DB = "marionette-workbench-recovery";
const TABLE = "recent";
const LIMIT = 32;
const STARTUP_BUDGET_MS = 160;
export const UI_SNAPSHOT_KEY = "marionette-ui-restore";
export const DRAFT_PREFIX = "marionette-composer-draft:v1:";

type Snapshot = { key: string; value: string | null; at: number };
let connection: Promise<IDBDatabase | null> | undefined;

function open(): Promise<IDBDatabase | null> {
  if (connection) return connection;
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  connection = new Promise(resolve => {
    const request = indexedDB.open(DB, 1);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
    request.onupgradeneeded = () => {
      const table = request.result.createObjectStore(TABLE, { keyPath: "key" });
      table.createIndex("updated", "at");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      db.onclose = () => { connection = undefined; };
      resolve(db);
    };
  });
  return connection;
}

function supported(key: string) {
  return key === UI_SNAPSHOT_KEY || (key.startsWith(DRAFT_PREFIX) &&
    !!key.slice(DRAFT_PREFIX.length) && !key.startsWith(DRAFT_PREFIX + "session-empty-"));
}

function timestamp(key: string, text: string | null) {
  if (!text) return 0;
  try {
    const data = JSON.parse(text);
    const at = key === UI_SNAPSHOT_KEY ? data?.updatedAt : data?.savedAt;
    return typeof at === "number" && Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

/** A second window or a preceding version can have written a newer value. */
export function recoverSnapshot(store: Storage, row: Snapshot) {
  if (!row || typeof row.key !== "string" || !supported(row.key) ||
    !Number.isFinite(row.at) || row.at <= 0) return;
  const { key, value, at } = row;
  const current = store.getItem(key);
  if (value === current || timestamp(key, current) >= at) return;
  if (value === null && key !== UI_SNAPSHOT_KEY) store.removeItem(key);
  else if (typeof value === "string" && timestamp(key, value) === at) store.setItem(key, value);
}

export function checkpoint(key: string, value: string | null) {
  if (!supported(key) || typeof indexedDB === "undefined") return;
  const at = value === null ? Date.now() : timestamp(key, value);
  if (at <= 0) return;
  void open().then(db => {
    if (!db) return;
    const tx = db.transaction(TABLE, "readwrite", { durability: "strict" });
    const table = tx.objectStore(TABLE);
    // Window handoff: skip a delayed write when another window already owns
    // the more recent value. A removal must replace any queued older put.
    const existing = table.get(key);
    existing.onsuccess = () => {
      if (existing.result?.at > at) return;
      table.put({ key, value, at } satisfies Snapshot);
      const count = table.count();
      count.onsuccess = () => {
        let overflow = count.result - LIMIT;
        if (overflow <= 0) return;
        const cursor = table.index("updated").openCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry || overflow <= 0) return;
          if (entry.primaryKey !== UI_SNAPSHOT_KEY) {
            entry.delete();
            overflow--;
          }
          if (overflow > 0) entry.continue();
        };
      };
    };
  }).catch(() => { /* localStorage is the primary store */ });
}

/** Never block an otherwise usable app on an unavailable or stalled database.
 * Do not apply late reads after React mounts and the user starts typing. */
export async function recoverWorkbench() {
  if (typeof indexedDB === "undefined") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await Promise.race([
      open().then(db => new Promise<Snapshot[]>((resolve, reject) => {
        if (!db) return resolve([]);
        const read = db.transaction(TABLE).objectStore(TABLE).getAll(undefined, LIMIT);
        read.onerror = () => reject(read.error);
        read.onsuccess = () => resolve(read.result);
      })),
      new Promise<Snapshot[]>(resolve => { timer = setTimeout(() => resolve([]), STARTUP_BUDGET_MS); }),
    ]);
    for (const row of rows) {
      try { recoverSnapshot(window.localStorage, row); }
      catch { /* one invalid/oversized entry must not prevent the others */ }
    }
  } catch { /* WebView2 storage may be disabled by policy */ }
  finally { clearTimeout(timer); }
}
