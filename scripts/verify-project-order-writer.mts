import assert from "node:assert/strict";
import { createProjectOrderWriter } from "../src/lib/projectOrderWriter";

type Row = { id: string; value: string };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const writes: string[][] = [];
const gates = [deferred<void>(), deferred<void>()];
const read = deferred<Row[]>();
let live: Row[] = [{ id: "a", value: "latest" }, { id: "b", value: "B" }];
let failures = 0;
const save = createProjectOrderWriter<Row>({
  save: ids => { writes.push(ids); return gates[writes.length - 1]!.promise; },
  read: () => read.promise,
  restore: merge => { live = merge(live); },
  failed: () => { failures++; },
});
save(["b", "a"]);
save(["a", "b"]);
assert.deepEqual(writes, [["b", "a"]]);
gates[0]!.reject(new Error("old write"));
await tick();
assert.deepEqual(writes, [["b", "a"], ["a", "b"]]);
assert.equal(failures, 0);
gates[1]!.reject(new Error("last write"));
await tick();
assert.equal(failures, 1);
live = [{ id: "a", value: "new metadata" }, { id: "c", value: "new project" }];
read.resolve([{ id: "b", value: "deleted" }, { id: "a", value: "old" }]);
await tick();
assert.deepEqual(live, [{ id: "a", value: "new metadata" }, { id: "c", value: "new project" }]);

const recovery = deferred<Row[]>();
let next: Row[] = [{ id: "b", value: "B" }, { id: "a", value: "A" }];
let count = 0;
const supersede = createProjectOrderWriter<Row>({
  save: async () => { if (++count === 1) throw new Error("failed"); },
  read: () => recovery.promise,
  restore: merge => { next = merge(next); },
  failed: () => {},
});
supersede(["b", "a"]);
await tick();
supersede(["a", "b"]);
next = [{ id: "a", value: "A" }, { id: "b", value: "B" }];
recovery.resolve([{ id: "b", value: "B" }, { id: "a", value: "A" }]);
await tick();
assert.deepEqual(next.map(x => x.id), ["a", "b"]);
assert.equal(count, 2);
console.log("project order races: ok");
