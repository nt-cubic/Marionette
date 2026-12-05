import type { ModelDef } from "./types";

/**
 * An agent's own model list, remembered from its last unbridged spawn.
 *
 * Process-pinned bridges (Antigravity gateway auth, Claude env, Codex
 * providers/set, Grok owned table) restart the agent pointed at the engine.
 * Antigravity then advertises only the bound engine model, so its Gemini
 * models vanished from the menu and there was no way back to them. While a
 * binding is active the menu shows this remembered list; picking one of its
 * rows takes the normal native path (drop the binding, restart).
 */
const KEY = (agentId: string) => `marionette-native-models:${agentId}`;
const MAX = 400;

/** Ids an engine-bridged spawn reports for the bound model itself. */
function looksBridged(id: string): boolean {
  return id.startsWith("source-") || id.startsWith("marionette");
}

export function rememberNativeModels(agentId: string, models: ModelDef[]): void {
  const own = models.filter((m) => !looksBridged(m.id)).slice(0, MAX);
  if (own.length === 0) return;
  try {
    const next = JSON.stringify(own.map((m) => ({ id: m.id, label: m.label, description: m.description ?? null })));
    if (localStorage.getItem(KEY(agentId)) !== next) localStorage.setItem(KEY(agentId), next);
  } catch {
    /* storage full or unavailable: the menu just keeps the live list */
  }
}

export function recallNativeModels(agentId: string): ModelDef[] {
  try {
    const raw = localStorage.getItem(KEY(agentId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is ModelDef =>
        !!m && typeof m === "object" && typeof (m as ModelDef).id === "string" && typeof (m as ModelDef).label === "string",
    );
  } catch {
    return [];
  }
}

/** Live list plus remembered own models the bridged spawn no longer lists. */
export function withRememberedNativeModels(live: ModelDef[], remembered: ModelDef[]): ModelDef[] {
  if (remembered.length === 0) return live;
  const seen = new Set(live.map((m) => m.id));
  return [...live, ...remembered.filter((m) => !seen.has(m.id))];
}
