/**
 * Transcript tab-scroll restore smoke.
 *
 * Run: npx tsx scripts/verify-transcript-scroll.mts
 */
import assert from "node:assert/strict";
import {
  applyScrollSnap,
  applyTranscriptStickOnScroll,
  applyTranscriptStickOnWheelUp,
  captureScrollAnchor,
  captureScrollSnap,
  distanceFromTranscriptBottom,
  isOwnScrollEvent,
  readerMovedUpUnreported,
  isNearTranscriptBottom,
  followAtRest,
  followReserve,
  readTranscriptScrollSnap,
  rememberTranscriptScrollSnap,
  resetTranscriptScrollSnaps,
  resolveScrollAnchorTop,
  stepFollow,
  type FollowState,
  TRANSCRIPT_NEAR_BOTTOM_PX,
  TRANSCRIPT_RESTICK_PX,
} from "../src/lib/transcriptScroll.ts";
import {
  computeVirtualWindow,
  compensateScrollForSizeChange,
  createRebuildTracker,
  virtualItemSpan,
} from "../src/lib/useVirtualWindow.ts";
import {
  parseSizeStore,
  resetVirtualSizeCache,
  serializeSizeStore,
  sizeMapForKey,
} from "../src/lib/virtualSizeCache.ts";
import { isSelectionDrag } from "../src/lib/selectionGesture.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

check("near-bottom uses the chat slack", () => {
  assert.equal(TRANSCRIPT_NEAR_BOTTOM_PX, 80);
  assert.equal(
    isNearTranscriptBottom({ scrollTop: 920, scrollHeight: 1000, clientHeight: 100 }),
    true,
  );
  assert.equal(
    isNearTranscriptBottom({ scrollTop: 100, scrollHeight: 1000, clientHeight: 100 }),
    false,
  );
});

check("capture marks tail vs history", () => {
  const tail = captureScrollSnap({
    scrollTop: 900,
    scrollHeight: 1000,
    clientHeight: 100,
  });
  assert.equal(tail.stickToBottom, true);
  assert.equal(tail.scrollTop, 900);

  const history = captureScrollSnap({
    scrollTop: 40,
    scrollHeight: 4000,
    clientHeight: 800,
  });
  assert.equal(history.stickToBottom, false);
  assert.equal(history.scrollTop, 40);
});

check("missing snap pins to live end (first visit)", () => {
  const el = { scrollTop: 0, scrollHeight: 2400 };
  assert.equal(applyScrollSnap(el, undefined), "bottom");
  assert.equal(el.scrollTop, 2400);
});

check("tail snap re-pins even if estimates grew", () => {
  const el = { scrollTop: 480, scrollHeight: 8000 };
  const mode = applyScrollSnap(el, { stickToBottom: true, scrollTop: 480 });
  assert.equal(mode, "bottom");
  assert.equal(el.scrollTop, 8000);
});

check("history snap restores the pixel offset", () => {
  const el = { scrollTop: 0, scrollHeight: 8000 };
  const mode = applyScrollSnap(el, { stickToBottom: false, scrollTop: 1200 });
  assert.equal(mode, "offset");
  assert.equal(el.scrollTop, 1200);
});

check("anchor restores the visible card instead of a stale pixel offset", () => {
  const anchor = captureScrollAnchor(
    [
      { index: 0, key: "u-a", top: 0 },
      { index: 1, key: "u-b", top: 320 },
      { index: 2, key: "u-c", top: 900 },
    ],
    360,
  );
  assert.deepEqual(anchor, { index: 1, key: "u-b", offset: 40 });
  assert.equal(resolveScrollAnchorTop(anchor, () => 640), 680);
  const el = { scrollTop: 0, scrollHeight: 8_000 };
  assert.equal(applyScrollSnap(el, { stickToBottom: false, scrollTop: 1200 }, 680), "offset");
  assert.equal(el.scrollTop, 680);
});

check("session scroll snapshots survive SessionView unmounts", () => {
  resetTranscriptScrollSnaps();
  rememberTranscriptScrollSnap("session-illustrated", {
    stickToBottom: false,
    scrollTop: 1440,
    anchor: { index: 7, key: "u-figure", offset: 36 },
  });
  assert.deepEqual(readTranscriptScrollSnap("session-illustrated"), {
    stickToBottom: false,
    scrollTop: 1440,
    anchor: { index: 7, key: "u-figure", offset: 36 },
  });
  resetTranscriptScrollSnaps();
});

