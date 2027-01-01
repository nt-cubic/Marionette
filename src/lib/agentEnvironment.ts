import { useSyncExternalStore } from "react";
import { agentPreflight, installAgent, startGrokUpdate, isTauriRuntime, listAgentCommands, listCustomAgents, removeCustomAgent, type PreflightResult } from "./api";
import { getCachedAgentVersions, patchAgentVersion, refreshAgentVersions, subscribeAgentVersions } from "./agentVersionCache";
import { clearAgentCapabilities, invalidateCapsIfAgentUpdated } from "./capabilityCache";
import { t } from "./i18n";
import type { AgentConfig, AgentCommandStatus, AgentVersionInfo } from "./types";

/** One catalogue and one operation owner per app window. Neither a conversation
 * switch nor unmounting Settings cancels or duplicates active maintenance. */
type Phase = "checking" | "stop" | "install" | "update" | "verify" | "remove";
type Task = { id: string; phase: Phase; started: number };
type Outcome = { ok: boolean; message: string };
type Environment = {
  commands: Record<string, AgentCommandStatus>;
  versions: Record<string, AgentVersionInfo>;
  custom: Set<string>;
  reports: Record<string, PreflightResult | null>;
  outcomes: Record<string, Outcome>;
  lastId?: string;
  task?: Task;
  checking: boolean;
  checkingVersions: boolean;
  versionsUnavailable: boolean;
  stale: boolean;
  checkedAt: number;
};

let state: Environment = {
  commands: {}, versions: getCachedAgentVersions(), custom: new Set(), reports: {}, outcomes: {},
  checking: false, checkingVersions: false, versionsUnavailable: false, stale: false, checkedAt: 0,
};
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function publish(next: Partial<Environment>) {
  state = { ...state, ...next };
  listeners.forEach(fn => fn());
}
export function useAgentEnvironment() {
  return useSyncExternalStore(subscribe, () => state);
}

export function isMaintainingAgent(id: string, env: Environment = state) {
  return env.task?.id === id && env.task.phase !== "checking";
}

/** Until the first local result arrives an existing binding is neither missing nor broken. */
export function awaitingAgentCatalog(env: Environment) {
  return !env.checkedAt && !env.stale && (env.checking || isTauriRuntime());
}

export function canSelectAgent(id: string, env: Environment = state) {
  if (isMaintainingAgent(id, env)) return false;
  const command = env.commands[id];
  // Web bridges still need a runnable Node. Browser fixtures may omit their CLI rows.
  if (!command && id.startsWith("web-") && !isTauriRuntime()) return true;
  // The desktop catalogue covers every local CLI. An unlisted command is
  // unconfirmed. The offline browser preview can also run without a catalogue.
  if (!command) return !isTauriRuntime() && !env.checkedAt;
  return command.status === "installed" && !command.runtimeGate;
}

/** Only local agents may be implicit. A web bridge needs an explicit choice
 * because it can open a signed-in browser and send the user's message there. */
export function firstLocalAgentId(agents: readonly AgentConfig[], env: Environment = state) {
  return agents.find(agent => agent.enabled && !agent.id.startsWith("web-") && canSelectAgent(agent.id, env))?.id;
}

export function useFirstAvailableAgentId(agents: readonly AgentConfig[]) {
  return useSyncExternalStore(subscribe, () => firstLocalAgentId(agents));
}

// The command list and the version probes finish independently. A quick click
// during cold start only has to wait for the former, never for registry access.
let commandScan: Promise<void> | undefined;
export async function localAgentAfterScan(agents: readonly AgentConfig[]) {
  if (awaitingAgentCatalog(state)) await commandScan?.catch(() => undefined);
  return firstLocalAgentId(agents);
}

let pending: Promise<void> | undefined;
let checkingRegistry: Promise<void> | undefined;
async function readCommands() {
  const rows = await listAgentCommands();
  if (rows.length) {
    publish({ commands: Object.fromEntries(rows.map(row => [row.id, row])), checkedAt: Date.now(), stale: false });
  } else if (isTauriRuntime()) {
    publish({ stale: true });
  }
}
// A settings page can be closed while the registry request is in progress.
// The local catalogue and installation controls do not wait for that request.
subscribeAgentVersions(versions => {
  for (const version of Object.values(versions)) {
    if (version.installed && state.versions[version.id]?.installed !== version.installed) {
      invalidateCapsIfAgentUpdated(version.id, version.installed);
    }
  }
  publish({ versions });
});
function checkRegistry(forceRegistry: boolean) {
  if (checkingRegistry) return checkingRegistry;
  publish({ checkingVersions: true, versionsUnavailable: false });
  checkingRegistry = refreshAgentVersions({ forceRegistry }).then(versions => {
    const rows = Object.values(versions);
    const published = rows.filter(row => row.package || row.id === "antigravity");
    publish({ versionsUnavailable: isTauriRuntime() && (!rows.length ||
      (published.length > 0 && !published.some(row => row.latest))) });
  }).catch(() => publish({ versionsUnavailable: true })).finally(() => {
    checkingRegistry = undefined;
    publish({ checkingVersions: false });
  });
  return checkingRegistry;
}

