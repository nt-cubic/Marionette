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
  foldAnchorScrollTop,
  isOwnScrollEvent,
  readerMovedUpUnreported,
  isNearTranscriptBottom,
  followAtRest,
  readTranscriptScrollSnap,
  rememberTranscriptScrollSnap,
  resetTranscriptScrollSnaps,
  resolveScrollAnchorTop,
  stepFollow,
  stepBottomGlide,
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
  shiftVirtualSizes,
} from "../src/lib/virtualSizeCache.ts";
import { countPrependedRows } from "../src/lib/useHistoryOrigin.ts";
import { isSelectionDrag } from "../src/lib/selectionGesture.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

check("prepended height estimates follow the same rows without mutating a committed viewport", () => {
  const old = new Map([[0, 96], [4, 327.5]]);
  assert.equal(shiftVirtualSizes(old, 0), old);
  const shifted = shiftVirtualSizes(old, 132);
  assert.deepEqual([...shifted], [[132, 96], [136, 327.5]]);
  shifted.set(132, 202);
  assert.deepEqual([...old], [[0, 96], [4, 327.5]]);
});

check("paging counts visible rows, including a tool run split across pages", () => {
  const rows = [
    { kind: "row", index: 0 },
    { kind: "activity", items: [{ index: 1 }, { index: 2 }, { index: 3 }] },
    { kind: "delivery" },
    { kind: "row", index: 4 },
  ] as const;
  assert.equal(countPrependedRows(rows, 0), 0);
  assert.equal(countPrependedRows(rows, 3), 1);
  assert.equal(countPrependedRows(rows, 4), 3);
});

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

check("a jump lands on rounded scroll offsets and follows late measurements", () => {
  for (const scale of [1, 1.25, 1.5, 2]) {
    for (const hz of [60, 120, 165, 240]) {
      let at = 54_555, last = at, velocity = 0, target = 55_801;
      let landed = false;
      for (let i = 0; i < hz; i++) {
        const correction = i === 5 ? 112 : 0;
        target += correction + (i === 9 ? 370 : 0);
        const next = stepBottomGlide(at, velocity, last, last + correction, target, 1 / hz);
        assert(next.at >= at && next.at <= target);
        at = next.at;
        last = Math.round(at * scale) / scale;
        velocity = next.velocity;
        if (next.landed) {
          landed = true;
          assert.equal(at, target);
          break;
        }
      }
      assert(landed, "stuck at " + (target - last) + "px for scale " + scale + " and " + hz + "Hz");
    }
  }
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
function followRun(beatMs: number, seconds: number, card = 0) {
  const clientHeight = 650;
  let state: FollowState = { at: 1000, velocity: 0, emptyFor: 0 };
  let text = 1650;
  let next = 300;
  let turn = 0;
  let room = 0;
  let hidden = 0;
  let backwards = 0;
  const speeds: number[] = [];
  for (let ms = 0; ms < seconds * 1000; ms += 1000 / 60) {
    if (ms > next) {
      text += 22;
      turn += 1;
      next = ms + beatMs * [0.7, 1.4, 1, 0.8, 1.3][turn % 5]!;
    }
    const natural = text + (ms % 6000 > 4500 ? card : 0);
    const before = state.at;
    state = stepFollow(state, { natural, clientHeight, dt: 1 / 60 });
    if (state.at < before) backwards += 1;
    room = Math.max(room, state.at + clientHeight - natural);
    hidden = Math.max(hidden, natural - clientHeight - state.at);
    if (ms > 1500) speeds.push(state.velocity);
  }
  return { state, text, room, hidden, backwards, speeds };
}

check("the last line always sits on the composer: no room under it, and streaming never stops and starts", () => {
  for (const beat of [60, 120, 250]) {
    const run = followRun(beat, 20);
    assert.ok(run.room <= 0.5, `beat ${beat}: ${run.room}px of empty room`);
    assert.equal(run.backwards, 0);
    assert.ok(run.hidden < Math.max(45, (22 / beat) * 1000 * 0.4), `beat ${beat}: ${run.hidden}px behind`);
    assert.ok(Math.min(...run.speeds) > 0, `beat ${beat}: stalled between lines`);
  }
});

check("a card is one eased move that ends, not a creep", () => {
  const clientHeight = 650;
  let state: FollowState = { at: 1000, velocity: 0, emptyFor: 0 };
  let moving = 0;
  let creeping = 0;
  for (let i = 0; i < 600; i += 1) {
    const before = state.at;
    state = stepFollow(state, { natural: 1820, clientHeight, dt: 1 / 60 });
    if (state.at !== before) moving += 1 / 60;
    if (state.velocity > 0 && state.velocity < 5) creeping += 1;
  }
  assert.equal(state.at, 1170);
  assert.ok(moving < 1.3, `${moving}s`);
  assert.ok(creeping <= 4, `${creeping} slow frames`);
  assert.ok(followAtRest(state, 1820, clientHeight));
});

check("a card that folds: hold a moment, then back to the end; a short dialog stays at the top", () => {
  const clientHeight = 650;
  let state: FollowState = { at: 1000, velocity: 0, emptyFor: 0 };
  const step = () => (state = stepFollow(state, { natural: 1550, clientHeight, dt: 1 / 60 }));
  for (let i = 0; i < 12; i += 1) step();
  assert.equal(state.at, 1000, "waits for the next lines first");
  for (let i = 0; i < 90; i += 1) step();
  assert.equal(state.at, 900);
  // Lines that refill the gap at once: the view never goes back.
  const refilled = followRun(60, 20, 40);
  assert.equal(refilled.backwards, 0);
  let short: FollowState = { at: 0, velocity: 0, emptyFor: 0 };
  for (let i = 0; i < 60; i += 1) short = stepFollow(short, { natural: 300, clientHeight, dt: 1 / 60 });
  assert.equal(short.at, 0);
});

check("an activity fold keeps its summary on the same viewport line", () => {
  assert.equal(foldAnchorScrollTop(400, 32), 432);
  assert.equal(foldAnchorScrollTop(400, 0), 400);
  assert.equal(foldAnchorScrollTop(12, -40), 0);
});

check("a chunk landing before the reader's scroll event does not pin them back", () => {
  const list = { scrollTop: 8580, scrollHeight: 9600, clientHeight: 600 };
  assert.equal(readerMovedUpUnreported(list, 9000), true, "dragged up 420px, event still to come");
  assert.equal(readerMovedUpUnreported({ ...list, scrollTop: 9000 }, 9000), false, "content grew below the pin");
  assert.equal(readerMovedUpUnreported({ ...list, scrollTop: 8700, scrollHeight: 9300 }, 9000), false, "content shrank");
  assert.equal(readerMovedUpUnreported({ ...list, scrollTop: 0 }, 9000), false, "shown again after being hidden");
});

console.log(`\n${passed} checks passed`);
