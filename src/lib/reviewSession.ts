import {
  CHAT_PROJECT_ID, bridgeBind, bridgeGetBinding, createChatSession, createSession, deleteSession,
  getSessionCapabilities, startAcpSession, stopAcpSession, updateAcpSession, updateSessionLabel, updateSessionPrefs,
} from "./api";
import { mergeAcpCapabilities } from "./acpSupplements";
import { t } from "./i18n";
import { checkReviewRoute, configureReview, reviewPrefs, type ReviewModel } from "./reviewTargets";
import { beginSessionTransition } from "./sessionTransition";
import { dismissToast, showToast } from "./toast";
import type { AgentConfig, Session } from "./types";

const starting = new Set<string>();

/** A new reviewer remains private until the process, route and permissions
 * are ready. A rejected model must never split the user's current pane. */
export async function prepareReviewSession(
  source: Session,
  agent: AgentConfig,
  model: ReviewModel | undefined,
  available: () => boolean,
  published: (id: string) => boolean,
) {
  const agentId = agent.id;
  const reviewer = model?.label || agent.label;
  const label = t("links.newLabel", { label: source.label, reviewer });
  const prefs = reviewPrefs(agentId, model);
  const key = JSON.stringify([source.id, agentId, model?.id]);
  if (starting.has(key)) {
    showToast({ text: t("links.reviewStarting"), tone: "info" });
    return null;
  }
  starting.add(key);
  let cancelled = false;
  const active = () => !cancelled && available();
  let progress: number | undefined;
  const timer = window.setTimeout(() => {
    progress = showToast({
      text: t("links.reviewStarting"), detail: reviewer, duration: 60000,
      action: { label: t("common.cancel"), run: () => { cancelled = true; } },
    });
  }, 300);
  try {
    const created = source.projectId === CHAT_PROJECT_ID
      ? await createChatSession(agentId, label, source.cwd || null)
      : await createSession(source.projectId, agentId, label);
    if (!created || created.agentId !== agentId || published(created.id)) throw new Error(t("links.missingTarget"));
    const row: Session = { ...created, label, labelSource: "manual", ...prefs };
    const release = beginSessionTransition(row.id, { kind: "review" });
    if (!release) throw new Error(t("switch.busy"));
    let bound = false;
    let started = false;
    try {
      if (!active()) throw new Error(t("links.missingTarget"));
      if (model?.binding) {
        await bridgeBind(row.id, model.binding);
        bound = true;
        checkReviewRoute({ agentId, model }, row, await bridgeGetBinding(row.id));
      }
      if (!active()) throw new Error(t("links.missingTarget"));
      // No history belongs to this fresh, unpublished session. In particular,
      // the source history must not be part of a one-reply review.
      started = true;
      const handshake = await startAcpSession(row.id, agent.command, agent.args, row.cwd);
      const mode = await configureReview(agentId, model, handshake, patch => updateAcpSession(row.id, patch), active);
      if (!active()) throw new Error(t("links.missingTarget"));
      const saved = mode ? { ...prefs, preferredMode: mode } : prefs;
      await updateSessionLabel(row.id, label, "manual");
      if (Object.keys(saved).length) await updateSessionPrefs(row.id, saved);
      const live = await getSessionCapabilities(row.id);
      if (!active()) throw new Error(t("links.missingTarget"));
      const caps = mergeAcpCapabilities(agentId, live ?? handshake) ?? live ?? handshake;
      const session: Session = { ...row, ...saved, status: "waiting" };
      return { session, caps, readOnly: Boolean(mode) };
    } catch (error) {
      // Roll back only this brand new, unexposed row. Never remove an existing
      // conversation, including one another view has already taken over.
      if (!published(row.id)) {
        if (started) await stopAcpSession(row.id).catch(() => undefined);
        if (bound && !published(row.id)) await bridgeBind(row.id, null).catch(() => undefined);
        if (!published(row.id)) await deleteSession(row.projectId, row.id).catch(() => undefined);
      }
      if (cancelled) return null;
      throw error;
    } finally {
      release();
    }
  } finally {
    starting.delete(key);
    clearTimeout(timer);
    if (progress !== undefined) dismissToast(progress);
  }
}
