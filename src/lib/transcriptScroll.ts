/** Slack while already stuck: layout jitter / streaming growth stay pinned. */
export const TRANSCRIPT_NEAR_BOTTOM_PX = 80;
/**
 * After an explicit scroll-up, only the true end re-arms stick.
 * Must stay smaller than one mouse-wheel notch and larger than sub-pixel noise.
 */
export const TRANSCRIPT_RESTICK_PX = 8;

/**
 * Paged-headroom streaming scroll (2026-12-15):
 * Instead of pushing the viewport up pixel-by-pixel on every wrapped line
 * (which makes the whole page feel like a moving escalator), open one calm
 * page of headroom once the live tail approaches the bottom edge, then keep
 * `scrollHeight` and `scrollTop` motionless while words fade into that space.
 */
export const PAGED_SCROLL_TRIGGER_PX = 48;
export const PAGED_SCROLL_MIN_STEP_PX = 160;
export const PAGED_SCROLL_MAX_STEP_PX = 400;
export const PAGED_SCROLL_VIEWPORT_FRACTION = 0.45;

export type PagedHeadroomInput = {
  /** Content height excluding the bottom spacer (`el.scrollHeight - currentSpare`). */
  naturalHeight: number;
  /** Visible viewport height (`el.clientHeight`). */
  clientHeight: number;
  /** Current floor (`naturalHeight + spare`) held by the active page; 0 when inactive. */
  floor: number;
  /** True while a turn is actively streaming. */
  streaming: boolean;
};

export type PagedHeadroomResult = {
  /** Next floor to remember (0 when no headroom page is held). */
  floor: number;
  /** Pixel height to assign to the bottom spacer. */
  spare: number;
  /** True when the caller should advance scrollTop to the bottom. */
  shouldScrollToBottom: boolean;
};

export function pagedScrollStep(clientHeight: number): number {
  if (!Number.isFinite(clientHeight) || clientHeight <= 0) return PAGED_SCROLL_MIN_STEP_PX;
  const raw = Math.round(clientHeight * PAGED_SCROLL_VIEWPORT_FRACTION);
  return Math.max(PAGED_SCROLL_MIN_STEP_PX, Math.min(PAGED_SCROLL_MAX_STEP_PX, raw));
}

export function stepPagedHeadroom(input: PagedHeadroomInput): PagedHeadroomResult {
  const { naturalHeight, clientHeight, floor, streaming } = input;
  if (!streaming) {
    // Keep any leftover post-turn headroom steady so footer reveal / late
    // layout never yanks the finished answer under the reader's eyes.
    if (floor > 0) {
      const spare = Math.max(0, Math.round(floor - naturalHeight));
      if (spare > 0) {
        return { floor, spare, shouldScrollToBottom: false };
      }
      return { floor: 0, spare: 0, shouldScrollToBottom: true };
    }
    return { floor: 0, spare: 0, shouldScrollToBottom: true };
  }

  // Short conversation still fits comfortably above the bottom trigger.
  if (floor === 0 && naturalHeight <= clientHeight - PAGED_SCROLL_TRIGGER_PX) {
    return { floor: 0, spare: 0, shouldScrollToBottom: false };
  }

  const remaining = floor - naturalHeight;
  if (floor > 0 && remaining >= PAGED_SCROLL_TRIGGER_PX) {
    // Inside the current page: shrink spacer by the exact growth so the
    // viewport stands still while paced words fade in.
    return { floor, spare: Math.round(remaining), shouldScrollToBottom: false };
  }

  // Reached the bottom trigger: flip one discrete page of headroom at once.
  const step = pagedScrollStep(clientHeight);
  const nextFloor = Math.round(naturalHeight + step);
  return { floor: nextFloor, spare: step, shouldScrollToBottom: true };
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
