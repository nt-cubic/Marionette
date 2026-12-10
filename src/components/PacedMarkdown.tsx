/**
 * A streaming reply, shown at the pace of the display instead of in the shape
 * it arrived in (lib/streamPacer.ts): model output reaches the page in lumps,
 * and this card releases them every frame.
 *
 * Only what the card shows is paced. The transcript, the disk and everything
 * else still get the text as it arrives — nothing here writes back.
 *
 * Two speeds, two behaviours:
 *
 * - A slow / even stream keeps Rune's per-unit fade: words and graphemes
 *   settle in reading order (lib/wordSpans.ts).
 * - A stream that gets more than a rendered line ahead of the screen is
 *   *fast*: the text the model already produced is shown at once, whole and
 *   opaque, instead of trickling in behind an invisible reveal queue. The
 *   threshold is the live block's measured line width (a reply column's spans
 *   grouped by their top edge), latched for the message.
 */
import { memo, useLayoutEffect, useRef, useState } from "react";
import { useStreamPacer } from "../lib/useStreamPacer";
import { MarkdownBody } from "./MarkdownBody";

/** Re-measure at most this often; line width changes slowly. */
const MEASURE_MS = 150;

export const PacedMarkdown = memo(function PacedMarkdown({
  text,
  live,
  messageKey,
  className,
}: {
  text: string;
  /** The turn that produces this text is still running. */
  live: boolean;
  /** Stable across remounts of the card: what was shown is remembered under it. */
  messageKey: string;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [lineChars, setLineChars] = useState(0);
  const lastMeasure = useRef(0);
  // Fast is latched: once this message outran a line, it stays direct until the
  // message changes. Toggling per frame would flip the span structure and
  // re-parse the block over and over.
  const fastRef = useRef<{ key: string; fast: boolean }>({ key: messageKey, fast: false });
  if (fastRef.current.key !== messageKey) fastRef.current = { key: messageKey, fast: false };
  const { shown, freshMount } = useStreamPacer(text, live, messageKey, fastRef.current.fast);
  if (live && lineChars >= 8 && text.length - shown.length >= lineChars) {
    fastRef.current.fast = true;
  }
  const fast = fastRef.current.fast;
  // The tail patch and the word fade stay active until the last held-back
  // words have drained, not just until the turn ends. `is-streaming` carries
  // that state; no cursor is drawn — the fade is the only motion (Rune's
  // chat has no visible caret either).
  const streaming = live || shown.length < text.length;

  // A first estimate before any line can be measured: this reply's column
  // width over its font size (a CJK glyph is about one em). It seeds the fast
  // threshold before spans exist; the measurement below refines it.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const width = root.getBoundingClientRect().width;
    const fontSize = Number.parseFloat(getComputedStyle(root).fontSize) || 14;
    if (width <= 0) return;
    const estimate = Math.min(200, Math.max(12, Math.round(width / fontSize)));
    setLineChars((current) => (current === 0 ? estimate : current));
  }, []);

  useLayoutEffect(() => {
    if (!streaming || fast) return;
    const now = performance.now();
    if (now - lastMeasure.current < MEASURE_MS) return;
    const root = rootRef.current;
    if (!root) return;
    // The live block is the last one with text; older blocks never change.
    const blocks = Array.from(root.children).filter(
      (el) => (el.textContent ?? "").trim().length > 0,
    );
    const block = blocks[blocks.length - 1];
    if (!block) return;
    // Words are spans; their rounded top groups them into visual lines. The
    // longest group is a full line, which is the width the pacer wants. A
    // single line is not yet a full one, so wait for two.
    const lineLengths = new Map<number, number>();
    for (const span of block.querySelectorAll<HTMLElement>(".md-w")) {
      const top = Math.round(span.getBoundingClientRect().top);
      lineLengths.set(top, (lineLengths.get(top) ?? 0) + (span.textContent?.length ?? 0));
    }
    if (lineLengths.size < 2) return;
    const longest = Math.max(...lineLengths.values());
    if (longest < 12) return;
    lastMeasure.current = now;
    const next = Math.min(200, Math.max(12, Math.round(longest)));
    setLineChars((current) => (Math.abs(current - next) >= 3 ? next : current));
  }, [fast, shown, streaming]);

  return (
    <MarkdownBody
      text={shown}
      immediate
      streaming={streaming}
      wordFade={!fast}
      fadeMount={freshMount}
      rootRef={rootRef}
      className={`md-body--reply${streaming ? " is-streaming" : ""}${className ? ` ${className}` : ""}`}
    />
  );
});
