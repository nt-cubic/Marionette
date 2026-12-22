/**
 * 会话标记（2026-12-21）：静音 / 手动未读。
 *
 * - 静音存在会话行上（`Session.muted`，Rust `set_session_muted` 落盘）：ACP 的
 *   完成提示音与任务栏提醒由 Rust `desktop_notify.rs` 在 WebView2 挂起时也会发，
 *   所以静音必须后端也认，只在前端拦是假的。未读点照旧。
 * - 手动标的未读记在 localStorage：`doneUnreadIds` 本身是内存态，但「手动」是用户
 *   的明确意图，重载页面不该丢。自动规则不变（打开对话即已读）。
 *
 * 纯函数 + localStorage，无 React；回归：scripts/verify-session-nav.mts。
 */

import type { Session } from "./types";

export function sessionIsMuted(session: Pick<Session, "muted">): boolean {
  return session.muted === true;
}

const MANUAL_UNREAD_KEY = "marionette-session-manual-unread";

function readStore(storage: Storage | null): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(MANUAL_UNREAD_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

function writeStore(storage: Storage | null, ids: readonly string[]): void {
  if (!storage) return;
  try {
    if (ids.length === 0) storage.removeItem(MANUAL_UNREAD_KEY);
    else storage.setItem(MANUAL_UNREAD_KEY, JSON.stringify(ids));
  } catch {
    // private mode / quota — the in-memory set still works for this window
  }
}

/** Ids the user marked unread by hand and that are still unread. */
export function loadManualUnreadIds(storage: Storage | null = safeStorage()): string[] {
  return readStore(storage);
}

/** Drop manual marks that no longer are unread (opened, deleted, marked read). */
export function pruneManualUnreadIds(
  unread: ReadonlySet<string>,
  storage: Storage | null = safeStorage(),
): void {
  const stored = readStore(storage);
  const kept = stored.filter((id) => unread.has(id));
  if (kept.length !== stored.length) writeStore(storage, kept);
}

/** Apply a manual read / unread intent to both the set and the store. */
export function withManualUnread(
  current: ReadonlySet<string>,
  sessionId: string,
  unread: boolean,
  storage: Storage | null = safeStorage(),
): Set<string> {
  const next = new Set(current);
  if (unread) next.add(sessionId);
  else next.delete(sessionId);
  const stored = new Set(readStore(storage));
  if (unread) stored.add(sessionId);
  else stored.delete(sessionId);
  writeStore(storage, [...stored].filter((id) => next.has(id)));
  return next;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
