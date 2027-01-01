/** Slack while already stuck: layout jitter / streaming growth stay pinned. */
export const TRANSCRIPT_NEAR_BOTTOM_PX = 80;
/**
 * After an explicit scroll-up, only the true end re-arms stick.
 * Must stay smaller than one mouse-wheel notch and larger than sub-pixel noise.
 */
export const TRANSCRIPT_RESTICK_PX = 8;

const GLIDE_OMEGA = (2 * Math.PI) / 0.32;
const GLIDE_LAND = 0.1;

/** Keep subpixel spring progress independently of the pixel grid. WebView2
 * rounds scrollTop on assignment. Only motion since our last write (for
 * example a row measurement) should feed back into the next step. */
export function stepBottomGlide(
  at: number, velocity: number, lastWrite: number, actual: number, target: number, dt: number,
) {
  const x = at + (actual - lastWrite) - target;
  const decay = Math.exp(-GLIDE_OMEGA * dt);
  const slope = velocity + GLIDE_OMEGA * x;
  const nextVelocity = (velocity - GLIDE_OMEGA * slope * dt) * decay;
  const displacement = (x + slope * dt) * decay;
  if (displacement >= 0 || (Math.abs(displacement) < GLIDE_LAND && Math.abs(nextVelocity) < 40 * GLIDE_LAND)) {
    return { at: target, velocity: 0, landed: true };
  }
  return { at: Math.max(0, target + displacement), velocity: nextVelocity, landed: false };
}

/**
 * Following the end of the list (2026-12-17): the last line always sits right
 * on the composer. Content that arrives grows out from under that edge and the
 * view follows it on a critically damped spring, so lines that keep coming
 * make one continuous movement and a single card one eased one. The room
 * under the content is therefore zero, with one exception: content that got
 * shorter (a card folding) leaves the view where it is for a moment, because
 * the next lines usually fill the gap; if they do not, the view glides back.
 */
export type FollowState = {
  /** The list's scrollTop, unrounded. */
  at: number;
  /** px/s */
  velocity: number;
  /** Seconds the view has been showing empty room under the content. */
  emptyFor: number;
};

/** Most room the list may show under its content before the view goes back to it. */
export function followRoomLimit(clientHeight: number): number {
  return Math.round(clientHeight * 0.75);
}

const FOLLOW_OMEGA = 8;
const REFILL_WAIT = 0.25;

const followEnd = (natural: number, clientHeight: number) => Math.max(0, natural - clientHeight);

/** Whether the last line sits on the composer already. */
export function followAtRest(state: FollowState, natural: number, clientHeight: number): boolean {
  return Math.abs(followEnd(natural, clientHeight) - state.at) <= 0.5 && state.velocity === 0;
}

export function stepFollow(
  state: FollowState,
  input: { natural: number; clientHeight: number; dt: number },
): FollowState {
  const { natural, clientHeight, dt } = input;
  if (dt <= 0) return state;
  const end = followEnd(natural, clientHeight);
  const gap = end - state.at;
  const emptyFor = gap < -0.5 ? state.emptyFor + dt : 0;
  const pull = gap < 0 && emptyFor < REFILL_WAIT ? 0 : gap;
  const velocity =
    state.velocity + (FOLLOW_OMEGA * FOLLOW_OMEGA * pull - 2 * FOLLOW_OMEGA * state.velocity) * dt;
  const at = state.at + velocity * dt;
  // Land: never past the end, and no endless last pixel.
  const passed = gap >= 0 ? at >= end : velocity < 0 && at <= end;
  if (passed || (Math.abs(end - at) < 1 && Math.abs(velocity) < 12)) {
    return { at: end, velocity: 0, emptyFor: 0 };
  }
  return { at, velocity, emptyFor };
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
 * Keep a clicked activity tally at the same viewport Y while its details fold
 * above it: if the summary drifted `drift` pixels, move the scroll offset by
 * the same amount (clamped at the list's top edge).
 */
export function foldAnchorScrollTop(scrollTop: number, drift: number): number {
  return Math.max(0, scrollTop + drift);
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

/**
 * One-shot "send without scrolling": the next own send from this session
 * must not pull a scrolled-up reader back to the live tail (Alt+Shift+Enter
 * or Shift+click Send). TranscriptView consumes it when awaitingFirstChunk
 * flips for the new turn.
 */
const holdNextSendScrollSessions = new Set<string>();

export function holdNextSendScroll(sessionId: string): void {
  if (sessionId) holdNextSendScrollSessions.add(sessionId);
}

export function consumeHoldNextSendScroll(sessionId: string): boolean {
  return holdNextSendScrollSessions.delete(sessionId);
}

export function clearHoldNextSendScroll(sessionId: string): void {
  holdNextSendScrollSessions.delete(sessionId);
}

/** Test helper — not used by the app. */
export function resetHoldNextSendScroll(): void {
  holdNextSendScrollSessions.clear();
}
