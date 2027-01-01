/** Offline, deterministic ACP inbox simulations. No Tauri backend or user data. */
import assert from "node:assert/strict";
import { startAcpInbox, type AcpInboxDeps, type AcpInboxTransport, type AcpDeliveryIssue } from "../src/app/acp/acpInbox";
import type { AcpEvent } from "../src/lib/types";

class Clock {
  private nextId = 1;
  now = 0;
  tasks = new Map<number, { fn: () => void; at: number }>();
  setTimeout = (fn: () => void, delay = 0) => { const id = this.nextId++; this.tasks.set(id, { fn, at: this.now + delay }); return id; };
  clearTimeout = (id: number) => { this.tasks.delete(id); };
  runOne() {
    const entry = [...this.tasks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!entry || entry[1].at > this.now + 50) return false;
    this.now = Math.max(this.now, entry[1].at); this.tasks.delete(entry[0]); entry[1].fn(); return true;
  }
  async drain(limit = 500) {
    for (let i = 0; i < limit; i++) {
      for (let j = 0; j < 8; j++) await Promise.resolve();
      if (!this.runOne()) {
        for (let j = 0; j < 8; j++) await Promise.resolve();
        if (![...this.tasks.values()].some(task => task.at <= this.now + 50)) return;
      }
    }
    throw Error("inbox did not settle within bounded scheduler budget");
  }
  async advance(ms: number) { this.now += ms; await this.drain(); }
}
const clock = new Clock();
Object.assign(globalThis, {
  window: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
});
function event(sessionId: string, seq: number): AcpEvent {
  return { sessionId, seq, kind: "notification", method: "session/update", data: { seq } };
}
function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
type FixtureOptions = {
  last?: Map<string, number>;
  seed?: Map<string, number>;
  replay?: (id: string, after: number) => Promise<AcpEvent[]>;
  handle?: (payload: AcpEvent) => void;
  ready?: (id: string) => boolean;
  accepts?: (id: string) => boolean;
  wait?: (id: string) => Promise<void>;
  before?: () => void;
  after?: () => void;
};
function fixture(options: FixtureOptions = {}) {
  let listener: ((payload: AcpEvent) => void) | undefined;
  const received: string[] = [];
  const issues: AcpDeliveryIssue[] = [];
  const recoveries: string[] = [];
  const logs: string[] = [];
  const calls: string[] = [];
  const last = options.last ?? new Map<string, number>();
  const seed = options.seed ?? new Map<string, number>();
  const deps: AcpInboxDeps = {
    lastSeqBySession: last, seqSeed: seed, detachedSessionId: null,
    handle: options.handle ?? (p => received.push(`${p.sessionId}:${p.seq}`)),
    accepts: options.accepts ?? (() => true), transcriptReady: options.ready ?? (() => true),
    waitTranscriptReady: options.wait ?? (async () => {}), onEventSeen: () => {},
    beforeBatch: options.before ?? (() => {}), afterBatch: options.after ?? (() => {}),
    onListening: () => {}, onDispose: () => {},
    log: entry => logs.push(entry.summary), onDeliveryIssue: issue => issues.push(issue),
    onDeliveryRecovered: (id, kind) => recoveries.push(`${id}:${kind}`),
  };
  const transport: AcpInboxTransport = {
    subscribe: async cb => { listener = cb; return () => { listener = undefined; }; },
    replay: (id, after) => { calls.push(`${id}:${after}`); return options.replay?.(id, after) ?? Promise.resolve([]); },
  };
  const inbox = startAcpInbox(deps, transport);
  return { inbox, emit: (id: string, seq: number) => listener!(event(id, seq)), received, issues, recoveries, logs, calls, last, seed };
}
let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn(); passed++; console.log(`  ok  ${name}`);
}
await test("prompt saved before the first delivery recovers from zero, even with a live duplicate", async () => {
  const restored = deferred<AcpEvent[]>();
  let reads = 0;
  const f = fixture({ seed: new Map([["a", 0]]), replay: async () => {
    if (++reads === 1) throw "ACP_JOURNAL_PENDING";
    return restored.promise;
  } });
  f.inbox.requestReplay("a", 0); await clock.drain();
  f.emit("a", 2); f.emit("a", 3); await clock.drain();
  assert.deepEqual(f.received, []);
  restored.resolve([event("a", 1), event("a", 2)]);
  await clock.advance(100);
  assert.deepEqual(f.calls, ["a:0", "a:0"]);
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3"]);
  assert.equal(f.last.get("a"), 3);
  assert.equal(f.seed.has("a"), false);
  assert.deepEqual(f.issues, []); f.inbox.dispose();
});
await test("queued journal rows retry from the same cursor without delaying another session", async () => {
  let reads = 0;
  const f = fixture({ replay: async id => {
    if (++reads <= 2) throw "ACP_JOURNAL_PENDING";
    return [event(id, 2), event(id, 3)];
  } });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  f.emit("b", 1); f.emit("a", 4); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1"]);
  await clock.advance(100); await clock.advance(200);
  assert.deepEqual(f.calls, ["a:1", "a:1", "a:1"]);
  assert.deepEqual(f.received, ["a:1", "b:1", "a:2", "a:3", "a:4"]);
  assert.deepEqual(f.issues, []); f.inbox.dispose();
});
await test("persistent backlog offers a bounded retry and never accepts a gap", async () => {
  let blocked = true;
  const f = fixture({ replay: async id => {
    if (blocked) throw "ACP_JOURNAL_PENDING";
    return [event(id, 2)];
  } });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  for (const delay of [100, 200, 400, 800, 1600, 2400]) await clock.advance(delay);
  assert.equal(f.calls.length, 7);
  assert.deepEqual(f.received, ["a:1"]);
  assert.deepEqual(f.issues.map(i => i.kind), ["replay-failed"]);
  blocked = false;
  assert.equal(f.inbox.retrySession("a", "replay-failed"), true); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3"]);
  assert.deepEqual(f.recoveries, ["a:replay-failed"]); f.inbox.dispose();
});
await test("a disposed window stops retrying a pending disk write", async () => {
  const f = fixture({ replay: async () => { throw "ACP_JOURNAL_PENDING"; } });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  f.inbox.dispose(); await clock.advance(1000);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.issues, []);
});
await test("1,3,3,4 recovers 2 once and preserves order", async () => {
  const f = fixture({ replay: async id => [event(id, 2), event(id, 3), event(id, 4)] });
  for (const n of [1, 3, 3, 4]) f.emit("a", n);
  await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3", "a:4"]);
  assert.deepEqual(f.calls, ["a:1"]); assert.deepEqual(f.issues, []); f.inbox.dispose();
});
await test("unrecoverable gap is reported once with skipped count", async () => {
  const f = fixture(); for (const n of [1, 3, 3, 4]) f.emit("a", n);
  await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:3", "a:4"]);
  assert.deepEqual(f.issues, [{ sessionId: "a", kind: "gap", afterSeq: 1, nextSeq: 3, skipped: 1, recovery: "review-history" }]);
  f.emit("a", 2); await clock.drain(); assert.equal(f.received.length, 3); f.inbox.dispose();
});
await test("each distinct gap is reported even after a prior gap", async () => {
  const f = fixture(); for (const n of [1, 3, 5]) f.emit("a", n);
  await clock.drain();
  assert.deepEqual(f.issues.map(issue => [issue.kind, issue.afterSeq, issue.nextSeq, issue.skipped]),
    [["gap", 1, 3, 1], ["gap", 3, 5, 1]]);
  assert.deepEqual(f.recoveries, []); f.inbox.dispose();
});
await test("late lower seq held during empty replay is not discarded", async () => {
  const read = deferred<AcpEvent[]>(); const f = fixture({ replay: () => read.promise });
  for (const n of [1, 3]) f.emit("a", n);
  await clock.drain(); assert.deepEqual(f.received, ["a:1"]);
  f.emit("a", 2); f.emit("a", 4); await clock.drain();
  read.resolve([]); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3", "a:4"]); assert.equal(f.issues.length, 0); f.inbox.dispose();
});
await test("late event after replay resolves but before the next slice is applied", async () => {
  const read = deferred<AcpEvent[]>(); const f = fixture({ replay: () => read.promise });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  read.resolve([]); for (let i = 0; i < 12; i++) await Promise.resolve();
  f.emit("a", 2); f.emit("a", 4); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3", "a:4"]); assert.deepEqual(f.issues, []); f.inbox.dispose();
});
await test("one-slice lookahead recovers a late event without exceeding 200 handlers", async () => {
  const read = deferred<AcpEvent[]>(); const perBatch: number[] = []; let current = 0;
  let listener!: (payload: AcpEvent) => void;
  const output: string[] = []; const issues: AcpDeliveryIssue[] = [];
  const deps: AcpInboxDeps = {
    lastSeqBySession: new Map(), seqSeed: new Map(), detachedSessionId: null,
    handle: p => { current++; output.push(`${p.sessionId}:${p.seq}`); },
    accepts: () => true, transcriptReady: () => true, waitTranscriptReady: async () => {}, onEventSeen: () => {},
    beforeBatch: () => { current = 0; }, afterBatch: () => { perBatch.push(current); },
    onListening: () => {}, onDispose: () => {}, log: () => {}, onDeliveryIssue: issue => issues.push(issue),
  };
  const inbox = startAcpInbox(deps, {
    subscribe: async cb => { listener = cb; return () => {}; }, replay: () => read.promise,
  });
  listener(event("a", 1)); listener(event("a", 3)); await clock.drain();
  read.resolve([]); for (let i = 0; i < 12; i++) await Promise.resolve();
  for (let n = 1; n <= 199; n++) listener(event("b", n));
  listener(event("a", 2)); await clock.drain();
  assert.deepEqual(output.filter(row => row.startsWith("a:")), ["a:1", "a:2", "a:3"]);
  assert.equal(output.filter(row => row.startsWith("b:")).length, 199);
  assert.ok(perBatch.every(count => count <= 200)); assert.deepEqual(issues, []); inbox.dispose();
});
await test("a stuck replay does not block another session", async () => {
  const read = deferred<AcpEvent[]>(); const f = fixture({ replay: () => read.promise });
  f.emit("a", 1); f.emit("a", 3); f.emit("b", 1); f.emit("b", 2);
  await clock.drain(); assert.deepEqual(f.received, ["a:1", "b:1", "b:2"]);
  read.resolve([event("a", 2)]); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1", "b:2", "a:2", "a:3"]); f.inbox.dispose();
});
await test("unnumbered events wait behind a session gap and retain their position", async () => {
  const read = deferred<AcpEvent[]>(); const f = fixture({ replay: () => read.promise });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  f.emit("a", 0); f.emit("a", 4); f.emit("b", 1); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1"]);
  read.resolve([event("a", 2)]); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1", "a:2", "a:3", "a:0", "a:4"]);
  assert.deepEqual(f.issues, []); f.inbox.dispose();
});
await test("failed replay holds the gap without advancing until user retries", async () => {
  let calls = 0;
  const f = fixture({ replay: async id => { calls++; if (calls === 1) throw Error("offline"); return [event(id, 2)]; } });
  f.emit("a", 1); f.emit("a", 3); f.emit("b", 1); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1"]); assert.equal(f.last.get("a"), 1);
  assert.deepEqual(f.issues, [{ sessionId: "a", kind: "replay-failed", afterSeq: 1, recovery: "retry-replay" }]);
  f.emit("a", 4); await clock.drain(); assert.equal(calls, 1);
  f.inbox.retrySession("a"); assert.deepEqual(f.recoveries, []); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1", "a:2", "a:3", "a:4"]);
  assert.deepEqual(f.recoveries, ["a:replay-failed"]); f.inbox.dispose();
});
await test("malformed replay response does not masquerade as an empty page", async () => {
  let calls = 0;
  const f = fixture({ replay: async id => ++calls === 1 ? null as unknown as AcpEvent[] : [event(id, 2)] });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  assert.deepEqual(f.received, ["a:1"]); assert.equal(f.issues[0]?.kind, "replay-failed");
  f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3"]); assert.deepEqual(f.recoveries, ["a:replay-failed"]); f.inbox.dispose();
});
await test("hung replay times out once; late old result never applies", async () => {
  const read = deferred<AcpEvent[]>(); let calls = 0;
  const f = fixture({ replay: async id => { calls++; return calls === 1 ? read.promise : [event(id, 2)]; } });
  f.emit("a", 1); f.emit("a", 3); await clock.drain(); assert.equal(f.issues.length, 0);
  await clock.advance(15_000); assert.equal(f.issues[0]?.kind, "replay-failed");
  read.resolve([event("a", 2), event("a", 3)]); await clock.drain(); assert.deepEqual(f.received, ["a:1"]);
  f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3"]); assert.deepEqual(f.recoveries, ["a:replay-failed"]); f.inbox.dispose();
});
await test("old timed-out replay cannot settle a newer specific retry", async () => {
  const old = deferred<AcpEvent[]>(); const next = deferred<AcpEvent[]>(); let reads = 0;
  const f = fixture({ replay: () => ++reads === 1 ? old.promise : next.promise });
  f.emit("a", 1); f.emit("a", 3); await clock.drain(); await clock.advance(15_000);
  assert.equal(f.inbox.retrySession("a", "replay-failed"), true);
  assert.equal(f.inbox.retrySession("a", "replay-failed"), false);
  old.resolve([event("a", 2)]); await clock.drain();
  assert.deepEqual(f.received, ["a:1"]); assert.deepEqual(f.recoveries, []);
  next.resolve([event("a", 2)]); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "a:2", "a:3"]); assert.deepEqual(f.recoveries, ["a:replay-failed"]);
  f.inbox.dispose();
});
await test("handler failure pauses only its session until explicit retry", async () => {
  let fail = true; const applied: string[] = [];
  const f = fixture({ handle: p => { if (p.sessionId === "a" && p.seq === 2 && fail) throw Error("bad handler"); applied.push(`${p.sessionId}:${p.seq}`); } });
  for (const [id, n] of [["a", 1], ["a", 2], ["a", 3], ["b", 1]] as const) f.emit(id, n);
  await clock.drain(); assert.deepEqual(applied, ["a:1", "b:1"]); assert.equal(f.last.get("a"), 1);
  assert.equal(f.issues.filter(x => x.kind === "handler-failed").length, 1);
  f.inbox.retrySession("a"); await clock.drain();
  assert.equal(f.issues.filter(x => x.kind === "handler-failed").length, 2);
  assert.deepEqual(f.recoveries, []);
  fail = false; f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(f.recoveries, ["a:handler-failed"]);
  assert.deepEqual(applied, ["a:1", "b:1", "a:2", "a:3"]); f.inbox.dispose();
});
await test("retry while ownership is unavailable keeps the failed event", async () => {
  let fail = true; let owned = true; const applied: number[] = [];
  const f = fixture({ accepts: () => owned, handle: p => { if (fail) throw Error("handler"); applied.push(p.seq!); } });
  f.emit("a", 1); await clock.drain(); assert.equal(f.issues.length, 1);
  fail = false; owned = false; f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(applied, []); assert.equal(f.issues.length, 2); assert.deepEqual(f.recoveries, []);
  owned = true; f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(applied, [1]); assert.deepEqual(f.recoveries, ["a:handler-failed"]); f.inbox.dispose();
});
await test("before-batch exception is logged and does not discard the slice", async () => {
  let fail = true; const f = fixture({ before: () => { if (fail) { fail = false; throw Error("before"); } } });
  f.emit("a", 1); f.emit("b", 1); await clock.drain();
  assert.deepEqual(f.received, ["a:1", "b:1"]);
  assert.ok(f.logs.some(line => line.startsWith("batch preparation failed"))); f.inbox.dispose();
});
await test("publish failure is retried without reprocessing applied events", async () => {
  let fail = true; const f = fixture({ after: () => { if (fail) throw Error("publish"); } });
  f.emit("a", 1); await clock.drain(); assert.deepEqual(f.received, ["a:1"]);
  assert.deepEqual(f.issues, [{ sessionId: "a", kind: "publish-failed", recovery: "retry-publish" }]);
  f.inbox.retrySession("a"); await clock.drain(); assert.equal(f.issues.length, 2); assert.deepEqual(f.recoveries, []);
  assert.deepEqual(f.received, ["a:1"]);
  fail = false; f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(f.received, ["a:1"]); assert.deepEqual(f.recoveries, ["a:publish-failed"]); f.inbox.dispose();
});
await test("specific publish retry never reprocesses a failed handler", async () => {
  let handlerFails = true; let publishFails = true; let handled = 0;
  const f = fixture({ handle: () => { handled++; if (handlerFails) throw Error("handler"); },
    after: () => { if (publishFails) throw Error("publish"); } });
  f.emit("a", 1); await clock.drain();
  assert.deepEqual(f.issues.map(issue => issue.kind), ["handler-failed", "publish-failed"]);
  publishFails = false; assert.equal(f.inbox.retrySession("a", "publish-failed"), true);
  assert.equal(handled, 1); assert.deepEqual(f.recoveries, ["a:publish-failed"]);
  assert.equal(f.inbox.retrySession("a", "publish-failed"), false);
  handlerFails = false; assert.equal(f.inbox.retrySession("a", "handler-failed"), true);
  assert.equal(f.inbox.retrySession("a", "handler-failed"), false); await clock.drain();
  assert.equal(handled, 2); assert.deepEqual(f.recoveries, ["a:publish-failed", "a:handler-failed"]); f.inbox.dispose();
});
await test("specific replay retry does not run a separately failed handler", async () => {
  let handlerFails = true; let reads = 0; const applied: number[] = [];
  const f = fixture({ handle: p => { if (handlerFails) throw Error("handler"); applied.push(p.seq!); },
    replay: async id => { reads++; if (reads === 1) throw Error("read"); return [event(id, 2)]; } });
  f.emit("a", 1); await clock.drain(); f.inbox.requestReplay("a", 0); await clock.drain();
  assert.deepEqual(f.issues.map(issue => issue.kind), ["handler-failed", "replay-failed"]);
  assert.equal(f.inbox.retrySession("a", "handler-failed"), false);
  assert.equal(f.inbox.retrySession("a", "replay-failed"), true); await clock.drain();
  assert.deepEqual(applied, []); assert.deepEqual(f.recoveries, ["a:replay-failed"]);
  handlerFails = false; assert.equal(f.inbox.retrySession("a", "handler-failed"), true); await clock.drain();
  assert.deepEqual(applied, [1, 2]); assert.deepEqual(f.recoveries, ["a:replay-failed", "a:handler-failed"]); f.inbox.dispose();
});
await test("handler retry interrupted by failed history settles both buttons independently", async () => {
  let failHandler = true; let ready = true; const applied: number[] = [];
  const f = fixture({ ready: () => ready, wait: async () => {}, handle: p => { if (failHandler) throw Error("handler"); applied.push(p.seq!); } });
  f.emit("a", 1); await clock.drain(); failHandler = false; ready = false;
  assert.equal(f.inbox.retrySession("a", "handler-failed"), true); await clock.drain();
  assert.deepEqual(f.issues.map(issue => issue.kind), ["handler-failed", "handler-failed", "history-failed"]);
  assert.equal(f.inbox.retrySession("a", "handler-failed"), false);
  ready = true; assert.equal(f.inbox.retrySession("a", "history-failed"), true); await clock.drain();
  assert.deepEqual(applied, []); assert.deepEqual(f.recoveries, ["a:history-failed"]);
  assert.equal(f.inbox.retrySession("a", "handler-failed"), true); await clock.drain();
  assert.deepEqual(applied, [1]); assert.deepEqual(f.recoveries, ["a:history-failed", "a:handler-failed"]); f.inbox.dispose();
});
await test("handler retry interrupted by failed replay does not restart on replay retry", async () => {
  let failHandler = true; let reads = 0; const applied: number[] = [];
  const f = fixture({ handle: p => { if (p.seq === 3 && failHandler) throw Error("handler"); applied.push(p.seq!); },
    replay: async id => { reads++; if (reads === 2) throw Error("offline"); return reads === 1 ? [] : [event(id, 2), event(id, 3)]; } });
  f.emit("a", 1); f.emit("a", 3); await clock.drain();
  assert.deepEqual(f.issues.map(issue => issue.kind), ["gap", "handler-failed"]);
  failHandler = false; assert.equal(f.inbox.retrySession("a", "handler-failed"), true); await clock.drain();
  assert.deepEqual(f.issues.map(issue => issue.kind), ["gap", "handler-failed", "handler-failed", "replay-failed"]);
  assert.equal(f.inbox.retrySession("a", "handler-failed"), false);
  assert.equal(f.inbox.retrySession("a", "replay-failed"), true); await clock.drain();
  assert.deepEqual(applied, [1]); assert.deepEqual(f.recoveries, ["a:replay-failed"]);
  assert.equal(f.inbox.retrySession("a", "handler-failed"), true); await clock.drain();
  assert.deepEqual(applied, [1, 2, 3]); assert.deepEqual(f.recoveries, ["a:replay-failed", "a:handler-failed"]); f.inbox.dispose();
});
await test("history failure does not spin and a later retry restores order", async () => {
  let ready = false; let calls = 0;
  const f = fixture({ ready: id => id !== "a" || ready, wait: async () => { calls++; } });
  f.emit("a", 1); f.emit("a", 2); f.emit("b", 1); await clock.drain();
  assert.equal(calls, 1); assert.deepEqual(f.received, ["b:1"]);
  f.emit("a", 3); await clock.drain(); assert.equal(calls, 1);
  assert.equal(f.issues.filter(x => x.kind === "history-failed").length, 1);
  ready = true; f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(f.received, ["b:1", "a:1", "a:2", "a:3"]);
  assert.deepEqual(f.recoveries, ["a:history-failed"]); f.inbox.dispose();
});
await test("hung transcript load reports once and does not block another session", async () => {
  let ready = false; const load = deferred<void>(); let calls = 0;
  const f = fixture({ ready: id => id !== "a" || ready, wait: () => { calls++; return calls === 1 ? load.promise : Promise.resolve(); } });
  f.emit("a", 1); f.emit("b", 1); await clock.drain(); assert.deepEqual(f.received, ["b:1"]);
  await clock.advance(30_000); assert.equal(f.issues[0]?.kind, "history-failed");
  load.resolve(); await clock.drain(); assert.deepEqual(f.received, ["b:1"]);
  ready = true; f.inbox.retrySession("a"); await clock.drain();
  assert.deepEqual(f.received, ["b:1", "a:1"]); assert.deepEqual(f.recoveries, ["a:history-failed"]); f.inbox.dispose();
});
await test("cold remount replays from persisted cursor without duplicate application", async () => {
  const all: number[] = [];
  const one = fixture({ handle: p => all.push(p.seq!) });
  for (let n = 1; n <= 501; n++) one.emit("a", n);
  one.inbox.dispose(); assert.equal(all.length, 200);
  const seed = new Map([["a", 200]]);
  const two = fixture({ seed, replay: async id => Array.from({ length: 301 }, (_, i) => event(id, i + 201)), handle: p => all.push(p.seq!) });
  two.inbox.requestReplay("a", 200); await clock.drain();
  assert.deepEqual(all, Array.from({ length: 501 }, (_, i) => i + 1)); two.inbox.dispose();
});
await test("dispose drains only one slice, then same-store remount receives all events", async () => {
  const last = new Map<string, number>(); const all: number[] = [];
  const one = fixture({ last, handle: p => all.push(p.seq!) });
  for (let n = 1; n <= 501; n++) one.emit("a", n);
  one.inbox.dispose(); assert.equal(all.length, 200);
  const two = fixture({ last, handle: p => all.push(p.seq!) }); await clock.drain();
  assert.deepEqual(all, Array.from({ length: 501 }, (_, i) => i + 1)); two.inbox.dispose();
});
await test("pending replay is reissued on remount; late old answer is ignored", async () => {
  const last = new Map<string, number>(); const old = deferred<AcpEvent[]>(); const all: number[] = [];
  const one = fixture({ last, replay: () => old.promise, handle: p => all.push(p.seq!) });
  one.emit("a", 1); one.emit("a", 3); await clock.drain(); one.inbox.dispose();
  const two = fixture({ last, replay: async id => [event(id, 2), event(id, 3)], handle: p => all.push(p.seq!) });
  await clock.drain(); old.resolve([event("a", 2), event("a", 3)]); await clock.drain();
  await clock.advance(15_000);
  assert.deepEqual(all, [1, 2, 3]); assert.deepEqual(two.issues, []); two.inbox.dispose();
});
await test("retry on a disposed inbox returns false without launching work", async () => {
  const f = fixture(); f.inbox.dispose();
  assert.equal(f.inbox.retrySession("a", "replay-failed"), false);
  await clock.drain(); assert.deepEqual(f.calls, []); assert.deepEqual(f.recoveries, []);
});
await test("dispose before replay starts only reissues it from the new inbox", async () => {
  const last = new Map<string, number>(); const all: number[] = []; let oldReads = 0;
  const one = fixture({ last, replay: async () => { oldReads++; return []; }, handle: p => all.push(p.seq!) });
  one.emit("a", 1); one.emit("a", 3); one.inbox.dispose();
  const two = fixture({ last, replay: async id => [event(id, 2)], handle: p => all.push(p.seq!) });
  await clock.drain(); assert.equal(oldReads, 0); assert.deepEqual(all, [1, 2, 3]); two.inbox.dispose();
});
await test("history held across remount survives a late old load", async () => {
  const last = new Map<string, number>(); const load = deferred<void>(); let ready = false; const all: number[] = [];
  const one = fixture({ last, ready: () => ready, wait: () => load.promise, handle: p => all.push(p.seq!) });
  one.emit("a", 1); one.emit("a", 2); await clock.drain(); one.inbox.dispose();
  ready = true;
  const two = fixture({ last, ready: () => ready, handle: p => all.push(p.seq!) });
  await clock.drain(); load.resolve(); await clock.drain();
  assert.deepEqual(all, [1, 2]); two.inbox.dispose();
});
await test("failed replay remains paused across same-store remount until retry", async () => {
  const last = new Map<string, number>(); const all: number[] = [];
  const one = fixture({ last, replay: async () => { throw Error("offline"); }, handle: p => all.push(p.seq!) });
  one.emit("a", 1); one.emit("a", 3); await clock.drain(); one.inbox.dispose();
  const two = fixture({ last, replay: async id => [event(id, 2)], handle: p => all.push(p.seq!) });
  await clock.drain(); assert.deepEqual(all, [1]); assert.deepEqual(two.calls, []);
  two.inbox.retrySession("a"); await clock.drain(); assert.deepEqual(all, [1, 2, 3]);
  assert.deepEqual(two.recoveries, ["a:replay-failed"]); two.inbox.dispose();
});
await test("full replay page with no progress stops instead of spinning", async () => {
  let calls = 0;
  const f = fixture({ seed: new Map([["a", 1]]), replay: async id => { calls++; return Array.from({ length: 2048 }, () => event(id, 1)); } });
  f.inbox.requestReplay("a", 1); await clock.drain();
  assert.equal(calls, 1); assert.equal(f.issues.length, 1); assert.equal(f.issues[0]?.kind, "replay-failed");
  assert.deepEqual(f.recoveries, []); f.inbox.retrySession("a"); await clock.drain();
  assert.equal(calls, 2); assert.equal(f.issues.length, 2); assert.deepEqual(f.recoveries, []); f.inbox.dispose();
});
await test("full replay page continues without dropping the held live event", async () => {
  const f = fixture({ replay: async (id, after) => after === 1
    ? Array.from({ length: 2048 }, (_, i) => event(id, i + 2))
    : after === 2049 ? Array.from({ length: 950 }, (_, i) => event(id, i + 2050)) : [] });
  f.emit("a", 1); f.emit("a", 3000); await clock.drain();
  assert.equal(f.received.length, 3000); assert.equal(f.received[2999], "a:3000");
  assert.deepEqual(f.issues, []); f.inbox.dispose();
});
console.log(`\n${passed} offline inbox simulations passed`);
