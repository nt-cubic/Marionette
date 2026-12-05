/**
 * Project tab groups (PL4, 2026-12-04).
 *
 * Pure, presentation-only helpers. The split tree (`PaneLeaf.tabIds`) is not
 * changed: groups are derived at render time from `tabId -> project / document
 * path`. See plan-project-library.md 2.5.
 */

export type ProjectRef = {
  id: string;
  name: string;
  rootPath: string;
};

export type TabLookupEntry =
  | {
      kind: "session";
      projectId?: string | null;
      lastActiveAt?: string | number | null;
      label?: string;
    }
  | {
      kind: "document";
      path: string;
      lastActiveAt?: string | number | null;
      label?: string;
    }
  | {
      kind: "surface";
      lastActiveAt?: string | number | null;
      label?: string;
    };

export type TabGroupKind = "project" | "chat" | "other" | "surface";

export type TabGroup = {
  /** Stable key. Project groups are `project:<id>`. */
  key: string;
  kind: TabGroupKind;
  label: string;
  projectId?: string;
  tabIds: string[];
  /** Newest tab activity in the group; used only for ordering. */
  lastActiveAt: number;
};

export const CHAT_GROUP_KEY = "group:chat";
export const OTHER_GROUP_KEY = "group:other";
export const SURFACE_GROUP_KEY = "group:surface";

/** Mirrors `api::CHAT_PROJECT_ID` so this module stays pure. */
const CHAT_PROJECT_ID = "project-chat";

const DEFAULT_CHAT_LABEL = "聊天";
const DEFAULT_OTHER_LABEL = "其它";

export type GroupTabsOptions = {
  activeTabId?: string | null;
  /** Group keys in the order the user dragged them to. Groups not listed keep
   *  the order their first tab was opened in, after the listed ones. */
  groupOrder?: readonly string[];
  projects?: readonly ProjectRef[];
  chatLabel?: string;
  otherLabel?: string;
};

function stampMs(raw: string | number | null | undefined): number {
  if (raw == null || raw === "") return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber) && (asNumber > 1e11 || asNumber === 0)) return asNumber;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Deepest project root containing `path` (case-insensitive, path-boundary safe). */
export function projectForPath(
  path: string,
  projects: readonly ProjectRef[],
): ProjectRef | null {
  const normalized = normalizePath(path);
  if (!normalized) return null;
  let best: ProjectRef | null = null;
  let bestLen = -1;
  for (const project of projects) {
    const root = normalizePath(project.rootPath);
    if (!root) continue;
    if (normalized !== root && !normalized.startsWith(`${root}/`)) continue;
    if (root.length > bestLen) {
      best = project;
      bestLen = root.length;
    }
  }
  return best;
}

function projectGroup(
  project: ProjectRef,
): { key: string; kind: TabGroupKind; label: string; projectId: string } {
  return {
    key: `project:${project.id}`,
    kind: "project",
    label: project.name,
    projectId: project.id,
  };
}

/**
 * Group `tabIds` into Edge-style project groups.
 *
 * Order: the active tab's group first, the rest by newest activity, surface
 * tabs (browser / memo / council / usage / diff) ungrouped at the end.
 * Inside a group the caller's tab order is preserved.
 */
