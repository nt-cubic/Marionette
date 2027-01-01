import { useMemo, useSyncExternalStore } from "react";
import { useLocale } from "../lib/i18n";
import { calendarDay, messageTime, resetDateFormats } from "../lib/localDates";
import { useSoftStyle } from "./soft/softIcons";

let today = new Date();
let timer: number;
let zone: string | undefined;
const listeners = new Set<() => void>();

// All mounted message cards share one midnight wake-up. Resume also covers
// a suspended WebView or a changed time zone while the app was in the tray.
function refreshDay() {
  clearTimeout(timer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  timer = window.setTimeout(refreshDay, next.getTime() - now.getTime() + 50);
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone === name && calendarDay(now) === calendarDay(today)) return;
  if (zone !== name) resetDateFormats();
  zone = name;
  today = now;
  listeners.forEach(notify => notify());
}
function subscribe(notify: () => void) {
  if (listeners.size === 0) {
    refreshDay();
    window.addEventListener("focus", refreshDay);
    document.addEventListener("visibilitychange", refreshDay);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size) return;
    clearTimeout(timer);
    window.removeEventListener("focus", refreshDay);
    document.removeEventListener("visibilitychange", refreshDay);
  };
}
const getDay = () => today;

export function MessageTimestamp({ createdAt }: { createdAt: string }) {
  const soft = useSoftStyle();
  const locale = useLocale();
  const day = useSyncExternalStore(subscribe, getDay);
  const { display, tooltip } = useMemo(() => messageTime(createdAt, day, locale, soft),
    [createdAt, day, locale, soft]);
  if (!display) return null;
  return (
    <time className="event-card__timestamp" dateTime={/^\d+$/.test(createdAt) ? new Date(Number(createdAt)).toISOString() : createdAt} title={tooltip}>
      {display}
    </time>
  );
}
