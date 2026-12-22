/**
 * Diff presentation regression: word / CJK-character inline highlights on
 * paired add/del rows, whitespace-ignore pairing, hunk gap elision flags and
 * find offsets — all presentation-only (the patch text is never rewritten).
 *
 * Run: npx tsx scripts/verify-diff-word.mts
 */
import assert from "node:assert/strict";
import {
  buildDiffDisplay,
  computeInlineDiff,
  diffLineText,
  findDiffMatches,
} from "../src/lib/diffPresentation.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const slice = (text: string, ranges: { start: number; end: number }[]) =>
  ranges.map((range) => text.slice(range.start, range.end));

check("English change highlights only the changed word", () => {
  const before = "const total = brave new world;";
  const after = "const total = bold new world;";
  const diff = computeInlineDiff(before, after);
  assert.deepEqual(slice(before, diff.removed), ["brave"]);
  assert.deepEqual(slice(after, diff.added), ["bold"]);
});

check("multiple words keep separate changed spans", () => {
  const before = "one two three four five";
  const after = "one 2 three 4 five";
  const diff = computeInlineDiff(before, after);
  assert.deepEqual(slice(before, diff.removed), ["two", "four"]);
  assert.deepEqual(slice(after, diff.added), ["2", "4"]);
});

check("CJK compares per character, not the whole line", () => {
  const before = "修改这个按钮的颜色";
  const after = "修改那个按钮的颜色";
  const diff = computeInlineDiff(before, after);
  assert.deepEqual(slice(before, diff.removed), ["这"]);
  assert.deepEqual(slice(after, diff.added), ["那"]);
});

check("CJK insertion stays narrow", () => {
  const before = "今天发布版本";
  const after = "今天发布这个版本";
  const diff = computeInlineDiff(before, after);
  assert.equal(diff.removed.length, 0);
  assert.deepEqual(slice(after, diff.added), ["这个"]);
});

check("identical text has no inline changes", () => {
  const diff = computeInlineDiff("same line here", "same line here");
  assert.deepEqual(diff, { removed: [], added: [] });
});

check("paired rows get inline ranges; standalone add lines do not", () => {
  const patch = [
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,3 +1,4 @@",
    " const total = brave new world;",
    "-const total = brave new world;",
    "+const total = bold new world;",
    "+added completely",
    " end",
    "",
  ].join("\n");
  const display = buildDiffDisplay(patch, {});
  const delRow = display.lines.find((row) => row.line.type === "del");
  const addRows = display.lines.filter((row) => row.line.type === "add");
  assert.ok(delRow, "missing del row");
  assert.equal(delRow.inline.length, 1);
  assert.equal(
    diffLineText(delRow.line).slice(delRow.inline[0]!.start, delRow.inline[0]!.end),
    "brave",
  );
  const pairedAdd = addRows[0]!;
  assert.equal(pairedAdd.inline.length, 1);
  assert.equal(
    diffLineText(pairedAdd.line).slice(pairedAdd.inline[0]!.start, pairedAdd.inline[0]!.end),
    "bold",
  );
  assert.deepEqual(addRows[1]!.inline, [], "unpaired add row must not invent inline ranges");
  // Patch text is untouched.
  assert.equal(delRow.line.raw, "-const total = brave new world;");
  assert.equal(pairedAdd.line.raw, "+const total = bold new world;");
});

check("ignoreWhitespace softens the pair and skips inline ranges", () => {
  const patch = [
    "@@ -1,2 +1,2 @@",
    "-hello world",
    "+hello  world",
    " tail",
    "",
  ].join("\n");
  const display = buildDiffDisplay(patch, { ignoreWhitespace: true });
  const pairs = display.lines.filter((row) => row.line.type === "del" || row.line.type === "add");
  assert.equal(pairs.length, 2);
  assert.ok(pairs.every((row) => row.wsIgnored));
  assert.ok(pairs.every((row) => row.inline.length === 0));
  // Without the option the pair is still highlighted only where whitespace differs.
  const raw = buildDiffDisplay(patch, { ignoreWhitespace: false });
  const rawAdd = raw.lines.find((row) => row.line.type === "add");
  assert.ok(rawAdd && !rawAdd.wsIgnored);
});

check("multi-hunk elide flags stay default-folded only for later hunks", () => {
  const patch = [
    "@@ -1,2 +1,2 @@",
    " a",
    "-b",
    "+B",
    "@@ -20,2 +20,2 @@",
    " c",
    "-d",
    "+D",
    "",
  ].join("\n");
  const elided = buildDiffDisplay(patch, { elideUnchanged: true });
  const hunks = elided.lines.filter((row) => row.line.type === "hunk");
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0]!.elide, false);
  assert.equal(hunks[1]!.elide, true);
  const plain = buildDiffDisplay(patch, {});
  assert.ok(plain.lines.filter((row) => row.line.type === "hunk").every((row) => !row.elide));
});

check("find still scans rendered rows and skips elided hunk rows", () => {
  const patch = [
    "@@ -1,2 +1,2 @@",
    " alpha target",
    "@@ -9,2 +9,2 @@",
    "-target",
    "+target done",
    "",
  ].join("\n");
  const display = buildDiffDisplay(patch, { elideUnchanged: true });
  const matches = findDiffMatches(display.lines, "target");
  assert.equal(matches.length, 3);
  assert.ok(matches.every((match) => display.lines[match.row]?.line.type !== "hunk"));
});

console.log(`verify-diff-word: ${passed} checks OK`);
