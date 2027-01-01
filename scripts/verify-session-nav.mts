/**
 * verify-session-nav — session menu marks, navigation helpers, closed tab guard.
 *
 * Run: npx tsx scripts/verify-session-nav.mts
 */

import {
  LAST_TAB_CLOSE_GUARD_MS,
  filterJumpItems,
  needsYouOrder,
  nextCloseGuardAt,
  nextListIndex,
  nextNeedsYouId,
  promptJumpTarget,
  promptSummary,
  tabCloseAllowed,
} from "../src/lib/sessionNav";
import {
  loadManualUnreadIds,
  pruneManualUnreadIds,
  sessionIsMuted,
  withManualUnread,
} from "../src/lib/sessionMarks";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

// Minimal storage shim (sessionMarks takes a Storage-like argument).
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}
const storage = new MemoryStorage() as unknown as Storage;

// needs-you ordering and cycling
const facts = [
  { id: "a" },
  { id: "b", needsYou: true },
  { id: "c", status: "error" as const },
  { id: "d", status: "running" as const },
];
check("orders sessions that need you or errored", needsYouOrder(facts).join(",") === "b,c");
check("next needs-you wraps", nextNeedsYouId(["b", "c"], "b", 1) === "c");
check("prev needs-you wraps", nextNeedsYouId(["b", "c"], "b", -1) === "c");
check("outside list picks first forward", nextNeedsYouId(["b", "c"], "a", 1) === "b");
check("outside list picks last backward", nextNeedsYouId(["b", "c"], "a", -1) === "c");
check("empty list returns null", nextNeedsYouId([], "a", 1) === null);

// prompt jumping
const prompts = [2, 5, 9];
check("next prompt is strictly after anchor", promptJumpTarget(prompts, 2, 1) === 5);
check("prev prompt is strictly before anchor", promptJumpTarget(prompts, 5, -1) === 2);
check("no wrap at the end", promptJumpTarget(prompts, 9, 1) === null);
check("no wrap at the start", promptJumpTarget(prompts, 2, -1) === null);
check("empty prompt list", promptJumpTarget([], 0, 1) === null);

check("summary keeps a full surrogate pair at the boundary", promptSummary("  🐦  abc ", 2) === "🐦…");
check("summary fits a normalized exact match", promptSummary("  A  \n 🐦  ", 3) === "A 🐦");
check("summary discards trailing space before deciding to truncate", promptSummary("   燕子　　　 ", 2) === "燕子");
check("summary bounds a long unbroken paste", promptSummary("🪶".repeat(200000), 3) === "🪶🪶…");
check("summary collapses whitespace", promptSummary("  hello\n  world  ") === "hello world");
check(
  "summary cuts at character boundary",
  [...promptSummary("中文".repeat(60), 10)].length === 10 && promptSummary("中文".repeat(60), 10).endsWith("…"),
);

const items = [
  { key: "k1", index: 0, text: "Fix the bug", createdAt: "2026-01-01T00:00:00Z" },
  { key: "k2", index: 1, text: "修复中文输入", createdAt: "2026-01-02T00:00:00Z" },
  { key: "k3", index: 2, text: "Write tests", createdAt: "2026-01-03T00:00:00Z" },
];
check("jump filter case-insensitive", filterJumpItems(items, "fix").length === 1);
check("jump filter CJK substring", filterJumpItems(items, "中文").length === 1);
check("empty query returns all", filterJumpItems(items, "").length === 3);

check("list cursor wraps down", nextListIndex(3, 2, "ArrowDown") === 0);
check("list cursor wraps up", nextListIndex(3, 0, "ArrowUp") === 2);
check("list cursor Home/End", nextListIndex(3, 1, "Home") === 0 && nextListIndex(3, 1, "End") === 2);
check("empty list cursor stays 0", nextListIndex(0, 5, "ArrowDown") === 0);

// last-tab close guard
check("first close allowed", tabCloseAllowed(0, 1000));
check("second close immediately ignored", !tabCloseAllowed(1000, 1000 + 499));
check("close after guard allowed", tabCloseAllowed(1000, 1000 + LAST_TAB_CLOSE_GUARD_MS));
check("guard only starts when last tab closed", nextCloseGuardAt(false, 100, 200) === 100);
check("guard stamped on last tab", nextCloseGuardAt(true, 100, 200) === 200);

// session marks
check("mute flag reads muted", sessionIsMuted({ muted: true }) && !sessionIsMuted({ muted: null }));
let unread = new Set<string>();
unread = withManualUnread(unread, "s1", true, storage);
check("manual unread stored", unread.has("s1") && loadManualUnreadIds(storage).includes("s1"));
unread = withManualUnread(unread, "s2", true, storage);
pruneManualUnreadIds(new Set(["s1"]), storage);
check("pruned marks keep only live rows", loadManualUnreadIds(storage).join(",") === "s1");
unread = withManualUnread(unread, "s1", false, storage);
check("manual read removes mark", !unread.has("s1") && loadManualUnreadIds(storage).length === 0);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall session navigation checks passed");
