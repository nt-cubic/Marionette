/**
 * verify-prompt-draft-history — 1B draft persistence, 1C prompt history, 4C
 * keybinding rebind helpers.
 *
 * Run: npx tsx scripts/verify-prompt-draft-history.mts
 */

import { DraftUndo, type ComposerMessage } from "../src/lib/draftUndo";
import { draftReferences, readyReference, type SessionReferenceChipState } from "../src/lib/referenceDraft";
import { composerBuffer, discardComposerDraft, transferEmptyDraft } from "../src/lib/composerBuffer";
import { IMAGE_CHAR, PILL_CHAR } from "../src/lib/composerEditor";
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
const rawReferences = [
  { status: "ready", target: { sessionId: "s" }, snapshot: { sessionId: "s", text: "节选", metadata: { label:"A" },
    turns:[{ text:"not the excerpt" }], truncation:{ turnsKept:3, truncated:true } } },
  { status: "loading", target: { sessionId: "t" }, snapshot: null },
  { status: "error", target: { sessionId: "u" }, errorDetail: "old file path" },
  { status: "ready", target: { sessionId: "w" }, snapshot: { sessionId:"other", text:"wrong body" } },
  { status: "ready", target: { sessionId: "v" }, snapshot: {} },
];
const withRefs = serializePromptDraft({ text: "", references: rawReferences });
const restoredReferences = draftReferences(JSON.parse(withRefs!).references);
check("ready excerpt retains text and size without redundant history", readyReference(restoredReferences[0]!) &&
  restoredReferences[0]?.snapshot?.truncation.bytes === 6 &&
  restoredReferences[0]?.snapshot.text === "节选" && !withRefs!.includes("not the excerpt"));
check("interrupted, failed or mismatched targets need a new explicit read on restart",
  restoredReferences.length === 5 && restoredReferences.slice(1).every(chip =>
    !readyReference(chip) && chip.error === "needs_reload" && chip.snapshot === null) &&
  !withRefs!.includes("old file path") && !withRefs!.includes("wrong body"));
check("invalid and duplicate ids are ignored", draftReferences([...rawReferences, ...rawReferences.slice(1,2),
  { target:{ sessionId:"../file" } }]).length === 5);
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

// Drafts switch owners before the new tab mounts. IO may finish on either
// side of that transition and must never spill into an unrelated project.
{
  const source = composerBuffer("session-empty-a");
  const detach = source.subscribe(() => {});
  const other = composerBuffer("session-empty-b");
  other.setText("private");
  source.setText(PILL_CHAR + "see " + IMAGE_CHAR + " C:/notes.txt");
  source.setPills([{ uid: "1", alias: "review", agentId: "codex", agentLabel: "Codex",
    modelId: null, modelLabel: null, sourceLabel: null }]);
  source.setImages([{ id: "pic", name: "a.png", mimeType: "image/png", path: "C:/a.png",
    marks: [{ id: "m", kind: "point", nx: 0.5, ny: 0.25, comment: "read this" }] }]);
  source.droppedPaths.add("C:/notes.txt");
  source.droppedPaths.add("C:/removed.txt");
  const first = source.beginPaste(), second = source.beginPaste();
  const order: string[] = [];
  second(() => order.push("b"));
  check("pending paste holds later images and prevents sending", !source.beginSend(false) && !order.length);
  transferEmptyDraft("session-empty-a", "new-a");
  detach();
  await Promise.resolve();
  const promoted = composerBuffer("new-a");
  check("in-flight read follows the new tab", promoted === source && promoted.snapshot().pendingPastes === 2);
  const close = promoted.subscribe(() => {});
  first(() => order.push("a"));
  check("reverse reads commit in paste order", order.join("") === "ab" && !promoted.snapshot().pendingPastes);
  check("no other draft consumed", composerBuffer("session-empty-b").snapshot().message.text === "private");
  check("no stale draft left behind", composerBuffer("session-empty-a").snapshot().message.text === "");
  const fail = promoted.beginSend(false)!;
  check("prevents duplicate sends", !promoted.beginSend(true));
  check("failed submission keeps the draft", !fail(false) && promoted.snapshot().message.pills.length === 1);
  close();
  await Promise.resolve();
  const restored = composerBuffer("new-a");
  const leave = restored.subscribe(() => {});
  const saved = restored.snapshot().message;
  check("restored exact text, @ binding and image marks", restored !== promoted && saved.text === source.snapshot().message.text
    && saved.images[0]?.marks[0]?.comment === "read this" && saved.pills[0]?.alias === "review");
  check("keeps only file paths present in text", [...restored.droppedPaths].join() === "C:/notes.txt");
  const quoteSend = restored.beginSend(false)!;
  const quoted = restored.stagedDraft("1. 选区\uFFFC\n批注\uFFF9");
  check("quoted text cannot steal the next bound agent or image", quoted?.text === "1. 选区\n批注\n\n" + saved.text &&
    quoted?.images.length === 1 && quoted?.pills.length === 1);
  restored.remember({ type: "user_message", sessionId: "new-a", text: "wire", createdAt: "attempt" }, quoted);
  check("submission can only be reclaimed by the matching event", quoteSend(true) &&
    !restored.reclaim({ createdAt: "older", text: "wire" }) && restored.reclaim({ createdAt: "attempt", text: "wire" }));
  check("quotes, marked images, paths and @ references all come back together",
    restored.snapshot().message.text === quoted?.text && restored.snapshot().message.pills[0]?.agentId === "codex" &&
    restored.snapshot().message.images[0]?.marks[0]?.comment === "read this" && restored.droppedPaths.has("C:/notes.txt"));
  const accepted = restored.beginSend(true)!;
  const queued = restored.stagedDraft();
  restored.setText("already writing");
  check("scheduled retry takes the exact original draft, not the next edit", queued?.text === quoted?.text &&
    restored.stagedDraft()?.text === quoted?.text && restored.snapshot().message.text === "already writing");
  leave();
  await Promise.resolve();
  const next = composerBuffer("new-a");
  const release = next.subscribe(() => {});
  next.setText("another message");
  check("late acknowledgement preserves the next draft", !accepted(true) && next.snapshot().message.text === "another message");
  check("success consumes current draft", next.beginSend(false)!(true) && !next.snapshot().message.text);
  const pending = next.beginPaste();
  discardComposerDraft("new-a");
  pending(() => next.setText("stale"));
  release();
  check("late paste cannot restore a deleted tab", !readStoredDraft("new-a"));
  discardComposerDraft("session-empty-b");
  discardComposerDraft("session-empty-a");
}

