/** Stable document tab id plus the one browser display policy used by App. */
export const DOCUMENT_SURFACE_PREFIX = "document:";

/**
 * Browser pages are first-class pane tabs (2026-12-08): one id per backend
 * browser page, grouped under a fixed browser tab group.
 */
export const BROWSER_PAGE_PREFIX = "browser:";

export function documentSurfaceTabId(path: string): string {
  return DOCUMENT_SURFACE_PREFIX + path;
}

export function browserPageTabId(pageId: string): string {
  return BROWSER_PAGE_PREFIX + pageId;
}

export function browserTabPageId(tabId: string): string | null {
  return tabId.startsWith(BROWSER_PAGE_PREFIX)
    ? tabId.slice(BROWSER_PAGE_PREFIX.length)
    : null;
}

export function browserTabToOpenInWorkspace(
  fresh: readonly { id: string; display: "background" | "workspace" }[],
  suppressActivate = false,
): string | null {
  if (suppressActivate) return null;
  for (let index = fresh.length - 1; index >= 0; index -= 1) {
    const tab = fresh[index]!;
    if (tab.display === "workspace") return tab.id;
  }
  return null;
}
