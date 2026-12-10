/**
 * Reveal units for the streaming fade: the port of Rune's streaming reveal
 * (`runtime/motion/reveal_phase.rs`), where the text arriving is revealed in
 * units that each fade in on their own clock (the chat's `.reveal(0.18)`), so
 * while a reply streams there are always a few units mid-fade and the text
 * settles like ink rather than appearing in steps.
 *
 * A unit is one element in the DOM, so a unit already on screen keeps its
 * element (and its alpha) while a new one mounts and plays its fade once:
 *
 * - a run of printable ASCII characters is one unit (an English word and its
 *   punctuation, as Rune's default word unit);
 * - any other grapheme — a CJK character, a full-width mark, an emoji cluster —
 *   is its own unit, the way Rune reveals dense scripts grapheme by grapheme
 *   (`RevealUnit::Grapheme`); a whole run between two Chinese commas fading as
 *   one block is what reads as chunky, not as sliding;
 * - whitespace is not a unit: it stays a text node, so wrapping never changes.
 *
 * **Stagger, as Rune's `RevealPhase` does it**: when many units arrive at once
 * (a fast stream releases a line or a paragraph in one commit), they do not all
 * start their fade in the same frame. Each gets a start time queued after the
 * previous unit, with a stagger that collapses as the queue grows — words
 * 20ms → 5.5ms (`pending / 24`), graphemes 20ms → 4ms (`pending / 48`) with a
 * 0.45s burst budget (`min(base, 0.45s / pending)`). The words of one wrapped
 * line therefore start within a few frames of each other and the line reads
 * whole, while the next line waits behind it — Rune's line-by-line reveal,
 * instead of an ever-moving rightward band. A unit whose start is still ahead
 * is invisible (`animation-fill-mode: both` + a delay).
 *
 * The schedule is kept per source offset for the life of the block: a re-render
 * (every paced frame) never restarts a fade or reorders a queued unit.
 *
 * A unit at or after `freshFrom` is a candidate. The caller passes the offset
 * the text had one fade ago, so a unit keeps its animation for the whole fade
 * instead of one frame. Code is left alone: its markers and glyph runs are not
 * text.
 */

export type HastNode = {
  type: string;
  value?: string;
  text?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start?: { offset?: number } };
};

/** Subtrees whose text is code, not prose: no fade in there. */
const SKIP = new Set(["code", "pre", "script", "style", "kbd", "samp"]);

/** Longest fade of a unit, matching `.md-w--fresh` (Rune's 0.18s default). */
export const WORD_FADE_MS = 180;

const ASCII_PRINTABLE = /^[\x21-\x7e]+$/;
const WHITESPACE = /^\s+$/;

type UnitKind = "word" | "grapheme";

export type ScheduledUnit = {
  /** Start time on the same clock as `WordRevealState.now`, in milliseconds. */
  start: number;
  /** `animation-delay` for the span, fixed when the unit was first wrapped. */
  delay: number;
};

/**
 * The live reveal schedule of one block (see the header). `now`, `queueEnd` and
 * `scheduled` are optional so a bare `{ freshFrom }` still works (tests, static
 * text): without a clock every candidate is simply fresh on mount.
 */
export type WordRevealState = {
  freshFrom: number;
  /** `performance.now()` of the render being transformed. */
  now?: number;
  /** Reduced motion: no schedule, no delay. */
  reduced?: boolean;
  /** When the last queued unit starts (milliseconds). */
  queueEnd?: number;
  /** Source offset → schedule; never removed while the block lives. */
  scheduled?: Map<number, ScheduledUnit>;
  /** Queued + newly arrived units in this transform: Rune's `pending`. */
  pendingBatch?: number;
  /**
   * The reveal fell more than a line behind the arrived text: the queue was
   * dropped and the rest lands opaque (a fast stream that outran the fade).
   */
  flooded?: boolean;
};

const segmenter: { segment(text: string): Iterable<{ segment: string; index: number }> } | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new (Intl as unknown as { Segmenter: new (locale?: string, options?: { granularity: string }) => { segment(text: string): Iterable<{ segment: string; index: number }> } }).Segmenter(undefined, {
        granularity: "grapheme",
      })
    : null;

/** Every unit of `value`, with whether it is a fade unit (vs. whitespace). */
function unitsOf(value: string): Array<{ text: string; unit: UnitKind | null; at: number }> {
  const out: Array<{ text: string; unit: UnitKind | null; at: number }> = [];
  let ascii: { text: string; at: number } | null = null;
  const flush = () => {
    if (ascii) {
      out.push({ text: ascii.text, unit: "word", at: ascii.at });
      ascii = null;
    }
  };
  const segments = segmenter
    ? segmenter.segment(value)
    : Array.from(value).map((segment, index) => ({ segment, index }));
  for (const { segment, index } of segments) {
    if (WHITESPACE.test(segment)) {
      flush();
      out.push({ text: segment, unit: null, at: index });
    } else if (ASCII_PRINTABLE.test(segment)) {
      ascii = ascii ? { text: ascii.text + segment, at: ascii.at } : { text: segment, at: index };
    } else {
      flush();
      out.push({ text: segment, unit: "grapheme", at: index });
    }
  }
  flush();
  return out;
}

