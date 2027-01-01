import assert from "node:assert/strict";
import { INDEX_CONFLICT, indexMerge, liveShelfQueue } from "../src/lib/liveShelf";
import type { Session } from "../src/lib/types";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition: () => boolean) {
  const end = Date.now() + 2500;
  while (!condition()) {
    assert.ok(Date.now() < end, "queue did not settle");
    await sleep(8);
  }
}
const item = (id: string, data: Partial<Session> = {}) =>
  ({ id, label: id, projectId: "p", agentId: "codex", status: "exited", ...data } as Session);
const live = item("live", { status: "running" });
const local = item("local");
const pin = item("pin", { spaceId: "here", preferredModel: "mine" });
const hidden = item("waiting", { status: "waiting" });
const before = [live, local, pin, hidden, item("deleted"), item("draft"), item("open"),
  item("queued"), item("other", { projectId: "z" }), item("gone")];
const current = before.filter(i => i.id !== "deleted");
current[1] = item("local", { label: "edited while reading" });
current.push(item("created"));
const merge = indexMerge("p", before, [
  item("pin", { label: "pinned", spaceId: "there", pinnedAt: "today", agentId: "other" }),
  item("live"), item("local"), item("new"), item("deleted"), item("undo"),
], new Set(["queued", "undo"]), new Set(["open", "draft"]));
const after = merge(current);
assert.deepEqual(after.map(i => i.id), ["new", "live", "local", "pin", "waiting", "draft", "open", "queued", "other", "created"]);
assert.equal(after[1], live);
assert.equal(after[2], current[1]);
assert.deepEqual(after[3], { ...pin, label: "pinned", pinnedAt: "today", muted: undefined, labelSource: undefined, presentation: undefined, lastActiveAt: undefined });
assert.equal(after[4], hidden);
const renamed = indexMerge("p", [hidden], [item("waiting", { label: "renamed" })],
  new Set(), new Set())([hidden]);
assert.equal(renamed[0]?.status, "waiting");
assert.equal(renamed[0]?.label, "renamed");
assert.equal(indexMerge("p", [local], [item("local")], new Set(), new Set())(current), current);
for (const invalid of [[item("other")], [item("x"), item("x")], [item("new", { parentSessionId: "child" })]]) {
  assert.throws(() => indexMerge("p", before, invalid, new Set(), new Set()));
}

const a = { id: "a", rootPath: "old" };
const b = { id: "b", rootPath: "folder" };
const c = { id: "c", rootPath: "third" };
type Job = { id: string; since: string | null; force: boolean; finish: (stamp: string) => void };
const started: Job[] = [];
const seen: string[] = [];
let running = 0, max = 0;
const queue = liveShelfQueue({
  selected: () => "b", visible: true,
  failed: () => assert.fail("unexpected failure"),
  read: async (group, since, force) => {
    max = Math.max(max, ++running);
    const revision = await new Promise<string>(finish => started.push({ id: group.id, since, force, finish }));
    running--;
    return { revision, apply: () => { seen.push(revision); } };
  },
});
queue.mount([a,b,c]);
await until(() => started.length >= 2);
assert.deepEqual(started.map(job => job.id), ["b", "a"]);
started[0]!.finish("b1");
await until(() => started.length === 3);
started[2]!.finish("c1");
await until(() => seen.includes("c1"));
queue.mount([{ ...a, rootPath: "new" }, b, c]);
await until(() => started.length === 4);
started[3]!.finish("moved");
await until(() => seen.includes("moved"));
started[1]!.finish("stale");
await until(() => !running);
assert.deepEqual(seen, ["b1", "c1", "moved"]);
assert.equal(max, 2);
for (let i=0; i<10; i++) queue.visible(true);
await sleep(40);
assert.equal(started.length, 4);
queue.visible(false);
for (let i=0; i<100; i++) queue.invalidate(["a"]);
await sleep(180);
assert.equal(started.length, 4);
queue.visible(true);
await until(() => started.length === 5);
assert.equal(started[4]!.since, "moved");
assert.equal(started[4]!.force, true);
for (let i=0; i<100; i++) queue.invalidate(["a"]);
started[4]!.finish("overwritten");
await until(() => started.length === 6);
assert.equal(started[5]!.since, "moved");
started[5]!.finish("newest");
await until(() => seen.includes("newest"));
assert.ok(!seen.includes("overwritten"));
queue.invalidate(["a"]);
await until(() => started.length === 7);
queue.dispose();
started[6]!.finish("closed");
await until(() => !running);
assert.ok(!seen.includes("closed"));

let failures = 0, attempts = 0, recovered = false;
const retry = liveShelfQueue({
  selected: () => "", visible: true,
  failed: (group, conflict) => {
    assert.equal(group, a);
    assert.ok(conflict);
    failures++;
  },
  read: async () => {
    if (++attempts < 3) throw Error(INDEX_CONFLICT);
    return { revision: "ok", apply: () => { recovered = true; } };
  },
});
retry.mount([a]);
await until(() => failures === 1);
await sleep(600);
assert.equal(attempts, 2, "unbounded idle polling");
retry.retry();
await until(() => recovered);
retry.dispose();
console.log("live shelf OK: safe merge, single-flight, newest root wins, two workers, hidden bursts, focus, bounded retry");
