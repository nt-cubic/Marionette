import type { Project, Session } from "./types";

/** Apply a cold snapshot without overwriting rows changed since the read began
 * or reviving rows the user removed while it was in flight. */
export function mergeStartupSessions(
  baseline: readonly Session[], current: readonly Session[], loaded: readonly Session[],
  created: readonly Session[], pendingDeletes: ReadonlySet<string>,
): Session[] {
  const before = new Map(baseline.map(row => [row.id, row]));
  const live = new Map(current.map(row => [row.id, row]));
  const result = new Map<string, Session>();
  for (const row of loaded) {
    if (pendingDeletes.has(row.id)) continue;
    const old = before.get(row.id);
    const now = live.get(row.id);
    if (old && !now) continue;
    result.set(row.id, now && now !== old ? now : row);
  }
  for (const row of current) {
    if (!pendingDeletes.has(row.id) && (!before.has(row.id) || row !== before.get(row.id))) result.set(row.id, row);
  }
  for (const row of created) if (!pendingDeletes.has(row.id)) result.set(row.id, live.get(row.id) ?? row);
  return [...result.values()];
}

/** Preserve registrations added, removed, or updated while the index was read. */
export function mergeStartupProjects(baseline: readonly Project[], current: readonly Project[], loaded: readonly Project[]): Project[] {
  const before = new Map(baseline.map(row => [row.id, row]));
  const live = new Map(current.map(row => [row.id, row]));
  const result = new Map<string, Project>();
  for (const row of loaded) {
    const old = before.get(row.id), now = live.get(row.id);
    if (old && !now) continue;
    result.set(row.id, now && now !== old ? now : row);
  }
  for (const row of current) if (!before.has(row.id) || row !== before.get(row.id)) result.set(row.id, row);
  // A drag or registration change during the read owns the live ordering.
  if (current.length !== baseline.length || current.some((row, index) => row.id !== baseline[index]?.id)) {
    const ordered: Project[] = [];
    for (const row of current) {
      const match = result.get(row.id);
      if (match) { ordered.push(match); result.delete(row.id); }
    }
    return [...ordered, ...result.values()];
  }
  return [...result.values()];
}

export type StartupInteraction = { project: string; session: string; view: string; inputVersion: number };

/** A delayed restore must not navigate after a user changed the live workspace. */
export function startupInteractionChanged(before: StartupInteraction, current: StartupInteraction): boolean {
  return before.project !== current.project || before.session !== current.session || before.view !== current.view || before.inputVersion !== current.inputVersion;
}
