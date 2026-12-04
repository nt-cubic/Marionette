import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./api";

const STORAGE_KEY = "marionette-window-behavior";
const LEGACY_DOCK_STORAGE_KEY = "marionette-dock-prefs";

export type WindowBehaviorPrefs = {
  /** Closing the main window keeps the process and conversations running. */
  autoHideOnClose: boolean;
};

const DEFAULT_PREFS: WindowBehaviorPrefs = {
  autoHideOnClose: false,
};

function readLegacyAutoHide(): boolean | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_DOCK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { autoHideOnClose?: unknown };
    return typeof parsed.autoHideOnClose === "boolean" ? parsed.autoHideOnClose : null;
  } catch {
    return null;
  }
}

export function readWindowBehaviorPrefs(): WindowBehaviorPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowBehaviorPrefs>;
      return {
        autoHideOnClose:
          typeof parsed.autoHideOnClose === "boolean"
            ? parsed.autoHideOnClose
            : DEFAULT_PREFS.autoHideOnClose,
      };
    }
  } catch {
    // Fall through to the one-time legacy migration below.
  }

  const legacy = readLegacyAutoHide();
  const migrated = {
    autoHideOnClose: legacy ?? DEFAULT_PREFS.autoHideOnClose,
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
  } catch {
    // Private mode / storage disabled: the in-memory value still works.
  }
  return migrated;
}

export function writeWindowBehaviorPrefs(prefs: WindowBehaviorPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode / storage disabled.
  }
}

/** Mirror the close-path preference into Rust after every launch or toggle. */
export async function syncWindowBehavior(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_background_mode", {
      enabled: readWindowBehaviorPrefs().autoHideOnClose,
    });
  } catch {
    // Older binary or shutdown race; the preference stays persisted.
  }
}

export function toggleAutoHideOnClose(): boolean {
  const next = {
    autoHideOnClose: !readWindowBehaviorPrefs().autoHideOnClose,
  };
  writeWindowBehaviorPrefs(next);
  void syncWindowBehavior();
  return next.autoHideOnClose;
}
