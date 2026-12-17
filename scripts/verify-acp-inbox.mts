/**
 * verify-acp-inbox — ACP 事件收件箱的 seq 判定（src/app/acp/acpInbox.ts）
 *
 * 1. seqStep：没基线 → baseline；下一条 → next；≤ 已见 → duplicate；跳号首次 → refill；
 *    同一缺口第二次 → accept-loss（宁可残缺不要卡死）。
 * 2. 收件箱源码里的红线还在：historyHold（先装载再应用）、卸载先排空再断开监听、
 *    满页补发后主动要下一页。改动这些之前先读文件头。
 *
 * 跑法：npx tsx scripts/verify-acp-inbox.mts
 * 端到端：node scripts/verify-durability-e2e.mjs（S1–S7 覆盖投递）
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { seqStep } from "../src/app/acp/acpInbox";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

check("no baseline yet → baseline", seqStep(undefined, 7, false) === "baseline");
check("no baseline ignores gap memory", seqStep(undefined, 7, true) === "baseline");
check("next in order → next", seqStep(4, 5, false) === "next");
check("same seq → duplicate", seqStep(5, 5, false) === "duplicate");
check("older seq → duplicate", seqStep(9, 3, false) === "duplicate");
check("first time a gap is seen → refill", seqStep(4, 9, false) === "refill");
check("the same gap after one refill → accept-loss", seqStep(4, 9, true) === "accept-loss");
check("cursor 0 then seq 1 → next", seqStep(0, 1, false) === "next");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(path.join(root, "src/app/acp/acpInbox.ts"), "utf8");
check("events wait for their transcript (historyHold)", /transcriptReady\(payload\.sessionId\)[\s\S]{0,80}holdForHistory/.test(src));
check("guards run when the event is applied, not when it arrives", /deps\.accepts\(payload\.sessionId\)/.test(src));
check("dispose drains the inbox before unlistening", /flushAcpInbox\(\);\s*disposed = true;[\s\S]*unlistenAcp\?\.\(\)/.test(src));
check("a full replay page asks for the next one", /length >= REPLAY_PAGE\) drainAgain\.add/.test(src));
check("App.tsx wires the inbox instead of its own listener",
  (() => {
    const app = readFileSync(path.join(root, "src/app/App.tsx"), "utf8");
    return app.includes("startAcpInbox(") && !app.includes('listen<AcpEvent>("acp-event"');
  })());

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
