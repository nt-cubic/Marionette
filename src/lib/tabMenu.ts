/**
 * Tab / group right-click menu plan (2026-12-12).
 *
 * Pure row list: the component turns each row into a button. Kept out of
 * `SessionTabs` so the scope rules have a regression test:
 * - "close other tabs" never leaves the named group the tab lives in (the
 *   strip also holds whole-page tabs and other projects' conversations);
 * - "close the group" only exists for a named group with more than one tab â
 *   surface / flat groups have no header to right-click;
 * - a group header offers exactly one destructive row plus fold/unfold.
 */

export type TabMenuRowId =
  | "close"
  | "close-others"
  | "close-group"
  | "open-right"
  | "open-bottom"
  | "popout"
  | "watch"
  | "toggle-group";

export type TabMenuRow = {
  id: TabMenuRowId;
  /** Row closes or discards something: the label carries the red. */
  danger: boolean;
  /** Hairline above this row (first row of a new section). */
  separatorBefore: boolean;
};

/** What the strip knows about the tab being right-clicked. */
export type TabMenuContext = {
  /** Tab id (session id, `document:<path>`, `browser:<pageId>`, `memo`). */
  tabId: string;
  /** The named group containing the tab, if any (`surface` / `flat` = none). */
  group: { key: string; label: string; tabIds: readonly string[] } | null;
  /** Strip can split the pane (more than one tab in this pane). */
  canSplit: boolean;
  /** Tab can be torn off into its own window. */
  canPopOut: boolean;
  /** Tab is a conversation another one can watch. */
  canWatch?: boolean;
};

export function tabMenuRows(ctx: TabMenuContext): TabMenuRow[] {
  const rows: TabMenuRow[] = [
    { id: "close", danger: true, separatorBefore: false },
  ];
  const group = ctx.group && ctx.group.label ? ctx.group : null;
  const siblings = group ? group.tabIds.filter((id) => id !== ctx.tabId) : [];
  if (siblings.length > 0) {
    rows.push({ id: "close-others", danger: true, separatorBefore: false });
  }
  if (group && group.tabIds.length > 1) {
    rows.push({ id: "close-group", danger: true, separatorBefore: true });
  }
  if (ctx.canSplit) {
    rows.push({ id: "open-right", danger: false, separatorBefore: true });
    rows.push({ id: "open-bottom", danger: false, separatorBefore: false });
  }
  if (ctx.canPopOut) {
    rows.push({ id: "popout", danger: false, separatorBefore: !ctx.canSplit });
  }
  if (ctx.canWatch) {
    rows.push({ id: "watch", danger: false, separatorBefore: true });
  }
  return rows;
}

/** Rows for a group header. The header itself always offers close + fold. */
export function groupMenuRows(): TabMenuRow[] {
  return [
    { id: "close-group", danger: true, separatorBefore: false },
    { id: "toggle-group", danger: false, separatorBefore: true },
  ];
}

/** Tab ids "close other tabs" would close, given the clicked tab's group. */
export function closeOthersIds(ctx: {
  tabId: string;
  group: { tabIds: readonly string[] } | null;
}): string[] {
  if (!ctx.group) return [];
  return ctx.group.tabIds.filter((id) => id !== ctx.tabId);
}

/**
 * Split a batch close into what may close now and what needs the discard
 * confirm first. A document with unsaved changes keeps its page: closing it
 * in the same click would silently drop the draft, so the caller raises the
 * existing confirm for that one path.
 */
export function planBatchClose(input: {
  tabIds: readonly string[];
  /** `documentTabPath` for a tab id (`null` for sessions / browser / memo). */
  documentPathOf: (tabId: string) => string | null;
  isDocDirty: (path: string) => boolean;
}): { closable: string[]; dirtyDocPaths: string[] } {
  const closable: string[] = [];
  const dirtyDocPaths: string[] = [];
  for (const tabId of new Set(input.tabIds)) {
    if (!tabId) continue;
    const path = input.documentPathOf(tabId);
    if (path && input.isDocDirty(path)) {
      dirtyDocPaths.push(path);
      continue;
    }
    closable.push(tabId);
  }
  return { closable, dirtyDocPaths };
}
