/**
 * Pop a dialog into its own Tauri window for multi-monitor / OS snap layouts.
 *
 * Secondary windows load the same SPA with `?detached=<sessionId>`. The main
 * window keeps the shared ACP backend; closing main still shuts the process.
 *
 * Drag tear-off uses a lightweight DOM "ghost" chip; the real WebView is only
 * created on mouse-up (see SessionTabs).
 *
 * Close on secondary windows only *hides* them (Windows tao WebView teardown
 * panics). Hidden shells are reaped: excess ones are navigated to about:blank
 * to drop the React tree; reopening reloads the detached URL.
 */

import { invoke } from "@tauri-apps/api/core";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow, getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { Webview } from "@tauri-apps/api/webview";
import { isTauriRuntime } from "./api";
import { clientPointFromScreen } from "./splitWorkspace";
import type { Session } from "./types";

/**
 * Webview-controller hide/show must pair with the OS window calls: the
 * webview-level call is what arms WebView2 suspension while hidden
 * (vendor/wry patch) and what lifts it before a re-show — skip the show
 * half and the window comes back blank.
 */
async function withDetachedWebview(
  label: string,
  op: "hide" | "show",
): Promise<void> {
  try {
    const wv = await Webview.getByLabel(label);
    if (!wv) return;
    if (op === "hide") await wv.hide();
    else await wv.show();
  } catch {
    /* webview-level op is the suspend hook — failure means stock behavior */
  }
}

export type DetachWindowOpts = {
  /** Open near the OS cursor (drag drop / optional click). */
  atCursor?: boolean;
};

/** Cursor offset into the new window so the titlebar sits under the drop point. */
const GRAB_OFFSET_X = 72;
const GRAB_OFFSET_Y = 14;

/**
 * Hidden shells stay fully warm for this long (instant re-open).
 * After that, only MAX_HIDDEN_DETACHED aged shells keep their SPA loaded;
 * older excess go to about:blank (host stays — no tao destroy).
 */
export const HIDDEN_DETACHED_GRACE_MS = 10 * 60 * 1000;
/** How many *aged* (past grace) hidden shells may keep a full SPA resident. */
export const MAX_HIDDEN_DETACHED = 2;

export const DETACHED_HIDDEN_EVENT = "marionette-detached-hidden";
/** Detached SPA has subscribed to acp-event and now owns that session's stream. */
export const DETACHED_READY_EVENT = "marionette-detached-ready";

/** Detached window asks the main window to re-adopt its dialog tab. */
export const MERGE_BACK_EVENT = "marionette-merge-back";
/** Detached drag hovering over main → main lights up its tab strip. */
export const MERGE_HIGHLIGHT_EVENT = "marionette-merge-highlight";

export type MergeBackPayload = {
  sessionId: string;
  /** Origin window label — main ignores echoes from itself. */
  origin?: string;
  /** Optional; main prefers to read the cursor itself (DPI-safe). */
  dropClient?: { x: number; y: number };
  /** Surface merge-back (2026-11-18): memo/document windows carry this instead. */
  surface?: { kind: "memo" } | { kind: "document"; path: string };
};

export type MergeHighlightPayload = {
  active: boolean;
  origin?: string;
};

export type DetachedReadyPayload = {
  sessionId: string;
};

/** Tell Rust which window should receive this session's ACP stream. */
export async function setDetachedSessionOwner(
  sessionId: string,
  visible: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_detached_session_owner", { sessionId, visible });
  } catch {
    /* optional */
  }
}

/**
 * Report per-session stream interest so Rust can defer+coalesce text chunks
 * for sessions the user is not looking at: 0 hidden, 1 visible but unfocused,
 * 2 focused. Omitted ids keep their current level; Rust clamps >2 to 2.
 */
export async function setStreamInterests(
  levels: Record<string, number>
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_stream_interests", { levels });
  } catch {
    /* optional */
  }
}

/** Parent @-delegate child → parent, else the session itself. */
export function acpUiRootSessionId(
  sessionId: string,
  parentIdOf: (id: string) => string | null | undefined
): string {
  return parentIdOf(sessionId) || sessionId;
}

