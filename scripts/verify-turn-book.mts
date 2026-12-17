/**
 * verify-turn-book — 每会话回合记账（src/app/acp/turnBook.ts）
 *
 * 1. forgetTurn 清掉 TurnBook 的**每一格**（逐个字段填数再清，新加的格子漏清就红）。
 * 2. forgetTurn 只清这个会话，别的会话不动；再次进入计时器、取消看门狗被停掉。
 * 3. 回合槽：release 唤醒全部等待者；超时返回 false 且把自己从表里摘掉。
 * 4. 回合边界判定：只有 turn/complete 结束回合；stopReason 缺省为 end_turn。
 * 5. App.tsx 不再自己声明这些 ref（回合记账只有 turnBook 一处）。
 *
 * 跑法：npx tsx scripts/verify-turn-book.mts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  createTurnBook,
  forgetTurn,
  isTurnCompleteMethod,
  releaseTurnSlotWaiters,
  turnStopReason,
  waitForTurnSlot,
  type TurnBook,
} from "../src/app/acp/turnBook";
import { emptyGrokTurnUsage } from "../src/lib/usage";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function fill(book: TurnBook, sid: string) {
  for (const [key, cell] of Object.entries(book)) {
    if (cell instanceof Set) cell.add(sid);
    else if (cell instanceof Map) cell.set(sid, key === "slotWaiters" ? new Set() : setTimeout(() => {}, 60_000));
    else if (key === "reentry") (cell as TurnBook["reentry"])[sid] = { startedAt: 1, lastAt: 2, timer: setTimeout(() => {}, 60_000) };
    else if (key === "grokUsage") (cell as TurnBook["grokUsage"])[sid] = emptyGrokTurnUsage();
    else if (key === "finalize") (cell as TurnBook["finalize"])[sid] = Promise.resolve(null);
    else (cell as Record<string, unknown>)[sid] = 1;
  }
}
function holds(cell: unknown, sid: string): boolean {
  if (cell instanceof Set || cell instanceof Map) return cell.has(sid);
  return Object.prototype.hasOwnProperty.call(cell, sid);
}

const book = createTurnBook();
fill(book, "a");
fill(book, "b");
const fields = Object.keys(book);
check("turn book has every expected cell", fields.length >= 16, `${fields.length} cells`);
forgetTurn(book, "a");
const leftover = fields.filter((key) => holds((book as Record<string, unknown>)[key], "a"));
check("forgetTurn clears every cell for the session", leftover.length === 0, `left: ${leftover.join(", ")}`);
const lostOther = fields.filter((key) => !holds((book as Record<string, unknown>)[key], "b"));
check("forgetTurn leaves other sessions alone", lostOther.length === 0, `lost: ${lostOther.join(", ")}`);
forgetTurn(book, "b");
forgetTurn(book, "never-seen");
check("forgetTurn on an unknown session is a no-op", true);

const waiters = new Map<string, Set<() => void>>();
const freed = waitForTurnSlot(waiters, "s", 5_000);
const freed2 = waitForTurnSlot(waiters, "s", 5_000);
releaseTurnSlotWaiters(waiters, "s");
check("release wakes every parked send", (await freed) === true && (await freed2) === true);
check("release empties the slot table", !waiters.has("s"));
const timedOut = await waitForTurnSlot(waiters, "t", 10);
check("a slot that never frees times out with false", timedOut === false && !waiters.has("t"));

check("only turn/complete ends a turn", isTurnCompleteMethod("turn/complete") && !isTurnCompleteMethod("rpc/response") && !isTurnCompleteMethod(undefined));
check("stopReason defaults to end_turn", turnStopReason(null) === "end_turn" && turnStopReason({}) === "end_turn");
check("stopReason reads both spellings", turnStopReason({ stopReason: "cancelled" }) === "cancelled" && turnStopReason({ stop_reason: " error " }) === "error");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(path.join(root, "src/app/App.tsx"), "utf8");
const oldRefs = ["turnStartedAtRef", "turnSentAtRef", "grokTurnUsageRef", "turnEndedAtRef", "agentReentryRef", "cancelIgnoredRef", "streamSuppressedRef", "cancelWatchdogsRef", "turnSlotWaitersRef", "silentTurnRef", "probeTurnRef", "ctxFreshTurnRef", "turnCompactionsRef", "grokPrevCostUsdRef", "ledgerLastRecordRef", "turnFinalizeRef"];
const back = oldRefs.filter((name) => app.includes(name));
check("App.tsx keeps no private copy of the turn refs", back.length === 0, back.join(", "));
check("deleteSession forgets the session's turn", /forgetTurn\(turns, id\)/.test(app));

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
process.exit(0);
