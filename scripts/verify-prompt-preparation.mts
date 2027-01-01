import assert from "node:assert/strict";
import { whilePreparingPrompt } from "../src/lib/promptPreparation";

const busy = () => (globalThis as { __marionettePreparingPrompt?: boolean }).__marionettePreparingPrompt;
const wait = () => {
  let done!: () => void;
  const ready = new Promise<void>(resolve => { done = resolve; });
  return { ready, done };
};

assert.equal(busy(), undefined);
const first = wait(), second = wait();
const deliver = whilePreparingPrompt(async (ready: Promise<void>) => {
  assert.equal(busy(), true);
  await ready;
  return true;
});
let accepted!: Promise<boolean>;
const editor = whilePreparingPrompt(async () => {
  accepted = deliver(first.ready);
  return "staged";
});
assert.equal(await editor(), "staged");
assert.equal(busy(), true, "a staged message can still be waiting for startup");
const other = deliver(second.ready);
second.done();
assert.equal(await other, true);
assert.equal(busy(), true, "one session cannot clear another's dispatch");
first.done();
assert.equal(await accepted, true);
assert.equal(busy(), undefined);

const refused = whilePreparingPrompt(async () => { throw Error("not delivered"); });
await assert.rejects(refused(), /not delivered/);
assert.equal(busy(), undefined);
assert.equal(await whilePreparingPrompt(async () => false)(), false);
assert.equal(busy(), undefined);
console.log("PASS preflight, concurrent delivery, refused and cancelled sends release the suspension guard");
