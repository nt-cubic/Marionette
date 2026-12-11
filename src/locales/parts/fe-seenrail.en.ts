import type { zh } from "./fe-seenrail.zh";

/** English mirror of the fe-seenrail fragment. */
export const en = {
  "seenImages.dragHint": "Drag to a conversation or the memo box",
  "seenImages.rail.more": "Show more · {shown} / {total}",
  "seenImages.rail.empty": "No images under this filter",
} satisfies Record<keyof typeof zh, string>;
