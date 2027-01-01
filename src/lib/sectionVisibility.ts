/** Persist only user choices. Auto-fit, alerts, and temporary programmatic
 * reveals must not change how the next window opens. Keys are independent so
 * two WebViews touching different sections cannot overwrite one another. */
export type WorkbenchSection = "shelf" | "context" | "chats" | "environment" | "tasks" | "agents" | "changes"
  | "mcp" | "skills" | "memory" | "plugins" | "handoff" | "folders";

export function readSection(id: WorkbenchSection, fallback: boolean): boolean {
  try {
    const value = window.localStorage.getItem("marionette-section-" + id);
    return value === "open" ? true : value === "closed" ? false : fallback;
  } catch {
    return fallback;
  }
}

export function rememberSection(id: WorkbenchSection, visible: boolean) {
  try {
    window.localStorage.setItem("marionette-section-" + id, visible ? "open" : "closed");
  } catch {
    // The live choice still works when the browser denies persistent storage.
  }
}
