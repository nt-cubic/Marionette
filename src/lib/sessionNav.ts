/**
 * 会话间导航与消息跳转（2026-12-21）：跳到上一个 / 下一个「需要你」的会话、
 * 在对话内按提示词逐条上下跳、跳到某条消息的快速列表，以及关掉最后一个标签
 * 之后的连点保护。
 *
 * 纯函数、无 DOM；键盘与滚动落在 App.tsx / TranscriptView.tsx。
 * 回归：scripts/verify-session-nav.mts。
 */

import type { SessionStatus } from "./types";

// ── 需要你的会话 ─────────────────────────────────────────────────────────

export type NeedsYouFact = {
  id: string;
  status?: SessionStatus;
  /** 现有 needsYou 投影：权限 / 提问 / 计划卡在等。 */
  needsYou?: boolean;
};

/** 等权限 / 提问 / 计划，或出错的会话——按传入顺序（侧栏顺序）保留。 */
export function needsYouOrder(sessions: readonly NeedsYouFact[]): string[] {
  const out: string[] = [];
  for (const session of sessions) {
    if (session.needsYou || session.status === "error") out.push(session.id);
  }
  return out;
}

/**
 * 从 `currentId` 出发的下一个（dir = 1）/ 上一个（dir = -1）。
 * 当前会话不在名单里：向下取第一个、向上取最后一个（循环）。
 */
export function nextNeedsYouId(
  ids: readonly string[],
  currentId: string | undefined | null,
  dir: 1 | -1,
): string | null {
  if (ids.length === 0) return null;
  const at = currentId ? ids.indexOf(currentId) : -1;
  if (at < 0) return dir === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[(at + dir + ids.length) % ids.length] ?? null;
}

// ── 对话内按提示词跳转 ───────────────────────────────────────────────────

/**
 * 渲染单元里提示词（你）的下标 `promptIndices` 升序；`anchorIndex` 是视口顶部那张卡
 * （贴底时就是最后一张）。向下取严格在它之后的第一条，向上取严格在它之前的最后一条；
 * 没有就不动（返回 null）——不做首尾环绕，免得一下跳到对话另一头。
 */
export function promptJumpTarget(
  promptIndices: readonly number[],
  anchorIndex: number,
  dir: 1 | -1,
): number | null {
  if (promptIndices.length === 0) return null;
  if (dir === 1) {
    for (const index of promptIndices) {
      if (index > anchorIndex) return index;
    }
    return null;
  }
  let previous: number | null = null;
  for (const index of promptIndices) {
    if (index < anchorIndex) previous = index;
    else break;
  }
  return previous;
}

// ── 跳到某条消息（快速列表） ─────────────────────────────────────────────

export type JumpItem = {
  /** 渲染单元 key，滚动与高亮都认它。 */
  key: string;
  /** 渲染单元下标。 */
  index: number;
  /** 提示词正文（单行摘要）。 */
  text: string;
  /** 提示词时间（ISO）。 */
  createdAt: string;
  timeLabel?: string;
};

/** Collapse whitespace and stop at a Unicode code point boundary. Large
 * pastes must not allocate a character array for the entire message. */
export function promptSummary(text: string, max = 96): string {
  if (max < 1) return "";
  if (text.length <= max) return text.replace(/\s+/g, " ").trim();
  const chars: string[] = [];
  for (const [word] of text.matchAll(/\S+/gu)) {
    if (chars.length) chars.push(" ");
    for (const char of word) {
      if (chars.length >= max) return chars.slice(0, max - 1).join("") + "…";
      chars.push(char);
    }
  }
  return chars.join("");
}

/** 大小写不敏感的子串过滤；空查询给全部。 */
export function filterJumpItems(items: readonly JumpItem[], query: string): JumpItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter((item) => item.text.toLowerCase().includes(needle) ||
    item.timeLabel?.toLowerCase().includes(needle));
}

/** 列表的键盘游标：上下循环，Home / End 到首尾；过滤后越界就落回 0。 */
export function nextListIndex(
  count: number,
  current: number,
  key: string,
): number {
  if (count <= 0) return 0;
  const at = Math.min(Math.max(0, current), count - 1);
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return at;
}

// ── 关掉最后一个标签的连点保护 ───────────────────────────────────────────

/** 关掉最后一个标签之后，这段时间内的再次关闭 / 中键一律忽略。 */
export const LAST_TAB_CLOSE_GUARD_MS = 500;

export function tabCloseAllowed(lastGuardAt: number, now: number): boolean {
  return lastGuardAt <= 0 || now - lastGuardAt >= LAST_TAB_CLOSE_GUARD_MS;
}

/** 只有「这一下关掉的是最后一个标签」才重新起算保护窗口。 */
export function nextCloseGuardAt(wasLastTab: boolean, previous: number, now: number): number {
  return wasLastTab ? now : previous;
}
