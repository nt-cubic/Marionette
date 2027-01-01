import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const bundle = await build({
  absWorkingDir: repo,
  entryPoints: ["src/attention.tsx"],
  bundle: true,
  write: false,
  external: ["*.woff2"],
  outdir: "attention-popup-check",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "mock-tauri-ipc",
      setup(build) {
        build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: "mock:tauri-ipc",
          namespace: "mock",
        }));
        build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export const invoke = (command, args) => window.fakeIPC(command, args)",
        }));
      },
    },
  ],
});
const js = bundle.outputFiles.find((file) => file.path.endsWith(".js")).text;
const css = bundle.outputFiles.find((file) => file.path.endsWith(".css")).text;

const browser = await chromium.launch({
  executablePath:
    process.env.MARIONETTE_UI_BROWSER ??
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  args: ["--disable-gpu", "--disable-background-networking", "--renderer-process-limit=2"],
});

async function makePage(initialView) {
  const page = await browser.newPage({ viewport: { width: 400, height: 236 }, offline: true });
  await page.route("http://attention.test/", route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><html lang="zh"><meta charset="utf-8"><body><div id="root"></div></body></html>',
  }));
  await page.goto("http://attention.test/");
  await page.addStyleTag({ content: css });
  await page.evaluate((view) => {
    window.popupState = { revision: 1, view };
    window.respondCalls = [];
    window.focusCalls = 0;
    window.focusArgs = [];
    window.failRespond = false;
    window.holdRespond = false;
    window.pendingResponses = [];
    window.pendingStateReads = [];
    window.fakeIPC = (command, args) => {
      if (command === "attention_popup_state") {
        if (window.holdNextStateRead) {
          window.holdNextStateRead = false;
          return new Promise((resolve) => window.pendingStateReads.push(resolve));
        }
        return Promise.resolve(window.popupState);
      }
      if (command === "attention_popup_respond") {
        window.respondCalls.push(args);
        if (window.holdRespond) {
          return new Promise((resolve, reject) => window.pendingResponses.push({ resolve, reject }));
        }
        if (window.failRespond || args.requestId !== window.popupState.view?.requestId) {
          return Promise.reject(new Error("stale or failed response"));
        }
        window.popupState = { revision: window.popupState.revision + 1, view: null };
        return Promise.resolve();
      }
      if (command === "attention_popup_focus") {
        window.focusCalls += 1;
        window.focusArgs.push(args);
        if (window.failFocus || args.requestId !== window.popupState.view?.requestId) {
          return Promise.reject(new Error("打开对话失败，请重试"));
        }
        window.popupState = { revision: window.popupState.revision + 1, view: null };
        return Promise.resolve();
      }
      return Promise.reject(new Error(`unexpected command: ${command}`));
    };
  }, initialView);
  await page.addScriptTag({ content: js });
  return page;
}

const view = (requestId, title = requestId, kind = "permission") => ({
  requestId,
  kind,
  title,
  detail: "isolated regression prompt",
  options: [{ index: 0, label: kind === "question" ? "Use option" : "Allow once", kind: kind === "question" ? "option" : "allow_once" }],
  canSkip: kind === "question",
  skipLabel: "Skip",
  hint: "Regression fixture",
  openLabel: "Open main window",
});