export function groupTabs(
  tabIds: readonly string[],
  lookup: (tabId: string) => TabLookupEntry | undefined,
  opts: GroupTabsOptions = {},
): TabGroup[] {
  const projects = opts.projects ?? [];
  const chatLabel = opts.chatLabel ?? DEFAULT_CHAT_LABEL;
  const otherLabel = opts.otherLabel ?? DEFAULT_OTHER_LABEL;
  const groups = new Map<string, TabGroup>();
  const surfaceTabs: string[] = [];
  const seen = new Set<string>();

  for (const tabId of tabIds) {
    if (!tabId || seen.has(tabId)) continue;
    seen.add(tabId);
    const entry = lookup(tabId);
    if (!entry || entry.kind === "surface") {
      surfaceTabs.push(tabId);
      continue;
    }

    let meta: { key: string; kind: TabGroupKind; label: string; projectId?: string };
    if (entry.kind === "document") {
      const project = projectForPath(entry.path, projects);
      meta = project
        ? projectGroup(project)
        : { key: OTHER_GROUP_KEY, kind: "other", label: otherLabel };
    } else {
      const project =
        entry.projectId && entry.projectId !== CHAT_PROJECT_ID
          ? projects.find((item) => item.id === entry.projectId) ?? null
          : null;
      meta = project
        ? projectGroup(project)
        : { key: CHAT_GROUP_KEY, kind: "chat", label: chatLabel };
    }

    const at = stampMs(entry.lastActiveAt);
    const existing = groups.get(meta.key);
    if (existing) {
      existing.tabIds.push(tabId);
      existing.lastActiveAt = Math.max(existing.lastActiveAt, at);
    } else {
      groups.set(meta.key, {
        key: meta.key,
        kind: meta.kind,
        label: meta.label,
        ...(meta.projectId ? { projectId: meta.projectId } : {}),
        tabIds: [tabId],
        lastActiveAt: at,
      });
    }
  }

  // Groups stay where they are, like a browser's tab groups: clicking a tab
  // must never move its group (the old "active group first, then newest"
  // order shifted the strip under the pointer). Only a drag reorders them.
  const rank = new Map((opts.groupOrder ?? []).map((key, index) => [key, index]));
  const opened = [...groups.values()];
  const ordered = opened
    .map((group, index) => ({ group, index }))
    .sort((a, b) => {
      const ra = rank.get(a.group.key);
      const rb = rank.get(b.group.key);
      if (ra != null && rb != null) return ra - rb;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return a.index - b.index;
    })
    .map((item) => item.group);

  if (surfaceTabs.length > 0) {
    ordered.push({
      key: SURFACE_GROUP_KEY,
      kind: "surface",
      label: "",
      tabIds: surfaceTabs,
      lastActiveAt: 0,
    });
  }
  return ordered;
}

/** Group containing `tabId`, if any. */
export function groupForTab(
  groups: readonly TabGroup[],
  tabId: string,
): TabGroup | undefined {
  return groups.find((group) => group.tabIds.includes(tabId));
}

/**
 * Visual order for Ctrl+Tab / Ctrl+1..9. Collapsed groups disappear entirely
 * (plan 2.5: keyboard follows the strip and skips folded tabs).
 */
export function keyboardTabOrder(
  groups: readonly TabGroup[],
  collapsedKeys: Iterable<string>,
): string[] {
  const collapsed = new Set(collapsedKeys);
  const order: string[] = [];
  for (const group of groups) {
    if (group.kind !== "surface" && collapsed.has(group.key)) continue;
    order.push(...group.tabIds);
  }
  return order;
}

/**
 * Overflow policy: fold the least-recently-used group that does not contain
 * the active tab. Returns the next key to fold, or null when nothing is left.
 * Surface tabs are never folded; when only the active group remains the strip
 * falls back to horizontal scrolling.
 */
export function nextAutoCollapseKey(
  groups: readonly TabGroup[],
  activeTabId: string | null | undefined,
  collapsedKeys: Iterable<string>,
  protectedKeys: Iterable<string> = [],
): string | null {
  const collapsed = new Set(collapsedKeys);
  const protectedSet = new Set(protectedKeys);
  const activeGroup = activeTabId ? groupForTab(groups, activeTabId) : undefined;
  let candidate: TabGroup | null = null;
  for (const group of groups) {
    if (group.kind === "surface") continue;
    if (group.key === activeGroup?.key) continue;
    if (collapsed.has(group.key) || protectedSet.has(group.key)) continue;
    if (!candidate || group.lastActiveAt < candidate.lastActiveAt) candidate = group;
  }
  return candidate?.key ?? null;
}
