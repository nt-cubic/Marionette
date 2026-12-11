import assert from "node:assert/strict";
import { parseAcpPlanUpdate, repairUtf8Mojibake } from "../src/lib/acpPlan";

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
console.log("verify-plan-mojibake: OK");