/**
 * Whether this window should apply an ACP event / persist transcript+status.
 * Detached shells only own their URL session (and its delegate children).
 * Main owns everything that is not in a visible detached window.
 */
export function shouldHandleAcpSession(
  sessionId: string,
  opts: {
    detachedSessionId: string | null;
    detachedOwnedIds: ReadonlySet<string>;
    parentIdOf: (id: string) => string | null | undefined;
  }
): boolean {
  if (!sessionId) return true;
  const root = acpUiRootSessionId(sessionId, opts.parentIdOf);
  if (opts.detachedSessionId) {
    return sessionId === opts.detachedSessionId || root === opts.detachedSessionId;
  }
  return !opts.detachedOwnedIds.has(sessionId) && !opts.detachedOwnedIds.has(root);
}

/** label → last hidden / last used ms (for LRU reap). */
const detachedTouch = new Map<string, number>();

/** Stable webview label for a session (must match Tauri label charset). */
export function detachedWindowLabel(sessionId: string): string {
  return `detached-${sessionId}`;
}

export function sessionIdFromDetachedLabel(label: string): string | null {
  if (!label.startsWith("detached-")) return null;
  const rest = label.slice("detached-".length);
  // Surface shells are not session owners — never parse them as session ids.
  if (!rest || rest.startsWith("surface-")) return null;
  return rest;
}

// ── Surface shells (memo / document tear-out, 2026-11-18) ────────────────────
// Pure-data panels in a session-less shell: no transcript restore, no ACP
// ownership, no composer — the surface fills the window.

export type DetachedSurfaceRef = { kind: "memo" } | { kind: "document"; path: string };

function hashPath(path: string): string {
  let h = 0;
  for (let i = 0; i < path.length; i += 1) h = (h * 31 + path.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function detachedSurfaceLabel(ref: DetachedSurfaceRef): string {
  return ref.kind === "memo"
    ? "detached-surface-memo"
    : `detached-surface-doc-${hashPath(ref.path)}`;
}

export function detachedSurfacePageUrl(ref: DetachedSurfaceRef): string {
  return ref.kind === "memo"
    ? "index.html?detachedSurface=memo"
    : `index.html?detachedSurfaceDoc=${encodeURIComponent(ref.path)}`;
}

export function readDetachedSurface(): DetachedSurfaceRef | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const memo = params.get("detachedSurface");
    if (memo === "memo") return { kind: "memo" };
    const doc = params.get("detachedSurfaceDoc");
    if (doc) return { kind: "document", path: doc };
    return null;
  } catch {
    return null;
  }
}

export async function openDetachedSurfaceWindow(
  ref: DetachedSurfaceRef,
  title: string,
  opts: DetachWindowOpts = {}
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const label = detachedSurfaceLabel(ref);
  const pageUrl = detachedSurfacePageUrl(ref);
  const width = ref.kind === "memo" ? 520 : 860;
  const height = ref.kind === "memo" ? 680 : 720;

  try {
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      await withDetachedWebview(label, "show");
      try {
        await existing.show();
      } catch {
        /* may already be visible */
      }
      try {
        await existing.unminimize();
      } catch {
        /* optional */
      }
      try {
        await existing.setTitle(title);
      } catch {
        /* best-effort */
      }
      await navigateDetached(existing, pageUrl);
      if (opts.atCursor) await placeWindowAtCursor(existing);
      try {
        await existing.setFocus();
      } catch {
        /* optional */
      }
      touch(label);
      void reapHiddenDetachedWindows(label);
      return true;
    }
  } catch {
    /* fall through to create */
  }

  let x: number | undefined;
  let y: number | undefined;
  if (opts.atCursor) {
    const cur = await cursorLogical();
    if (cur) {
      x = Math.round(cur.x - GRAB_OFFSET_X);
      y = Math.round(cur.y - GRAB_OFFSET_Y);
    }
  }

  const webview = new WebviewWindow(label, {
    url: pageUrl,
    title,
    width,
    height,
    minWidth: 360,
    minHeight: 320,
    resizable: true,
    decorations: false,
    focus: true,
    ...(x != null && y != null ? { x, y } : {}),
  });

  const created = await new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    void webview.once("tauri://created", () => done(true));
    void webview.once("tauri://error", () => done(false));
    window.setTimeout(() => done(true), 2500);
  });
  if (!created) return false;
  if (opts.atCursor) await placeWindowAtCursor(webview);
  try {
    await webview.setFocus();
  } catch {
    /* optional */
  }
  touch(label);
  void reapHiddenDetachedWindows(label);
  return true;
}

