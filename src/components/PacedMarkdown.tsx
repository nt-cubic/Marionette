/**
 * A streaming reply, shown at the pace of the display instead of in the shape
 * it arrived in (lib/streamPacer.ts): model output reaches the page in lumps,
 * and this card releases them every frame.
 *
 * Only what the card shows is paced. The transcript, the disk and everything
 * else still get the text as it arrives — nothing here writes back.
 *
 * As in Rune's chat, there is one behaviour at every speed: the pacer drips
 * the arrived text, and words that start fade in (lib/wordSpans.ts). A fast
 * stream is the same thing, only dripping faster — the reveal never holds
 * text back behind a queue, so nothing needs to switch modes mid-message.
 */
import { memo } from "react";
import { isRevealSettled } from "../lib/revealCatchUp";
import { useStreamPacer } from "../lib/useStreamPacer";
import { GrowingRow } from "./GrowingRow";
import { MarkdownBody } from "./MarkdownBody";

export const PacedMarkdown = memo(function PacedMarkdown({
  text,
  live,
  messageKey,
  className,
  grow,
}: {
  text: string;
  /** The turn that produces this text is still running. */
  live: boolean;
  /** Stable across remounts of the card: what was shown is remembered under it. */
  messageKey: string;
  className?: string;
  /**
   * A reply card's body: its height springs and clips its own bottom, so the
   * card's bottom edge (border, footer room) stays intact and moves steadily
   * down. The row must not spring too (SessionView skips it), or its clip
   * would cut the card's chrome away.
   */
  grow?: boolean;
}) {
  // The page just came back from being hidden (minimized, parked in the tray,
  // suspended by WebView2): everything that queued up while nobody was
  // looking is shown as already finished — no pacing, no word fade, no growth
  // spring. See lib/revealCatchUp.ts.
  const settle = isRevealSettled();
  const { shown, freshMount } = useStreamPacer(text, live, messageKey, settle);
  // The tail patch and the word fade stay active until the last held-back
  // words have drained, not just until the turn ends. No cursor is drawn.
  const streaming = live || shown.length < text.length;
  const body = (
    <MarkdownBody
      text={shown}
      immediate
      streaming={streaming}
      wordFade={!settle}
      fadeMount={freshMount}
      className={`md-body--reply${streaming ? " is-streaming" : ""}${className ? ` ${className}` : ""}`}
    />
  );
  if (!grow) return body;
  return (
    <GrowingRow active={streaming && !settle} settle={settle} className="growing-row--body">
      {body}
    </GrowingRow>
  );
});
