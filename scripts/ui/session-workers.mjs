import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rows = [
  { key: "wait", parentId: "parent", workerId: "wait-worker", taskId: "wait-task", kind: "agent-delegate", state: "attention", sessionId: "wait-worker", title: "Waiting for approval", goal: "Waiting for approval", agentId: "codex", detail: "Review permissions", startedAtMs: Date.now(), updatedAtMs: Date.now() },
  { key: "run-a", parentId: "parent", workerId: "run-worker-a", taskId: "run-task-a", kind: "agent-delegate", state: "running", sessionId: "run-worker-a", title: "First running task", goal: "First running task", agentId: "codex", startedAtMs: Date.now(), updatedAtMs: Date.now() },
  { key: "run-b", parentId: "parent", workerId: "run-worker-b", taskId: "run-task-b", kind: "agent-delegate", state: "running", sessionId: "run-worker-b", title: "Second running task", goal: "Second running task", agentId: "claude-code", startedAtMs: Date.now(), updatedAtMs: Date.now() },
  { key: "failed", parentId: "parent", workerId: "failed-worker", taskId: "failed-task", kind: "agent-delegate", state: "failed", sessionId: "failed-worker", title: "Failed task", goal: "Failed task", agentId: "codex", detail: "Worker disconnected", startedAtMs: Date.now(), updatedAtMs: Date.now() },
];

