/**
 * Reveal units for the streaming fade: a port of Rune's streaming word reveal
 * (`rune/src/runtime/motion/reveal_phase.rs`, opencode-rune's chat uses it
 * with the default `RevealUnit::Word` and a 0.18s fade).
 *
 * The rules, as Rune has them:
 *
 * - **A unit is a whitespace-delimited word.** Any run of non-whitespace is
 *   one unit — an English word with its punctuation, and equally a whole run
 *   of Chinese up to the next space. Whitespace is a plain text node, so
 *   wrapping never changes.
 * - **A word continuing across the old end keeps its time.** A unit is keyed
 *   by its start offset; text appended to it lands inside the same span and
 *   simply shares its alpha. Once a word's fade is over, what keeps arriving
 *   in it appears at once. That is why Chinese, which has no spaces, does not
 *   flicker character by character: a paragraph fades in once as it opens,
 *   then the stream drips into it quietly — the only motion left is the
 *   pacer's steady per-frame release.
 * - **New words queue in reading order, with a stagger that collapses** as
 *   the queue grows: 20ms → 5.5ms (`pending / 24`). The first new word of a
 *   commit starts with the newest word already queued, not after it.
 * - **The chain across blocks is bounded**: a new block's words queue behind
 *   the newest word of the window only while that word is less than one fade
 *   ahead; past that they start now. Text never sits invisible behind a long
 *   queue, so a fast stream stays fast.
 *
 * A unit whose start is still ahead is invisible (`animation-fill-mode: both`
 * + a delay fixed when it was first wrapped). The schedule is kept per source
 * offset for the life of the block, so a re-render (every paced frame) never
 * restarts a fade. Code is left alone: its glyph runs are not prose.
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

/** A unit's fade, matching `.md-w--fresh` (Rune's chat: `WORD_FADE_S` 0.18). */
export const WORD_FADE_MS = 180;
/** Rune's word stagger: slow when few words wait, fast when many do. */
const STAGGER_MAX_MS = 20;
const STAGGER_MIN_MS = 5.5;
const STAGGER_FULL_AT = 24;

const WHITESPACE_RUN = /\s+|\S+/g;

/**
 * The window's chain of streaming words (Rune's `RevealChain`): when the
 * newest queued word starts. Shared by every block of one message so a burst
 * spanning paragraphs fades them one after another.
 */
export type RevealChain = { until: number };

/** Where the next block's first word may start (Rune's `RevealChain::start`). */
export function chainStart(chain: RevealChain | undefined, now: number): number {
  if (!chain) return now;
  return chain.until - now > WORD_FADE_MS ? now : Math.max(chain.until, now);
}

export type ScheduledUnit = {
  /** Start time on the same clock as `WordRevealState.now`, in milliseconds. */
  start: number;
  /** `animation-delay` for the span, fixed when the unit was first wrapped. */
  delay: number;
};

/**
 * The live reveal schedule of one block. `now` and `scheduled` are optional so
 * a bare `{ freshFrom }` still works (tests, static text): without a clock every
 * unit starting at or after `freshFrom` is simply fresh.
 */
export type WordRevealState = {
  /** Units starting at or after this offset are new; earlier ones are kept. */
  freshFrom: number;
  /** `performance.now()` of the render being transformed. */
  now?: number;
  /** Reduced motion: nothing fades. */
  reduced?: boolean;
  /** Source offset → schedule; a unit is dropped once its fade is over. */
  scheduled?: Map<number, ScheduledUnit>;
  /** The message's chain, shared across its blocks. */
  chain?: RevealChain;
  /** Next start to hand out in this transform, and its stagger (internal). */
  nextStart?: number;
  stagger?: number;
};

/** Every unit of a text node's value: words and the whitespace between them. */
function unitsOf(value: string): Array<{ text: string; word: boolean; at: number }> {
  const out: Array<{ text: string; word: boolean; at: number }> = [];
  for (const match of value.matchAll(WHITESPACE_RUN)) {
    out.push({ text: match[0], word: !/^\s/.test(match[0]), at: match.index ?? 0 });
  }
  return out;
}

