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

console.log("verify-transcript-search: all locate checks passed");
