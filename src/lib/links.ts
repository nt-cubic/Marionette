/**
 * Conversation links: one ordinary dialog watches another.
 *
 * The backend (`links.rs`) owns the relation, the pending rounds and every
 * automatic delivery, so a minimized window keeps working. This module is the
 * page's mirror of it, plus how to tell where pasted text came from.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { isTauriRuntime } from "./api";

export type LinkStopReason =
  | "done"
  | "needs_user"
  | "no_verdict"
  | "round_limit"
  | "repeated"
  | "send_failed";

export type SessionLink = {
  id: string;
  /** The dialog being watched (A). */
  sourceId: string;
  /** The dialog that watches (B). */
  watcherId: string;
  /** true = the watcher's remarks go back on their own until done. */
  auto: boolean;
  paused: boolean;
  /** What counts as done, in the user's words. Empty = the watcher decides. */
  goal: string;
  maxRounds: number;
  /** Remarks sent back automatically since `auto` was last switched on. */
  rounds: number;
  /** Finished rounds of A the watcher has not been given yet. */
  pendingRounds: number;
  /** The watcher has been given at least one round. */
  started: boolean;
  /** Rounds wait because the watcher has no running process to take them. */
  asleep: boolean;
  /** The watcher runs in the agent's own read-only mode. */
  readOnly: boolean;
  /** Why the automatic loop last stopped; null while it runs or is off. */
  stopReason: LinkStopReason | null;
  createdAt: string;
};

export type RelayKind = "send" | "round" | "feedback";

/** Stamped on a `user_message` that came from another dialog. */
export type RelayMeta = {
  kind: RelayKind;
  fromSessionId: string;
  fromLabel: string;
  fromAgentId?: string;
  /** How many of A's rounds this one carries (kind = round). */
  rounds?: number;
  auto?: boolean;
};

export type PreparedSend = {
  /** What the agent receives. */
  wire: string;
  /** What the card shows. */
  text: string;
  relay: RelayMeta;
};

export const LINKS_EVENT = "marionette-links-changed";

const EMPTY: readonly SessionLink[] = [];
let snapshot: readonly SessionLink[] = EMPTY;
const listeners = new Set<() => void>();
let started = false;

function publish(next: readonly SessionLink[]) {
  snapshot = next;
  for (const fn of listeners) fn();
}

function start() {
  if (started || !isTauriRuntime()) return;
  started = true;
  void listen<SessionLink[]>(LINKS_EVENT, (event) => publish(event.payload ?? EMPTY));
  void invoke<SessionLink[]>("links_list")
    .then(publish)
    .catch(() => {
      started = false;
    });
}

export function getLinks(): readonly SessionLink[] {
  return snapshot;
}

export function useLinks(): readonly SessionLink[] {
  return useSyncExternalStore((fn) => {
    start();
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, getLinks);
}

/** The link this dialog watches through, if it watches anything. */
export function linkOfWatcher(links: readonly SessionLink[], sessionId: string) {
  return links.find((link) => link.watcherId === sessionId) ?? null;
}

/** Everyone watching this dialog. */
export function watchersOf(links: readonly SessionLink[], sessionId: string) {
  return links.filter((link) => link.sourceId === sessionId);
}

/** Would `watcher` watching `source` close a loop, or give it a second source? */
export function canWatch(
  links: readonly SessionLink[],
  sourceId: string,
  watcherId: string,
): boolean {
  if (sourceId === watcherId || linkOfWatcher(links, watcherId)) return false;
  let at: string | undefined = sourceId;
  for (let hops = 0; at && hops < 64; hops += 1) {
    if (at === watcherId) return false;
    at = linkOfWatcher(links, at)?.sourceId;
  }
  return true;
}

export const createLink = (sourceId: string, watcherId: string, readOnly = false) =>
  invoke<SessionLink>("link_create", { sourceId, watcherId, readOnly });

export const updateLink = (
  id: string,
  patch: Partial<Pick<SessionLink, "auto" | "paused" | "goal" | "maxRounds">>,
) => invoke<SessionLink>("link_update", { id, patch });

export const removeLink = (id: string) => invoke<void>("link_remove", { id });

/** Hand the waiting rounds to the page, which sends them (and wakes the dialog). */
export const takePendingRounds = (id: string) =>
  invoke<PreparedSend | null>("link_take_pending", { id });

export const prepareSend = (
  fromId: string,
  text: string,
  kind: "send" | "feedback",
) => invoke<PreparedSend>("link_prepare_send", { fromId, text, kind });

/** The user spoke in a linked dialog: remember the ask, drop stale remarks. */
export function noteAsk(sessionId: string, text: string): void {
  if (!snapshot.some((l) => l.sourceId === sessionId || l.watcherId === sessionId)) return;
  void invoke("link_note_ask", { sessionId, text }).catch(() => undefined);
}

// --- Where pasted text came from -------------------------------------------

const MIN_PASTE_CHARS = 24;

/**
 * Letters and digits only. A selection copied off a rendered reply has lost
 * its markdown marks and gained line breaks; what is left still matches.
 */
const squash = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");

/** The dialog whose replies contain this pasted text; the newest wins. */
export function findPasteSource(
  pasted: string,
  candidates: Iterable<{ sessionId: string; replies: readonly string[] }>,
): string | null {
  const needle = squash(pasted);
  if (needle.length < MIN_PASTE_CHARS) return null;
  for (const { sessionId, replies } of candidates) {
    if (replies.some((reply) => squash(reply).includes(needle))) return sessionId;
  }
  return null;
}

// --- First-use hints --------------------------------------------------------

const USED_KEY = "marionette-links-used";

export function linksUsedBefore(): boolean {
  try {
    return localStorage.getItem(USED_KEY) === "1";
  } catch {
    return true;
  }
}

export function markLinksUsed(): void {
  try {
    localStorage.setItem(USED_KEY, "1");
  } catch {
    /* private storage off: the label simply stays */
  }
}
