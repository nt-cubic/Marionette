/**
 * P0-2 focused checks: the canonical transcript has exactly one writer, and
 * tee replay flushes before the cursor advances.
 *
 * These are pure-logic tests (no DOM, no Rust). The storage/tee halves are
 * covered by `cargo test --bin marionette` (`cursor_is_monotonic_and_replay_stays_append_only`,
 * `canonical_append_after_load_keeps_prefix_and_adds_only_suffix`).
 */
import {
  planTranscriptPersist,
  replayStartCursor,
} from "../src/app/useSessionRails.ts";
import { persistableEventsForSession } from "../src/lib/transcript.ts";
import { TranscriptPager, type HistoryHead } from "../src/lib/transcriptPaging";
import type { TranscriptPage } from "../src/lib/api";
import {
  teeEventsAfterCursor,
  uncoveredTeeEvents,
  type ChiefTeeEvent,
} from "../src/lib/chiefTee.ts";
import type { SessionEvent } from "../src/lib/types.ts";

let failures = 0;
function check(name: string, condition: boolean, detail = ""): void {
  if (condition) {
    console.log(`ok   ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? ` -- ${detail}` : ""}`);
  }
}

const ev = (id: string): SessionEvent =>
  ({ id, type: "assistant_message", sessionId: "s", text: id }) as unknown as SessionEvent;

// 1. Nothing to write.
check(
  "empty rail plans none",
  planTranscriptPersist([], undefined, { headTruncated: false }).kind === "none",
);

// 2. Reference-identical prefix + growth appends only the suffix (once).
const a = ev("a");
const b = ev("b");
const c = ev("c");
const loaded = [a, b];
const grown = [a, b, c];
const appendPlan = planTranscriptPersist(grown, loaded, { headTruncated: true });
check(
  "prefix-identical growth appends only the new suffix",
  appendPlan.kind === "append" &&
    appendPlan.suffix.length === 1 &&
    appendPlan.suffix[0] === c,
);
check(
  "truncated head does not force ensure-head when the prefix is identical",
  appendPlan.kind !== "ensure-head",
);

// 2b. Piping through persistableEventsForSession must preserve prefix object
//     identity across appends so tail-loaded sessions never fall into ensure-head.
const pLoaded = persistableEventsForSession(loaded, "s");
const pGrown = persistableEventsForSession(grown, "s");
const pAppendPlan = planTranscriptPersist(pGrown, pLoaded, { headTruncated: true });
check(
  "persistableEventsForSession preserves prefix identity for append fast-path",
  pAppendPlan.kind === "append" && pAppendPlan.suffix.length === 1,
);

// 3. A second flush with the same rail is a no-op (exactly once / no dupes).
const afterFirstFlush = planTranscriptPersist(grown, grown, { headTruncated: false });
check("second flush after a durable write plans none", afterFirstFlush.kind === "none");

// 4. A different rail with a truncated head must load the head first.
const different = [b, c];
const differentTruncated = planTranscriptPersist(different, loaded, {
  headTruncated: true,
});
check(
  "different rail + truncated head never rewrites",
  differentTruncated.kind === "ensure-head",
);

// 5. Without a truncated head a different rail is a full rewrite (still via
//    the one writer), never an append of a non-suffix.
const differentFull = planTranscriptPersist(different, loaded, {
  headTruncated: false,
});
check(
  "different rail without truncation rewrites the whole persistable view",
  differentFull.kind === "rewrite" &&
    differentFull.events.length === different.length &&
    differentFull.events[0] === b,
);

// 6. An empty canonical transcript ignores a stale consumed cursor.
check("empty transcript replays from seq 0", replayStartCursor(42, true) === 0);
check("non-empty transcript keeps its cursor", replayStartCursor(42, false) === 42);
check("missing / invalid cursor falls back to 0", replayStartCursor(Number.NaN, false) === 0);

// 7. Repeated opens do not re-apply the same span after a successful flush.
const tee: ChiefTeeEvent[] = [
  { seq: 1, ts: 1000 },
  { seq: 2, ts: 2000 },
];
const firstCursor = replayStartCursor(99, true);
const firstBatch = uncoveredTeeEvents(teeEventsAfterCursor(tee, firstCursor), 0);
check("empty transcript replays the whole raw tee", firstBatch.length === 2);
const consumed = 2; // only after flushSessionTranscript returned true
const secondBatch = uncoveredTeeEvents(teeEventsAfterCursor(tee, consumed), 2000);
check("a reopen after cursor advance replays nothing", secondBatch.length === 0);

// 8. A failed flush must keep the cursor unadvanced, so the next open retries.
const retryBatch = uncoveredTeeEvents(teeEventsAfterCursor(tee, firstCursor), 0);
check("failed flush leaves the same span available for retry", retryBatch.length === 2);

// Only successfully decoded, consecutive pages can advance the prefix.
{
  const id = "history";
  let head: HistoryHead | null = { firstLine: 5, loading: false };
  let errors = 0;
  let stored = ["5"];
  let resolve!: (page: TranscriptPage) => void;
  const requests: string[] = [];
  const pager = new TranscriptPager({
    get: () => head ?? undefined,
    set: (_, value) => { head = value; },
    read: (_, start, count) => {
      requests.push(start + ":" + count);
      return new Promise(ok => { resolve = ok; });
    },
    prepend: (_, events) => { stored = [...events.map(e => e.createdAt), ...stored]; },
    failed: () => { errors++; },
  }, 2);
  const page = (firstLine: number, ...indices: number[]) => ({
    firstLine, totalLines: 6,
    events: indices.map(n => ({ type:"user_message", sessionId:id, createdAt:String(n), text:"event " + n })),
  });
  const one = pager.previous(id), overlapping = pager.previous(id), write = pager.previous(id, true);
  check("overlapping reads share one request", requests.join() === "3:2");
  resolve(page(3,3));
  check("short read prevents a waiting full rewrite", !await one && !await overlapping && !await write);
  check("failed read retains exact origin", head?.firstLine === 5 && !head.loading && stored.join() === "5" && errors === 1);
  const retry = pager.previous(id), full = pager.previous(id, true);
  resolve(page(3,3,4));
  await retry;
  await Promise.resolve();
  check("waiting full read requests only missing prefix", requests.join() === "3:2,3:2,0:3");
  resolve(page(0,0,1,2));
  check("combined load has no gaps or duplicates", await full && !head && stored.join() === "0,1,2,3,4,5");
  head = { firstLine: 2, loading: false };
  const discarded = pager.previous(id);
  head = { firstLine: 5, loading: false };
  resolve(page(0,0,1));
  check("late read cannot enter a reloaded window", !await discarded && head.firstLine === 5 && stored.length === 6);
  const foreign = pager.previous(id);
  const mixed = page(3,3,4);
  mixed.events[0]!.sessionId = "wrong";
  resolve(mixed);
  check("foreign events never replace a valid page", !await foreign && head.firstLine === 5 && stored.length === 6);
  head = { firstLine: 0, loading: false, problem:"unavailable" };
  check("unreadable tail prevents a rewrite even at offset zero", !await pager.previous(id,true));
}

if (failures > 0) {
  console.error(`\nverify-transcript-write-owner: ${failures} failure(s)`);
  process.exitCode = 1;
} else {
  console.log("\nverify-transcript-write-owner: OK");
}
