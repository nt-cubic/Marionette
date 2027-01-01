import type { Session } from "./types";
import {
  addTabToPane,
  collectLeaves,
  deserialize,
  emptyWorkspace,
  findPane,
  focusedSessionId,
  migrateFromFlat,
  openSessionIds as tabIdsFromTree,
  openTabIds,
  paneOfSession,
  type SplitNode,
  type SplitLayoutV1,
  type SplitWorkspaceState,
} from "./splitWorkspace";

import { checkpoint, UI_SNAPSHOT_KEY as STORAGE_KEY } from "./workbenchRecovery";

const SHELF_COLLAPSE_KEY = "marionette-project-shelf-collapsed";

/** Last focused dialog + open tabs — restored on cold start. */
export type UiRestoreSnapshot = {
  sessionId: string;
  projectId: string;
  openSessionIds: string[];
  updatedAt: number;
  /** Optional pane tree. Missing = pre-split snapshot; restore via migrateFromFlat. */
  splitLayout?: SplitLayoutV1;
  /** Document / memo tabs in the conversation-adjacent surface. */
  surface?: WorkspaceSurfaceSnapshot;
};

export type WorkspaceSurfaceActive =
  | { kind: "document"; path: string }
  | { kind: "memo" };

export type WorkspaceSurfaceSnapshot = {
  documents: { path: string; title: string }[];
  memoOpen: boolean;
  active: WorkspaceSurfaceActive | null;
};

function safeDocumentPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!path) return null;
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(path) ? path : null;
}

function sanitizeSurface(value: unknown): WorkspaceSurfaceSnapshot | undefined {
  if (!value || typeof value !== "object") return undefined;
  const rec = value as Record<string, unknown>;
  const rawDocs = Array.isArray(rec.documents) ? rec.documents : [];
  const documents: WorkspaceSurfaceSnapshot["documents"] = [];
  const seenPaths = new Set<string>();
  for (const raw of rawDocs.slice(0, 20)) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const path = safeDocumentPath(row.path);
    if (!path || seenPaths.has(path)) continue;
    seenPaths.add(path);
    const title =
      typeof row.title === "string" && row.title.trim()
        ? row.title.trim().slice(0, 240)
        : (path.split(/[\\/]/).filter(Boolean).pop() ?? path);
    documents.push({ path, title });
  }

  const rawActive = rec.active;
  let active: WorkspaceSurfaceActive | null = null;
  // Legacy snapshots may contain Browser URLs and active:{kind:"browser"}.
  // They stay inert: recreating a child WebView2 during startup can wedge the
  // window, and a crash would then restore the same page again next launch.
  if (
    rawActive &&
    typeof rawActive === "object" &&
    (rawActive as Record<string, unknown>).kind !== "browser"
  ) {
    const row = rawActive as Record<string, unknown>;
    if (row.kind === "memo") active = { kind: "memo" };
    if (row.kind === "document") {
      const path = safeDocumentPath(row.path);
      if (path && seenPaths.has(path)) active = { kind: "document", path };
    }
  }

  return {
    documents,
    memoOpen: rec.memoOpen === true,
    active,
  };
}

export type RestoredWorkspace = {
  session: Session;
  openSessionIds: string[];
  splitState: SplitWorkspaceState;
};

/**
 * Project ids the user collapsed in the left shelf.
 * Missing ids default to expanded. New projects start expanded.
 */
export function loadCollapsedProjectIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SHELF_COLLAPSE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((id): id is string => typeof id === "string" && id.trim() !== "")
    );
  } catch {
    return new Set();
  }
}

export function saveCollapsedProjectIds(ids: Set<string> | Iterable<string>): void {
  try {
    const list = [...ids].filter((id) => id.trim() !== "");
    window.localStorage.setItem(SHELF_COLLAPSE_KEY, JSON.stringify(list));
  } catch {
    // localStorage might be disabled or full
  }
}

/**
 * Remember which dialog the user was looking at (and which tabs were open).
 * Session agent / model / mode / effort already live on the session row on disk;
 * this only picks *which* row to focus after relaunch.
 */
