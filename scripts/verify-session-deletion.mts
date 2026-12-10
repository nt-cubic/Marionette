/** Run: npx tsx scripts/verify-session-deletion.mts */
import assert from "node:assert/strict";
import { planDeletedSessionTabs } from "../src/lib/sessionDeletion.ts";
import { loadUiRestore, restoreSplitFromSnapshot, saveUiRestore } from "../src/lib/uiRestore.ts";
import {
  addTabToPane,
  findPane,
  focusPane,
  migrateFromFlat,
  openTabIds,
  serialize,
  splitPane,
} from "../src/lib/splitWorkspace.ts";
import type { Session } from "../src/lib/types.ts";

type Link = Pick<Session, "id" | "parentSessionId" | "lineage">;
const row = (id: string, parent?: string, relationship = "subagent"): Link => ({
  id,
  lineage: parent ? { parentSessionId: parent, rootSessionId: parent, relationship } : null,
});
const sessions = [row("parent"), row("worker", "parent"), row("fork", "parent", "fork"), row("other")];

let passed = 0;
function check(name: string, run: () => void) {
  run();
  passed += 1;
  console.log(`  ok  ${name}`);
}

check("deleting a parent closes its worker tabs, not a fork or another session", () => {
  const result = planDeletedSessionTabs({
    deletedSessionId: "parent",
    sessions,
    tasks: [],
    workspace: migrateFromFlat(["stale"], "stale"),
    openSessionIds: ["parent", "worker", "fork", "other"],
    currentSessionId: "parent",
    detached: false,
  });
  assert.deepEqual(openTabIds(result.workspace), ["fork", "other"]);
  assert.equal(result.currentSessionId, "fork");
  assert.deepEqual([...result.closedSessionIds].sort(), ["parent", "worker"]);
});

check("deleting a session in another pane keeps the selected tab and surfaces", () => {
  let tree = splitPane(migrateFromFlat(["parent", "other"], "parent"), "pane-1", "right", "other");
  tree = addTabToPane(tree, "pane-1", "worker", undefined, { activate: false });
  tree = addTabToPane(tree, "pane-2", "document:C:/note.md", undefined, { activate: false });
  tree = focusPane(tree, "pane-2");
  const result = planDeletedSessionTabs({
    deletedSessionId: "parent", sessions, tasks: [], workspace: tree,
    openSessionIds: ["parent", "worker", "other"], currentSessionId: "other", detached: false,
  });
  assert.deepEqual(openTabIds(result.workspace), ["other", "document:C:/note.md"]);
  assert.equal(result.currentSessionId, "other");
  assert.equal(findPane(result.workspace, result.workspace.focusedPaneId)?.activeTabId, "other");
});

check("deleting the active worker's parent preserves a focused memo and another chat", () => {
  let tree = migrateFromFlat(["parent", "worker", "other"], "worker");
  tree = addTabToPane(tree, "pane-1", "memo");
  const result = planDeletedSessionTabs({
    deletedSessionId: "parent", sessions, tasks: [], workspace: tree,
    openSessionIds: ["parent", "worker", "other"], currentSessionId: "worker", detached: false,
  });
  assert.deepEqual(openTabIds(result.workspace), ["other", "memo"]);
  assert.equal(result.currentSessionId, "other");
  assert.equal(findPane(result.workspace, result.workspace.focusedPaneId)?.activeTabId, "memo");
});

check("the last deleted chat leaves surfaces open without creating a placeholder", () => {
  const tree = addTabToPane(migrateFromFlat(["parent"], "parent"), "pane-1", "memo");
  const result = planDeletedSessionTabs({
    deletedSessionId: "parent", sessions, tasks: [], workspace: tree,
    openSessionIds: ["parent"], currentSessionId: "parent", detached: false,
  });
  assert.deepEqual(openTabIds(result.workspace), ["memo"]);
  assert.equal(result.currentSessionId, "");
});

check("legacy parent links and task-ledger links close descendants, including cycles", () => {
  const result = planDeletedSessionTabs({
    deletedSessionId: "parent",
    sessions: [row("parent"), { id: "legacy", parentSessionId: "parent", lineage: null }, row("grandchild", "legacy")],
    tasks: [
      { chiefSessionId: "parent", workerSessionId: "task-worker" },
      { chiefSessionId: "task-worker", workerSessionId: "parent" },
    ],
    workspace: migrateFromFlat([], ""),
    openSessionIds: ["parent", "legacy", "grandchild", "task-worker", "other"],
    currentSessionId: "grandchild", detached: false,
  });
  assert.deepEqual(openTabIds(result.workspace), ["other"]);
  assert.equal(result.currentSessionId, "other");
});

check("deleting an unopened unrelated session keeps the selected chat", () => {
  const result = planDeletedSessionTabs({
    deletedSessionId: "parent", sessions, tasks: [], workspace: migrateFromFlat(["other"], "other"),
    openSessionIds: ["other"], currentSessionId: "other", detached: false,
  });
  assert.deepEqual(openTabIds(result.workspace), ["other"]);
  assert.equal(result.currentSessionId, "other");
});

check("an empty saved workspace cannot restore a closed worker", () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    } },
  });
  try {
    const before = addTabToPane(migrateFromFlat(["parent", "worker"], "worker"), "pane-1", "memo");
    saveUiRestore({ sessionId: "worker", projectId: "p", openSessionIds: ["parent", "worker"], splitLayout: serialize(before) });
    const after = planDeletedSessionTabs({
      deletedSessionId: "parent", sessions, tasks: [], workspace: before,
      openSessionIds: ["parent", "worker"], currentSessionId: "worker", detached: false,
    });
    saveUiRestore({
      sessionId: "", projectId: "p", openSessionIds: [], splitLayout: serialize(after.workspace),
      surface: { documents: [], memoOpen: true, active: { kind: "memo" } },
    });
    const saved = loadUiRestore();
    assert.ok(saved);
    assert.equal(saved.sessionId, "");
    assert.deepEqual(saved.openSessionIds, []);
    assert.equal(saved.surface?.memoOpen, true);
    const restored = restoreSplitFromSnapshot(saved, new Set(["worker"]), { isKnownTab: (id) => id === "memo" });
    assert.deepEqual(openTabIds(restored), ["memo"]);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

console.log(`\n${passed} checks passed`);
