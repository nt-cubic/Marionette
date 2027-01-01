// S10 frontend regression: body-search hits must locate the right transcript
// card through `findSeenEventIndex` (the same locator the image viewer uses).
// The Rust index itself (case folding, CJK substrings, stale-budget, delete
// cleanup) is covered by `cargo test --bin marionette transcript_search`.
import assert from "node:assert/strict";
import { findSeenEventIndex, type SeenImageRef } from "../src/lib/seenImages.ts";
import type { SessionEvent } from "../src/lib/types.ts";

const events: SessionEvent[] = [
  {
    type: "user_message",
    sessionId: "s",
    text: "first ask",
    messageId: "m1",
    createdAt: "2026-11-28T09:00:00Z",
  },
  {
    type: "tool_call",
    sessionId: "s",
    text: "read",
    toolCallId: "t1",
    title: "Read config.toml",
    createdAt: "2026-11-28T09:00:05Z",
  } as SessionEvent,
  {
    type: "assistant_message",
    sessionId: "s",
    text: "reply one",
    messageId: "m2",
    createdAt: "2026-11-28T09:00:10Z",
  } as SessionEvent,
  {
    type: "thought",
    sessionId: "s",
    text: "thinking",
    createdAt: "2026-11-28T09:00:15Z",
  } as SessionEvent,
  // A second user_message with the SAME createdAt as the first: the backward
  // scan must prefer the latest occurrence.
  {
    type: "user_message",
    sessionId: "s",
    text: "second ask",
    createdAt: "2026-11-28T09:00:00Z",
  } as SessionEvent,
];

const idx = (kind: string) => events.findIndex((e) => e.type === kind);

// user_message by messageId and by bare createdAt (latest wins).
assert.equal(
  findSeenEventIndex(events, { type: "user_message", messageId: "m1", createdAt: "2026-11-28T09:00:00Z" }),
  idx("user_message") === events.length ? -1 : 4 - (4 - idx("user_message")),
);
assert.equal(
  findSeenEventIndex(events, { type: "user_message", messageId: "m1", createdAt: "x" }),
  0,
  "messageId match wins over createdAt",
);
assert.equal(
  findSeenEventIndex(events, { type: "user_message", createdAt: "2026-11-28T09:00:00Z" }),
  4,
  "backward scan keeps the latest createdAt match",
);

// tool_call by toolCallId, then by createdAt fallback.
assert.equal(
  findSeenEventIndex(events, { type: "tool_call", toolCallId: "t1", createdAt: "x" }),
  1,
);
assert.equal(
  findSeenEventIndex(events, { type: "tool_call", createdAt: "2026-11-28T09:00:05Z" }),
  1,
);

// Body kinds added for S10.
assert.equal(
  findSeenEventIndex(events, {
    type: "assistant_message",
    messageId: "m2",
    createdAt: "2026-11-28T09:00:10Z",
  } as SeenImageRef),
  2,
);
assert.equal(
  findSeenEventIndex(events, { type: "thought", createdAt: "2026-11-28T09:00:15Z" } as SeenImageRef),
  3,
);
assert.equal(
  findSeenEventIndex(events, {
    type: "assistant_message",
    messageId: "nope",
    createdAt: "2026-11-28T09:00:10Z",
  } as SeenImageRef),
  -1,
  "a wrong messageId must not silently fall back to createdAt",
);

// Hits of one kind never locate a different kind.
assert.equal(
  findSeenEventIndex(events, { type: "thought", createdAt: "2026-11-28T09:00:10Z" } as SeenImageRef),
  -1,
);

const { searchBatches, matchSpans } = await import("../src/lib/transcriptSearch");
const candidates = Array.from({length: 93}, (_, i) => ({ id: String(i), label: "Title " + i }));
const hit = (sessionId: string) => ({ sessionId, index: 1, snippet: "Hello", kind: "user_message", createdAt: "ts" });
const visited: string[] = [];
const progress: number[] = [];
const results = await searchBatches([...candidates, candidates[0]!], 12, async group => {
  const checked = group.slice(0, 2);
  visited.push(...checked.map(s => s.id));
  return { hits: checked.filter(s => s.id === "92").map(s => hit(s.id)), consumed: checked.length, failed: 0 };
}, { signal: new AbortController().signal, progress: p => progress.push(p.checked) });
assert.deepEqual(visited, candidates.map(s => s.id));
assert.deepEqual(results, [hit("92")]);
assert.deepEqual(progress.slice(-2), [90, 92]);

const ctrl = new AbortController();
let calls = 0;
const stopped = await searchBatches(candidates, 12, async group => {
  calls++;
  if (calls === 2) ctrl.abort();
  return { hits: [hit(group[0]!.id)], consumed: 2, failed: 0 };
}, { signal: ctrl.signal, progress() {} });
assert.equal(calls, 2);
assert.deepEqual(stopped, [hit("0")]);
let partial = "";
await assert.rejects(searchBatches(candidates.slice(0,2), 12, async () => ({
  hits: [hit("ok")], consumed: 2, failed: 1,
}), { signal: new AbortController().signal, progress: p => partial = p.hits[0]!.sessionId }));
assert.equal(partial, "ok");
await assert.rejects(searchBatches(candidates, 12, async () => ({ hits: [], consumed: 0, failed: 0 })));
assert.deepEqual(matchSpans("İß🔥TEST文本 test", "test"), [[4,8],[11,15]]);
assert.deepEqual(matchSpans("İ你i", "i"), [[0,1],[2,3]]);
console.log("verify-transcript-search: locate, cursor, cancellation, partial results and Unicode passed");
