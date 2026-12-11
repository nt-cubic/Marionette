import type { zh } from "./common.zh";

/** English mirror of the shared fragment — must cover every zh key (tsc). */
export const en = {
  "common.languageToggle": "Language: {current} (click to switch to {next})",
  "common.chat": "Chat",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.delete": "Delete",
  "common.remove": "Remove",
  "common.retry": "Retry",
  "common.save": "Save",
  "common.open": "Open",
  "common.today": "Today",
  "common.yesterday": "Yesterday",
  "common.on": "On",
  "common.off": "Off",
  "common.minutesAgo": "{n} min ago",
  "common.hoursAgo": "{n} hr ago",
  "common.daysAgo": "{n} d ago",
  "common.listSep": ", ",
} satisfies Record<keyof typeof zh, string>;
