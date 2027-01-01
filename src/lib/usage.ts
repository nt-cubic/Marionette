import { getSessionUpdate, getSessionUpdateKind } from "./acpTranscript";
import type { EngineQuotaEntry } from "./api";
import type { SessionEvent, TurnStats, UsageSnapshot, UsageWindow } from "./types";
import { getLocale, t } from "./i18n";
import type { GlobalQuotaState } from "./globalQuota";
import { ENGINE_OWN_FAMILY, quotaSlotKey, usagePeriod, usedPct } from "./quotaRail";

function formatQuotaReset(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getMonth() + 1}/${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

/**
 * `magpie quota` entries → Usage panel rows (percentage meters).
 *
 * Own-family entries (the engine row for *this* agent's subscription, see
 * `ENGINE_OWN_FAMILY`) are a fallback, not a skip (2026-11-11): the native
 * probe that should cover them — codex `/status`, grok `_x.ai/billing`, claude
 * `/usage` — fails exactly when the user goes looking (a turn is in flight →
 * "interrupt it first"; parked session → no process). Engine rows fill only
 * the semantic slots (`quotaSlotKey`) the native probe has not already
 * reported with a live percentage; where both exist the native row wins.
 */
type FamilyNativeCoverage = {
  /** Native windows exist for this family (used for Antigravity all-in-one / balance fallback). */
  hasRows: boolean;
  /** Semantic slots covered by native percentage rows. */
  slots: Set<string>;
};

function engineQuotaRows(
  entries: EngineQuotaEntry[],
  agentId: string,
  nativeRateWindows: UsageWindow[] = [],
  globalCoverage?: Map<string, FamilyNativeCoverage>,
): UsageWindow[] {
  const ownFamily = ENGINE_OWN_FAMILY[agentId];
  const ownNativeSlots = new Set(
    nativeRateWindows.filter((w) => w.percentage != null).map((w) => quotaSlotKey(w.id)),
  );
  const accountsByProvider = new Map<string, Set<string>>();
  for (const entry of entries) {
    const account = entry.user?.trim();
    if (!account) continue;
    const accounts = accountsByProvider.get(entry.provider) ?? new Set<string>();
    accounts.add(account.toLowerCase());
    accountsByProvider.set(entry.provider, accounts);
  }
  const scopedAccount = (entry: EngineQuotaEntry) => {
    const account = entry.user?.trim();
    return account && (accountsByProvider.get(entry.provider)?.size ?? 0) > 1 ? account : null;
  };
  const rowId = (entry: EngineQuotaEntry, window: string) => {
    const account = scopedAccount(entry);
    return account
      ? `engine:${entry.provider}:${account.replace(/[^a-zA-Z0-9@._-]+/g, "_").toLowerCase()}:${window}`
      : `engine:${entry.provider}:${window}`;
  };
  const rows: UsageWindow[] = [];
  for (const entry of entries) {
    const own = entry.provider === ownFamily;
    const account = scopedAccount(entry);
    // Coverage comes either from the global freshness map (every family) or, in
    // legacy per-session callers, from the active session's own native rows.
    const familyCov = globalCoverage
      ? globalCoverage.get(entry.provider)
      : own
        ? { hasRows: nativeRateWindows.length > 0, slots: ownNativeSlots }
        : undefined;
    // A native probe describes the CLI's current login, not every other
    // account in the family. Keep account-scoped engine rows visible so Plus
    // and Team can coexist instead of one native slot hiding both.
    const nativeCanCover = account == null && Boolean(familyCov?.hasRows);
    if (entry.windows.length === 0) {
      // Balance-only entry: always shown unless a fresher native percentage row
      // already describes this single account.
      if (entry.balance && !nativeCanCover) {
        rows.push({
          id: rowId(entry, "balance"),
          label: entry.name || entry.provider,
          percentage: null,
          detail: t("usage.balance", { balance: entry.balance }),
          kind: "provider",
          sourceAliases: entry.aliases,
          sourceAccount: scopedAccount(entry),
        });
      }
      continue;
    }
    // Antigravity 的原生行来自一份完整 /usage（一次报齐全部族窗口），而它的
    // id 形状（antigravity-<族>-<周期>）与引擎槽位对不上号——按槽补位会留出
    // 重复的周窗口。原生行存在就整行让位；codex/claude 等仍按槽补位。
    const ownCovered = nativeCanCover && entry.provider === "antigravity";
    const seenSlots = new Set<string>();
    for (const w of entry.windows) {
      if (w.used == null && w.remaining == null && w.resetsAt == null) continue;
      const slot = quotaSlotKey(w.name);
      // One row per slot: the engine itself can list aliases of one window.
      // 名字带族（"Claude & GPT · 5 hours"）的窗口按全名去重——同一引擎行里
      // 不同族的同长度窗口（antigravity 的两个 5 小时）不互撞。
      const seenKey = w.name.includes(" · ") ? w.name : slot;
      if (seenSlots.has(seenKey)) continue;
      seenSlots.add(seenKey);
      if (nativeCanCover && (ownCovered || familyCov!.slots.has(slot))) continue;
      const parts: string[] = [];
      if (w.remaining != null) parts.push(t("usage.remainingPercent", { n: Math.round(w.remaining) }));
      if (w.resetsAt) parts.push(t("usage.resetsAt", { time: formatQuotaReset(w.resetsAt) }));
      rows.push({
        id: rowId(entry, w.name),
        label: `${entry.name || entry.provider} · ${w.name}`,
        percentage: usedPct(w),
        detail: parts.join(" · ") || null,
        kind: "provider",
        sourceAliases: entry.aliases,
        sourceAccount: scopedAccount(entry),
      });
    }
  }
  return rows;
}

/** Per-session usage state accumulated from ACP (and opportunistic text). */
export type SessionUsageState = {
  contextUsed: number | null;
  /** A prompt result may seed internal state before the first real reading.
   * Never present a turn total as the amount currently in the window. */
  contextUsedSource?: "usage" | "prompt" | "turn";
  contextSize: number | null;
  /**
   * Where `contextSize` came from. A live `usage_update` owns the number;
   * "model" means it was derived from the agent's per-model catalog, which a
   * model switch must be allowed to replace.
   */
  contextSizeSource: "usage" | "model" | null;
  costAmount: number | null;
  costCurrency: string | null;
  /** Rate-limit / quota windows keyed by stable id. */
  windows: Record<string, UsageWindow>;
  /** Provider balance rows (OpenCode model → DeepSeek/OpenRouter/Go…). */
  providerWindows: Record<string, UsageWindow>;
  /** Provider that supplied the current balance rows. */
  provider: string | null;
  providerLabel: string | null;
  providerModel: string | null;
  /** Failed probe message; successful provider rows remain visible. */
  providerError: string | null;
  refreshedAt: string | null;
  source: string | null;
  /** Last turn's token split, from the session/prompt response. */
  turnTokens: TurnTokens | null;
  /** Last turn's tokens + locally measured timings/speeds. */
  lastTurnStats: TurnStats | null;
};

/**
 * Whole-dialog token totals. Derived from the `turnStats` stamped on each
 * completed turn's assistant_message (persisted in the transcript), so the
 * figure survives app restarts and agent switches.
 */
export type CumulativeTokens = {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
  /** Turns that actually reported tokens. */
  turns: number;
};

/**
 * End-of-turn token split. Reported in the `session/prompt` *response*, which
 * every agent fills in — including the ones that never send `usage_update`.
 */
export type TurnTokens = {
  input: number | null;
  output: number | null;
  cached: number | null;
  /** Cache-creation (cache write) input tokens — null when the agent doesn't report it. */
  cacheCreation: number | null;
  reasoning: number | null;
  total: number | null;
};

export function emptySessionUsage(): SessionUsageState {
  return {
    contextUsed: null,
    contextSize: null,
    contextSizeSource: null,
    costAmount: null,
    costCurrency: null,
    windows: {},
    providerWindows: {},
    provider: null,
    providerLabel: null,
    providerModel: null,
    providerError: null,
    refreshedAt: null,
    source: null,
    turnTokens: null,
    lastTurnStats: null,
  };
}

/**
 * Sum the `turnStats` stamped on a dialog's completed turns into whole-dialog
 * totals. Returns null when no turn reported tokens yet.
 */
export function cumulativeFromEvents(
  events: readonly SessionEvent[],
  sessionId: string
): CumulativeTokens | null {
  let input = 0;
  let output = 0;
  let cached = 0;
  let reasoning = 0;
  let turns = 0;
  for (const e of events) {
    if (e.type !== "assistant_message" || e.sessionId !== sessionId) continue;
    const s = e.turnStats;
    if (!s) continue;
    if (
      (s.input ?? null) == null &&
      (s.output ?? null) == null &&
      (s.total ?? null) == null
    ) {
      continue;
    }
    turns += 1;
    input += s.input ?? 0;
    output += s.output ?? 0;
    cached += s.cached ?? 0;
    reasoning += s.reasoning ?? 0;
  }
  if (turns === 0) return null;
  return { input, output, cached, reasoning, turns };
}

/**
 * Combine the agent-reported token split with locally measured timings into
 * one display-ready stat set. Speeds are null whenever their inputs are
 * missing (never invent a number).
 *
 * `outputTps` pairs billed output with the generation window (`decodeMs` when
 * the caller measured it — tool waits excluded — otherwise first-chunk → end).
 * `durationMs` stays the wall-clock first-chunk → end so the footer can still
 * show how long the turn took.
 */
export function buildTurnStats(
  tokens: TurnTokens,
  timing: {
    sentAt: number | null;
    firstChunkAt: number | null;
    endedAt: number;
    decodeMs?: number | null;
  }
): TurnStats {
  const stats: TurnStats = {
    input: tokens.input,
    output: tokens.output,
    cached: tokens.cached,
    cacheCreation: tokens.cacheCreation,
    reasoning: tokens.reasoning,
    total: tokens.total,
  };
  if (timing.firstChunkAt != null) {
    const durationMs = Math.max(0, timing.endedAt - timing.firstChunkAt);
    stats.durationMs = durationMs;
    const genMs =
      timing.decodeMs != null && timing.decodeMs > 0 ? timing.decodeMs : durationMs;
    const generated = generatedOutputTokens(tokens);
    if (generated > 0 && genMs > 0) {
      stats.outputTps = generated / (genMs / 1000);
    }
  }
  if (timing.sentAt != null && timing.firstChunkAt != null) {
    const ttftMs = Math.max(0, timing.firstChunkAt - timing.sentAt);
    stats.ttftMs = ttftMs;
    const billedPrompt =
      (tokens.input ?? 0) + (tokens.cached ?? 0) + (tokens.cacheCreation ?? 0);
    if (billedPrompt > 0 && ttftMs > 0) {
      stats.ppTps = billedPrompt / (ttftMs / 1000);
    }
  }
  return stats;
}

/** One Grok model call's usage (per `response_completed` notification). */
export type GrokCallUsage = {
  /** New (non-cached) input tokens for this call. */
  input: number;
  /** Cache-read input tokens for this call. */
  cacheRead: number;
  /** Cache-creation input tokens for this call. */
  cacheCreation: number;
  /** Output tokens for this call. */
  output: number;
  /** Reasoning tokens for this call. */
  reasoning: number;
};

/**
 * Parse Grok `_x.ai/session_notification` `response_completed.usage`.
 * Live shape (grok stdio, 2026-08): snake_case, one notification per model
 * call — a turn with a tool loop emits several of these.
 */
export function parseGrokCallUsage(data: unknown): GrokCallUsage | null {
  const root = asRecord(data);
  if (!root) return null;
  let update: Record<string, unknown> | null = null;
  if (typeof root.method === "string") {
    update = asRecord(asRecord(root.params)?.update);
  } else {
    update = asRecord(root.update) ?? root;
  }
  if (!update || update.sessionUpdate !== "response_completed") return null;
  const usage = asRecord(update.usage);
  if (!usage) return null;
  const input = asNumber(usage.input_tokens) ?? 0;
  const cacheRead = asNumber(usage.cache_read_input_tokens) ?? 0;
  const cacheCreation = asNumber(usage.cache_creation_input_tokens) ?? 0;
  const output = asNumber(usage.output_tokens) ?? 0;
  const reasoning = asNumber(usage.reasoning_tokens) ?? 0;
  if (input + cacheRead + cacheCreation + output + reasoning === 0) return null;
  return { input, cacheRead, cacheCreation, output, reasoning };
}

/**
 * Per-turn accumulation of Grok's per-call usage.
 *
 * Grok's prompt RPC response carries no usage at all, so a turn's totals can
 * only be derived from these notifications. `input`/`cached` track the
 * *latest* call (later calls see the grown context — the last one is the
 * turn's fresh input, and how much of its context was cache-hit);
 * `cacheCreation`/`output`/`reasoning` sum across all calls (each call pays
 * its own cache write). `input` is fresh-only (excludes both cache buckets),
 * the same semantics the Claude path's `input_tokens` already has.
 */
export type GrokTurnUsage = {
  input: number | null;
  cached: number | null;
  cacheCreation: number;
  output: number | null;
  reasoning: number | null;
  calls: number;
};

export function emptyGrokTurnUsage(): GrokTurnUsage {
  return { input: null, cached: null, cacheCreation: 0, output: null, reasoning: null, calls: 0 };
}

export function mergeGrokCallUsage(
  prev: GrokTurnUsage | undefined,
  call: GrokCallUsage
): GrokTurnUsage {
  const base = prev ?? emptyGrokTurnUsage();
  return {
    input: call.input,
    cached: call.cacheRead,
    cacheCreation: base.cacheCreation + call.cacheCreation,
    output: (base.output ?? 0) + call.output,
    reasoning: (base.reasoning ?? 0) + call.reasoning,
    calls: base.calls + 1,
  };
}

/** Turn-level `TurnTokens` from the accumulation; null when no call reported. */
export function grokTurnUsageToTurnTokens(
  accum: GrokTurnUsage | null | undefined
): TurnTokens | null {
  if (!accum || accum.calls === 0) return null;
  return {
    input: accum.input,
    output: accum.output,
    cached: accum.cached,
    cacheCreation: accum.cacheCreation,
    reasoning: accum.reasoning,
    total: null,
  };
}

/**
 * Apply Grok per-call (or turn-end fallback) tokens to usage state.
 *
 * Grok never sends `usage_update`. Each `response_completed` reports the
 * tokens currently in context as input+cache, so later calls must overwrite
 * `contextUsed` — not seed-once. Missing prior state is fine: create one.
 */
export function applyGrokLiveContext(
  prev: SessionUsageState | undefined,
  tokens: TurnTokens,
  now = new Date()
): SessionUsageState {
  const base = prev ?? emptySessionUsage();
  // Context = the whole prompt the model saw: fresh input + both cache
  // buckets. `input` is fresh-only since the four-bucket split, so add the
  // cache legs back here instead of folding them into `input` upstream.
  const used =
    tokens.input != null
      ? tokens.input + (tokens.cached ?? 0) + (tokens.cacheCreation ?? 0)
      : tokens.total;
  return {
    ...base,
    turnTokens: tokens,
    contextUsed: used ?? base.contextUsed,
    contextUsedSource: used != null ? "prompt" : base.contextUsedSource,
    refreshedAt: now.toISOString(),
    source: setSource(base.source, "grok per-call usage"),
  };
}

/** Snapshot returned by Rust `probe_provider_usage`. */
export type ProviderUsageProbe = {
  provider: string;
  providerLabel: string;
  model: string | null;
  modelLabel: string | null;
  windows: Array<{
    id: string;
    label: string;
    percentage: number | null;
    detail: string | null;
    kind: string;
  }>;
  note: string | null;
  refreshedAt: string;
  source: string;
  ok: boolean;
};

function providerIdentity(provider: string): string {
  switch (provider) {
    case "codex":
    case "chatgpt":
      return "openai";
    case "opencode_go":
    case "go":
      return "opencode-go";
    case "opencode-zen":
    case "zen":
      return "opencode";
    default:
      return provider;
  }
}

export function mergeProviderProbe(
  prev: SessionUsageState | undefined,
  probe: ProviderUsageProbe,
  now = new Date()
): SessionUsageState {
  const base = prev ?? emptySessionUsage();
  const provider = providerIdentity(probe.provider);
  const providerWindows: Record<string, UsageWindow> = {};
  for (const w of probe.windows) {
    providerWindows[w.id] = {
      id: w.id,
      label: w.label,
      percentage: w.percentage,
      detail: w.detail,
      kind: w.kind === "rate_limit" ? "rate_limit" : "provider",
    };
  }
  if (!probe.ok) {
    const retainsCurrentProviderRows =
      base.provider === provider && Object.keys(base.providerWindows).length > 0;
    return {
      ...base,
      providerWindows: retainsCurrentProviderRows ? base.providerWindows : providerWindows,
      provider,
      providerLabel: probe.providerLabel,
      providerModel: probe.modelLabel ?? probe.model,
      providerError: probe.note ?? "Provider refresh failed",
      // A failed refresh is not a fresh usage snapshot. Keep the success time.
      refreshedAt: retainsCurrentProviderRows ? base.refreshedAt : now.toISOString(),
      source: probe.source || base.source,
    };
  }
  return {
    ...base,
    providerWindows,
    provider,
    providerLabel: probe.providerLabel,
    providerModel: probe.modelLabel ?? probe.model,
    providerError: null,
    refreshedAt: now.toISOString(),
    // Last writer only — never concatenate (was "opencode zen models + …" spam).
    source: probe.source || base.source,
  };
}

/** Keep source a short label; never grow into a debug audit trail. */
function setSource(prev: string | null | undefined, next: string): string {
  return next || prev || next;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** utilization may be 0–1 fraction or 0–100 percent. */
export function normalizeUtilizationPercent(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (value <= 1) return Math.round(value * 1000) / 10; // keep one decimal for fractions
  return Math.min(100, Math.round(value * 10) / 10);
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

/** `850ms` below a second, `1.2s` above — one unit, no seconds suffix spam. */
function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m${Math.round(s % 60)}s`;
}

/** `42 tok/s`, `1.2K tok/s` for fast prefill. */
export function formatSpeed(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) return "—";
  if (tps >= 10_000) return `${(tps / 1000).toFixed(1)}K tok/s`;
  if (tps >= 100) return `${Math.round(tps)} tok/s`;
  return `${tps.toFixed(1)} tok/s`;
}

/**
 * Compact one-liner for a reply footer: `13K in · 29 out · TTFT 1.2s · 42 tok/s`.
 * Omits whatever the agent left null; null when there is nothing to show.
 */
export function formatTurnStatsTag(
  stats: TurnStats | null | undefined
): string | null {
  if (!stats) return null;
  const tokenPart = formatTurnTokens({
    input: stats.input ?? null,
    output: stats.output ?? null,
    cached: stats.cached ?? null,
    cacheCreation: stats.cacheCreation ?? null,
    reasoning: stats.reasoning ?? null,
    total: stats.total ?? null,
  });
  const parts: string[] = [];
  if (tokenPart) parts.push(tokenPart);
  if (stats.ttftMs != null) parts.push(`TTFT ${formatMs(stats.ttftMs)}`);
  if (stats.outputTps != null) parts.push(`${formatSpeed(stats.outputTps)} out`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** `13K in · 29 out · 2.8K cached` — omits whatever the agent left null. */
function formatTurnTokens(tokens: TurnTokens | null): string | null {
  if (!tokens) return null;
  const parts: string[] = [];
  if (tokens.input != null) parts.push(`${formatTokenCount(tokens.input)} in`);
  if (tokens.output != null) parts.push(`${formatTokenCount(tokens.output)} out`);
  if (tokens.cached != null && tokens.cached > 0) {
    parts.push(`${formatTokenCount(tokens.cached)} cached`);
  }
  if (tokens.reasoning != null && tokens.reasoning > 0) {
    parts.push(`${formatTokenCount(tokens.reasoning)} thinking`);
  }
  if (parts.length === 0 && tokens.total != null) {
    parts.push(`${formatTokenCount(tokens.total)} total`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function formatCost(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(getLocale(), {
      style: "currency",
      currency: currency || "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(amount);
  } catch {
    return `${amount.toFixed(4)} ${currency || "USD"}`;
  }
}

function formatResetHint(resetsAt: unknown): string | null {
  if (resetsAt == null) return null;
  let date: Date | null = null;
  if (typeof resetsAt === "number") {
    // seconds vs ms
    date = new Date(resetsAt < 1e12 ? resetsAt * 1000 : resetsAt);
  } else if (typeof resetsAt === "string") {
    const parsed = Date.parse(resetsAt);
    if (!Number.isNaN(parsed)) date = new Date(parsed);
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  const ms = date.getTime() - Date.now();
  if (ms <= 0) return "resets soon";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `resets in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `resets in ${hours}h`;
  const days = Math.round(hours / 24);
  return `resets in ${days}d`;
}

function claudeRateLimitLabel(type: string | undefined): { id: string; label: string } {
  switch (type) {
    case "five_hour":
      return { id: "five-hour", label: "5-hour limit" };
    case "seven_day":
      return { id: "weekly", label: "Weekly limit" };
    case "seven_day_opus":
      return { id: "weekly-opus", label: "Weekly (Opus)" };
    case "seven_day_sonnet":
      return { id: "weekly-sonnet", label: "Weekly (Sonnet)" };
    case "seven_day_overage_included":
      return { id: "weekly-overage", label: "Weekly overage" };
    case "overage":
      return { id: "overage", label: "Overage" };
    default:
      return { id: type ? `rate-${type}` : "rate-limit", label: type ? `Limit (${type})` : "Rate limit" };
  }
}

/** Parse Claude `_meta["_claude/rateLimit"]` (SDKRateLimitInfo). */
export function parseClaudeRateLimitMeta(meta: unknown): UsageWindow[] {
  const root = asRecord(meta);
  if (!root) return [];
  const info = asRecord(root["_claude/rateLimit"] ?? root["claude/rateLimit"] ?? root.rateLimit);
  if (!info) return [];

  const type = typeof info.rateLimitType === "string" ? info.rateLimitType : undefined;
  const { id, label } = claudeRateLimitLabel(type);
  const utilization = normalizeUtilizationPercent(asNumber(info.utilization));
  const status = typeof info.status === "string" ? info.status : null;
  const reset = formatResetHint(info.resetsAt ?? info.resets_at);
  const parts: string[] = [];
  if (status && status !== "allowed") parts.push(status.replace(/_/g, " "));
  if (reset) parts.push(reset);
  if (info.isUsingOverage === true || info.overageInUse === true) parts.push("using overage");

  return [
    {
      id,
      label,
      percentage: utilization,
      detail: parts.length > 0 ? parts.join(" · ") : null,
      kind: "rate_limit",
    },
  ];
}

/**
 * `_claude/rateLimit.unifiedWindows`（claude-agent-acp 0.109.x 实测形状）：
 * 顶层 `utilization` 不再随每条 usage_update 出现——利用率只挂在
 * `unifiedWindows.{five_hour,seven_day,…}.utilization` 里。2026-11-22 朋友
 * 机的诊断报告实锤：70 条事件全是这个形状、顶层 utilization 缺席，旧解析
 * 出 `percentage: null` 被 isMeaningfulWindow 过滤 → CC 用量行整场消失。
 */
export function parseClaudeUnifiedWindows(meta: unknown): UsageWindow[] {
  const root = asRecord(meta);
  if (!root) return [];
  const claude = asRecord(root["_claude/rateLimit"] ?? root["_claude/usage"] ?? root.claude);
  const bucket = asRecord(claude?.unifiedWindows) ?? asRecord(root.unifiedWindows);
  if (!bucket) return [];

  const out: UsageWindow[] = [];
  for (const key of Object.keys(bucket)) {
    const win = asRecord(bucket[key]);
    if (!win) continue;
    const utilization = normalizeUtilizationPercent(asNumber(win.utilization));
    const reset = formatResetHint(win.resets_at ?? win.resetsAt);
    if (utilization == null && reset == null) continue;
    const { id, label } = claudeRateLimitLabel(key);
    const status = typeof win.status === "string" ? win.status : null;
    const parts: string[] = [];
    if (status && status !== "allowed") parts.push(status.replace(/_/g, " "));
    if (reset) parts.push(reset);
    if (win.isUsingOverage === true || win.overageInUse === true) parts.push("using overage");
    out.push({
      id,
      label,
      percentage: utilization,
      detail: parts.length > 0 ? parts.join(" · ") : null,
      kind: "rate_limit",
    });
  }
  return out;
}

/**
 * Claude experimental getUsage shape sometimes appears nested in _meta
 * (`rate_limits.five_hour.utilization`, etc.).
 */
export function parseClaudeRateLimitsBucket(meta: unknown): UsageWindow[] {
  const root = asRecord(meta);
  if (!root) return [];
  const claude = asRecord(root["_claude/rateLimit"] ?? root["_claude/usage"] ?? root.claude);
  const bucket =
    asRecord(root.rate_limits) ??
    asRecord(claude?.rate_limits) ??
    asRecord(asRecord(root["_claude/rateLimit"])?.rate_limits);
  if (!bucket) return [];

  const out: UsageWindow[] = [];
  const map: Array<[string, string, string]> = [
    ["five_hour", "five-hour", "5-hour limit"],
    ["seven_day", "weekly", "Weekly limit"],
    ["seven_day_opus", "weekly-opus", "Weekly (Opus)"],
    ["seven_day_sonnet", "weekly-sonnet", "Weekly (Sonnet)"],
  ];
  for (const [key, id, label] of map) {
    const win = asRecord(bucket[key]);
    if (!win) continue;
    const utilization = normalizeUtilizationPercent(asNumber(win.utilization));
    if (utilization == null && win.resets_at == null && win.resetsAt == null) continue;
    const reset = formatResetHint(win.resets_at ?? win.resetsAt);
    out.push({
      id,
      label,
      percentage: utilization,
      detail: reset,
      kind: "rate_limit",
    });
  }
  return out;
}

/**
 * Parse Claude Code `/usage` output.
 *
 * This is the *only* way to get plan limits on demand: `_claude/rateLimit` meta
 * rides on a `rate_limit_event`, which the CLI emits only when a limit is
 * actually being approached — so a healthy account reports nothing all day.
 * `/usage` is a local slash command (no model turn, no tokens), and the adapter
 * forwards its stdout as ordinary assistant text.
 *
 * Live shape (claude-agent-acp 0.61.0):
 *   Current session: 18% used · resets Jul 28, 3:10am (Asia/Tokyo)
 *   Current week (all models): 68% used · resets Jul 30, 7pm (Asia/Tokyo)
 *   Current week (Opus): 4% used · resets Jul 30, 7pm (Asia/Tokyo)
 *
 * Note these are percentages *used*, unlike Codex's "% left".
 */
export function parseClaudeUsageText(text: string): UsageWindow[] {
  if (!text || !text.includes("%")) return [];
  const out: UsageWindow[] = [];
  const re =
    /^\s*Current\s+(session|week)\s*(?:\(([^)]*)\))?\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used([^\n]*)/gim;

  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const scope = match[1]!.toLowerCase();
    const qualifier = (match[2] ?? "").trim().toLowerCase();
    const used = Number(match[3]);
    if (!Number.isFinite(used)) continue;

    let id: string;
    let label: string;
    if (scope === "session") {
      // Claude's rolling session window is the 5-hour limit.
      id = "five-hour";
      label = "5-hour limit";
    } else if (qualifier && qualifier !== "all models") {
      // Per-model weekly buckets (Opus/Sonnet) get their own row.
      const pretty = qualifier.replace(/\b\w/g, (c) => c.toUpperCase());
      id = `weekly-${qualifier.replace(/\s+/g, "-")}`;
      label = `Weekly (${pretty})`;
    } else {
      id = "weekly";
      label = "Weekly limit";
    }

    // `· resets Jul 30, 7pm (Asia/Tokyo)` → `resets Jul 30, 7pm (Asia/Tokyo)`
    const detail = (match[4] ?? "").replace(/^[\s·\-]+/, "").trim();
    out.push({
      id,
      label,
      percentage: Math.max(0, Math.min(100, Math.round(used * 10) / 10)),
      detail: detail || null,
      kind: "rate_limit",
    });
  }
  return out;
}

