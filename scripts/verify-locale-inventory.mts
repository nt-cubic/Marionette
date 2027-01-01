import assert from "node:assert/strict";
import { frontendLines } from "./inventory-zh.mts";

const test = (s: string) => frontendLines("src/components/Msg.tsx", s);
assert.deepEqual(test(`// 中文注释
const r = /["'观]/u; /* 示例 */
const n = <b title="搜索">你好</b>;
const a = \`outer \${value ? \`nested \${"漏翻"}\` : "bad"}\`;
const b = <p> test{/* 中文注释 */}好了</p>;
const c = "https://example.test/"; // 注释`), [3, 4, 5]);
assert.deepEqual(test('const x = "\\u4e2d";\nconst y = <i>&#x4e2d;</i>;'), [1, 2]);
assert.deepEqual(test("const x = <b>\n   中文\n\n   第二行\n</b>;"), [2, 4]);
assert.deepEqual(test('const x = "好"; // 已有标点\nconst s = \u0060英文\n内容\u0060'), [1, 2, 3]);
assert.deepEqual(test('const r = /计划待批/; const s = "计划待批";'), [1]);
const labels = 'const a = t === "新对话";\nconst label = "新对话";';
assert.deepEqual(frontendLines("src/lib/transcript.ts", labels), [2]);
assert.deepEqual(frontendLines("src/lib/transcript.ts", labels, true), [1, 2]);
assert.deepEqual(frontendLines("src/lib/anotherFile.ts", labels), [1, 2]);
const model = 'const BUILTIN_TEMPLATES = [{members: [{role: "你是主持人", displayName: "主席"}],\n title: "这里需要翻译"}];\nconst x = {role: "未翻译"};';
assert.deepEqual(frontendLines("src/lib/councilTemplates.ts", model), [2, 3]);
assert.deepEqual(frontendLines("src/lib/mockScene.ts", 'const fixture = "示例";'), []);
assert.deepEqual(frontendLines("src/lib/mockScene.ts", 'const fixture = "示例";', true), [1]);
assert.deepEqual(frontendLines("src/lib/scene/newScene.ts", 'const s = "示例";'), [1]);
assert.deepEqual(frontendLines("src/lib/suggestions.ts", 'const zhPrefixes = ["我先"];\nconst message = ["我先"];'), [2]);
assert.deepEqual(frontendLines("src/components/ModelSettingsDialog.tsx", 'const bad = s.includes("注册失败");\nnotify("注册失败");'), [2]);
assert.throws(() => test('const a = <div>中文'), /Msg.tsx/);
console.log("PASS locale inventory: JSX, template holes, markup, escape sequences, scanner literals and model text");
