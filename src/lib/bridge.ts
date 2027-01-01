import { t } from "./i18n";
import {
  bridgeListModels,
  type BridgeModel,
  type BridgeModelSource,
  type BridgeModelsResult,
} from "./api";

/**
 * Cross-use (跨用) model catalog cache for the Composer picker.
 *
 * The list comes from Marionette-side credentials, not from the agent's ACP
 * advertisement, so it does not need to be re-fetched per dialog switch. A
 * module-level per-agent cache keeps the picker cheap; the credentials page
 * calls {@link invalidateBridgeModels} after a key changes so the next mount
 * sees fresh data. Stale data in an already-open dialog is accepted (M1).
 */

type CacheEntry = {
  models: BridgeModel[];
  sources: BridgeModelSource[] | null;
  note: string | null;
  savedAt: number;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<BridgeModelsResult>>();
/** 上次返回给调用方的结果对象（等价刷新时复用引用，防 state 换新闪变）。 */
const lastResults = new Map<string, BridgeModelsResult>();

function sameCatalog(a: CacheEntry | undefined, b: BridgeModelsResult): boolean {
  if (!a) return false;
  if (a.note !== (b.note ?? null)) return false;
  return (
    JSON.stringify(a.models) === JSON.stringify(b.models) &&
    JSON.stringify(a.sources ?? null) === JSON.stringify(b.sources ?? null)
  );
}

/**
 * Mounted pickers subscribe here so an invalidation reaches open dialogs.
 *
 * Without this the catalog was only ever fetched on mount: a menu opened
 * while the engine slept kept rendering its "模型共享未运行" note (and no
 * 共享 sections) after the gateway woke, until the user switched sessions
 * (2026-10-23 user report — DSH looked like the odd one out because the
 * engine-only sources empty out completely while key/reference agents still
 * show their own groups).
 */
const listeners = new Set<() => void>();

/** Notified after the cache is dropped — re-fetch to pick up the new state. */
export function subscribeBridgeModels(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Non-interactive menus never start the engine to populate suggestions. */
export function peekBridgeModels(agentId: string): BridgeModelsResult | null {
  return lastResults.get(agentId) ?? null;
}

export function bridgeCatalogTime(agentId: string): number | null {
  return cache.get(agentId)?.savedAt ?? null;
}

/** Bound the read before its cache write, so late IPC results cannot commit. */
export async function withModelReadDeadline<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(t("composer.catalogTimeout"))), 8000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Cross-use catalog for one agent (cached after the first call). */
export function getBridgeModels(agentId: string): Promise<BridgeModelsResult> {
  const hit = cache.get(agentId);
  const previous = lastResults.get(agentId);
  if (hit && previous && Date.now() - hit.savedAt < 15_000) return Promise.resolve(previous);
  const active = inFlight.get(agentId);
  if (active) return active;

  // Credentials can change while the backend is still enumerating the old
  // account. Even callers waiting on that read must see the new catalogue.
  const request: Promise<BridgeModelsResult> = withModelReadDeadline(bridgeListModels(agentId)).then(result => {
    if (inFlight.get(agentId) !== request) return getBridgeModels(agentId);
    if (hit && previous && sameCatalog(hit, result)) {
      hit.savedAt = Date.now();
      return previous;
    }
    const stable = { models: result.models, sources: result.sources, note: result.note };
    cache.set(agentId, { ...stable, sources: stable.sources ?? null, savedAt: Date.now() });
    lastResults.set(agentId, stable);
    return stable;
  }, error => {
    if (inFlight.get(agentId) !== request) return getBridgeModels(agentId);
    throw error;
  }).finally(() => {
    if (inFlight.get(agentId) === request) inFlight.delete(agentId);
  });
  inFlight.set(agentId, request);
  return request;
}

/** Drop cached catalogs (all agents, or one) — called after credential changes. */
export function invalidateBridgeModels(agentId?: string): void {
  if (agentId) { cache.delete(agentId); lastResults.delete(agentId); inFlight.delete(agentId); }
  else { cache.clear(); lastResults.clear(); inFlight.clear(); }
  for (const listener of [...listeners]) listener();
}

/**
 * Backend preset catalog for manual key entry. Fixed set (M1) — the Rust side
 * owns the endpoint mapping, this only feeds the settings dropdown.
 */
export const BRIDGE_PRESETS = [
  { id: "deepseek", label: "DeepSeek" },
  { id: "opencode-go", label: "OpenCode Go" },
  { id: "glm", label: "GLM" },
  { id: "kimi", label: "Kimi" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "xai", label: "xAI" },
] as const;

/** Human label for a preset id (falls back to the raw id). */
export function bridgePresetLabel(preset: string): string {
  return BRIDGE_PRESETS.find((p) => p.id === preset)?.label ?? preset;
}

/**
 * Short provider labels for engine (`provider/model`) ids — used to split the
 * engine source into per-provider menu groups.
 * Subscription families read as subscriptions; unmapped prefixes show raw.
 */
const engineProviderLabels = (): Record<string, string> => ({
  grok: t("bridge.grokSubscription"),
  codex: "ChatGPT",
  claude: t("bridge.claudeSubscription"),
  gemini: t("bridge.geminiSubscription"),
  copilot: "Copilot",
  "opencode-go": "OpenCode Go",
  deepseek: "DeepSeek",
  glm: "GLM",
  zhipu: "GLM",
  moonshot: "Kimi",
  kimi: "Kimi",
  openrouter: "OpenRouter",
  xai: "xAI",
});

/** Friendly label for an engine provider prefix (falls back to the raw id). */
export function engineProviderLabel(provider: string): string {
  return engineProviderLabels()[provider] ?? provider;
}

/**
 * Group descriptors the picker builds its cross-use groups from.
 *
 * Newer backends send one source per usable credential entry (key-plan and
 * scanned references alike), so a group survives even when its model list is
 * empty — those sources are custom-id-only (e.g. openrouter). Older backends
 * do not send `sources`; derive one per preset from the models themselves,
 * which matches the pre-sources grouping exactly.
 */
export function resolveBridgeSources(result: BridgeModelsResult): BridgeModelSource[] {
  if (result.sources && result.sources.length > 0) return result.sources;
  const byPreset = new Map<string, BridgeModelSource>();
  for (const m of result.models) {
    if (!byPreset.has(m.preset)) {
      byPreset.set(m.preset, {
        entryId: m.entryId,
        preset: m.preset,
        label: bridgePresetLabel(m.preset),
        fromScan: false,
      });
    }
  }
  return [...byPreset.values()];
}

/**
 * Preset id for one source entry — sources first, then any catalog model of
 * the same entry. Used to label custom model ids the catalog cannot resolve
 * (restore path + inline custom-model confirm); "" when nothing matches.
 */
export function bridgePresetFor(result: BridgeModelsResult, entryId: string): string {
  const source = result.sources?.find((s) => s.entryId === entryId);
  if (source) return source.preset;
  return result.models.find((m) => m.entryId === entryId)?.preset ?? "";
}