function antigravityBucketLabel(raw: string): string {
  const cleaned = raw
    .replace(/\s+limit\s+remaining$/i, "")
    .replace(/\s+remaining$/i, "")
    .replace(/\s+limit$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const hours = /^(\d+)\s*hours?$/i.exec(cleaned);
  return hours ? `${hours[1]}-hour` : cleaned;
}

/**
 * Parse Antigravity ACP's `/usage` markdown.
 *
 * Live shape (antigravity-acp 1.5.0):
 *   ### Quota Limits
 *   - **Gemini Models**
 *     - **Weekly Limit Remaining:** 91% remaining (resets Oct 02, 2026)
 *   - **Claude and GPT models**
 *     - **Weekly Limit Remaining:** 100% remaining
 *
 * Antigravity prints what is left; Marionette's quota UI stores used %, so
 * every `remaining` row is inverted exactly as Codex's `/status` rows are.
 */
export function parseAntigravityUsageText(text: string): UsageWindow[] {
  const marker = /^###\s+Quota Limits\s*$/im.exec(text);
  if (!marker || !text.includes("%")) return [];
  const section = text
    .slice(marker.index + marker[0].length)
    .split(/^###\s+/m)[0] ?? "";
  const out: UsageWindow[] = [];
  let groupName = "Antigravity";

  for (const line of section.split(/\r?\n/)) {
    const bucket = /^\s{2,}-\s+\*\*([^*]+):\*\*\s*(.*)$/.exec(line);
    if (bucket) {
      const rawBucket = bucket[1]!.trim();
      const rest = bucket[2]!.trim();
      const pct = /(\d+(?:\.\d+)?)\s*%\s*(remaining|left|used)/i.exec(rest);
      if (!pct) continue;
      const value = Number(pct[1]);
      if (!Number.isFinite(value)) continue;
      const mode = pct[2]!.toLowerCase();
      const used = mode === "used" ? value : 100 - value;
      const resetRaw = /\bresets?\s+(.+?)(?:\)|$)/i.exec(rest)?.[1]?.trim();
      const groupLabel = groupName
        .replace(/\s+models?\s*$/i, "")
        .replace(/\band\b/gi, "&")
        .replace(/\s+/g, " ")
        .trim();
      let bucketLabel = antigravityBucketLabel(rawBucket) || "Limit";
      const groupPrefix = `${groupLabel.toLowerCase()} `;
      if (groupLabel && bucketLabel.toLowerCase().startsWith(groupPrefix)) {
        bucketLabel = bucketLabel.slice(groupLabel.length).trim() || "Limit";
      }
      const idPart = `${groupLabel}-${bucketLabel}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      out.push({
        id: `antigravity-${idPart || "quota"}`,
        label: groupLabel ? `${groupLabel} \u00b7 ${bucketLabel}` : bucketLabel,
        percentage: Math.max(0, Math.min(100, Math.round(used * 10) / 10)),
        detail: [
          `${Math.round(value * 10) / 10}% ${mode === "used" ? "used" : "left"}`,
          resetRaw ? `resets ${resetRaw}` : null,
        ]
          .filter(Boolean)
          .join(" \u00b7 "),
        kind: "rate_limit",
      });
      continue;
    }
    const group = /^-\s+\*\*([^*]+)\*\*\s*$/.exec(line);
    if (group) groupName = group[1]!.trim();
  }
  return out;
}

/** Local slash command that makes a subscription-backed agent report limits. */
const USAGE_LIMIT_COMMAND: Record<string, string> = {
  codex: "/status",
  "codex-acp": "/status",
  "claude-code": "/usage",
  claude: "/usage",
  antigravity: "/usage",
  // Older/imported rows may retain the ACP server name rather than the
  // canonical Marionette agent id.
  "antigravity-acp": "/usage",
};

export function usageLimitCommandForAgent(agentId: string | null | undefined): string | null {
  return agentId ? (USAGE_LIMIT_COMMAND[agentId] ?? null) : null;
}

/**
 * Parse Codex `/status` markdown lines, e.g.
 * `**5h limit:** 42% left · resets at …`
 */
export function parseCodexStatusRateLimits(text: string): UsageWindow[] {
  if (!text || !text.includes("%")) return [];
  const out: UsageWindow[] = [];
  // Codex /status lines look like: `**5h limit:** 58% left · resets in 2h`
  // Optional vendor prefix: `**ChatGPT 5h limit:** …`
  const re =
    /\*\*([^*]*?((?:\d+[mhd])\s+limit|Weekly limit)):\*\*\s*(\d+(?:\.\d+)?)%\s*left([^\n]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const fullLabel = match[1]!.trim();
    const durationLabel = match[2]!.trim();
    const percentLeft = Number(match[3]);
    if (!Number.isFinite(percentLeft)) continue;
    const used = Math.max(0, Math.min(100, Math.round((100 - percentLeft) * 10) / 10));
    const tail = (match[4] ?? "").replace(/^[·\-\s]+/, "").trim();
    const id = codexWindowId(durationLabel);
    out.push({
      id,
      label: humanizeCodexLabel(fullLabel || durationLabel),
      percentage: used,
      detail: tail || `${percentLeft}% left`,
      kind: "rate_limit",
    });
  }
  return out;
}

function codexWindowId(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes("weekly")) return "weekly";
  const h = lower.match(/(\d+)\s*h/);
  if (h) {
    if (h[1] === "5") return "five-hour";
    return `${h[1]}h`;
  }
  const m = lower.match(/(\d+)\s*m/);
  if (m) return `${m[1]}m`;
  const d = lower.match(/(\d+)\s*d/);
  if (d) return d[1] === "7" ? "weekly" : `${d[1]}d`;
  return `limit-${lower.replace(/\s+/g, "-")}`;
}

function humanizeCodexLabel(label: string): string {
  const trimmed = label.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "weekly limit" || lower.endsWith(" weekly limit")) {
    return trimmed.replace(/weekly limit/i, "Weekly limit");
  }
  const h = lower.match(/(\d+)\s*h\s*limit/);
  if (h) {
    return trimmed.replace(new RegExp(`${h[1]}\\s*h\\s*limit`, "i"), `${h[1]}-hour limit`);
  }
  const m = lower.match(/(\d+)\s*m\s*limit/);
  if (m) {
    return trimmed.replace(new RegExp(`${m[1]}\\s*m\\s*limit`, "i"), `${m[1]}-minute limit`);
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/** Extract usage fields from an ACP `session/update` payload. */
export function extractUsageFromAcpData(data: unknown): {
  contextUsed: number | null;
  contextSize: number | null;
  costAmount: number | null;
  costCurrency: string | null;
  rateWindows: UsageWindow[];
} | null {
  const update = getSessionUpdate(data);
  if (!update) return null;
  const kind = getSessionUpdateKind(update);
  if (kind !== "usage_update" && kind !== "context_update") return null;

  const used = asNumber(update.used);
  const size = asNumber(update.size);
  const contextUsed = used != null && used >= 0 && Number.isSafeInteger(used) ? used : null;
  const contextSize = size != null && size > 0 && Number.isSafeInteger(size) ? size : null;
  const costObj = asRecord(update.cost);
  const costAmount = costObj ? asNumber(costObj.amount) : null;
  const costCurrency =
    costObj && typeof costObj.currency === "string" ? costObj.currency : costObj ? "USD" : null;

  const meta = update._meta ?? update.meta;
  const rateWindows = [
    ...parseClaudeRateLimitMeta(meta),
    ...parseClaudeRateLimitsBucket(meta),
    ...parseClaudeUnifiedWindows(meta),
    // Future / vendor-specific nests
    ...parseCodexMetaRateLimits(meta),
  ];

  // Dedupe by id. Later sources win, but a row carrying a percentage never
  // yields its slot to one without (the legacy top-level row and the
  // unifiedWindows row describe the same window; either may be the only one
  // with a number on a given adapter version).
  const byId = new Map<string, UsageWindow>();
  for (const w of rateWindows) {
    const prev = byId.get(w.id);
    if (!prev || w.percentage != null || prev.percentage == null) byId.set(w.id, w);
  }

  return {
    contextUsed,
    contextSize,
    costAmount,
    costCurrency,
    rateWindows: [...byId.values()],
  };
}

/** Best-effort: Codex (or others) may put rate limit snapshots under `_meta`. */
function parseCodexMetaRateLimits(meta: unknown): UsageWindow[] {
  const root = asRecord(meta);
  if (!root) return [];
  const candidates = [
    root["_codex/rateLimits"],
    root["_codex/rate_limits"],
    root.rateLimits,
    asRecord(root.codex)?.rateLimits,
  ];
  const out: UsageWindow[] = [];
  for (const c of candidates) {
    if (!c) continue;
    // Map of limitId → snapshot, or a single snapshot with primary/secondary
    if (Array.isArray(c)) {
      for (const item of c) out.push(...windowsFromCodexSnapshot(item));
    } else if (asRecord(c)?.primary || asRecord(c)?.secondary) {
      out.push(...windowsFromCodexSnapshot(c));
    } else {
      const rec = asRecord(c);
      if (!rec) continue;
      for (const value of Object.values(rec)) {
        const entry = asRecord(value);
        const snap = entry?.snapshot ?? entry;
        out.push(...windowsFromCodexSnapshot(snap, typeof entry?.limitName === "string" ? entry.limitName : undefined));
      }
    }
  }
  return out;
}

function windowsFromCodexSnapshot(snapshot: unknown, namePrefix?: string): UsageWindow[] {
  const snap = asRecord(snapshot);
  if (!snap) return [];
  const out: UsageWindow[] = [];
  for (const key of ["primary", "secondary"] as const) {
    const win = asRecord(snap[key]);
    if (!win) continue;
    const usedPercent = asNumber(win.usedPercent ?? win.used_percent);
    if (usedPercent == null) continue;
    const mins = asNumber(win.windowDurationMins ?? win.window_duration_mins);
    const label = codexDurationLabel(mins, namePrefix);
    const id = codexWindowId(label);
    const reset = formatResetHint(win.resetsAt ?? win.resets_at);
    const left = Math.max(0, Math.round((100 - usedPercent) * 10) / 10);
    out.push({
      id,
      label,
      percentage: Math.max(0, Math.min(100, Math.round(usedPercent * 10) / 10)),
      detail: reset ? `${left}% left · ${reset}` : `${left}% left`,
      kind: "rate_limit",
    });
  }
  return out;
}

function codexDurationLabel(mins: number | null, prefix?: string): string {
  let base = "Limit";
  if (mins != null) {
    if (mins < 60) base = `${Math.round(mins)}m limit`;
    else if (mins < 1440) base = `${Math.round(mins / 60)}h limit`;
    else if (mins < 10080) base = `${Math.round(mins / 1440)}d limit`;
    else base = "Weekly limit";
  }
  const human = humanizeCodexLabel(base);
  return prefix ? `${prefix} ${human}` : human;
}

export function mergeUsageFromAcp(
  prev: SessionUsageState | undefined,
  data: unknown,
  now = new Date()
): SessionUsageState | null {
  const extracted = extractUsageFromAcpData(data);
  if (!extracted) return null;
  const base = prev ?? emptySessionUsage();
  const windows = { ...base.windows };
  for (const w of extracted.rateWindows) {
    windows[w.id] = w;
  }
  return {
    ...base,
    contextUsed: extracted.contextUsed ?? base.contextUsed,
    contextUsedSource: extracted.contextUsed != null ? "usage" : base.contextUsedSource,
    contextSize: extracted.contextSize ?? base.contextSize,
    contextSizeSource:
      extracted.contextSize != null ? "usage" : base.contextSizeSource,
    costAmount: extracted.costAmount ?? base.costAmount,
    costCurrency: extracted.costCurrency ?? base.costCurrency,
    windows,
    refreshedAt: now.toISOString(),
    source: setSource(base.source, "acp usage_update"),
  };
}

/** ISO-8601 duration (`PT5H`, `P7D`, `PT90M`) → minutes; null when unreadable. */
function isoDurationMinutes(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const m = /^P(?!$)(?:(\d+(?:\.\d+)?)D)?(?:T(?!$)(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:([\d.]+)S)?)?$/i.exec(
    text.trim(),
  );
  if (!m) return null;
  const days = m[1] ? Number(m[1]) : 0;
  const hours = m[2] ? Number(m[2]) : 0;
  const mins = m[3] ? Number(m[3]) : 0;
  const total = days * 1440 + hours * 60 + mins;
  return total > 0 ? total : null;
}

/**
 * ACP `quota/status_update`（codex-acp 2.16+，2026-12-17 接线）：agent 把自家
 * 订阅表推成 `pools[].meters[]`——`window`（ISO-8601：`PT5H`/`P7D`）、
 * `usedPercent`、`resetsAt`、池级 `state`。这是 `usage_update._meta.codex.
 * rateLimits` 的后继通道（2.16 起旧通道不再发送）；不接它，右栏的原生
 * codex 行就永远不刷新，面板完全依赖引擎 90s 轮询。Credits 池的 meter 带
 * 的是张数不是百分比——只有 `usedPercent` 的 meter 才出行。
 */
export function parseAcpQuotaStatusUpdate(data: unknown): UsageWindow[] {
  const root = asRecord(data);
  if (!root) return [];
  const params = asRecord(root.params) ?? root;
  const pools = Array.isArray(params.pools) ? params.pools : [];
  const byId = new Map<string, UsageWindow>();
  for (const pool of pools) {
    const poolRec = asRecord(pool);
    if (!poolRec || !Array.isArray(poolRec.meters)) continue;
    const poolState =
      typeof poolRec.state === "string" && poolRec.state && poolRec.state !== "available"
        ? poolRec.state.replace(/_/g, " ")
        : null;
    for (const entry of poolRec.meters) {
      const meter = asRecord(entry);
      if (!meter) continue;
      const usedPercent = normalizeUtilizationPercent(
        asNumber(meter.usedPercent ?? meter.used_percent),
      );
      if (usedPercent == null) continue;
      const mins = isoDurationMinutes(meter.window ?? meter.duration);
      if (mins == null) continue;
      // codexWindowId reads the raw `5h limit` shape; the humanized label
      // ("5-hour limit") would fall through to its fallback branch.
      const rawBase =
        mins < 60
          ? `${Math.round(mins)}m limit`
          : mins < 1440
            ? `${Math.round(mins / 60)}h limit`
            : mins < 10080
              ? `${Math.round(mins / 1440)}d limit`
              : "Weekly limit";
      const id = codexWindowId(rawBase);
      const label = codexDurationLabel(mins);
      const reset = formatResetHint(meter.resetsAt ?? meter.resets_at);
      const left = Math.max(0, Math.round((100 - usedPercent) * 10) / 10);
      const detail = [`${left}% left`, reset, poolState].filter(Boolean).join(" · ");
      byId.set(id, {
        id,
        label,
        percentage: usedPercent,
        detail,
        kind: "rate_limit",
      });
    }
  }
  return [...byId.values()];
}

/** Merge a `quota/status_update` notification into the session's native rows. */
export function mergeAcpQuotaStatus(
  prev: SessionUsageState | undefined,
  data: unknown,
  now = new Date()
): SessionUsageState | null {
  const windows = parseAcpQuotaStatusUpdate(data);
  if (windows.length === 0) return null;
  const base = prev ?? emptySessionUsage();
  const next = { ...base.windows };
  for (const w of windows) next[w.id] = w;
  return {
    ...base,
    windows: next,
    refreshedAt: now.toISOString(),
    source: setSource(base.source, "quota/status_update"),
  };
}

/**
 * Pull the end-of-turn token split out of a `session/prompt` response.
 *
 * This is the only usage Grok ever reports — it sends no `usage_update` at all
 * (verified against `grok agent stdio` 0.2.104). The other three agents fill in
 * the same field, so this also adds the input/output/cached split they omit
 * from `usage_update`.
 *
 * Shapes seen in the wild:
 * - ACP `PromptResponse.usage`: `{ inputTokens, outputTokens, totalTokens, … }`
 * - Grok:  `_meta.{ totalTokens, inputTokens, outputTokens, cachedReadTokens }`
 *   Grok *also* nests a session-lifetime snapshot at `_meta.usage` (`numTurns`,
 *   `modelCalls`, `modelUsage`) — that is the whole dialog, not this turn.
 *   Prefer the sibling per-turn fields and skip the lifetime object.
 * - Grok `response_completed` (per call, via `_x.ai/session_notification`):
 *   `{ input_tokens, output_tokens, cache_read_input_tokens, reasoning_tokens }`
 *   — prefer `parseGrokCallUsage` + the per-turn accumulator for this one.
 * - Codex: `_meta.quota.token_count.{ …, cachedInputTokens, reasoningOutputTokens }`
 */
export function extractTurnTokens(data: unknown): TurnTokens | null {
  const root = asRecord(data);
  if (!root) return null;

  // Unwrap common envelopes:
  // - JSON-RPC response: { result: { _meta / usage } }
  // - ACP notification:  { method, params: { update: { usage } } }  (Grok)
  // - Bare result / update object
  let result = asRecord(root.result) ?? root;
  if (typeof root.method === "string") {
    const params = asRecord(root.params) ?? root;
    const update = asRecord(params.update) ?? params;
    // Only turn_completed (and prompt results) carry usage. Ignore model_changed etc.
    const kind =
      (typeof update.sessionUpdate === "string" && update.sessionUpdate) ||
      (typeof params.sessionUpdate === "string" && params.sessionUpdate) ||
      "";
    if (kind && kind !== "turn_completed" && !asRecord(update.usage) && !asRecord(params.usage)) {
      return null;
    }
    result = update;
  }

  const meta = asRecord(result._meta);
  // Per-turn fields before nested `_meta.usage`. Grok 0.2+ puts this turn's
  // counts on `_meta` itself and the session running total on `_meta.usage`
  // (`numTurns`/`modelCalls`). Picking the nested object first stamped every
  // Reply with the whole-dialog total, and the usage panel summed those.
  // Read each object as a whole — never mix input from one snapshot with
  // cached from another.
  const candidates = [
    asRecord(result.usage),
    meta,
    asRecord(asRecord(meta?.quota)?.token_count),
    asRecord(asRecord(meta?.quota)?.tokenCount),
    asRecord(meta?.usage),
    result,
  ].filter((source): source is Record<string, unknown> => Boolean(source));

  let chosen: TurnTokens | null = null;
  const extras: TurnTokens[] = [];
  for (const source of candidates) {
    if (isLifetimeUsage(source)) continue;
    const parsed = tokensFromObject(source);
    if (parsed.input == null && parsed.output == null && parsed.total == null) {
      extras.push(parsed);
      continue;
    }
    if (!chosen) chosen = parsed;
    else extras.push(parsed);
  }
  if (!chosen) return null;
  const cached = chosen.cached ?? firstExtra(extras, "cached");
  const cacheCreation = chosen.cacheCreation ?? firstExtra(extras, "cacheCreation");
  const reasoning = chosen.reasoning ?? firstExtra(extras, "reasoning");
  const input = netFreshInput(
    chosen.input,
    cached,
    cacheCreation,
    chosen.output,
    chosen.total
  );
  return {
    input,
    output: chosen.output,
    cached,
    cacheCreation,
    reasoning,
    total: chosen.total,
  };
}

function tokensFromObject(source: Record<string, unknown>): TurnTokens {
  const pick = (...keys: string[]): number | null => {
    for (const key of keys) {
      const n = asNumber(source[key]);
      if (n != null) return n;
    }
    return null;
  };
  return {
    input: pick("inputTokens", "input_tokens"),
    output: pick("outputTokens", "output_tokens"),
    cached: pick(
      "cachedReadTokens",
      "cached_read_tokens",
      "cachedInputTokens",
      "cached_input_tokens",
      "cacheReadInputTokens",
      "cache_read_input_tokens"
    ),
    cacheCreation: pick(
      "cachedWriteTokens",
      "cached_write_tokens",
      "cacheCreationInputTokens",
      "cache_creation_input_tokens",
      "cacheCreationTokens",
      "cache_creation_tokens"
    ),
    reasoning: pick(
      "thoughtTokens",
      "thought_tokens",
      "reasoningOutputTokens",
      "reasoning_output_tokens",
      "reasoningTokens",
      "reasoning_tokens"
    ),
    total: pick("totalTokens", "total_tokens"),
  };
}

function firstExtra(
  extras: readonly TurnTokens[],
  key: "cached" | "cacheCreation" | "reasoning"
): number | null {
  for (const extra of extras) {
    if (extra[key] != null) return extra[key];
  }
  return null;
}

/**
 * Grok (and a few others) report `inputTokens` as the billed prompt — cache
 * already inside — while Claude / OpenCode / Codex report fresh input and a
 * separate cache bucket. `total ≈ input + output` is the tell: cache is not
 * an extra addend, so subtract it to keep `input` fresh-only (four-bucket
 * split, same as `parseGrokCallUsage`).
 */
function netFreshInput(
  input: number | null,
  cached: number | null,
  cacheCreation: number | null,
  output: number | null,
  total: number | null
): number | null {
  if (input == null) return null;
  const cache = (cached ?? 0) + (cacheCreation ?? 0);
  // Fresh-input agents report cache as an extra bucket (often >> input).
  // Billed-including-cache agents (Grok `_meta`) keep cache inside `input`.
  if (cache <= 0 || cache > input) return input;
  if (total == null || output == null) return input;
  if (Math.abs(total - (input + output)) > 1) return input;
  return Math.max(0, input - cache);
}

/**
 * Tokens that actually streamed this turn — billed `output`, plus `reasoning`
 * when the agent reports thinking as its own bucket (OpenCode `thoughtTokens`
 * sits next to output; Claude/Grok fold thinking into output). Pair this with
 * decode time for tok/s so a think-heavy turn is not a handful of reply
 * tokens over a long generation window.
 */
export function generatedOutputTokens(tokens: TurnTokens): number {
  const output = tokens.output ?? 0;
  const reasoning = tokens.reasoning ?? 0;
  if (!(output > 0 || reasoning > 0)) return 0;
  if (reasoning <= 0) return output;
  const billedPrompt = (tokens.input ?? 0) + (tokens.cached ?? 0) + (tokens.cacheCreation ?? 0);
  if (tokens.total != null && Math.abs(tokens.total - (billedPrompt + output + reasoning)) <= 1) {
    return output + reasoning;
  }
  return output;
}

/** Session-lifetime snapshot, not this turn — Grok `_meta.usage` / `turn_completed.usage`. */
function isLifetimeUsage(source: Record<string, unknown>): boolean {
  if ((asNumber(source.numTurns) ?? 0) > 1) return true;
  // `modelUsage` + many `modelCalls` is the dialog-level breakdown Grok nests
  // next to the per-turn sibling fields. A single turn's usage has neither.
  if (asRecord(source.modelUsage) && (asNumber(source.modelCalls) ?? 0) > 1) return true;
  return false;
}

/**
 * Grok `turn_completed.usage.costUsdTicks` → USD (1 tick = 1e-10 USD, the invoice
 * denominator). Session-lifetime snapshot — the caller records the delta between
 * turns. Accepts both the notification envelope and a bare turn result.
 */
export function extractTurnCostUsd(data: unknown): number | null {
  const root = asRecord(data);
  if (!root) return null;
  let usage: Record<string, unknown> | null = null;
  if (typeof root.method === "string") {
    const params = asRecord(root.params);
    const update = asRecord(params?.update);
    usage = asRecord(update?.usage) ?? asRecord(params?.usage);
  } else {
    const update = asRecord(root.update);
    usage = asRecord(update?.usage) ?? asRecord(root.usage);
  }
  if (!usage) return null;
  const ticks = asNumber(usage.costUsdTicks);
  if (ticks == null || ticks <= 0) return null;
  return ticks * 1e-10;
}

/**
 * Merge a turn result into usage state.
 *
 * `contextUsed` is only *seeded* here, never overwritten: `usage_update` is the
 * authoritative context figure for agents that send it, and a turn total is not
 * the same number as tokens-in-context once history is compacted.
 */
export function mergeUsageFromPromptResult(
  prev: SessionUsageState | undefined,
  data: unknown,
  now = new Date()
): SessionUsageState | null {
  const tokens = extractTurnTokens(data);
  if (!tokens) return null;
  const base = prev ?? emptySessionUsage();
  const label = "acp prompt result";
  return {
    ...base,
    turnTokens: tokens,
    contextUsed: base.contextUsed ?? tokens.total ?? tokens.input,
    contextUsedSource: base.contextUsed == null && (tokens.total ?? tokens.input) != null
      ? "turn" : base.contextUsedSource,
    refreshedAt: now.toISOString(),
    source: setSource(base.source, label),
  };
}

/**
 * Apply the context ceiling the agent advertises for a model.
 *
 * Agents that never send `usage_update` (Grok) still publish one ceiling per
 * model in the session/new catalog, and the catalog mixes windows (32K…1M) —
 * so this has to follow the model the session is on. A live `usage_update`
 * size always wins: it is the agent measuring its own window.
 */
export function applyModelContextSize(
  prev: SessionUsageState | undefined,
  size: number | null | undefined
): SessionUsageState | null {
  if (prev?.contextSizeSource === "usage") return null;
  if (size == null || !Number.isSafeInteger(size) || size <= 0) {
    // A selected model can be missing from an otherwise valid catalog.
    return prev?.contextSizeSource === "model"
      ? { ...prev, contextSize: null, contextSizeSource: null } : null;
  }
  const base = prev ?? emptySessionUsage();
  if (base.contextSize === size) return null;
  return { ...base, contextSize: size, contextSizeSource: "model" };
}

export function mergeUsageFromText(
  prev: SessionUsageState | undefined,
  text: string,
  now = new Date()
): SessionUsageState | null {
  // Codex /status, Claude /usage and Grok /usage-style text all land here.
  const rateWindows = [
    ...parseCodexStatusRateLimits(text),
    ...parseClaudeUsageText(text),
    ...parseAntigravityUsageText(text),
    ...parseGrokCostText(text),
  ];
  if (rateWindows.length === 0) return null;
  const base = prev ?? emptySessionUsage();
  const windows = { ...base.windows };
  for (const w of rateWindows) windows[w.id] = w;
  return {
    ...base,
    windows,
    refreshedAt: now.toISOString(),
    source: setSource(base.source, "agent text"),
  };
}

/**
 * Parse Grok TUI `/usage` (or `/cost`) text if it ever shows up in chat, e.g.
 * `Weekly limit: 5%` / `Next reset: August 1, 01:12`.
 */
export function parseGrokCostText(text: string): UsageWindow[] {
  if (!text) return [];
  const out: UsageWindow[] = [];
  const weekly = text.match(/Weekly\s+limit\s*:\s*(\d+(?:\.\d+)?)\s*%/i);
  if (weekly) {
    const pct = Number(weekly[1]);
    if (Number.isFinite(pct)) {
      const resetLine = text.match(/Next\s+reset\s*:\s*([^\n]+)/i);
      out.push({
        id: "weekly",
        label: "Weekly limit",
        percentage: Math.max(0, Math.min(100, pct)),
        detail: resetLine ? `resets ${resetLine[1]!.trim()}` : null,
        kind: "rate_limit",
      });
    }
  }
  const monthly = text.match(/Monthly\s+limit\s*:\s*(\d+(?:\.\d+)?)\s*%/i);
  if (monthly) {
    const pct = Number(monthly[1]);
    if (Number.isFinite(pct)) {
      out.push({
        id: "monthly",
        label: "Monthly limit",
        percentage: Math.max(0, Math.min(100, pct)),
        detail: null,
        kind: "rate_limit",
      });
    }
  }
  return out;
}

/**
 * Parse Grok ACP `_x.ai/billing` (what the TUI `/usage` panel actually loads).
 *
 * Live shape (grok 0.2.104):
 * ```
 * { config: { creditUsagePercent: 6,
 *             currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start, end },
 *             billingPeriodEnd: "…" },
 *   subscription_tier: "SuperGrok" }
 * ```
 */
export function parseGrokBilling(data: unknown): {
  windows: UsageWindow[];
  tier: string | null;
} | null {
  const root = asRecord(data);
  if (!root) return null;
  const config = asRecord(root.config) ?? root;
  const pct = asNumber(config.creditUsagePercent);
  if (pct == null) return null;

  const period = asRecord(config.currentPeriod);
  const periodType =
    (typeof period?.type === "string" && period.type) ||
    (typeof config.periodType === "string" && config.periodType) ||
    "";
  const isMonthly = /monthly/i.test(periodType);
  const id = isMonthly ? "monthly" : "weekly";
  const label = isMonthly ? "Monthly limit" : "Weekly limit";

  const end =
    period?.end ??
    config.billingPeriodEnd ??
    config.billing_period_end ??
    null;
  const reset = formatResetHint(end);
  // Prefer a wall-clock reset when we have a real date (matches TUI "Next reset").
  let detail = reset;
  if (typeof end === "string" || typeof end === "number") {
    const ms =
      typeof end === "number"
        ? end < 1e12
          ? end * 1000
          : end
        : Date.parse(end);
    if (!Number.isNaN(ms)) {
      try {
        detail = `resets ${new Date(ms).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })}`;
      } catch {
        /* keep relative */
      }
    }
  }

  const tier =
    (typeof root.subscription_tier === "string" && root.subscription_tier) ||
    (typeof root.subscriptionTier === "string" && root.subscriptionTier) ||
    null;

  // creditUsagePercent is already 0–100. Live `_x.ai/billing` sends `1.0` for
  // 1% used (and `6` ≈ TUI "Weekly limit: 5%"). Treating `(0, 1]` as a 0–1
  // fraction mapped a real 1% week onto a full 100% bar.
  const percentage = Math.max(0, Math.min(100, Math.round(pct * 10) / 10));

  return {
    windows: [
      {
        id,
        label,
        percentage,
        detail,
        kind: "rate_limit",
      },
    ],
    tier,
  };
}

/** Merge a live `_x.ai/billing` probe into session usage state. */
export function mergeGrokBilling(
  prev: SessionUsageState | undefined,
  data: unknown,
  now = new Date()
): SessionUsageState | null {
  const parsed = parseGrokBilling(data);
  if (!parsed || parsed.windows.length === 0) return null;
  const base = prev ?? emptySessionUsage();
  const windows = { ...base.windows };
  for (const w of parsed.windows) windows[w.id] = w;
  const label = parsed.tier ? `grok billing · ${parsed.tier}` : "grok billing";
  return {
    ...base,
    windows,
    refreshedAt: now.toISOString(),
    source: setSource(base.source, label),
  };
}

function formatClock(iso: string | null): string {
  if (!iso) return "Not connected";
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

/** Build the right-panel snapshot for the active agent/session. */
export function buildUsageSnapshot(args: {
  agentId: string;
  agentLabel: string;
  state: SessionUsageState | undefined;
  connected: boolean;
  /** Whole-dialog totals derived from the dialog's events (live or restored). */
  cumulative?: CumulativeTokens | null;
  /** Engine subscription quotas (merged rows; the agent's own family is skipped). */
  engineQuota?: EngineQuotaEntry[] | null;
  /** 引擎配额快照时间戳（ms）；引擎停着时行保留、面板标注离线。 */
  engineQuotaFetchedAt?: number | null;
  /** 引擎当前是否 Running。 */
  engineOnline?: boolean;
  /** 上一次 engine_quota 是退回的旧快照（两侧取数都失败）。 */
  engineQuotaStale?: boolean;
  engineQuotaIssue?: UsageSnapshot["engineQuotaIssue"];
  /** Global account/provider quotas shared across every conversation. */
  globalQuota?: GlobalQuotaState | null;
}): UsageSnapshot {
  const { agentId, agentLabel, state, connected, globalQuota } = args;
  const windows: UsageWindow[] = [];
  const isOpenCode = agentId === "opencode";
  const engineEntries = args.engineQuota ?? [];
  const engineFresh =
    (args.engineOnline ?? true) &&
    !(args.engineQuotaStale ?? false) &&
    typeof args.engineQuotaFetchedAt === "number" &&
    args.engineQuotaFetchedAt > 0;

  // Context window (session-level, standard ACP)
  const used = state?.contextUsed ?? null;
  const size = state?.contextSize ?? null;
  let contextPct: number | null = null;
  let contextDetail: string | null = null;
  if (used != null && size != null && size > 0) {
    contextPct = Math.max(0, Math.min(100, Math.round((used / size) * 1000) / 10));
    contextDetail = `${formatTokenCount(used)} / ${formatTokenCount(size)} tokens`;
  } else if (used != null) {
    contextDetail = `${formatTokenCount(used)} tokens used`;
  }
  windows.push({
    id: "context",
    label: "Context window",
    percentage: contextPct,
    detail: contextDetail,
    kind: "context",
  });

  // Cost (optional)
  if (state?.costAmount != null) {
    windows.push({
      id: "cost",
      label: "Session cost",
      percentage: null,
      detail: formatCost(state.costAmount, state.costCurrency ?? "USD"),
      kind: "cost",
    });
  }

  // Session total / Last turn are not rendered. Token splits remain on
  // in-memory state / the transcript (`turnStats`) for other consumers.

  // Provider balance (global when globalQuota is wired, else session-local).
  const rawProviderRows = Object.values(
    globalQuota ? globalQuota.providerWindows : (state?.providerWindows ?? {}),
  );
  // When an engine entry already carries live rows for the same provider and is
  // newer than the OpenCode provider probe, let the engine row own it so dials
  // never duplicate or regress.
  const engineProviderSlugs = new Set(
    engineEntries
      .filter((e) => e.windows.length > 0 || Boolean(e.balance))
      .map((e) => e.provider.toLowerCase()),
  );
  const providerRows = globalQuota
    ? rawProviderRows.filter((row) => {
        // Stored rows carry their provider slug since 2026-12-17; the old
        // label-prefix heuristic never matched anything (probe labels are bare
        // "5-hour limit" / "API key" texts), so stale rows survived forever.
        const prefix =
          row.providerSlug?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") ||
          row.label.split(" · ")[0]?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") ||
          "";
        if (!prefix || !engineProviderSlugs.has(prefix)) return true;
        return !engineFresh || (globalQuota.providerUpdatedAt ?? 0) >= args.engineQuotaFetchedAt!;
      })
    : rawProviderRows;
  if (providerRows.length > 0) {
    windows.push(...providerRows);
  } else if (isOpenCode && engineEntries.length === 0) {
    windows.push({
      id: "provider-balance",
      label: "Provider balance",
      percentage: null,
      detail: connected
        ? "Refresh to query the active model’s provider API"
        : "Start OpenCode, then refresh",
      kind: "provider",
    });
  }

  // Build per-family native windows from the global store (or session state in
  // legacy callers). Every conversation compares native vs engine timestamps
  // with the exact same rule, so every dial shows the exact same number no
  // matter which conversation is focused.
  const ownFamily = ENGINE_OWN_FAMILY[agentId] ?? agentId;
  const engineSlotsByProvider = new Map<string, Set<string>>();
  for (const entry of engineEntries) {
    const slots = engineSlotsByProvider.get(entry.provider) ?? new Set<string>();
    for (const w of entry.windows) {
      if (w.used == null && w.remaining == null && w.resetsAt == null) continue;
      slots.add(quotaSlotKey(w.name));
    }
    engineSlotsByProvider.set(entry.provider, slots);
  }

  let rateWindows: UsageWindow[] = [];
  const globalOtherNativeRows: UsageWindow[] = [];
  let globalCoverage: Map<string, FamilyNativeCoverage> | undefined;

  if (globalQuota) {
    globalCoverage = new Map<string, FamilyNativeCoverage>();
    for (const [family, entry] of Object.entries(globalQuota.byFamily)) {
      const famWindows = Object.values(entry.windows).filter(
        (w) => w.kind === "rate_limit" || w.kind == null,
      );
      if (famWindows.length === 0) continue;
      const engineSlots = engineSlotsByProvider.get(family);
      const engineHasLiveRows = engineFresh && (engineSlots?.size ?? 0) > 0;
      const nativeWinsEngine = !engineHasLiveRows || entry.updatedAt >= args.engineQuotaFetchedAt!;
      const winning = nativeWinsEngine
        ? famWindows
        : famWindows.filter((w) => {
            if (family === "antigravity") return false;
            return !engineSlots?.has(quotaSlotKey(w.id));
          });
      if (winning.length === 0) continue;
      globalCoverage.set(family, {
        hasRows: true,
        slots: new Set(winning.filter((w) => w.percentage != null).map((w) => quotaSlotKey(w.id))),
      });
      if (family === ownFamily) {
        rateWindows = winning;
      } else {
        for (const w of winning) {
          const period = usagePeriod(w, entry.label);
          globalOtherNativeRows.push({
            ...w,
            id: `global:${family}:${w.id}`,
            label: period.startsWith(`${entry.label} · `) ? period : `${entry.label} · ${period}`,
            kind: "provider",
          });
        }
      }
    }
  } else {
    rateWindows = Object.values(state?.windows ?? {}).filter(
      (w) => w.kind === "rate_limit" || w.kind == null
    );
  }

  const isGrok = agentId === "grok-build" || agentId === "grok";
  const isAntigravity = agentId === "antigravity" || agentId === "antigravity-acp";
  const wantsPlanLimits =
    agentId === "codex" ||
    agentId === "claude-code" ||
    agentId === "claude" ||
    isAntigravity ||
    isGrok;
  const byId = new Map(rateWindows.map((w) => [w.id, w]));
  // Don't duplicate ids already shown from provider probe (Go 5h/weekly).
  for (const row of providerRows) {
    byId.delete(row.id);
  }

  // Plan limits are shown only when the agent actually reported them. ACP has no
  // rate-limit field at all, so a permanent "5-hour limit — N/A" pair was two
  // dead rows that made a working Usage panel read as broken; the absence is
  // explained once in `note` instead.
  // Grok: weekly comes from `_x.ai/billing` (TUI /usage), not Claude meta.
  if (wantsPlanLimits) {
    const slots = isGrok
      ? (["weekly", "monthly"] as const)
      : (["five-hour", "weekly"] as const);
    for (const slot of slots) {
      if (providerRows.some((r) => r.id === slot)) continue;
      const row = byId.get(slot);
      if (!row) continue;
      windows.push(row);
      byId.delete(slot);
    }
  }

  if (byId.size > 0) {
    const extras = [...byId.values()];
    const order = (id: string) => {
      if (id === "five-hour" || id === "5h") return 0;
      if (id === "weekly") return 1;
      if (id.startsWith("weekly")) return 2;
      return 10;
    };
    extras.sort((a, b) => order(a.id) - order(b.id) || a.label.localeCompare(b.label));
    windows.push(...extras);
  }

  if (globalOtherNativeRows.length > 0) {
    windows.push(...globalOtherNativeRows);
  }

  // 订阅配额（引擎 · 网关 `/v1/magpie/quotas`）：跨 agent 可见的订阅窗口
  // 合并进同一面板；原生探针比引擎更新的槽位由原生赢，其余由引擎行提供。
  const engineWindows = engineQuotaRows(engineEntries, agentId, rateWindows, globalCoverage);
  windows.push(...engineWindows);

  // Honest empty-state labels: never imply a live % when we only know plan ceilings.
  for (const w of windows) {
    if (w.percentage == null && !w.detail) {
      if (w.kind === "context") {
        // Say what to *do*. Every ACP agent reports context only once a turn has
        // produced tokens, so before the first message there is nothing to wait
        // for — the old "Waiting for usage_update" read as a malfunction.
        w.detail = connected ? "Send a message to fill this in" : "Not connected";
      } else if (w.kind === "rate_limit") {
        w.detail = "No live remaining % from agent";
      } else if (w.kind === "provider") {
        w.detail = "Unavailable via public API";
      }
    }
  }

  /**
   * Did the agent ever actually report anything? `refreshedAt` alone is not
   * evidence: a manual refresh stamps it even when the probe returned nothing,
   * which used to replace the "send a message" hint with a bare
   * "Source: manual refresh".
   */
  const hasUsageData =
    engineWindows.length > 0 ||
    globalOtherNativeRows.length > 0 ||
    providerRows.length > 0 ||
    rateWindows.length > 0 ||
    (state != null &&
      (state.contextUsed != null ||
        state.turnTokens != null ||
        state.costAmount != null ||
        Object.keys(state.windows).length > 0 ||
        Object.keys(state.providerWindows).length > 0));

  // Footer: one short line. Never dump source chains or multi-sentence help.
  const providerError = globalQuota ? globalQuota.providerError : state?.providerError;
  const providerModel = globalQuota ? globalQuota.providerModel : state?.providerModel;
  let note: string | null = null;
  if (providerError) {
    note = `Refresh failed: ${providerError}`;
  } else if (providerModel) {
    note = providerModel;
  } else if (!connected) {
    note = "Not connected";
  } else if (!hasUsageData) {
    note = "Send a message to fill in context";
  }

  return {
    agentId,
    // Keep header short: agent name only (provider was duplicating the footer).
    agentLabel,
    windows,
    refreshedAt: formatClock((globalQuota?.refreshedAt ?? state?.refreshedAt) ?? null),
    note,
    cost:
      state?.costAmount != null
        ? { amount: state.costAmount, currency: state.costCurrency ?? "USD" }
        : null,
    engineQuotaFetchedAt: args.engineQuotaFetchedAt ?? null,
    engineOnline: args.engineOnline ?? true,
    engineQuotaStale: args.engineQuotaStale ?? false,
    engineQuotaIssue: args.engineQuotaIssue,
  };
}
