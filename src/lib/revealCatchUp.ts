/**
 * Reveal catch-up: what arrived while nobody was looking is shown as already
 * finished, never performed again.
 *
 * A minimized / tray-hidden window suspends the page; the events of an entire
 * turn queue up in WebView2 and land in one burst when the window comes back.
 * Applied as ordinary arrivals, that burst re-enacts the whole reply — the
 * pacer drips it, words fade, rows spring. The product rule is the opposite:
 * text that arrived while the page was hidden snaps into place the moment the
 * page is visible again, and only text that arrives while the user is actually
 * watching gets the reveal.
 *
 * The ACP inbox (App.tsx) calls `beginRevealCatchUp` on visibility resume and
 * keeps it alive while it drains the queued backlog; the reply card asks
 * `isRevealSettled()` while it renders and, when true, shows everything at
 * once (no pacing, no word fade, no growth spring, no footer unfold).
 * `CATCH_UP_HOLD_MS` is a hard cap so a wedged replay cannot suppress the
 * reveal forever.
 */

/** Hard cap: a catch-up window never stays open longer than this. */
export const CATCH_UP_HOLD_MS = 4000;
/** Quiet gap after the inbox empties before the reveal comes back. */
export const CATCH_UP_IDLE_END_MS = 300;
/** Fallback if no backlog ever drains (nothing was queued): a short window. */
export const CATCH_UP_FALLBACK_END_MS = 1500;

let active = false;
let deadline = 0;
let endAt = 0;
let endTimer: ReturnType<typeof setTimeout> | undefined;

function clearEnd(): void {
  if (endTimer !== undefined) {
    clearTimeout(endTimer);
    endTimer = undefined;
  }
  endAt = 0;
}

/** The page just became visible again: from now on, arriving text is settled. */
export function beginRevealCatchUp(now = performance.now(), holdMs = CATCH_UP_HOLD_MS): void {
  active = true;
  deadline = now + holdMs;
  clearEnd();
}

/**
 * Still draining the queued backlog: keep the window open. Does not touch a
 * pending end — an end already armed must not be pushed out by new arrivals,
 * or a live stream would keep the reveal suppressed for its whole duration.
 */
export function extendRevealCatchUp(now = performance.now(), holdMs = CATCH_UP_HOLD_MS): void {
  if (!active) return;
  deadline = Math.max(deadline, now + holdMs);
}

/**
 * End the window after a short delay. Only ever shortens: a later request
 * never replaces an earlier end, so the idle gap after the backlog cannot be
 * extended by a continuing stream.
 */
export function endRevealCatchUpSoon(delayMs = CATCH_UP_IDLE_END_MS, now = performance.now()): void {
  if (!active) return;
  const at = now + delayMs;
  if (endTimer !== undefined && endAt <= at) return;
  clearEnd();
  endAt = at;
  endTimer = setTimeout(() => {
    endTimer = undefined;
    endAt = 0;
    active = false;
    deadline = 0;
  }, delayMs);
}

/** Read during render: show text as already there, with no reveal. */
export function isRevealSettled(now = performance.now()): boolean {
  return active && now < deadline;
}

/** Test helper — not used by the app. */
export function resetRevealCatchUp(): void {
  active = false;
  deadline = 0;
  clearEnd();
}
