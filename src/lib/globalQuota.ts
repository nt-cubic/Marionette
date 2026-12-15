import type { ProviderUsageProbe } from "./usage";
import { ENGINE_OWN_FAMILY } from "./quotaRail";
import type { UsageWindow } from "./types";

/**
 * Global subscription & provider quota store (2026-12-15).
 *
 * Quotas belong to accounts/providers, not individual conversations. Keeping
 * native probe rows (`codex /status`, `claude /usage`, `antigravity /usage`,
 * `grok _x.ai/billing`, OpenCode provider balances) inside per-session state
 * made the same dial jump between stale snapshots whenever the user switched
 * conversations, and re-triggered probes on every switch.
 *
 * Session-scoped metrics (context window, per-turn tokens, session cost) stay
 * in `sessionUsageById`; account/provider quotas live here, persisted in
 * localStorage alongside `quotaCache.ts`.
 */

const KEY = "marionette-global-quota";
const VERSION = 1;
/** Forget snapshots nobody refreshed in a week (quotas reset/consumed). */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Default auto-probe cooldown so switching conversations never re-probes. */
export const GLOBAL_QUOTA_AUTO_PROBE_TTL_MS = 5 * 60 * 1000;

export const GLOBAL_FAMILY_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
  grok: "Grok",
  antigravity: "Google Antigravity",
};

export type GlobalFamilyQuota = {
  family: string;
  label: string;
  windows: Record<string, UsageWindow>;
  /** Wall-clock epoch ms when these native windows were last captured. */
  updatedAt: number;
  source: string | null;
};

export type GlobalQuotaState = {
  byFamily: Record<string, GlobalFamilyQuota>;
  providerWindows: Record<string, UsageWindow>;
  providerUpdatedAt: number | null;
  providerModel: string | null;
  providerError: string | null;
  refreshedAt: string | null;
};

type StoredGlobalQuota = {
  version: number;
  savedAt: number;
  state: GlobalQuotaState;
};

export function emptyGlobalQuota(): GlobalQuotaState {
  return {
    byFamily: {},
    providerWindows: {},
    providerUpdatedAt: null,
    providerModel: null,
    providerError: null,
    refreshedAt: null,
  };
}

/** Normalize an agent id (`codex-acp`, `claude-code`, `grok-build`, …) to its quota family. */
export function quotaFamilyOf(agentId: string): string {
  return ENGINE_OWN_FAMILY[agentId] ?? agentId;
}

export function familyDisplayLabel(family: string, fallback?: string): string {
  return GLOBAL_FAMILY_LABELS[family] ?? (fallback?.trim() || family);
}

/** Whether a quota timestamp is still within the auto-probe cooldown window. */
export function isGlobalQuotaFresh(
  updatedAt: number | null | undefined,
  ttlMs = GLOBAL_QUOTA_AUTO_PROBE_TTL_MS,
  now = Date.now(),
): boolean {
  return typeof updatedAt === "number" && Number.isFinite(updatedAt) && now - updatedAt < ttlMs;
}

/**
 * Merge newly probed native rate-limit windows into the global family store.
 * Returns `prev` unchanged when `windows` carries no rate-limit entries.
 */
export function mergeGlobalFamilyWindows(
  prev: GlobalQuotaState,
  args: {
    agentId: string;
    agentLabel?: string;
    windows: Record<string, UsageWindow>;
    source?: string | null;
    now?: number;
  },
): GlobalQuotaState {
  const rateEntries = Object.entries(args.windows).filter(
    ([, w]) => w.kind === "rate_limit" || w.kind == null,
  );
  if (rateEntries.length === 0) return prev;

  const family = quotaFamilyOf(args.agentId);
  const now = args.now ?? Date.now();
  const existing = prev.byFamily[family];
  // Antigravity `/usage` reports the complete multi-family set at once; replace
  // stale family buckets instead of accumulating dead ids. Other agents merge by id.
  const hasFullAntigravitySet =
    family === "antigravity" && rateEntries.some(([id]) => id.startsWith("antigravity-"));
  const nextWindows: Record<string, UsageWindow> = hasFullAntigravitySet
    ? {}
    : { ...(existing?.windows ?? {}) };
  for (const [id, win] of rateEntries) {
    nextWindows[id] = win;
  }

  return {
    ...prev,
    byFamily: {
      ...prev.byFamily,
      [family]: {
        family,
        label: familyDisplayLabel(family, args.agentLabel ?? existing?.label),
        windows: nextWindows,
        updatedAt: now,
        source: args.source ?? existing?.source ?? null,
      },
    },
    refreshedAt: new Date(now).toISOString(),
  };
}

