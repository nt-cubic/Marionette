import { DraftUndo, type ComposerMessage as Message, type DraftInput } from "./draftUndo";
import { cleanEditorText, withImageAnchors, type EditorFragment } from "./composerEditor";
import {
  draftRevision, sanitizePromptDraft, isEmptyPromptDraft, isPersistableDraftSession, promptDraftKey, readComposerDraft,
  removeStoredDraft, tryStoreReturnedDraft, writeStoredDraft, type PromptDraftPayload,
} from "./promptDraft";
import type { SessionEvent } from "./types";
import type { ReclaimablePrompt } from "./turnReclaim";
import type { SessionReferenceChipState } from "./sessionReferenceChip";

/**
 * The editor remounts on an Agent change. A draft, pending reads and a send in
 * progress belong to the conversation, including the transition from an empty
 * workspace to its first real conversation. Never resolve them by current focus.
 */
type StagedDraft = Message & { filePaths: string[] };
type SubmittedPrompt = Pick<ReclaimablePrompt, "text" | "createdAt">;
type View = {
  message: Message;
  pendingPastes: number;
  stage: { scheduled: boolean; original: StagedDraft } | null;
};
type Update<T> = T | ((value: T) => T);

function initialMessage(stored: PromptDraftPayload | null): Message {
  const images = stored?.images ?? [];
  return {
    text: withImageAnchors(stored?.text ?? "", images.length),
    images,
    pills: stored?.pills ?? [],
    references: (stored?.references ?? []) as SessionReferenceChipState[],
  };
}

const buffers = new Map<string, ComposerBuffer>();
// Window-local activity marker. A retrying shelf may arrive before a debounced
// draft write. No draft content or per-session buffer is retained for this.
let inputVersion = 0;
export function composerInputVersion() { return inputVersion; }
// A tab can mount or unmount while the shelf's Undo is visible. Listen to
// changes without retaining an off-screen editor or instantiating a buffer.
const pendingRemoval = new Map<string, () => void>();
export function cancelRemovalOnInput(id: string, cancel: () => void) {
  pendingRemoval.set(id, cancel);
  return () => {
    if (pendingRemoval.get(id) === cancel) pendingRemoval.delete(id);
  };
}

// Preserve a short undo trail across tab switches. Never keep a second live
// buffer or write history to disk. A pop-out may change (even clear) a draft
// while this WebView is away, so require the same revision on return.
type PausedHistory = { history: DraftUndo; revision: ReturnType<typeof draftRevision>; size: number };
const paused = new Map<string, PausedHistory>();

function pauseHistory(id: string, history: DraftUndo) {
  paused.delete(id);
  if (!isPersistableDraftSession(id)) return;
  const size = history.pause();
  if (!size) return;
  const revision = draftRevision(id);
  if (revision === undefined) return;
  // Do not pin a large, unsaved attachment snapshot after fallback eviction.
  if (revision && typeof revision !== "string" && revision.text.length > 65536) return;
  paused.set(id, { history, revision, size });
  let total = 0;
  for (const item of paused.values()) total += item.size;
  for (const [key, item] of paused) {
    if (paused.size <= 8 && total <= 1_500_000) break;
    paused.delete(key);
    total -= item.size;
  }
}

function takeHistory(id: string) {
  const item = paused.get(id);
  paused.delete(id);
  return item && item.revision === draftRevision(id) ? item.history : new DraftUndo();
}

if (typeof window !== "undefined") {
  window.addEventListener?.("storage", event => {
    if (event.key === null) paused.clear();
    else if (event.key.startsWith(promptDraftKey(""))) paused.delete(event.key.slice(promptDraftKey("").length));
  });
}

class ComposerBuffer {
  private view: View;
  private listeners = new Set<() => void>();
  private history: DraftUndo;
  private discarded = false;
  private submitted?: { text: string; at: string; message: Message; filePaths: string[] };
  private returned?: Message;
  private focusReturned = false;
  private pastes: Array<{ commit?: () => void }> = [];
  readonly droppedPaths: Set<string>;

  constructor(public id: string) {
    this.history = takeHistory(id);
    const stored = readComposerDraft(id);
    this.droppedPaths = new Set(stored?.filePaths);
    this.view = { message: initialMessage(stored), pendingPastes: 0, stage: null };
  }

