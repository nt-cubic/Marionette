import { t } from "./i18n";
import { prettyEffortLabel } from "./modelLabel";
import type { ModeDef, ThinkingEffort } from "./types";

export type EffortStop = { value: string | number; label: string; description?: string | null };

function levelName(option: ModeDef) {
  const name = prettyEffortLabel(option.label, option.id);
  if (option.id.trim().toLowerCase() === "persistent") return t("v2composer.persistentShort");
  switch (name.toLowerCase()) {
    case "default": return t("effort.default");
    case "auto": return t("effort.auto");
    case "minimal": return t("effort.minimal");
    case "low": return t("effort.low");
    case "medium": return t("effort.medium");
    case "high": return t("effort.high");
    case "extra high": case "xhigh": return t("effort.extraHigh");
    case "max": return t("effort.max");
    default: return option.label?.trim() || name;
  }
}

/** Keep the sent-message summary consistent with the slider, including
 * vendor labels we have never seen before. Numeric values use real bounds. */
export function effortSummary(
  options: ModeDef[] | undefined, range: ThinkingEffort | null | undefined,
  id: string | null | undefined, value: number | null | undefined,
): string | null {
  if (id) return levelName(options?.find(level => level.id === id) ?? { id, label: "" });
  if (value == null || !Number.isFinite(value)) return null;
  return effortStops([], range, value).find(stop => stop.value === value)?.label ?? String(value);
}

// Only for detecting descending catalogues. These entries do not define the
// available settings. New tiers still occupy a stop and keep their wire id.
const knownOrder = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export function effortStops(options: ModeDef[], numeric?: ThinkingEffort | null, current?: number | null): EffortStop[] {
  if (options.length) {
    const seen = new Set<string>();
    const nonNumeric: EffortStop[] = [], ordered: EffortStop[] = [], persistent: EffortStop[] = [];
    const ranks: number[] = [];
    for (const item of options) {
      const key = item.id.trim().toLowerCase();
      if (!key || seen.has(item.id)) continue;
      seen.add(item.id);
      const stop = { value: item.id, label: levelName(item), description: item.description };
      if (key === "default" || key === "auto") nonNumeric.push(stop);
      else if (key === "persistent") persistent.push(stop);
      else {
        ordered.push(stop);
        const rank = knownOrder.indexOf(key);
        if (rank >= 0) ranks.push(rank);
      }
    }
    if (ranks.length > 1 && ranks.every((v, i) => !i || v < ranks[i - 1]!)) ordered.reverse();
    return [...nonNumeric, ...ordered, ...persistent];
  }

  // The numeric adapter supplies bounds and a default, not named options.
  // Preserve an existing intermediate value and never send an invented id.
  if (!numeric) return [];
  const { min, max, default: normal } = numeric;
  if (![min, max, normal].every(Number.isFinite) || min > max) return [];
  const values = new Set([min, max]);
  if (normal >= min && normal <= max) values.add(normal);
  if (current != null && current >= min && current <= max) values.add(current);
  return [...values].sort((a, b) => a - b).map(value => ({
    value,
    label: value === normal ? t("effort.auto") : value === min ? t("effort.low")
      : value === max ? t("effort.high") : String(value),
    description: String(value),
  }));
}
