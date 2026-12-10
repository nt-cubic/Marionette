/**
 * A streaming reply, shown at the pace of the display instead of in the shape
 * it arrived in (lib/streamPacer.ts): model output reaches the page in lumps,
 * and this card releases them every frame.
 *
 * Only what the card shows is paced. The transcript, the disk and everything
 * else still get the text as it arrives — nothing here writes back.
 */
import { memo } from "react";
import { useStreamPacer } from "../lib/useStreamPacer";
import { MarkdownBody } from "./MarkdownBody";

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
  const { shown, freshMount } = useStreamPacer(text, live, messageKey);
  // The tail patch and the word fade stay active until the last held-back
  // words have drained, not just until the turn ends. `is-streaming` carries
  // that state; no cursor is drawn — the fade is the only motion (Rune's
  // chat has no visible caret either).
  const streaming = live || shown.length < text.length;
  return (
    <MarkdownBody
      text={shown}
      immediate
      streaming={streaming}
      wordFade
      fadeMount={freshMount}
      className={`md-body--reply${streaming ? " is-streaming" : ""}${className ? ` ${className}` : ""}`}
    />
  );
});
