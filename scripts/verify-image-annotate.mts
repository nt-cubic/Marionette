/**
 * verify-image-annotate — 添加图片时的标注窗口（2026-12-15）
 *
 * 1. 设置 → 通用 → 「添加图片时自动打开标注」：缺省开（老行为不变），写盘后
 *    所有打开着的 Composer 都收到变更；localStorage 不可用时读侧回默认值、
 *    写侧不抛但仍广播。
 * 2. Composer 只在开关打开时自动弹标注窗口（粘贴 / 拖入 / 选择文件同一条
 *    insertDroppedPaths）；关掉后图片只进输入框，点缩略图仍能打开。
 * 3. 标注窗口里回车 = 按「完成」：评论输入框（回车提交这条批注）和表单控件
 *    （取消 / 添加 / 完成 / 删除批注，各自的原生回车）不让位；只有焦点落在
 *    普通内容上才回车确认。重置裁剪后变灰的按钮不拦：真机实测 Chromium 把
 *    它的按键改投到页面（target = body），所以照样回车完成。
 *
 * 跑法：npx tsx scripts/verify-image-annotate.mts
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readAutoAnnotatePref,
  subscribeAutoAnnotate,
  writeAutoAnnotatePref,
} from "../src/lib/composerPrefs.ts";
import { enterPressesDone } from "../src/lib/imageAttachments.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

// composerPrefs reads `window` at call time, so install a minimal fake window.
class FakeStorage {
  map = new Map<string, string>();
  fail = false;
  getItem(key: string): string | null {
    if (this.fail) throw new Error("denied");
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.fail) throw new Error("denied");
    this.map.set(key, value);
  }
}
class FakeWindow extends EventTarget {
  localStorage = new FakeStorage();
}
const fakeWindow = new FakeWindow();
(globalThis as Record<string, unknown>).window = fakeWindow;

check("images stay inline by default until the user asks to annotate", () => {
  assert.equal(readAutoAnnotatePref(), false);
});

check("turning it off persists and reaches every open composer", () => {
  const seen: boolean[] = [];
  const unsubscribe = subscribeAutoAnnotate((on) => seen.push(on));
  writeAutoAnnotatePref(false);
  writeAutoAnnotatePref(true);
  unsubscribe();
  writeAutoAnnotatePref(false);
  assert.deepEqual(seen, [false, true]);
  assert.equal(fakeWindow.localStorage.map.get("marionette-auto-annotate"), "0");
  assert.equal(readAutoAnnotatePref(), false);
  writeAutoAnnotatePref(true);
  assert.equal(readAutoAnnotatePref(), true);
});

check("a locked localStorage keeps pasted images inline, write still broadcasts", () => {
  fakeWindow.localStorage.fail = true;
  const seen: boolean[] = [];
  const unsubscribe = subscribeAutoAnnotate((on) => seen.push(on));
  try {
    assert.equal(readAutoAnnotatePref(), false);
    writeAutoAnnotatePref(false);
    assert.deepEqual(seen, [false]);
    assert.equal(readAutoAnnotatePref(), false);
  } finally {
    unsubscribe();
    fakeWindow.localStorage.fail = false;
  }
});

// Minimal stand-in for Element.closest, walked over a tag/class/parent chain.
type FakeNode = { tag: string; classes: string[]; disabled?: boolean; parent?: FakeNode };
const node = (tag: string, classes: string[] = [], extra: Partial<FakeNode> = {}): FakeNode => ({
  tag,
  classes,
  ...extra,
});
const inside = (current: FakeNode | null) =>
  current && {
    closest: (selector: string) => {
      const wanted = selector.split(", ");
      for (let at: FakeNode | undefined = current; at; at = at.parent) {
        const hit = wanted.some((one) =>
          one.startsWith(".") ? at!.classes.includes(one.slice(1)) : at!.tag === one,
        );
        if (hit) return at;
      }
      return null;
    },
  };

check("Enter on plain content (window itself, the image, its overlay) presses 完成", () => {
  assert.equal(enterPressesDone(inside(node("div", ["image-annotator"]))), true);
  assert.equal(enterPressesDone(inside(node("img", ["image-annotator__img"]))), true);
  assert.equal(
    enterPressesDone(
      inside(node("span", ["image-annotator__rect"], { parent: node("div", ["image-annotator__overlay"]) })),
    ),
    true,
  );
});

check("Enter with nothing focused is ignored", () => {
  assert.equal(enterPressesDone(null), false);
});

check("the comment input keeps Enter for committing the pending mark", () => {
  const input = inside(
    node("input", ["image-annotator__comment-input"], { parent: node("div", ["image-annotator__compose"]) }),
  );
  assert.equal(enterPressesDone(input), false);
});

check("form controls keep their native Enter (取消 / 添加 / 完成 / 删除批注)", () => {
  const cancel = inside(node("button", ["project-dialog__cancel"], { parent: node("div", ["image-annotator__footer"]) }));
  const add = inside(node("button", ["project-dialog__submit"], { parent: node("div", ["image-annotator__compose-actions"]) }));
  const done = inside(node("button", ["project-dialog__submit"], { parent: node("div", ["image-annotator__footer"]) }));
  const del = inside(node("button", ["image-annotator__list-del"]));
  for (const target of [cancel, add, done, del]) {
    assert.equal(enterPressesDone(target), false);
  }
});

const composer = read("src/components/Composer.tsx");
const annotator = read("src/components/ImageAnnotator.tsx");
const settings = read("src/components/SettingsDialog.tsx");

const insertStart = composer.indexOf("const insertDroppedPaths = useCallback((paths: string[]");
const insertEnd = composer.indexOf("const insertDroppedText =", insertStart);
const insert = insertStart >= 0 && insertEnd > insertStart ? composer.slice(insertStart, insertEnd) : "";

check("insertDroppedPaths is the single place that auto-opens the annotator", () => {
  assert.ok(insert, "insertDroppedPaths body located");
  assert.equal((insert.match(/setAnnotatingId\(/g) ?? []).length, 1);
});

check("the auto-open is gated on the switch", () => {
  assert.ok(insert.includes("if (added[0] && autoAnnotate) setAnnotatingId(added[0].id);"));
  assert.ok(insert.includes("requestAnimationFrame("));
});

check("flipping the switch in 设置 reaches the composer (subscribed state, insert path rebuilt)", () => {
  assert.ok(composer.includes("useEffect(() => subscribeAutoAnnotate(setAutoAnnotate), []);"));
  assert.ok(insertEnd > insertStart);
  const dependencies = insert.match(/}, \[([^\]]+)\]\);/)?.[1].split(",").map(value => value.trim()) ?? [];
  for (const name of ["autoAnnotate", "buffer", "changeRange"]) assert.ok(dependencies.includes(name), name);
});

check("with the switch off the pill click still opens the annotator", () => {
  assert.ok(composer.includes("setAnnotatingId(image.dataset.imageId)"));
  assert.ok(read("src/lib/composerEditor.ts").includes("chip.dataset.imageId = image.id"));
});

check("the annotator listens for Enter and presses the real 完成 button", () => {
  const listenStart = annotator.indexOf("// Enter anywhere in the window presses 完成");
  const listenEnd = annotator.indexOf("}, []);", listenStart);
  const listener = annotator.slice(listenStart, listenEnd);
  assert.ok(listenStart > 0 && listenEnd > listenStart);
  assert.ok(listener.includes('if (event.key !== "Enter") return;'));
  assert.ok(listener.includes("!enterPressesDone(target)) return;"));
  assert.ok(listener.includes("event.preventDefault();"));
  assert.ok(listener.includes("doneRef.current?.click();"));
  assert.ok(annotator.includes("document.addEventListener(\"keydown\", onKey);"));
});

check("the 完成 button owns doneRef, so a disabled one stays inert under Enter", () => {
  const doneStart = annotator.indexOf("ref={doneRef}");
  const doneButton = annotator.slice(doneStart, annotator.indexOf(">", doneStart));
  assert.ok(doneStart > 0);
  assert.ok(doneButton.includes("disabled={saving || !!error || !dataUrl}"));
  assert.ok(doneButton.includes('className="project-dialog__submit"'));
});

check("设置 → 通用 exposes the switch and its search can find it", () => {
  assert.ok(settings.includes("writeAutoAnnotatePref(next);"));
  assert.ok(settings.includes('<Row title={t("prefs.autoAnnotate")} hint={t("prefs.autoAnnotateHint")}>'));
  assert.ok(settings.includes('"prefs.suggestions", "prefs.autoAnnotate", "prefs.updateTitle"'));
});

console.log(`\nimage annotate: ${passed} checks passed`);
