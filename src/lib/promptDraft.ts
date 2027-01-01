/**
 * Composer draft persistence (plan-t3code-adoption 1B).
 *
 * ComposerBuffer owns live edits. Persist the same snapshot per conversation
 * so a reload or restart restores all inline bindings together.
 *
 * Pure helpers + a thin storage layer; no React. Regression:
 * `npx tsx scripts/verify-prompt-draft-history.mts`.
 */

import { cleanImages, promptTarget, visiblePaths } from "./promptMetadata";
import { draftReferences } from "./referenceDraft";
import { checkpoint, DRAFT_PREFIX } from "./workbenchRecovery";
import type { ImageAttachment } from "./imageAttachments";
import type { InlineSubagentPill } from "./composerEditor";

export const PROMPT_DRAFT_MAX_BYTES = 64 * 1024;

export type PromptDraftPayload = {
  text: string;
  pills?: InlineSubagentPill[];
  images?: ImageAttachment[];
  /** Non-image file drops and folded pastes, only while visible in the text. */
  filePaths?: string[];
  /** Quoted excerpts or explicit targets to retry after an interrupted read. */
  references?: unknown[];
};

export type StoredPromptDraft = {
  v: 1;
  text: string;
  pills: InlineSubagentPill[];
  images: ImageAttachment[];
  filePaths: string[];
  references: unknown[];
  savedAt: number;
};

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function promptDraftKey(sessionId: string): string {
  return `${DRAFT_PREFIX}${sessionId}`;
}

/** Empty placeholder sessions are transferred in memory; never persist them. */
export function isPersistableDraftSession(sessionId: string): boolean {
  return Boolean(sessionId) && !sessionId.startsWith("session-empty-");
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function cleanString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function cleanPills(raw: unknown): InlineSubagentPill[] {
  if (!Array.isArray(raw)) return [];
  const out: InlineSubagentPill[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const uid = cleanString(row.uid);
    const target = promptTarget(row);
    if (uid && target) out.push({ uid, ...target });
  }
  return out;
}

export function sanitizePromptDraft(raw: unknown): StoredPromptDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.v !== 1) return null;
  const text = cleanString(rec.text);
  if (text == null) return null;
  const savedAt = typeof rec.savedAt === "number" && Number.isFinite(rec.savedAt) ? rec.savedAt : 0;
  return {
    v: 1,
    text,
    pills: cleanPills(rec.pills),
    images: cleanImages(rec.images).slice(0, 64),
    filePaths: visiblePaths(rec.filePaths, text),
    references: draftReferences(rec.references),
    savedAt,
  };
}

export function isEmptyPromptDraft(payload: PromptDraftPayload): boolean {
  return (
    payload.text.length === 0 &&
    (payload.pills?.length ?? 0) === 0 &&
    (payload.images?.length ?? 0) === 0 &&
    (payload.references?.length ?? 0) === 0
  );
}

/**
 * Serialize under the size ceiling. Returns null when the draft is too large
 * to persist (the caller may show a one-time notice).
 */
export function serializePromptDraft(payload: PromptDraftPayload, now = Date.now()): string | null {
  const stored: StoredPromptDraft = {
    v: 1,
    text: payload.text,
    pills: payload.pills ?? [],
    images: payload.images ?? [],
    filePaths: visiblePaths(payload.filePaths, payload.text),
    references: draftReferences(payload.references),
    savedAt: now,
  };
  const json = JSON.stringify(stored);
  if (utf8ByteLength(json) > PROMPT_DRAFT_MAX_BYTES) return null;
  return json;
}

export type WriteDraftResult = "saved" | "cleared" | "too-large" | "unavailable";

// A failed disk write must not mix newer in-memory text with stale pills/images
// on remount. Keep the complete snapshot (including a deletion) until recovery.
const unsaved = new Map<string, PromptDraftPayload>();

/** Exact local revision, never stored outside this WebView. In-memory
 * fallbacks have distinct object identity even when text is identical. */
export function draftRevision(sessionId: string) {
  const pending = unsaved.get(sessionId);
  if (pending) return pending;
  try { return storage()?.getItem(promptDraftKey(sessionId)); }
  catch { return undefined; }
}

export function readComposerDraft(sessionId: string): PromptDraftPayload | null {
  return unsaved.get(sessionId) ?? readStoredDraft(sessionId);
}

export function writeStoredDraft(sessionId: string, payload: PromptDraftPayload): WriteDraftResult {
  if (!isPersistableDraftSession(sessionId)) return "unavailable";
  const result = writeToStorage(sessionId, payload);
  unsaved.delete(sessionId);
  if (result === "unavailable" || result === "too-large") {
    unsaved.set(sessionId, payload);
    if (unsaved.size > 64) unsaved.delete(unsaved.keys().next().value!);
  }
  return result;
}

/** Removing a transcript card is safe only after an empty draft has taken
 * ownership. Never replace a newer draft saved by another view. */
export function tryStoreReturnedDraft(sessionId: string, payload: PromptDraftPayload) {
  return !readComposerDraft(sessionId) && writeToStorage(sessionId, payload) === "saved";
}

function writeToStorage(sessionId: string, payload: PromptDraftPayload): WriteDraftResult {
  if (!isPersistableDraftSession(sessionId)) return "unavailable";
  const store = storage();
  if (!store) return "unavailable";
  try {
    const key = promptDraftKey(sessionId);
    if (isEmptyPromptDraft(payload)) {
      if (store.getItem(key) !== null) {
        store.removeItem(key);
        checkpoint(key, null);
      }
      return "cleared";
    }
    const json = serializePromptDraft(payload);
    if (json == null) return "too-large";
    store.setItem(key, json);
    checkpoint(key, json);
    return "saved";
  } catch {
    return "unavailable";
  }
}

export function readStoredDraft(sessionId: string): StoredPromptDraft | null {
  if (!isPersistableDraftSession(sessionId)) return null;
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(promptDraftKey(sessionId));
    if (!raw) return null;
    return sanitizePromptDraft(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function removeStoredDraft(sessionId: string): void {
  unsaved.delete(sessionId);
  const store = storage();
  if (!store) return;
  try {
    const key = promptDraftKey(sessionId);
    store.removeItem(key);
    checkpoint(key, null);
  } catch {
    /* ignore */
  }
}
