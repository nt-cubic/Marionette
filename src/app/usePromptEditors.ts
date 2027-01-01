import { useCallback, useEffect, useState } from "react";
import type { UserMessageAnchor } from "../lib/messageEdit";
import { editablePrompt, promptParts, type UserPrompt } from "../lib/promptPresentation";

/** One live edit per open tab. Virtual rows subscribe to the text separately
 * so typing does not re-render the workspace or the rest of the transcript. */
export class PromptEdit {
  readonly anchor: UserMessageAnchor;
  readonly wire: (text: string) => string;
  private value: { draft: string; keepHint: boolean; busy: boolean };
  private listeners = new Set<() => void>();
  selection?: { start: number; end: number; scrollTop: number; direction: "forward" | "backward" | "none" };
  opened = false;

  constructor(readonly key: string, event: UserPrompt) {
    const { messageId, createdAt, text } = event;
    this.anchor = { messageId, createdAt, text };
    const editing = editablePrompt(promptParts(event));
    this.wire = editing.wire;
    this.value = { draft: editing.display, keepHint: true, busy: false };
  }

  matches(event: UserPrompt) {
    return this.anchor.messageId === event.messageId &&
      this.anchor.createdAt === event.createdAt && this.anchor.text === event.text;
  }

  snapshot = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  update(patch: Partial<typeof this.value>) {
    this.value = { ...this.value, ...patch };
    this.listeners.forEach(listener => listener());
  }
}

export type PromptEditor = {
  current?: PromptEdit;
  begin: (key: string, event: UserPrompt) => void;
  close: (draft: PromptEdit) => void;
};

export function usePromptEditors(openSessionIds: readonly string[]) {
  const [edits, setEdits] = useState(() => new Map<string, PromptEdit>());
  useEffect(() => {
    if (!edits.size) return;
    const closed = [...edits.keys()].filter(id => !openSessionIds.includes(id));
    if (!closed.length) return;
    setEdits(previous => {
      const next = new Map(previous);
      for (const id of closed) if (next.get(id) === edits.get(id)) next.delete(id);
      return next;
    });
  }, [edits, openSessionIds]);

  return useCallback((id: string): PromptEditor => ({
    current: edits.get(id),
    begin(key, event) {
      const draft = new PromptEdit(key, event);
      setEdits(previous => new Map(previous).set(id, draft));
    },
    close(draft) {
      setEdits(previous => {
        if (previous.get(id) !== draft) return previous;
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
    },
  }), [edits]);
}
