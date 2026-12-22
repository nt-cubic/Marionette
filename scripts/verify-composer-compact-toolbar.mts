/**
 * verify-composer-compact-toolbar — 窄格/窄窗底栏收成紧凑 hub
 *
 * 分屏把某一格 composer 压窄（<=580px）时，模式/权限/模型/Agent 芯片收进
 * hub（滑杆 + 当前模型名）；回到 >=640px 再展开（60px 滞回）。容器查询保
 * 分屏首帧，JS 滞回保稳定。贴边停靠 2026-12-03 已删：compact 只剩宽度
 * 一条路（`compactByWidth`），`dock.css` 不存在了——别再把它读回来。
 *
 * 跑法：npx tsx scripts/verify-composer-compact-toolbar.mts
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const composer = readFileSync(join(root, "src/components/Composer.tsx"), "utf8");
const css = readFileSync(join(root, "src/styles/stream-cards.css"), "utf8");
const classicComposerCss = readFileSync(join(root, "src/styles/v2/composer.css"), "utf8");

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

check(
  "enter/exit thresholds exist (hysteresis)",
  composer.includes("COMPACT_TOOLBAR_ENTER_PX = 580") &&
    composer.includes("COMPACT_TOOLBAR_EXIT_PX = 640"),
);

check(
  "JS measures this composer, not the window",
  composer.includes("compactByWidth") &&
    composer.includes("el.getBoundingClientRect().width") &&
    composer.includes("new ResizeObserver"),
);

check(
  "compact is width-only (edge docking is gone)",
  composer.includes("const compactToolbar = compactByWidth;") &&
    !composer.includes("docked || compactByWidth") &&
    composer.includes('compactToolbar ? "is-compact" : ""'),
);

check(
  "hub is always in the tree (container query first paint)",
  composer.includes("composer-menu-anchor--hub") &&
    !composer.includes("{compactToolbar && (") &&
    composer.includes('className="composer-compact-hub"'),
);

check(
  "chips stay in the tree so menus still open from hub rows",
  composer.includes("composer-mode-chip") &&
    composer.includes("composer-select--model") &&
    composer.includes("composer-select--agent") &&
    !composer.includes("{!compactToolbar && ("),
);

check(
  "container-type on .composer + named container query",
  css.includes("container-type: inline-size") &&
    css.includes("container-name: composer") &&
    css.includes("@container composer (max-width: 580px)"),
);

check(
  "hub hidden until compact; chips hidden in compact",
  css.includes(".composer-menu-anchor--hub") &&
    css.includes("display: none") &&
    css.includes(".composer.is-compact .composer-menu-anchor--hub") &&
    css.includes(".composer.is-compact .composer-mode-chip") &&
    css.includes(".composer.is-compact .composer-select--model") &&
    css.includes(".composer.is-compact .composer-select--agent"),
);

check(
  "no stylesheet re-introduces a dock-mode chip path (single is-compact route)",
  readdirSync(join(root, "src/styles"))
    .filter((file) => file.endsWith(".css"))
    .every((file) => !readFileSync(join(root, "src/styles", file), "utf8").includes(".dock-mode")),
);

check(
  "container query uses a stronger chip selector than .composer-select",
  css.includes(".composer-select.composer-select--model") &&
    css.includes(".composer-select.composer-select--agent"),
);

check(
  "classic wait/queue button keeps its label horizontal",
  /\.composer\s+\.send-button--wait\s*\{[^}]*width:\s*auto;[^}]*white-space:\s*nowrap;/s.test(
    classicComposerCss,
  ),
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\ncomposer compact toolbar: all checks passed");
