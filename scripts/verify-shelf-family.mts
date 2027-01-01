/**
 * Workers under the dialog that sent them (lib/shelfFamily.ts).
 *
 * Run: npx tsx scripts/verify-shelf-family.mts
 */
import assert from "node:assert/strict";
import { shelfRows, workerTitle, WORKER_PREVIEW, type ShelfRowsInput } from "../src/lib/shelfFamily.ts";
import type { Session } from "../src/lib/types.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}
const s = (id: string, parent?: string, over: Partial<Session> = {}, root = parent) =>
  ({
    id,
    label: id,
    status: "exited",
    lineage: parent ? { parentSessionId: parent, rootSessionId: root, relationship: "subagent" } : null,
    ...over,
  }) as Session;
const none = new Set<string>();
const run = (sessions: Session[], workers: Session[], over: Partial<ShelfRowsInput> = {}) =>
  shelfRows({ sessions, workers, preview: Infinity, unread: none, needsYou: none, folds: new Map(), opened: none, ...over });
/** "a" = a plain row, ">a" = indented, "+2" = two more behind a button. */
const draw = (out: ReturnType<typeof run>) =>
  out.rows.map((r) => (r.kind === "more" ? `+${r.count}` : `${r.nested ? ">" : ""}${r.session.id}`)).join(" ");
const busy = { status: "running" } as const;
const unfolded = new Map([["a", false]]);
const folded = new Map([["a", true]]);

check("left alone, a family is open only while something in it is live", () => {
  assert.equal(draw(run([s("b"), s("a")], [s("w1", "a"), s("w2", "a", busy)])), "b a >w2 +1");
  assert.equal(draw(run([s("b"), s("a")], [s("w1", "a"), s("w2", "a")])), "b a");
  assert.equal(draw(run([s("a")], [s("w", "a", { status: "waiting" })], { needsYou: new Set(["w"]) })), "a >w");
});
check("the user's own fold or unfold wins", () => {
  assert.equal(draw(run([s("a")], [s("w1", "a"), s("w2", "a")], { folds: unfolded })), "a >w1 >w2");
  assert.equal(draw(run([s("a")], [s("w1", "a", busy)], { folds: folded })), "a");
});
check("a folded parent says what its workers are doing", () => {
  const workers = [s("w1", "a", busy), s("w2", "a", busy), s("w3", "a")];
  const row = run([s("a")], workers, { folds: folded, needsYou: new Set(["w2"]) }).rows[0]!;
  assert.ok(row.kind === "session");
  assert.deepEqual(row.family, { total: 3, running: 1, needsYou: 1, folded: true });
});
check("a worker's worker stays at one level, under the top dialog", () => {
  assert.equal(draw(run([s("a")], [s("w", "a"), s("ww", "w", {}, "a")], { folds: unfolded })), "a >w >ww");
  assert.equal(draw(run([s("a")], [s("w", "a"), s("ww", "w", {}, "gone")], { folds: unfolded })), "a >w >ww");
});
check("without its parent only a live worker shows, and not while filtering", () => {
  const workers = [s("w1", "gone"), s("w2", "gone", busy), s("x", "y"), s("y", "x")];
  assert.equal(draw(run([s("a")], workers)), "w2 a");
  assert.equal(draw(run([s("a")], workers, { filtering: true })), "a");
});
check("old active dialogs stay in a shortened shelf without changing the saved order", () => {
  const sessions = [s("a"), s("b"), s("c"), s("old")];
  const selected = run(sessions, [], { preview: 2, currentId: "old" });
  assert.equal(draw(selected), "a old");
  assert.equal(selected.hiddenTop, 2);
  assert.equal(draw(run(sessions, [], { preview: 2, currentId: "a" })), "a b");
  assert.equal(draw(run(sessions, [], { preview: 1, currentId: "old", unread: new Set(["c"]) })), "c old");
  assert.equal(draw(run(sessions, [], { preview: 2, currentId: "other" })), "a b");
  assert.equal(draw(run(sessions, [], { currentId: "old" })), "a b c old");
});
check("folding never hides the dialog on screen", () => {
  assert.equal(draw(run([s("a")], [s("w1", "a"), s("w2", "a")], { folds: folded, currentId: "w2" })), "a >w2");
});
check("finished workers are capped, live ones are not", () => {
  const workers = Array.from({ length: WORKER_PREVIEW + 2 }, (_, i) => s(`w${i}`, "a"));
  assert.ok(draw(run([s("a")], workers, { folds: unfolded })).endsWith("+2"));
  assert.ok(draw(run([s("a")], [...workers, s("late", "a", busy)], { folds: unfolded })).includes(">late +2"));
  assert.ok(!draw(run([s("a")], workers, { folds: unfolded, opened: new Set(["a"]) })).includes("+"));
});
check("the preview counts top rows and keeps a live family", () => {
  const tops = [s("b"), s("c"), s("a"), s("d")];
  assert.equal(draw(run(tops, [s("w", "a")], { preview: 2 })), "b c");
  assert.equal(run(tops, [s("w", "a")], { preview: 2 }).hiddenTop, 2);
  assert.equal(draw(run(tops, [s("w", "a", busy)], { preview: 2 })), "b a >w");
});

check("the origin suffix is dropped from an indented title only at its end", () => {
  assert.equal(workerTitle("查登录（AI 派活）"), "查登录");
  assert.equal(workerTitle("（AI 派活）怎么做"), "（AI 派活）怎么做");
});

console.log(`\n${passed} checks passed.`);
