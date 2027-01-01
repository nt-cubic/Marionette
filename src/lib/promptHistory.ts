/**
 * Prompt history recall (plan-t3code-adoption 1C).
 *
 * Per-session, newest-first list of prompts the user has sent (max 200),
 * persisted in localStorage. Composer uses it for ArrowUp recall and the
 * Shift+ArrowUp searchable picker. Pure helpers + thin storage; regression:
 * `npx tsx scripts/verify-prompt-draft-history.mts`.
 */

import { promptSummary } from "./promptPresentation";
import type { SessionEvent } from "./types";

export const PROMPT_HISTORY_LIMIT = 200;
const KEY_PREFIX = "marionette-prompt-history:v1:";

export type PromptHistoryEntry = {
  /** Position in the persisted newest-first array (0 = most recent). */
  index: number;
  text: string;
};

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function promptHistoryKey(sessionId: string): string {
  return `${KEY_PREFIX}${sessionId}`;
}

function isPersistableSession(sessionId: string): boolean {
  return Boolean(sessionId) && !sessionId.startsWith("session-empty-");
}

function sanitizeEntries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    if (!item.trim()) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= PROMPT_HISTORY_LIMIT) break;
  }
  return out;
}

export function readPromptHistory(sessionId: string): string[] {
  if (!isPersistableSession(sessionId)) return [];
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(promptHistoryKey(sessionId));
    if (!raw) return [];
    return sanitizeEntries(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writePromptHistory(sessionId: string, entries: readonly string[]): string[] {
  const clean = sanitizeEntries(entries);
  if (!isPersistableSession(sessionId)) return clean;
  const store = storage();
  if (!store) return clean;
  try {
    if (clean.length === 0) store.removeItem(promptHistoryKey(sessionId));
    else store.setItem(promptHistoryKey(sessionId), JSON.stringify(clean));
  } catch {
    /* ignore quota / privacy-mode failures */
  }
  return clean;
}

/** Add a sent prompt to the front, moving an existing duplicate to the front. */
export function recordPromptHistory(sessionId: string, text: string): string[] {
  if (!text.trim()) return readPromptHistory(sessionId);
  const current = readPromptHistory(sessionId);
  const next = [text, ...current.filter((entry) => entry !== text)].slice(0, PROMPT_HISTORY_LIMIT);
  return writePromptHistory(sessionId, next);
}

export function removePromptHistory(sessionId: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(promptHistoryKey(sessionId));
  } catch {
    /* ignore */
  }
}

/** Pull user prompts out of a transcript, newest first. */
export function promptTextsFromEvents(events: readonly SessionEvent[]): string[] {
  const out: string[] = [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (!event || event.type !== "user_message") continue;
    if (event.synthetic || event.relay || !event.text) continue;
    const text = promptSummary(event);
    if (!text.trim()) continue;
    out.push(text);
  }
  return out;
}

/**
 * Merge persisted history with prompts visible in the loaded transcript.
 * Stored entries stay newest-first; transcript prompts fill in anything an
 * older build (or another window) did not record.
 */
export function mergePromptHistory(
  stored: readonly string[],
  events: readonly SessionEvent[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const text of [...stored, ...promptTextsFromEvents(events)]) {
    if (!text.trim() || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= PROMPT_HISTORY_LIMIT) break;
  }
  return out;
}

export type HistoryStep = {
  /** -1 = back to the saved draft (not browsing history). */
  index: number;
  text: string;
};

/**
 * Move through a newest-first history list. `delta = -1` goes older
 * (index + 1), `delta = 1` goes newer (index - 1, then back to the draft).
 */
export function stepPromptHistory(
  entries: readonly string[],
  index: number,
  delta: -1 | 1,
  savedDraft = "",
): HistoryStep {
  if (entries.length === 0) return { index: -1, text: savedDraft };
  const current = index < 0 ? -1 : Math.min(index, entries.length - 1);
  // From the draft (index -1): ArrowUp enters at the newest entry; ArrowDown
  // stays on the draft.
  const next =
    current < 0
      ? delta < 0
        ? 0
        : -1
      : Math.max(-1, Math.min(entries.length - 1, current - delta));
  if (next < 0) return { index: -1, text: savedDraft };
  return { index: next, text: entries[next] ?? savedDraft };
}

/** Case-insensitive substring filter over newest-first history. */
export function filterPromptHistory(
  entries: readonly string[],
  query: string,
): PromptHistoryEntry[] {
  const needle = query.trim().toLowerCase();
  const out: PromptHistoryEntry[] = [];
  entries.forEach((text, index) => {
    if (!needle || text.toLowerCase().includes(needle)) out.push({ index, text });
  });
  return out;
}
