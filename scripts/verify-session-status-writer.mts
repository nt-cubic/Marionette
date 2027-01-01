import assert from "node:assert/strict";
import { createSessionStatusWriter } from "../src/lib/sessionStatusWriter.ts";

function deferred() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { gate, release };
}

// Force an earlier command to finish late. A separate session can still
// settle and a replay burst can only enqueue one trailing write.
const slow = deferred();
const handoff = deferred();
const writes: string[] = [];
const disk = new Map<string, string>();
const lost = new Set<string>();
const failed: string[] = [];
const writer = createSessionStatusWriter(
  async (id, status) => {
    writes.push(id + "/" + status);
    if (id === "a" && status === "running") await slow.gate;
    if (id === "c") await handoff.gate;
    disk.set(id, status);
  },
  (id) => !lost.has(id),
  (id) => failed.push(id),
);
writer.write("a", "running");
for (let i = 0; i < 1000; ++i) {
  writer.write("a", "waiting");
  writer.write("a", "running");
}
writer.write("a", "waiting");
let flushed = false;
const drained = writer.flush("a").then(() => { flushed = true; });
writer.write("b", "error");
await writer.flush("b");
assert.equal(flushed, false);
assert.equal(disk.get("b"), "error");
assert.deepEqual(writes, ["a/running", "b/error"]);
slow.release();
await drained;
assert.equal(disk.get("a"), "waiting");
assert.equal(flushed, true);
assert.equal(writes.length, 3);
writer.write("c", "running");
writer.write("c", "waiting");
lost.add("c");
handoff.release();
await writer.flush("c");
writer.write("c", "error");
assert.deepEqual(writes.slice(3), ["c/running"]);
assert.deepEqual(failed, []);

const attempts: string[] = [];
const failing = createSessionStatusWriter(
  async (id, status) => {
    attempts.push(status);
    if (id === "temp" && attempts.length === 2) return;
    throw new Error("write refused");
  },
  () => true,
  (id, status) => failed.push(id + "/" + status),
);
failing.write("temp", "waiting");
await failing.flush("temp");
assert.deepEqual(attempts, ["waiting", "waiting"]);
failing.write("busy", "running");
failing.write("busy", "exited");
await failing.flush("busy");
assert.deepEqual(attempts.slice(2), ["running", "exited", "exited"]);
assert.deepEqual(failed, ["busy/exited"]);
console.log("Session status writer passed slow storage, overlapping replay, independent dialogs, ownership transfer and failure recovery.");
