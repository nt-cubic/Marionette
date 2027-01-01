// Offline Vite scene, rendered by an isolated browser. No Tauri runtime or credentials.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright-core");

const server = await createServer({
  server: { host: "127.0.0.1", port: 5295, strictPort: false, open: false, hmr: false, watch: null },
  logLevel: "error",
});
let browser;
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({
    executablePath: process.env.MARIONETTE_UI_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true, args: ["--disable-background-networking", "--disable-sync", "--no-first-run"],
  });
  for (const [style, scheme, width] of [["classic", "light", 1360], ["relaxed", "dark", 960]]) {
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width, height: 740 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    await page.addInitScript(([style, scheme]) => {
      localStorage.setItem("marionette-style", style);
      localStorage.setItem("marionette-scheme", scheme);
      localStorage.setItem("marionette-language", "zh-CN");
    }, [style, scheme]);
    page.setDefaultTimeout(6000);
    await page.goto(origin + "/?scene=ref", { waitUntil: "domcontentloaded", timeout: 40000 });
    const first = s => page.locator(s).first();
    const key = value => page.keyboard.press(value);
    const row = page.locator(".project-tree .session-row").filter({ hasText: /vitest/i }).first();
    await row.waitFor({timeout: 26000});
    await row.click();
    const trigger = first(".crew__trigger");
    const field = first(".composer__editor");
    const draft = "继续核对文档，不要发送。";
    await trigger.waitFor();
    assert.equal(await first(".rail-toggle--right").getAttribute("aria-expanded"), "false");
    // Open the dock while reading an older reply with a long, partly selected
    // draft. Exercise the actual composer and Escape handlers together.
    const longText = "先看兼容性，再一起核对中文路径。".repeat(45);
    await page.setViewportSize({ width, height: 570 });
    await field.click();
    await page.keyboard.insertText(longText);
    await page.waitForFunction(() => {
      const list = document.querySelector(".event-list");
      return list.scrollHeight > list.clientHeight + 50;
    });
    await field.evaluate(el => {
      const list = document.querySelector(".event-list");
      list.dispatchEvent(new WheelEvent("wheel", {bubbles:true,deltaY:-300}));
      list.scrollTop = 28;
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      window.getSelection().setBaseAndExtent(text, 11, text, 4);
      el.scrollTop = 0;
    });
    await page.waitForFunction(() => Math.abs(document.querySelector(".event-list").scrollTop-28)<2);
    const geometry = () => field.evaluate(el => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const list = document.querySelector(".event-list");
      const selection = window.getSelection();
      const send = bounds(".composer-menu-anchor--send");
      const panel = document.querySelector(".crew__panel")?.getBoundingClientRect();
      return {top:list.scrollTop, height:list.clientHeight, editor:el.scrollTop,
        selection:selection.toString(), anchor:selection.anchorOffset, focus:selection.focusOffset,
        focused:el===document.activeElement, sendY:send.top, panel:panel && [panel.top,panel.bottom],
        visible:send.bottom<=innerHeight+1 && (!panel || panel.top>=0 && panel.bottom<=send.top)};
    });
    const before = await geometry();
    assert(before.focused && before.selection.length===7 && before.anchor>before.focus);
    await trigger.click();
    await first(".crew__panel").waitFor();
    const during = await geometry();
    assert(during.visible,JSON.stringify(during));
    assert.deepEqual({...during,panel:undefined},before,"opening preserves the reading position and backward selection");
    await key("Escape");
    await first(".crew__panel").waitFor({state:"hidden"});
    assert.deepEqual(await geometry(),before,"Esc closes only the dock");
    assert.equal(await field.innerText(),longText);
    console.log("PASS long draft",style,width,JSON.stringify(during));
    await key("Control+a");
    await page.keyboard.insertText(draft);
    await page.setViewportSize({ width, height: 740 });
    assert.equal(await field.innerText(), draft, "draft accepted");
    const editor = await field.elementHandle();
    const chip = await trigger.boundingBox();
    const composer = await first(".composer").boundingBox();
    assert(Math.abs(chip.y + chip.height - composer.y) <= 2, "task trigger joins the composer");
    assert.equal(await first(".crew .nine-dot-spinner__dot").evaluate(el => getComputedStyle(el).animationName), "none");
    await trigger.focus();
    await key("ArrowUp");
    await first(".crew__item:focus").waitFor();
    assert.equal(await page.locator(".crew__item").count(), 2);
    const workerKeys = () => page.locator(".crew__item").evaluateAll(items => items.map(el => el.dataset.workerKey));
    const vitestWorkers = await workerKeys();
    await key("ArrowDown");
    await key("Enter");
    await first(".crew__detail").waitFor();
    await key("Escape");
    await first(".crew__stop").click();
    await first(".crew__danger").waitFor();
    await key("Escape");
    await key("Escape");
    assert(await trigger.evaluate(el => el === document.activeElement));
    await trigger.click();
    await field.click();
    await first(".crew__panel").waitFor({ state: "hidden" });
    assert.equal(await field.innerText(), draft, "worker keyboard actions keep the draft");
    await first(".rail-toggle--left").click();
    assert.equal(await field.innerText(), draft, "collapsing the rail keeps the draft");
    // Put the viewport in the middle of the conversation, away from the live tail.
    await page.setViewportSize({ width, height: 516 });
    const history = first(".event-list");
    await page.waitForFunction(() => {
      const el = document.querySelector(".event-list");
      return el && el.scrollHeight > el.clientHeight + 55;
    });
    await history.evaluate(el => { el.scrollTop = 21; });
    await page.waitForFunction(() => Math.abs(document.querySelector(".event-list").scrollTop - 21) < 2);
    await first(".app-dock__settings").click();
    await first(".prefs-styles").waitFor();
    assert.equal(await field.textContent(), draft, "draft retained behind settings");
    assert.equal(await page.locator('[aria-modal="true"]').count(), 0);
    assert.equal(await first(".workspace-grid").evaluate(el => el.inert), true);
    assert.equal(await first(".workspace-grid").isVisible(), false);
    assert((await first(".settings-workspace").boundingBox()).width >= width - 80);
    await first(".settings-titlebar__brand button").click();
    await first(".prefs-nav-column").waitFor({ state: "hidden" });
    await key("Control+k");
    const search = first(".prefs-search input");
    await first(".prefs-search input:focus").waitFor();
    assert(await search.evaluate(el => el === document.activeElement));
    await search.fill("agent");
    await key("Escape");
    assert.equal(await search.inputValue(), "");
    assert.equal(await field.textContent(), draft, "search and Escape are isolated from the composer");
    await key("Control+w");
    await first(".settings-workspace").waitFor({ state: "detached" });
    await field.waitFor({ state: "visible" });
    assert(await editor.evaluate(el => el.isConnected), "returning keeps the mounted editor");
    assert.equal(await field.innerText(), draft);
    assert(Math.abs((await history.evaluate(el => el.scrollTop)) - 21) < 2, "reading position restored");
    await page.setViewportSize({ width, height: 740 });
    await key("Control+,");
    await first(".prefs-return").click();
    await first(".rail-toggle--left").click();
    const picker = first(".project-tab-filter__trigger");
    await picker.click();
    const option = label => page.locator(".project-tab-filter__option").filter({hasText: label}).first();
    const other = option("Marionette");
    const rect = await other.boundingBox();
    assert(rect && rect.x >= 0 && rect.x + rect.width <= width);
    await other.click();
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__trigger")?.textContent.includes("Marionette"));
    assert.equal(await page.locator(".editor-tab").filter({hasText:/vitest/i}).count(), 0);
    assert(!((await field.innerText()).includes(draft)), "no cross-project draft leakage");
    await picker.click();
    await option("demo-app").click();
    await page.waitForFunction(text => document.querySelector(".composer__editor")?.innerText.includes(text), draft);
    await trigger.waitFor();
    await key("Control+1");
    await page.waitForFunction(() => /greet/.test(document.querySelector(".editor-tab.is-active")?.innerText ?? ""));
    await key("Control+3");
    await trigger.waitFor();
    assert.equal(await field.innerText(), draft);
    await picker.click();
    await first(".project-tab-filter__search").fill("Marionette");
    await key("Escape");
    await first(".project-tab-filter__trigger:focus").waitFor();
    await picker.click();
    assert.equal(await first(".project-tab-filter__search").inputValue(), "");
    await key("Escape");
    await key("Control+w");
    await page.locator(".editor-tab").filter({ hasText: /vitest/i }).first().waitFor({ state: "detached" });
    assert.match(await picker.innerText(), /demo-app/i, "closing a tab retains its project");
    await trigger.click();
    await first(".crew__item").waitFor();
    assert((await workerKeys()).every(key => !vitestWorkers.includes(key)), "other conversations have their own workers");
    assert.deepEqual(errors, []);
    console.log("PASS", style, scheme, width, "task focus, attached progress, settings, project switching, scroll and draft restoration");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
