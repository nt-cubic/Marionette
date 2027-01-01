import { translateFor, type DictKey } from "./i18n";
import type { SettingsSection } from "./shellActions";

export type SettingTarget = { section: SettingsSection; key: DictKey; aliases?: string; approximate?: boolean };

// Only index controls or headings that actually exist in the target page.
export const SETTING_TARGETS: SettingTarget[] = [
  ...(["awake.title", "appearance.title", "appearance.scheme", "appearance.compactWhenMaximized", "prefs.language", "prefs.sendKey", "prefs.suggestions", "prefs.autoAnnotate", "prefs.closeToTray", "prefs.updateTitle"] as const).map(key => ({ section: "general" as const, key })),
  ...(["prefs.notifyMaster", "prefs.sound", "prefs.volume", "prefs.taskbar", "prefs.whenFocused", "prefs.groupDone", "prefs.groupAction", "prefs.groupFailure"] as const).map(key => ({ section: "notify" as const, key })),
  ...(["prefs.devServer", "prefs.idleTabs"] as const).map(key => ({ section: "browser" as const, key })),
  ...(["staff.pauseAll", "prefs.staffStopAll"] as const).map(key => ({ section: "staff" as const, key })),
  { section: "agents", key: "prefs.delegation" },
  ...(["cheapText.enhanceEnable", "cheapText.enable", "cheapText.secModel", "cheapText.source"] as const).map(key => ({ section: "text" as const, key })),
  ...(["prefs.dataDir", "prefs.logFile", "prefs.usage", "palette.exportDiagnostics", "palette.diagnoseWithAgent"] as const).map(key => ({ section: "diagnostics" as const, key, aliases: key === "prefs.logFile" ? "log file" : "" })),
  ...(["shelf.proxyEnable", "shelf.proxyAddress"] as const).map(key => ({ section: "proxy" as const, key })),
  { section: "shortcuts", key: "capture.title" },
  { section: "mcp", key: "prefs.mcpTitle" },
];

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

export function settingsTerms(query: string): string[] {
  // A pasted English name next to Chinese often has no space in between.
  return normalize(query).match(/\p{Script=Han}+|[^\p{Script=Han}\s]+/gu) ?? [];
}

export function settingNames(keys: DictKey[], aliases = "") {
  return normalize([...keys.flatMap(key => [translateFor("zh-CN", key), translateFor("en", key)]), aliases].join(" "));
}

const extra: Partial<Record<DictKey, DictKey[]>> = {
  "appearance.scheme": ["prefs.themeKeywords", "appearance.schemeSystem"],
  "prefs.notifyMaster": ["prefs.navNotify"],
};

const index = SETTING_TARGETS.map(target => {
  const names = settingNames([target.key, ...(extra[target.key] ?? [])], target.aliases);
  const words = (names.match(/[a-z]{5,}/g) ?? []).flatMap(word =>
    word.endsWith("s") ? [word, word.slice(0, -1)] : [word]);
  return { target, names, words };
});

// One edit or adjacent transposition. Never guess short terms, IDs or paths.
function nearby(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) {
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  }
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i + 1] === b[i] && b[i + 1] === a[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function searchSettingTargets(query: string): SettingTarget[] {
  const terms = settingsTerms(query);
  if (!terms.length) return [];
  const matches = index.filter(({ names }) => terms.every(term => names.includes(term)));
  if (matches.length) return matches.map(item => item.target);
  return index.filter(({ names, words }) => terms.every(term =>
    names.includes(term) || (/^[a-z]{5,}$/.test(term) && words.some(word => nearby(term, word)))
  )).map(({ target }) => ({ ...target, approximate: true }));
}