/** Detached surface shell: ask main to re-adopt this panel tab. */
export async function requestSurfaceMergeBack(ref: DetachedSurfaceRef): Promise<void> {
  if (!isTauriRuntime()) return;
  // Main's WebView may be suspended while its window is minimized or hidden.
  // Wake it before sending the event, otherwise its merge listener cannot run.
  try {
    const main = await WebviewWindow.getByLabel("main");
    if (main) {
      await withDetachedWebview("main", "show");
      await main.show();
      await main.unminimize();
      await main.setFocus();
    }
  } catch {
    /* still attempt the merge event */
  }
  try {
    const origin = getCurrentWindow().label;
    await emit(MERGE_BACK_EVENT, { sessionId: "", origin, surface: ref } satisfies MergeBackPayload);
  } catch {
    /* optional */
  }
}

/** Main window: hide a detached surface shell after its tab merged back. */
export async function hideDetachedSurfaceWindow(ref: DetachedSurfaceRef): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const label = detachedSurfaceLabel(ref);
    const win = await WebviewWindow.getByLabel(label);
    if (win) await withDetachedWebview(label, "hide");
    await win?.hide();
  } catch {
    /* optional */
  }
}

export function readDetachedSessionId(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get("detached");
    const id = raw?.trim();
    return id ? id : null;
  } catch {
    return null;
  }
}

/** Session ids whose detached shells are currently visible (ACP owners). */
export async function listVisibleDetachedSessionIds(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    const all = await getAllWebviewWindows();
    const ids: string[] = [];
    for (const w of all) {
      const id = sessionIdFromDetachedLabel(w.label);
      if (!id) continue;
      try {
        if (await w.isVisible()) ids.push(id);
      } catch {
        /* skip unreadable hosts */
      }
    }
    return ids;
  } catch {
    return [];
  }
}

function touch(label: string) {
  detachedTouch.set(label, Date.now());
}

function detachedPageUrl(sessionId: string): string {
  return `index.html?detached=${encodeURIComponent(sessionId)}`;
}

async function cursorLogical(): Promise<{ x: number; y: number } | null> {
  try {
    const [pos, scale] = await Promise.all([
      cursorPosition(),
      getCurrentWindow().scaleFactor(),
    ]);
    return { x: pos.x / scale, y: pos.y / scale };
  } catch {
    return null;
  }
}

async function placeWindowAtCursor(win: WebviewWindow): Promise<void> {
  const cur = await cursorLogical();
  if (!cur) return;
  try {
    await win.setPosition(
      new LogicalPosition(
        Math.round(cur.x - GRAB_OFFSET_X),
        Math.round(cur.y - GRAB_OFFSET_Y)
      )
    );
  } catch {
    /* ignore */
  }
}

/** Best-effort navigate a secondary webview (reload detached SPA or blank it). */
async function navigateDetached(win: WebviewWindow, href: string): Promise<void> {
  try {
    // Rust-side eval — JS API has no public WebviewWindow.eval in Tauri 2.
    await invoke("navigate_webview", { label: win.label, url: href });
  } catch {
    /* optional */
  }
}

/**
 * Drop React trees only for *aged* hidden detached windows beyond MAX.
 * Recently closed windows stay fully warm (no blank) so re-tear-off is instant.
 * Does NOT destroy the WebView host (tao paint assert on Windows).
 */