let started = false;
export function startAgentEnvironment() {
  if (started) return;
  started = true;
  void refreshEnvironment(false);
}

/** Opening a conversation only needs command availability. Version checks
 * (`--version` and the registry) are initiated by Agent Management. */
export async function refreshEnvironment(registry = true, forceRegistry = false): Promise<void> {
  if (state.task) return;
  if (!pending) {
    publish({ checking: true });
    commandScan = readCommands();
    pending = Promise.allSettled([
      commandScan, listCustomAgents().then(rows => publish({ custom: new Set(rows.map(row => row.id)) })),
    ]).then(([commands]) => {
      if (commands.status === "rejected") publish({ stale: true });
    }).finally(() => {
      pending = undefined;
      publish({ checking: false });
    });
  }
  await Promise.all([pending, registry ? checkRegistry(forceRegistry) : undefined]);
}

function report(id: string, result: PreflightResult | null) {
  publish({ reports: { ...state.reports, [id]: result } });
}
function finish(id: string, outcome: Outcome) {
  publish({ outcomes: { ...state.outcomes, [id]: outcome } });
}

export type AgentMaintenance = {
  release: (id: string) => Promise<void>;
  reload: () => Promise<void>;
  completed?: (id: string, result: Outcome) => void;
};

export async function manageAgent(
  id: string,
  action: "checking" | "install" | "update" | "remove",
  owner: AgentMaintenance,
) {
  if (state.task || state.checking) return;
  const outcomes = { ...state.outcomes };
  delete outcomes[id];
  const reports = { ...state.reports };
  delete reports[id];
  const started = Date.now();
  publish({ task: { id, phase: action, started }, lastId: id, outcomes, reports });
  let changed = false;
  try {
    if (action === "checking") {
      report(id, await agentPreflight(id));
      return;
    }
    publish({ task: { id, phase: "stop", started } });
    await owner.release(id);
    publish({ task: { id, phase: action, started } });
    if (action === "update" && (id === "grok-build" || id === "grok")) {
      const result = await startGrokUpdate();
      finish(id, {
        ok: !!result?.started,
        message: result?.started ? t("app.updateLaunched") : result?.message || t("app.updateLaunchFailed"),
      });
      return;
    }
    if (action === "remove") {
      await removeCustomAgent(id);
      clearAgentCapabilities(id);
      const custom = new Set(state.custom);
      custom.delete(id);
      publish({ custom });
      await owner.reload();
    } else {
      changed = true;
      const installed = await installAgent(id, true, action === "update");
      publish({ commands: { ...state.commands, [id]: installed.status } });
      clearAgentCapabilities(id);
    }
    publish({ task: { id, phase: "verify", started } });
    patchAgentVersion(id, { installed: null, updateAvailable: false });
    await readCommands();
    void refreshAgentVersions({ localOnly: true, afterChange: true })
      .catch(() => publish({ versionsUnavailable: true }));
    if (action !== "remove") {
      const status = state.commands[id];
      const ok = status?.status === "installed" && !status.runtimeGate && !state.stale;
      const success = action === "update" ? "agents.updatedOk" : "agents.complete";
      finish(id, { ok, message: t(ok ? success : state.stale ? "agents.unavailable" : "agents.incomplete") });
    }
  } catch (error) {
    if (changed) {
      // Installing the adapter and its CLI can be two separate operations.
      // If the second failed, a retry should offer only the missing piece.
      clearAgentCapabilities(id);
      await readCommands().catch(() => publish({ stale: true }));
    }
    const message = error instanceof Error ? error.message : String(error ?? "");
    finish(id, { ok: false, message: message || t("agents.actionFailed") });
  } finally {
    const check = state.reports[id];
    const result = state.outcomes[id] ?? (action === "checking" ? {
      ok: !!check?.passed, message: t(check?.passed ? "agents.diagnosticFinished" : "agents.error"),
    } : undefined);
    publish({ task: undefined });
    if (result) owner.completed?.(id, result);
  }
}
