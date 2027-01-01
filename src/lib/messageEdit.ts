import type { SessionEvent } from "./types";
import type { UserPrompt } from "./promptPresentation";

export type UserMessageAnchor = Pick<UserPrompt, "messageId" | "createdAt" | "text">;

/**
 * Keep the old conversation on both rails until the ACP command succeeds.
 * The wire history uses only the prefix. This also covers a very fast agent
 * that emits a chunk before the command's promise resolves.
 */
export function planMessageEdit(sessionId: string, events: SessionEvent[], anchor: UserMessageAnchor) {
  const i = events.findIndex(event =>
    event.type === "user_message" && event.sessionId === sessionId &&
    (anchor.messageId ? event.messageId === anchor.messageId :
      event.createdAt === anchor.createdAt && event.text === anchor.text));
  const original = events[i];
  if (original?.type !== "user_message" || original.synthetic || original.relay || original.queued ||
      original.text !== anchor.text || original.createdAt !== anchor.createdAt) return null;
  const before = events.slice(0, i);
  let staged: SessionEvent | undefined;
  // A reply, edit in another pane or a history reload must never be erased by
  // an old confirmation. The event list is immutable except for stream chunks.
  const unchanged = (current: SessionEvent[]) =>
    current === events || (current.length === events.length && events.every((e, j) => e === current[j]));
  return {
    original, before, unchanged,
    stage(current: SessionEvent[], message: SessionEvent) {
      if (staged || !unchanged(current) || message.type !== "user_message" || message.sessionId !== sessionId) {
        return current;
      }
      staged = message;
      return [...current, message];
    },
    commit(current: SessionEvent[]) {
      // Never cut across a second writer. Both copies are safer than losing
      // events if a transcript has been replaced during an IPC round trip.
      if (!staged || current[events.length] !== staged || !events.every((e, j) => e === current[j])) {
        return current;
      }
      return before.concat(current.slice(events.length));
    },
    reject(current: SessionEvent[]) {
      if (!staged || current[current.length - 1] !== staged) return current;
      return current.slice(0, -1);
    },
  };
}

export type MessageEdit = NonNullable<ReturnType<typeof planMessageEdit>>;