check("wheel-up unsticks even inside the slack zone", () => {
  const stuck = { stickToBottom: true, released: false };
  const afterWheel = applyTranscriptStickOnWheelUp(stuck, -50);
  assert.equal(afterWheel.stickToBottom, false);
  assert.equal(afterWheel.released, true);
  // One mouse notch (~50px) is still inside 80px slack.
  const afterScroll = applyTranscriptStickOnScroll(afterWheel, 50, false);
  assert.equal(afterScroll.stickToBottom, false);
  assert.equal(afterScroll.released, true);
});

check("trackpad 1px up does not restick", () => {
  const afterWheel = applyTranscriptStickOnWheelUp(
    { stickToBottom: true, released: false },
    -1,
  );
  const afterScroll = applyTranscriptStickOnScroll(afterWheel, 1, false);
  assert.equal(afterScroll.stickToBottom, false);
  assert.equal(afterScroll.released, true);
  assert.ok(1 < TRANSCRIPT_RESTICK_PX);
});

check("leaving the slack zone re-arms stick for the next visit", () => {
  const released = { stickToBottom: false, released: true };
  const left = applyTranscriptStickOnScroll(released, TRANSCRIPT_NEAR_BOTTOM_PX, false);
  assert.equal(left.released, false);
  assert.equal(left.stickToBottom, false);
  const back = applyTranscriptStickOnScroll(left, 10, true);
  assert.equal(back.stickToBottom, true);
});

check("scroll down to the true end resticks without leaving the zone", () => {
  const released = { stickToBottom: false, released: true };
  const stillInZone = applyTranscriptStickOnScroll(released, 40, false);
  assert.equal(stillInZone.released, true);
  const atEnd = applyTranscriptStickOnScroll(stillInZone, 0, true);
  assert.equal(atEnd.stickToBottom, true);
  assert.equal(atEnd.released, false);
});

check("already stuck stays stuck through 40px layout jitter", () => {
  const stuck = { stickToBottom: true, released: false };
  const jitter = applyTranscriptStickOnScroll(stuck, 40, false);
  assert.equal(jitter.stickToBottom, true);
  assert.equal(jitter.released, false);
});

check("explicit jump-to-bottom owns the camera while the virtual tail grows", () => {
  const next = applyTranscriptStickOnScroll(
    { stickToBottom: true, released: false },
    700,
    false,
    true,
  );
  assert.equal(next.stickToBottom, true);
  assert.equal(next.released, false);
});

check("snap persists the live stick flag, not the 80px guess", () => {
  const el = { scrollTop: 870, scrollHeight: 1000, clientHeight: 100 };
  assert.equal(isNearTranscriptBottom(el), true);
  const snap = captureScrollSnap(el, false);
  assert.equal(snap.stickToBottom, false);
  assert.equal(snap.scrollTop, 870);
});

check("the scroll event of the app's own pin is not the reader leaving", () => {
  // The feel bench, 2026-12-10: a pin written, then the next chunk grew 213px
  // before the pin's scroll event arrived. Read as "213px from the bottom",
  // it unstuck a list that was following; the rest of the reply streamed on
  // below the fold (4,450px of it on a 32ms cadence).
  assert.equal(isOwnScrollEvent(9000, 9000), true);
  assert.equal(isOwnScrollEvent(9000.25, 9000), true);
  assert.equal(isOwnScrollEvent(8800, 9000), false, "a wheel-up after a pin is the reader's");
  // No pin yet, or its event already consumed: the next scroll is judged.
  assert.equal(isOwnScrollEvent(0, -1), false);
  assert.equal(isOwnScrollEvent(9000, -1), false);
  // Left as it was, that event unsticks; the rule itself is unchanged.
  assert.equal(
    applyTranscriptStickOnScroll({ stickToBottom: true, released: false }, 213, false).stickToBottom,
    false,
  );
});

check("rows above the viewport compensate scrollTop when they grow", () => {
  assert.equal(compensateScrollForSizeChange(800, 100, 48, 300), 1052);
  assert.equal(compensateScrollForSizeChange(800, 780, 48, 300), 800);
  assert.equal(compensateScrollForSizeChange(0, 0, 48, 300), 0);
});

check("the compensation judges a row by where it is, not by a stale sum", () => {
  // The feel bench, 2026-12-10: the sums still counted 48 rows at the 48px
  // estimate and placed a streaming reply at 4178 while the reader was
  // scrolled to 8552 — it passed for a row above the viewport, and every
  // growth of it dragged the reader along (3px of scroll per character).
  const scrollTop = 8552;
  assert.equal(compensateScrollForSizeChange(scrollTop, 4178.8, 328.1, 347.3), scrollTop + 19.2);
  assert.equal(compensateScrollForSizeChange(scrollTop, 9190, 328.1, 347.3), scrollTop);
  // A row that really is above the viewport still holds the cards in place.
  assert.equal(compensateScrollForSizeChange(scrollTop, 8000, 183.4, 31.9), scrollTop - 151.5);
});

