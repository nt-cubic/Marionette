/**
 * Memory hygiene that must not change user-visible behaviour.
 *
 * Policy:
 * - Never drop events for currently visible panes, actively running/starting
 *   ACP sessions, in-flight @-delegate children, or the most-recently-visited
 *   background tabs (LRU cap).
 * - Cold sessions (including stale background tabs and idle `"waiting"`
 *   sessions outside the LRU window): after a successful transcript flush, drop
 *   their JS rails from memory while keeping any warm ACP process alive on the
 *   Rust side. Re-focusing reloads tail-800 from disk, and any surprise ACP
 *   event is held by `holdForHistory` until reload finishes.
 */

import type { Session, SessionEvent } from "./types";

export const MAX_HOT_BACKGROUND_TABS = 5;

export type DelegateMetaLike = {
  finished?: boolean;
  parentId?: string;
};

export function collectHotSessionIds(args: {
  currentSessionId: string | undefined | null;
  openSessionIds: string[];
  visibleSessionIds?: string[];
  recentSessionIds?: string[];
  maxBackgroundTabs?: number;
  sessions: Session[];
  delegateMeta: Iterable<[string, DelegateMetaLike]>;
}): Set<string> {
  const hot = new Set<string>();
  if (args.currentSessionId) hot.add(args.currentSessionId);
  if (args.visibleSessionIds) {
    for (const id of args.visibleSessionIds) {
      if (id) hot.add(id);
    }
  }
  const openSet = new Set(args.openSessionIds.filter(Boolean));
  const bgLimit = args.maxBackgroundTabs ?? MAX_HOT_BACKGROUND_TABS;
  let keptBg = 0;
  // Keep the most-recently-focused open tabs hot so recent tab switches are instant,
  // while letting older background tabs release their JS transcript rails to disk.
  const recentOrder = args.recentSessionIds && args.recentSessionIds.length > 0
    ? args.recentSessionIds
    : [...args.openSessionIds].reverse();
  for (const id of recentOrder) {
    if (!id || hot.has(id) || !openSet.has(id)) continue;
    if (keptBg >= bgLimit) break;
    hot.add(id);
    keptBg += 1;
  }
  for (const s of args.sessions) {
    if (s.status === "running" || s.status === "starting") {
      hot.add(s.id);
    }
  }
  for (const [childId, meta] of args.delegateMeta) {
    if (meta && !meta.finished) {
      hot.add(childId);
      if (meta.parentId) hot.add(meta.parentId);
    }
  }
  // Child event streams under a hot parent stay addressable.
  for (const s of args.sessions) {
    if (s.parentSessionId && hot.has(s.id)) {
      hot.add(s.parentSessionId);
    }
  }
  return hot;
}

/** Session ids that currently have events in memory but are not hot. */
export function coldSessionIdsWithEvents(
  events: SessionEvent[],
  hot: Set<string>
): string[] {
  const present = new Set<string>();
  for (const e of events) {
    if (e.sessionId) present.add(e.sessionId);
  }
  return [...present].filter((id) => !hot.has(id));
}

/** Same as `coldSessionIdsWithEvents` for the per-session rail map. */
export function coldSessionIdsFromMap(
  rails: Map<string, SessionEvent[]>,
  hot: Set<string>,
): string[] {
  const present: string[] = [];
  for (const [id, rail] of rails) {
    if (id && rail.length > 0 && !hot.has(id)) present.push(id);
  }
  return present;
}

export function dropEventsForSessions(
  events: SessionEvent[],
  dropIds: Set<string>
): SessionEvent[] {
  if (dropIds.size === 0) return events;
  return events.filter((e) => !dropIds.has(e.sessionId));
}
