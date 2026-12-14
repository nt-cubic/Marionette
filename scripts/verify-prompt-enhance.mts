/**
 * 「增强提示词」 contract and prompt assets.
 *
 * Two sides must agree:
 * - `src/lib/cheapText.ts` (settings normalization, IPC wrapper, input cap)
 * - `src-tauri/src/cheap_text/enhance.rs` (caps, prompt discipline, fences)
 *
 * The WorkBuddy baseline prompt is deliberately NOT shipped (it inflates short
 * drafts ~12x, invents requirements, and its text is not ours to redistribute).
 * That decision is pinned here so nobody "restores" it by accident.
 *
 * Run: npx tsx scripts/verify-prompt-enhance.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CHEAP_TEXT_SETTINGS,
  PROMPT_ENHANCE_INPUT_CHAR_CAP,
  cheapTextViewToDraft,
  enhancePromptDraft,
  normalizeCheapTextDraft,
  normalizePromptEnhanceDraft,
} from "../src/lib/cheapText.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rust = readFileSync(
  path.join(root, "src-tauri/src/cheap_text/enhance.rs"),
  "utf8",
);
const rustConfig = readFileSync(
  path.join(root, "src-tauri/src/cheap_text.rs"),
  "utf8",
);

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log("prompt-enhance");

check("a model id without a source override is cleared", () => {
  assert.deepEqual(normalizePromptEnhanceDraft({ source: " ", model: "m" }), {
    enabled: true,
    source: "",
    model: "",
  });
  assert.deepEqual(
    normalizePromptEnhanceDraft({ enabled: false, source: " glm ", model: "glm-4-flash" }),
    { enabled: false, source: "glm", model: "glm-4-flash" },
  );
});

check("settings normalization keeps and trims the nested block", () => {
  const draft = normalizeCheapTextDraft({
    ...DEFAULT_CHEAP_TEXT_SETTINGS,
    source: "deepseek",
    model: "deepseek-chat",
    promptEnhance: { enabled: true, source: " glm ", model: " glm-4-flash " },
  });
  assert.equal(draft.promptEnhance.source, "glm");
  assert.equal(draft.promptEnhance.model, "glm-4-flash");
  assert.equal(
    cheapTextViewToDraft(draft).promptEnhance.model,
    "glm-4-flash",
    "the dialog round-trip must not drop the override",
  );
});

check("the input cap mirror matches the Rust constant", () => {
  const match = /const INPUT_CHAR_CAP: usize = ([\d_]+);/.exec(rust);
  assert.ok(match, "INPUT_CHAR_CAP not found in enhance.rs");
  const rustCap = Number(match[1].replaceAll("_", ""));
  assert.equal(PROMPT_ENHANCE_INPUT_CHAR_CAP, rustCap);
});

check("the Rust view is camelCase for this wrapper", () => {
  assert.ok(rustConfig.includes("#[serde(rename_all = \"camelCase\")]"));
  assert.ok(rustConfig.includes("pub effective_source"));
  assert.ok(rustConfig.includes("pub effective_model"));
  assert.ok(rustConfig.includes("pub prompt_enhance"));
});

check("the shipped discipline keeps both assumption markers", () => {
  assert.ok(rust.includes("（假定："), "Chinese assumption marker missing");
  assert.ok(rust.includes("(assumed: ...)"), "English assumption marker missing");
  assert.ok(rust.includes("(TBD: ...)"), "TBD marker missing");
});

check("the draft is fenced and the fence is neutralised from inside", () => {
  assert.ok(rust.includes("<<<DRAFT_TO_REWRITE>>>"));
  assert.ok(rust.includes("ignore these rules"));
  assert.ok(rust.includes("<<< END_DRAFT_TO_REWRITE >>>"));
});

check("the WorkBuddy baseline prompt is not shipped", () => {
  assert.ok(
    !rust.includes("You are a Prompt Engineering Expert"),
    "the reverse-engineered baseline must stay out of the product",
  );
});

check("empty and over-long drafts fail before any runtime call", async () => {
  const empty = await enhancePromptDraft("   ");
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "empty");
  const tooLong = await enhancePromptDraft("字".repeat(PROMPT_ENHANCE_INPUT_CHAR_CAP + 1));
  assert.equal(tooLong.code, "too_long");
});

check("no desktop runtime degrades to a value, not a throw", async () => {
  const result = await enhancePromptDraft("帮我看看这个组件");
  assert.equal(result.ok, false);
  assert.equal(result.code, "disabled");
});

console.log(`\n${passed} checks passed`);
