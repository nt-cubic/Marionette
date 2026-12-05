/**
 * Memo inbox client and pure display helpers.
 *
 * Deterministic local storage behind five Rust commands — files are COPIED
 * into ~/.marionette/memos (content-hash dedup), text/links land in the
 * index. This module is transport + pure display helpers; MemoBox owns the
 * list state.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./api";
import { t } from "./i18n";
import { previewScene } from "./mockScene";
import { sceneMemoEntries } from "./scene/memoScene";

export type MemoKind = "file" | "text" | "image" | "link";

export type MemoEntry = {
  id: string;
  kind: MemoKind;
  title: string;
  path?: string;
  content?: string;
  size?: number;
  /** Unix ms since epoch, as a string. */
  createdAt: string;
  source?: string;
  /** 2026-11-18: user pin; float-to-top is display-level only. */
  pinned?: boolean;
  /** 2026-11-18: user tags (Rust sanitizes on write). */
  tags?: string[];
};

/** Fields `memo_update` may change; omitted = unchanged. */
export type MemoPatch = {
  title?: string;
  content?: string;
  tags?: string[];
  pinned?: boolean;
};

/** Rust stores the first 80 Unicode scalar values as a text/link's default title. */
export function memoDefaultTitle(content: string, maxChars = 80): string {
  return Array.from(content.trim()).slice(0, maxChars).join("");
}

/** dataTransfer type marking an in-page memo drag (Composer accepts these). */
export const MEMO_DRAG_TYPE = "application/x-marionette-memo";

export async function memoList(): Promise<MemoEntry[]> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneMemoEntries() : [];
  try {
    return await invoke<MemoEntry[]>("memo_list");
  } catch {
    return [];
  }
}

/** Explorer drag-in (absolute paths). Returns the full refreshed list. */
export async function memoSavePaths(paths: string[], source?: string): Promise<MemoEntry[]> {
  return await invoke<MemoEntry[]>("memo_save_paths", { paths, source });
}

/** Ctrl+V channel: text, or a bare URL which becomes a link entry. */
export async function memoSaveText(text: string, title?: string, source?: string): Promise<MemoEntry | null> {
  try {
    return await invoke<MemoEntry>("memo_save_text", { text, title, source });
  } catch {
    return null;
  }
}

/** In-place edit/pin/tag. Returns the refreshed list, or null on failure. */
export async function memoUpdate(id: string, patch: MemoPatch): Promise<MemoEntry[] | null> {
  try {
    return await invoke<MemoEntry[]>("memo_update", { id, patch });
  } catch {
    return null;
  }
}

/** Returns the refreshed list, or null when the delete failed (keep what is shown). */
export async function memoDelete(id: string): Promise<MemoEntry[] | null> {
  try {
    return await invoke<MemoEntry[]>("memo_delete", { id });
  } catch {
    return null;
  }
}

/** dataTransfer payload for a memo card drag: `{id, kind}` JSON. */
export type MemoDragPayload = { id: string; kind: MemoKind };

export function encodeMemoDrag(entry: MemoEntry): string {
  return JSON.stringify({ id: entry.id, kind: entry.kind });
}

export function decodeMemoDrag(raw: string | null): MemoDragPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { id?: unknown; kind?: unknown };
    if (typeof parsed.id !== "string" || typeof parsed.kind !== "string") return null;
    if (!["file", "text", "image", "link"].includes(parsed.kind)) return null;
    return { id: parsed.id, kind: parsed.kind as MemoKind };
  } catch {
    return null;
  }
}

/**
 * `text/plain` for a memo drag: the stored path for file/image ( Composer
 * turns it into an attachment / draft path), the body for text/link.
 */
export function memoDragText(entry: MemoEntry): string {
  if ((entry.kind === "file" || entry.kind === "image") && entry.path) return entry.path;
  return entry.content ?? entry.title;
}

