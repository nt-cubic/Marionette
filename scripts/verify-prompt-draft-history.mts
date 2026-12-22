/**
 * verify-prompt-draft-history — 1B draft persistence, 1C prompt history, 4C
 * keybinding rebind helpers.
 *
 * Run: npx tsx scripts/verify-prompt-draft-history.mts
 */

import {
  PROMPT_DRAFT_MAX_BYTES,
  isEmptyPromptDraft,
  promptDraftKey,
  readStoredDraft,
  removeStoredDraft,
  sanitizePromptDraft,
  serializePromptDraft,
  utf8ByteLength,
  writeStoredDraft,
} from "../src/lib/promptDraft";
import {
  PROMPT_HISTORY_LIMIT,
  filterPromptHistory,
  mergePromptHistory,
  promptTextsFromEvents,
  readPromptHistory,
  recordPromptHistory,
  removePromptHistory,
  stepPromptHistory,
  writePromptHistory,
} from "../src/lib/promptHistory";
import {
  KEYBINDING_DEFS,
  bindKeybinding,
  chordFromEvent,
  chordMatchesEvent,
  effectiveChord,
  effectiveChordMap,
  normalizeChord,
  resetKeybinding,
  sanitizeOverrides,
} from "../src/lib/keybindings";
import { reclaimablePrompt, removeReclaimedPrompt } from "../src/lib/turnReclaim";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

// Minimal localStorage shim for Node.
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
  clear() {
    this.map.clear();
  }
}
const memory = new MemoryStorage();
(globalThis as { window?: unknown }).window = { localStorage: memory };

// ── 1B: draft persistence ────────────────────────────────────────────────
check("ASCII bytes", utf8ByteLength("abc") === 3);
check("CJK is 3 bytes", utf8ByteLength("\u4e2d") === 3);

const small = serializePromptDraft({ text: "hello" }, 1000);
check("small draft serializes", typeof small === "string");
check("savedAt persisted", small!.includes('"savedAt":1000'));
const huge = serializePromptDraft({ text: "x".repeat(PROMPT_DRAFT_MAX_BYTES) });
check("oversized draft refuses to serialize", huge === null);
check("CJK near ceiling counts bytes", serializePromptDraft({ text: "\u4e2d".repeat(Math.ceil(PROMPT_DRAFT_MAX_BYTES / 3)) }) === null);

check("empty payload detected", isEmptyPromptDraft({ text: "", pills: [], images: [] }));
check("references count as content", !isEmptyPromptDraft({
  text: "",
  references: [{ status: "ready", target: { sessionId: "s" }, snapshot: {} }],
}));
const withRefs = serializePromptDraft({
  text: "",
  references: [
    { status: "ready", target: { sessionId: "s" }, snapshot: { ok: true } },
    { status: "loading", target: { sessionId: "t" }, snapshot: null },
  ],
});
check("only ready references persist", withRefs != null && withRefs.includes('"sessionId":"s"') && !withRefs.includes('"sessionId":"t"'));
check("pills count as content", !isEmptyPromptDraft({ text: "", pills: [{ uid: "1", alias: "a", agentId: "zcode", agentLabel: "Z", modelId: null, modelLabel: null, sourceLabel: null }] }));

check("write draft", writeStoredDraft("sess-1", { text: "draft text" }) === "saved");
const loaded = readStoredDraft("sess-1");
check("read draft text", loaded?.text === "draft text");
check("storage key namespace", promptDraftKey("sess-1").includes("sess-1"));
check("empty write clears", writeStoredDraft("sess-1", { text: "" }) === "cleared");
check("cleared read returns null", readStoredDraft("sess-1") === null);
check("placeholder session not persisted", writeStoredDraft("session-empty-1", { text: "x" }) === "unavailable");

const withImages = serializePromptDraft({
  text: "with image",
  images: [{ id: "i1", path: "C:/a.png", name: "a.png", mimeType: "image/png", marks: [] }],
});
check("image attachment persisted", withImages != null && withImages.includes("C:/a.png"));