try {
  {
    const page = await makePage(view("question-a", "question-a", "question"));
    const buttons = page.locator("button.attention__btn");
    await buttons.first().waitFor();
    await buttons.last().click();
    await page.locator(".attention--empty").waitFor();
    assert.deepEqual(await page.evaluate(() => window.respondCalls[0]), { requestId: "question-a", action: "skip" });
    await page.close();
  }

  {
    const page = await makePage(view("request-a"));
    const action = page.locator("button.attention__btn").first();
    await action.waitFor();
    assert.equal(await action.isEnabled(), true);
    await action.click();
    await page.locator(".attention--empty").waitFor();

    await page.evaluate(() => {
      window.popupState = { revision: 3, view: {
        requestId: "request-b", kind: "permission", title: "request-b", detail: "next request",
        options: [{ index: 0, label: "Allow once", kind: "allow_once" }], canSkip: false,
        skipLabel: "Skip", hint: "Regression fixture", openLabel: "Open main window",
      } };
    });
    await page.locator('[aria-label="request-b"]').waitFor();
    assert.equal(await action.isEnabled(), true, "a successful response must not leave the reused popup busy");
    assert.deepEqual(await page.evaluate(() => window.respondCalls[0]), { requestId: "request-a", action: "0" });
    await page.locator("button.attention__open").click();
    assert.equal(await page.evaluate(() => window.focusCalls), 1, "Open Marionette dispatches the explicit main-window navigation action");
    assert.deepEqual(await page.evaluate(() => window.focusArgs[0]), { requestId: "request-b" });
    await page.close();
  }

  // A is answered in the main window while a response is pending. An updated
  // snapshot of the same request must not unlock an in-flight submission.
  {
    const page = await makePage(view("main-answer"));
    await page.locator('[aria-label="main-answer"]').waitFor();
    await page.evaluate(() => { window.holdRespond = true; });
    await page.locator("button.attention__btn").first().click();
    await page.evaluate(() => { window.popupState = { revision: 2, view: window.popupState.view }; });
    await page.waitForTimeout(500);
    assert.equal(await page.locator("button.attention__btn").first().isDisabled(), true);
    await page.evaluate(() => { window.popupState = { revision: 3, view: null }; });
    await page.locator(".attention--empty").waitFor();
    await page.evaluate(() => window.pendingResponses[0].reject(new Error("already answered")));
    await page.waitForTimeout(50);
    assert.equal(await page.locator(".attention__error").count(), 0);
    assert.equal(await page.evaluate(() => window.respondCalls.length), 1);
    await page.close();
  }

  {
    const page = await makePage(view("request-a"));
    const action = page.locator("button.attention__btn").first();
    await action.waitFor();
    await page.evaluate(() => { window.failRespond = true; });
    await action.click();
    await page.locator(".attention__error").waitFor();
    assert.equal(await action.isEnabled(), true, "a failed response must be retryable");

    await page.evaluate(() => {
      window.failRespond = false;
      window.popupState = { revision: 2, view: {
        requestId: "request-b", kind: "permission", title: "request-b", detail: "next request",
        options: [{ index: 0, label: "Allow once", kind: "allow_once" }], canSkip: false,
        skipLabel: "Skip", hint: "Regression fixture", openLabel: "Open main window",
      } };
    });
    await page.locator('[aria-label="request-b"]').waitFor();
    assert.equal(await page.locator(".attention__error").count(), 0, "a new request clears stale errors");
    assert.equal(await action.isEnabled(), true);
    await page.close();
  }

  {
    const page = await makePage(view("request-a"));
    const action = page.locator("button.attention__btn").first();
    await action.waitFor();
    await page.evaluate(() => { window.holdNextStateRead = true; });
    await page.waitForTimeout(450);
    await page.evaluate(() => {
      window.popupState = { revision: 2, view: {
        requestId: "request-b", kind: "permission", title: "request-b", detail: "newer read",
        options: [{ index: 0, label: "Allow once", kind: "allow_once" }], canSkip: false,
        skipLabel: "Skip", hint: "Regression fixture", openLabel: "Open main window",
      } };
    });
    await page.locator("button.attention__open").click();
    assert.deepEqual(await page.evaluate(() => window.focusArgs.at(-1)), { requestId: "request-a" }, "main-window focus carries the prompt identity too");
    await action.click();
    await page.locator(".attention__error").waitFor();
    assert.deepEqual(await page.evaluate(() => window.respondCalls.at(-1)), { requestId: "request-a", action: "0" }, "a stale button carries its original request identity");
    await page.locator('[aria-label="request-b"]').waitFor();
    await page.evaluate(() => window.pendingStateReads.forEach((resolve) => resolve({
      revision: 1,
      view: { requestId: "request-a", kind: "permission", title: "request-a", detail: "late read",
        options: [{ index: 0, label: "Allow once", kind: "allow_once" }], canSkip: false,
        skipLabel: "Skip", hint: "Regression fixture", openLabel: "Open main window" },
    })));
    await page.waitForTimeout(80);
    assert.equal(await page.locator('[aria-label="request-b"]').count(), 1, "late poll responses cannot restore an older prompt");

    await page.locator("button.attention__btn").first().click();
    await page.locator(".attention--empty").waitFor();
    assert.deepEqual(await page.evaluate(() => window.respondCalls.at(-1)), { requestId: "request-b", action: "0" });
    await page.close();
  }

  // The attention webview is reused. Exercise the real buttons on two
  // consecutive one-choice permission and question prompts, plus a rejected
  // first submission followed by a successful retry for each prompt family.
  for (const kind of ["permission", "question"]) {
    {
      const firstId = `${kind}-first`;
      const secondId = `${kind}-second`;
      const page = await makePage(view(firstId, firstId, kind));
      page.setDefaultTimeout(4500);
      const action = page.locator("button.attention__btn").first();
      await page.locator(`[aria-label="${firstId}"]`).waitFor();
      await action.click();
      await page.locator(".attention--empty").waitFor();
      await page.evaluate((next) => { window.popupState = { revision: 3, view: next }; }, view(secondId, secondId, kind));
      await page.locator(`[aria-label="${secondId}"]`).waitFor();
      assert.equal(await action.isEnabled(), true, `${kind} prompt B is enabled after prompt A succeeds`);
      await action.click();
      await page.locator(".attention--empty").waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.respondCalls),
        [firstId, secondId].map((requestId) => ({ requestId, action: "0" })),
        `${kind} prompts A and B both commit their selected action`,
      );
      await page.close();
    }

    {
      const requestId = `${kind}-retry`;
      const page = await makePage(view(requestId, requestId, kind));
      page.setDefaultTimeout(4500);
      const action = page.locator("button.attention__btn").first();
      await action.waitFor();
      await page.evaluate(() => { window.failRespond = true; });
      await action.click();
      await page.locator(".attention__error").waitFor();
      assert.equal(await action.isEnabled(), true, `${kind} retry stays enabled after failure`);
      await page.evaluate(() => { window.failRespond = false; });
      await action.click();
      await page.locator(".attention--empty").waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.respondCalls),
        [
          { requestId, action: "0" },
          { requestId, action: "0" },
        ],
        `${kind} request succeeds after its first submission fails`,
      );
      await page.close();
    }
  }

  // B replaces an unanswered A; a late failure from A must neither submit B
  // nor unlock or show an error for B while B's own submission is in flight.
  {
    const page = await makePage(view("request-a"));
    await page.locator('[aria-label="request-a"]').waitFor();
    await page.evaluate(() => { window.holdRespond = true; });
    await page.evaluate(() => {
      const button = document.querySelector("button.attention__btn");
      button.click();
      button.click();
    });
    assert.equal(await page.evaluate(() => window.respondCalls.length), 1, "double click submits A once");
    await page.evaluate((next) => { window.popupState = { revision: 2, view: next }; }, view("request-b"));
    await page.locator('[aria-label="request-b"]').waitFor();
    await page.locator("button.attention__btn").first().click();
    await page.evaluate(() => window.pendingResponses[0].reject(new Error("late A failure")));
    await page.waitForTimeout(50);
    assert.equal(await page.locator(".attention__error").count(), 0);
    assert.equal(await page.locator("button.attention__btn").first().isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.respondCalls), [
      { requestId: "request-a", action: "0" }, { requestId: "request-b", action: "0" },
    ]);
    await page.close();
  }

  // A answered elsewhere while the popup is stale: its button still carries A,
  // and a failed retry cannot act on B.
  {
    const page = await makePage(view("request-a"));
    await page.locator('[aria-label="request-a"]').waitFor();
    await page.evaluate(() => { window.holdNextStateRead = true; });
    await page.waitForTimeout(450);
    await page.evaluate((next) => { window.popupState = { revision: 2, view: next }; }, view("request-b"));
    await page.locator("button.attention__btn").first().click();
    await page.locator(".attention__error").waitFor();
    assert.deepEqual(await page.evaluate(() => window.respondCalls), [{ requestId: "request-a", action: "0" }]);
    await page.locator('[aria-label="request-b"]').waitFor();
    assert.equal(await page.locator(".attention__error").count(), 0);
    await page.close();
  }

  // Rust sends no actionable options for multi-select, open questions and
  // oversized/ambiguous lists. Keyboard activation must only open the main window.
  for (const label of ["multi-select", "no-options", "oversized-list", "ambiguous-labels"]) {
    const fixture = { ...view(label, label, "question"), options: [], canSkip: false };
    const page = await makePage(fixture);
    await page.locator(`[aria-label="${label}"]`).waitFor();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Open main window", `${label} keyboard focus`);
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.focusArgs), [{ requestId: label }]);
    assert.deepEqual(await page.evaluate(() => window.respondCalls), []);
    await page.close();
  }

  // Opening a complex prompt is retryable without submitting an answer.
  {
    const page = await makePage({ ...view("open"), options: [], openLabel: "打开对话" });
    const action = page.getByRole("button", { name: "打开对话" });
    await page.evaluate(() => { window.failFocus = true; });
    await action.click();
    await page.getByRole("alert").waitFor();
    assert.equal(await action.isEnabled(), true);
    await page.evaluate(() => { window.failFocus = false; });
    await action.evaluate(button => { button.click(); button.click(); });
    await page.locator(".attention--empty").waitFor();
    assert.deepEqual(await page.evaluate(() => window.focusArgs), [{ requestId: "open" }, { requestId: "open" }]);
    assert.deepEqual(await page.evaluate(() => window.respondCalls), []);
    await page.close();
  }

  // Long choices can differ only at the end. Check the real window size and
  // switch the host's theme without reloading the hidden webview.
  {
    const labels = ["仅允许本次操作", "允许此项目以后的操作"].map(tail => "读取项目文档与迁移记录中的测试结果，" + tail);
    const page = await makePage({
      ...view("choices", "OpenCode · 需要权限"), detail: "读取 demo-app 项目的测试报告和迁移记录",
      hint: "直接在通知上批准或拒绝，不会抢走输入焦点", openLabel: "打开对话",
      options: labels.map((label, index) => ({ index, label, kind: index ? "allow_always" : "allow_once" }))
        .concat({ index: 2, label: "拒绝", kind: "reject_once" }),
    });
    await page.locator(".attention__open").waitFor();
    for (const style of ["classic", "relaxed"]) for (const scheme of ["light", "dark"]) {
      const measured = await page.evaluate(({ style, scheme }) => {
        localStorage.setItem("marionette-style", style);
        localStorage.setItem("marionette-scheme", scheme);
        window.dispatchEvent(new StorageEvent("storage", { key: "marionette-scheme" }));
        const root = document.documentElement;
        const actions = document.querySelector(".attention__actions");
        return {
          style: root.dataset.style, theme: root.dataset.theme,
          clipped: Array.from(actions.children).some(el =>
            el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight),
          open: document.querySelector(".attention__open").getBoundingClientRect().bottom <= innerHeight,
          allVisible: actions.scrollHeight <= actions.clientHeight,
          primary: actions.querySelectorAll(".is-primary").length,
        };
      }, { style, scheme });
      assert.deepEqual(measured, { style: style === "classic" ? "classic" : "soft",
        theme: scheme === "light" ? "white" : "dim", clipped: false, open: true, allVisible: true, primary: 1 });
      const dir = process.env.MARIONETTE_UI_SHOTS;
      if (dir) {
        fs.mkdirSync(dir, {recursive: true});
        await page.screenshot({path: path.join(dir, "notice-" + style + "-" + scheme + ".png")});
      }
    }
    await page.getByRole("button", {name: labels[1]}).click();
    assert.deepEqual(await page.evaluate(() => window.respondCalls), [{ requestId: "choices", action: "1" }]);
    await page.close();
  }

  // Defensive rendering of many options even if a future host supplies them.
  {
    const fixture = { ...view("long", "long", "question"), options: Array.from({ length: 30 }, (_, index) => ({ index, label: `Option ${index}`, kind: "option" })) };
    const page = await makePage(fixture);
    await page.locator('[aria-label="long"]').waitFor();
    const actions = page.locator(".attention__actions");
    assert.equal(await actions.evaluate((el) => el.scrollHeight > el.clientHeight), true, "long list is scrollable");
    const last = page.getByRole("button", { name: "Option 29" });
    await last.focus();
    assert.equal(await last.evaluate((el) => {
      const r = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect();
      return r.top >= p.top && r.bottom <= p.bottom;
    }), true, "keyboard focus scrolls the last option into view");
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.respondCalls), [{ requestId: "long", action: "29" }]);
    await page.close();
  }
} finally {
  await browser.close();
}

console.log("attention popup passed: reuse, request identity, retry, late polls, navigation, long choices and live appearance");
