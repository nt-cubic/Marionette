/**
 * Project tab groups + collapsed-group persistence.
 *
 * Run: npx tsx scripts/verify-tab-groups.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BROWSER_GROUP_KEY,
  CHAT_GROUP_KEY,
  FLAT_GROUP_KEY,
  OTHER_GROUP_KEY,
  SURFACE_GROUP_KEY,
  groupForTab,
  groupTabs,
  keyboardTabOrder,
  nextAutoCollapseKey,
  projectForPath,
  withoutActiveGroup,
  type ProjectRef,
  type TabLookupEntry,
} from "../src/lib/tabGroups.ts";
import {
  deserialize,
  serialize,
  type SplitWorkspaceState,
} from "../src/lib/splitWorkspace.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const projects: ProjectRef[] = [
  { id: "p1", name: "Marionette", rootPath: "D:\\Projects\\Marionette" },
  { id: "p2", name: "Apollo", rootPath: "D:\\Projects\\Apollo" },
];

const lookup = (tabId: string): TabLookupEntry | undefined => {
  switch (tabId) {
    case "sA":
      return { kind: "session", projectId: "p1", lastActiveAt: 100 };
    case "sB":
      return { kind: "session", projectId: "p2", lastActiveAt: 300 };
    case "sC":
      return { kind: "session", projectId: "p1", lastActiveAt: 200 };
    case "chat":
      return { kind: "session", projectId: "project-chat", lastActiveAt: 50 };
    case "doc1":
      return { kind: "document", path: "D:\\Projects\\Marionette\\docs\\a.md" };
    case "doc2":
      return { kind: "document", path: "D:\\Elsewhere\\readme.md" };
    case "browser:page-1":
      return { kind: "browser", lastActiveAt: 400 };
    case "browser:page-2":
      return { kind: "browser", lastActiveAt: 410 };
    case "memo":
    case "council":
    case "usage":
      return { kind: "surface" };
    default:
      return undefined;
  }
};

const allTabIds = [
  "sB",
  "sA",
  "chat",
  "sC",
  "doc1",
  "doc2",
  "browser:page-1",
  "browser:page-2",
  "memo",
  "council",
  "usage",
];

console.log("tab-groups");

check("path prefix is boundary-safe and case-insensitive", () => {
  assert.equal(projectForPath("d:\\projects\\marionette\\src\\a.ts", projects)?.id, "p1");
  assert.equal(projectForPath("D:\\Projects\\Marionette2\\a.ts", projects), null);
});

check("groups keep the order they were opened in, whatever is active", () => {
  const expected = [
    "project:p2",
    "project:p1",
    CHAT_GROUP_KEY,
    OTHER_GROUP_KEY,
    BROWSER_GROUP_KEY,
    SURFACE_GROUP_KEY,
  ];
  for (const activeTabId of ["sA", "sB", "chat", undefined]) {
    const groups = groupTabs(allTabIds, lookup, { activeTabId, projects });
    assert.deepEqual(groups.map((group) => group.key), expected);
  }
});

check("a dragged group order wins; unlisted groups follow in open order", () => {
  const groups = groupTabs(allTabIds, lookup, {
    projects,
    groupOrder: [CHAT_GROUP_KEY, "project:p1", "project:gone"],
  });
  assert.deepEqual(
    groups.map((group) => group.key),
    [
      CHAT_GROUP_KEY,
      "project:p1",
      "project:p2",
      OTHER_GROUP_KEY,
      BROWSER_GROUP_KEY,
      SURFACE_GROUP_KEY,
    ],
  );
});

check("tab order inside a project group is preserved", () => {
  const groups = groupTabs(allTabIds, lookup, { activeTabId: "sA", projects });
  const p1 = groups.find((group) => group.key === "project:p1");
  assert.deepEqual(p1?.tabIds, ["sA", "sC", "doc1"]);
});

check("chat sessions become the chat group", () => {
  const groups = groupTabs(["chat"], lookup, { projects });
  assert.equal(groups[0]?.key, CHAT_GROUP_KEY);
  assert.equal(groups[0]?.kind, "chat");
});

check("documents join their project, unknown paths go to Other", () => {
  const groups = groupTabs(["doc1", "doc2"], lookup, { projects });
  assert.deepEqual(
    groups.map((group) => [group.key, group.tabIds]),
    [
      ["project:p1", ["doc1"]],
      [OTHER_GROUP_KEY, ["doc2"]],
    ],
  );
});

check("browser pages form one fixed group before the ungrouped surfaces", () => {
  const groups = groupTabs(allTabIds, lookup, {
    activeTabId: "sA",
    projects,
    browserLabel: "Browser",
  });
  const browser = groups.find((group) => group.key === BROWSER_GROUP_KEY);
  assert.equal(browser?.kind, "browser");
  assert.equal(browser?.label, "Browser");
  assert.deepEqual(browser?.tabIds, ["browser:page-1", "browser:page-2"]);
  const last = groups[groups.length - 1];
  assert.equal(last?.key, SURFACE_GROUP_KEY);
  assert.deepEqual(last?.tabIds, ["memo", "council", "usage"]);
});

check("no project library: sessions/docs stay headless, browser keeps its header", () => {
  const groups = groupTabs(allTabIds, lookup, {
    activeTabId: "sA",
    projects: [],
    groupProjects: false,
  });
  assert.deepEqual(
    groups.map((group) => group.kind),
    ["flat", "browser", "surface"],
  );
  assert.equal(groups[0]?.key, FLAT_GROUP_KEY);
  assert.equal(groups[0]?.label, "");
  assert.deepEqual(groups[0]?.tabIds, ["sB", "sA", "chat", "sC", "doc1", "doc2"]);
  assert.equal(groups[1]?.key, BROWSER_GROUP_KEY);
});

check("custom chat / other labels are honoured", () => {
  const groups = groupTabs(["chat", "doc2"], lookup, {
    projects,
    chatLabel: "Chat",
    otherLabel: "Other",
  });
  assert.equal(groups.find((group) => group.key === CHAT_GROUP_KEY)?.label, "Chat");
  assert.equal(groups.find((group) => group.key === OTHER_GROUP_KEY)?.label, "Other");
});

check("groupForTab finds the owner", () => {
  const groups = groupTabs(allTabIds, lookup, { projects });
  assert.equal(groupForTab(groups, "doc1")?.key, "project:p1");
  assert.equal(groupForTab(groups, "browser:page-1")?.key, BROWSER_GROUP_KEY);
  assert.equal(groupForTab(groups, "missing"), undefined);
});

check("keyboard order follows visual order and skips collapsed groups", () => {
  const groups = groupTabs(allTabIds, lookup, { activeTabId: "sA", projects });
  assert.deepEqual(keyboardTabOrder(groups, []), [
    "sB",
    "sA",
    "sC",
    "doc1",
    "chat",
    "doc2",
    "browser:page-1",
    "browser:page-2",
    "memo",
    "council",
    "usage",
  ]);
  assert.deepEqual(keyboardTabOrder(groups, ["project:p2", CHAT_GROUP_KEY]), [
    "sA",
    "sC",
    "doc1",
    "doc2",
    "browser:page-1",
    "browser:page-2",
    "memo",
    "council",
    "usage",
  ]);
  assert.deepEqual(
    keyboardTabOrder(groups, ["project:p2", CHAT_GROUP_KEY, BROWSER_GROUP_KEY]),
    ["sA", "sC", "doc1", "doc2", "memo", "council", "usage"],
  );
});

check("auto-collapse picks the least recently used non-active group", () => {
  const groups = groupTabs(allTabIds, lookup, { activeTabId: "sA", projects });
  assert.equal(nextAutoCollapseKey(groups, "sA", []), OTHER_GROUP_KEY);
  assert.equal(
    nextAutoCollapseKey(groups, "sA", [OTHER_GROUP_KEY, CHAT_GROUP_KEY]),
    "project:p2",
  );
  // The browser group folds like a project group (unlike surface/flat).
  assert.equal(
    nextAutoCollapseKey(groups, "sA", [OTHER_GROUP_KEY, CHAT_GROUP_KEY, "project:p2"]),
    BROWSER_GROUP_KEY,
  );
  assert.equal(
    nextAutoCollapseKey(groups, "sA", [
      OTHER_GROUP_KEY,
      CHAT_GROUP_KEY,
      "project:p2",
      BROWSER_GROUP_KEY,
    ]),
    null,
  );
});

check("the active tab's group is never left folded", () => {
  const groups = groupTabs(allTabIds, lookup, { activeTabId: "sA", projects });
  // sA lives in project:p1 — adopting the pane's folds must uncover it.
  assert.deepEqual(
    withoutActiveGroup(["project:p1", CHAT_GROUP_KEY], groups, "sA"),
    [CHAT_GROUP_KEY],
  );
  // Its group is already unfolded: the rest of the list is untouched.
  assert.deepEqual(withoutActiveGroup([CHAT_GROUP_KEY], groups, "sA"), [CHAT_GROUP_KEY]);
  // No active tab, or one the strip does not know: untouched.
  assert.deepEqual(withoutActiveGroup(["project:p1"], groups, null), ["project:p1"]);
  assert.deepEqual(withoutActiveGroup(["project:p1"], groups, "ghost"), ["project:p1"]);
  // A browser page reveals the fixed browser group like a project group.
  assert.deepEqual(
    withoutActiveGroup([BROWSER_GROUP_KEY, CHAT_GROUP_KEY], groups, "browser:page-1"),
    [CHAT_GROUP_KEY],
  );
});

check("the strip draws the active group open instead of writing the fold list", () => {
  // Source-shape guard (2026-12-14 flicker): the reveal must be a render-time
  // derivation. An effect keyed on the active tab that calls `updateCollapsed`
  // is a second writer next to the overflow policy, and the two chase each
  // other — the strip re-lays itself out under the pointer on every click.
  const source = readFileSync(
    new URL("../src/components/SessionTabs.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /const effectiveCollapsed = groupingEnabled\s*\n?\s*\?\s*withoutActiveGroup\(/,
  );
  assert.match(
    source,
    /const collapsedSet = new Set\(effectiveCollapsed\);/,
  );
  const effects = source.match(/useEffect\(\(\) => \{[\s\S]*?\n  \}, \[[^\]]*\]\);/g) ?? [];
  assert.ok(effects.length > 0, "expected to find the strip's effects");
  const writersOnActive = effects.filter(
    (body) => body.includes("updateCollapsed") && /\[activeStripTabId,/.test(body),
  );
  assert.deepEqual(
    writersOnActive,
    [],
    "an effect keyed on activeStripTabId must not write the fold list",
  );
  // The overflow policy skips the commit in which the active tab changed.
  assert.match(source, /const activeChanged = autoFoldActiveRef\.current !== activeStripTabId;/);
  assert.match(source, /if \(activeChanged\) return;/);
});

console.log("collapsed-group persistence");

function leafState(collapsedGroups?: string[]): SplitWorkspaceState {
  return {
    root: {
      type: "leaf",
      id: "pane-1",
      tabIds: ["s1"],
      activeTabId: "s1",
      ...(collapsedGroups ? { collapsedGroups } : {}),
    },
    focusedPaneId: "pane-1",
  };
}

check("serialize / deserialize round-trips collapsed groups", () => {
  const restored = deserialize(
    serialize(leafState(["project:p1", CHAT_GROUP_KEY])),
    new Set(["s1"]),
  );
  assert.equal(restored.root.type, "leaf");
  assert.deepEqual(
    restored.root.type === "leaf" ? restored.root.collapsedGroups : undefined,
    ["project:p1", CHAT_GROUP_KEY],
  );
});

check("old snapshots without the field read as all expanded", () => {
  const old = {
    version: 1,
    root: { type: "leaf", id: "pane-1", tabIds: ["s1"], activeTabId: "s1" },
    focusedPaneId: "pane-1",
  };
  const restored = deserialize(old, new Set(["s1"]));
  assert.equal(restored.root.type, "leaf");
  assert.equal(
    restored.root.type === "leaf" ? restored.root.collapsedGroups : undefined,
    undefined,
  );
});

check("corrupt collapsed-group values are dropped", () => {
  const restored = deserialize(
    {
      version: 1,
      root: {
        type: "leaf",
        id: "pane-1",
        tabIds: ["s1"],
        activeTabId: "s1",
        collapsedGroups: ["project:p1", 42, null],
      },
      focusedPaneId: "pane-1",
    },
    new Set(["s1"]),
  );
  assert.deepEqual(
    restored.root.type === "leaf" ? restored.root.collapsedGroups : undefined,
    ["project:p1"],
  );
});

console.log(`\n${passed} checks passed.`);
