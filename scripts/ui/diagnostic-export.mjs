import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const source = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { buildDiagnosticUiState } from "./src/lib/diagnostics.ts";
  import { DiagnosticDialog } from "./src/components/DiagnosticDialog.tsx";
  const fakeSession = { id: "FAKE-SESSION", status: "error", processId: null, startedAt: "",
    lastActiveAt: "", exitedAt: null, exitCode: null, origin: "project", projectId: "FAKE-PROJECT-ID",
    cwd: "C:\\\\FAKE-USER\\\\FAKE-PROJECT", transcript: "FAKE-CONVERSATION-TEXT",
    agentId: "fake-agent", preferredModel: "fake-model" };
  const state = buildDiagnosticUiState({
    surfaceKind: "main", page: "settings", splitPanes: 1, openTabs: 1,
    leftCollapsed: false, rightCollapsed: false, locale: "en", theme: "dark",
    sessions: [fakeSession], activeSession: fakeSession, activeAgentLabel: "FAKE-USER",
    activeModelId: "fake-model", activeModeId: null, activeEffortId: null,
    agentVersions: {}, lastVisibleError: { source: "test", message: "FAKE-ERROR", capturedAt: "" },
    lastClientError: null,
  });
  state.client.userAgent = "FAKE-MACHINE-UA";
  window.closeCount = 0;
  window.testRoot = createRoot(document.getElementById("root"));
  window.renderDialog = () => window.testRoot.render(React.createElement(DiagnosticDialog,
    { uiState: state, onClose: () => { window.closeCount += 1; } }));
  window.renderDialog();
`;

const bundled = await build({
  absWorkingDir: repo,
  stdin: { contents: source, resolveDir: repo, loader: "tsx", sourcefile: "diagnostic-test-entry.tsx" },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "chrome120",
  jsx: "automatic",
  plugins: [{
    name: "diagnostic-ui-mocks",
    setup(esbuild) {
      esbuild.onResolve({ filter: /^\.\/src\/components\/DiagnosticDialog\.tsx$/ }, () => ({
        path: path.join(repo, "src/components/DiagnosticDialog.tsx"),
      }));
      esbuild.onResolve({ filter: /^lucide-react$/ }, () => ({ path: "lucide", namespace: "mock" }));
      esbuild.onLoad({ filter: /^lucide$/, namespace: "mock" }, () => ({
        contents: `export const X = () => null;`, loader: "js",
      }));
      esbuild.onResolve({ filter: /^\.\.\/lib\/api$/ }, () => ({ path: "api", namespace: "mock" }));
      esbuild.onLoad({ filter: /^api$/, namespace: "mock" }, () => ({
        contents: `export const saveDiagnosticReport = (request) => window.fakeSave(request); export const revealInFileManager = async () => {};`,
        loader: "js",
      }));
      esbuild.onResolve({ filter: /^\.\.\/lib\/diagnosticCapture$/ }, () => ({ path: "capture", namespace: "mock" }));
      esbuild.onLoad({ filter: /^capture$/, namespace: "mock" }, () => ({
        contents: `export const clearCapturedUiError = () => { window.clearedCapturedError = true; };`, loader: "js",
      }));
      esbuild.onResolve({ filter: /^\.\.\/lib\/i18n$/ }, () => ({ path: "i18n", namespace: "mock" }));
      esbuild.onLoad({ filter: /^i18n$/, namespace: "mock" }, () => ({
        contents: `export const useT = () => (key, values) => values ? key + " " + JSON.stringify(values) : key;`, loader: "js",
      }));
      esbuild.onResolve({ filter: /^\.\.\/lib\/toast$/ }, () => ({ path: "toast", namespace: "mock" }));
      esbuild.onLoad({ filter: /^toast$/, namespace: "mock" }, () => ({
        contents: `export const showToast = (value) => { window.toasts.push(value); };`, loader: "js",
      }));
      esbuild.onResolve({ filter: /^\.\/DialogShell$/ }, () => ({ path: "shell", namespace: "mock" }));
      esbuild.onLoad({ filter: /^shell$/, namespace: "mock" }, () => ({
        contents: `import React from "react"; export const DialogShell = ({children, labelledBy}) => React.createElement("section", {role:"dialog", "aria-labelledby":labelledBy}, children);`,
        loader: "jsx",
        resolveDir: repo,
      }));
    },
  }],
});
const js = bundled.outputFiles[0].text;

const browser = await chromium.launch({
  executablePath: process.env.MARIONETTE_UI_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  args: ["--disable-gpu", "--disable-background-networking", "--renderer-process-limit=2"],
});
try {
  const page = await browser.newPage({ offline: true });
  const networkAttempts = [];
  page.on("request", request => networkAttempts.push(request.url()));
  await page.route("**/*", route => route.abort());
  await page.setContent('<html><body><div id="root"></div></body></html>');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => {
    window.toasts = [];
    window.clearedCapturedError = false;
    window.saveRequests = [];
    window.fakeSave = async request => { window.saveRequests.push(request); return null; };
  });

  const fakeSummary = "FAKE-TOKEN sk-fake-token FAKE-USER FAKE-MACHINE C:\\FAKE\\PROJECT fake conversation";
  await page.getByLabel("diagnostics.summary").fill(fakeSummary);
  await page.getByRole("button", { name: "diagnostics.save" }).click();
  await page.waitForFunction(() => window.saveRequests.length === 1);
  const result = await page.evaluate(() => ({
    count: window.saveRequests.length,
    request: window.saveRequests[0],
    closeCount: window.closeCount,
    toastCount: window.toasts.length,
    clearedCapturedError: window.clearedCapturedError,
    dialogStillOpen: Boolean(document.querySelector('[role="dialog"]')),
    enabled: !document.querySelector('.project-dialog__submit').disabled,
  }));
  assert.equal(result.count, 1);
  assert.equal(result.request.summary, fakeSummary);
  assert.equal(result.request.schemaVersion, 1);
  assert.equal(result.request.uiState.activeSession.agent.label, "FAKE-USER");
  assert.equal(JSON.stringify(result.request.uiState).includes("FAKE-PROJECT"), false,
    "the UI snapshot builder must omit the project path and project id");
  assert.equal(JSON.stringify(result.request.uiState).includes("FAKE-CONVERSATION-TEXT"), false,
    "the UI snapshot builder must omit conversation text");
  assert.equal(result.closeCount, 0, "save dialog cancellation must keep the report form open");
  assert.equal(result.toastCount, 0, "save dialog cancellation must not claim the report was saved");
  assert.equal(result.clearedCapturedError, false, "cancel must preserve the captured UI error");
  assert.equal(result.dialogStillOpen, true);
  assert.equal(result.enabled, true, "save can be retried after native dialog cancellation");
  assert.deepEqual(networkAttempts, [], "diagnostic export must not make a web request");

  console.log(JSON.stringify({
    pass: true,
    scenario: "offline diagnostic UI; fake save dialog returned cancellation",
    fakeInputs: ["token", "username", "machine", "project path", "conversation text"],
    assertions: ["real UI snapshot builder excludes project path and conversation", "payload passed to local API wrapper", "dialog stays open", "no success toast", "captured error retained", "retry enabled", "zero network requests"],
    limit: "Rust report rendering, redaction, native save dialog, and actual file writes are not exercised",
  }, null, 2));
} finally {
  await browser.close();
}
