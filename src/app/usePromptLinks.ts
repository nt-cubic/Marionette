import { useLatestCallback } from "../lib/useLatestCallback";
import { canSelectAgent, localAgentAfterScan } from "../lib/agentEnvironment";
import type { LaunchHandoff } from "../lib/launchHandoff";
import type { AgentConfig, Project, Session } from "../lib/types";
import { isDelegatedWorkerSession } from "../lib/sessionGroups";
import { useT } from "../lib/i18n";
import { showToast } from "../lib/toast";
import type { ComposerPrefill } from "./useComposerPrefill";

export type LinkHandoff = Extract<LaunchHandoff, { kind: "prompt-link" }>;

interface LinkContext {
  sessions: readonly Session[];
  projects: readonly Project[];
  agents: readonly AgentConfig[];
  detached(id: string): boolean;
  open(session: Session): void;
  newChat(agent?: string): Promise<Session | undefined>;
  newProjectChat(id: string, agent?: string): Promise<Session | undefined>;
  propose(next: ComposerPrefill): void;
  failed(error: unknown): void;
}

/** A link can name a destination and suggest a model. It cannot replace an
 * existing route, change an approval preference or submit the user's draft. */
export function usePromptLinks(ctx: LinkContext) {
  const t = useT();
  return useLatestCallback(async ({ link, report }: LinkHandoff) => {
    const unavailable = () => { showToast({ text: t("links.destinationMissing"), tone: "error" }); };
    try {
      const project = link.project ? ctx.projects.find(p => p.id === link.project)
        ?? ctx.projects.find(p => p.rootPath.toLowerCase() === link.project?.toLowerCase()) : undefined;
      if (link.project && !project) return unavailable();

      const matches = (s: Session) => !isDelegatedWorkerSession(s) &&
        (!project || s.projectId === project.id) && (!link.agent || s.agentId === link.agent);
      let target = link.session ? ctx.sessions.find(s => s.id === link.session && matches(s))
        : project ? ctx.sessions.find(matches) : undefined;
      if (link.session && !target) return unavailable();

      if (target) {
        if (ctx.detached(target.id)) {
          showToast({ text: t("links.detachedDraft"), tone: "info" });
          return;
        }
        ctx.open(target);
      } else {
        if (link.agent) {
          await localAgentAfterScan(ctx.agents);
          if (!ctx.agents.some(a => a.id === link.agent && a.enabled && canSelectAgent(a.id))) return unavailable();
        }
        target = project ? await ctx.newProjectChat(project.id, link.agent) : await ctx.newChat(link.agent);
        if (!target) return unavailable();
      }

      const suggested = link.model && link.model !== target.preferredModel ? link.model : undefined;
      const notices: string[] = [];
      if (report.removedChars) notices.push(t("links.sanitized", { n: report.removedChars }));
      if (report.droppedParams.length) notices.push(t("links.ignoredOptions"));
      const notice = notices.join(" ");
      if (!link.prompt.trim()) {
        const text = [notice, suggested && t("links.modelHint", { name: suggested })].filter(Boolean).join(" ");
        if (text) showToast({ text, tone: "info" });
        return;
      }
      ctx.propose({
        sessionId: target.id, text: link.prompt, notice, suggested,
        pending: !!notice || !!suggested,
      });
    } catch (error) {
      unavailable();
      ctx.failed(error);
    }
  });
}
