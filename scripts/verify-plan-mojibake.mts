import assert from "node:assert/strict";
import { parseAcpPlanUpdate } from "../src/lib/acpPlan";
import { repairUtf8Mojibake } from "../src/lib/utf8Mojibake";

const cp1252Dec = new TextDecoder("windows-1252");
const latin1Dec = new TextDecoder("iso-8859-1");
const enc = new TextEncoder();

for (const orig of [
  "用 Node 跑代码，检查 README、HUD 与测试",
  "更新 README，补充玩法与安装说明",
  "テストを実行して確認する",
]) {
  const bytes = enc.encode(orig);
  const m1252 = cp1252Dec.decode(bytes);
  const mLatin = latin1Dec.decode(bytes);
  assert.equal(repairUtf8Mojibake(m1252), orig, `cp1252 roundtrip failed for: ${orig}`);
  assert.equal(repairUtf8Mojibake(mLatin), orig, `latin1 roundtrip failed for: ${orig}`);
}

for (const safe of [
  "Run tests & update README",
  "café naïve résumé über",
  "正常中文任务，包含 HUD 和 README",
  "日本語のタスク確認",
  "Wait… done!",
]) {
  assert.equal(repairUtf8Mojibake(safe), safe, `must not alter: ${safe}`);
}

const parsed = parseAcpPlanUpdate({
  params: {
    update: {
      sessionUpdate: "plan",
      entries: [
        { content: cp1252Dec.decode(enc.encode("用 Node 验证构建")), status: "in_progress" },
      ],
    },
  },
});
assert.equal(parsed?.[0]?.content, "用 Node 验证构建");

// Repair happens before `trim()`: `传` ends in the byte 0xA0 (NBSP), which a
// trim-first pipeline cuts off and leaves unrepairable. A whitespace-only field
// still falls through to the next one.
const latin1 = (text: string) => Array.from(enc.encode(text), (byte) => String.fromCharCode(byte)).join("");
const order = parseAcpPlanUpdate({
  params: {
    update: {
      sessionUpdate: "plan",
      entries: [
        { content: latin1("把构建产物回传"), status: "pending" },
        { content: "   ", text: cp1252Dec.decode(enc.encode("回退到 text 字段")), status: "pending" },
      ],
    },
  },
});
assert.equal(order?.[0]?.content, "把构建产物回传");
assert.equal(order?.[1]?.content, "回退到 text 字段");
console.log("verify-plan-mojibake: OK");
