/**
 * Conversation links, the page's half (lib/links.ts): who may watch whom,
 * where pasted text came from, and that a relayed card survives the disk.
 *
 * Run: npx tsx scripts/verify-session-links.mts
 */
import assert from "node:assert/strict";
import { canWatch, findPasteSource, type SessionLink } from "../src/lib/links.ts";
import { parseTranscriptEvents } from "../src/lib/transcript.ts";
import { userMessageEvent } from "../src/lib/acpTranscript.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}
const link = (sourceId: string, watcherId: string) => ({ id: `${sourceId}-${watcherId}`, sourceId, watcherId }) as SessionLink;

check("a dialog watches one source, and nobody watches in a circle", () => {
  const links = [link("a", "b"), link("b", "c")];
  assert.equal(canWatch(links, "a", "d"), true);
  assert.equal(canWatch(links, "a", "a"), false);
  assert.equal(canWatch(links, "c", "a"), false);
  assert.equal(canWatch(links, "b", "a"), false);
});

const reply = "上传用 **分片 + 断点续传**，失败后按 `1s / 2s / 4s` 退避重试。\n\n- 已加校验\n- 已加日志";

check("a selection copied off the rendered reply is recognised", () => {
  const copied = "上传用 分片 + 断点续传，失败后按 1s / 2s / 4s 退避重试。\n已加校验\n已加日志";
  assert.equal(findPasteSource(copied, [{ sessionId: "x", replies: ["别的"] }, { sessionId: "a", replies: [reply] }]), "a");
});

check("short or unrelated text is not", () => {
  const from = [{ sessionId: "a", replies: [reply] }];
  assert.equal(findPasteSource("已加校验", from), null);
  assert.equal(findPasteSource("这是一段和那边完全没有关系的、我自己写的、足够长的话，用来确认不会误判", from), null);
});

check("a relayed card round-trips through the transcript", () => {
  const relay = { kind: "round", fromSessionId: "a", fromLabel: "云盘", rounds: 2, auto: true } as const;
  const card = userMessageEvent("b", "正文", { relay });
  const [back] = parseTranscriptEvents([JSON.parse(JSON.stringify(card))]) as [{ relay?: unknown }];
  assert.deepEqual(back.relay, relay);
});

check("a malformed relay is dropped, the message is not", () => {
  const card = { ...userMessageEvent("b", "正文"), relay: { kind: "nonsense" } };
  const [back] = parseTranscriptEvents([card as never]) as [{ text?: string; relay?: unknown }];
  assert.equal(back.text, "正文");
  assert.equal(back.relay, undefined);
});

console.log(`verify-session-links: ${passed} passed`);
