import type { Session } from "./types";

/** Newer desktop builds write epoch milliseconds as strings, while imported
 * histories and browser fixtures can contain ISO dates. Don't parse "0" as
 * January 2000 or a single digit as a month. */
export function stampMs(raw: string | number | null | undefined): number | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return n === 0 || (n > 1e11 && n <= 8.64e15) ? n : null;
  }
  // CLI imports without timestamps use stable keys like "grok-000001".
  // Date.parse accepts those as January 2001, skewing both order and duration.
  // Only parse a string containing an actual calendar date.
  if (!/(?:^\d{4}[-/]\d{1,2}[-/]\d{1,2}|\b\d{1,2} [a-z]{3} \d{4}\b|\b[a-z]{3} \d{1,2} \d{4}\b)/i.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Epoch zero denotes an unset time in session data. Keep the Date.parse
 * contract for callers that compare durations or check Number.isFinite. */
export function eventTimeMs(raw: string | number | null | undefined): number {
  return stampMs(raw) || Number.NaN;
}

export function sessionRecency(session: Session): number {
  const last = stampMs(session.lastActiveAt) ?? stampMs(session.startedAt);
  if (last != null) return last;
  const epoch = /^session-(\d+)$/.exec(session.id)?.[1];
  return stampMs(epoch) ?? 0;
}

/** A corrupt pinnedAt must not sort an unpinned dialog to the top. */
export function pinStamp(session: Session): number | null {
  return stampMs(session.pinnedAt) || null;
}

/**
 * Pinned dialogs first (stable order by pin time, newest pin on top), then
 * newest activity. Selecting a dialog must NOT reorder — only send/create bumps
 * recency — and pinning must not either, so the pinned group sorts on `pinnedAt`
 * rather than on activity.
 */
export function sortSessionsNewestFirst(list: Session[]): Session[] {
  return [...list].sort((a, b) => {
    const aPin = pinStamp(a);
    const bPin = pinStamp(b);
    if ((aPin != null) !== (bPin != null)) return aPin != null ? -1 : 1;
    if (aPin != null && bPin != null && aPin !== bPin) return bPin - aPin;
    return sessionRecency(b) - sessionRecency(a);
  });
}

/**
 * Rows a collapsed shelf shows: every pinned dialog, plus ids in `keepIds`
 * (unread completed turns), plus the newest remaining ones up to `preview`.
 * Pinning and "just finished" both exist to keep a dialog in reach, so those
 * rows must never end up behind "Show more".
 */
export function collapsedShelfSessions(
  sorted: Session[],
  preview: number,
  keepIds?: ReadonlySet<string>,
): Session[] {
  if (sorted.length <= preview) return sorted;
  const keep = (session: Session) =>
    pinStamp(session) != null || (keepIds?.has(session.id) ?? false);
  const sticky = sorted.filter(keep);
  const rest = sorted.filter((session) => !keep(session));
  const chosen = new Set(
    [...sticky, ...rest.slice(0, Math.max(0, preview - sticky.length))].map(
      (session) => session.id,
    ),
  );
  // Keep the caller's order (pins already sit first; unread-complete stays put).
  return sorted.filter((session) => chosen.has(session.id));
}
