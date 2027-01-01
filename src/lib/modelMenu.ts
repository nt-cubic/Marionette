import { t } from "./i18n";
import { nativeBridgeModelId } from "./bridgeRouting";
import { modelRowLabel } from "./modelLabel";
import type { LibraryGroup, LibraryRow } from "./modelLibrary";

/**
 * Model-menu presentation helpers. Pure — the library groups stay as the
 * Model Library dialog shows them; only the composer menu reads them this way.
 */

export type MenuRow = LibraryRow & {
  /** Where the row came from once its own group header is folded away (`127.0.0.1:7031`). */
  hint?: string;
};

export type MenuGroup = Omit<LibraryGroup, "rows"> & { rows: MenuRow[] };

const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;

/**
 * Local endpoints usually serve one model each, so the menu grew one header
 * per port (`127.0.0.1:17041`, `127.0.0.1:18080`…) over a single row. A run of
 * such one-row loopback groups folds into one 本机 group; the host moves to the
 * row's trailing hint.
 */
export function foldLocalSingleGroups(groups: LibraryGroup[]): MenuGroup[] {
  const out: MenuGroup[] = [];
  let local: MenuGroup | null = null;
  for (const group of groups) {
    const single = group.rows.length === 1 && LOOPBACK_HOST.test(group.label.trim());
    if (!single) {
      local = null;
      out.push(group);
      continue;
    }
    const row: MenuRow = { ...group.rows[0]!, hint: group.label.trim() };
    if (!local) {
      local = { key: `local:${group.key}`, label: t("modelMenu.localGroup"), rows: [] };
      out.push(local);
    }
    local.rows.push(row);
  }
  // A lone local endpoint keeps its own header — nothing to fold.
  return out.map((group) =>
    group.key.startsWith("local:") && group.rows.length === 1
      ? { key: group.key.slice("local:".length), label: group.rows[0]!.hint ?? group.label, rows: [{ ...group.rows[0]!, hint: undefined }] }
      : group,
  );
}

/**
 * `DeepSeek V4 Flash Vision (Local, 256K)` → name `DeepSeek V4 Flash Vision`,
 * meta `Local, 256K`: the parenthetical is facts about the model, not its name.
 */
export function splitModelMeta(label: string): { name: string; meta: string } {
  const match = /^(.*\S)\s*\(([^()]+)\)\s*$/.exec(label);
  if (!match) return { name: label, meta: "" };
  return { name: match[1]!, meta: match[2]!.trim() };
}

/** A model id is only unique inside a source. Two accounts can both serve
 * "deepseek-v4". Never put a checkmark or a source label on a guess. */
export function selectedLibraryModel(
  groups: LibraryGroup[], agentId: string, current: string | null,
  binding: { entryId: string; modelId: string } | null,
) {
  let shared: { group: LibraryGroup; row: LibraryRow } | undefined;
  let ambiguous = false;
  for (const group of groups) {
    for (const row of group.rows) {
      if (binding) {
        if (row.bridge?.entryId === binding.entryId && row.bridge.modelId === binding.modelId) return { group, row };
        continue;
      }
      if (current && row.native?.id === current) return { group, row };
      if (row.bridge && current === nativeBridgeModelId(agentId, row.bridge.modelId)) {
        if (shared) ambiguous = true;
        shared = { group, row };
      }
    }
  }
  return ambiguous ? undefined : shared;
}

/** Search across visible accounts only. Deliberately exclude origin paths,
 * opaque account keys and credentials from both matching and presentation. */
export function matchesModel(group: MenuGroup, row: MenuRow, query: string): boolean {
  const haystack = [group.label, row.label, row.modelId, row.hint, row.native?.id,
    row.native?.description, row.bridge?.modelId, row.bridge?.label]
    .filter(Boolean).join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(part => haystack.includes(part));
}

/** Keep raw ids for search, title text and routing. Humanize catalogue slugs
 * with the same spelling rules as the collapsed control. */
export function menuModelName(row: MenuRow) {
  if (row.native) return modelRowLabel(row.native, 160);
  return row.label === row.modelId
    ? modelRowLabel({ id: row.modelId, label: row.label }, 160)
    : row.label;
}

export function sourceDisplayNames(groups: LibraryGroup[]) {
  const counts = new Map<string, number>();
  const indices = new Map<string, number>();
  const names = new Map<string, string>();
  for (const { label } of groups) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const { key, label } of groups) {
    const n = (indices.get(label) ?? 0) + 1;
    indices.set(label, n);
    names.set(key, counts.get(label) === 1 ? label : t("route.duplicate", { source: label, n }));
  }
  return names;
}

/** Only compare the complete key against visible rows. Never parse a record
 * from local storage into a binding or guess the source from a model id. */
export function sharedRecentKey(agent: string, binding: { entryId: string; modelId: string }) {
  return JSON.stringify(["shared", agent, binding.entryId, binding.modelId]);
}
