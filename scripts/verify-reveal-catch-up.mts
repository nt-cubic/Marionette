/**
 * Reveal catch-up (`src/lib/revealCatchUp.ts`): the window that makes text
 * which arrived while the page was hidden show as already finished.
 *
 * Run: npx tsx scripts/verify-reveal-catch-up.mts
 */
import assert from "node:assert/strict";
import {
  CATCH_UP_HOLD_MS,
  beginRevealCatchUp,
  endRevealCatchUpSoon,
  extendRevealCatchUp,
  isRevealSettled,
  resetRevealCatchUp,
} from "../src/lib/revealCatchUp.ts";

let passed = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve(fn()).then(() => {
    passed += 1;
    console.log(`  ok  ${name}`);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

await check("inactive by default", () => {
  resetRevealCatchUp();
  assert.equal(isRevealSettled(1000), false);
});

await check("begin opens the window, with a hard cap", () => {
  resetRevealCatchUp();
  beginRevealCatchUp(1000);
  assert.equal(isRevealSettled(1000), true);
  assert.equal(isRevealSettled(1000 + CATCH_UP_HOLD_MS - 1), true);
  assert.equal(isRevealSettled(1000 + CATCH_UP_HOLD_MS), false);
  resetRevealCatchUp();
});

await check("extend pushes only the hard cap", () => {
  resetRevealCatchUp();
  beginRevealCatchUp(1000);
  extendRevealCatchUp(3000);
  assert.equal(isRevealSettled(3000 + CATCH_UP_HOLD_MS - 1), true);
  assert.equal(isRevealSettled(3000 + CATCH_UP_HOLD_MS), false);
  resetRevealCatchUp();
});

await check("the idle end closes the window", async () => {
  resetRevealCatchUp();
  beginRevealCatchUp();
  endRevealCatchUpSoon(10);
  assert.equal(isRevealSettled(), true);
  await sleep(40);
  assert.equal(isRevealSettled(), false);
});

await check("a later end never replaces an earlier one", async () => {
  resetRevealCatchUp();
  beginRevealCatchUp();
  endRevealCatchUpSoon(10);
  endRevealCatchUpSoon(500);
  await sleep(40);
  assert.equal(isRevealSettled(), false);
});

await check("a continuing stream cannot push the end out", async () => {
  resetRevealCatchUp();
  beginRevealCatchUp();
  endRevealCatchUpSoon(20);
  for (let i = 0; i < 3; i += 1) {
    extendRevealCatchUp();
    endRevealCatchUpSoon(20);
    await sleep(15);
  }
  await sleep(20);
  assert.equal(isRevealSettled(), false);
});

await check("begin re-opens after an earlier end was armed", async () => {
  resetRevealCatchUp();
  beginRevealCatchUp();
  endRevealCatchUpSoon(10);
  beginRevealCatchUp();
  await sleep(30);
  assert.equal(isRevealSettled(), true);
  resetRevealCatchUp();
  assert.equal(isRevealSettled(), false);
});

await check("an end request while inactive is ignored", async () => {
  resetRevealCatchUp();
  endRevealCatchUpSoon(10);
  await sleep(20);
  assert.equal(isRevealSettled(), false);
});

console.log(`\n${passed} checks passed`);
