/**
 * Tab / group right-click menu plan (lib/tabMenu.ts).
 *
 * Run: npx tsx scripts/verify-tab-menu.mts
 */
import assert from "node:assert/strict";
import {
  closeOthersIds,
  groupMenuRows,
  planBatchClose,
  tabMenuRows,
  type TabMenuRowId,
} from "../src/lib/tabMenu.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const ids = (rows: { id: TabMenuRowId }[]) => rows.map((row) => row.id);

console.log("tab-menu");

const projectGroup = {
  key: "project:p1",
  label: "Marionette",
  tabIds: ["sA", "sB", "doc1"],
};

check("a grouped tab closes itself, its siblings and the whole group", () => {
  const rows = tabMenuRows({
    tabId: "sA",
    group: projectGroup,
    canSplit: false,
    canPopOut: false,
  });
  assert.deepEqual(ids(rows), ["close", "close-others", "close-group"]);
  assert.ok(rows.every((row) => row.danger));
});

check("a conversation offers to be watched, after the window rows", () => {
  const rows = tabMenuRows({
    tabId: "sA",
    group: null,
    canSplit: true,
    canPopOut: true,
    canWatch: true,
  });
  assert.equal(rows.at(-1)?.id, "watch");
  assert.equal(rows.at(-1)?.danger, false);
});

check("close-others never leaves the group", () => {
  assert.deepEqual(
    closeOthersIds({ tabId: "sA", group: projectGroup }),
    ["sB", "doc1"],
  );
});

check("an ungrouped tab has no close-others and no close-group", () => {
  const rows = tabMenuRows({
    tabId: "chat",
    group: null,
    canSplit: false,
    canPopOut: false,
  });
  assert.deepEqual(ids(rows), ["close"]);
  assert.deepEqual(closeOthersIds({ tabId: "chat", group: null }), []);
});

check("a lone tab in its group offers no close-group", () => {
  const rows = tabMenuRows({
    tabId: "only",
    group: { key: "group:chat", label: "Chat", tabIds: ["only"] },
    canSplit: false,
    canPopOut: false,
  });
  assert.deepEqual(ids(rows), ["close"]);
});

check("split and tear-off rows share one trailing section", () => {
  const rows = tabMenuRows({
    tabId: "sA",
    group: projectGroup,
    canSplit: true,
    canPopOut: true,
  });
  assert.deepEqual(ids(rows), [
    "close",
    "close-others",
    "close-group",
    "open-right",
    "open-bottom",
    "popout",
  ]);
  const separators = rows.filter((row) => row.separatorBefore).map((row) => row.id);
  assert.deepEqual(separators, ["close-group", "open-right"]);
  assert.equal(rows[rows.length - 1]?.danger, false);
});

check("tear-off alone still starts its own section", () => {
  const rows = tabMenuRows({
    tabId: "sA",
    group: null,
    canSplit: false,
    canPopOut: true,
  });
  assert.deepEqual(ids(rows), ["close", "popout"]);
  assert.equal(rows.filter((row) => row.separatorBefore).length, 1);
});

check("a group header closes the group, then folds it", () => {
  const rows = groupMenuRows();
  assert.deepEqual(ids(rows), ["close-group", "toggle-group"]);
  assert.equal(rows[0]?.danger, true);
  assert.equal(rows[1]?.separatorBefore, true);
  assert.equal(rows[1]?.danger, false);
});

console.log("batch close");

const documentPathOf = (tabId: string) =>
  tabId.startsWith("document:") ? tabId.slice("document:".length) : null;

check("a batch close never silently drops an unsaved document", () => {
  const dirty = new Set(["D:\\notes\\draft.md"]);
  const plan = planBatchClose({
    tabIds: ["sA", "document:D:\\notes\\draft.md", "document:D:\\notes\\clean.md", "memo"],
    documentPathOf,
    isDocDirty: (path) => dirty.has(path),
  });
  assert.deepEqual(plan.closable, ["sA", "document:D:\\notes\\clean.md", "memo"]);
  assert.deepEqual(plan.dirtyDocPaths, ["D:\\notes\\draft.md"]);
});

check("when every tab is a dirty document nothing closes", () => {
  const plan = planBatchClose({
    tabIds: ["document:D:\\a.md", "document:D:\\b.md"],
    documentPathOf,
    isDocDirty: () => true,
  });
  assert.deepEqual(plan.closable, []);
  assert.deepEqual(plan.dirtyDocPaths, ["D:\\a.md", "D:\\b.md"]);
});

check("duplicate ids close once, and blank ids are dropped", () => {
  const plan = planBatchClose({
    tabIds: ["sA", "sA", "", "memo"],
    documentPathOf,
    isDocDirty: () => false,
  });
  assert.deepEqual(plan.closable, ["sA", "memo"]);
  assert.deepEqual(plan.dirtyDocPaths, []);
});

check("a clean document closes with its draft dropped", () => {
  const plan = planBatchClose({
    tabIds: ["document:D:\\clean.md"],
    documentPathOf,
    isDocDirty: () => false,
  });
  assert.deepEqual(plan.closable, ["document:D:\\clean.md"]);
  assert.deepEqual(plan.dirtyDocPaths, []);
});

console.log(`\n${passed} checks passed.`);
