/**
 * Session-title smoke test.
 *
 * Run: npx tsx scripts/title-smoke.mts
 *
 * Both preambles below are the real strings Marionette injects
 * (`sessionHistory.ts` and `context_inventory.rs`), plus the shared-memory
 * card header (`memory.rs`). An agent titles a conversation from its first
 * prompt, so it hands one of these back — which is how a whole shelf of
 * dialogs became "[Marionette — …" and then "<marionette-memory> 以下是用户…
 */
import assert from "node:assert/strict";
import { t } from "../src/lib/i18n.ts";
import {
  isInjectedPromptText,
  parseTranscriptEvents,
  stripInjectedPromptText,
  titleFromUserText,
} from "../src/lib/transcript.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const HISTORY_PREAMBLE = [
  "[Marionette — prior conversation in this dialog]",
  "The UI has history from earlier in this thread. Your ACP session was freshly started",
  "(e.g. app restart), so you do NOT have this context yet. Treat the following as",
  "what already happened. Continue naturally; do not claim the history is empty.",
  "",
  "User: 帮我把用量面板修一下",
].join("\n");

const SKILLS_PREAMBLE =
  "[Marionette — skills available in this project]\n" +
  "These are instruction files on this machine. If one matches the task, read its " +
  "SKILL.md first and follow it. Ignore the rest.\n\n- **agent-reach**";

// memory.rs compose_card 的开头，以及 Grok 按首条 prompt 截断出来的标题形态。
const MEMORY_PREAMBLE =
  "<marionette-memory>\n" +
  "以下是用户的长期偏好与事实（Marionette 跨 agent 共享记忆，均经用户确认）。\n";

const AGENTS_PREAMBLE =
  "# AGENTS.md instructions for D:\\Myself\\Marionette\n" +
  "<INSTRUCTIONS>\n# Marionette\n</INSTRUCTIONS>";

const ENVIRONMENT_PREAMBLE =
  "<environment_context>\n" +
  "<cwd>D:\\Myself\\Marionette</cwd>\n" +
  "</environment_context>";

console.log("injected preambles are refused as titles");
check("both headers are recognised", () => {
  assert.equal(isInjectedPromptText(HISTORY_PREAMBLE), true);
  assert.equal(isInjectedPromptText(SKILLS_PREAMBLE), true);
});
check("the agent's truncated copy is recognised too", () => {
  assert.equal(isInjectedPromptText("[Marionette — prior conversation in this dialo…"), true);
  assert.equal(isInjectedPromptText("[Marionette — skills available in this pro…"), true);
});
check("the memory card and its truncated title are recognised", () => {
  assert.equal(isInjectedPromptText(MEMORY_PREAMBLE), true);
  assert.equal(
    isInjectedPromptText("<marionette-memory> 以下是用户的长期偏好与事实（Marionette 跨…"),
    true,
  );
});
check("Codex Desktop context cards are recognised", () => {
  assert.equal(isInjectedPromptText(AGENTS_PREAMBLE), true);
  assert.equal(isInjectedPromptText(ENVIRONMENT_PREAMBLE), true);
  assert.equal(
    isInjectedPromptText("<recommended_plugins>\n- plugin\n</recommended_plugins>"),
    true,
  );
});
check("Grok context wrappers are recognised", () => {
  assert.equal(isInjectedPromptText("<user_info>machine</user_info>"), true);
  assert.equal(isInjectedPromptText("<rules>rules</rules>"), true);
  assert.equal(isInjectedPromptText("<system-reminder>notice</system-reminder>"), true);
});
check("ordinary brackets and prose are not mistaken for it", () => {
  assert.equal(isInjectedPromptText("[urgent] fix the usage bar"), false);
  assert.equal(isInjectedPromptText("Marionette — a normal message"), false);
  assert.equal(isInjectedPromptText("我想看看 [Marionette] 这个名字"), false);
  assert.equal(isInjectedPromptText("把 <marionette-memory> 的注入修一下"), false);
});

console.log("\ntitles come from what the user typed");
check("a short message is its own title", () => {
  assert.equal(titleFromUserText("修一下用量面板"), "修一下用量面板");
});
check("a long message is cut to 46 characters plus an ellipsis", () => {
  const long =
    "帮我把用量面板的 Grok 数字核对一下，另外看看 Claude 和 Codex 的额度是不是也有同样的问题";
  const title = titleFromUserText(long);
  assert.equal([...title].length, 47);
  assert.equal(title.endsWith("…"), true);
});
check("automatic titles never split a surrogate or a joined emoji", () => {
  const prefix = "中".repeat(45);
  for (const glyph of ["🌙", "👩‍💻", "a\u0301"]) {
    assert.equal(titleFromUserText(prefix + glyph + "更多内容"), prefix + glyph + "…");
    assert.equal(titleFromUserText(prefix + glyph), prefix + glyph);
  }
});
check("whitespace collapses onto one line", () => {
  assert.equal(titleFromUserText("第一行\n\n第二行"), "第一行 第二行");
});
check("the real prompt after an injected block is kept", () => {
  assert.equal(
    stripInjectedPromptText(
      "<marionette-memory>remember</marionette-memory>\nFix the refresh button",
    ),
    "Fix the refresh button",
  );
  assert.equal(
    stripInjectedPromptText(
      "<user_query>\n<marionette-memory>remember</marionette-memory>Actual request\n</user_query>",
    ),
    "Actual request",
  );
});
check("empty text still falls back to the placeholder", () => {
  assert.equal(titleFromUserText("   \n  "), t("app.newConversation"));
});

console.log("\nrepair reads the first typed message out of the transcript");
check("the first typed message becomes the label", () => {
  const events = parseTranscriptEvents([
    { type: "assistant_message", sessionId: "s1", text: "好的", createdAt: "2026-10-08T10:00:00Z" },
    { type: "user_message", sessionId: "s1", text: "把用量面板核对一下", createdAt: "2026-10-08T10:00:01Z" },
  ]);
  const first = events.find(
    (event) => event.type === "user_message" && !isInjectedPromptText(event.text),
  );
  assert.ok(first && first.type === "user_message");
  assert.equal(titleFromUserText(first.text), "把用量面板核对一下");
});
check("a transcript holding only the preamble yields no label", () => {
  const events = parseTranscriptEvents([
    { type: "user_message", sessionId: "s1", text: HISTORY_PREAMBLE, createdAt: "2026-10-08T10:00:00Z" },
  ]);
  const first = events.find(
    (event) => event.type === "user_message" && !isInjectedPromptText(event.text),
  );
  assert.equal(first, undefined);
});

console.log(`\n${passed} checks passed.`);