export async function reapHiddenDetachedWindows(keepLabel?: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const all = await getAllWebviewWindows();
    const hidden: WebviewWindow[] = [];
    for (const w of all) {
      if (!w.label.startsWith("detached-")) continue;
      if (keepLabel && w.label === keepLabel) continue;
      let visible = true;
      try {
        visible = await w.isVisible();
      } catch {
        visible = false;
      }
      if (!visible) hidden.push(w);
    }
    if (hidden.length === 0) return;

    const now = Date.now();
    const aged = hidden
      .filter((w) => now - (detachedTouch.get(w.label) ?? now) >= HIDDEN_DETACHED_GRACE_MS)
      .sort(
        (a, b) => (detachedTouch.get(a.label) ?? 0) - (detachedTouch.get(b.label) ?? 0)
      );
    // Keep the newest MAX aged shells loaded; blank only the older excess.
    if (aged.length <= MAX_HIDDEN_DETACHED) return;
    const excess = aged.slice(0, aged.length - MAX_HIDDEN_DETACHED);
    for (const w of excess) {
      await navigateDetached(w, "about:blank");
      touch(w.label);
    }
  } catch {
    /* best-effort */
  }
}

/** Listen for Rust hide events and run the reaper. */
export async function bindDetachedWindowReaper(): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => undefined;
  const unlisten = await listen<string>(DETACHED_HIDDEN_EVENT, (event) => {
    const label = event.payload;
    if (label) touch(label);
    void reapHiddenDetachedWindows();
  });
  // Grace period expiry — blank aged shells without waiting for another hide.
  const interval = window.setInterval(() => {
    void reapHiddenDetachedWindows();
  }, 60_000);
  return () => {
    unlisten();
    window.clearInterval(interval);
  };
}

/**
 * Detached window: ask the main window to re-adopt this dialog's tab.
 * Main re-adds the tab, focuses it, then hides this shell.
 */
export async function requestMergeBack(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const origin = getCurrentWindow().label;
    await emit(MERGE_BACK_EVENT, { sessionId, origin } satisfies MergeBackPayload);
  } catch {
    /* optional */
  }
}

/** Main window: handle merge-back requests from detached shells. */
export async function listenMergeBackRequests(
  onMerge: (payload: MergeBackPayload) => void | Promise<void>
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => undefined;
  let origin: string | null = null;
  try {
    origin = getCurrentWindow().label;
  } catch {
    /* browser preview */
  }
  return listen<MergeBackPayload>(MERGE_BACK_EVENT, (event) => {
    const payload = event.payload;
    if (!payload?.sessionId && !payload?.surface) return;
    if (payload.origin && origin && payload.origin === origin) return;
    void onMerge(payload);
  });
}

/** Main window: CSS client point of the current pointer, or null if lookup fails. */
export async function readMainDropClient(): Promise<{ x: number; y: number } | null> {
  if (!isTauriRuntime()) return null;
  try {
    const win = getCurrentWindow();
    const [phys, inner, scale] = await Promise.all([
      cursorPosition(),
      win.innerPosition(),
      win.scaleFactor(),
    ]);
    return clientPointFromScreen(phys, inner, scale);
  } catch {
    return null;
  }
}

/** Focus an existing detached shell. Returns false if it is not open. */
export async function focusDetachedWindow(sessionId: string): Promise<boolean> {
  if (!isTauriRuntime() || !sessionId) return false;
  try {
    const win = await WebviewWindow.getByLabel(detachedWindowLabel(sessionId));
    if (!win) return false;
    await withDetachedWebview(win.label, "show");
    try {
      await win.show();
    } catch {
      /* may already be visible */
    }
    try {
      await win.unminimize();
    } catch {
      /* optional */
    }
    try {
      await win.setFocus();
    } catch {
      /* optional */
    }
    return true;
  } catch {
    return false;
  }
}

/** Detached window: tell main whether a drag is hovering over it (drop hint). */
export async function setMergeHighlight(active: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const origin = getCurrentWindow().label;
    await emit(MERGE_HIGHLIGHT_EVENT, { active, origin } satisfies MergeHighlightPayload);
  } catch {
    /* optional */
  }
}

