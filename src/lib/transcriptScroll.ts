/** Slack while already stuck: layout jitter / streaming growth stay pinned. */
export const TRANSCRIPT_NEAR_BOTTOM_PX = 80;
/**
 * After an explicit scroll-up, only the true end re-arms stick.
 * Must stay smaller than one mouse-wheel notch and larger than sub-pixel noise.
 */
export const TRANSCRIPT_RESTICK_PX = 8;

/**
 * Following a running turn (2026-12-16): the view is locked in place unless it
 * has a reason to move, and there are two.
 *
 * - `trip`: what arrived has eaten most of the room under the tail. One eased
 *   move gives the room back, then the view is locked again. Closing the last
 *   pixels at an ever lower speed made the page creep all the time.
 * - `flow`: text is streaming. Moving by each line is a staircase, so the view
 *   travels at the speed the content is produced at, averaged over a couple of
 *   seconds, and the room takes up the difference. When the text pauses the
 *   view stops where it is.
 *
 * While the turn runs the view never goes back; content that shrinks widens
 * the room instead. Once it is over the room has no purpose: one move
 * (`settle`) brings the last card down to sit right on the composer.
 */
export type FollowState = {
  /** The list's scrollTop, unrounded. */
  at: number;
  /** px/s */
  velocity: number;
  /** Content growth in px/s, averaged once and twice. */
  rate: number;
  smoothRate: number;
  /** Tallest the content has been: a card that folds and opens again is not new text. */
  natural: number;
  /** Content height at the last step. */
  last: number;
  mode: "hold" | "trip" | "flow" | "settle";
  /** Seconds since the content last grew. */
  quiet: number;
};

/** Room kept under the tail while a turn runs. */
export function followReserve(clientHeight: number): number {
  return Math.max(60, Math.min(220, Math.round(clientHeight * 0.3)));
}

/** Most room the list may show under its content before the view goes back to it. */
export function followRoomLimit(clientHeight: number): number {
  return Math.round(clientHeight * 0.75);
}

const FOLLOW_RATE_SECONDS = 2;
/** Content growth (px/s) that counts as streaming text. Slower than this, travelling along looks like creeping. */
const FLOW_ENTER = 40;
const FLOW_LEAVE = 20;
/** Share of the room that may fill up before a locked view moves. */
const TRIP_AT = 0.6;
/** Seconds a finished turn gets to add its footer and file card before the view settles. */
const SETTLE_AFTER = 0.35;

/** Whether the view still has somewhere to go once the turn is over. */
export function followAtRest(state: FollowState, natural: number, clientHeight: number): boolean {
  return Math.abs(Math.max(0, natural - clientHeight) - state.at) <= 0.5;
}

export function stepFollow(
  state: FollowState,
  input: { natural: number; clientHeight: number; dt: number; streaming: boolean },
): FollowState {
  const { natural, clientHeight, dt, streaming } = input;
  if (dt <= 0) return state;
  const mix = 1 - Math.exp(-dt / FOLLOW_RATE_SECONDS);
  const grown = Math.max(0, natural - state.natural);
  let rate = state.rate + (grown / dt - state.rate) * mix;
  let smoothRate = state.smoothRate + (rate - state.smoothRate) * mix;
  const quiet = natural - state.last > 0.5 ? 0 : state.quiet + dt;
  const reserve = streaming ? followReserve(clientHeight) : 0;
  const gap = natural + reserve - clientHeight - state.at;

  let mode = state.mode;
  if (mode === "flow") {
    // A pause is longer than the wait for the next line or two.
    const pause = Math.max(0.6, Math.min(1.6, 55 / Math.max(1, smoothRate)));
    if (!streaming || quiet > pause || smoothRate < FLOW_LEAVE) {
      mode = "hold";
      if (quiet > pause) rate = smoothRate = 0;
    }
  } else if (streaming && smoothRate > FLOW_ENTER && gap > 0) {
    mode = "flow";
  }
  if (mode === "hold" && gap > (streaming ? TRIP_AT * reserve : 0)) mode = "trip";
  if (mode === "trip" && gap <= 0.5) mode = "hold";

  if (streaming || gap >= 0 || state.at <= 0) {
    if (mode === "settle") mode = "hold";
  } else if (mode === "hold" && quiet >= SETTLE_AFTER) {
    mode = "settle";
  }

  let want = 0;
  let ease = 8;
  if (mode === "settle") {
    want = Math.min(-30, 5 * gap);
  } else if (mode === "trip") {
    want = Math.max(30, 4 * gap);
  } else if (mode === "flow") {
    ease = 3;
    const deep = Math.max(0, gap / reserve);
    // Ahead of the content: let go gradually instead of running on.
    const ahead = Math.max(0, Math.min(1, 1 + gap / (0.5 * reserve)));
    want = 0.8 * smoothRate * ahead + 0.4 * Math.max(0, gap - 12) * (1 + 4 * deep * deep);
  }
  let velocity = state.velocity + (want - state.velocity) * (1 - Math.exp(-ease * dt));
  // Locked means locked, not slower and slower.
  if (mode === "hold" && Math.abs(velocity) < 6) velocity = 0;
  let at = state.at + velocity * dt;
  if (mode === "trip" && at > state.at + gap) {
    at = state.at + gap;
    velocity = 0;
    mode = "hold";
  }
  if (mode === "settle" && at <= Math.max(0, state.at + gap)) {
    at = Math.max(0, state.at + gap);
    velocity = 0;
    mode = "hold";
  }
  return { at, velocity, rate, smoothRate, natural: state.natural + grown, last: natural, mode, quiet };
}

