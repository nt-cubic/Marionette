import { normalizeAgentModeId } from "./acpSupplements";
import type { CapabilitySnapshot, SessionComposerPrefs } from "./types";

/**
 * Offline cache of ACP capability catalogs (models / modes / effort).
 *
 * Composer controls are a product surface: they must be on screen the moment a
 * dialog opens, not only after a handshake that can take ~10s. What an agent
 * lists is agent-scoped, while effort levels and speed tiers can differ on
 * every model. Keep both identities and treat each connection as a refresh
 * of that cache — never as the thing that creates the controls.
 *
 * HARD RULE stays intact: the cache key is the agent id, so a dialog can never
 * render another agent's models. Per-dialog selections still come from the
 * session prefs on disk (see `overlayPrefs`).
 */

const KEY_PREFIX = "marionette-caps:";
/** Bump when CapabilitySnapshot shape changes in a breaking way. */
const VERSION = 2;
/** Forget catalogs nobody has refreshed in a month (agent uninstalled / renamed). */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// The last model configured is often different from the handshake default.
// Keep small menus for recently visited models, never per-conversation
// choices, credentials, permissions or the live rejected-write latch.
const MAX_CONTROL_MENUS = 12;
type ModelControls = Pick<CapabilitySnapshot, "currentModel" | "effortOptions" |
  "effortConfigId" | "thinkingEffort" | "speedOptions"> & { savedAt: number };

type CacheEntry = {
  version: number;
  savedAt: number;
  snapshot: CapabilitySnapshot;
  controls?: ModelControls[];
  /** CLI `--version` when this catalog was written — used to detect agent updates. */
  agentVersion?: string | null;
};

function keyFor(agentId: string): string {
  return `${KEY_PREFIX}${agentId}`;
}

