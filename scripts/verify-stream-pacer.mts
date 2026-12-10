/**
 * Stream pacer (`src/lib/streamPacer.ts`): on a manual clock, the four arrival
 * cadences of the feel bench, and the rules the cut must keep.
 *
 * Run: npx tsx scripts/verify-stream-pacer.mts
 */
import assert from "node:assert/strict";
import { growthAt, stepGrowth } from "../src/lib/growthSpring.ts";
import {
  DRAIN_MS,
  STALL_SNAP_MS,
  createStreamPacer,
  snapStreamSlice,
  stepStreamPacer,
  type StreamPacer,
} from "../src/lib/streamPacer.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const FRAME_MS = 1000 / 60;

type Schedule = {
  label: string;
  text: string;
  cadence: Array<[burst: number, interval: number]>;
  chunk: number;
  /** Text changes on screen at least this often while it arrives. */
  minHz: number;
  /** The largest step that still reads as flowing, characters per frame. */
  maxStep: number;
  /** Arrived minus shown never exceeds this: the delay does not grow. */
  maxLag: number;
  /** The longest the text may stand still while more is arriving. */
  maxGapMs: number;
};

/** Prose with blank lines every few chunks, like a real reply. */
function reply(chars: number): string {
  const sentence = "这一段文字按固定节奏到达，用来检查放出的步进是否均匀。The quick brown fox jumps over the lazy dog. ";
  let out = "";
  let n = 0;
  while (out.length < chars) {
    out += n % 6 === 5 ? `${sentence.trim()}\n\n` : sentence;
    n += 1;
  }
  return out.slice(0, chars);
}

/**
 * The four arrival cadences of the feel bench, with what flowing text looks
 * like on each: most frames show new text, no step is a jump, and the text
 * held back never grows past what one arrival adds.
 */
const SCHEDULES: Schedule[] = [
  { label: "100ms batches", text: reply(4800), cadence: [[1, 100]], chunk: 60, minHz: 40, maxStep: 56, maxLag: 110, maxGapMs: 40 },
  { label: "32ms chunks", text: reply(4800), cadence: [[1, 32]], chunk: 20, minHz: 40, maxStep: 56, maxLag: 60, maxGapMs: 40 },
  { label: "300ms batches", text: reply(4800), cadence: [[1, 300]], chunk: 180, minHz: 40, maxStep: 56, maxLag: 200, maxGapMs: 40 },
  // A burst is spread over its frames instead of landing in one; the pause
  // after it stays a pause — the pacer does not delay text to fill it.
  {
    label: "token bursts",
    text: reply(4800),
    cadence: [
      [12, 8],
      [0, 350],
    ],
    chunk: 20,
    minHz: 20,
    maxStep: 56,
    maxLag: 280,
    maxGapMs: 360,
  },
];

/** Times (ms) at which the text has grown, and to what length. */
function arrivals(schedule: Schedule): Array<{ at: number; length: number }> {
  const out: Array<{ at: number; length: number }> = [{ at: 0, length: 0 }];
  let at = 0;
  let length = 0;
  let burst = 0;
  let phase = 0;
  while (length < schedule.text.length) {
    const [count, interval] = schedule.cadence[phase]!;
    if (count === 0) {
      at += interval;
      phase = (phase + 1) % schedule.cadence.length;
      continue;
    }
    at += interval;
    length = Math.min(schedule.text.length, length + schedule.chunk);
    out.push({ at, length });
    burst += 1;
    if (burst >= count) {
      burst = 0;
      phase = (phase + 1) % schedule.cadence.length;
    }
  }
  return out;
}

type Run = {
  frames: number;
  /** Frames of the streaming turn on which the shown text grew. */
  updates: number;
  updateGaps: number[];
  steps: number[];
  /** arrived minus shown, per frame while text was arriving. */
  lag: number[];
  shown: number[];
  streamMs: number;
  drainMs: number;
  /** The streaming turn's length: the last arrival. */
  turnMs: number;
};