  snapshot = () => this.view;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size) this.flushInactive();
    };
  };

  private flushInactive() {
    if (this.discarded) return;
    const { message, stage, pendingPastes } = this.view;
    if (isPersistableDraftSession(this.id)) this.save();
    // Keep the handle alive while a paste, reference or send can still settle.
    if (stage || pendingPastes || message.references.some(r => r.status === "loading")) return;
    if (isPersistableDraftSession(this.id) || isEmptyPromptDraft(message)) {
      // StrictMode and Agent changes can detach then reattach in one commit.
      queueMicrotask(() => {
        if (!this.listeners.size && buffers.get(this.id) === this && this.view.message === message
          && !this.view.pendingPastes && !this.view.stage) {
          pauseHistory(this.id, this.history);
          buffers.delete(this.id);
        }
      });
    }
  }

  private publish(patch: Partial<View>) {
    if (this.discarded) return;
    if (patch.message || patch.pendingPastes || patch.stage) {
      inputVersion++;
      pendingRemoval.get(this.id)?.();
    }
    this.view = { ...this.view, ...patch };
    if (!this.listeners.size) this.flushInactive();
    else this.listeners.forEach(fn => fn());
  }

  select(start: number, end: number) {
    this.history.select({ start, end });
  }

  restore(redo: boolean) {
    if (this.discarded || this.view.stage || this.view.pendingPastes) return;
    const frame = this.history.restore(this.view.message, redo, this.droppedPaths);
    if (!frame) return;
    frame.paths.forEach(path => this.droppedPaths.add(path));
    this.publish({ message: frame.message });
    return frame;
  }

  private edit(message: Message, input?: DraftInput) {
    if (this.discarded || !this.history.record(this.view.message, message, input, Date.now(), this.droppedPaths)) return false;
    this.publish({ message });
    return true;
  }

  private field<K extends keyof Message>(key: K) {
    return (change: Update<Message[K]>) => {
      const { message } = this.view;
      const next = typeof change === "function" ? change(message[key]) : change;
      if (message[key] !== next) this.edit({ ...message, [key]: next });
    };
  }

  setText = this.field("text");
  setImages = this.field("images");
  setPills = this.field("pills");
  setReferences = this.field("references");

  replace(fragment: EditorFragment, input?: DraftInput) {
    const { text, images, pills } = fragment;
    return this.edit({ ...this.view.message, text, images, pills }, input);
  }

  addReference(loading: SessionReferenceChipState, text?: string) {
    const { message } = this.view;
    this.edit({ ...message, text: text ?? message.text, references: [...message.references, loading] });
  }

  retryReference(failed: SessionReferenceChipState) {
    if (failed.status !== "error" || !this.view.message.references.includes(failed)) return;
    const loading: SessionReferenceChipState = {
      target: failed.target, status: "loading", snapshot: null, error: null, errorDetail: null,
    };
    this.resolveReference(failed, loading);
    return loading;
  }

  resolveReference(loading: SessionReferenceChipState, result: SessionReferenceChipState) {
    this.history.resolveReference(loading, result);
    const { message } = this.view;
    if (message.references.includes(loading)) {
      this.publish({ message: { ...message, references: message.references.map(r => r === loading ? result : r) } });
    }
  }

  /** Preserve event order even if a second, smaller image finishes first. */
  beginPaste() {
    const entry: { commit?: () => void } = {};
    this.pastes.push(entry);
    this.publish({ pendingPastes: this.pastes.length });
    return (commit: () => void = () => {}) => {
      if (this.discarded || entry.commit) return;
      entry.commit = commit;
      try {
        while (this.pastes[0]?.commit) this.pastes.shift()!.commit!();
      } finally {
        this.publish({ pendingPastes: this.pastes.length });
      }
    };
  }

  /** Use the editor at submit time, even when path confirmation took long
   * enough for new input. Pin coordinates are ephemeral. Keep their quoted
   * text editable without turning placeholder characters into new chips. */
  stagedDraft(quoteBlock?: string): StagedDraft | undefined {
    const draft = this.view.stage?.original;
    if (!draft || !quoteBlock) return draft;
    const prefix = cleanEditorText(quoteBlock);
    return { ...draft, text: draft.text ? prefix + "\n\n" + draft.text : prefix };
  }

  remember(event: SessionEvent, draft: StagedDraft | undefined) {
    if (event.type !== "user_message" || !draft || !this.view.stage || this.view.stage.scheduled) return;
    const { filePaths, ...message } = draft;
    this.submitted = { text: event.text, at: event.createdAt, message, filePaths };
  }

  reclaim(candidate: SubmittedPrompt) {
    const match = this.submitted;
    if (!match || candidate.createdAt !== match.at || candidate.text !== match.text) return false;
    this.submitted = undefined;
    return this.returnDraft(match.message, match.filePaths, false);
  }

  restoreHeld(payload: PromptDraftPayload) {
    const draft = sanitizePromptDraft({ ...payload, v: 1 });
    if (!draft || isEmptyPromptDraft(draft) ||
        draft.images.length !== (payload.images?.length ?? 0) ||
        draft.pills.length !== (payload.pills?.length ?? 0) ||
        draft.references.length !== (payload.references?.length ?? 0)) return false;
    return this.returnDraft(initialMessage(draft), draft.filePaths, true);
  }

  private returnDraft(restored: Message, filePaths: string[], focus: boolean) {
    const { message, stage, pendingPastes } = this.view;
    if (this.discarded || stage || pendingPastes || !isEmptyPromptDraft(message)) return false;
    if (!tryStoreReturnedDraft(this.id, { ...restored, filePaths })) return false;
    this.droppedPaths.clear();
    filePaths.forEach(path => this.droppedPaths.add(path));
    this.history.reset();
    this.returned = restored;
    this.focusReturned = focus;
    this.publish({ message: restored });
    return true;
  }

  takeReturned(message: Message) {
    if (this.returned !== message) return null;
    this.returned = undefined;
    return { focus: this.focusReturned };
  }

  beginSend(scheduled: boolean) {
    if (this.view.stage || this.view.pendingPastes || this.discarded) return null;
    const original = this.view.message;
    this.submitted = undefined;
    this.returned = undefined;
    const filePaths = [...this.droppedPaths].filter(path => original.text.includes(path));
    this.publish({ stage: { scheduled, original: { ...original, filePaths } } });
    return (accepted: boolean) => {
      const clear = accepted && this.view.message === original && !this.discarded;
      if (!clear) this.submitted = undefined;
      if (clear) {
        this.history.reset();
        this.droppedPaths.clear();
        removeStoredDraft(this.id);
        this.publish({ stage: null, message: { text: "", pills: [], images: [], references: [] } });
      } else {
        this.publish({ stage: null });
      }
      return clear;
    };
  }

  save() {
    if (this.discarded) return;
    const { message } = this.view;
    const filePaths = [...this.droppedPaths].filter(path => message.text.includes(path));
    return writeStoredDraft(this.id, { ...message, filePaths });
  }

  discard() {
    this.discarded = true;
    this.history.reset();
    removeStoredDraft(this.id);
  }
}

