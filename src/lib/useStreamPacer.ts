/**
 * Frame-driven adapter for the stream pacer (`lib/streamPacer.ts`): feed it
 * the arrived text, render what it releases.
 *
 * The state lives in the card, not in the session rail: a paced step
 * re-renders this card only, once per display frame, and never touches the
 * transcript. Text still reaches disk and the transcript as it arrives — only
 * what this card shows is paced.
 *
 * The steps run in `requestAnimationFrame` and commit with `flushSync`, so a
 * release lands in the frame it was computed for, before that frame's paint.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { prefersReducedMotion } from "./reducedMotion";
import { createStreamPacer, stepStreamPacer, type StreamPacer } from "./streamPacer";

/** A single block larger than this re-parses too slowly to do it every frame. */
const LIVE_BLOCK_MAX = 1600;
/** Text already on screen when a card mounts again, beyond which it is not replayed. */
const RESUME_MAX = 400;

/**
 * Whether this text may be held back at all. Never under reduced motion. While
 * the turn runs, only while the block that is growing stays small enough to be
 * parsed again each frame (the blocks before it are not parsed again — see
 * markdownBlocks.ts); past that the rest of the reply shows as it arrives.
 */
export function pacingEnabled(text: string, live: boolean): boolean {
  if (text.length === 0 || prefersReducedMotion()) return false;
  return !live || text.length - text.lastIndexOf("\n\n") <= LIVE_BLOCK_MAX;
}

/**
 * Longest text of each message shown so far. A card can unmount while its
 * reply streams (scrolled out of the virtual window, a tab switch); when it
 * mounts again it continues from there instead of streaming it all again.
 */
const shownLengths = new Map<string, number>();
const SHOWN_CAP = 1024;

function rememberShown(messageKey: string, length: number): void {
  shownLengths.delete(messageKey);
  shownLengths.set(messageKey, length);
  while (shownLengths.size > SHOWN_CAP) {
    const oldest = shownLengths.keys().next().value;
    if (oldest == null) break;
    shownLengths.delete(oldest);
  }
}

/** Test helper — not used by the app. */
export function forgetShownStreams(): void {
  shownLengths.clear();
}

type Held = {
  pacer: StreamPacer;
  /** What the card shows, for `text`. */
  shown: string;
  text: string;
  frame: number;
  /** When the pacer last stepped: the next step's time is measured from here. */
  tickAt: number;
  /** The card started from nothing: its first words may fade in on mount. */
  freshMount: boolean;
};

export type StreamPacerView = {
  /** What this card shows now. */
  shown: string;
  /** The card began from nothing (a reply that started here, not a restore). */
  freshMount: boolean;
};

export function useStreamPacer(
  text: string,
  live: boolean,
  messageKey: string,
  /**
   * Catch-up after the page was hidden (lib/revealCatchUp.ts): what arrived
   * while nobody was looking is shown at once, never replayed. A card that
   * mounts during catch-up starts with all of it; a card that grows during
   * catch-up snaps the jump. Once the window closes, new text streams again.
   */
  settle = false,
): StreamPacerView {
  const pacing = pacingEnabled(text, live);
  const [, commit] = useState(0);
  const held = useRef<Held | null>(null);
  if (!held.current) {
    const seen = Math.min(shownLengths.get(messageKey) ?? 0, text.length);
    // Mounting into a reply that is already on screen: continue from what was
    // shown. A lot held back at once (a reply this page never showed, or one
    // that is finished) is shown, not replayed.
    const start = settle ? text.length : live && text.length - seen <= RESUME_MAX ? seen : text.length;
    const pacer = createStreamPacer(text, live, performance.now(), true);
    pacer.cursor = start;
    pacer.shownLength = start;
    held.current = {
      pacer,
      shown: text.slice(0, start),
      text,
      frame: 0,
      tickAt: performance.now(),
      freshMount: !settle && live && start === 0,
    };
    // The settled card has shown all of it; a later remount (virtual window,
    // tab switch) must continue from there, not from a pre-minimize length.
    if (settle) rememberShown(messageKey, start);
  }
  const state = held.current;

  useLayoutEffect(() => {
    if (!text.startsWith(state.text)) {
      // Not a continuation: the message was replaced. Start over from all of it.
      state.pacer = createStreamPacer(text, live, performance.now(), true);
      state.shown = text;
      state.tickAt = performance.now();
      rememberShown(messageKey, text.length);
    }
    const step = (inFrame: boolean) => {
      const now = performance.now();
      const result = stepStreamPacer(state.pacer, {
        text,
        live,
        now,
        dt: (now - state.tickAt) / 1000,
        // After the turn, text that is still held back drains; only reduced
        // motion and a block too large to parse per frame show everything now.
        // Catch-up is the third case: the page was hidden while this text
        // arrived, so it is already old news and lands in one piece.
        instant: settle || (!pacing && live),
      });
      state.tickAt = now;
      state.text = text;
      if (result.shown !== null && result.shown !== state.shown) {
        state.shown = result.shown;
        rememberShown(messageKey, state.pacer.shownLength);
        if (inFrame) flushSync(() => commit((count) => count + 1));
        else commit((count) => count + 1);
      }
      state.frame = result.pending ? requestAnimationFrame(() => step(true)) : 0;
    };
    // Inside the commit: a step that releases re-renders before the paint.
    step(false);
    return () => {
      if (state.frame) cancelAnimationFrame(state.frame);
      state.frame = 0;
    };
  }, [live, messageKey, pacing, settle, state, text]);

  // Until a step has run for a new text, the card shows what it showed.
  // Catch-up never waits a frame: the settled text is the final state.
  return {
    shown: settle ? text : pacing && text.startsWith(state.text) ? state.shown : text,
    freshMount: state.freshMount,
  };
}
