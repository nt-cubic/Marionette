import { useEffect, useMemo, useState } from "react";
import type { BridgeModelsResult, BridgeSelection } from "../../lib/api";
import { getBridgeModels, resolveBridgeSources } from "../../lib/bridge";
import { cachedCapabilitiesFor } from "../../lib/capabilityCache";
import { useT } from "../../lib/i18n";
import { ensureModelSources, expandHiddenProviders, libraryGroups, useModelLibrary, visibleLibraryGroups } from "../../lib/modelLibrary";
import { foldLocalSingleGroups, selectedLibraryModel, sourceDisplayNames } from "../../lib/modelMenu";
import { recallNativeModels, withRememberedNativeModels } from "../../lib/nativeModelCache";
import type { Space } from "../../lib/projectSpaces";
import { prettyModelChip } from "../../lib/modelLabel";

import { ComposerModelPicker } from "../ComposerModelPicker";
import { DialogShell } from "../DialogShell";

/** Keep the readable picker label in the form, the wire id in its tooltip. */
export function spaceModelName(agent: string, id: string) {
  const match = cachedCapabilitiesFor(agent)?.models.find(row => row.id === id)
    ?? recallNativeModels(agent).find(row => row.id === id);
  return match ? prettyModelChip(match, { maxLen: 60 }) : id;
}

/** Reuse account visibility, identity and recents without binding the source
 * conversation or changing the active model while editing a preset. */
export function SpaceModel({ agentId, label, draft, onPick, onClose }: {
  agentId: string; label: string; draft: Space;
  onPick: (model: string | null, route: BridgeSelection | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { sources, aliases, accounts, preferences } = useModelLibrary(false);
  const [catalog, setCatalog] = useState<BridgeModelsResult | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let stale = false;
    void ensureModelSources().catch(() => undefined).then(() => getBridgeModels(agentId)).then(data => {
      if (!stale) setCatalog(data);
    }).catch(() => undefined).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [agentId]);
  const native = useMemo(() => withRememberedNativeModels(
    cachedCapabilitiesFor(agentId)?.models ?? [], recallNativeModels(agentId),
  ), [agentId]);
  const all = useMemo(() => libraryGroups(agentId, native, catalog, sources, aliases, accounts),
    [agentId, native, catalog, sources, aliases, accounts]);
  const visible = expandHiddenProviders(preferences, all);
  const groups = foldLocalSingleGroups(visibleLibraryGroups(all, visible));
  const names = sourceDisplayNames(all);
  const custom = catalog ? resolveBridgeSources(catalog).flatMap(item => {
    const key = aliases["entry:" + item.entryId] ?? "entry:" + item.entryId;
    return item.entryId === "engine" || visible.hiddenProviders.includes(key) || all.find(g => g.key === key)?.rows.length
      ? [] : [{ entryId: item.entryId, label: names.get(key) ?? item.label }];
  }) : [];
  const selected = selectedLibraryModel(all, agentId, draft.defaultModel, draft.bridge);
  const chooseRoute = (entryId: string, modelId: string) => onPick(null, { entryId, modelId });
  const title = t("space.model") + " · " + label;
  return <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog space-picker"
    label={title} onClose={onClose}>
    <h2>{title}</h2>
    <div className="composer-menu--models">
      <ComposerModelPicker agent={label} agentId={agentId} groups={groups} customSources={custom}
        selected={selected?.row.key} initialQuery="" note={loading ? t("share.checking") :
          !groups.length && !custom.length ? t("space.nativeHint") : null}
        onPick={row => {
          if (row.native) onPick(row.native.id, null);
          else if (row.bridge) chooseRoute(row.bridge.entryId, row.bridge.modelId);
        }}
        onCustom={chooseRoute} />
    </div>
    <div className="project-dialog__actions">
      <button type="button" className="project-dialog__cancel" onClick={onClose}>{t("common.cancel")}</button>
      <button type="button" className="project-dialog__cancel" onClick={() => onPick(null, null)}>{t("space.resetRoute")}</button>
    </div>
  </DialogShell>;
}
