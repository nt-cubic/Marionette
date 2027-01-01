import { compactDate } from "./localDates";
import { getLocale, t } from "./i18n";

/** A shared short label for session rows in the shelf and Ctrl+K. */
export function shortRecency(ms: number, nowMs: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const min = Math.floor((nowMs - ms) / 60_000);
  if (min < 1) return t("shelf.nowShort");
  if (min < 60) return t("shelf.minShort", { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t("shelf.hourShort", { n: hr });
  const day = Math.floor(hr / 24);
  if (day < 7) return t("shelf.dayShort", { n: day });
  return compactDate(new Date(ms), new Date(nowMs), getLocale());
}
