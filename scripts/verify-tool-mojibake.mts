/**
 * verify-tool-mojibake — tool-card text is repaired when an agent echoes the
 * model's tool-call arguments as UTF-8 decoded byte-by-byte as Latin-1.
 *
 * Grok Build does this for every tool-call *argument* (title, rawInput, the text
 * it asked to write): its own session history and its ACP output both carry
 * `ä»»åŠ¡` for `任务`, while tool *output* arrives clean and the file on disk is
 * written correctly. `extractAcpUpdateText` repairs those echoes on the way in.
 *
 * Guarded here as well: the repair must leave genuine output alone (a `read` of a
 * file that really is mojibake on disk has to stay that way) and must happen
 * before the 200-char input clip. The plan-entry half lives in
 * `verify-plan-mojibake.mts`.
 *
 * Run: npx tsx scripts/verify-tool-mojibake.mts
 */

import { repairUtf8Mojibake, repairUtf8MojibakeValue } from "../src/lib/utf8Mojibake";
import { extractAcpUpdateText } from "../src/lib/acpTranscript";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const enc = new TextEncoder();
/** What Grok Build puts on the wire: each UTF-8 byte becomes the same code point. */
function garble(text: string): string {
  let out = "";
  for (const byte of enc.encode(text)) out += String.fromCharCode(byte);
  return out;
}
/** Leftover mojibake: a run of Latin-1-range characters that still decodes to CJK. */
function hasLeftoverMojibake(text: string | undefined): boolean {
  if (!text) return false;
  const runs = text.match(/[\u0080-\u00ff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]{6,}/g);
  return runs != null && runs.some((run) => repairUtf8Mojibake(run) !== run);
}

function part(update: Record<string, unknown>) {
  return extractAcpUpdateText({ params: { update } } as Record<string, unknown>);
}

const FILE = "D:\\Project\\Marionette\\docs\\CURRENT.md";
const BODY = "任务计划：让同一任务的状态变化原地编辑同一条消息\n静默推送，不重复摘要\n";

// ── title + rawInput (the Grep card) ───────────────────────────────────────
const grep = part({
  sessionUpdate: "tool_call",
  toolCallId: "g1",
  status: "pending",
  title: garble("Grep `移动端|手机`"),
  rawInput: { pattern: garble("移动端|手机"), path: "D:\\docs" },
});
check("tool title is repaired", grep?.toolTitle === "Grep `移动端|手机`", String(grep?.toolTitle));
check(
  "tool input is repaired",
  grep?.toolInput === '{"pattern":"移动端|手机","path":"D:\\\\docs"}',
  String(grep?.toolInput),
);

// Repair must precede the 200-char clip. Clipped first, the trailing `…` (CP1252
// byte 0x85) completes the half-written character into a different one — a
// silently wrong character rather than an obviously garbled one.
const PLAIN = "任务计划让同一任务的状态变化原地编辑同一条消息".repeat(16);
const LONG = garble(PLAIN);
const expectedClipped = `${JSON.stringify({ pattern: PLAIN, path: "D:\\docs" }).slice(0, 200)}…`;
const clippedFirst = `${`{"pattern":"${LONG}","path":"D:\\\\docs"}`.slice(0, 200)}…`;
check(
  "clipping before repairing would corrupt the tail",
  repairUtf8Mojibake(clippedFirst) !== expectedClipped,
);
const longGrep = part({
  sessionUpdate: "tool_call",
  toolCallId: "g2",
  status: "pending",
  title: "Grep `任务`",
  rawInput: { pattern: LONG, path: "D:\\docs" },
});
check("long input is the repaired JSON clipped to 200 chars", longGrep?.toolInput === expectedClipped);
check("long input keeps the 200-char budget", longGrep?.toolInput?.length === 201, String(longGrep?.toolInput?.length));
check("long input carries no leftover mojibake", !hasLeftoverMojibake(longGrep?.toolInput));

// ── Write (Grok wire shape: full body in rawInput, then a diff block) ──────
const writeStart = part({
  sessionUpdate: "tool_call",
  toolCallId: "w1",
  status: "pending",
  title: "Write",
  rawInput: { content: garble(BODY), file_path: FILE },
});
check("write start shows the repaired body", writeStart?.toolDetail?.includes("+任务计划：让同一任务的状态变化原地编辑同一条消息") === true);
check("write start has no leftover mojibake", !hasLeftoverMojibake(writeStart?.toolDetail));
check("write path survives", writeStart?.toolPath === FILE, String(writeStart?.toolPath));

const writeDiff = part({
  sessionUpdate: "tool_call_update",
  toolCallId: "w1",
  title: `Write \`${FILE}\``,
  kind: "edit",
  locations: [{ path: FILE }],
  rawInput: { content: garble(BODY), file_path: FILE, variant: "Write" },
  content: [{ type: "diff", newText: garble(BODY), oldText: "", path: FILE }],
});
check("diff block is repaired", writeDiff?.toolDetail?.includes("+静默推送，不重复摘要") === true);
check("diff block has no leftover mojibake", !hasLeftoverMojibake(writeDiff?.toolDetail));

