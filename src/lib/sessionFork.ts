import type { SessionEvent } from "./types";

/** A reply the user forks from: the new dialog keeps everything up to it. */
export type ForkAnchor = {
  text: string;
  messageId?: string;
  createdAt?: string;
  sessionId?: string;
};

/**
 * Prepending a history page keeps the clicked object, even when replies share
 * text, a timestamp, or a reused agent id. After a reload accept only one
 * exact match. A later lookalike would pass unrelated turns to the next agent.
 */
export function forkCutIndex(events: SessionEvent[], anchor: ForkAnchor): number {
  let match = -1;
  let ambiguous = false;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.type !== "assistant_message") continue;
    if (event === anchor) return i;
    if (anchor.sessionId !== undefined && event.sessionId !== anchor.sessionId) continue;
    if (anchor.messageId ? event.messageId !== anchor.messageId : event.text !== anchor.text) continue;
    // Legacy callers have only an id or text. The UI always supplies the reply.
    if (anchor.createdAt === undefined) return i;
    if (event.createdAt !== anchor.createdAt || event.text !== anchor.text ||
        (event.messageId ?? "") !== (anchor.messageId ?? "")) continue;
    if (match !== -1) ambiguous = true;
    match = i;
  }
  return ambiguous ? -1 : match;
}

/** Rows that must not travel into a fork — they point at the old dialog. */
const FORK_SKIPPED = new Set(["subtask_started", "subtask_result", "handoff_prepared"]);

/**
 * Re-key one event to the fork's target session — only through known union
 * variants, dropping anything unrecognized instead of fabricating a row.
 */
function rekeyForkedEvent(event: SessionEvent, sessionId: string): SessionEvent | null {
  switch (event.type) {
    case "user_message":
    case "assistant_message":
    case "notice":
    case "thought":
    case "tool_call":
    case "file_change":
    case "plan_prompt":
    case "ask_prompt":
      return { ...event, sessionId };
    default:
      return null;
  }
}

/**
 * The new dialog's transcript: every row up to and including that reply,
 * re-keyed to `targetSessionId`. Null when the anchor no longer exists.
 */
export function forkCopyEvents(
  events: SessionEvent[],
  anchor: ForkAnchor,
  targetSessionId: string,
): SessionEvent[] | null {
  const cut = forkCutIndex(events, anchor);
  if (cut < 0) return null;
  const kept = events
    .slice(0, cut + 1)
    .filter((event) => !FORK_SKIPPED.has(event.type))
    .map((event) => rekeyForkedEvent(event, targetSessionId))
    .filter((event): event is SessionEvent => event !== null);
  return kept.length > 0 ? kept : null;
}