check("bad JSON dropped", sanitizePromptDraft({ v: 2, text: "x" }) === null);
check("bad pills dropped individually", sanitizePromptDraft({ v: 1, text: "x", pills: [{ alias: "missing" }] })?.pills.length === 0);
check("marks preserved", sanitizePromptDraft({
  v: 1,
  text: "",
  images: [{ id: "i", path: "p", name: "n", mimeType: "m", marks: [{ id: "m1", kind: "point", nx: 0.5, ny: 0.5, comment: "hi" }] }],
})?.images[0]?.marks.length === 1);
removeStoredDraft("sess-1");
check("remove is idempotent", readStoredDraft("sess-1") === null);

// ── 1C: prompt history ───────────────────────────────────────────────────
writePromptHistory("hist-1", []);
check("empty history", readPromptHistory("hist-1").length === 0);
recordPromptHistory("hist-1", "first");
recordPromptHistory("hist-1", "second");
recordPromptHistory("hist-1", "first");
const h = readPromptHistory("hist-1");
check("newest first + dedupe moves to front", h[0] === "first" && h[1] === "second" && h.length === 2);
recordPromptHistory("hist-1", "   ");
check("blank prompt ignored", readPromptHistory("hist-1").length === 2);

writePromptHistory("hist-2", Array.from({ length: 260 }, (_, i) => `p${i}`));
check("history capped at limit", readPromptHistory("hist-2").length === PROMPT_HISTORY_LIMIT);

check("step older", stepPromptHistory(["c", "b", "a"], -1, -1).text === "c");
check("step next older", stepPromptHistory(["c", "b", "a"], 0, -1).text === "b");
check("step clamped at oldest", stepPromptHistory(["c", "b"], 1, -1).text === "b");
check("step newer back to draft", stepPromptHistory(["c", "b"], 0, 1).text === "");
check("step newer from draft stays draft", stepPromptHistory(["c"], -1, 1).index === -1);
check("empty history returns saved draft", stepPromptHistory([], -1, -1, "draft").text === "draft");
check("saved draft restored", stepPromptHistory(["c"], 0, 1, "typing").text === "typing");

const filtered = filterPromptHistory(["Fix Bug", "修复中文", "fix tests"], "fix");
check("case-insensitive filter", filtered.length === 2 && filtered[0].index === 0 && filtered[1].index === 2);
check("CJK substring filter", filterPromptHistory(["修复中文", "other"], "中文").length === 1);
check("empty filter shows all", filterPromptHistory(["a", "b"], "").length === 2);

const events = [
  { type: "user_message", sessionId: "s", text: "oldest", createdAt: "1" },
  { type: "assistant_message", sessionId: "s", text: "reply", createdAt: "2" },
  { type: "user_message", sessionId: "s", text: "newest", createdAt: "3" },
  { type: "user_message", sessionId: "s", text: "synthetic", createdAt: "4", synthetic: "delegate_goal" },
] as never;
check("extract user prompts newest first, skip synthetic", promptTextsFromEvents(events).join("|") === "newest|oldest");
const merged = mergePromptHistory(["newest", "stored"], events);
check("merge dedupes", merged.join("|") === "newest|stored|oldest");
removePromptHistory("hist-1");
check("history delete clears", readPromptHistory("hist-1").length === 0);

// ── 4C: keybinding helpers ───────────────────────────────────────────────
check("normalize order + case", normalizeChord("shift+ctrl+t") === "Ctrl+Shift+T");
check("normalize alias", normalizeChord("control+esc") === "Ctrl+Escape");
check("two keys rejected", normalizeChord("Ctrl+A+B") === null);
check("modifier-only rejected", normalizeChord("Ctrl+Shift") === null);
check("registry has unique defaults", new Set(KEYBINDING_DEFS.map((d) => d.defaultChord)).size === KEYBINDING_DEFS.length);

const fakeEvent = (key: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) =>
  ({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }) as KeyboardEvent;
check("chord from event", chordFromEvent(fakeEvent("k", { ctrlKey: true })) === "Ctrl+K");
check("chord from shifted event", chordFromEvent(fakeEvent("T", { ctrlKey: true, shiftKey: true })) === "Ctrl+Shift+T");
check("modifier key ignored", chordFromEvent(fakeEvent("Control", { ctrlKey: true })) === null);
check("match chord", chordMatchesEvent("Ctrl+K", fakeEvent("k", { ctrlKey: true })));
check("no match with extra shift", !chordMatchesEvent("Ctrl+K", fakeEvent("K", { ctrlKey: true, shiftKey: true })));

