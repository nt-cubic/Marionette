/**
 * Stream pacer: the control law that turns arrived text into what a streaming
 * reply shows, frame by frame.
 *
 * Model output reaches the page in lumps — a backend throttle every 100ms, a
 * slow inference step every 300ms, bursts of tokens then silence. Shown as it
 * arrives, the reply jumps in steps; the pacer keeps a small backlog (the
 * cursor stays behind the arrived length) and releases from it every display
 * frame, so the text flows at the rate it really arrives instead of in the
 * shape it arrived.
 *
 * After Rune's "Adaptive Drip" (opencode-rune, crates/session-view/src/
 * line_reveal.rs), in JS string units instead of bytes:
 *
 * - the release rate follows an estimate of the arrival rate, with a desired
 *   backlog of a fraction of one arrival gap — so the lag is a few frames on
 *   an even stream and one gap on a bursty one, never a fixed delay;
 * - when the turn ends with text still held back, it drains linearly over
 *   DRAIN_MS rather than snapping;
 * - if the page could not run frames for STALL_SNAP_MS (hidden, frozen), the
 *   held-back text snaps instead of bursting;
 * - the cut lands on a word boundary and never leaves a bare block marker
 *   (`##`, ```` ``` ````, `1.`, `- `, a half-written table row) on screen.
 *
 * Pure state, no React, no timers: the caller drives `step()` once per frame.
 * scripts/verify-stream-pacer.mts runs it on a manual clock.
 */

/** How long text still held back drains once the turn ends. */
export const DRAIN_MS = 90;
/** No frame for this long while text is held back: snap instead of catching up. */
export const STALL_SNAP_MS = 250;

export type StreamPacerInput = {
  /** The whole text that has arrived. */
  text: string;
  /** The turn is still running. */
  live: boolean;
  now: number;
  /** Seconds since the step before; 0 when unknown. */
  dt: number;
  /** Show everything at once (reduced motion, a tab that is not on screen). */
  instant: boolean;
  /**
   * Characters per rendered line of the live block (measured in the DOM), 0
   * when unknown. With it, a fast stream releases one whole line per beat
   * instead of dribbling across several lines at once.
   */
  lineChars?: number;
};

export type StreamPacerStep = {
  /** The text to show now; `null` when it did not change since the previous step. */
  shown: string | null;
  /** Text is still held back: step again next frame. */
  pending: boolean;
};

type Phase = "streaming" | "draining" | "done";