export function saveUiRestore(snap: {
  sessionId: string;
  projectId: string;
  openSessionIds: string[];
  splitLayout?: SplitLayoutV1;
  surface?: WorkspaceSurfaceSnapshot;
}): void {
  const sessionId = snap.sessionId?.trim() ?? "";
  if (sessionId.startsWith("session-empty-")) return;
  try {
    const openSessionIds = (snap.openSessionIds ?? [])
      .map((id) => id.trim())
      .filter((id) => id && !id.startsWith("session-empty-"));
    const payload: UiRestoreSnapshot = {
      sessionId,
      projectId: snap.projectId?.trim() ?? "",
      openSessionIds: !sessionId || openSessionIds.includes(sessionId)
        ? openSessionIds
        : [sessionId, ...openSessionIds],
      updatedAt: Date.now(),
    };
    if (snap.splitLayout?.version === 1) payload.splitLayout = snap.splitLayout;
    const surface = sanitizeSurface(snap.surface);
    if (surface) payload.surface = surface;
    const raw = JSON.stringify(payload);
    window.localStorage.setItem(STORAGE_KEY, raw);
    checkpoint(STORAGE_KEY, raw);
  } catch {
    // localStorage might be disabled or full
  }
}

const CLOSED_TABS_KEY = "marionette-closed-tabs";

export function saveClosedTabs(ids: string[]): void {
  try {
    window.localStorage.setItem(CLOSED_TABS_KEY, JSON.stringify(ids.slice(0, 20)));
  } catch {
    /* ignore */
  }
}

export function loadClosedTabs(): string[] {
  try {
    const raw = window.localStorage.getItem(CLOSED_TABS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.trim() !== "");
  } catch {
    return [];
  }
}

export function parseUiRestore(raw: unknown): UiRestoreSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.sessionId !== "string") return null;
  const openSessionIds = Array.isArray(rec.openSessionIds)
    ? rec.openSessionIds.filter((id): id is string => typeof id === "string" && id.trim() !== "")
    : [];
  const snap: UiRestoreSnapshot = {
    sessionId: rec.sessionId.trim(),
    projectId: typeof rec.projectId === "string" ? rec.projectId.trim() : "",
    openSessionIds,
    updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : 0,
  };
  if (rec.splitLayout && typeof rec.splitLayout === "object") {
    const layout = rec.splitLayout as Record<string, unknown>;
    if (layout.version === 1) snap.splitLayout = rec.splitLayout as SplitLayoutV1;
  }
  const surface = sanitizeSurface(rec.surface);
  if (surface) snap.surface = surface;
  return snap;
}