/** Main window: tab-strip glow while a detached tab drag hovers it. */
export async function listenMergeHighlights(
  onChange: (active: boolean) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => undefined;
  let origin: string | null = null;
  try {
    origin = getCurrentWindow().label;
  } catch {
    /* browser preview */
  }
  return listen<MergeHighlightPayload>(MERGE_HIGHLIGHT_EVENT, (event) => {
    const payload = event.payload;
    if (!payload || typeof payload.active !== "boolean") return;
    if (payload.origin && origin && payload.origin === origin) return;
    onChange(payload.active);
  });
}

/** Physical cursor inside the outer bounds of a labeled window? (drop target check) */
export async function isCursorOverWindow(label: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const mod = await import("@tauri-apps/api/window");
    const [pos, windows] = await Promise.all([mod.cursorPosition(), mod.getAllWindows()]);
    const target = windows.find((w) => w.label === label);
    if (!target) return false;
    const [winPos, winSize] = await Promise.all([
      target.outerPosition(),
      target.outerSize(),
    ]);
    return (
      pos.x >= winPos.x &&
      pos.x < winPos.x + winSize.width &&
      pos.y >= winPos.y &&
      pos.y < winPos.y + winSize.height
    );
  } catch {
    return false;
  }
}

/** Main window: hide a detached shell after its tab merged back. */
export async function hideDetachedWindowForSession(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await setDetachedSessionOwner(sessionId, false);
  try {
    const win = await WebviewWindow.getByLabel(detachedWindowLabel(sessionId));
    if (win) await withDetachedWebview(win.label, "hide");
    await win?.hide();
  } catch {
    /* optional */
  }
}

/**
 * Create or re-show a detached dialog window.
 * Drag tear-off should call this only on mouse-up (ghost follows until then).
 */
export async function openDetachedSessionWindow(
  session: Session,
  opts: DetachWindowOpts = {}
): Promise<boolean> {
  if (!isTauriRuntime()) return false;

  const label = detachedWindowLabel(session.id);
  const pageUrl = detachedPageUrl(session.id);

  try {
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      // Secondary close only hides (avoid tao WebView teardown crash).
      // Lift suspension before showing / navigating (suspended shells can't
      // run the reload below).
      await withDetachedWebview(label, "show");
      try {
        await existing.show();
      } catch {
        /* may already be visible */
      }
      try {
        await existing.unminimize();
      } catch {
        /* optional */
      }
      try {
        await existing.setTitle(session.label || "Marionette");
      } catch {
        /* title is best-effort */
      }
      // Reload SPA in case the shell was reaped to about:blank.
      await navigateDetached(existing, pageUrl);
      if (opts.atCursor) {
        await placeWindowAtCursor(existing);
      }
      try {
        await existing.setFocus();
      } catch {
        /* optional */
      }
      touch(label);
      void reapHiddenDetachedWindows(label);
      return true;
    }
  } catch {
    /* fall through to create */
  }

  let x: number | undefined;
  let y: number | undefined;
  if (opts.atCursor) {
    const cur = await cursorLogical();
    if (cur) {
      x = Math.round(cur.x - GRAB_OFFSET_X);
      y = Math.round(cur.y - GRAB_OFFSET_Y);
    }
  }

  const webview = new WebviewWindow(label, {
    url: pageUrl,
    title: session.label || "Marionette",
    width: 960,
    height: 720,
    minWidth: 640,
    minHeight: 480,
    resizable: true,
    decorations: false,
    focus: true,
    ...(x != null && y != null ? { x, y } : {}),
  });

  const created = await new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    void webview.once("tauri://created", () => done(true));
    void webview.once("tauri://error", () => done(false));
    window.setTimeout(() => done(true), 2500);
  });

  if (!created) return false;

  if (opts.atCursor) {
    await placeWindowAtCursor(webview);
  }

  try {
    await webview.setFocus();
  } catch {
    /* optional */
  }

  touch(label);
  void reapHiddenDetachedWindows(label);
  return true;
}