const writeDone = part({
  sessionUpdate: "tool_call_update",
  toolCallId: "w1",
  title: `Write \`${FILE}\``,
  status: "completed",
  rawOutput: {
    type: "grok.tool_output.EditsApplied",
    EditsApplied: {
      absolute_path: FILE,
      edits: { details: [{ old_string: "", new_string: garble(BODY), old_line: 1, new_line: 1 }] },
      new_string: garble(BODY),
      old_string: "",
      tool_output_for_prompt: "wrote 2 lines",
    },
  },
});
check("rawOutput echo is repaired", writeDone?.toolDetail?.includes("任务计划：让同一任务的状态变化原地编辑同一条消息") === true);
check("rawOutput echo has no leftover mojibake", !hasLeftoverMojibake(writeDone?.toolDetail));

// ── Edit (old/new pair in rawInput) ────────────────────────────────────────
const edit = part({
  sessionUpdate: "tool_call",
  toolCallId: "e1",
  status: "pending",
  title: "Edit",
  kind: "edit",
  rawInput: { file_path: FILE, old_string: garble("旧的说明文字"), new_string: garble("新的说明文字") },
});
check("edit diff shows the repaired old line", edit?.toolDetail?.includes("-旧的说明文字") === true);
check("edit diff shows the repaired new line", edit?.toolDetail?.includes("+新的说明文字") === true);

// ── CJK path ───────────────────────────────────────────────────────────────
const cjkPath = part({
  sessionUpdate: "tool_call",
  toolCallId: "r1",
  status: "pending",
  title: "Read",
  locations: [{ path: garble("D:\\项目\\笔记.md") }],
});
check("path is repaired", cjkPath?.toolPath === "D:\\项目\\笔记.md", String(cjkPath?.toolPath));

// ── Genuine output and faithful agents stay byte-for-byte as sent ──────────
const onDiskMojibake = new TextDecoder("windows-1252").decode(enc.encode("磁盘上本来就是乱码的文件内容"));
check("fixture really is repairable mojibake", repairUtf8Mojibake(onDiskMojibake) === "磁盘上本来就是乱码的文件内容");

const cat = part({
  sessionUpdate: "tool_call_update",
  toolCallId: "b1",
  title: "Execute",
  status: "completed",
  content: [{ type: "content", content: { type: "text", text: onDiskMojibake } }],
});
check("command output that is mojibake on disk is NOT repaired", cat?.toolDetail === onDiskMojibake, String(cat?.toolDetail));

const read = part({
  sessionUpdate: "tool_call_update",
  toolCallId: "r2",
  title: "Read `notes.md`",
  status: "completed",
  rawOutput: { type: "FileContent", content: onDiskMojibake },
});
check("read output that is mojibake on disk is NOT repaired", read?.toolDetail?.includes(onDiskMojibake) === true);

const faithful = part({
  sessionUpdate: "tool_call",
  toolCallId: "w2",
  status: "pending",
  title: "Write",
  rawInput: { content: BODY, file_path: FILE },
});
check("a faithful agent's clean write is unchanged", faithful?.toolDetail === writeStart?.toolDetail);

const mixed = `${garble("任务")}正文本来就是这样`;
check("a string that mixes mojibake with real CJK is left alone", repairUtf8Mojibake(mixed) === mixed);

// ── repairUtf8MojibakeValue ────────────────────────────────────────────────
const clean = { command: "cargo test telegram", env: ["A=1"], nested: { note: "正常中文" } };
check("unchanged value keeps its reference", repairUtf8MojibakeValue(clean) === clean);

const source = {
  file_path: FILE,
  content: garble(BODY),
  meta: { keep: "as-is" },
};
const repaired = repairUtf8MojibakeValue(source);
check("repaired value is a new object", repaired !== source);
check("repaired leaf holds the original text", repaired.content === BODY);
check("untouched branch keeps its reference", repaired.meta === source.meta);
check("the input is never mutated", hasLeftoverMojibake(String(source.content)));

const keyed = {
  content: onDiskMojibake,
  newText: garble("新内容"),
  details: [{ new_string: garble("替换后的内容"), old_string: garble("替换前的内容") }],
};
const keyedRepaired = repairUtf8MojibakeValue(keyed, new Set(["newText", "new_string", "old_string"]));
check("onlyKeys leaves other keys alone", keyedRepaired.content === onDiskMojibake);
check("onlyKeys repairs listed keys", keyedRepaired.newText === "新内容");
check(
  "onlyKeys reaches listed keys inside arrays",
  keyedRepaired.details[0]?.new_string === "替换后的内容" && keyedRepaired.details[0]?.old_string === "替换前的内容",
);

const hostile = JSON.parse(`{"__proto__": {"polluted": true}, "pattern": "${garble("移动端|手机")}"}`);
const hostileRepaired = repairUtf8MojibakeValue(hostile) as Record<string, unknown>;
check("an own __proto__ key never changes the prototype", Object.getPrototypeOf(hostileRepaired) === Object.prototype);
check("an own __proto__ key does not leak", ({} as Record<string, unknown>).polluted === undefined);
check("siblings of an own __proto__ key are still repaired", hostileRepaired.pattern === "移动端|手机");

// ── cost on the hot path (every tool update of every agent) ────────────────
// Measured, not asserted: a tight bound goes red on a slow machine. For
// reference a per-character loop over the same body costs ~8x more.
const asciiBody = "const value = compute(input);\n".repeat(8_000); // 240 KB
const started = performance.now();
for (let i = 0; i < 200; i += 1) repairUtf8MojibakeValue({ content: asciiBody, file_path: FILE });
console.log(`  ..  pure-ASCII 240 KB body: ${((performance.now() - started) / 200).toFixed(3)} ms per call`);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nverify-tool-mojibake: all checks passed");
