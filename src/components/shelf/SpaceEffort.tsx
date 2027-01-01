import { useMemo } from "react";
import { getAcpSupplement } from "../../lib/acpSupplements";
import { nativeBridgeModelId, reportsNativeBridgeModel } from "../../lib/bridgeRouting";
import { cachedCapabilitiesFor } from "../../lib/capabilityCache";
import { effortStops, effortSummary } from "../../lib/effortScale";
import { useT } from "../../lib/i18n";
import type { Space } from "../../lib/projectSpaces";
import { EffortSlider } from "../EffortSlider";

/** A preset never starts an agent or sends a live set_config. Only offer
 * controls that this exact agent/model combination has already advertised. */
export function SpaceEffort({ draft, patch, disabled }: {
  draft: Space; patch: (fields: Partial<Space>) => void; disabled: boolean;
}) {
  const t = useT();
  const { defaultAgentId: agent, defaultModel, bridge, defaultEffortId, defaultEffort } = draft;
  const model = bridge ? agent && reportsNativeBridgeModel(agent)
    ? nativeBridgeModelId(agent, bridge.modelId) : null : defaultModel;
  const caps = useMemo(() => {
    if (!model || !agent) return null;
    const known = cachedCapabilitiesFor(agent, { preferredModel: model });
    return known?.currentModel === model ? known : null;
  }, [agent, model]);
  const options = caps && agent && (caps.effortConfigId || getAcpSupplement(agent)?.effortViaLegacyModel)
    ? caps.effortOptions : [];
  const numeric = caps?.effortConfigId ? caps.thinkingEffort : null;
  const levels = effortStops(options, numeric, defaultEffort);
  const selected = defaultEffortId ?? defaultEffort;
  const missing = selected != null && !levels.some(level => level.value === selected);
  if (!missing && levels.length < 2 && selected == null) return null;

  const clear = () => patch({ defaultEffortId: null, defaultEffort: null });
  return <div className="space-effort">
    {missing
      ? <span className="space-effort__saved" title={t("space.effortMissing")}>
          {t("space.effortSaved", { value: effortSummary([], null, defaultEffortId, defaultEffort) ?? "" })}
        </span>
      : <EffortSlider key={agent + "/" + model} label={t("v2composer.effort")} stops={levels}
          value={selected} disabled={disabled} onCommit={({ value }) => patch({
            defaultEffortId: typeof value === "string" ? value : null,
            defaultEffort: typeof value === "number" ? value : null,
          })} />}
    <button type="button" className="space-reset" disabled={disabled || selected == null}
      onClick={clear}>{t("space.effortReset")}</button>
  </div>;
}
