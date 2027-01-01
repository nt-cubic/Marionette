import { useMemo, useRef } from "react";
import { listAgents } from "../lib/api";
import type { AgentMaintenance } from "../lib/agentEnvironment";
import { useT } from "../lib/i18n";
import { requestOpenSettings } from "../lib/shellActions";
import { showToast } from "../lib/toast";
import type { AgentConfig, Session } from "../lib/types";
import { useLatestCallback } from "../lib/useLatestCallback";

export type ReleaseBlock = "agents.blocked" | "agents.queued" | "agents.detached";
interface Context {
  sessions(): Session[];
  current(): string;
  block(session: Session): ReleaseBlock | undefined;
  setAgents(rows: AgentConfig[]): void;
  agents: AgentConfig[];
  viewing: boolean;
  stopIdle(id: string): Promise<void>;
  connect(id: string): Promise<unknown>;
}

const isBusy = (error: unknown) => String(error).includes("project_session_busy");

/** Maintenance and settings changes have different guarantees. Installation
 * waits for the entire agent to be idle. Auth/key changes can take effect at
 * the next turn without discarding a running response. */
export function useAgentMaintenance(ctx: Context) {
  const t = useT();
  const deferred = useRef(new Map<string, string>());
  const stopping = useRef(new Map<string, Promise<void>>());
  const stop = useLatestCallback(async (s: Session) => {
    const active = stopping.current.get(s.id);
    if (active) return active;
    const request = ctx.stopIdle(s.id);
    stopping.current.set(s.id, request);
    try {
      await request;
    } finally {
      stopping.current.delete(s.id);
    }
  });

  const release = useLatestCallback(async (agent: string) => {
    const affected = ctx.sessions().filter(s => s.agentId === agent);
    for (const session of affected) {
      const reason = ctx.block(session);
      if (reason) throw new Error(t(reason, { name: session.label }));
    }
    for (const row of affected) {
      const live = ctx.sessions().find(s => s.id === row.id);
      if (!live || live.agentId !== agent || live.status !== "waiting") continue;
      const reason = ctx.block(live);
      if (reason) throw new Error(t(reason, { name: live.label }));
      try {
        await stop(live);
      } catch (error) {
        if (isBusy(error)) throw new Error(t("agents.blocked"));
        throw error;
      }
    }
  });
  const reload = useLatestCallback(async () => {
    const next = await listAgents();
    if (next.length) ctx.setAgents(next);
  });
  const completed = useLatestCallback((id: string, result: { message: string; ok: boolean }) => {
    if (ctx.viewing) return;
    const name = ctx.agents.find(row => row.id === id)?.label ?? id;
    showToast({
      text: name + " · " + (result.ok ? result.message : t("agents.actionFailed")),
      detail: result.ok ? undefined : result.message.slice(0, 220),
      tone: result.ok ? "ok" : "error",
      action: { label: t("agents.details"), run: () => requestOpenSettings("agent-management") },
    });
  });
  const maintenance = useMemo<AgentMaintenance>(() => ({ reload, release, completed }), [reload, release, completed]);

  const refresh = useLatestCallback(async (agent: string, only?: string) => {
    let postponed = false;
    for (const row of ctx.sessions()) {
      if (row.agentId !== agent || (only && only !== row.id) || row.id.startsWith("session-empty-")) continue;
      const live = ctx.sessions().find(s => s.id === row.id);
      if (!live || live.agentId !== agent) continue;
      const current = live.id === ctx.current();
      const reason = ctx.block(live);
      // Detached dialogs have their own UI and process owner.
      if (reason === "agents.detached") continue;
      if (!current && !reason && live.status !== "waiting") continue;
      if (reason) {
        deferred.current.set(live.id, agent);
        postponed = true;
        continue;
      }
      try {
        await stop(live);
        deferred.current.delete(live.id);
        if (current && ctx.current() === live.id) await ctx.connect(live.id);
      } catch (error) {
        deferred.current.set(live.id, agent);
        if (!isBusy(error)) throw error;
        postponed = true;
      }
    }
    if (postponed) showToast({ text: t("agents.deferred"), tone: "info" });
  });

  const beforeSend = useLatestCallback(async (id: string, agent: string) => {
    const pending = stopping.current.get(id);
    if (pending) await pending;
    if (!deferred.current.has(id)) return;
    const live = ctx.sessions().find(s => s.id === id);
    if (live?.agentId === agent && deferred.current.get(id) === agent && live.status !== "exited") {
      try {
        await stop(live);
      } catch (error) {
        if (isBusy(error)) throw new Error(t("agents.blocked"));
        throw error;
      }
    }
    deferred.current.delete(id);
  });

  return { maintenance, refresh, beforeSend };
}