check("a measured row is never dropped from the prefix sums", () => {
  // The same run: 48 rows were measured in one commit, and the commit's own
  // "all clean" reset ran before the frame that rebuilds — the rebuild then
  // started at the end and the estimates stayed for the rest of the session.
  const tracker = createRebuildTracker();
  assert.equal(tracker.take(3, 3), 3, "nothing measured: only the tail is new");
  for (let index = 0; index < 48; index += 1) tracker.note(index);
  assert.equal(tracker.take(48, 48), 0, "a batch waiting for its frame is rebuilt in full");
  assert.equal(tracker.take(50, 50), 50, "clean again: only rows added since");
  tracker.note(49);
  assert.equal(tracker.take(50, 50), 49);
});

// ── Cold-cache bottom chase (the chronic "can't scroll to the bottom") ──
// Unmeasured tail rows count at the 48px estimate; real cards are hundreds.
// Within TAIL_PREMOUNT_PX of the ESTIMATED end the whole tail must mount so
// one convergence frame measures it and the bottom stops receding.

function windowFor(opts: {
  itemCount: number;
  scrollTop: number;
  viewportH?: number;
  overscan?: number;
  estimate?: number;
  gap?: number;
  measured?: Record<number, number>;
}) {
  const estimate = opts.estimate ?? 48;
  const overscan = opts.overscan ?? 12;
  const gap = opts.gap ?? 6;
  const measured = opts.measured ?? {};
  const offsets: number[] = [0];
  let acc = 0;
  for (let i = 0; i < opts.itemCount; i += 1) {
    acc += virtualItemSpan(measured[i] ?? estimate, gap, i + 1 < opts.itemCount);
    offsets.push(acc);
  }
  return computeVirtualWindow({
    itemCount: opts.itemCount,
    scrollTop: opts.scrollTop,
    viewportH: opts.viewportH ?? 800,
    overscan,
    offsets,
    totalSize: acc,
  });
}

check("virtual row spans include the flex gap", () => {
  assert.equal(virtualItemSpan(48, 6, true), 54);
  assert.equal(virtualItemSpan(48, 6, false), 48);
  assert.equal(virtualItemSpan(-20, 6, true), 6);
});

check("a plain transcript click is not a selection drag", () => {
  assert.equal(isSelectionDrag(10, 10, 12, 12), false);
  assert.equal(isSelectionDrag(10, 10, 13, 10), true);
});

check("cold tail near the estimated bottom mounts everything at once", () => {
  // 200 rows at the 48px estimate = 9600px estimated total. The user is
  // 1000px from that estimated end: the tail must fully mount so the real
  // heights measure in one frame instead of receding notch by notch.
  const w = windowFor({ itemCount: 200, scrollTop: 7800 });
  assert.equal(w.end, 200);
});

check("mid-list scroll keeps the normal overscan window", () => {
  const w = windowFor({ itemCount: 200, scrollTop: 2000 });
  assert.ok(w.end < 200, `end=${w.end}`);
  assert.ok(w.start >= 0);
});

check("warm cache only extends the last few rows", () => {
  // Accurate sizes: total 78000, user at the real bottom neighbourhood —
  // extension covers just the visible tail, not a 200-row mount.
  const measured: Record<number, number> = {};
  for (let i = 0; i < 200; i += 1) measured[i] = 390;
  const total = 200 * 390;
  const w = windowFor({ itemCount: 200, scrollTop: total - 900, measured });
  assert.ok(w.end > 180 && w.end <= 200, `end=${w.end}`);
  assert.ok(w.start > 150, `start=${w.start}`);
});

check("empty and tiny lists stay trivial", () => {
  assert.deepEqual(windowFor({ itemCount: 0, scrollTop: 0 }), { start: 0, end: 0 });
  const w = windowFor({ itemCount: 5, scrollTop: 0 });
  assert.equal(w.end, 5);
});

check("persisted size store round-trips and caps", () => {
  const store = new Map<string, Map<number, number>>();
  const rows = new Map<number, number>([
    [0, 220.4],
    [1, 180],
    [2, Number.NaN],
    [3, 0],
  ]);
  store.set("s|clean|v", rows);
  const back = parseSizeStore(serializeSizeStore(store));
  const restored = back.get("s|clean|v");
  assert.ok(restored);
  assert.equal(restored.get(0), 220); // rounded
  assert.equal(restored.get(1), 180);
  assert.equal(restored.has(2), false, "NaN dropped");
  assert.equal(restored.has(3), false, "non-positive dropped");

  const junk = parseSizeStore({ broken: "nope", ok: [0, 10, 1, 20], weird: [5] });
  assert.equal(junk.get("ok")?.get(1), 20);
  assert.equal(junk.has("broken"), false);
  assert.equal(junk.has("weird"), false);
});

