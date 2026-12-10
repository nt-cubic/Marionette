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
 * A unit whose start is at or after `freshFrom` gets the fresh class. The
 * caller passes the offset the text had one fade ago, so a unit keeps its
 * class — and with it its running animation — for the whole fade instead of
 * one frame. Code is left alone: its markers and glyph runs are not text.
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

const segmenter: { segment(text: string): Iterable<{ segment: string; index: number }> } | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new (Intl as unknown as { Segmenter: new (locale?: string, options?: { granularity: string }) => { segment(text: string): Iterable<{ segment: string; index: number }> } }).Segmenter(undefined, {
        granularity: "grapheme",
      })
    : null;

/** Every unit of `value`, with whether it is a fade unit (vs. whitespace). */
function unitsOf(value: string): Array<{ text: string; unit: boolean; at: number }> {
  const out: Array<{ text: string; unit: boolean; at: number }> = [];
  let ascii: { text: string; at: number } | null = null;
  const flush = () => {
    if (ascii) {
      out.push({ text: ascii.text, unit: true, at: ascii.at });
      ascii = null;
    }
  };
  const segments = segmenter
    ? segmenter.segment(value)
    : Array.from(value).map((segment, index) => ({ segment, index }));
  for (const { segment, index } of segments) {
    if (WHITESPACE.test(segment)) {
      flush();
      out.push({ text: segment, unit: false, at: index });
    } else if (ASCII_PRINTABLE.test(segment)) {
      ascii = ascii ? { text: ascii.text + segment, at: ascii.at } : { text: segment, at: index };
    } else {
      flush();
      out.push({ text: segment, unit: true, at: index });
    }
  }
  flush();
  return out;
}

/** Wrap every reveal unit under `node` in a span; `freshFrom` marks the newest. */
export function wrapWords(node: HastNode, freshFrom: number): void {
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
        const fresh = base >= 0 && base + unit.at >= freshFrom;
        next.push({
          type: "element",
          tagName: "span",
          properties: { className: fresh ? ["md-w", "md-w--fresh"] : ["md-w"] },
          children: [{ type: "text", value: unit.text }],
        });
      }
      continue;
    }
    wrapWords(child, freshFrom);
    next.push(child);
  }
  node.children = next;
}

/**
 * Rehype plugin reading the fresh offset from `state` when the tree is
 * transformed: the plugin list keeps its identity across frames while the
 * offset moves, so a block re-parses without its plugins churning.
 */
export function makeWordSpansPlugin(state: { freshFrom: number }) {
  return () => (tree: unknown) => {
    wrapWords(tree as HastNode, state.freshFrom);
  };
}