/** Rune's word stagger for `pending` words waiting (milliseconds). */
export function staggerMs(pending: number): number {
  const k = Math.min(1, pending / STAGGER_FULL_AT);
  return STAGGER_MAX_MS + (STAGGER_MIN_MS - STAGGER_MAX_MS) * k;
}

/** New words this transform will schedule (Rune's `starts.len()`). */
function countNewWords(node: HastNode, state: WordRevealState): number {
  const children = node.children;
  if (!children) return 0;
  let count = 0;
  for (const child of children) {
    if (child.type === "element" && child.tagName && SKIP.has(child.tagName)) continue;
    if (child.type === "text" && child.value) {
      const base = child.position?.start?.offset ?? -1;
      if (base < 0) continue;
      for (const unit of unitsOf(child.value)) {
        const offset = base + unit.at;
        if (unit.word && offset >= state.freshFrom && !state.scheduled?.has(offset)) count += 1;
      }
      continue;
    }
    count += countNewWords(child, state);
  }
  return count;
}

/**
 * Prepare one commit's schedule (Rune's `RevealPhase::commit`, word unit):
 * drop finished words, size the stagger from everything still waiting, and
 * place the first new word.
 */
function beginCommit(node: HastNode, state: WordRevealState): void {
  const now = state.now;
  const scheduled = state.scheduled;
  if (now == null || !scheduled) return;
  let own = now;
  let waiting = 0;
  for (const [offset, unit] of scheduled) {
    if (now - unit.start >= WORD_FADE_MS) scheduled.delete(offset);
    else {
      own = Math.max(own, unit.start);
      if (unit.start > now) waiting += 1;
    }
  }
  const fresh = state.reduced ? 0 : countNewWords(node, state);
  if (fresh === 0) {
    state.nextStart = undefined;
    return;
  }
  const chainAt = chainStart(state.chain, now);
  const queued = Math.max(0, (chainAt - now) / STAGGER_MIN_MS);
  const stagger = staggerMs(waiting + fresh + queued);
  state.stagger = stagger;
  state.nextStart = chainAt > own ? chainAt + stagger : own;
}

/**
 * The span's schedule for the word starting at `offset`: its stored one while
 * it still fades, a new slot when it just arrived, or `null` when it is old.
 */
function scheduleOf(state: WordRevealState, offset: number): ScheduledUnit | null {
  const now = state.now;
  const scheduled = state.scheduled;
  if (now == null || !scheduled) return null;
  const existing = scheduled.get(offset);
  if (existing) return now < existing.start + WORD_FADE_MS ? existing : null;
  if (state.reduced || offset < state.freshFrom || state.nextStart == null) return null;
  const start = state.nextStart;
  state.nextStart = start + (state.stagger ?? 0);
  const unit = { start, delay: start - now };
  scheduled.set(offset, unit);
  if (state.chain) state.chain.until = Math.max(state.chain.until, start);
  return unit;
}

/** Wrap every prose word under `node` in a span. */
export function wrapWords(node: HastNode, fresh: number): void;
export function wrapWords(node: HastNode, state: WordRevealState): void;
export function wrapWords(node: HastNode, fresh: number | WordRevealState): void {
  const state: WordRevealState = typeof fresh === "number" ? { freshFrom: fresh } : fresh;
  const clocked = state.scheduled != null && state.now != null;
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
        if (!unit.word) {
          next.push({ type: "text", value: unit.text });
          continue;
        }
        const offset = base >= 0 ? base + unit.at : -1;
        const schedule = clocked && offset >= 0 ? scheduleOf(state, offset) : null;
        const isFresh = clocked ? schedule != null : offset >= state.freshFrom;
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
    wrapWords(child, state);
    next.push(child);
  }
  node.children = next;
}

/**
 * Rehype plugin reading the reveal state when the tree is transformed: the
 * plugin keeps its identity across frames while the state moves, so a block
 * re-parses without its plugin list churning.
 */
export function makeWordSpansPlugin(state: WordRevealState) {
  return () => (tree: unknown) => {
    const node = tree as HastNode;
    beginCommit(node, state);
    wrapWords(node, state);
  };
}