check("size maps survive a tab-key swap", () => {
  resetVirtualSizeCache();
  const a = sizeMapForKey("session-a|clean|v");
  a.set(0, 220);
  a.set(1, 180);
  const b = sizeMapForKey("session-b|clean|v");
  b.set(0, 48);
  const aAgain = sizeMapForKey("session-a|clean|v");
  assert.equal(aAgain, a);
  assert.equal(aAgain.get(0), 220);
  assert.equal(aAgain.get(1), 180);
  resetVirtualSizeCache();
});

/** Lines of 22px on an uneven beat, with an activity card opening and folding. */
function followRun(beatMs: number, seconds: number) {
  const clientHeight = 650;
  let state: FollowState = { at: 1000, velocity: 0, rate: 0, smoothRate: 0, natural: 1650, last: 1650, mode: "hold", quiet: 0 };
  let text = 1650;
  let next = 300;
  let turn = 0;
  let backwards = 0;
  let hidden = 0;
  let room = 0;
  const speeds: number[] = [];
  for (let ms = 0; ms < seconds * 1000; ms += 1000 / 60) {
    if (ms > next) {
      text += 22;
      turn += 1;
      next = ms + beatMs * [0.7, 1.4, 1, 0.8, 1.3][turn % 5]!;
    }
    const natural = text + (ms % 6000 > 4500 ? 73 : 0);
    const before = state.at;
    state = stepFollow(state, { natural, clientHeight, dt: 1 / 60, streaming: true });
    if (state.at < before) backwards += 1;
    hidden = Math.max(hidden, natural - clientHeight - state.at);
    room = Math.max(room, state.at + clientHeight - natural);
    if (ms > 4000) speeds.push(state.velocity);
  }
  return { state, backwards, hidden, room, speeds, text };
}

check("following moves at one even speed: never back, never in steps, tail always in view", () => {
  for (const beat of [120, 250]) {
    const run = followRun(beat, 30);
    assert.equal(run.backwards, 0);
    assert.ok(run.hidden <= 0, `beat ${beat}: ${run.hidden}px of the tail below the edge`);
    assert.ok(run.room < 650 * 0.65, `beat ${beat}: ${run.room}px empty`);
    const mean = run.speeds.reduce((sum, v) => sum + v, 0) / run.speeds.length;
    let jolt = 0;
    for (let i = 6; i < run.speeds.length; i += 1) jolt = Math.max(jolt, Math.abs(run.speeds[i]! - run.speeds[i - 6]!));
    assert.ok(Math.min(...run.speeds) > mean * 0.15, `beat ${beat}: stalled`);
    assert.ok(jolt < Math.max(30, mean * 0.5), `beat ${beat}: ${jolt}px/s change within 0.1s at ${mean}px/s`);
  }
});

/** Steps down through tool rows: [second, growth in px]. Returns when the view moved, and how fast. */
function followRows(rows: readonly (readonly [number, number])[], seconds: number) {
  const clientHeight = 650;
  let natural = 1650;
  let state: FollowState = { at: 1650 + followReserve(650) - 650, velocity: 0, rate: 0, smoothRate: 0, natural, last: natural, mode: "hold", quiet: 0 };
  let due = 0;
  let moving = 0;
  let slow = 0;
  let hidden = 0;
  let moves = 0;
  for (let i = 0; i < seconds * 60; i += 1) {
    while (due < rows.length && i / 60 >= rows[due]![0]) natural += rows[due++]![1];
    const before = state;
    state = stepFollow(state, { natural, clientHeight, dt: 1 / 60, streaming: true });
    if (state.at > before.at) {
      moving += 1;
      if (before.velocity === 0) moves += 1;
      if (state.velocity < 12) slow += 1;
    }
    hidden = Math.max(hidden, natural - clientHeight - state.at);
  }
  return { state, natural, moving: moving / 60, slow: slow / 60, hidden, moves };
}

