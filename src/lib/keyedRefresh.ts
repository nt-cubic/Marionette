/** One active operation per key; invalidations during it collapse into one
 * trailing operation carrying the newest token. Keys never block each other. */
export function createKeyedRefresh<K, T>(run: (key: K, token: T) => Promise<void>) {
  type Entry = { token: T; dirty: boolean; cancelled: boolean; promise: Promise<void> };
  const entries = new Map<K, Entry>();
  const request = (key: K, token: T): Promise<void> => {
    const active = entries.get(key);
    if (active) {
      active.token = token;
      active.dirty = true;
      return active.promise;
    }
    const entry: Entry = { token, dirty: true, cancelled: false, promise: Promise.resolve() };
    entries.set(key, entry);
    entry.promise = Promise.resolve().then(async () => {
      try {
        while (!entry.cancelled && entry.dirty) {
          entry.dirty = false;
          try { await run(key, entry.token); } catch { /* The owner reports failures. */ }
        }
      } finally {
        if (entries.get(key) === entry) entries.delete(key);
      }
    });
    return entry.promise;
  };
  const forget = (key: K) => {
    const entry = entries.get(key);
    if (entry) entry.cancelled = true;
    entries.delete(key);
  };
  return { request, forget, clear: () => { for (const key of entries.keys()) forget(key); } };
}
