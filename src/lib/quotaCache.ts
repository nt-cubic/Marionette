import type { EngineQuotaEntry, EngineQuotaResult } from "./api";

/**
 * Offline cache of engine subscription quotas (右栏额度卡的引擎行).
 *
 * 懒启动（2026-11-06）配套：引擎不用模型共享就不运行，`engine-state-changed=
 * absent` 也不再把行清空——上次快照保留显示并标注「引擎未运行 · 快照时间」。
 * 配额无密钥、全局单份（非 per-agent），localStorage 单 key 即可
 * （照 capabilityCache.ts 的 version/savedAt/fail-open 形状）。
 */

const KEY = "marionette-quota";
/** Bump when the entry shape changes in a breaking way. */
const VERSION = 1;
/** Forget snapshots nobody refreshed in a week (quotas reset/consumed). */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type CacheEntry = {
  version: number;
  savedAt: number;
  entries: EngineQuotaEntry[];
};

export type CachedEngineQuota = {
  savedAt: number;
  entries: EngineQuotaEntry[];
};

/** Last known engine quota rows (null = never fetched / expired / corrupt). */
export function cachedEngineQuota(): CachedEngineQuota | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry;
    if (!parsed || parsed.version !== VERSION || !Array.isArray(parsed.entries)) return null;
    if (!validTime(parsed.savedAt, Date.now()) || !validRows(parsed.entries)) {
      window.localStorage.removeItem(KEY);
      return null;
    }
    return { savedAt: parsed.savedAt, entries: parsed.entries };
  } catch {
    return null;
  }
}

function validTime(time: unknown, now: number): time is number {
  return typeof time === "number" && time > 0 && time <= now && now - time <= MAX_AGE_MS;
}

function validRows(rows: EngineQuotaEntry[]): boolean {
  return rows.every(row => row && typeof row.name === "string" &&
    typeof row.provider === "string" && Array.isArray(row.windows) &&
    (row.user == null || typeof row.user === "string") &&
    (row.aliases == null || (Array.isArray(row.aliases) && row.aliases.every(alias => typeof alias === "string"))) &&
    row.windows.every(w => w && typeof w.name === "string" &&
      (w.used == null || Number.isFinite(w.used)) &&
      (w.remaining == null || Number.isFinite(w.remaining)) &&
      (w.resetsAt == null || typeof w.resetsAt === "string")) &&
    (row.balance == null || typeof row.balance === "string"));
}

export type QuotaSnapshot = {
  entries: EngineQuotaEntry[];
  savedAt: number | null;
  stale: boolean;
  issue?: EngineQuotaResult["issue"];
};

export function initialQuotaSnapshot(): QuotaSnapshot {
  const cached = cachedEngineQuota();
  return cached ? { ...cached, stale: true, issue: "offline" } :
    { entries: [], savedAt: null, stale: false };
}

/** The rail and Usage must agree on when the values were actually measured. */
export function receiveEngineQuota(
  result: EngineQuotaResult,
  previous: QuotaSnapshot,
  now = Date.now(),
): QuotaSnapshot {
  const savedAt = result.fetchedAt;
  const dated = validTime(savedAt, now);
  const valid = validRows(result.entries) && (savedAt == null || dated);
  const retain = previous.savedAt == null || validTime(previous.savedAt, now);
  if (result.stale || result.issue || !valid) {
    const issue = result.issue ?? "failed";
    if (valid && result.entries.length && (!retain || !previous.entries.length ||
        (dated && savedAt >= (previous.savedAt ?? 0)))) {
      return { entries: result.entries, savedAt: dated ? savedAt : null, stale: true, issue };
    }
    return { entries: retain ? previous.entries : [], savedAt: retain ? previous.savedAt : null,
      stale: true, issue };
  }
  if (dated && retain && previous.savedAt != null && savedAt < previous.savedAt) return previous;
  const entry: CacheEntry = { version: VERSION, savedAt: savedAt ?? now, entries: result.entries };
  try {
    const latest = cachedEngineQuota();
    if (!latest || latest.savedAt <= entry.savedAt) {
      if (entry.entries.length) window.localStorage.setItem(KEY, JSON.stringify(entry));
      else window.localStorage.removeItem(KEY);
    }
  } catch {
    // Private mode can still use the live data.
  }
  return { entries: entry.entries, savedAt: entry.savedAt, stale: false };
}
