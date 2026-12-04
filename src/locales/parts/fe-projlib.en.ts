import type { zh } from "./fe-projlib.zh";

/** English mirror of the project-library fragment. */
export const en = {
  "projectLibrary.title": "Project library",
  "projectLibrary.searchPlaceholder": "Search projects…",
  "projectLibrary.recent": "Recent",
  "projectLibrary.earlier": "Earlier",
  "projectLibrary.open": "Open",
  "projectLibrary.loaded": "In sidebar",
  "projectLibrary.waiting": "A session is waiting for you",
  "projectLibrary.addFolder": "Add folder",
  "projectLibrary.moveNote": "Moving out of the sidebar never deletes a session",
  "projectLibrary.empty": "No matching projects",
  "projectLibrary.justNow": "just now",
  "projectLibrary.minutesAgo": "{n} min ago",
  "projectLibrary.hoursAgo": "{n} hr ago",
  "projectLibrary.yesterday": "yesterday",
  "projectLibrary.daysAgo": "{n} days ago",
} satisfies Record<keyof typeof zh, string>;
