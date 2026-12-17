/**
 * Everything the app shell does for conversation links (`lib/links.ts`): the
 * "send to / get a review" menu, the strips above a composer, the paste hint,
 * and the sends a person triggers. Automatic deliveries live in `links.rs`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LinkHint, WatchedStrip, WatchingStrip } from "../components/links/LinkStrips";
import { SendToMenu, type SendTarget } from "../components/links/SendToMenu";
import type { ComposerConversation } from "../components/Composer";
import { t } from "../lib/i18n";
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
import type { AgentConfig, Session, SessionEvent } from "../lib/types";

type Deps = {
  /** The main window owns deliveries; a torn-off one only shows the strips. */
  mainWindow: boolean;
  sessions: readonly Session[];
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
  ) => Promise<{ session: Session; readOnly: boolean } | null>;
  /** Send through the normal path: wakes the dialog, replays history, queues. */
  send: (sessionId: string, prepared: PreparedSend) => Promise<void>;
};

type Menu = { x: number; y: number; sourceId: string; text: string | null };

/** Backend-driven dialogs are nobody's desk: not offered, not linkable. */
const BACKEND_ORIGINS = new Set(["chief", "chief-worker", "agent-worker", "delegate"]);
const MENU_LIMIT = 14;
const PASTE_REPLIES = 40;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useConversationLinks(deps: Deps) {
  const links = useLinks();
  const latest = useRef(deps);
  latest.current = deps;
  const [menu, setMenu] = useState<Menu | null>(null);
  /** watcher → source: "this came from X, follow it?" */
  const [hints, setHints] = useState<Record<string, string>>({});
  const dismissed = useRef(new Set<string>());
  /** Links made in this run whose first round the page still has to deliver. */
  const firstRound = useRef(new Set<string>());

  const byId = useMemo(() => new Map(deps.sessions.map((s) => [s.id, s])), [deps.sessions]);
  const agentLabel = (id: string) => deps.agents.find((a) => a.id === id)?.label ?? id;
  const labelOf = (id: string) => byId.get(id)?.label ?? t("app.newConversation");
  const linkable = (session: Session) =>
    !session.id.startsWith("session-empty-") &&
    !BACKEND_ORIGINS.has(session.origin ?? "") &&
    !deps.isStaffChat(session);

  const fail = (error: unknown) =>
    showToast({ text: t("links.failed", { reason: reasonOf(error) }), tone: "error" });

  const review = async (linkId: string, watcherId: string) => {
    try {
      const prepared = await takePendingRounds(linkId);
      if (prepared) await latest.current.send(watcherId, prepared);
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
        firstRound.current.delete(link.id);
        void review(link.id, link.watcherId);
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
  ) => {
    try {
      const link = await createLink(sourceId, watcherId, readOnly);
      markLinksUsed();
      dismissHint(watcherId);
      if (link.pendingRounds > 0) void review(link.id, watcherId);
      else firstRound.current.add(link.id);
      showToast({ text: t("links.watching", { label }), tone: "ok" });
    } catch (error) {
      fail(error);
    }
  };

  const watchWithNew = async (source: Session, agentId: string) => {
    try {
      const made = await deps.createWatcher(source, agentId);
      if (made) await watch(source.id, made.session.id, made.readOnly, made.session.label);
    } catch (error) {
      fail(error);
    }
  };

  const sendText = async (
    fromId: string,
    toId: string,
    text: string,
    kind: "send" | "feedback",
  ) => {
    try {
      const prepared = await prepareSend(fromId, text, kind);
      markLinksUsed();
      if (kind === "send") suggest(toId, fromId);
      const target = byId.get(toId);
      showToast({
        text: t("links.sent", { label: labelOf(toId) }),
        tone: "ok",
        ...(target && !deps.visibleIds.includes(toId)
          ? { action: { label: t("links.open"), run: () => latest.current.open(target) } }
          : {}),
      });
      await latest.current.send(toId, prepared);
    } catch (error) {
      fail(error);
    }
  };

  /** Other dialogs worth offering next to this one, the likeliest first. */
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
      .filter((s) => s.id !== session.id && linkable(s) && s.presentation?.state !== "archived")
      .map((s) => ({ s, r: rank(s) }))
      .sort((a, b) => a.r - b.r || b.s.lastActiveAt.localeCompare(a.s.lastActiveAt))
      .slice(0, limit)
      .map(({ s }) => s);
  };

  const menuSource = menu ? byId.get(menu.sourceId) : undefined;
  const menuNode: ReactNode =
    menu && menuSource ? (
      <SendToMenu
        x={menu.x}
        y={menu.y}
        canSend={menu.text !== null}
        targets={othersFor(menuSource, MENU_LIMIT).map(
          (s): SendTarget => ({
            sessionId: s.id,
            label: s.label,
            agentLabel: agentLabel(s.agentId),
            beside: deps.visibleIds.includes(s.id),
            canWatch: canWatch(links, menuSource.id, s.id),
          }),
        )}
        // A second opinion is worth most from a different model family.
        agents={[...deps.agents]
          .filter((a) => a.enabled)
          .sort(
            (a, b) =>
              Number(a.id === menuSource.agentId) - Number(b.id === menuSource.agentId),
          )
          .map((a) => ({ id: a.id, label: a.label }))}
        onSend={(id) => {
          setMenu(null);
          if (menu.text !== null) void sendText(menuSource.id, id, menu.text, "send");
        }}
        onWatchNew={(agentId) => {
          setMenu(null);
          void watchWithNew(menuSource, agentId);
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
    openMenu: (session: Session, at: { x: number; y: number }, text: string | null = null) =>
      setMenu({ ...at, sourceId: session.id, text }),
    openById,

    sendBackFor: (session: Session) => {
      const link = deps.mainWindow ? linkOfWatcher(links, session.id) : null;
      if (!link || link.auto) return null;
      return {
        label: labelOf(link.sourceId),
        run: (text: string) => void sendText(session.id, link.sourceId, text, "feedback"),
      };
    },

    conversationsFor: (session: Session): ComposerConversation[] =>
      othersFor(session, 30).map((s) => ({
        sessionId: s.id,
        projectId: s.projectId,
        agentId: s.agentId,
        label: s.label,
        agentLabel: agentLabel(s.agentId),
      })),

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