// ── 1C: prompt history ───────────────────────────────────────────────────
{
  const message = (text: string): ComposerMessage => ({text, pills: [], images: [], references: []});
  const at = (start: number, end = start) => ({ start, end });
  const history = new DraftUndo();
  const input = (s: number, e: number, type = "insertText") => ({ type, before: at(s), after: at(e) });
  const before = message(""), a = message("a"), ab = message("ab"), abc = message("abc");
  history.record(before, a, input(0, 1), 100);
  history.record(a, ab, input(1, 2), 290);
  history.record(ab, abc, input(2, 3), 1200);
  history.record(abc, ab, input(3, 2, "deleteContentBackward"), 1300);
  check("changing direction separates deletes from typing", history.restore(ab, false)?.message === abc);
  check("paused typing is independent", history.restore(abc, false)?.message === ab);
  const typed = history.restore(ab, false);
  check("contiguous input shares one frame", typed?.message === before && typed.selection.start === 0 && !history.restore(before, false));
  check("redo restores selected range", history.restore(before, true)?.selection.end === 2);
  check("unchanged input does not discard redo", !history.record(ab, message("ab")) && history.restore(ab, true)?.message === abc);
  history.record(abc, a, {type:"insertText",before:at(1,3),after:at(1)}, 1400);
  check("typing after an undo drops old future", !history.restore(a, true));
  const selected = history.restore(a, false)?.selection;
  check("replacing a selection restores both ends", selected?.start === 1 && selected.end === 3);
  history.reset();
  for (let i = 0; i < 100; i++) history.record(message(String(i)), message(String(i + 1)));
  let count = 0;
  while (history.restore(a, false)) count++;
  check("undo history is bounded", count === 80);
  history.reset();
  history.record(message("x".repeat(1_000_001)), a);
  check("oversized frames cannot pin unbounded text", !history.restore(a, false));
}

{
  const id = "draft-undo-switch";
  const buffer = composerBuffer(id);
  const release = buffer.subscribe(() => {});
  const path = "C:/designs/A.txt";
  buffer.droppedPaths.add(path);
  buffer.setText("read " + path);
  buffer.setText("second");
  const pending: SessionReferenceChipState = {
    target: { sessionId: "source" }, status: "loading", snapshot: null, error: null, errorDetail: null,
  };
  const finished: SessionReferenceChipState = { ...pending, status: "error", error: "read_failed" };
  {
    const holder = composerBuffer("retry-reference");
    const unsubscribe = holder.subscribe(() => {});
    holder.addReference(pending);
    holder.resolveReference(pending,finished);
    const retry = holder.retryReference(finished);
    check("only the visible failed read can be retried once", !!retry && !holder.retryReference(finished));
    holder.setReferences([]);
    holder.resolveReference(retry!, restoredReferences[0]!);
    check("completion after dismissal cannot reinsert the chip", holder.snapshot().message.references.length === 0);
    check("undo dismissal restores the ready excerpt", holder.restore(false)?.message.references[0] === restoredReferences[0]);
    unsubscribe();
    discardComposerDraft("retry-reference");
  }
  buffer.addReference(pending);
  check("undo pending reference", buffer.restore(false)?.message.references.length === 0);
  release();
  await Promise.resolve();
  buffer.resolveReference(pending, finished);
  const active = composerBuffer(id);
  const unsubscribe = active.subscribe(() => {});
  check("late result updates redo of the same read after a tab switch", active.restore(true)?.message.references[0] === finished);
  active.restore(false);
  const sameId = {...pending};
  active.addReference(sameId);
  active.resolveReference(pending, finished);
  check("a newer read of the same target cannot be resolved by an older one", active.snapshot().message.references[0] === sameId);
  active.restore(false);
  check("undo across tabs restores original dropped file accounting", active.restore(false)?.message.text === "read " + path && active.droppedPaths.has(path));
  const done = active.beginSend(false)!;
  check("no undo while sending", !active.restore(true));
  done(true);
  check("acceptance clears both sides of history", !active.restore(false) && !active.restore(true));
  active.setText("first window");
  active.setText("still open");
  unsubscribe();
  await Promise.resolve();
  writeStoredDraft(id, {text:"changed by pop-out"});
  const remote = composerBuffer(id);
  check("remote edits invalidate paused local history", remote.snapshot().message.text === "changed by pop-out" && !remote.restore(false));
  discardComposerDraft(id);
}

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