const overrides = {};
const bound = bindKeybinding(overrides, "palette", "Ctrl+Shift+P");
check("bind ok", bound.ok === true && bound.ok && bound.overrides.palette === "Ctrl+Shift+P");
const conflict = bindKeybinding(bound.ok ? bound.overrides : {}, "find", "Ctrl+Shift+P");
check("conflict names owner", conflict.ok === false && conflict.error === "conflict" && conflict.conflictId === "palette");
const weak = bindKeybinding({}, "palette", "Shift+K");
check("weak chord rejected", weak.ok === false && weak.error === "weak");
const invalid = bindKeybinding({}, "palette", "nonsense");
check("invalid chord rejected", invalid.ok === false && invalid.error === "invalid");
const defaultReset = bindKeybinding({}, "palette", "Ctrl+K");
check("binding default removes override", defaultReset.ok === true && defaultReset.ok && !("palette" in defaultReset.overrides));
const rb = resetKeybinding({ palette: "Ctrl+Shift+P" }, "palette");
check("reset removes override", !("palette" in rb));
check("effective chord default", effectiveChord("palette", {}) === "Ctrl+K");
check("effective chord override", effectiveChord("palette", { palette: "Ctrl+Shift+P" }) === "Ctrl+Shift+P");
const map = effectiveChordMap({ find: "Alt+F" });
check("effective map", map.find === "Alt+F" && map.palette === "Ctrl+K");
check("sanitize drops unknown/bad", Object.keys(sanitizeOverrides({ nope: "Ctrl+X", palette: "Ctrl+Shift+P", find: "F" })).join(",") === "palette");
const dupSanitize = sanitizeOverrides({ palette: "Ctrl+Shift+P", find: "Ctrl+Shift+P" });
check("sanitize drops duplicate chord", Object.keys(dupSanitize).length === 1);

// ── Stop-before-answer prompt reclaim ────────────────────────────────────
const unanswered = [
  { type: "user_message", sessionId: "s", text: "earlier", createdAt: "1" },
  { type: "assistant_message", sessionId: "s", text: "done", createdAt: "2" },
  { type: "user_message", sessionId: "s", text: "new prompt", createdAt: "3" },
] as never;
const reclaimed = reclaimablePrompt(unanswered);
check("reclaims unanswered last prompt", reclaimed?.text === "new prompt");
const afterRemoved = removeReclaimedPrompt(unanswered, reclaimed!);
check("removes reclaimed prompt", afterRemoved.length === 2 && afterRemoved[1]?.type === "assistant_message");
check(
  "answered turn is not reclaimed",
  reclaimablePrompt([
    { type: "user_message", sessionId: "s", text: "q", createdAt: "1" },
    { type: "assistant_message", sessionId: "s", text: "a", createdAt: "2" },
  ] as never) === null,
);
check(
  "tool activity after prompt is not reclaimed",
  reclaimablePrompt([
    { type: "user_message", sessionId: "s", text: "q", createdAt: "1" },
    { type: "tool_call", sessionId: "s", toolName: "read", status: "in_progress", createdAt: "2" },
  ] as never) === null,
);
check(
  "synthetic delegate goal is not reclaimed",
  reclaimablePrompt([
    { type: "user_message", sessionId: "s", text: "goal", createdAt: "1", synthetic: "delegate_goal" },
  ] as never) === null,
);
check(
  "relay prompt is not reclaimed",
  reclaimablePrompt([
    { type: "user_message", sessionId: "s", text: "relayed", createdAt: "1", relay: { kind: "reply" } },
  ] as never) === null,
);
check(
  "removal is a no-op when prompt changed",
  removeReclaimedPrompt(
    [{ type: "user_message", sessionId: "s", text: "different", createdAt: "3" }] as never,
    reclaimed!,
  ).length === 1,
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall prompt draft/history/keybinding checks passed");
