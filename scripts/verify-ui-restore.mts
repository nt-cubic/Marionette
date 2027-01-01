/**
 * UI restore snapshot: split layout persist / migrate / exclude detached.
 *
 * Run: npx tsx scripts/verify-ui-restore.mts
 */
import assert from "node:assert/strict";
import {
  parseUiRestore,
  pickRestoredSession,
  pendingWorkspaceTabs,
  recoverBackgroundTabs,
  workspaceView,
  restoreSplitFromSnapshot,
  type UiRestoreSnapshot,
} from "../src/lib/uiRestore.ts";
import {
  MAX_PANES,
  MAX_PANES_V1,
  addTabToPane,
  assertInvariants,
  collectLeaves,
  focusSession,
  focusedSessionId,
  leafCount,
  migrateFromFlat,
  openSessionIds,
  openTabIds,
  paneOfSession,
  serialize,
  splitPane,
} from "../src/lib/splitWorkspace.ts";
import type { Session } from "../src/lib/types.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const row = (id: string, projectId = "p"): Session => ({
  id,
  projectId,
  agentId: "opencode",
  label: id,
  cwd: "D:\\x",
  status: "waiting",
  processId: null,
  startedAt: "1",
  lastActiveAt: "1",
  transcriptPath: "",
  handoffPath: "",
  viewMode: "clean",
});

console.log("ui-restore split layout");

check("parseUiRestore keeps flat fields and version-1 tree", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const parsed = parseUiRestore({
    sessionId: "B",
    projectId: "p",
    openSessionIds: ["A", "B"],
    updatedAt: 9,
    splitLayout: serialize(split),
  });
  assert.ok(parsed);
  assert.equal(parsed?.sessionId, "B");
  assert.equal(parsed?.splitLayout?.version, 1);
  assert.equal(parsed?.openSessionIds.length, 2);
});

check("parseUiRestore drops non-v1 splitLayout", () => {
  const parsed = parseUiRestore({
    sessionId: "A",
    projectId: "p",
    openSessionIds: ["A"],
    splitLayout: { version: 2, root: {}, focusedPaneId: "x" },
  });
  assert.ok(parsed);
  assert.equal(parsed?.splitLayout, undefined);
});

check("parseUiRestore keeps validated document/memo state and drops legacy browser data", () => {
  const parsed = parseUiRestore({
    sessionId: "A",
    projectId: "p",
    openSessionIds: ["A"],
    surface: {
      documents: [
        { path: "D:\\work\\README.md", title: "README.md" },
        { path: "D:\\work\\README.md", title: "duplicate" },
        { path: "relative/unsafe.md", title: "relative" },
      ],
      memoOpen: true,
      active: { kind: "document", path: "D:\\work\\README.md" },
      browserTabs: [
        { url: "http://localhost:5173/app", title: "App", pinned: true },
        { url: "javascript:alert(1)", title: "blocked" },
        { url: "https://example.com/app?token=secret&tab=1#oauth", title: "Safe" },
      ],
      activeBrowserIndex: 0,
    },
  });
  assert.ok(parsed?.surface);
  assert.equal(parsed?.surface.documents.length, 1);
  assert.equal(parsed?.surface.memoOpen, true);
  assert.equal("browserTabs" in parsed.surface, false);
  assert.equal("activeBrowserIndex" in parsed.surface, false);
  assert.deepEqual(parsed?.surface.active, {
    kind: "document",
    path: "D:\\work\\README.md",
  });
});

check("parseUiRestore leaves a legacy active Browser snapshot inert", () => {
  const parsed = parseUiRestore({
    sessionId: "A",
    projectId: "p",
    openSessionIds: ["A"],
    surface: {
      documents: [],
      memoOpen: false,
      active: { kind: "browser" },
      browserTabs: [{ url: "http://localhost:5173/demo", title: "demo" }],
      activeBrowserIndex: 0,
    },
  });
  assert.equal(parsed?.surface?.active, null);
  assert.equal("browserTabs" in (parsed?.surface ?? {}), false);
  assert.equal("activeBrowserIndex" in (parsed?.surface ?? {}), false);
});

check("parseUiRestore drops an active document absent from the tab list", () => {
  const parsed = parseUiRestore({
    sessionId: "A",
    projectId: "p",
    openSessionIds: ["A"],
    surface: {
      documents: [],
      memoOpen: false,
      active: { kind: "document", path: "D:\\missing.md" },
    },
  });
  assert.equal(parsed?.surface?.active, null);
});

check("old snapshot without splitLayout migrates to a single leaf", () => {
  const saved: UiRestoreSnapshot = {
    sessionId: "B",
    projectId: "p",
    openSessionIds: ["A", "B", "C"],
    updatedAt: 1,
  };
  const tree = restoreSplitFromSnapshot(saved, new Set(["A", "B", "C"]), {
    maxLeaves: MAX_PANES_V1,
  });
  assertInvariants(tree, MAX_PANES_V1);
  assert.equal(tree.root.type, "leaf");
  assert.deepEqual(openSessionIds(tree), ["A", "B", "C"]);
  assert.equal(focusedSessionId(tree), "B");
});

