/**
 * Composer draft persistence (plan-t3code-adoption 1B).
 *
 * The in-memory cache in Composer survives dialog switches but not a reload or
 * an app restart. This module stores the same draft — text, inline @-pills and
 * image attachments — per session in localStorage so closing a tab or
 * restarting the app never loses what the user typed.
 *
 * Pure helpers + a thin storage layer; no React. Regression:
 * `npx tsx scripts/verify-prompt-draft-history.mts`.
 */

import type { ImageAttachment } from "./imageAttachments";
import type { InlineSubagentPill } from "./composerEditor";

export const PROMPT_DRAFT_MAX_BYTES = 64 * 1024;
const KEY_PREFIX = "marionette-composer-draft:v1:";

export type PromptDraftPayload = {
  text: string;
  pills?: InlineSubagentPill[];
  images?: ImageAttachment[];
  /** Ready explicit session-reference chips (P1-4), restored with the draft. */
  references?: unknown[];
};

export type StoredPromptDraft = {
  v: 1;
  text: string;
  pills: InlineSubagentPill[];
  images: ImageAttachment[];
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
  return `${KEY_PREFIX}${sessionId}`;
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
    const alias = cleanString(row.alias);
    const agentId = cleanString(row.agentId);
    const agentLabel = cleanString(row.agentLabel);
    if (!uid || !alias || !agentId || !agentLabel) continue;
    out.push({
      uid,
      alias,
      agentId,
      agentLabel,
      modelId: cleanString(row.modelId),
      modelLabel: cleanString(row.modelLabel),
      sourceLabel: cleanString(row.sourceLabel),
    });
  }
  return out;
}

function cleanImages(raw: unknown): ImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ImageAttachment[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = cleanString(row.id);
    const path = cleanString(row.path);
    const name = cleanString(row.name);
    const mimeType = cleanString(row.mimeType);
    if (!id || !path || !name || !mimeType) continue;
    const marks = Array.isArray(row.marks) ? (row.marks as ImageAttachment["marks"]) : [];
    out.push({ id, path, name, mimeType, marks });
  }
  return out;
}

function cleanReferences(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  const out: unknown[] = [];
  for (const item of raw.slice(0, 16)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (row.status !== "ready") continue;
    if (!row.target || typeof row.target !== "object") continue;
    if (!row.snapshot || typeof row.snapshot !== "object") continue;
    out.push(item);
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
    images: cleanImages(rec.images),
    references: cleanReferences(rec.references),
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
    references: cleanReferences(payload.references ?? []),
    savedAt: now,
  };
  const json = JSON.stringify(stored);
  if (utf8ByteLength(json) > PROMPT_DRAFT_MAX_BYTES) return null;
  return json;
}

export type WriteDraftResult = "saved" | "cleared" | "too-large" | "unavailable";

export function writeStoredDraft(sessionId: string, payload: PromptDraftPayload): WriteDraftResult {
  if (!isPersistableDraftSession(sessionId)) return "unavailable";
  const store = storage();
  if (!store) return "unavailable";
  try {
    if (isEmptyPromptDraft(payload)) {
      store.removeItem(promptDraftKey(sessionId));
      return "cleared";
    }
    const json = serializePromptDraft(payload);
    if (json == null) return "too-large";
    store.setItem(promptDraftKey(sessionId), json);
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
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(promptDraftKey(sessionId));
  } catch {
    /* ignore */
  }
}
