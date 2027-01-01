import type { TabGroup } from "./tabGroups";
import type { Project } from "./types";

type ProjectChoice = Pick<Project, "id" | "name" | "rootPath">;

const searchKey = (text: string) =>
  text.trim().normalize("NFKC").toLowerCase().replace(/\\/g, "/");

/**
 * Same-name roots need a stable cue even when the picker is closed. Compare
 * parent folders from the leaf outwards, ignoring shared trailing folders.
 * Keep the original case for display. No hint is needed on ordinary rows.
 */
export function projectOwnerHints(projects: readonly ProjectChoice[], chatLabel: string) {
  const groups = new Map<string, ProjectChoice[]>();
  const hints = new Map<string, string>();
  for (const project of projects) {
    const key = searchKey(project.name);
    const group = groups.get(key);
    if (group) group.push(project);
    else groups.set(key, [project]);
  }
  const chatKey = searchKey(chatLabel);
  for (const [key, group] of groups) {
    if (group.length < 2 && key !== chatKey) continue;
    const parents = group.map(({ rootPath }) => {
      const parts = rootPath.split(/[\\/]+/).filter(Boolean);
      if (searchKey(parts[parts.length - 1] ?? "") === key) parts.pop();
      return parts;
    });
    const tail = (parts: string[]) => searchKey(parts[parts.length - 1] ?? "");
    while (parents.length > 1 && parents.every(parts => parts.length > 1 && tail(parts) === tail(parents[0]!))) {
      for (const parts of parents) parts.pop();
    }
    const maxDepth = parents.reduce((n, parts) => Math.max(n, parts.length), 1);
    for (let depth = 1; depth <= maxDepth; depth++) {
      const labels = parents.map(parts => parts.slice(-depth).join("/") || "/");
      const counts = new Map<string, number>();
      for (const label of labels) counts.set(searchKey(label), (counts.get(searchKey(label)) ?? 0) + 1);
      group.forEach(({ id }, i) => {
        const hint = labels[i];
        if (hint && !hints.has(id) && counts.get(searchKey(hint)) === 1) hints.set(id, hint);
      });
      if (group.every(item => hints.has(item.id))) break;
    }
    for (const item of group) if (!hints.has(item.id)) hints.set(item.id, item.rootPath);
  }
  return hints;
}

/** For a deep root keep the differing segment at the visible end of the menu.
 * Search and the tooltip still use the absolute, unmodified path. */
export function projectMenuPath(root: string, hint: string | undefined) {
  if (!hint || root.length <= 24) return root;
  const path = root.replace(/\\/g, "/");
  const index = path.lastIndexOf("/" + hint + "/");
  return index > 0 ? "…" + root.slice(index) : root;
}

/** Resolve collisions before filtering. A path search must still show why it matched. */
export function projectMenuOptions(projects: readonly ProjectChoice[], chatLabel: string, query: string) {
  const choices = [{ id: "project-chat", name: chatLabel, rootPath: "" }, ...projects];
  const counts = new Map<string, number>();
  const indexed = choices.map(({ id, name, rootPath }) => {
    const key = searchKey(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { id, name, rootPath, key };
  });
  const needle = searchKey(query);
  const names = [];
  const paths = [];
  for (const choice of indexed) {
    const nameMatch = choice.key.includes(needle);
    if (!nameMatch && !searchKey(choice.rootPath).includes(needle)) continue;
    const duplicate = (counts.get(choice.key) ?? 0) > 1;
    const row = { ...choice, pathHint: duplicate || !nameMatch ? choice.rootPath : "" };
    if (nameMatch) names.push(row);
    else paths.push(row);
  }
  return names.concat(paths);
}

/**
 * Render only the selected project's tabs while retaining the current non-chat
 * surface group (for example an active document) so switching scope never
 * makes the selected pane look empty. The underlying tab tree stays untouched.
 */
export function projectTabGroups(
  groups: readonly TabGroup[],
  projectId: string,
  activeTabId: string | null | undefined,
): TabGroup[] {
  const visible: TabGroup[] = [];
  for (const group of groups) {
    if (
      (group.kind === "project" && group.projectId === projectId) ||
      (projectId === "project-chat" && group.kind === "chat")
    ) {
      visible.push(group);
      continue;
    }
    // Keep the active tab reachable during a scope transition. If it belongs
    // to another project, keep only that one tab, never its hidden siblings.
    if (activeTabId && group.tabIds.includes(activeTabId)) {
      visible.push({ ...group, tabIds: [activeTabId] });
    }
  }
  return visible;
}

/** Restore the last visited open dialog in a project, then fall back to latest. */
export function projectSessionToRestore(
  projectId: string,
  sessionIds: readonly string[],
  lastByProject: ReadonlyMap<string, string>,
): string | null {
  const last = lastByProject.get(projectId);
  if (last && sessionIds.includes(last)) return last;
  return sessionIds[0] ?? null;
}
