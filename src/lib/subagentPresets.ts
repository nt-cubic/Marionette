import { invoke } from "@tauri-apps/api/core";
import { prettyModelLabel } from "./modelLabel";

export type WorkerPreset = {
  id: string;
  alias: string;
  agentId: string;
  modelId: string | null;
};

export type AgentRule = {
  agentId: string;
  disabled: boolean;
  allowedModels: string[] | null;
  preferredModel: string | null;
  maxModelCallsPerTask: number;
  maxCostPerTaskUsd: number;
};

export type RoutingSettings = {
  agents: AgentRule[];
  disabledSources: string[];
  disabledSourceModels: Record<string, string[]>;
  allowUnknownQuota: boolean;
  maxConcurrentDelegations: number;
  presets: WorkerPreset[];
  defaultPresetId: string | null;
};

export type RoutingModelRow = {
  id: string;
  label: string;
  sourceId?: string | null;
  allowed?: boolean;
};

export type RoutingAgentRow = {
  agentId: string;
  label: string;
  enabled: boolean;
  models: RoutingModelRow[];
};

export type RoutingSourceRow = {
  id: string;
  ids: string[];
  label: string | null;
  host: string | null;
};

export type RoutingSnapshot = {
  settings: RoutingSettings;
  agents: RoutingAgentRow[];
  sources: RoutingSourceRow[];
};

export type RecentSubagentPick = {
  agentId: string;
  modelId: string | null;
  alias: string;
  usedAt: number;
};

export const DELEGATION_PRESETS_CHANGED_EVENT = "marionette:delegation-presets-changed";
const RECENT_STORAGE_KEY = "marionette-recent-subagents";
const MAX_RECENT_PICKS = 8;

let cachedSnapshot: RoutingSnapshot | null = null;
let cachedAt = 0;
const SNAPSHOT_TTL_MS = 15_000;

export function notifyDelegationPresetsChanged(snapshot?: RoutingSnapshot): void {
  if (snapshot) {
    cachedSnapshot = snapshot;
    cachedAt = Date.now();
  } else {
    cachedSnapshot = null;
    cachedAt = 0;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(DELEGATION_PRESETS_CHANGED_EVENT));
  }
}

export function getCachedDelegationSnapshot(): RoutingSnapshot | null {
  return cachedSnapshot;
}

export async function fetchDelegationSnapshot(force = false): Promise<RoutingSnapshot> {
  if (!force && cachedSnapshot && Date.now() - cachedAt < SNAPSHOT_TTL_MS) {
    return cachedSnapshot;
  }
  const snap = await invoke<RoutingSnapshot>("delegation_routing_settings");
  const normalized: RoutingSnapshot = {
    ...snap,
    settings: {
      ...snap.settings,
      presets: Array.isArray(snap.settings?.presets) ? snap.settings.presets : [],
      defaultPresetId: snap.settings?.defaultPresetId ?? null,
      disabledSourceModels: snap.settings?.disabledSourceModels ?? {},
    },
  };
  cachedSnapshot = normalized;
  cachedAt = Date.now();
  return normalized;
}

export async function saveDelegationRoutingSettings(settings: RoutingSettings): Promise<void> {
  await invoke("save_delegation_routing_settings", { settings });
  if (cachedSnapshot) {
    cachedSnapshot = { ...cachedSnapshot, settings };
    cachedAt = Date.now();
  }
  notifyDelegationPresetsChanged(cachedSnapshot ?? undefined);
}

/** Generate a short, memorable alias from harness + optional model id. */
export function suggestPresetAlias(agentId: string, modelId: string | null): string {
  const shortAgent: Record<string, string> = {
    "claude-code": "claude",
    codex: "codex",
    opencode: "opencode",
    "grok-build": "grok",
    deepseek: "dsh",
    zcode: "zcode",
    pi: "pi",
  };
  const agentShort = shortAgent[agentId] ?? agentId;
  if (!modelId) return agentShort;
  const slash = modelId.indexOf("/");
  const bare = (slash >= 0 ? modelId.slice(slash + 1) : modelId).trim();
  const compact = bare
    .toLowerCase()
    .replace(/^deepseek-/, "ds-")
    .replace(/^claude-/, "claude-")
    .replace(/^gemini-/, "gemini-")
    .replace(/[^a-z0-9.\-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!compact) return agentShort;
  return compact.length <= 22 ? compact : compact.slice(0, 22).replace(/-+$/, "");
}

/** Format a human-readable model + source display string. */
export function splitModelDisplay(
  modelId: string | null,
  sourceLabelMap?: Map<string, string>,
): { modelText: string | null; sourceText: string | null } {
  if (!modelId) return { modelText: null, sourceText: null };
  const slash = modelId.indexOf("/");
  if (slash > 0) {
    const sourceId = modelId.slice(0, slash);
    const bare = modelId.slice(slash + 1);
    return {
      modelText: prettyModelLabel({ id: bare, label: bare }) || bare,
      sourceText: sourceLabelMap?.get(sourceId) || sourceId,
    };
  }
  return {
    modelText: prettyModelLabel({ id: modelId, label: modelId }) || modelId,
    sourceText: null,
  };
}

export function loadRecentSubagents(): RecentSubagentPick[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentSubagentPick =>
        item &&
        typeof item === "object" &&
        typeof item.agentId === "string" &&
        typeof item.alias === "string" &&
        (item.modelId === null || typeof item.modelId === "string"),
    );
  } catch {
    return [];
  }
}

export function recordRecentSubagent(pick: Omit<RecentSubagentPick, "usedAt">): void {
  try {
    const key = `${pick.agentId}::${pick.modelId ?? ""}`;
    const existing = loadRecentSubagents().filter(
      (item) => `${item.agentId}::${item.modelId ?? ""}` !== key,
    );
    const next: RecentSubagentPick[] = [
      { ...pick, usedAt: Date.now() },
      ...existing,
    ].slice(0, MAX_RECENT_PICKS);
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function newPresetId(): string {
  return `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