function run(schedule: Schedule, frameMs = FRAME_MS, stopAt?: (t: number) => boolean): Run {
  const events = arrivals(schedule);
  const turnEnds = events[events.length - 1]!.at;
  const total = schedule.text.length;
  let pacer = createStreamPacer("", true, 0, false);
  const result: Run = { frames: 0, updates: 0, updateGaps: [], steps: [], lag: [], shown: [], streamMs: 0, drainMs: 0, turnMs: turnEnds };
  let lastUpdate = -1;
  let lastShown = 0;
  let arrivedAt = 0;
  for (let t = 0; t <= turnEnds + 1500; t += frameMs) {
    if (stopAt?.(t)) break;
    while (arrivedAt + 1 < events.length && events[arrivedAt + 1]!.at <= t) arrivedAt += 1;
    const text = schedule.text.slice(0, events[arrivedAt]!.length);
    const live = t < turnEnds;
    const step = stepStreamPacer(pacer, { text, live, now: t, dt: frameMs / 1000, instant: false });
    result.frames += 1;
    assert.ok(pacer.shownLength <= text.length, `${schedule.label}: showed text that had not arrived at ${t}ms`);
    assert.ok(pacer.shownLength >= lastShown, `${schedule.label}: shown text went backwards at ${t}ms`);
    // Only the streaming turn counts: how the held-back tail drains at the
    // end is its own check below.
    if (live && step.shown !== null) {
      result.updates += 1;
      result.steps.push(pacer.shownLength - lastShown);
      if (lastUpdate >= 0) result.updateGaps.push(t - lastUpdate);
      lastUpdate = t;
    }
    if (step.shown !== null) lastShown = pacer.shownLength;
    if (live && text.length > 0) result.lag.push(text.length - pacer.shownLength);
    result.shown.push(pacer.shownLength);
    if (live && pacer.shownLength > 0 && result.streamMs === 0) result.streamMs = t;
    if (!live && pacer.shownLength < total && result.drainMs === 0) result.drainMs = t;
  }
  assert.equal(pacer.shownLength, total, `${schedule.label}: the reply never finished`);
  return result;
}

const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(q * values.length) - 1)] ?? 0;
const perSecond = (result: Run) => Math.round((result.updates / (result.turnMs / 1000)) * 10) / 10;

console.log("on a 60Hz clock, text flows instead of jumping:");

for (const schedule of SCHEDULES) {
  check(schedule.label, () => {
    const result = run(schedule);
    const unpaced = arrivals(schedule).length - 1;
    const hz = perSecond(result);
    console.log(
      `        ${result.updates} updates in ${unpaced} arrivals — ${hz}/s, step p50 ${quantile(result.steps, 0.5)} max ${Math.max(...result.steps)}, gap p95 ${quantile(result.updateGaps, 0.95)} max ${Math.max(...result.updateGaps)}ms, lag p50 ${quantile(result.lag, 0.5)} max ${Math.max(...result.lag)}`,
    );
    // Flow: most frames while text is arriving show new text.
    assert.ok(hz >= schedule.minHz, `${schedule.label}: ${hz} updates/s is not a flow`);
    assert.ok(Math.max(...result.steps) <= schedule.maxStep, `${schedule.label}: a ${Math.max(...result.steps)}-character step is a jump`);
    assert.ok(Math.max(...result.updateGaps) <= schedule.maxGapMs, `${schedule.label}: the text stood still for ${Math.max(...result.updateGaps)}ms`);
    // The backlog stays within what one arrival adds — never a growing delay.
    assert.ok(Math.max(...result.lag) <= schedule.maxLag, `${schedule.label}: fell ${Math.max(...result.lag)} characters behind`);
  });
}

console.log("\nthe end of a turn, a stall, and the cases with nothing to pace:");

