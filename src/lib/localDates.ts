import { translateFor, type Locale } from "./i18n";
import { stampMs } from "./sessionOrder";

/** Measure distance in local calendar days, including 23h and 25h days. */
export function calendarDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

function createFormats(locale: Locale) {
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options);
  const shortDate = { day: "numeric", month: "short" } as const;
  return {
    clock12: format({ hour: "numeric", minute: "2-digit", hour12: true }),
    clock24: format({ hour: "numeric", minute: "2-digit", hourCycle: "h23" }),
    weekday: format({ weekday: "short" }),
    short: format(shortDate),
    full: format({ ...shortDate, year: "numeric" }),
    tooltip: format({ dateStyle: "medium", timeStyle: "medium" }),
  };
}

const cache = new Map<Locale, ReturnType<typeof createFormats>>();
function formats(locale: Locale) {
  let found = cache.get(locale);
  if (!found) {
    found = createFormats(locale);
    cache.set(locale, found);
  }
  return found;
}

export function resetDateFormats() {
  cache.clear();
}

export function compactDate(date: Date, today: Date, locale: Locale): string {
  if (!Number.isFinite(date.getTime())) return "";
  const format = formats(locale);
  return (today.getFullYear() === date.getFullYear() ? format.short : format.full).format(date);
}

/** Native session rows use epoch milliseconds. Imported sessions can carry
 * ISO dates. A newly created conversation may not have a start time yet. */
export function sessionTime(raw: string | number | null | undefined, locale: Locale, now = new Date()) {
  const stamp = stampMs(raw);
  if (!stamp) return "";
  const date = new Date(stamp);
  return compactDate(date, now, locale) + " " + formats(locale).clock24.format(date);
}

export function messageTime(iso: string, now: Date, locale: Locale, soft: boolean) {
  const stamp = stampMs(iso);
  if (!stamp) return { display: "", tooltip: "" };
  const date = new Date(stamp);
  const days = calendarDay(now) - calendarDay(date);
  const format = formats(locale);
  const display = days === 0 ? (soft ? format.clock24 : format.clock12).format(date)
    : days === 1 ? translateFor(locale, "common.yesterday")
    : days >= 2 && days <= 6 ? format.weekday.format(date)
    : compactDate(date, now, locale);
  return { display, tooltip: format.tooltip.format(date) };
}
