/**
 * Everything the app shell does for conversation links (`lib/links.ts`): the
 * "send to / get a review" menu, the strips above a composer, the paste hint,
 * and the sends a person triggers. Automatic deliveries live in `links.rs`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LinkHint, WatchedStrip, WatchingStrip } from "../components/links/LinkStrips";
import { SendToMenu, type SendTarget } from "../components/links/SendToMenu";
import type { ReferenceChoices } from "../lib/referenceChoices";
import { CHAT_PROJECT_ID } from "../lib/api";
import { t } from "../lib/i18n";
import { watchDelivery, type DeliveryPhase, type Refusal } from "../lib/relayDelivery";
import { canSelectAgent, useAgentEnvironment } from "../lib/agentEnvironment";
import { reviewAgents, type ReviewModel, type ReviewRoute } from "../lib/reviewTargets";
import { modelRouteLabel } from "../lib/modelLabel";
import { useModelLibrary } from "../lib/modelLibrary";
import {
  canWatch,
  createLink,
  findPasteSource,
  linkOfWatcher,
  markLinksUsed,
  prepareSend,
  removeLink,
  takePendingRounds,
  updateLink,
  useLinks,
  watchersOf,
  type PreparedSend,
} from "../lib/links";
import { showToast } from "../lib/toast";
import type { AgentConfig, Project, Session, SessionEvent } from "../lib/types";

type Deps = {
  /** The main window owns deliveries; a torn-off one only shows the strips. */
  mainWindow: boolean;
  sessions: readonly Session[];
  projects: readonly Project[];
  agents: readonly AgentConfig[];
  /** Dialogs on screen right now, then the other open tabs. */
  visibleIds: readonly string[];
  openIds: readonly string[];
  eventsOf: (sessionId: string) => readonly SessionEvent[];
  isStaffChat: (session: Session) => boolean;
  open: (session: Session) => void;
  /** Make a dialog beside `source` for this agent, its process ready to talk. */
  createWatcher: (
    source: Session,
    agentId: string,
    model?: ReviewModel,
  ) => Promise<{ session: Session; readOnly: boolean } | null>;
  /** Send through the normal path: wakes the dialog, replays history, queues. */
  send: (sessionId: string, prepared: PreparedSend, route?: ReviewRoute) => Promise<void>;
};

type Menu = { x: number; y: number; sourceId: string; text: string | null; replyId?: string };
type Receipt = {
  token: symbol;
  route?: ReviewRoute;
  toId: string;
  label: string;
  phase: DeliveryPhase;
  detail?: string;
  refusal?: Refusal;
  kind: "send" | "feedback";
};

function receiptLabel(phase: DeliveryPhase, label: string) {
  const key = {
    preparing: "links.preparing", queued: "links.queued", uncertain: "links.uncertain",
    failed: "links.rejected", withdrawn: "links.withdrawn", accepted: "links.sent",
  } as const;
  return t(key[phase], { label });
}