check("text held back when the turn ends drains within DRAIN_MS, not in one jump", () => {
  const schedule = SCHEDULES[2]!;
  const events = arrivals(schedule);
  const total = schedule.text.length;
  const pacer = createStreamPacer("", true, 0, false);
  let arrived = 0;
  let endedAt = -1;
  let frames = 0;
  for (let t = 0; t <= events[events.length - 1]!.at + 1000; t += FRAME_MS) {
    while (arrived + 1 < events.length && events[arrived + 1]!.at <= t) arrived += 1;
    const live = events[arrived]!.length < total;
    stepStreamPacer(pacer, {
      text: schedule.text.slice(0, events[arrived]!.length),
      live,
      now: t,
      dt: FRAME_MS / 1000,
      instant: false,
    });
    if (!live && endedAt < 0) endedAt = t;
    if (endedAt < 0) continue;
    frames += 1;
    if (pacer.shownLength === total) break;
  }
  assert.equal(pacer.shownLength, total, "the reply never finished");
  assert.ok(frames > 1, "the held-back text jumped on screen in one frame");
  assert.ok(frames <= Math.ceil(DRAIN_MS / FRAME_MS) + 1, `${frames} frames to drain: longer than DRAIN_MS`);
  console.log(`        drained in ${frames} frames`);
});

check("a turn that ends with lines buffered drains them on the line beat", () => {
  const text = reply(800);
  const pacer = createStreamPacer("", true, 0, false);
  stepStreamPacer(pacer, {
    text: text.slice(0, 240),
    live: true,
    now: 16,
    dt: 0.5,
    instant: false,
    lineChars: 40,
  });
  const releases: number[] = [];
  let t = 16;
  for (let frame = 0; frame < 320; frame += 1) {
    t += FRAME_MS;
    const before = pacer.shownLength;
    stepStreamPacer(pacer, { text, live: false, now: t, dt: FRAME_MS / 1000, instant: false, lineChars: 40 });
    if (pacer.shownLength > before) releases.push(t);
    if (pacer.shownLength >= text.length) break;
  }
  assert.equal(pacer.shownLength, text.length, "the reply never finished");
  assert.ok(releases.length >= 4, `only ${releases.length} line releases`);
  const gaps = releases.slice(1).map((at, i) => at - releases[i]!);
  // The last partial line drains linearly, so its beat may be shorter.
  assert.ok(gaps.slice(0, -1).every((gap) => gap >= 140 && gap <= 220), `beats were ${gaps.join(", ")}ms apart`);
});

check("no frames for longer than STALL_SNAP_MS: the held-back text snaps", () => {
  const text = reply(1200);
  let pacer = createStreamPacer("", true, 0, false);
  stepStreamPacer(pacer, { text: text.slice(0, 600), live: true, now: 100, dt: 0.5, instant: false });
  assert.ok(pacer.shownLength < 600, "the pacer was not holding anything back");
  const after = stepStreamPacer(pacer, { text: text.slice(0, 900), live: true, now: 100 + STALL_SNAP_MS + 60, dt: 0.016, instant: false });
  assert.equal(pacer.shownLength, 900);
  assert.equal(after.pending, false);
});

check("instant shows everything at once", () => {
  let pacer = createStreamPacer("", true, 0, false);
  const step = stepStreamPacer(pacer, { text: reply(900), live: true, now: 16, dt: 0.016, instant: true });
  assert.equal(step.shown?.length, 900);
  assert.equal(step.pending, false);
});

check("a catch-up burst lands about one line per frame, not a screenful", () => {
  const text = reply(2000);
  const pacer = createStreamPacer("", true, 0, false);
  stepStreamPacer(pacer, { text, live: true, now: 16, dt: 0.5, instant: false });
  assert.ok(pacer.shownLength > 0 && pacer.shownLength <= 56, `first frame released ${pacer.shownLength}`);
  for (let frame = 1; frame <= 30; frame += 1) {
    const before = pacer.shownLength;
    stepStreamPacer(pacer, { text, live: true, now: 16 + frame * FRAME_MS, dt: FRAME_MS / 1000, instant: false });
    assert.ok(pacer.shownLength - before <= 56, `frame ${frame} released ${pacer.shownLength - before}`);
  }
});

