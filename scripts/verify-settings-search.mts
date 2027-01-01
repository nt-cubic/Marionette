import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchSettingTargets, SETTING_TARGETS } from "../src/lib/settingsSearch";

const has = (query: string, key: string) => assert(searchSettingTargets(query).some(item => item.key === key), `${query} -> ${key}`);
has("语言", "prefs.language");
has("language", "prefs.language");
has("开发服务", "prefs.devServer");
has("dev server", "prefs.devServer");
has("通知", "prefs.notifyMaster");
has("log file", "prefs.logFile");
has("深色 theme", "appearance.scheme");
has("theme深色", "appearance.scheme");
has("开发server", "prefs.devServer");
has("ＬＡＮＧＵＡＧＥ", "prefs.language");
for (const misspelling of ["langauge", "languaage", "languge", "langusge"]) {
  assert(searchSettingTargets(misspelling).some(item => item.key === "prefs.language" && item.approximate));
}
assert(searchSettingTargets("notifcation").some(item => item.key === "prefs.notifyMaster" && item.approximate));
assert(!searchSettingTargets("language").some(item => item.approximate));
assert.deepEqual(searchSettingTargets("xyzt"), []);
assert.deepEqual(searchSettingTargets(""), []);
assert.deepEqual(searchSettingTargets("qzx-not-a-setting"), []);
assert.equal(new Set(SETTING_TARGETS.map(x => `${x.section}:${x.key}`)).size, SETTING_TARGETS.length);
const ui = readFileSync("src/components/SettingsDialog.tsx", "utf8");
assert(ui.includes('event.nativeEvent.isComposing'));
assert(ui.includes('event.key === "ArrowDown"'));
assert(ui.includes('event.key === "ArrowUp"'));
assert(ui.includes('row.scrollIntoView'));
assert(ui.includes('(control ?? row).focus'));
// A search hit becomes a scroll target only after the workspace guard accepts
// navigation. A cancelled change must not select that hit on a later visit.
assert(ui.includes('navigate(result.section, () => setTarget('));
const navigation = readFileSync("src/app/useSettingsNavigation.ts", "utf8");
assert(navigation.includes('section === "models" && unsaved.current'));
assert(navigation.includes('setPending(() => apply)'));
console.log("settings search: bilingual matching, targets and keyboard wiring ok");