/** Backend-driven dialogs are nobody's desk: not offered, not linkable. */
const BACKEND_ORIGINS = new Set(["chief", "chief-worker", "agent-worker", "delegate"]);
const RECEIPT_LIMIT = 80;
const PASTE_REPLIES = 40;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useConversationLinks(deps: Deps) {
  const links = useLinks();
  const env = useAgentEnvironment();
  // Only delivery metadata lives here. The original card supplies the text if retried.
  const [receipts, setReceipts] = useState(() => new Map<string, Receipt[]>());
  const latest = useRef(deps);
  latest.current = deps;
  const [menu, setMenu] = useState<Menu | null>(null);
  /** watcher → source: "this came from X, follow it?" */
  const [hints, setHints] = useState<Record<string, string>>({});
  const dismissed = useRef(new Set<string>());
  /** Links made in this run whose first round the page still has to deliver. */
  const firstRound = useRef(new Map<string, ReviewRoute | undefined>());

  const byId = useMemo(() => new Map(deps.sessions.map((s) => [s.id, s])), [deps.sessions]);
  const agentLabel = (id: string) => deps.agents.find((a) => a.id === id)?.label ?? id;
  const labelOf = (id: string) => byId.get(id)?.label ?? t("app.newConversation");
  const linkable = (session: Session) =>
    !session.id.startsWith("session-empty-") &&
    !BACKEND_ORIGINS.has(session.origin ?? "") &&
    !deps.isStaffChat(session);

  const fail = (error: unknown) =>
    showToast({ text: t("links.failed", { reason: reasonOf(error) }), tone: "error" });

  const review = async (linkId: string, watcherId: string, route?: ReviewRoute) => {
    try {
      const prepared = await takePendingRounds(linkId);
      if (prepared) await latest.current.send(watcherId, prepared, route);
    } catch (error) {
      fail(error);
    }
  };

  // A brand-new watcher has no process the backend would write to, and the
  // source may still be working when it is picked: deliver its first round
  // here whenever that round shows up.
  useEffect(() => {
    if (!deps.mainWindow) return;
    for (const link of links) {
      if (!firstRound.current.has(link.id)) continue;
      if (link.started) firstRound.current.delete(link.id);
      else if (link.pendingRounds > 0 && !link.paused) {
        const route = firstRound.current.get(link.id);
        firstRound.current.delete(link.id);
        void review(link.id, link.watcherId, route);
      }
    }
  }, [links, deps.mainWindow]);

  const dismissHint = (watcherId: string) =>
    setHints((current) => {
      if (!(watcherId in current)) return current;
      const next = { ...current };
      delete next[watcherId];
      return next;
    });

  const suggest = (watcherId: string, sourceId: string) => {
    if (dismissed.current.has(`${watcherId}:${sourceId}`)) return;
    if (!canWatch(links, sourceId, watcherId)) return;
    setHints((current) => ({ ...current, [watcherId]: sourceId }));
  };

  const watch = async (
    sourceId: string,
    watcherId: string,
    readOnly = false,
    label = labelOf(watcherId),
    route?: ReviewRoute,
  ) => {
    try {
      const link = await createLink(sourceId, watcherId, readOnly);
      markLinksUsed();
      dismissHint(watcherId);
      if (link.pendingRounds > 0) void review(link.id, watcherId, route);
      else firstRound.current.set(link.id, route);
      showToast({ text: t("links.watching", { label }), tone: "ok" });
    } catch (error) {
      fail(error);
    }
  };

  const watchWithNew = async (source: Session, agentId: string, model?: ReviewModel) => {
    try {
      const made = await deps.createWatcher(source, agentId, model);
      if (made) await watch(source.id, made.session.id, made.readOnly, made.session.label,
        { agentId, model, mode: made.session.preferredMode });
    } catch (error) {
      fail(error);
    }
  };

  const sendText = async (
    fromId: string,
    toId: string,
    text: string,
    kind: "send" | "feedback",
    replyId?: string,
    label = labelOf(toId),
    selected?: ReviewRoute,
  ) => {
    const target = byId.get(toId);
    const route = selected ?? (target ? {
      agentId: target.agentId,
      mode: target.preferredMode,
      model: target.preferredModel
        ? { id: target.preferredModel, label: modelRouteLabel({ modelId: target.preferredModel, sources }) }
        : undefined,
    } : undefined);
    const token = Symbol();
    const key = JSON.stringify([fromId, replyId]);
    const update = (phase: DeliveryPhase, detail?: string, refusal?: Refusal) => {
      if (replyId) setReceipts(prev => {
        const prior = prev.get(key) ?? [];
        const existing = prior.find(r => r.toId === toId);
        if (phase !== "preparing" && existing?.token !== token) return prev;
        const next = new Map(prev);
        next.delete(key);
        next.set(key, [...prior.filter(r => r.toId !== toId), { toId, token, label, phase, detail, refusal, kind, route }]);
        if (next.size > RECEIPT_LIMIT) next.delete(next.keys().next().value!);
        return next;
      });
      if (phase === "withdrawn" || phase === "preparing") return;
      if (phase === "accepted") {
        markLinksUsed();
        if (kind === "send") suggest(toId, fromId);
      }
      showToast({
        text: receiptLabel(phase, label),
        ...(detail ? { detail } : {}),
        tone: phase === "accepted" ? "ok" : phase === "failed" ? "error" : "info",
        action: { label: t("links.open"), run: () => {
          const target = latest.current.sessions.find(s => s.id === toId);
          if (target) latest.current.open(target);
        } },
      });
    };
    update("preparing");
    try {
      const prepared = await prepareSend(fromId, text, kind);
      watchDelivery(prepared, update);
      await latest.current.send(toId, prepared, route);
    } catch (error) {
      update("failed", reasonOf(error).slice(0, 160));
    }
  };

  /** Other dialogs worth offering next to this one, the likeliest first. */
  const eligible = (current: Session, other: Session) =>
    other.id !== current.id && linkable(other) && other.presentation?.state !== "archived";
  const othersFor = (session: Session, limit: number): Session[] => {
    const rank = (s: Session) =>
      deps.visibleIds.includes(s.id)
        ? 0
        : deps.openIds.includes(s.id)
          ? 1
          : s.projectId === session.projectId
            ? 2
            : 3;
    return deps.sessions
      .filter((s) => eligible(session, s))
      .map((s) => ({ s, r: rank(s) }))
      .sort((a, b) => a.r - b.r || b.s.lastActiveAt.localeCompare(a.s.lastActiveAt))
      .slice(0, limit)
      .map(({ s }) => s);
  };

  const menuSource = menu ? byId.get(menu.sourceId) : undefined;
  const { sources, preferences, aliases, accounts } = useModelLibrary(false);
  const reviewChoices = useMemo(() => menuSource
    ? reviewAgents(deps.agents.filter(agent => agent.enabled && agent.transport === "acp" && canSelectAgent(agent.id, env)),
        menuSource.agentId, { sources, preferences, aliases, accounts })
    : [], [menuSource?.agentId, deps.agents, env, sources, preferences, aliases, accounts]);
  const menuNode: ReactNode =
    menu && menuSource ? (
      <SendToMenu
        x={menu.x}
        y={menu.y}
        canSend={menu.text !== null}
        targets={othersFor(menuSource, deps.sessions.length).map(
          (s): SendTarget => ({
            sessionId: s.id,
            label: s.label,
            agentLabel: agentLabel(s.agentId),
            model: s.preferredModel ? modelRouteLabel({ modelId: s.preferredModel, sources }) : null,
            modelId: s.preferredModel,
            beside: deps.visibleIds.includes(s.id),
            canWatch: canWatch(links, menuSource.id, s.id),
          }),
        )}
        agents={reviewChoices}
        onSend={(id) => {
          setMenu(null);
          if (menu.text !== null) void sendText(menuSource.id, id, menu.text, "send", menu.replyId);
        }}
        onSendNew={async (agentId, model) => {
          setMenu(null);
          if (menu.text === null) return;
          const text = menu.text;
          try {
            const target = await deps.createWatcher(menuSource, agentId, model);
            if (!target) return;
            await sendText(menuSource.id, target.session.id, text, "send", menu.replyId,
              [agentLabel(agentId), model?.label].filter(Boolean).join(" · "),
              { agentId, model, mode: target.session.preferredMode });
          } catch (error) {
            fail(error);
          }
        }}
        onWatchNew={(agentId, model) => {
          setMenu(null);
          void watchWithNew(menuSource, agentId, model);
        }}
        onWatchExisting={(id) => {
          setMenu(null);
          void watch(menuSource.id, id);
        }}
        onClose={() => setMenu(null)}
      />
    ) : null;

  const openById = (id: string) => {
    const target = byId.get(id);
    if (target) deps.open(target);
  };

  return {
    menuNode,
    canShare: (session: Session) => deps.mainWindow && linkable(session),
    /** `text` = a reply to hand over; null = only look for a watcher. */
    openMenu: (session: Session, at: { x: number; y: number; replyId?: string }, text: string | null = null) =>
      setMenu({ ...at, sourceId: session.id, text }),
    openById,

    receiptFor: (sessionId: string, replyId: string, text: string) => {
      const rows = receipts.get(JSON.stringify([sessionId, replyId]));
      if (!rows?.length) return null;
      return <div className="relay-receipts" role="status">{rows.map(row => (
        <div key={row.toId} className={"relay-receipt is-" + row.phase}>
          <div className="relay-receipt__summary">
            <span title={row.label}>{receiptLabel(row.phase, row.label)}</span>
            {row.phase === "failed" && row.detail && <small>{row.refusal ? t(row.refusal) : row.detail}</small>}
          </div>
          {byId.has(row.toId) && <>
            {row.phase === "failed" && row.refusal !== "links.targetChanged" && (
              <button type="button" onClick={() => void sendText(sessionId, row.toId, text, row.kind, replyId, row.label, row.route)}>
                {t("links.retry")}
              </button>
            )}
            <button type="button" onClick={() => openById(row.toId)}>{t("links.open")}</button>
          </>}
        </div>
      ))}</div>;
    },

    sendBackFor: (session: Session) => {
      const link = deps.mainWindow ? linkOfWatcher(links, session.id) : null;
      if (!link || link.auto) return null;
      return {
        label: labelOf(link.sourceId),
        run: (text: string, replyId: string) => void sendText(session.id, link.sourceId, text, "feedback", replyId),
      };
    },

    // The old list sorted every session for every composer render and
    // discarded everything after row 30 before the user even began searching.
    conversationsFor: (session: Session): ReferenceChoices => ({
      available: () => deps.sessions.some(other => eligible(session, other)),
      list: () => {
        const names = new Map(deps.projects.map(project => [project.id, project.name]));
        names.set(CHAT_PROJECT_ID, t("tabs.chatProject"));
        const agents = new Map(deps.agents.map(agent => [agent.id, agent.label]));
        return othersFor(session, deps.sessions.length).map(s => ({
          sessionId: s.id, projectId: s.projectId, agentId: s.agentId, label: s.label,
          projectLabel: names.get(s.projectId) ?? "", agentLabel: agents.get(s.agentId) ?? s.agentId,
          lastActiveAt: s.lastActiveAt,
        }));
      },
    }),

    notePaste: (session: Session, text: string) => {
      if (!deps.mainWindow || !linkable(session)) return;
      const source = findPasteSource(
        text,
        othersFor(session, 30)
          .filter((s) => deps.openIds.includes(s.id))
          .map((s) => ({
            sessionId: s.id,
            replies: deps
              .eventsOf(s.id)
              .flatMap((e) => (e.type === "assistant_message" ? [e.text] : []))
              .slice(-PASTE_REPLIES),
          })),
      );
      if (source) suggest(session.id, source);
    },

    stripsFor: (session: Session): ReactNode => {
      const link = linkOfWatcher(links, session.id);
      const watchers = watchersOf(links, session.id).filter((l) => byId.has(l.watcherId));
      const hint = link ? undefined : hints[session.id];
      if (!link && watchers.length === 0 && !hint) return null;
      return (
        <>
          {hint && byId.has(hint) && (
            <LinkHint
              sourceLabel={labelOf(hint)}
              onFollow={() => void watch(hint, session.id)}
              onDismiss={() => {
                dismissed.current.add(`${session.id}:${hint}`);
                dismissHint(session.id);
              }}
            />
          )}
          <WatchedStrip
            watchers={watchers.map((l) => ({
              linkId: l.id,
              sessionId: l.watcherId,
              label: labelOf(l.watcherId),
              paused: l.paused,
            }))}
            onOpen={openById}
          />
          {link && (
            <WatchingStrip
              link={link}
              sourceLabel={labelOf(link.sourceId)}
              asleep={link.asleep}
              onOpenSource={() => openById(link.sourceId)}
              onReview={() => void review(link.id, session.id)}
              onUpdate={(patch) => void updateLink(link.id, patch).catch(fail)}
              onRemove={() => void removeLink(link.id).catch(fail)}
            />
          )}
        </>
      );
    },
  };
}