/** `1200000` → `1.2 MB`; folders pass through dir_size bytes. */
export function formatMemoSize(size?: number): string {
  if (typeof size !== "number" || size <= 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 102.4) / 10} KB`;
  return `${Math.round(size / (102.4 * 1024)) / 10} MB`;
}

/** Unix-ms string → `刚刚 / 5 分钟前 / 昨天 / 10-24 / 2025-10-24`. */
export function formatMemoAge(createdAt: string, now = Date.now()): string {
  const ms = Number(createdAt);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const diff = now - ms;
  if (diff < 60_000) return t("memo.justNow");
  if (diff < 3_600_000) return t("common.minutesAgo", { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t("common.hoursAgo", { n: Math.floor(diff / 3_600_000) });
  const date = new Date(ms);
  const today = new Date(now);
  const sameYear = date.getFullYear() === today.getFullYear();
  const pad = (n: number) => String(n).padStart(2, "0");
  return sameYear
    ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type MemoImageOrient = "landscape" | "portrait" | "square";

/**
 * Chat-app image box (Telegram / Discord / iMessage): pick which side of the
 * card the bitmap fills, then scale the other side so the whole picture
 * stays visible. 5:4 and wider is landscape, 4:5 and taller is portrait.
 */
export function memoImageOrient(width: number, height: number): MemoImageOrient {
  if (!(width > 0) || !(height > 0)) return "square";
  const ratio = width / height;
  if (ratio >= 5 / 4) return "landscape";
  if (ratio <= 4 / 5) return "portrait";
  return "square";
}

/** Host of a link memo (`www.` stripped). Bad URLs fall back to the raw string. */
export function memoLinkHost(content?: string): string {
  if (!content) return "";
  try {
    return new URL(content).host.replace(/^www\./i, "");
  } catch {
    return content;
  }
}

export type MemoDayGroup = {
  key: string;
  label: string;
  entries: MemoEntry[];
};

function localDayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function localDayLabel(ms: number, now: number): string {
  const date = new Date(ms);
  const today = new Date(now);
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startThat = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startToday - startThat) / 86_400_000);
  if (diffDays === 0) return t("common.today");
  if (diffDays === 1) return t("common.yesterday");
  if (date.getFullYear() === today.getFullYear()) {
    return t("memo.shortDate", { m: date.getMonth() + 1, d: date.getDate() });
  }
  return t("memo.fullDate", { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() });
}

/**
 * Consecutive day buckets for a newest-first list. Invalid timestamps keep
 * their own unlabeled group so they still render.
 */
export function groupMemosByDay(entries: MemoEntry[], now = Date.now()): MemoDayGroup[] {
  const groups: MemoDayGroup[] = [];
  for (const entry of entries) {
    const ms = Number(entry.createdAt);
    const valid = Number.isFinite(ms) && ms > 0;
    const key = valid ? localDayKey(ms) : `unknown:${entry.id}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.entries.push(entry);
      continue;
    }
    groups.push({
      key,
      label: valid ? localDayLabel(ms, now) : "",
      entries: [entry],
    });
  }
  return groups;
}

export type MemoFilterState = {
  kind: MemoKind | "all";
  query: string;
  /** Selected tag chips; multiple = union (any match). */
  activeTags: readonly string[];
};

/**
 * Combined filter for the memo feed (2026-11-18): kind + full-text query
 * (title / content / path / tags) + tag union. Pure — the verify script
 * pins this so MemoBox never grows a second opinion.
 */
export function filterMemoEntries(entries: MemoEntry[], filter: MemoFilterState): MemoEntry[] {
  const query = filter.query.trim().toLowerCase();
  const tags = filter.activeTags.filter(Boolean);
  return entries.filter((entry) => {
    if (filter.kind !== "all" && entry.kind !== filter.kind) return false;
    if (tags.length > 0 && !tags.some((tag) => (entry.tags ?? []).includes(tag))) return false;
    if (!query) return true;
    const haystacks = [entry.title, entry.content, entry.path, ...(entry.tags ?? [])];
    return haystacks.some((text) => (text ?? "").toLowerCase().includes(query));
  });
}

export type PinnedMemoSplit = {
  /** Pinned entries (feed order preserved — usually newest-first). */
  pinned: MemoEntry[];
  /** Day groups for the rest. */
  groups: MemoDayGroup[];
};

/** Float pinned entries into their own top group; the rest keep day buckets. */
export function splitPinnedGroup(entries: MemoEntry[], now = Date.now()): PinnedMemoSplit {
  const pinned = entries.filter((entry) => entry.pinned === true);
  const rest = entries.filter((entry) => entry.pinned !== true);
  return { pinned, groups: groupMemosByDay(rest, now) };
}

/** Tag → count across the whole box, count desc then name (display order). */
export function memoTagVocabulary(entries: MemoEntry[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.tags ?? []) {
      if (!tag) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * Composer text for picked memos (§4.1 收/找/用). `dialog` hands the items to a
 * new dialog as context; `doc` asks the agent to organize them into a note
 * under the project's docs/notes/. Prefilled only — the user sends it.
 */
export function memoPrompt(entries: MemoEntry[], intent: "dialog" | "doc"): string {
  const lines = entries.map((entry) => {
    if (entry.kind === "link")
      return t("memo.composerLink", { title: entry.title, content: entry.content ?? "" }).trimEnd();
    if (entry.kind === "text") {
      const body = (entry.content ?? entry.title).trim().replace(/\n/g, "\n  > ");
      return t("memo.composerExcerpt", { body });
    }
    return entry.kind === "image"
      ? t("memo.composerImage", { path: entry.path ?? entry.title })
      : t("memo.composerFile", { path: entry.path ?? entry.title });
  });
  const list = lines.join("\n");
  if (intent === "doc") {
    const date = new Date().toISOString().slice(0, 10);
    return [
      t("memo.docPrompt", { count: entries.length }),
      t("memo.docPromptSave", { date }),
      "",
      list,
    ].join("\n");
  }
  return [t("memo.dialogPrompt", { count: entries.length }), "", list, "", ""].join("\n");
}
