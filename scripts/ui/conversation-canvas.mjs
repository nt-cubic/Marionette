import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const demo = {
  type: "canvas",
  version: 1,
  title: "上线前检查",
  groups: [
    { id: "release", title: "发布检查", items: [
      { id: "health-check", title: "健康检查通过", text: "prod /health 正常", tags: ["发布", "验证"] },
      { id: "rollback-ready", title: "回滚点已确认", text: "稳定版本 v1.2.2", tags: ["发布"] },
    ] },
    { id: "follow-up", title: "后续观察", items: [
      { id: "error-rate", title: "观察错误率", text: "放量后检查 5xx", tags: ["验证", "监控"] },
    ] },
  ],
};

const bundle = await build({
  absWorkingDir: repo,
  stdin: {
    resolveDir: repo,
    loader: "tsx",
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { applyLocale } from "./src/lib/i18n.ts";
      import { SpecCard } from "./src/components/SpecCard.tsx";
      applyLocale("zh-CN").then(() => {
        window.applyCanvasLocale = applyLocale;
        const root = createRoot(document.getElementById("root"));
        window.renderSpec = (raw) => root.render(React.createElement(SpecCard, { raw }));
        window.renderSpec(JSON.stringify(${JSON.stringify(demo)}));
      });
    `,
  },
  bundle: true,
  write: false,
  external: ["*.woff2"],
  outdir: "conversation-canvas-check",
  jsx: "automatic",
  target: "es2022",
  define: { "process.env.NODE_ENV": '"production"' },
});
const js = bundle.outputFiles.find((file) => file.path.endsWith(".js")).text;
const css = bundle.outputFiles.find((file) => file.path.endsWith(".css")).text;
const browser = await chromium.launch({
  executablePath: process.env.MARIONETTE_UI_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  args: ["--disable-gpu", "--disable-background-networking", "--renderer-process-limit=2"],
});

try {
  const page = await browser.newPage({ viewport: { width: 820, height: 720 }, offline: true });
  await page.setContent('<html lang="zh"><meta charset="utf-8"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.evaluate(() => {
    window.canvasActions = [];
    window.canvasXss = 0;
    window.addEventListener("marionette:spec-action", (event) => window.canvasActions.push(event.detail));
  });
  await page.addScriptTag({ content: js });

  await page.waitForFunction(() => typeof window.renderSpec === "function");
  await page.getByText("健康检查通过", { exact: true }).waitFor();
  assert.equal(await page.getByText("观察错误率", { exact: true }).count(), 1);
  await page.getByLabel("筛选项目").fill("回滚");
  assert.equal(await page.getByText("健康检查通过", { exact: true }).count(), 0);
  assert.equal(await page.getByText("回滚点已确认", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "清除筛选" }).click();

  await page.getByRole("checkbox", { name: "选择项目: 健康检查通过" }).click();
  await page.getByRole("button", { name: "折叠画布" }).click();
  assert.equal(await page.getByRole("button", { name: "展开画布" }).getAttribute("aria-expanded"), "false");
  await page.getByRole("button", { name: "展开画布" }).click();
  assert.equal(await page.getByRole("checkbox", { name: "选择项目: 健康检查通过" }).getAttribute("aria-checked"), "true");
  await page.getByRole("button", { name: "引用到输入框" }).click();
  const actions = await page.evaluate(() => window.canvasActions);
  assert.match(actions[0], /健康检查通过/);
  assert.match(actions[0], /prod \/health 正常/);
  assert.match(actions[0], /上线前检查/);
  await page.getByLabel("筛选项目").fill("５ｘｘ");
  assert.equal(await page.locator(".md-canvas__item").count(), 1);
  await page.getByRole("button",{name:"显示隐藏的 1 项"}).click();
  assert.equal(await page.getByLabel("筛选项目").inputValue(),"");
  await page.locator(".md-canvas__group-toggle").first().click();
  await page.getByRole("button",{name:"显示隐藏的 1 项"}).click();
  assert.equal(await page.locator(".md-canvas__group-toggle").first().getAttribute("aria-expanded"),"true");
  await page.getByLabel("筛选项目").fill("发布");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByLabel("筛选项目").inputValue(),"");
  await page.evaluate((raw) => window.renderSpec(raw), JSON.stringify(demo) + "\n");
  assert.equal(await page.locator(".md-canvas__quote").isEnabled(), true, "trailing line break during streaming is harmless");
  await page.evaluate((raw) => window.renderSpec(raw), JSON.stringify({...demo,title:"Second canvas"}));
  await page.getByText("Second canvas").waitFor();
  assert.equal(await page.locator(".md-canvas__quote").isDisabled(), true, "same item IDs in a new canvas do not inherit choices");
  await page.evaluate(()=>document.getElementById("root").style.width="242px");
  await page.getByRole("checkbox").first().click();
  await page.getByLabel("筛选项目").fill("后续");
  assert(await page.locator(".md-canvas").evaluate(node=>node.scrollWidth<=node.clientWidth+1),"narrow pane");
  assert.equal(await page.evaluate(()=>window.canvasActions.length),1);

  const long = { ...demo, title:"长报告", groups:[{ id:"one",title:"项目",items:Array.from({length:100}, (_, i) =>
    ({id:"a"+i,title:"项目 " + i,text:"摘要", tags:["验证"]})) }] };
  await page.evaluate(raw => window.renderSpec(raw), JSON.stringify(long));
  await page.getByText("长报告", {exact:true}).waitFor();
  const scroller = page.locator(".md-canvas__groups");
  await scroller.evaluate(async node => { node.scrollTop = 500; await new Promise(requestAnimationFrame); });
  await page.getByRole("button", {name:"折叠画布"}).click();
  await page.getByRole("button", {name:"展开画布"}).click();
  assert.equal(await scroller.evaluate(node=>node.scrollTop),500);
  await page.getByLabel("筛选项目").fill("摘要");
  assert.equal(await scroller.evaluate(node=>node.scrollTop),0);
  await page.getByRole("button", {name:"清除筛选"}).click();
  assert(await page.getByLabel("筛选项目").evaluate(node => document.activeElement === node));

  await page.evaluate((raw) => window.renderSpec(raw), JSON.stringify({ ...demo, version: 2 }));
  await page.locator(".md-spec--pending .md-spec__src").waitFor();
  assert.equal(await page.locator(".md-spec__src").count(), 1, "unknown version falls back to readable source");

  await page.evaluate((raw) => window.renderSpec(raw), JSON.stringify(demo).replace("上线前检查", "<img src=x onerror=window.canvasXss++>"));
  await page.getByText("健康检查通过", { exact: true }).waitFor();
  assert.equal(await page.locator("img").count(), 0, "content is rendered as text");
  assert.equal(await page.evaluate(() => window.canvasXss), 0, "canvas content cannot execute HTML");

  await page.evaluate(() => window.applyCanvasLocale("en"));
  await page.getByRole("searchbox", { name: "Filter items", exact: true }).waitFor();

  await page.evaluate((raw) => window.renderSpec(raw), "{" + "x".repeat(131072));
  await page.locator(".md-spec__src").waitFor();
  console.log("Conversation canvas browser regression passed: filter, collapse/reopen, selection prefill, version fallback, plain text, raw length guard.");
} finally {
  await browser.close();
}