check("two-pane snapshot restores both leaves and focused pane", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const saved: UiRestoreSnapshot = {
    sessionId: "B",
    projectId: "p",
    openSessionIds: ["A", "B"],
    updatedAt: 1,
    splitLayout: serialize(split),
  };
  const tree = restoreSplitFromSnapshot(saved, new Set(["A", "B"]), {
    maxLeaves: MAX_PANES_V1,
  });
  assertInvariants(tree, MAX_PANES_V1);
  assert.equal(leafCount(tree), 2);
  const leaves = collectLeaves(tree.root);
  assert.deepEqual(leaves.map((l) => l.tabIds), [["A"], ["B"]]);
  assert.equal(focusedSessionId(tree), "B");
});

check("excludeSessionIds drops a live detached tab and collapses", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const saved: UiRestoreSnapshot = {
    sessionId: "B",
    projectId: "p",
    openSessionIds: ["A", "B"],
    updatedAt: 1,
    splitLayout: serialize(split),
  };
  const tree = restoreSplitFromSnapshot(saved, new Set(["A", "B"]), {
    maxLeaves: MAX_PANES_V1,
    excludeSessionIds: new Set(["B"]),
  });
  assertInvariants(tree, MAX_PANES_V1);
  assert.equal(tree.root.type, "leaf");
  assert.deepEqual(openSessionIds(tree), ["A"]);
  assert.equal(focusedSessionId(tree), "A");
});

check("detached URL ignores saved splitLayout", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const saved: UiRestoreSnapshot = {
    sessionId: "A",
    projectId: "p",
    openSessionIds: ["A", "B"],
    updatedAt: 1,
    splitLayout: serialize(split),
  };
  const tree = restoreSplitFromSnapshot(saved, new Set(["A", "B"]), {
    detachedSessionId: "B",
    maxLeaves: MAX_PANES_V1,
  });
  assert.equal(tree.root.type, "leaf");
  if (tree.root.type !== "leaf") return;
  assert.deepEqual(tree.root.tabIds, ["B"]);
  assert.equal(tree.root.activeTabId, "B");
});

check("unknown session ids are dropped from the tree", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const saved: UiRestoreSnapshot = {
    sessionId: "B",
    projectId: "p",
    openSessionIds: ["A", "B"],
    updatedAt: 1,
    splitLayout: serialize(split),
  };
  const tree = restoreSplitFromSnapshot(saved, new Set(["A"]), {
    maxLeaves: MAX_PANES_V1,
  });
  assert.equal(tree.root.type, "leaf");
  assert.deepEqual(openSessionIds(tree), ["A"]);
});

check("pickRestoredSession returns tree focus after excluding the saved sessionId", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const restored = pickRestoredSession([row("A"), row("B")], {
    snapshot: {
      sessionId: "B",
      projectId: "p",
      openSessionIds: ["A", "B"],
      updatedAt: 1,
      splitLayout: serialize(split),
    },
    excludeSessionIds: new Set(["B"]),
    maxLeaves: MAX_PANES_V1,
  });
  assert.ok(restored);
  assert.equal(restored?.session.id, "A");
  assert.deepEqual(restored?.openSessionIds, ["A"]);
  assert.equal(leafCount(restored!.splitState), 1);
});

check("pickRestoredSession detached URL wins over a two-pane snapshot", () => {
  const split = splitPane(migrateFromFlat(["A", "B"], "A"), "pane-1", "right", "B");
  const restored = pickRestoredSession([row("A"), row("B")], {
    detachedSessionId: "A",
    snapshot: {
      sessionId: "B",
      projectId: "p",
      openSessionIds: ["A", "B"],
      updatedAt: 1,
      splitLayout: serialize(split),
    },
    maxLeaves: MAX_PANES_V1,
  });
  assert.ok(restored);
  assert.equal(restored?.session.id, "A");
  assert.deepEqual(restored?.openSessionIds, ["A"]);
  assert.equal(restored?.splitState.root.type, "leaf");
});

check("empty snapshot leaves the workspace empty", () => {
  const restored = pickRestoredSession([row("A")], { snapshot: null });
  assert.equal(restored, null);
});

