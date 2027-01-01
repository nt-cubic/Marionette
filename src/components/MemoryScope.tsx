import type { MemoryEntry, MemoryScope, MemoryStore, MemoryTarget } from "../lib/api";
import { t, useT } from "../lib/i18n";
import { projectOwnerHints } from "../lib/projectTabFilter";

const ownerNames = new WeakMap<NonNullable<MemoryStore["targets"]>, Map<string, string>>();

function projectName(project: NonNullable<MemoryStore["targets"]>[number], store: MemoryStore) {
  const targets = store.targets;
  if (!targets || targets.length < 2) return project.name;
  let hints = ownerNames.get(targets);
  if (!hints) {
    hints = projectOwnerHints(targets.map(item => ({ ...item, rootPath: item.rootPath ?? item.id })), "");
    ownerNames.set(targets, hints);
  }
  const hint = hints.get(project.id);
  return hint ? project.name + " · " + hint : project.name;
}

export function scopeName(scope: MemoryScope, store: MemoryStore, concise = false) {
  if (!scope.projectId) return t("notes.global");
  const project = store.targets?.find(p => p.id === scope.projectId);
  if (!project) return t("notes.unavailable");
  const name = projectName(project, store);
  if (!scope.spaceId) return concise ? name : t("notes.project", { name });
  const space = project.spaces.find(s => s.id === scope.spaceId);
  if (!space) return t("notes.unavailable");
  const group = store.active?.sessionId ? space.name : name + " / " + space.name;
  if (space.archived) return t("notes.archived", { name: group });
  return concise ? group : t("notes.space", { name: group });
}
export function entryScope(entry: MemoryEntry, store: MemoryStore) {
  if (entry.source === "claude-auto" && !entry.projectId) return t("notes.unmatched");
  return scopeName(entry, store, true);
}

export function destination(store: MemoryStore, selected: MemoryScope = store.active ?? {}): MemoryTarget {
  return {
    sessionId: store.active?.sessionId, projectId: selected.projectId ?? null, spaceId: selected.spaceId ?? null,
    expectedProject: store.active?.projectId ?? null, expectedSpace: store.active?.spaceId ?? null,
  };
}

export function MemoryScopeSelect({ store, target, onChange, busy }: {
  store: MemoryStore; target: MemoryTarget; onChange: (scope: MemoryTarget) => void; busy: boolean;
}) {
  const t = useT();
  const options: MemoryScope[] = [];
  for (const p of store.targets ?? []) {
    for (const s of p.spaces) if (!s.archived) options.push({ projectId: p.id, spaceId: s.id });
    options.push({ projectId: p.id });
  }
  options.push({});
  const selected = options.findIndex(item => (item.projectId ?? null) === (target.projectId ?? null) && (item.spaceId ?? null) === (target.spaceId ?? null));
  return <>
    <label className="memory-scope">{t("notes.destination")}
      <select disabled={busy} value={selected} onChange={event => {
        const scope = options[Number(event.target.value)];
        if (scope) onChange(destination(store, scope));
      }}>
        {selected === -1 && <option value="-1" disabled>{t("notes.unavailable")}</option>}
        {options.map((option, index) => <option key={index} value={index}
          title={option.projectId ? store.targets?.find(p => p.id === option.projectId)?.rootPath : undefined}
        >{scopeName(option, store)}</option>)}
      </select>
    </label>
    {target.projectId && !target.spaceId && store.active?.skipProjectMemory && <p>{t("notes.skipProject")}</p>}
    {!target.projectId && <p className="memory-global-notice">{t("notes.everywhere")}</p>}
  </>;
}