check("a new card or tool row does not set the page creeping: locked, one move, locked", () => {
  // One 44px row: there is room for it, nothing moves.
  assert.equal(followRows([[1, 44]], 20).moving, 0);
  // A row every three seconds: the page stands still nearly all the time.
  const rows = followRows(Array.from({ length: 20 }, (_, i) => [1 + i * 3, 30] as const), 62);
  assert.ok(rows.moving < 62 * 0.2, `moving for ${rows.moving}s of 62s`);
  assert.ok(rows.moves <= 6, `${rows.moves} moves`);
  assert.ok(rows.slow < 1, `${rows.slow}s of creeping`);
  assert.ok(rows.hidden <= 0);
  // A tall card: one move, over within 1.5s, and the room is back.
  const card = followRows([[1, 170]], 12);
  assert.equal(card.moves, 1);
  assert.ok(card.moving < 1.5, `the move took ${card.moving}s`);
  assert.ok(Math.abs(card.natural + followReserve(650) - 650 - card.state.at) < 1);
});

check("slow text does not drag the page along: it stands still between moves", () => {
  for (const beat of [700, 1200, 2500]) {
    const run = followRun(beat, 60);
    assert.equal(run.backwards, 0);
    assert.ok(run.hidden <= 0, `beat ${beat}: ${run.hidden}px hidden`);
    const still = run.speeds.filter((v) => v === 0).length / run.speeds.length;
    const creeping = run.speeds.filter((v) => v > 0 && v < 15).length / run.speeds.length;
    assert.ok(still > 0.55, `beat ${beat}: still only ${still}`);
    assert.ok(creeping < 0.03, `beat ${beat}: creeping ${creeping}`);
  }
});

check("when streaming text pauses the page stops, it does not coast on", () => {
  let { state, text } = followRun(250, 12);
  const at = state.at;
  let stopped = -1;
  for (let i = 0; i < 600; i += 1) {
    state = stepFollow(state, { natural: text, clientHeight: 650, dt: 1 / 60, streaming: true });
    if (stopped < 0 && state.velocity === 0) stopped = i / 60;
  }
  assert.ok(stopped >= 0 && stopped < 2.5, `stopped after ${stopped}s`);
  assert.equal(state.velocity, 0);
  assert.ok(state.at - at < 160);
});

check("a conversation that still fits does not move, and a finished turn comes to rest", () => {
  const clientHeight = 650;
  let state: FollowState = { at: 0, velocity: 0, rate: 0, smoothRate: 0, natural: 100, last: 100, mode: "hold", quiet: 0 };
  for (let i = 0; i < 120; i += 1) {
    state = stepFollow(state, { natural: 100 + i * 2, clientHeight, dt: 1 / 60, streaming: true });
  }
  assert.ok(state.natural < clientHeight - followReserve(clientHeight));
  assert.equal(state.at, 0);

  const run = followRun(250, 20);
  let rest = run.state;
  let turns = 0;
  for (let i = 0; i < 120; i += 1) {
    const before = rest;
    rest = stepFollow(rest, { natural: run.text, clientHeight, dt: 1 / 60, streaming: false });
    if (Math.sign(rest.velocity) < 0 && before.velocity >= 0) turns += 1;
  }
  assert.equal(rest.velocity, 0);
  assert.equal(turns, 1, "one move");
  assert.ok(followAtRest(rest, run.text, clientHeight), "the last card sits on the composer, no empty room");
  // A short conversation stays where it is, at the top.
  let short: FollowState = { ...rest, at: 0, natural: 300, last: 300 };
  for (let i = 0; i < 120; i += 1) short = stepFollow(short, { natural: 300, clientHeight, dt: 1 / 60, streaming: false });
  assert.equal(short.at, 0);
  assert.ok(followAtRest(short, 300, clientHeight));
  // A card that lands under the edge afterwards is brought into view.
  for (let i = 0; i < 180; i += 1) {
    rest = stepFollow(rest, { natural: run.text + 500, clientHeight, dt: 1 / 60, streaming: false });
  }
  assert.ok(Math.abs(rest.at + clientHeight - (run.text + 500)) < 1);
});

check("a chunk landing before the reader's scroll event does not pin them back", () => {
  const list = { scrollTop: 8580, scrollHeight: 9600, clientHeight: 600 };
  assert.equal(readerMovedUpUnreported(list, 9000), true, "dragged up 420px, event still to come");
  assert.equal(readerMovedUpUnreported({ ...list, scrollTop: 9000 }, 9000), false, "content grew below the pin");
  assert.equal(readerMovedUpUnreported({ ...list, scrollTop: 8700, scrollHeight: 9300 }, 9000), false, "content shrank");
  assert.equal(readerMovedUpUnreported({ ...list, scrollTop: 0 }, 9000), false, "shown again after being hidden");
});

console.log(`\n${passed} checks passed`);