check("four-pane snapshot restores with maxLeaves=4", () => {
  let split = splitPane(migrateFromFlat(["A", "B", "C", "D"], "A"), "pane-1", "right", "B");
  split = splitPane(split, paneOfSession(split, "B")!.id, "bottom", "C");
  split = splitPane(split, paneOfSession(split, "A")!.id, "bottom", "D");
  split = focusSession(split, "C");
  const saved: UiRestoreSnapshot = {
    sessionId: "C",
    projectId: "p",
    openSessionIds: ["A", "B", "C", "D"],
    updatedAt: 1,
    splitLayout: serialize(split),
  };
  const tree = restoreSplitFromSnapshot(saved, new Set(["A", "B", "C", "D"]), {
    maxLeaves: MAX_PANES,
  });
  assertInvariants(tree, MAX_PANES);
  assert.equal(leafCount(tree), 4);
  assert.equal(focusedSessionId(tree), "C");
});

check("split snapshot drops browser page tabs on cold start", () => {
  const tree = addTabToPane(
    addTabToPane(migrateFromFlat(["A"], "A"), "pane-1", "browser:page-1"),
    "pane-1",
    "memo",
  );
  const saved: UiRestoreSnapshot = {
    sessionId: "A",
    projectId: "p",
    openSessionIds: ["A", "browser:page-1", "memo"],
    updatedAt: 1,
    splitLayout: serialize(tree),
  };
  const restored = restoreSplitFromSnapshot(saved, new Set(["A"]), {
    isKnownTab: (id) => id === "memo",
  });
  assert.deepEqual(openTabIds(restored), ["A", "memo"]);
});

check("partial startup does not fall back to another dialog in a detached window", () => {
  const snapshot = {sessionId:"A",projectId:"p",openSessionIds:["A"],updatedAt:1};
  assert.equal(pickRestoredSession([row("A")],{snapshot,detachedSessionId:"missing"}),null);
  assert.deepEqual(openTabIds(restoreSplitFromSnapshot(snapshot,new Set(["A"]),{detachedSessionId:"missing"})),[]);
});

check("restore tabs around the current selection without bringing back a closed tab", () => {
  const original = migrateFromFlat(["newly-readable","before","closed","again","other"],"again");
  const live = migrateFromFlat(["before","other","user-created"],"user-created");
  const result = recoverBackgroundTabs(live,original,new Set(["newly-readable","again"]));
  assertInvariants(result);
  assert.deepEqual(openTabIds(result),["newly-readable","before","again","other","user-created"]);
  assert.equal(focusedSessionId(result),"user-created");
  assert.deepEqual(openTabIds(live),["before","other","user-created"]);
  assert.equal(recoverBackgroundTabs(result,original,new Set(["again"])),result);
});

check("an offline checkpoint survives a second partial boot without reviving closed or detached tabs", () => {
  const ids = ["closed","offline","already-out","readable-again","active"];
  const original = splitPane(migrateFromFlat(ids,"closed"),"pane-1","right","offline");
  const snapshot = {sessionId:"offline",projectId:"p",openSessionIds:ids,updatedAt:1,splitLayout:serialize(original)};
  const pending = pendingWorkspaceTabs(snapshot,[row("closed"),row("active")]);
  pending.available([row("readable-again")]);
  const live = migrateFromFlat(["active","new"],"new");
  const saved = pending.checkpoint(live,new Set(["already-out"]));
  assertInvariants(saved);
  assert.deepEqual(openSessionIds(saved),["active","new","offline"]);
  assert.deepEqual(openSessionIds(live),["active","new"]);
  const reload = { ...snapshot, sessionId:"new",openSessionIds:openSessionIds(saved),splitLayout:serialize(saved) };
  assert.equal(workspaceView(restoreSplitFromSnapshot(reload,new Set(["new","active"]))),workspaceView(live));
  assert.equal(workspaceView(restoreSplitFromSnapshot(reload,new Set([...ids,"new"]))),workspaceView(saved));
  pending.available([row("offline")]);
  assert.equal(pending.checkpoint(live,new Set()),live);
});

check("edited layout keeps surface tabs, split focus and pane history", () => {
  const previous = splitPane(migrateFromFlat(["A","B","C","D"],"A"),"pane-1","right","D");
  const split = splitPane(migrateFromFlat(["A","C","D"],"A"),"pane-1","bottom","D");
  const live = addTabToPane(split,split.focusedPaneId,"document:/review.md");
  const result = recoverBackgroundTabs(live,previous,new Set(["B"]));
  assertInvariants(result);
  assert.equal(focusedSessionId(result),"document:/review.md");
  assert.equal(result.root.type === "split" && result.root.axis, "horizontal");
  assert.deepEqual(paneOfSession(result,"A")?.tabIds,["A","B","C"]);
  assert.equal(paneOfSession(result,"A")?.activeTabId, "A");
  const flat = migrateFromFlat(["A","C"],"A");
  assert.equal(workspaceView(flat), workspaceView(focusSession(focusSession(flat,"C"),"A")));
  assert.notEqual(workspaceView(flat),workspaceView(focusSession(flat,"C")));
  assert.notEqual(workspaceView(result),workspaceView(previous));
});

console.log(`\n${passed} checks passed`);