export function stagedComposerDraft(id: string, quoteBlock?: string) {
  return buffers.get(id)?.stagedDraft(quoteBlock);
}

/** An exact match allows a refused or cancelled submission to return without
 * ever parsing generated protocol text back into the composer. */
export function rememberSubmittedDraft(id: string, event: SessionEvent, draft = stagedComposerDraft(id)) {
  buffers.get(id)?.remember(event, draft);
}

export function restoreHeldDraft(id: string, draft: PromptDraftPayload) {
  return buffers.get(id)?.restoreHeld(draft) ?? false;
}

export function returnSubmittedDraft(id: string, candidate: SubmittedPrompt) {
  return buffers.get(id)?.reclaim(candidate) ?? false;
}

export function composerBuffer(id: string) {
  const current = buffers.get(id);
  if (current) return current;
  const buffer = new ComposerBuffer(id);
  buffers.set(id, buffer);
  return buffer;
}

/** The tab may unmount as soon as the project is unregistered. Refuse to
 * drop an unsaved edit, an in-flight paste or a reference still being loaded. */
export function checkpointComposerBeforeClose(id: string) {
  const buffer = buffers.get(id);
  if (!buffer) return true;
  const { message, pendingPastes, stage } = buffer.snapshot();
  if (stage || pendingPastes || message.references.some(item => item.status === "loading")) return false;
  if (isEmptyPromptDraft(message)) return true;
  return buffer.save() === "saved";
}

/** Called only by the creator of a brand new session, before opening its tab. */
export function transferEmptyDraft(from: string, to: string) {
  if (!from.startsWith("session-empty-") || !isPersistableDraftSession(to) || buffers.has(to)) return;
  const buffer = buffers.get(from);
  if (!buffer) return;
  buffers.delete(from);
  buffer.id = to;
  buffers.set(to, buffer);
  buffer.save();
}

export function discardComposerDraft(id: string) {
  paused.delete(id);
  const buffer = buffers.get(id);
  buffers.delete(id);
  if (buffer) buffer.discard();
  else removeStoredDraft(id);
}
