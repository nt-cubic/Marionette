/**
 * App-wide "open this shell surface" pokes. The model-share (engine) popover
 * lives in ProjectShelf; every preference lives in 设置, which App owns.
 */

export const OPEN_ENGINE_EVENT = "marionette:open-engine";

export function requestOpenEngine(): void {
  window.dispatchEvent(new Event(OPEN_ENGINE_EVENT));
}

/** Sections of the settings workspace (src/components/SettingsDialog.tsx). */
export type SettingsSection =
  | "general"
  | "notify"
  | "models"
  | "agent-management"
  | "agents"
  | "staff"
  | "text"
  | "browser"
  | "computer"
  | "remote"
  | "proxy"
  | "shortcuts"
  | "mcp"
  | "skills"
  | "plugins"
  | "memory"
  | "archived"
  | "diagnostics";

export const OPEN_SETTINGS_EVENT = "marionette:open-settings";

/** Open 设置 on a page. App owns the dialog; anything can ask for it. */
export function requestOpenSettings(section: SettingsSection = "general"): void {
  window.dispatchEvent(new CustomEvent<SettingsSection>(OPEN_SETTINGS_EVENT, { detail: section }));
}