export function loadUiRestore(): UiRestoreSnapshot | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parseUiRestore(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Rebuild the pane tree from a snapshot. Detached URL wins and ignores the
 * saved tree. Bad / empty trees fall back to the flat tab list.
 */
export function restoreSplitFromSnapshot(
  saved: UiRestoreSnapshot | null,
  knownSessionIds: ReadonlySet<string>,
  opts?: {
    maxLeaves?: number;
    excludeSessionIds?: ReadonlySet<string>;
    detachedSessionId?: string | null;
    /**
     * Surface-tab restore gate (2026-11-18): memo / document:<path> / browser
     * tabs ride in the serialized tree; the App decides which kinds survive a
     * cold start (browser never does — no child WebView at boot).
     */
    isKnownTab?: (tabId: string) => boolean;
  },
): SplitWorkspaceState {
  const detachedId = opts?.detachedSessionId?.trim();
  if (detachedId) {
    return knownSessionIds.has(detachedId) ? migrateFromFlat([detachedId], detachedId) : emptyWorkspace();
  }
  if (!saved) return emptyWorkspace();
  const exclude = opts?.excludeSessionIds ?? new Set<string>();
  const maxLeaves = opts?.maxLeaves;
  if (saved.splitLayout) {
    const tree = deserialize(saved.splitLayout, knownSessionIds, {
      maxLeaves,
      excludeSessionIds: exclude,
      isKnownTab: opts?.isKnownTab,
    });
    // Surface tabs count too: a tree holding a memo tab next to live sessions
    // must not be discarded just because it has no session of its own.
    if (tabIdsFromTree(tree).length > 0 || openTabIds(tree).length > 0) return tree;
  }
  const tabs = saved.openSessionIds.filter((id) => knownSessionIds.has(id) && !exclude.has(id));
  const focus =
    knownSessionIds.has(saved.sessionId) && !exclude.has(saved.sessionId)
      ? saved.sessionId
      : (tabs[0] ?? "");
  return migrateFromFlat(tabs, focus);
}

/**
 * Choose the session to focus after loading all project sessions.
 * Priority: detached URL → last UI focus (pane tree if present). No snapshot
 * (first launch / cleared storage / stale ids) leaves the workspace empty.
 */
export function pickRestoredSession(
  loaded: Session[],
  opts?: {
    detachedSessionId?: string | null;
    excludeSessionIds?: ReadonlySet<string>;
    maxLeaves?: number;
    snapshot?: UiRestoreSnapshot | null;
    /** Surface-tab restore gate — forwarded to restoreSplitFromSnapshot. */
    isKnownTab?: (tabId: string) => boolean;
  },
): RestoredWorkspace | null {
  if (loaded.length === 0) return null;
  const byId = new Map(loaded.map((s) => [s.id, s]));
  const known = new Set(byId.keys());

  const detachedId = opts?.detachedSessionId?.trim();
  if (detachedId) {
    const det = byId.get(detachedId);
    if (!det) return null;
    return {
      session: det,
      openSessionIds: [det.id],
      splitState: migrateFromFlat([det.id], det.id),
    };
  }

  const saved =
    opts && Object.prototype.hasOwnProperty.call(opts, "snapshot")
      ? (opts.snapshot ?? null)
      : loadUiRestore();
  const tree = restoreSplitFromSnapshot(saved, known, opts);
  const ids = tabIdsFromTree(tree);
  if (ids.length === 0) return null;
  const focusId = focusedSessionId(tree) || ids[0];
  const session = byId.get(focusId!) ?? byId.get(ids[0]!);
  if (!session) return null;
  return { session, openSessionIds: ids, splitState: tree };
}

/** Leaf ids and history are normalized after mounting a flat tab strip.
 * Compare what the user actually saw: pane order, sizes, tabs and focus. */
export function workspaceView(state: SplitWorkspaceState): string {
  function view(node: SplitNode): unknown {
    if (node.type === "leaf") {
      return [node.id === state.focusedPaneId, node.tabIds, node.activeTabId];
    }
    return [node.axis, node.ratio, view(node.a), view(node.b)];
  }
  return JSON.stringify(view(state.root));
}

/** Once a user has edited or rearranged the available workspace, only bring
 * back tabs that just became available. Preserve closed tabs, all active
 * panes, document/browser tabs and the existing split ratios. */
export function recoverBackgroundTabs(
  current: SplitWorkspaceState,
  previous: SplitWorkspaceState,
  recovered: ReadonlySet<string>,
): SplitWorkspaceState {
  let result = current;
  const open = new Set(openTabIds(current));
  for (const leaf of collectLeaves(previous.root)) {
    let last: string | null = null;
    for (const id of leaf.tabIds) {
      if (open.has(id)) { last = id; continue; }
      if (!recovered.has(id)) continue;
      const before = last ? paneOfSession(result, last) : null;
      const next = before ? undefined : leaf.tabIds.find(other => open.has(other));
      const after = next ? paneOfSession(result, next) : null;
      const target = before ?? after ?? findPane(result, leaf.id);
      const index = last && before ? before.tabIds.indexOf(last) + 1 :
        next && after ? after.tabIds.indexOf(next) : undefined;
      result = addTabToPane(result, target?.id ?? result.focusedPaneId, id, index, { activate: false });
      open.add(id);
      last = id;
    }
  }
  return result;
}

/** Preserve a temporarily unreadable project's tabs in checkpoints without
 * drawing them or reviving any tabs the user can still open and close. The
 * list only shrinks over the lifetime of a partial startup. */
export function pendingWorkspaceTabs(
  snapshot: UiRestoreSnapshot | null,
  loaded: readonly Session[],
  options: Parameters<typeof restoreSplitFromSnapshot>[2] = {},
) {
  const ids = new Set(snapshot ? [...snapshot.openSessionIds, snapshot.sessionId] : []);
  const original = restoreSplitFromSnapshot(snapshot, ids, options);
  const offline = new Set(tabIdsFromTree(original));
  for (const row of loaded) offline.delete(row.id);
  return {
    available(rows: readonly Session[]) {
      for (const row of rows) offline.delete(row.id);
    },
    checkpoint(current: SplitWorkspaceState, detached: ReadonlySet<string>) {
      for (const id of detached) offline.delete(id);
      return offline.size ? recoverBackgroundTabs(current, original, offline) : current;
    },
  };
}