check("a measured line width lands whole lines on a beat", () => {
  const text = reply(1600);
  const pacer = createStreamPacer("", true, 0, false);
  // Prime a backlog.
  stepStreamPacer(pacer, {
    text: text.slice(0, 300),
    live: true,
    now: 16,
    dt: 0.5,
    instant: false,
    lineChars: 40,
  });
  const releases: { at: number; step: number }[] = [];
  let t = 16;
  let arrived = 300;
  for (let frame = 0; frame < 60; frame += 1) {
    t += FRAME_MS;
    arrived = Math.min(text.length, arrived + 10);
    const before = pacer.shownLength;
    stepStreamPacer(pacer, {
      text: text.slice(0, arrived),
      live: true,
      now: t,
      dt: FRAME_MS / 1000,
      instant: false,
      lineChars: 40,
    });
    if (pacer.shownLength > before) releases.push({ at: t, step: pacer.shownLength - before });
  }
  assert.ok(releases.length >= 4, `only ${releases.length} line releases`);
  // Each beat is one measured line (the cut may back off inside a word).
  assert.ok(releases.every((r) => r.step <= 40), `a ${Math.max(...releases.map((r) => r.step))}-char step is more than a line`);
  const gaps = releases.slice(1).map((r, i) => r.at - releases[i]!.at);
  assert.ok(gaps.every((gap) => gap >= 140 && gap <= 220), `beats were ${gaps.join(", ")}ms apart`);
});

check("a reply that is replaced, not continued, is shown as it is", () => {
  let pacer = createStreamPacer("", true, 0, false);
  stepStreamPacer(pacer, { text: reply(600), live: true, now: 16, dt: 0.5, instant: false });
  const step = stepStreamPacer(pacer, { text: "something else entirely", live: true, now: 33, dt: 0.016, instant: false });
  assert.equal(step.shown, "something else entirely");
});

check("a new reply opens on its first word, not empty", () => {
  // The marker alone is not a word: the card opens with the heading's text.
  assert.equal(createStreamPacer("## 结论\n\n这是一段", true, 0, false).shownLength, "## 结论".length);
  assert.equal(createStreamPacer("- 先看这里\n\n正文", true, 0, false).shownLength, "- 先看这里".length);
  assert.equal(createStreamPacer("好的，我来看一下", true, 0, false).shownLength, "好的，我来看一下".length);
  assert.equal(createStreamPacer("The plan is", true, 0, false).shownLength, "The".length);
  // Nothing but a marker so far: nothing worth opening the card with.
  assert.equal(createStreamPacer("## ", true, 0, false).shownLength, 0);
});

check("a short reply that has all arrived is not paced at all", () => {
  const pacer = createStreamPacer("好", true, 0, false);
  assert.equal(pacer.shownLength, 1);
});

console.log("\nthe growing row's height rides the growth spring (lib/growthSpring.ts):");

const FRAME = 1 / 60;

check("a growing row reaches its target without overshoot and without a jump", () => {
  const state = growthAt(180);
  let maxStep = 0;
  let previous = state.height;
  let frames = 0;
  while (stepGrowth(state, 399, FRAME) && frames < 600) {
    maxStep = Math.max(maxStep, state.height - previous);
    previous = state.height;
    frames += 1;
  }
  assert.equal(state.height, 399);
  // A 219pt growth never takes more than about half a line in one frame.
  assert.ok(maxStep <= 13, `one frame moved ${maxStep.toFixed(1)}px`);
  assert.ok(frames >= 6 && frames <= 45, `settled in ${frames} frames`);
});