export type StreamPacer = {
  phase: Phase;
  /** How much of the text is released, as a fraction of a character. */
  cursor: number;
  /** Release rate, string units per second. */
  rate: number;
  /** smoothed arrival rate, units per second. */
  arrivalRate: number;
  /** Smoothed gap between arrivals, seconds. */
  arrivalGap: number;
  lastLength: number;
  lastArrival: number;
  lastTick: number;
  shownLength: number;
  /** Earliest time the next whole-line release may land when line-paced. */
  lineNextAt: number;
  /** Length of the text when the drain started. */
  drainFrom: number;
  drainStarted: number;
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** One display frame: the time a step advances after the pacer stood still. */
const FRAME = 1 / 60;
/**
 * Most a streaming frame may reveal, in characters (~one visual line). The
 * reveal queues units in reading order; a burst bigger than a line would put
 * several lines in the queue and fade them together, which reads as "多行一起
 * 流出来" instead of line by line. The cap never slows a normal stream — at
 * 600 chars/s a frame only releases ten — it only flattens catch-up bursts.
 */
const MAX_STREAM_STEP = 56;
/**
 * How often a whole line may land when the stream is line-paced. A line's own
 * reveal (queue + 180ms fade) takes about this long, so roughly one line is on
 * screen at a time instead of a multi-line wash.
 */
const LINE_BEAT_MS = 150;

/** The first word of a new reply, so its card never opens empty. */
function initialSeed(text: string): number {
  let at = 0;
  // Leading whitespace, a block marker (`## `, `- `, `1. `) and its spaces.
  while (at < text.length && /[\s#*+>\d.)-]/.test(text[at]!)) at += 1;
  const cap = Math.min(at + 18, text.length);
  while (at < cap && !/\s/.test(text[at]!)) at += 1;
  return snapStreamSlice(text, at).length;
}

export function createStreamPacer(text: string, live: boolean, now: number, instant: boolean): StreamPacer {
  const seed = live && !instant && text.length <= 256 ? initialSeed(text) : text.length;
  const rate = clamp(text.length / 0.08, 60, 300);
  return {
    phase: live ? "streaming" : "done",
    cursor: seed,
    rate,
    arrivalRate: rate,
    arrivalGap: 0.065,
    lastLength: text.length,
    lastArrival: now,
    lastTick: now,
    shownLength: seed,
    lineNextAt: 0,
    drainFrom: seed,
    drainStarted: now,
  };
}

/** One step of the control law. Mutates and returns `pacer`. */
export function stepStreamPacer(pacer: StreamPacer, input: StreamPacerInput): StreamPacerStep {
  const { text, live, now } = input;
  const length = text.length;
  const release = (upto: number) => {
    const shown = snapStreamSlice(text, upto, pacer.shownLength);
    const changed = shown.length !== pacer.shownLength;
    pacer.cursor = Math.max(pacer.cursor, shown.length);
    pacer.shownLength = shown.length;
    return { shown: changed ? shown : null, pending: false };
  };

  const wasBehind = pacer.cursor < pacer.lastLength || (pacer.phase === "draining" && pacer.shownLength < pacer.lastLength);
  const stalled = wasBehind && now - pacer.lastTick > STALL_SNAP_MS;
  if (input.instant || length < pacer.lastLength || stalled) {
    // Nothing to pace: show it all. A shrink is a replacement, not an arrival.
    pacer.phase = live ? "streaming" : "done";
    pacer.lastLength = length;
    pacer.lastArrival = now;
    pacer.lastTick = now;
    pacer.cursor = length;
    return release(length);
  }

  if (length > pacer.lastLength) {
    const gap = clamp((now - pacer.lastArrival) / 1000, 0.016, 0.35);
    const instantRate = clamp((length - pacer.lastLength) / gap, 24, 2400);
    const weight = 1 - Math.exp(-gap / 0.28);
    pacer.arrivalRate += (instantRate - pacer.arrivalRate) * weight;
    pacer.arrivalGap = pacer.arrivalGap * 0.65 + gap * 0.35;
    pacer.lastArrival = now;
    pacer.lastLength = length;
  }

  if (live) {
    pacer.phase = "streaming";
  } else if (pacer.shownLength < length) {
    if (pacer.phase !== "draining") {
      pacer.drainFrom = pacer.shownLength;
      pacer.drainStarted = now;
    }
    pacer.phase = "draining";
  } else {
    pacer.phase = "done";
  }

  // A caught-up pacer was idle since the step before (it only steps while
  // text is held back): pace the newly arrived text by one frame, not by the
  // idle pause — at rate × pause the whole new chunk would land at once.
  const dt = wasBehind ? clamp(input.dt, 0, 0.1) : Math.min(input.dt, FRAME);
  pacer.lastTick = now;

  let target: number;
  if (pacer.phase === "streaming") {
    if (now - pacer.lastArrival > pacer.arrivalGap * 1.25 * 1000 && dt > 0) {
      // Nothing arrived for a while: the stream slowed, and so should the estimate.
      pacer.arrivalRate = Math.max(24, pacer.arrivalRate * Math.exp(-dt / 0.45));
    }
    // Text the cut held back (the rest of a word is still arriving) counts as
    // backlog too: otherwise the cursor creeps through that word and the
    // screen stands still for several frames.
    const backlog = Math.max(0, length - Math.min(pacer.cursor, pacer.shownLength));
    if (backlog > 0 && dt > 0) {
      const tau = clamp(pacer.arrivalGap * 1.45, 0.075, 0.26);
      // The buffer wanted between arrivals: a little under one arrival gap,
      // so a chunk is still being released when the next one lands. With a
      // smaller buffer the pacer ran dry between chunks and the text stood
      // still for three or four frames at a time (33ms stalls at a 100ms
      // cadence); with this one it shows something on every frame.
      const wanted = pacer.arrivalRate * clamp(pacer.arrivalGap * 0.9, 0.03, 0.16);
      const goal =
        backlog >= wanted
          ? pacer.arrivalRate + (backlog - wanted) / tau
          : Math.max((pacer.arrivalRate * backlog) / Math.max(8, wanted), backlog / tau, 18);
      const smooth = goal > pacer.rate ? 0.065 : 0.14;
      pacer.rate += (goal - pacer.rate) * (1 - Math.exp(-dt / smooth));
      pacer.cursor = Math.min(length, pacer.cursor + pacer.rate * dt);
    }
    target = Math.floor(pacer.cursor);
    // Line pacing: once a whole rendered line is waiting in the buffer, release
    // whole lines on a beat instead of dribbling across several lines at once.
    // The line width is measured from the live block (PacedMarkdown); without
    // it (or for short leftovers) the normal rate path runs.
    const lineChars = Math.floor(input.lineChars ?? 0);
    const backlogNow = length - pacer.shownLength;
    const linePaced = lineChars >= 8 && backlogNow >= lineChars;
    if (linePaced) {
      if (now >= pacer.lineNextAt) {
        const cut = snapStreamSlice(text, pacer.shownLength + lineChars, pacer.shownLength).length;
        target = cut > pacer.shownLength ? cut : pacer.shownLength;
        if (cut > pacer.shownLength) pacer.lineNextAt = now + LINE_BEAT_MS;
      } else {
        target = pacer.shownLength;
      }
    } else {
      // A catch-up burst bigger than a line would queue several lines into the
      // reveal at once and they would fade together. One line-ish per frame
      // keeps the reveal line by line (lib/wordSpans.ts queues in reading order)
      // while still far faster than any model's arrival rate.
      target = Math.max(
        pacer.shownLength,
        Math.min(target, pacer.shownLength + MAX_STREAM_STEP),
      );
    }
  } else if (pacer.phase === "draining") {
    // A turn that ends with several lines still buffered must not flash them
    // all at once: keep the line beat for whole lines, and only drain the last
    // partial line linearly (DRAIN_MS).
    const lineChars = Math.floor(input.lineChars ?? 0);
    const backlog = length - pacer.shownLength;
    if (lineChars >= 8 && backlog >= lineChars) {
      if (now >= pacer.lineNextAt) {
        const cut = snapStreamSlice(text, pacer.shownLength + lineChars, pacer.shownLength).length;
        target = cut > pacer.shownLength ? cut : pacer.shownLength;
        if (cut > pacer.shownLength) pacer.lineNextAt = now + LINE_BEAT_MS;
      } else {
        target = pacer.shownLength;
      }
      pacer.cursor = Math.max(pacer.cursor, target);
    } else {
      const done = clamp((now - pacer.drainStarted) / DRAIN_MS, 0, 1);
      const linear = pacer.drainFrom + (length - pacer.drainFrom) * done;
      pacer.cursor = clamp(Math.max(pacer.cursor, linear), 0, length);
      target = done >= 1 ? length : Math.floor(pacer.cursor);
    }
  } else {
    pacer.cursor = length;
    target = length;
  }

  if (target >= length && pacer.phase !== "streaming") {
    pacer.phase = "done";
  }
  const step = release(target);
  if (pacer.shownLength >= length && !live) pacer.phase = "done";
  // Step again while text is held back; a snapped cut can hold the cursor at
  // the same place for a frame (a bare marker), which is still progress pending.
  step.pending = pacer.cursor < length || pacer.shownLength < length;
  return step;
}

/** An English word's characters: the cut backs off to finish these as one. */
const ASCII_WORD = /[A-Za-z0-9_]/;
/**
 * How far the cut backs off to finish an English word. Whole words read as
 * finished (and, with the word fade, a word should appear complete and fade
 * in); past this many characters the cut falls mid-word, which keeps a long
 * token from standing still for half a second.
 */
const WORD_BACKOFF = 12;

/** `true` when the line is nothing a reader should see on its own: a marker whose block has not arrived. */
function isBareBlockPrefix(line: string): boolean {
  if (line === "") return true;
  if (/^#+$/.test(line) || /^`+$/.test(line) || /^~+$/.test(line)) return true;
  if (["-", "*", "+", ">", "|", "---", "***", "___"].includes(line)) return true;
  const stem = line.replace(/[.)]$/, "");
  return stem.length <= 4 && /^\d+$/.test(stem);
}

/**
 * The largest cut at or before `n` that reads as finished text: not inside a
 * surrogate pair, on a word boundary, and not leaving a bare block marker or a
 * half-written table row as the last line. Never below `floor`.
 */
export function snapStreamSlice(text: string, n: number, floor = 0): string {
  let at = clamp(Math.trunc(n), 0, text.length);
  const code = at < text.length ? text.charCodeAt(at) : 0;
  if (code >= 0xdc00 && code <= 0xdfff) at -= 1;

  // Inside an English word: wait for its end (up to a limit) so the word
  // appears whole and fades in. Dense scripts cut per character instead — a
  // whole run between two Chinese commas appearing at once is what reads as
  // chunky; one character at a time, each fading, is what Rune's grapheme
  // reveal looks like.
  if (at > 0 && at < text.length && ASCII_WORD.test(text[at - 1]!)) {
    let word = at;
    for (let steps = 0; steps < WORD_BACKOFF && word > 0; steps += 1) {
      if (!ASCII_WORD.test(text[word - 1]!)) break;
      word -= 1;
    }
    if (word > 0 && at - word < WORD_BACKOFF) at = word;
  }

  const lineStartOf = (before: number) => (before <= 0 ? 0 : text.lastIndexOf("\n", before - 1) + 1);

  // A table row that is still being written stays off screen until its line is
  // done — only while more text has arrived behind the cut. At the very end
  // of the text it is the live edge, and shows as it grows like any line.
  const writing = lineStartOf(at);
  if (
    at < text.length &&
    at - writing < 280 &&
    text.slice(writing, at).trimStart().startsWith("|")
  ) {
    at = Math.max(0, writing - 1);
  }

  // Each round drops the last line when it is not something to show on its own.
  for (;;) {
    let end = at;
    while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end -= 1;
    if (end === 0) return text.slice(0, floor);
    const lineStart = lineStartOf(end);
    const last = text.slice(lineStart, end).trim();
    // The line before a table row decides what it is: a row after a row is
    // table; a row after prose is a line that has not revealed itself yet.
    const afterProse = () => {
      let before = lineStart - 1;
      while (before > 0 && (text[before - 1] === " " || text[before - 1] === "\t")) before -= 1;
      return !text.slice(lineStartOf(before), before).trim().startsWith("|");
    };
    if (isBareBlockPrefix(last) || (last.startsWith("|") && last.length < 280 && afterProse())) {
      if (lineStart === 0) return text.slice(0, floor);
      at = Math.max(0, lineStart - 1);
      continue;
    }
    break;
  }
  return at < floor ? text.slice(0, floor) : text.slice(0, at);
}