const bundle = await build({
  absWorkingDir: repo,
  stdin: {
    resolveDir: repo,
    loader: "tsx",
    contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { applyLocale } from "./src/lib/i18n.ts";
      import { SessionWorkers } from "./src/components/SessionWorkers.tsx";
      import "./src/styles/transcript.css";
      const initial = ${JSON.stringify(rows)};
      window.cancelCalls = 0;
      applyLocale("zh-CN").then(() => {
        function Fixture() {
          const [tasks, setTasks] = useState(initial);
          window.setTasks = setTasks;
          return React.createElement("div", { className: "composer-slot__input" },
            React.createElement(SessionWorkers, { sessionId: "parent", tasks, events: [], onOpen: () => {}, onCancel: async row => {
              window.cancelCalls += 1;
              window.cancelTask = row.taskId;
              await new Promise((resolve, reject) => { window.finishCancel = resolve; window.failCancel = reject; });
            } }),
            React.createElement("div", { className: "composer__editor", contentEditable: true, suppressContentEditableWarning: true }, "alpha beta"));
        }
        createRoot(document.getElementById("root")).render(React.createElement(Fixture));
      });
    `,
  },
  bundle: true,
  write: false,
  external: ["*.woff2"],
  outdir: "session-workers-check",
  jsx: "automatic",
  target: "es2022",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "mock-tauri-bridge",
    setup(build) {
      build.onResolve({ filter: /^@tauri-apps\/api\// }, (args) => ({ path: args.path, external: true }));
    },
  }],
});
const js = bundle.outputFiles.find((file) => file.path.endsWith(".js")).text;
const css = bundle.outputFiles.find((file) => file.path.endsWith(".css")).text;
const browser = await chromium.launch({
  executablePath: process.env.MARIONETTE_UI_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  args: ["--disable-gpu", "--disable-background-networking", "--renderer-process-limit=2", "--remote-debugging-port=0"],
});

try {
  for (const scale of [1,1.25,1.5]) {
    const view = await browser.newPage({viewport:{width:420,height:500},deviceScaleFactor:scale,offline:true});
    await view.setContent('<html lang="zh"><meta charset="utf-8"><body><div id="root" style="margin-top:330px"></div></body></html>');
    await view.addStyleTag({content:css});
    await view.addScriptTag({content:js});
    await view.waitForFunction(() => typeof window.setTasks==="function");
    await view.evaluate(rows => window.setTasks(rows.slice(1,3)),rows);
    const run = view.locator('.crew__trigger[data-state="running"]');
    await run.waitFor();
    const pixels = () => run.locator(".nine-dot-spinner__dot").evaluateAll(dots => ({
      scale:devicePixelRatio, sizes:dots.map(dot=>dot.getBoundingClientRect().width),
      pos:new Set(dots.map(dot=>Math.round(dot.getBoundingClientRect().x))).size,
      moving:dots.filter(dot=>getComputedStyle(dot).animationName==="crew-orbit").length,
      delays:dots.filter(dot=>getComputedStyle(dot).animationName==="crew-orbit")
        .map(dot=>getComputedStyle(dot).animationDelay),
    }));
    const initial = await pixels();
    assert.equal(initial.scale,scale);
    assert.equal(initial.pos,3);
    assert(initial.sizes.length===9 && initial.sizes.every(size=>size>=2.9));
    assert.equal(initial.moving,8);
    assert.equal(new Set(initial.delays).size,8);
    await run.click();
    assert.equal((await pixels()).moving,0,"expanded trigger is static");
    await view.keyboard.press("Escape");
    await view.emulateMedia({reducedMotion:"reduce"});
    assert.equal((await pixels()).moving,0);
    assert.match(await run.innerText(),/2 个运行中/);
    console.log("PASS orbit",scale,"nine dots, eight phases, static fallback");
    await view.close();
  }
  const page = await browser.newPage({ viewport: { width: 920, height: 560 }, offline: true });
  page.setDefaultTimeout(4500);
  await page.setContent('<html lang="zh"><meta charset="utf-8"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.waitForFunction(() => typeof window.setTasks === "function");
  const trigger = page.locator(".crew__trigger");
  await trigger.waitFor();
  assert.equal(await trigger.getAttribute("data-state"), "attention", "waiting work outranks failure/running in the entrance state");

  await page.evaluate(rows => window.setTasks([...rows.slice(0,3), {...rows[3],state:"done"}]), rows);
  await page.waitForFunction(() => document.querySelector(".crew__trigger")?.textContent?.includes("运行中"));
  assert.equal((await trigger.innerText()).trim(), "1 待处理 · 2 个运行中");
  await page.evaluate(rows => window.setTasks(rows), rows);
  await page.waitForFunction(() => document.querySelector(".crew__trigger")?.textContent?.includes("失败"));

  const editor = page.locator(".composer__editor");
  await editor.evaluate((element) => {
    element.focus();
    const range = document.createRange();
    range.setStart(element.firstChild, 6);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await trigger.click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.equal(await editor.evaluate((element) => document.activeElement === element), true, "pointer expansion leaves the composer focused");
  assert.equal(await editor.evaluate(() => window.getSelection().anchorOffset), 6, "composer caret is restored");
  await editor.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false", "Escape from the composer closes the expanded dock");
  assert.equal(await editor.evaluate(() => window.getSelection().anchorOffset), 6, "Escape preserves the caret");

  await trigger.click();
  await page.keyboard.insertText("继续");
  await editor.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", isComposing:true, bubbles:true})));
  assert.equal(await trigger.getAttribute("aria-expanded"), "true", "IME handles the first Escape");
  await editor.press("Escape");
  assert.equal(await editor.innerText(),"alpha 继续beta");
  assert.equal(await editor.evaluate(() => window.getSelection().anchorOffset), 8, "close keeps the updated caret");

  await trigger.focus();
  await trigger.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-worker-key")), "wait", "keyboard entry focuses highest-priority first row");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-worker-key")), "run-a");
  await page.evaluate(() => window.setTasks((current) => current.map((row) => row.key === "wait" ? { ...row, state: "done" } : row)));
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-worker-key") === "run-a");
  assert.equal(await page.locator(".crew__panel").count(), 1, "finishing the first row does not collapse or steal focus");

  await page.keyboard.press("Enter");
  await page.locator(".crew__detail").waitFor();
  assert(await page.evaluate(() => document.activeElement?.closest(".crew__panel") != null));
  await page.keyboard.press("Escape");
  await page.locator('.crew__item[data-worker-key="run-a"]:focus').waitFor();

  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.locator(".crew .is-orbit .nine-dot-spinner__dot").first().evaluate((element) => getComputedStyle(element).animationName), "none");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => document.querySelector(".crew")?.getAttribute("data-page-hidden") === "true");
  assert.equal(await page.locator(".crew .is-orbit .nine-dot-spinner__dot").first().evaluate((element) => getComputedStyle(element).animationPlayState), "paused");

  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".crew__panel"));
  assert.equal(await trigger.evaluate((element) => document.activeElement === element), true, "keyboard close restores the trigger");

  await trigger.click();
  await page.locator('.crew__row[data-state="failed"] .crew__item').click();
  assert.match(await page.locator(".crew__detail").innerText(), /Worker disconnected/, "failed work remains findable");
  assert.equal(await page.locator(".crew__danger").count(), 0, "read-only failed work has no stop action");
  await page.locator(".crew__detail footer button").first().click();
  await page.getByRole("button", { name: /收起失败提示|Dismiss failures/ }).click();
  assert.equal(await trigger.count(), 1, "dismissing a failure does not hide still-running work");

  await trigger.click();
  await page.locator('.crew__row[data-state="running"] .crew__stop').first().click();
  assert.equal(await page.locator(".crew__danger").count(), 1, "independent work asks before stopping");
  await page.evaluate(() => window.setTasks((current) => current.map((row) => row.key === "run-a" ? { ...row, state: "done" } : row)));
  await page.waitForFunction(() => document.querySelector(".crew__danger") === null);
  assert.equal(await page.evaluate(() => window.cancelCalls), 0, "a stale confirmation cannot stop a changed task");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await page.evaluate(rows => window.setTasks(rows),rows);
  for (const failed of [false,true]) {
    await trigger.click();
    await page.locator('.crew__row[data-state="running"] .crew__stop').first().click();
    await page.locator(".crew__danger").click();
    await page.waitForFunction(() => typeof window.finishCancel==="function");
    assert.equal(await page.evaluate(() => window.cancelTask), "run-task-a");
    assert(await page.evaluate(() => !!document.activeElement?.closest(".crew__panel")), "pending stop should keep keyboard focus");
    await page.keyboard.press("Escape");
    await page.locator('[data-worker-key="run-b"]').click();
    await page.evaluate(failed => {
      if (failed) window.failCancel(new Error("Stale stop error"));
      else window.finishCancel();
      delete window.finishCancel;
    },failed);
    await page.waitForFunction(() => !document.querySelector(".crew__danger"));
    await page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator(".crew__panel header strong").innerText(),"Second running task","late stop reply cannot pop a different detail");
    assert.equal(await page.locator(".crew__detail [role=alert]").count(),0,"late stop error did not attach to the wrong worker");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
  await editor.focus();
  await trigger.click();
  await page.evaluate(() => window.setTasks((current) => current.filter((row) => row.state !== "failed").map((row) => ({ ...row, state: "done" }))));
  await page.waitForFunction(() => document.querySelector(".crew__panel") === null);
  assert.equal(await editor.evaluate((element) => document.activeElement === element), true, "inactive work collapses without stealing focus");
  console.log("SessionWorkers browser regression passed: priority, composer selection/focus, keyboard entry, stable row focus, reduced motion and hidden-page pause.");
} finally {
  await browser.close();
}