check("a wrapped line slides down: no single frame takes the whole line", () => {
  const state = growthAt(200);
  const before = state.height;
  stepGrowth(state, 221, FRAME);
  assert.ok(state.height - before < 21, "the first frame already swallowed the line");
  let frames = 1;
  while (stepGrowth(state, 221, FRAME) && frames < 120) frames += 1;
  assert.equal(state.height, 221);
  assert.ok(frames >= 6, `the line settled in ${frames} frames`);
});

check("the height comes back down when the row shrinks (a fold closes)", () => {
  const state = growthAt(300);
  let frames = 0;
  let previous = state.height;
  let maxStep = 0;
  while (stepGrowth(state, 100, FRAME) && frames < 600) {
    maxStep = Math.max(maxStep, previous - state.height);
    previous = state.height;
    frames += 1;
  }
  assert.equal(state.height, 100);
  assert.ok(maxStep <= 13, `one frame dropped ${maxStep.toFixed(1)}px`);
});

check("a paused stream leaves the height at rest", () => {
  const state = growthAt(240);
  assert.equal(stepGrowth(state, 240, FRAME), false);
  assert.equal(state.height, 240);
  assert.equal(state.velocity, 0);
});

console.log("\nthe cut lands where it reads as finished:");

check("word boundary", () => {
  assert.equal(snapStreamSlice("hello wonderful world", 14), "hello ");
  assert.equal(snapStreamSlice("hello wonderful world", 21), "hello wonderful world");
  assert.equal(snapStreamSlice("中文字符可以在任意处断开", 6), "中文字符可以");
});

check("never inside a surrogate pair", () => {
  const text = "a👍b";
  // A cut that lands on the low half backs up to before the pair.
  assert.equal(snapStreamSlice(text, 2), "a");
  assert.equal(snapStreamSlice(text, 3), "a👍");
  assert.equal(snapStreamSlice("👍👍", 3), "👍");
});

check("a bare block marker stays off screen until its block has text", () => {
  assert.equal(snapStreamSlice("para\n\n## Ti", 11), "para\n\n## Ti");
  assert.equal(snapStreamSlice("para\n\n##", 9), "para");
  assert.equal(snapStreamSlice("para\n\n```", 10), "para");
  assert.equal(snapStreamSlice("para\n\n1. ", 10), "para");
  assert.equal(snapStreamSlice("para\n\n- ", 9), "para");
  assert.equal(snapStreamSlice("##", 2), "");
});

check("a table row appears once its line is done, row by row", () => {
  const text = "intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n";
  const cut = snapStreamSlice(text, text.length - 2);
  assert.equal(cut, "intro\n\n| a | b |\n|---|---|\n| 1 | 2 |");
  // A row right after prose is held back: it may not be a table yet.
  assert.equal(snapStreamSlice("intro\n| a |", 12), "intro");
  // The delimiter row settles it: from here on every row is shown as it ends.
  assert.equal(snapStreamSlice("intro\n| a |\n|---|", 18), "intro\n| a |\n|---|");
  assert.equal(snapStreamSlice("| a |\n|---|\n| 1 | 2 |", 15), "| a |\n|---|");
  // At the very end of what has arrived, the open row is the live edge.
  assert.equal(snapStreamSlice("| a |\n|---|\n| 1", 15), "| a |\n|---|\n| 1");
});

check("dense scripts cut per character; English words wait for their end", () => {
  assert.equal(snapStreamSlice("我们可以改变它", 4), "我们可以");
  assert.equal(snapStreamSlice("中文，然后继续", 3), "中文，");
  // English: a cut inside a word backs off to the word's start.
  assert.equal(snapStreamSlice("hello wonderful world", 14), "hello ");
  assert.equal(snapStreamSlice("hello wonderful world", 20), "hello wonderful ");
  assert.equal(snapStreamSlice("hello wonderful world", 21), "hello wonderful world");
});

check("the cut never goes below what is already shown", () => {
  assert.equal(snapStreamSlice("abc def", 2, 5), "abc d");
});

console.log(`\n[verify-stream-pacer] ${passed} checks passed.`);
