/**
 * Stop-before-answer prompt reclaim.
 *
 * When the user hits Stop (or Esc twice) and the model has not produced any
 * reply/thought/tool event yet, the just-sent prompt goes back into the
 * composer for editing instead of staying in the transcript as an
 * unanswered You card. Pure helper; regression in verify-prompt-draft-history.mts.
 */

import type { SessionEvent } from "./types";

export type ReclaimablePrompt = { index: number; text: string; createdAt: string };

/**
 * Returns the prompt to reclaim only when the transcript's last event is a
 * normal user_message (no assistant text, thought, tool call or prompt card
 * after it). Synthetic delegate-goal cards and cross-dialog relays are never
 * pulled back into the composer.
 */
export function reclaimablePrompt(events: readonly SessionEvent[]): ReclaimablePrompt | null {
  const last = events[events.length - 1];
  if (!last || last.type !== "user_message") return null;
  if (last.synthetic || last.relay) return null;
  if (!last.text.trim() && !last.attachments?.length) return null;
  return { index: events.length - 1, text: last.text, createdAt: last.createdAt };
}

/** Remove the reclaimed prompt if it is still the last event. */
export function removeReclaimedPrompt(
  events: readonly SessionEvent[],
  prompt: ReclaimablePrompt,
): SessionEvent[] {
  const last = events[events.length - 1];
  if (
    !last ||
    last.type !== "user_message" ||
    last.createdAt !== prompt.createdAt ||
    last.text !== prompt.text
  ) {
    return [...events];
  }
  return events.slice(0, -1);
}