/** A visible transcript unit plus the pixel offset into that unit. */
export type TranscriptScrollAnchor = {
  index: number;
  key?: string;
  offset: number;
};

export type TranscriptAnchorRect = {
  index: number;
  key?: string;
  top: number;
};

export type TranscriptScrollSnap = {
  stickToBottom: boolean;
  scrollTop: number;
  /** Survives image/layout growth while a tab is restoring. */
  anchor?: TranscriptScrollAnchor;
};

/** Live stick + "user just wheeled up" hold-off. */
export type TranscriptStickState = {
  stickToBottom: boolean;
  released: boolean;
};

export function distanceFromTranscriptBottom(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

export function isNearTranscriptBottom(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  nearPx = TRANSCRIPT_NEAR_BOTTOM_PX,
): boolean {
  return distanceFromTranscriptBottom(el) < nearPx;
}

/**
 * Whether a scroll event reports the position the app itself last wrote
 * (a pin). Its event arrives a frame later, when newer content may already
 * have grown below that pin; judged by its distance from the bottom it looks
 * like the reader scrolled away, and a list that was following stops
 * following. `pinnedScrollTop` is -1 until the first pin and once the event
 * has been consumed: a later scroll at the same place is the reader's.
 */
export function isOwnScrollEvent(scrollTop: number, pinnedScrollTop: number): boolean {
  return pinnedScrollTop >= 0 && Math.abs(scrollTop - pinnedScrollTop) <= 0.5;
}

/**
 * Whether the reader moved up and the scroll event saying so has not arrived
 * yet. A scrollbar drag changes the offset at once, its event comes with the
 * next frame; a chunk landing in between used to pin the list straight back to
 * the end, and the late event then passed for the app's own. Content that got
 * shorter also lowers the offset, but leaves it exactly at the end; a list
 * shown again after being hidden starts from 0. Neither is the reader.
 */
export function readerMovedUpUnreported(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  lastScrollTop: number,
): boolean {
  return (
    el.scrollTop > 0 &&
    el.scrollTop < lastScrollTop - TRANSCRIPT_RESTICK_PX &&
    !isNearTranscriptBottom(el)
  );
}

/**
 * Wheel-up while stuck (or already in the hold-off) must unstick immediately,
 * before the following scroll event re-evaluates the 80px slack.
 */
export function applyTranscriptStickOnWheelUp(
  state: TranscriptStickState,
  deltaY: number,
): TranscriptStickState {
  if (deltaY < 0 && (state.stickToBottom || state.released)) {
    return { stickToBottom: false, released: true };
  }
  return state;
}

/**
 * Scroll after a wheel-up must not re-stick while still inside the 80px slack.
 * Re-arm when the user leaves that zone, or when they scroll down to the true end.
 */
export function applyTranscriptStickOnScroll(
  state: TranscriptStickState,
  distanceFromBottom: number,
  scrolledDown: boolean,
  jumpingToBottom = false,
): TranscriptStickState {
  // A jump-to-bottom request owns the camera until its virtual tail finishes
  // growing. Otherwise the first programmatic scroll event sees the old, too
  // small scrollHeight and looks like "user scrolled up", leaving the list halfway.
  if (jumpingToBottom) return { stickToBottom: true, released: false };
  if (state.released) {
    if (distanceFromBottom <= TRANSCRIPT_RESTICK_PX && scrolledDown) {
      return { stickToBottom: true, released: false };
    }
    if (distanceFromBottom >= TRANSCRIPT_NEAR_BOTTOM_PX) {
      return { stickToBottom: false, released: false };
    }
    return { stickToBottom: false, released: true };
  }
  return {
    stickToBottom: distanceFromBottom < TRANSCRIPT_NEAR_BOTTOM_PX,
    released: false,
  };
}

export function captureScrollSnap(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  stickToBottom = isNearTranscriptBottom(el),
  anchor?: TranscriptScrollAnchor,
): TranscriptScrollSnap {
  return {
    stickToBottom,
    scrollTop: Math.max(0, el.scrollTop),
    ...(anchor ? { anchor } : {}),
  };
}

/** Pick the last mounted transcript unit at or above the viewport top. */
export function captureScrollAnchor(
  units: readonly TranscriptAnchorRect[],
  scrollTop: number,
): TranscriptScrollAnchor | undefined {
  if (units.length === 0) return undefined;
  let anchor = units[0]!;
  for (const unit of units) {
    if (unit.top <= scrollTop + 0.5 && unit.top >= anchor.top) anchor = unit;
  }
  return {
    index: anchor.index,
    ...(anchor.key ? { key: anchor.key } : {}),
    offset: scrollTop - anchor.top,
  };
}

/** Resolve an anchor after cards above it have loaded or changed size. */
export function resolveScrollAnchorTop(
  anchor: TranscriptScrollAnchor | undefined,
  topForIndex: (index: number) => number | undefined,
): number | undefined {
  if (!anchor) return undefined;
  const top = topForIndex(anchor.index);
  if (top == null || !Number.isFinite(top)) return undefined;
  return Math.max(0, top + anchor.offset);
}

/**
 * Session tab positions outlive the mounted SessionView. Non-session surface
 * tabs (memo/doc/browser) unmount it, so a component-local ref used to lose
 * the illustrated tab's camera before the user returned.
 */
const TRANSCRIPT_SCROLL_SNAP_LIMIT = 120;
const transcriptScrollSnaps = new Map<string, TranscriptScrollSnap>();

export function rememberTranscriptScrollSnap(
  sessionId: string,
  snap: TranscriptScrollSnap,
) {
  transcriptScrollSnaps.delete(sessionId);
  transcriptScrollSnaps.set(sessionId, snap);
  while (transcriptScrollSnaps.size > TRANSCRIPT_SCROLL_SNAP_LIMIT) {
    const oldest = transcriptScrollSnaps.keys().next().value;
    if (oldest == null) break;
    transcriptScrollSnaps.delete(oldest);
  }
}

export function readTranscriptScrollSnap(
  sessionId: string,
): TranscriptScrollSnap | undefined {
  return transcriptScrollSnaps.get(sessionId);
}

/** Test helper â not used by the app. */
export function resetTranscriptScrollSnaps() {
  transcriptScrollSnaps.clear();
}

/**
 * First visit / last-seen-at-tail → pin to the live end.
 * Otherwise restore the pixel offset captured when leaving the tab.
 */
export function applyScrollSnap(
  el: { scrollTop: number; scrollHeight: number },
  snap: TranscriptScrollSnap | undefined,
  anchorTop?: number,
): "bottom" | "offset" {
  if (!snap || snap.stickToBottom) {
    el.scrollTop = el.scrollHeight;
    return "bottom";
  }
  el.scrollTop = Math.max(0, anchorTop ?? snap.scrollTop);
  return "offset";
}