function readEntry(agentId: string): CacheEntry | null {
  if (!agentId) return null;
  try {
    const raw = window.localStorage.getItem(keyFor(agentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry;
    if (!parsed || parsed.version !== VERSION || !parsed.snapshot) return null;
    const { models, modes } = parsed.snapshot;
    if (![models, modes].every(options => options == null || (Array.isArray(options) &&
      options.every(m => m && typeof m.id === "string")))) return null;
    if (!Number.isFinite(parsed.savedAt) || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      window.localStorage.removeItem(keyFor(agentId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Fill in fields older snapshots (or event-bridge edge cases) may be missing. */
function normalize(snapshot: CapabilitySnapshot): CapabilitySnapshot {
  return {
    ...snapshot,
    // Connection outcomes can contain project-local names. Never cache across dialogs.
    omittedMcpServers: undefined,
    modes: snapshot.modes ?? [],
    models: snapshot.models ?? [],
    effortOptions: snapshot.effortOptions ?? [],
    thinkingEffort: snapshot.thinkingEffort ?? null,
    supportsCancel: snapshot.supportsCancel ?? true,
    currentMode: snapshot.currentMode ?? null,
    currentModel: snapshot.currentModel ?? null,
    currentEffort: snapshot.currentEffort ?? null,
    currentEffortId: snapshot.currentEffortId ?? null,
    modelConfigId: snapshot.modelConfigId ?? null,
    modeConfigId: snapshot.modeConfigId ?? null,
    effortConfigId: snapshot.effortConfigId ?? null,
    speedOptions: snapshot.speedOptions ?? [],
    // Not cached: the tier belongs to the model that advertised it, and the
    // agent reports the current one on every session/new. A cached `fast`
    // would paint a switch the live session may not have.
    currentSpeed: null,
    // Deliberately NOT cached: the latch is learned live from a rejected write
    // and self-heals on the next session/new (e.g. after a grok update lifts
    // the per-model effort gate). A cached rejection would keep the knob
    // hidden for a model that accepts writes again.
    effortRejectModels: [],
    permissionOptions: snapshot.permissionOptions ?? [],
    permissionConfigId: snapshot.permissionConfigId ?? null,
    permissionLabel: snapshot.permissionLabel ?? null,
    // Deliberately NOT cached. A model/mode chip painting a stale value costs a
    // flicker; a *permission* chip painting one is a claim about what the agent
    // may touch. `null` keeps the chip off screen until the live handshake says
    // which level this session is actually on — the safe direction.
    currentPermission: null,
  };
}

function recentControls(entry: CacheEntry | null): ModelControls[] {
  if (!entry || !Array.isArray(entry.controls)) return [];
  const cutoff = Date.now() - MAX_AGE_MS;
  return entry.controls.filter(row => row && Number.isFinite(row.savedAt) && row.savedAt >= cutoff &&
    (typeof row.currentModel === "string" || row.currentModel === null) &&
    [row.effortOptions, row.speedOptions ?? []].every(menu => Array.isArray(menu) &&
      menu.every(item => item && typeof item.id === "string" &&
        (item.label == null || typeof item.label === "string"))));
}

function effectiveControls(snapshot: CapabilitySnapshot, entry: CacheEntry, model: string | null): CapabilitySnapshot {
  // Older caches did not track ownership. They can still supply model names,
  // but a stale menu under another model's name is worse than waiting for ACP.
  const controls = recentControls(entry).find(item => item.currentModel === model);
  const options = controls?.effortOptions ?? [];
  const range = controls?.thinkingEffort;
  const numeric = range && [range.min, range.max, range.default].every(Number.isFinite) &&
    range.min <= range.default && range.default <= range.max ? range : null;
  const same = model === snapshot.currentModel;
  const level = same ? snapshot.currentEffort : null;
  return {
    ...snapshot,
    currentModel: model,
    effortConfigId: controls?.effortConfigId ?? null,
    effortOptions: options,
    thinkingEffort: numeric,
    speedOptions: controls?.speedOptions ?? [],
    currentEffortId: same && options.some(o => o.id === snapshot.currentEffortId) ? snapshot.currentEffortId : null,
    currentEffort: numeric && level != null && level >= numeric.min && level <= numeric.max ? level : null,
  };
}

/**
 * Store the catalog for this agent.
 *
 * `handshake` marks a snapshot that came straight from `session/new` — only
 * those carry the agent's own defaults, so a later `set_config` echo refreshes
 * the catalog without rewriting what "default" means for a fresh dialog.
 */
export function cacheAgentCapabilities(
  agentId: string,
  caps: CapabilitySnapshot | null | undefined,
  opts: { handshake: boolean; agentVersion?: string | null },
): void {
  if (!agentId || !caps) return;
  const next = normalize(caps);
  // An empty catalog is not worth remembering — it would only blank the chips.
  if (next.models.length === 0 && next.modes.length === 0) return;

  const previousEntry = readEntry(agentId);
  const updated = !!opts.agentVersion && !!previousEntry?.agentVersion &&
    opts.agentVersion.trim() !== previousEntry.agentVersion.trim();
  const previous = !updated ? previousEntry?.snapshot : null;
  const keepDefaults = !opts.handshake && previous != null;
  const snapshot: CapabilitySnapshot = keepDefaults
    ? {
        ...next,
        currentModel: previous.currentModel,
        currentMode: previous.currentMode,
        currentEffort: previous.currentEffort,
        currentEffortId: previous.currentEffortId,
      }
    : next;

  const agentVersion =
    opts.agentVersion !== undefined
      ? opts.agentVersion
      : previousEntry?.agentVersion ?? null;

  const savedAt = Date.now();
  const { currentModel, effortOptions, thinkingEffort, effortConfigId, speedOptions } = next;
  const recent = updated ? [] : recentControls(previousEntry).filter(m => m.currentModel !== currentModel);
  const controls = [{ currentModel, effortOptions, thinkingEffort, effortConfigId, speedOptions, savedAt },
    ...recent].slice(0, MAX_CONTROL_MENUS);
  const entry: CacheEntry = {
    version: VERSION,
    controls,
    savedAt,
    snapshot,
    agentVersion,
  };
  try {
    window.localStorage.setItem(keyFor(agentId), JSON.stringify(entry));
  } catch {
    // Quota / private mode: the UI just falls back to live-only capabilities.
  }
}

/**
 * Drop the offline catalog when the installed CLI version changed so Composer
 * cannot paint stale model/mode/effort chips after an agent update.
 */
export function invalidateCapsIfAgentUpdated(
  agentId: string,
  installedVersion: string | null | undefined,
): boolean {
  if (!agentId || !installedVersion) return false;
  const entry = readEntry(agentId);
  if (!entry) return false;
  const prev = entry.agentVersion?.trim() || null;
  if (!prev || prev === installedVersion.trim()) return false;
  try {
    window.localStorage.removeItem(keyFor(agentId));
    return true;
  } catch {
    return false;
  }
}

/** Force-drop a catalog (e.g. after npm install of the agent). */
export function clearAgentCapabilities(agentId: string): void {
  if (!agentId) return;
  try {
    window.localStorage.removeItem(keyFor(agentId));
  } catch {
    // ignore
  }
}

/** Per-dialog selections win over the agent-wide defaults in the cache. */
function overlayPrefs(
  snapshot: CapabilitySnapshot,
  prefs: SessionComposerPrefs | null | undefined,
  agentId?: string | null,
): CapabilitySnapshot {
  if (!prefs) return snapshot;
  const modeRaw = prefs.preferredMode?.trim() || null;
  const mode = modeRaw
    ? agentId
      ? normalizeAgentModeId(agentId, modeRaw)
      : modeRaw
    : null;
  const effortId = prefs.preferredEffortId?.trim() || null;
  const effort =
    typeof prefs.preferredEffort === "number" && Number.isFinite(prefs.preferredEffort)
      ? prefs.preferredEffort
      : null;
  const speed = prefs.preferredSpeed?.trim().toLowerCase() || null;
  const speedOptions = snapshot.speedOptions ?? [];
  return {
    ...snapshot,
    // Only restore a saved choice the agent still advertises.
    currentMode:
      mode && (snapshot.modes.length === 0 || snapshot.modes.some((m) => m.id === mode))
        ? mode
        : snapshot.currentMode,
    currentEffortId:
      effortId && snapshot.effortOptions.some((o) => o.id === effortId)
        ? effortId
        : snapshot.currentEffortId,
    currentEffort: effort != null && snapshot.thinkingEffort &&
      effort >= snapshot.thinkingEffort.min && effort <= snapshot.thinkingEffort.max
      ? effort : snapshot.currentEffort,
    currentSpeed:
      speed && speedOptions.some((o) => o.id === speed) ? speed : snapshot.currentSpeed ?? null,
  };
}

/**
 * Last known controls for (agent, dialog) — good enough to render before the
 * agent process exists. Returns null when this agent has never connected.
 */
export function cachedCapabilitiesFor(
  agentId: string,
  prefs?: SessionComposerPrefs | null,
): CapabilitySnapshot | null {
  const entry = readEntry(agentId);
  if (!entry) return null;
  const base = normalize(entry.snapshot);
  const model = prefs?.preferredModel?.trim();
  const target = model && (!base.models.length || base.models.some(m => m.id === model)) ? model : base.currentModel;
  const selected = effectiveControls(base, entry, target);
  return overlayPrefs(selected, prefs, agentId);
}