/**
 * Merge a provider balance/quota probe (e.g. OpenCode DeepSeek / Go) globally.
 * Keeps previously probed providers intact instead of wiping them on model switch.
 */
export function mergeGlobalProviderProbe(
  prev: GlobalQuotaState,
  probe: ProviderUsageProbe,
  now = Date.now(),
): GlobalQuotaState {
  const nextWindows: Record<string, UsageWindow> = { ...prev.providerWindows };
  let wroteWindow = false;
  if (probe.ok && probe.windows.length > 0) {
    for (const w of probe.windows) {
      nextWindows[w.id] = {
        id: w.id,
        label: w.label,
        percentage: w.percentage,
        detail: w.detail,
        kind: w.percentage != null ? "rate_limit" : "provider",
      };
      wroteWindow = true;
    }
  }
  return {
    ...prev,
    providerWindows: nextWindows,
    providerUpdatedAt: wroteWindow ? now : prev.providerUpdatedAt,
    providerModel: probe.model ?? prev.providerModel,
    providerError: probe.ok ? null : probe.note ?? prev.providerError,
    refreshedAt: new Date(now).toISOString(),
  };
}

/** Load persisted global native quotas (fail-open). */
export function loadGlobalQuota(now = Date.now()): GlobalQuotaState {
  if (typeof window === "undefined") return emptyGlobalQuota();
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return emptyGlobalQuota();
    const parsed = JSON.parse(raw) as StoredGlobalQuota;
    if (!parsed || parsed.version !== VERSION || !parsed.state || typeof parsed.state !== "object") {
      return emptyGlobalQuota();
    }
    if (!Number.isFinite(parsed.savedAt) || now - parsed.savedAt > MAX_AGE_MS) {
      window.localStorage.removeItem(KEY);
      return emptyGlobalQuota();
    }
    const byFamily: Record<string, GlobalFamilyQuota> = {};
    for (const [key, entry] of Object.entries(parsed.state.byFamily ?? {})) {
      if (!entry || typeof entry !== "object" || !entry.windows || typeof entry.updatedAt !== "number") {
        continue;
      }
      if (now - entry.updatedAt > MAX_AGE_MS) continue;
      byFamily[key] = entry;
    }
    const providerUpdatedAt =
      typeof parsed.state.providerUpdatedAt === "number" && now - parsed.state.providerUpdatedAt <= MAX_AGE_MS
        ? parsed.state.providerUpdatedAt
        : null;
    return {
      byFamily,
      providerWindows: providerUpdatedAt ? (parsed.state.providerWindows ?? {}) : {},
      providerUpdatedAt,
      providerModel: providerUpdatedAt ? (parsed.state.providerModel ?? null) : null,
      providerError: null,
      refreshedAt: parsed.state.refreshedAt ?? null,
    };
  } catch {
    return emptyGlobalQuota();
  }
}

/** Persist global native quotas (ignores empty stores and storage failures). */
export function saveGlobalQuota(state: GlobalQuotaState, now = Date.now()): void {
  if (typeof window === "undefined") return;
  const hasData =
    Object.keys(state.byFamily).length > 0 || Object.keys(state.providerWindows).length > 0;
  if (!hasData) return;
  const payload: StoredGlobalQuota = { version: VERSION, savedAt: now, state };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(payload));
  } catch {
    // Private mode / quota exceeded: live in-memory state still works.
  }
}