/** Rune's adaptive stagger for one newly queued unit (milliseconds). */
function staggerMs(kind: UnitKind, pending: number): number {
  if (kind === "word") {
    const k = Math.min(1, pending / 24);
    return 20 + (5.5 - 20) * k;
  }
  const k = Math.min(1, pending / 48);
  const base = 20 + (4 - 20) * k;
  return pending > 1 ? Math.min(base, 450 / pending) : base;
}

/**
 * The span's schedule for `offset`: the stored one while it is still fading or
 * queued, a new slot behind the queue when it just joined, or `null` when this
 * unit is not (or no longer) fading. Mutates `state` only to queue a new unit.
 */
function scheduleOf(state: WordRevealState, offset: number, kind: UnitKind): ScheduledUnit | null {
  const now = state.now;
  const scheduled = state.scheduled;
  if (now == null || !scheduled) return null;
  const existing = scheduled.get(offset);
  if (existing) return now < existing.start + WORD_FADE_MS ? existing : null;
  if (state.reduced || offset < state.freshFrom) return null;
  // The whole batch's size is known before the first unit is queued (Rune's
  // `pending`), so a big burst divides its budget across every unit instead of
  // giving the first ones the slow stagger and the rest a fast one.
  const pending = state.pendingBatch ?? 1;
  const start = Math.max(now, state.queueEnd ?? now);
  state.queueEnd = start + staggerMs(kind, pending);
  const unit = { start, delay: start - now };
  scheduled.set(offset, unit);
  return unit;
}

/** Units that would be queued by this transform (see `WordRevealState.pendingBatch`). */
function countFreshUnits(node: HastNode, freshFrom: number, scheduled: Map<number, ScheduledUnit>): number {
  const children = node.children;
  if (!children || children.length === 0) return 0;
  let count = 0;
  for (const child of children) {
    if (child.type === "element" && child.tagName && SKIP.has(child.tagName)) continue;
    if (child.type === "text" && child.value) {
      const base = child.position?.start?.offset ?? -1;
      if (base < 0) continue;
      for (const unit of unitsOf(child.value)) {
        if (unit.unit && base + unit.at >= freshFrom && !scheduled.has(base + unit.at)) count += 1;
      }
      continue;
    }
    count += countFreshUnits(child, freshFrom, scheduled);
  }
  return count;
}

/** Wrap every reveal unit under `node` in a span. */
export function wrapWords(node: HastNode, fresh: number): void;
export function wrapWords(node: HastNode, state: WordRevealState): void;
export function wrapWords(node: HastNode, fresh: number | WordRevealState): void {
  const state = typeof fresh === "number" ? null : fresh;
  const freshFrom = typeof fresh === "number" ? fresh : fresh.freshFrom;
  const children = node.children;
  if (!children || children.length === 0) return;
  const next: HastNode[] = [];
  for (const child of children) {
    if (child.type === "element" && child.tagName && SKIP.has(child.tagName)) {
      next.push(child);
      continue;
    }
    if (child.type === "text" && child.value) {
      const base = child.position?.start?.offset ?? -1;
      for (const unit of unitsOf(child.value)) {
        if (!unit.unit) {
          next.push({ type: "text", value: unit.text });
          continue;
        }
        const offset = base >= 0 ? base + unit.at : -1;
        const live = state != null && state.scheduled != null && state.now != null;
        const schedule = live && offset >= 0 ? scheduleOf(state, offset, unit.unit) : null;
        // A unit keeps its span for the whole fade; the class leaves only once
        // the fade is over, even if it started late in a burst queue. Without a
        // clock (static text, tests) "fresh" is just the offset rule.
        const isFresh = live
          ? schedule != null || (state.reduced === true && offset >= freshFrom)
          : offset >= freshFrom;
        const properties: Record<string, unknown> = {
          className: isFresh ? ["md-w", "md-w--fresh"] : ["md-w"],
        };
        if (schedule && schedule.delay > 0.5) {
          properties.style = `animation-delay: ${schedule.delay.toFixed(1)}ms`;
        }
        next.push({
          type: "element",
          tagName: "span",
          properties,
          children: [{ type: "text", value: unit.text }],
        });
      }
      continue;
    }
    if (state) wrapWords(child, state);
    else wrapWords(child, freshFrom);
    next.push(child);
  }
  node.children = next;
}

/**
 * Rehype plugin reading the reveal state when the tree is transformed: the
 * plugin list keeps its identity across frames while the state moves, so a
 * block re-parses without its plugins churning.
 */
export function makeWordSpansPlugin(state: WordRevealState) {
  return () => (tree: unknown) => {
    const node = tree as HastNode;
    if (state.scheduled && state.now != null && !state.reduced) {
      let queued = 0;
      for (const unit of state.scheduled.values()) {
        if (unit.start > state.now) queued += 1;
      }
      state.pendingBatch = queued + countFreshUnits(node, state.freshFrom, state.scheduled);
    }
    wrapWords(node, state);
  };
}
