/**
 * Durability scenarios against a real, isolated Marionette instance.
 *
 *   node scripts/verify-durability-e2e.mjs [--exe <Marionette.exe>] [--only S1,S2]
 *        [--skip-build] [--keep] [--no-journal] [--probe]
 *
 * Stream-feel bench on the same instance (report-only, see "stream feel" below):
 *
 *   node scripts/verify-durability-e2e.mjs --feel [--only F1,F2] [--skip-build]
 *        [--save <name>] [--baseline <name>]
 *
 * What it proves: a reply (and the prompt that asked for it) is never lost,
 * and a session never stays "running" just because the UI was not there when
 * the turn ended.
 *
 *   S1  the turn finishes while the window is minimized (webview suspended) —
 *       and reports whether the webview queued those events or dropped them
 *       (measured: queued — which is why the fixes below target a page that
 *       is *gone*, not a page that is suspended)
 *   S2  the page reloads in the middle of a turn
 *   S3  the dialog is torn off into its own window, used there, merged back
 *   S4  a text-heavy turn (2600 raw chunks) finishes during a long suspension
 *   S5  the page is gone while a tool-heavy turn runs: on return the catch-up
 *       must reach back further than the in-memory ring (2048 events) holds
 *   S6  a dialog keeps streaming in the background while the page reloads
 *       without it open: its history must survive the next flush
 *   S7  the page reloads the instant a prompt is sent: the prompt itself must
 *       already be on disk when the page is back
 *   S8  a delegated worker finishes and Marionette wakes its parent, which
 *       runs tools without saying a word: the dialog must show it running
 *   S9  one dialog watches another and they go back and forth, minimized
 *   S10 a reply is handed to a brand-new AI that opens beside it
 *   S11 workers sit indented under the dialog that sent them while they run,
 *       and fold to a count on it
 *   S12 remove and re-add an isolated project, retaining history and draft
 *   S13/S14 cancel with late output, then send across a delayed/missing ack
 *   S15 scheduled messages move with a detached dialog and fire only once
 *   S16 queued follow-ups survive an agent crash and wait for a deliberate restart
 *   S17–28 maintenance, history recovery, delivery, project isolation, workers and routing
 *   S29 two permission denials and two answers on the same minimized-window popup
 *   S30 minimize immediately on a cold send without freezing the handoff
 *   S31 hover the numbered outline, jump and keep the focused draft
 *   S32 prepend a page above an expanded reply without moving the reader
 *   S33 search a second transcript, recover from a stale hit, and locate offscreen rows
 *   S34–35 project index bursts, failed reads, ownership and active selection
 *   S36–37 canvas scrolling and returning to historical worker reports
 *   S38–40 pending requests, context compaction and partial configuration receipts
 *   S41–42 rejected MCP parameters, explicit reconnect and the latest local history
 *   S43 fork one repeated reply and switch the branch to a second agent
 *   S44 recover a temporarily unavailable ACP journal while the page is absent
 *   S45 reopen the page before the journal writer catches up
 *   S46 retry a failed transcript save without sending the prompt twice
 *   S47 keep the detached copy open when closing while a save is blocked
 *   S48 restore the entire prefix after retrying a paged transcript write
 *   S49 switch same-name worktrees, folder and chat with real isolated writes
 *   S50 restart the desktop mid-turn and reuse small sequence numbers
 *   S51 retry an orphaned tool status repair after a read-only lock
 *   S52 read earlier prompts from the outline and extend an active search
 *   S53 two conversations waiting for answers, then two simultaneous approvals
 *   S54 a multi-select notice belongs to a minimized detached conversation
 *   S55 two independent drafts with concurrent large pastes, image bytes and a restart
 *   S56 two separate agents using the same local id, one quiet command each
 *   S57–58 project-specific folders, handoff and employee memory boundaries
 *   S59 project removal rechecks changes made while the review remains open
 *   S60 isolated diagnostic bundles and fake sensitive-data samples
 *   S61 open-here at startup, concurrent path handoff and invalid arguments
 *   S62 an ephemeral localhost service belongs only to its starting conversation
 *
 * Every turn is also checked for its prompt row: a reply that comes home with
 * no question above it counts as a loss.
 *
 * `--no-journal` starts the app with MARIONETTE_DISABLE_ACP_JOURNAL=1, which
 * is how S5 is shown to fail without the on-disk delivery journal. (S6 and S7
 * are shown to fail the same way by temporarily disabling their fix in the
 * source and rebuilding — see AGENTS.md "投递持久性".)
 *
 * How:
 * - A throwaway profile (USERPROFILE + WEBVIEW2_USER_DATA_FOLDER under
 *   %TEMP%) with one project, two dialogs, and one custom agent:
 *   `scripts/e2e/fake-acp-agent.mjs` (no model, no network, no quota).
 * - The app is a debug build, which loads http://127.0.0.1:5173. The script
 *   builds the frontend as a production bundle (VITE_MARIONETTE_E2E=1, into a
 *   folder under %TEMP% — never the repo's dist/) and serves it from that
 *   port with a small static server. The dev server is deliberately not used:
 *   its client reloads the page after every suspend, which erases exactly the
 *   state these scenarios are about. `src/e2e/harness.ts` exists only in that
 *   build and polls this script's control server.
 * - S5 needs the app page out of the way for a whole turn: the harness parks
 *   the window on `e2e-parked.html` (written next to the build — no app code,
 *   so no `acp-event` listener) until the driver sends it back.
 * - Window minimize / restore go through ShowWindow on the test instance's
 *   own window, without activating it.
 *
 * Assertions read the transcript and the session index the profile keeps on
 * disk, plus the text the page is showing. Nothing here touches the real
 * ~/.marionette: the script refuses to continue unless the instance writes
 * its log inside the throwaway profile.
 *
 *   --skip-build   reuse the previous frontend build
 *   --probe        bring the instance up, print its state, exit
 *
 * Stream feel (`--feel`) replaces the scenarios above with a bench: a rich
 * 5000-character reply (scripts/e2e/stream-bench-fixture.mjs) streamed by the
 * fake agent in small chunks with 20 tool calls interleaved, on four cadences,
 * measured from inside the page (`framesStart` … `framesStop` in
 * src/e2e/harness.ts): frame pacing, how often the text on screen actually
 * changed, how far the pinned end was left behind, and — after the reader
 * scrolls up — whether the text under them moved.
 *
 *   F1  100ms batches       the common backend throttle
 *   F2  32ms chunks         a fast adapter
 *   F3  300ms batches       slow inference
 *   F4  token bursts        12 chunks 8ms apart, then 350ms of silence
 *   F5  reading while it streams: first the history above the reply, then the
 *       reply itself a little above the live end
 *   F6  the second turn of a busy dialog (a warm-up turn with 60 tool calls)
 *   F8  a slow agent (a few words every two seconds): with --trace, shows
 *       whether the page stands still between moves
 *   F7  two subagents running beside the reply: their cards must keep one
 *       height, with one composer summary showing both until they finish
 *   F9  expand a tool in older messages while new text arrives, then jump back
 *
 * Scroll bench (`--scroll`): a seeded 60-turn transcript with 20 full-size
 * screenshots, scrolled up and down by script. Reports dropped frames, long
 * tasks, and `slip`: content moving under the reader beyond what the scroll
 * explains. Same `--save` / `--only` (C1…C3) flags.
 *
 * The numbers depend on the machine, so they are never asserted against a
 * threshold: `--save <name>` keeps a run under %TEMP%\marionette-e2e-feel and
 * `--baseline <name>` prints a later run next to it. What is asserted is that
 * each turn landed whole and that the window was on screen while it was
 * measured (a covered or minimized window has its frames paused by the
 * browser, and its numbers compare with nothing).
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RICH_REPLY } from "./e2e/stream-bench-fixture.mjs";
import { buildScrollTranscript, writePng } from "./e2e/scroll-bench-fixture.mjs";
import { pagedHistory } from "./e2e/paged-history-fixture.mjs";
import { historyExample } from "./e2e/history-fixture.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toTimeString().slice(0, 8);

// ── arguments ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const has = (name) => argv.includes(name);
const keep = has("--keep");
const only = flag("--only") ? new Set(flag("--only").split(",").map((s) => s.trim())) : null;
const feel = has("--feel");
const scrollBench = has("--scroll");
const explicitExe = flag("--exe");

function defaultExe() {
  const candidates = [
    process.env.MARIONETTE_E2E_EXE,
    path.join(repo, "src-tauri", "target", "debug", "marionette.exe"),
    path.join(repo, "src-tauri", "target", "release", "marionette.exe"),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate));
}

const exe = explicitExe ?? defaultExe();
if (!exe) {
  console.error("no Marionette build found; run `cargo build` in src-tauri or pass --exe");
  process.exit(2);
}

// ── throwaway profile ────────────────────────────────────────────────────────
const root = path.join(os.tmpdir(), "marionette-e2e-durability");
fs.rmSync(root, { recursive: true, force: true });
/** Frontend build output; kept between runs so --skip-build can reuse it. */
const distDir = path.join(os.tmpdir(), "marionette-e2e-dist");
const CONTROL_PORT = Number(process.env.MARIONETTE_E2E_CONTROL_PORT ?? 9337);
const appDir = path.join(root, "app");
const profileDir = path.join(root, "profile");
const webviewDir = path.join(root, "webview2");
const globalDir = path.join(profileDir, ".marionette");
const projectStore = path.join(appDir, ".marionette");
const sessionId = "session-e2e-durability";
/** A second dialog, for scenarios about a dialog the page does not have open. */
const otherSessionId = "session-e2e-other";
const agentId = "custom-fake";
const SCROLL_SESSION = "session-e2e-scroll";
const transcriptPathOf = (id) => path.join(projectStore, "transcripts", `${id}.jsonl`);
const transcriptPath = transcriptPathOf(sessionId);
const indexPath = path.join(projectStore, "sessions", "index.json");
const appLogPath = path.join(globalDir, "logs", "dev.log");
const agentLogPath = path.join(root, "fake-agent.log");

for (const dir of [globalDir, path.join(projectStore, "sessions"), path.join(projectStore, "transcripts"), path.join(projectStore, "handoff"), webviewDir]) {
  fs.mkdirSync(dir, { recursive: true });
}
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const stamp = new Date().toISOString();
writeJson(path.join(appDir, "package.json"), { name: "e2e-durability", private: true });
writeJson(path.join(globalDir, "projects.json"), [
  { id: "demo-app", name: "demo-app", rootPath: appDir, createdAt: stamp, lastOpenedAt: stamp },
]);
writeJson(path.join(globalDir, "custom_agents.json"), [
  {
    id: agentId,
    label: "E2E Fake Agent",
    command: process.execPath,
    args: [path.join(repo, "scripts", "e2e", "fake-acp-agent.mjs")],
  },
  ...(!feel && !scrollBench && (!only || only.has("S36") || only.has("S43") || only.has("S58")) ? [{
    id: "custom-reviewer", label: "E2E Reviewer", command: process.execPath,
    args: [path.join(repo, "scripts", "e2e", "fake-acp-agent.mjs")],
  }] : []),
]);
const sessionRow = (id, label) => ({
  id,
  projectId: "demo-app",
  agentId,
  label,
  labelSource: "manual",
  cwd: appDir,
  status: "exited",
  processId: null,
  ptyId: null,
  startedAt: stamp,
  lastActiveAt: stamp,
  exitedAt: stamp,
  exitCode: 0,
  rawLogPath: path.join(projectStore, "sessions", `${id}.raw.log`),
  transcriptPath: transcriptPathOf(id),
  handoffPath: path.join(projectStore, "handoff", `${id}.md`),
  viewMode: "clean",
  origin: "user",
});
// The bench gives every case its own dialog, so each starts from the same empty transcript.
writeJson(indexPath, [
  sessionRow(sessionId, "E2E durability"),
  sessionRow(otherSessionId, "E2E other"),
  ...(!feel && !scrollBench ? [sessionRow("session-e2e-schedule", "E2E schedule"), sessionRow("session-e2e-crash", "E2E crash"),
    sessionRow("session-e2e-maintain", "E2E maintenance"), sessionRow("session-e2e-page", "E2E history"),
    sessionRow("session-e2e-blocked", "E2E blocked"), sessionRow("session-e2e-shelf", "E2E index"),
    sessionRow("session-e2e-prompt", "E2E notice"), sessionRow("session-e2e-quote", "E2E quote"), sessionRow("session-e2e-origin", "E2E source"), sessionRow("session-e2e-cold", "E2E cold start")] : []),
  ...(!feel && !scrollBench ? ["S13", "S14"].map(n => sessionRow("session-stop-" + n, "E2E stop " + n)) : []),
  ...(!feel && !scrollBench && (!only || only.has("S31")) ? [sessionRow("session-e2e-outline", "中英文问候语")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S40")) ? [sessionRow("session-e2e-caps", "配置更新")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S43")) ? [sessionRow("session-e2e-fork", "验收文案")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S44")) ? [sessionRow("session-e2e-journal", "消息补收")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S45")) ? [sessionRow("session-e2e-pending", "等待补收")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S46")) ? [sessionRow("session-e2e-save", "迁移验收")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S47")) ? [sessionRow("session-e2e-detached-save", "浮窗保存")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S48")) ? [sessionRow("session-e2e-paged-save", "长对话保存")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S50")) ? [sessionRow("session-e2e-restarted", "核对交付范围")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S51")) ? [sessionRow("session-e2e-repair-save", "恢复中断的工具")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S54")) ? [sessionRow("session-e2e-notice-owner", "问题窗口")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S56")) ? [
    sessionRow("session-e2e-job-a", "准备验收"), sessionRow("session-e2e-job-b", "检查输出"),
  ] : []),
  ...(!feel && !scrollBench && (!only || only.has("S55")) ? [
    sessionRow("session-e2e-draft-a", "迁移说明"), sessionRow("session-e2e-draft-b", "验收记录"),
    sessionRow("session-e2e-cite-a", "迁移前的约定"), sessionRow("session-e2e-cite-b", "验收标准"),
  ] : []),
  ...(!feel && !scrollBench && (!only || only.has("S53")) ? [
    sessionRow("session-e2e-ask-a", "第一组核对"), sessionRow("session-e2e-ask-b", "第二组核对"),
  ] : []),
  ...(!feel && !scrollBench && (!only || only.has("S52")) ? [sessionRow("session-e2e-older-prompts", "检查导出设置")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S42")) ? [sessionRow("session-e2e-history-limit", "核对第 45 轮")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S41")) ? [sessionRow("session-e2e-tools", "工具连接")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S39")) ? [sessionRow("session-e2e-compact", "压缩记录")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S38")) ? [
    sessionRow("session-e2e-dead-q","问题中断"), sessionRow("session-e2e-dead-p","审批中断"),
  ] : []),
  ...(!feel && !scrollBench && (!only || only.has("S37")) ? [sessionRow("session-e2e-return", "继续审阅")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S32")) ? [sessionRow("session-e2e-paged", "核对导出记录")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S36")) ? [
    sessionRow("session-e2e-canvas", "核对发布范围"),
    { ...sessionRow("session-e2e-review", "复核发布范围"), agentId: "custom-reviewer" },
  ] : []),
  ...(!feel && !scrollBench && (!only || only.has("S34") || only.has("S35"))
    ? [sessionRow("session-e2e-live", "校对项目清单")] : []),
  ...(!feel && !scrollBench && (!only || only.has("S33")) ? [
    sessionRow("session-e2e-finder", "清点货单"), sessionRow("session-e2e-results", "核对运单"),
  ] : []),
  ...(feel ? ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((n) => sessionRow(`session-e2e-feel-${n}`, `E2E feel ${n}`)) : []),
  ...(scrollBench ? [sessionRow(SCROLL_SESSION, "E2E scroll")] : []),
]);
if (scrollBench) {
  const rows = buildScrollTranscript({ sessionId: SCROLL_SESSION, appDir });
  fs.writeFileSync(transcriptPathOf(SCROLL_SESSION), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
}

// ShowWindow without stealing focus: 7 = SW_SHOWMINNOACTIVE, 4 = SW_SHOWNOACTIVATE.
const winopsPath = path.join(root, "winops.ps1");
fs.writeFileSync(
  winopsPath,
  `param([int]$Handle = 0, [string]$Action = 'handle', [string]$Expect = '')
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win32 -Name Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindowAsync(System.IntPtr hWnd, int nCmdShow);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(System.IntPtr hWnd);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool GetWindowRect(System.IntPtr hWnd, [System.Runtime.InteropServices.Out] int[] rect);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool PrintWindow(System.IntPtr hWnd, System.IntPtr hdc, int flags);
'@
if ($Action -eq 'handle') {
  $procs = Get-CimInstance Win32_Process -Filter "Name='marionette.exe'" | Where-Object { $_.ExecutablePath -eq $Expect }
  if (-not $procs) { throw 'test instance not found' }
  $p = Get-Process -Id $procs[0].ProcessId
  if ($p.MainWindowHandle -eq [System.IntPtr]::Zero) { throw 'test instance has no main window yet' }
  Write-Output $p.MainWindowHandle.ToInt64()
  exit 0
}
$h = [System.IntPtr]::new($Handle)
if ($Action -eq 'minimize') { [void][Win32.Native]::ShowWindowAsync($h, 7) }
elseif ($Action -eq 'restore') { [void][Win32.Native]::ShowWindowAsync($h, 4) }
elseif ($Action -eq 'state') { }
elseif ($Action -eq 'shot') {
  Add-Type -AssemblyName System.Drawing
  # PrintWindow writes physical pixels. Query matching bounds at non-100% DPI.
  $old = [Win32.Native]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
  if ($old -eq [IntPtr]::Zero) { throw 'could not request per-monitor DPI for screenshot' }
  try {
    $r = New-Object int[] 4
    if (-not [Win32.Native]::GetWindowRect($h, $r)) { throw 'cannot read the test window bounds' }
    $bmp = New-Object System.Drawing.Bitmap ($r[2] - $r[0]), ($r[3] - $r[1])
    try {
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $hdc = $g.GetHdc()
        try {
          if (-not [Win32.Native]::PrintWindow($h, $hdc, 2)) { throw 'cannot capture the test window' }
        } finally { $g.ReleaseHdc($hdc) }
      } finally { $g.Dispose() }
      $bmp.Save($Expect, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $bmp.Dispose() }
  } finally { [void][Win32.Native]::SetThreadDpiAwarenessContext($old) }
  Write-Output "shot $Expect"
  exit 0
}
else { throw "unknown action $Action" }
Start-Sleep -Milliseconds 400
Write-Output ("iconic=" + [Win32.Native]::IsIconic($h))
`,
);

const winops = (action, out = "") => {
  const result = spawnSync(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", winopsPath, "-Action", action, "-Handle", String(mainWindowHandle), "-Expect", action === "shot" ? out : exe],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`winops ${action} failed: ${result.stderr.trim()}`);
  if (action === "minimize") meantToBeMinimized = true;
  if (action === "restore") meantToBeMinimized = false;
  return result.stdout.trim();
};
let mainWindowHandle = 0;
let meantToBeMinimized = false;

/**
 * Someone using this desk put the test window away: its page is suspended and
 * answers nothing, which reads exactly like a hang. Never pop it back up over
 * their work — stop the run and say why.
 */
const stopIfPutAway = () => {
  if (meantToBeMinimized || !mainWindowHandle) return;
  if (!/iconic=True/i.test(winops("state"))) return;
  console.error("the test window was minimized by someone: stopping here, nothing is proven either way");
  stop(app, "app");
  process.exit(3);
};
const whileWaiting = () => {
  const timer = setInterval(() => {
    try {
      stopIfPutAway();
    } catch {
      // The window is gone: the wait itself reports that.
    }
  }, 8000);
  return () => clearInterval(timer);
};

// ── control server (polled by src/e2e/harness.ts) ───────────────────────────
/** client name -> { bootId, queue, waiter, pending, counter, onlineWaiters } */
const clients = new Map();
const clientOf = (name) => {
  if (!clients.has(name)) {
    clients.set(name, { bootId: null, queue: [], waiter: null, pending: new Map(), counter: 0, onlineWaiters: [] });
  }
  return clients.get(name);
};

const pump = (state) => {
  while (state.queue.length > 0 && state.waiter) {
    const waiter = state.waiter;
    state.waiter = null;
    waiter(state.queue.shift());
  }
};

const readBody = (request) =>
  new Promise((resolve, reject) => {
    let body = "";
    // A WebView response can split a UTF-8 character between TCP chunks.
    // Decode across chunks, including large CJK drafts sent by S55.
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });

let controlPort = 0;
let requestsSeen = 0;
const control = http.createServer((request, response) => {
  requestsSeen += 1;
  // The page (127.0.0.1:5173) is cross-origin to this server: every answer
  // needs the CORS header, and a JSON POST needs the preflight answered.
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  response.setHeader("access-control-allow-headers", "content-type");
  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.end();
    return;
  }
  const url = new URL(request.url, "http://127.0.0.1");
  void (async () => {
    try {
      if (request.method === "POST" && url.pathname === "/hello") {
        const body = await readBody(request);
        const state = clientOf(String(body.client));
        // A just-unloaded WebView may still have a pending long poll. It
        // must never consume the first command for the new document.
        if (state.bootId !== body.bootId && state.waiter) {
          state.waiter(null);
          state.waiter = null;
        }
        state.bootId = String(body.bootId);
        const waiters = state.onlineWaiters;
        state.onlineWaiters = [];
        for (const resolve of waiters) resolve(state.bootId);
        response.end("ok");
        return;
      }
      if (request.method === "GET" && url.pathname === "/next") {
        const state = clientOf(url.searchParams.get("client") ?? "");
        const boot = url.searchParams.get("bootId");
        if (boot && state.bootId !== boot) {
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({id:null}));
          return;
        }
        const n = Number(url.searchParams.get("n") ?? 0);
        while (state.queue.length > 0 && state.queue[0].id < n) state.queue.shift();
        const respond = (command) => {
          if (response.writableEnded) return;
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", "no-store");
          response.end(JSON.stringify(command ?? { id: null }));
        };
        if (state.queue.length > 0) {
          respond(state.queue.shift());
          return;
        }
        if (state.waiter) {
          // One long-poll per client: answer the stale one so it re-polls.
          state.waiter(null);
        }
        state.waiter = respond;
        response.once("close", () => {
          if (state.waiter === respond) state.waiter = null;
        });
        setTimeout(() => {
          if (state.waiter === respond) {
            state.waiter = null;
            respond(null);
          }
        }, 25_000);
        return;
      }
      if (request.method === "POST" && url.pathname === "/result") {
        const body = await readBody(request);
        const state = clientOf(String(body.client));
        const entry = state.pending.get(body.id);
        if (entry) {
          state.pending.delete(body.id);
          entry(body);
        }
        response.end("ok");
        return;
      }
      response.statusCode = 404;
      response.end("not found");
    } catch (error) {
      if (!response.writableEnded) {
        response.statusCode = 500;
        response.end(String(error));
      }
    }
  })();
});

/**
 * Run one harness command and wait for its result. Resolves with the result or
 * rejects with the harness's error message / a timeout.
 */
function command(name, op, args = {}, timeoutMs = 60_000) {
  const state = clientOf(name);
  const id = ++state.counter;
  const stopWatching = whileWaiting();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stopWatching();
      state.pending.delete(id);
      reject(new Error(`${name}:${op} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    state.pending.set(id, (message) => {
      stopWatching();
      clearTimeout(timer);
      if (message.ok) resolve(message.result);
      else reject(new Error(`${name}:${op} failed: ${String(message.result)}`));
    });
    state.queue.push({ id, op, args });
    pump(state);
  });
}

const waitOnline = (name, timeoutMs = 60_000) =>
  new Promise((resolve, reject) => {
    const state = clientOf(name);
    if (state.bootId) {
      resolve(state.bootId);
      return;
    }
    const timer = setTimeout(() => reject(new Error(`${name} did not connect within ${timeoutMs}ms`)), timeoutMs);
    state.onlineWaiters.push((bootId) => {
      clearTimeout(timer);
      resolve(bootId);
    });
  });

const waitBootChange = async (name, previousBootId, timeoutMs = 90_000) => {
  const deadline = Date.now() + timeoutMs;
  const stopWatching = whileWaiting();
  try {
    while (Date.now() < deadline) {
      const state = clientOf(name);
      if (state.bootId && state.bootId !== previousBootId) return state.bootId;
      await sleep(200);
    }
    throw new Error(`${name} did not reload within ${timeoutMs}ms`);
  } finally {
    stopWatching();
  }
};

// ── assertions read the profile on disk ──────────────────────────────────────
const readRows = (id = sessionId) => {
  try {
    return fs
      .readFileSync(transcriptPathOf(id), "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
};
const assistantText = (id = sessionId) =>
  readRows(id)
    .filter((row) => row.type === "assistant_message")
    .map((row) => (typeof row.text === "string" ? row.text : ""))
    .join("");
const count = (haystack, needle) => (needle ? haystack.split(needle).length - 1 : 0);
const sessionStatus = (id = sessionId) => {
  try {
    const rows = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    const row = (Array.isArray(rows) ? rows : []).find((candidate) => candidate.id === id);
    return row?.status ?? "(missing)";
  } catch {
    return "(unreadable)";
  }
};
/** Exactly what the fake agent replies for one marker. */
const expectedText = (marker, total) =>
  `[${marker}] ${Array.from({ length: total }, (_, index) => `${index + 1}`).join(" ")} END `;

const agentLog = () => (fs.existsSync(agentLogPath) ? fs.readFileSync(agentLogPath, "utf8") : "");
/** True once the fake agent has answered the prompt carrying this marker. */
const agentResponded = (marker) => {
  const lines = agentLog().split("\n");
  const start = lines.lastIndexOf(lines.find((line) => line.includes(`marker=${marker} `)) ?? "");
  if (!start || start < 0) return false;
  return lines.slice(start + 1).some((line) => line.includes(" respond "));
};

async function waitUntil(probe, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probe()) return true;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Wait until the transcript stops changing and the dialog is no longer running. */
async function waitSettled(id = sessionId, timeoutMs = 20_000) {
  if (typeof id !== "string" || !id) throw Error("waitSettled needs a session ID");
  const file = transcriptPathOf(id);
  const deadline = Date.now() + timeoutMs;
  let lastMtime = -1;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const mtime = fs.existsSync(file) ? fs.statSync(file).mtimeMs : -1;
    if (mtime !== lastMtime) {
      lastMtime = mtime;
      stableSince = Date.now();
    }
    if (Date.now() - stableSince > 1600 && sessionStatus(id) !== "running") return true;
    await sleep(250);
  }
  throw Error(`session ${id} did not settle in ${timeoutMs}ms (status=${sessionStatus(id)}, transcript stable for ${Date.now() - stableSince}ms)`);
}

// ── scenarios ────────────────────────────────────────────────────────────────
const results = [];
/** `[name, outcome]` of the bench cases that ran, for the table and the saved report. */
const feelRuns = [];
const note = (text) => console.log(`${now()}  ${text}`);

const directive = (script) => `#e2e ${JSON.stringify(script)}`;

/**
 * What a catch-up starting from seq 0 can still draw on, right now: the
 * in-memory ring (2048 events per session) plus, for the stretch the ring no
 * longer holds, the on-disk journal. `replayLines()` shows how much of it the
 * page actually took from the journal.
 */
const catchUpInfo = async () => {
  const events = await command("main", "invoke", {
    cmd: "acp_replay_events",
    args: { sessionId, sinceSeq: 0, target: "main", limit: 2048 },
  });
  const seqs = (Array.isArray(events) ? events : [])
    .map((event) => event?.seq)
    .filter((value) => typeof value === "number");
  const lines = replayLines();
  const fromJournal = lines.reduce((sum, line) => sum + (Number(/journal=(\d+)/.exec(line)?.[1]) || 0), 0);
  return `a catch-up from seq 0 starts at seq ${seqs[0] ?? "-"}; ${lines.length} replay(s) since S5 began, ${fromJournal} events read from the journal`;
};

/** The backend's replay log lines for the dialog, from the S5 marker on. */
let replayLogMark = 0;
const replayLines = () =>
  fs
    .readFileSync(appLogPath, "utf8")
    .split("\n")
    .slice(replayLogMark)
    .filter((line) => line.includes("replay since=") && line.includes(sessionId));

/**
 * What the webview did with the events emitted while it was suspended. `live`
 * is the page's own count of `acp-event` deliveries: if it grew by as many as
 * were emitted, they were queued and handed over on resume; if it did not
 * move, they were dropped and only a replay brought them back.
 */
const liveOf = async (id) => (await command("main", "liveStats", { sessionId: id })).session;
const suspendDelivery = (id, atSuspend, afterResume) => {
  const emitted = afterResume.maxSeq - atSuspend.maxSeq;
  const delivered = afterResume.count - atSuspend.count;
  return `${emitted} events emitted while suspended, ${delivered} of them delivered live after resume (${delivered >= emitted ? "queued by the webview" : "dropped, recovered by replay"})`;
};

/** How many transcript rows carry the prompt of one marker (the directive text). */
const promptRows = (marker, id = sessionId) =>
  readRows(id).filter(
    (row) => row.type === "user_message" && String(row.text ?? "").includes(`"marker":"${marker}"`),
  ).length;

/**
 * Assert one turn landed whole: the reply appears exactly once in the
 * transcript and on screen, and the dialog left "running".
 */
function checkTurn(marker, total, id = sessionId) {
  const problems = [];
  const expected = expectedText(marker, total);
  const text = assistantText(id);
  const inTranscript = count(text, expected);
  const status = sessionStatus(id);
  if (inTranscript !== 1) {
    const first = count(text, `[${marker}] `);
    const lastToken = count(text, `${total} END `);
    problems.push(
      `transcript has the complete ${marker} reply ${inTranscript}x (turn started ${first}x, reached the end ${lastToken}x)`,
    );
  }
  const prompts = promptRows(marker, id);
  if (prompts !== 1) {
    problems.push(`the ${marker} prompt appears ${prompts}x in the transcript (expected exactly once)`);
  }
  if (status === "running") problems.push("session is still marked running");
  return { problems, text, status, expected };
}

async function scenarioSuspendDuringTurn() {
  note("S1: the turn finishes while the window is minimized");
  await command("main", "send", { text: directive({ marker: "S1", preChunks: 3, intervalMs: 300, delayMs: 6000, chunks: 5 }) });
  await waitUntil(() => assistantText().includes("[S1] 1 "), 8000, "the first S1 chunks to reach the transcript");
  const atSuspend = await liveOf(sessionId);
  note(`      ${winops("minimize")} (window minimized; the webview suspends)`);
  await waitUntil(() => agentResponded("S1"), 20_000, "the agent to finish S1");
  await sleep(2000);
  note(`      ${winops("restore")} (window restored)`);
  await waitSettled();
  const delivery = suspendDelivery(sessionId, atSuspend, await liveOf(sessionId));
  const { problems, status } = checkTurn("S1", 8);
  return { problems, detail: `status=${status}; ${delivery}` };
}

async function scenarioReloadMidTurn() {
  note("S2: the page reloads in the middle of a turn");
  await command("main", "send", { text: directive({ marker: "S2", preChunks: 4, intervalMs: 500, delayMs: 1500, chunks: 40 }) });
  await waitUntil(() => assistantText().includes("[S2] 1 "), 8000, "the first S2 chunks to reach the transcript");
  const before = clientOf("main").bootId;
  await command("main", "reload", {});
  await waitBootChange("main", before);
  note("      page reloaded; waiting for the turn to finish");
  await waitUntil(() => agentResponded("S2"), 60_000, "the agent to finish S2");
  await waitSettled();
  const { problems, status } = checkTurn("S2", 44);
  return { problems, detail: `status=${status}` };
}

async function scenarioReloadRightAfterSend() {
  note("S7: the page reloads the instant a prompt is sent");
  // Inside the transcript debounce window: the prompt row has had no reason
  // to be on disk yet, and must be there all the same when the page is back —
  // otherwise the reply comes home with no question above it.
  await command("main", "send", {
    text: directive({ marker: "S7", delayMs: 3000, chunks: 6, intervalMs: 300 }),
  });
  const before = clientOf("main").bootId;
  await command("main", "reload", {});
  await waitBootChange("main", before);
  note("      page reloaded; waiting for the turn to finish");
  await waitUntil(() => agentResponded("S7"), 60_000, "the agent to finish S7");
  await waitSettled();
  const { problems, status } = checkTurn("S7", 6);
  return { problems, detail: `status=${status}; prompt rows=${promptRows("S7")}` };
}

async function scenarioWorkerWakesParent() {
  note("S8: a delegated worker finishes and wakes its parent, which only runs tools");
  await command("main", "send", {
    text: directive({
      marker: "S8",
      chunks: 2,
      intervalMs: 100,
      delegate: {
        title: "S8 worker",
        goal: `Say it. ${directive({ marker: "S8W", delayMs: 4000, toolCall: true, chunks: 3, intervalMs: 100 })}`,
        target: { agentId },
      },
      wake: { marker: "S8B", tools: 16, toolsIntervalMs: 400, chunks: 2, intervalMs: 100 },
    }),
  });
  await waitUntil(() => agentResponded("S8"), 20_000, "the agent to finish S8");
  await sleep(1000);
  const problems = [];
  const atRest = (await command("main", "dom", {})).running;
  if (atRest) problems.push("the parent looks busy while only its worker runs");
  await waitUntil(() => agentLog().includes("marker=S8B"), 60_000, "Marionette to wake the parent");
  await sleep(1500);
  const awake = await command("main", "dom", {});
  if (!awake.running) problems.push("the woken parent runs tools but the dialog shows it idle");
  await waitUntil(() => agentResponded("S8B"), 60_000, "the woken parent to finish");
  await sleep(1500);
  if ((await command("main", "dom", {})).running) problems.push("the dialog still shows the parent running after its turn");
  const result = readRows().find((row) => row.type === "subtask_result");
  if (!String(result?.summary ?? "").startsWith(expectedText("S8W", 3).trim())) {
    problems.push(`the worker's answer came back as ${JSON.stringify(result?.summary ?? null)}`);
  }
  return { problems, detail: `status=${sessionStatus()}; running while awake=${awake.running}` };
}

const relayRows = (id, kind) => readRows(id).filter((row) => row.type === "user_message" && row.relay?.kind === kind);

/** `--shots <dir>`: what the window looks like at this point, for a human. */
const shoot = (name) => {
  const dir = flag("--shots");
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  note(`      ${winops("shot", path.join(dir, `${name}.png`))}`);
};

async function scenarioConversationLinks() {
  note("S9: one dialog watches another, then the two go back and forth until it passes");
  const problems = [];
  // Both as tabs once, then switch the way a person does: the page stays alive.
  const before = clientOf("main").bootId;
  await command("main", "open", { sessionId, projectId: "demo-app", tabs: [sessionId, otherSessionId] });
  await waitBootChange("main", before);
  await sleep(3000);
  const open = async (id) => {
    await command("main", "click", { selector: ".session-row__select", text: id === sessionId ? "E2E durability" : "E2E other" });
    await sleep(800);
  };
  const said = (text, n = 1) => waitUntil(() => count(agentLog(), `say=${JSON.stringify(text)}`) >= n, 20_000, `the agent to say ${text}`);

  await open(otherSessionId);
  await command("main", "send", {
    text: directive({
      say: "S9 watcher ready",
      relay: [
        { say: "S9 first look: the check is missing." },
        { say: "S9 still missing.\n\n判定：要改" },
        { say: "S9 all good now.\n\n判定：达标" },
      ],
    }),
  });
  await said("S9 watcher ready");
  await waitSettled(otherSessionId);
  await open(sessionId);
  const firstAnswer = "S9 part one is written, with the upload path and the retry loop in place.";
  await command("main", "send", {
    text: directive({ say: firstAnswer, relay: [{ say: "S9 fixed the missing check.", delayMs: 800 }] }),
  });
  await said(firstAnswer);
  await waitSettled();

  // Pasting what the other dialog said is the moment to offer the link.
  await open(otherSessionId);
  await sleep(800);
  await command("main", "paste", { text: firstAnswer });
  await sleep(600);
  if ((await command("main", "textOf", { selector: ".link-strip--hint" })).length !== 1) {
    problems.push("pasting the other dialog's reply did not offer to follow it");
  }
  shoot("paste-hint");
  await open(sessionId);
  await sleep(800);
  await command("main", "click", { selector: ".event-card__share" });
  await sleep(400);
  shoot("menu");
  await command("main", "click", { selector: ".send-to-menu__mode button:nth-child(2)" });
  await command("main", "click", { selector: ".send-to-menu__list > .send-to-menu__main", text: "E2E other" });
  await said("S9 first look: the check is missing.");
  await waitSettled(otherSessionId);
  const firstRound = relayRows(otherSessionId, "round");
  if (firstRound.length !== 1) problems.push(`the first round landed ${firstRound.length}x in the watcher`);
  if (!String(firstRound[0]?.text ?? "").includes(firstAnswer)) problems.push("the first round does not carry the reply");
  shoot("source-watched");
  await open(otherSessionId);
  await sleep(800);
  shoot("watcher");

  const [link] = await command("main", "invoke", { cmd: "links_list", args: {} });
  await command("main", "invoke", { cmd: "link_update", args: { id: link.id, patch: { auto: true, goal: "the check exists" } } });
  await open(sessionId);
  await sleep(500);
  await command("main", "send", { text: directive({ say: "S9 part two is written.", delayMs: 2500, relay: [{ say: "S9 fixed the missing check.", delayMs: 800 }] }) });
  await sleep(700);
  // Nobody looks at the window for the rest of the loop.
  note(`      ${winops("minimize")} (window minimized; the loop runs on its own)`);
  await said("S9 all good now.\n\n判定：达标");
  await sleep(1500);
  note(`      ${winops("restore")} (window restored)`);
  await waitSettled();
  await waitSettled(otherSessionId);

  const [after] = await command("main", "invoke", { cmd: "links_list", args: {} });
  if (after.auto || after.stopReason !== "done") problems.push(`the loop ended as auto=${after.auto} reason=${after.stopReason}`);
  const rounds = relayRows(otherSessionId, "round").length;
  const feedback = relayRows(sessionId, "feedback").length;
  if (rounds !== 3) problems.push(`the watcher was shown ${rounds} rounds, expected 3`);
  if (feedback !== 1) problems.push(`the source got ${feedback} remarks, expected 1`);
  for (const id of [sessionId, otherSessionId]) {
    if (sessionStatus(id) === "running") problems.push(`${id} is still marked running`);
  }
  shoot("source-after-loop");
  await open(otherSessionId);
  await sleep(800);
  shoot("watcher-done");
  return { problems, detail: `rounds=${rounds} feedback=${feedback} reason=${after.stopReason}` };
}

async function scenarioShelfFamily() {
  note("S11: delegated workers sit under their parent in the shelf");
  const problems = [];
  // S10 leaves the focus on the dialog it opened beside this one.
  const before = clientOf("main").bootId;
  await command("main", "open", { sessionId, projectId: "demo-app", tabs: [sessionId] });
  await waitBootChange("main", before);
  await sleep(3000);
  const nested = () => command("main", "textOf", { selector: ".session-row.is-nested strong" });
  const worker = (n, delayMs) => ({
    title: `S11 worker ${n}`,
    goal: `Say it. ${directive({ marker: `S11W${n}`, delayMs, chunks: 2, intervalMs: 100 })}`,
    target: { agentId },
  });
  await command("main", "invoke", { cmd: "links_list", args: {} }).then(async (links) => {
    for (const link of links) await command("main", "invoke", { cmd: "link_remove", args: { id: link.id } });
  });
  await command("main", "invoke", { cmd: "link_create", args: { sourceId: sessionId, watcherId: otherSessionId, readOnly: false } });
  for (const [n, delayMs] of [[1, 500], [2, 14_000]]) {
    await command("main", "send", { text: directive({ marker: `S11P${n}`, chunks: 1, delegate: worker(n, delayMs), wake: { marker: `S11B${n}`, chunks: 1 } }) });
    await waitUntil(() => agentResponded(`S11P${n}`), 20_000, `the parent to hand out worker ${n}`);
    if (n === 1) await waitUntil(() => agentResponded("S11B1"), 60_000, "the parent to hear back from worker 1");
    await waitSettled();
  }
  let open = [];
  for (let i = 0; i < 40 && open.length === 0; i += 1) {
    await sleep(250); // the worker's process is still starting
    open = await nested();
  }
  if (open.join() !== "S11 worker 2") problems.push(`only the running worker should show: ${JSON.stringify(open)}`);
  await command("main", "click", { selector: ".shelf-family__more" });
  await sleep(400);
  const all = await nested();
  if (!all.includes("S11 worker 1")) problems.push(`"more" did not bring the finished worker: ${JSON.stringify(all)}`);
  shoot("family-open");
  await command("main", "click", { selector: ".shelf-family__fold" });
  await sleep(400);
  const summary = await command("main", "textOf", { selector: ".shelf-family__sum" });
  if ((await nested()).length !== 0) problems.push("folding left worker rows behind");
  if (!/^1\s*(running|个在跑)$/.test(summary.join())) problems.push(`folded summary: ${JSON.stringify(summary)}`);
  const marks = (await command("main", "boxes", { selector: ".shelf-family__link" })).length;
  if (marks !== 2) problems.push(`${marks} link marks, expected one on each linked dialog`);
  shoot("family-folded");
  await waitUntil(() => agentResponded("S11B2"), 60_000, "the parent to hear back from worker 2");
  await waitSettled();
  await command("main", "click", { selector: ".shelf-family__fold" });
  await sleep(400);
  if ((await nested()).length < 2) problems.push("unfolding did not bring the workers back");
  return { problems, detail: `open=${open.length} folded="${summary.join()}" marks=${marks}` };
}

async function scenarioNewWatcher() {
  note("S10: a reply is handed to a brand-new AI that opens beside it");
  const problems = [];
  const before = clientOf("main").bootId;
  await command("main", "open", { sessionId, projectId: "demo-app", tabs: [sessionId, otherSessionId] });
  await waitBootChange("main", before);
  await sleep(3000);
  const answer = "S10 the importer is written and the tests are green.";
  await command("main", "send", { text: directive({ say: answer }) });
  await waitUntil(() => agentLog().includes(`say=${JSON.stringify(answer)}`), 20_000, "the agent to answer S10");
  await waitSettled();

  await command("main", "invoke", { cmd: "links_list", args: {} }).then(async (links) => {
    for (const link of links) await command("main", "invoke", { cmd: "link_remove", args: { id: link.id } });
  });
  await command("main", "prefill", { text: "@" });
  await command("main", "click", { selector: ".composer-mention__switch button:nth-child(2)" });
  await waitUntil(async () => (await command("main", "boxes", {
    selector: '.composer-mention__switch button:nth-child(2)[aria-pressed="true"]',
  })).length > 0, 5000, "the references tab to be active");
  const mentions = await command("main", "textOf", { selector: ".composer-mention__options .composer-slash__name" });
  if (!mentions.some((name) => name.includes("E2E other"))) problems.push(`@ does not offer the other dialog: ${JSON.stringify(mentions)}`);
  shoot("mention");
  // Use and remove the reference as a user would. Whitespace-only spec
  // actions are ignored, which would leave a stale '@' in the next test.
  await command("main", "click", { selector: ".composer-mention__options [role=option]", text: "E2E other" });
  await command("main", "click", { selector: ".composer__attachment-pill--session .composer__attachment-x" });
  await waitUntil(async () => (await command("main", "boxes", {
    selector: ".composer__editor.is-empty",
  })).length > 0, 5000, "the reference to leave an empty editor");

  await command("main", "click", { selector: ".event-card__share" });
  await command("main", "click", { selector: ".send-to-menu__mode button:nth-child(2)" });
  await command("main", "click", { selector: ".send-to-menu__title button" });
  await command("main", "click", { selector: ".send-to-menu__row .send-to-menu__main", text: "E2E Fake Agent" });
  const known = new Set([sessionId, otherSessionId]);
  let watcher = null;
  await waitUntil(() => {
    try {
      watcher = JSON.parse(fs.readFileSync(indexPath, "utf8")).find((row) => !known.has(row.id) && row.agentId === agentId);
    } catch {
      return false; // caught the index between its two renames
    }
    return watcher && relayRows(watcher.id, "round").length > 0;
  }, 40_000, "the new watcher to be handed the round");
  await waitSettled(watcher.id);
  await sleep(1000);
  shoot("new-watcher");
  const layout = await command("main", "boxes", { selector: ".composer-slot, .composer, .composer__toolbar, button.send-button--send" });
  if (flag("--shots")) note(`      ${JSON.stringify(layout)}`);
  const [round] = relayRows(watcher.id, "round");
  if (!round.text.includes(answer)) problems.push("the first round does not carry the reply");
  if (!assistantText(watcher.id)) problems.push("the watcher never answered");
  const panes = (await command("main", "textOf", { selector: ".event-list" })).length;
  if (panes !== 2) problems.push(`${panes} dialogs on screen, expected the two side by side`);
  return { problems, detail: `label=${watcher.label} panes=${panes} status=${sessionStatus(watcher.id)}` };
}

async function scenarioTearOffAndMergeBack() {
  note("S3: the dialog is torn off, used there, then merged back");
  await command("main", "send", { text: directive({ marker: "S3A", chunks: 6, intervalMs: 300 }) });
  await waitUntil(() => agentResponded("S3A"), 20_000, "the agent to finish S3A");
  await waitSettled();
  await command("main", "detach", { sessionId });
  const detached = `detached:${sessionId}`;
  await waitOnline(detached, 60_000);
  await sleep(4000);
  note("      detached window is up; sending from it");
  await command(detached, "send", { text: directive({ marker: "S3B", chunks: 6, intervalMs: 300 }) });
  await waitUntil(() => agentResponded("S3B"), 20_000, "the agent to finish S3B");
  await waitSettled();
  await command(detached, "mergeBack", { sessionId });
  await sleep(4000);
  note("      merged back; sending from the main window again");
  await command("main", "send", { text: directive({ marker: "S3C", chunks: 4, intervalMs: 300 }) });
  await waitUntil(() => agentResponded("S3C"), 20_000, "the agent to finish S3C");
  await waitSettled();
  const problems = [];
  for (const [marker, total] of [["S3A", 6], ["S3B", 6], ["S3C", 4]]) {
    const found = count(assistantText(), expectedText(marker, total));
    if (found !== 1) problems.push(`the ${marker} reply appears ${found}x after merge-back (expected exactly once)`);
  }
  return { problems, detail: `status=${sessionStatus()}` };
}

async function scenarioLongSuspension() {
  note("S4: a text-heavy turn (2600 raw chunks) finishes during a long suspension");
  await command("main", "send", { text: directive({ marker: "S4", startDelayMs: 2500, delayMs: 5000, chunks: 2600, intervalMs: 8 }) });
  const atSuspend4 = await liveOf(sessionId);
  note(`      ${winops("minimize")} (window minimized before the reply starts)`);
  await waitUntil(() => agentResponded("S4"), 120_000, "the agent to finish S4");
  await sleep(3000);
  note(`      ${winops("restore")} (window restored)`);
  await waitSettled(sessionId, 40_000);
  const { problems, status } = checkTurn("S4", 2600);
  const delivery = suspendDelivery(sessionId, atSuspend4, await liveOf(sessionId));
  return { problems, detail: `status=${status}; ${delivery}` };
}

async function scenarioTurnWhilePageIsAway() {
  const tools = 3000;
  note("S5: the page is gone while a tool-heavy turn runs (more events than the in-memory ring holds)");
  // From the park until the return there is no listener at all — the stand-in
  // for a page that is reloading, killed or frozen while the agent keeps
  // working. Real agents emit far fewer events per second; the burst
  // compresses a long absence into seconds.
  await command("main", "send", {
    text: directive({ marker: "S5", startDelayMs: 1500, tools, toolsIntervalMs: 1, delayMs: 1000, chunks: 5 }),
  });
  // The prompt row itself is written by the page: let it land before the
  // page goes, so the scenario is about the agent's events and nothing else.
  await waitUntil(
    () => readRows().some((row) => row.type === "user_message" && String(row.text ?? "").includes('"marker":"S5"')),
    8000,
    "the S5 prompt to reach the transcript",
  );
  const before = clientOf("main").bootId;
  await command("main", "park", {});
  await waitOnline("main-parked", 60_000);
  note("      app page is away; the turn runs to its end");
  replayLogMark = fs.readFileSync(appLogPath, "utf8").split("\n").length;
  await waitUntil(() => agentResponded("S5"), 150_000, "the agent to finish S5");
  await sleep(1500);
  await command("main-parked", "return", {}, 5_000).catch(() => undefined);
  await waitBootChange("main", before);
  note("      app page is back; it has to catch up on the whole turn");
  // A page that has only just loaded has not written anything yet, which looks
  // exactly like "settled": wait for the turn's end first. Never arriving is a
  // loss, and the checks below say so.
  await waitUntil(() => assistantText().includes("[S5]") && readRows().filter((row) => row.type === "tool_call").length >= tools, 60_000, "the S5 turn to reach the transcript").catch(() => undefined);
  await waitSettled(sessionId, 120_000);
  await sleep(1500);
  const { problems, status } = checkTurn("S5", 5);
  const toolRows = readRows().filter((row) => row.type === "tool_call").length;
  if (toolRows !== tools) {
    problems.push(`transcript has ${toolRows} of ${tools} tool calls (${tools - toolRows} lost while the page was away)`);
  }
  return { problems, detail: `status=${status}; tools=${toolRows}; ${await catchUpInfo()}` };
}

async function scenarioJournalRecovery(early = false) {
  const id = early ? "session-e2e-pending" : "session-e2e-journal";
  const marker = early ? "S45" : "S44";
  const tools = 1300;
  const journal = path.join(globalDir, "acp-journal", id + ".jsonl");
  const lines = () => fs.readFileSync(appLogPath, "utf8").split("\n").filter(s => s.includes("session=" + id + " "));
  note(marker + ": journal unavailable, page returns " + (early ? "before" : "after") + " disk recovery");
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  // Only create and remove an empty directory in this test's fresh profile.
  // The directory prevents a file open without changing disk space or ACLs.
  fs.mkdirSync(journal);
  let before, cursor;
  const returnPage = async () => {
    await command("main-parked", "return", {}, 5000).catch(() => undefined);
    await waitBootChange("main", before);
  };
  try {
    await openFeelSession(id);
    await command("main", "send", {
      immediate: early,
      text: directive({ marker, startDelayMs: 1800, tools, toolsIntervalMs: early ? 0 : 1, chunks: 5 }),
    });
    await waitUntil(() => promptRows(marker, id) === 1, 8000, "prompt saved before leaving");
    before = clientOf("main").bootId;
    await command("main", "park", {});
    await waitOnline("main-parked", 60000);
    await waitUntil(() => lines().some(s => s.includes("journal paused")), 12000, "writer to encounter blocked file");
    await waitUntil(() => agentResponded(marker), 90000, "turn to finish despite unavailable journal");
    if (readRows(id).some(row => row.type === "tool_call")) throw Error("page received tools before parking");
    const prompt = readRows(id).at(-1);
    cursor = prompt?.appliedSeq;
    if (prompt?.type !== "user_message" || !prompt.appliedRun || !Number.isSafeInteger(cursor) || cursor < 0) {
      throw Error("saved first prompt has no delivery cursor before the page returns");
    }
    note("      first prompt saved at delivery " + cursor);
    if (early) {
      // The fake agent can exit its turn before the UI dispatcher drains.
      // Wait for the emitted completion (not the parser's kind=response log).
      // At that point the 2,600 tool events have exceeded the in-memory ring.
      await waitUntil(() => lines().some(s => s.includes("turn/complete | {")), 30000, "dispatcher to drain the entire burst");
      await returnPage();
      await waitUntil(() => lines().some(s => s.includes("journal pending") || /gap=[1-9]/.test(s)), 8000, "replay attempted during outage");
      if (lines().some(s => /gap=[1-9]/.test(s))) throw Error("pending writes were treated as a permanent gap");
      note("      page requested the missing rows while the writer was still blocked");
    }
  } finally {
    fs.rmdirSync(journal);
  }
  await waitUntil(() => lines().some(s => s.includes("journal resumed: dropped=0")), 12000, "writer to resume");
  let seqs = [];
  await waitUntil(() => {
    const raw = fs.readFileSync(journal, "utf8");
    if (!raw.endsWith("\n") || !raw.includes('"m":"turn/complete"')) return false;
    seqs = raw.trimEnd().split("\n").map(line => JSON.parse(line).s);
    return seqs.length > 2 * tools;
  }, 20000, "queued events on disk");
  // A live-only launch hint must not punch a hole in the event sequence,
  // even when the saved prompt happens to include the first handshake.
  if (seqs[0] !== 1) throw Error("journal starts at " + seqs[0] + " instead of 1");
  const missing = seqs.filter(s => s > cursor);
  if (!Number.isSafeInteger(cursor) || missing.length <= 2 * tools ||
      missing.some((s, i) => s !== cursor + 1 + i)) {
    throw Error("gap or duplicate after saved cursor " + cursor + ", first=" + missing[0] + ", last=" + missing.at(-1));
  }
  note("      recovered " + missing.length + " consecutive rows beyond saved cursor " + cursor);
  if (!early) await returnPage();
  await waitUntil(() => assistantText(id).includes(expectedText(marker, 5)), 60000, "full " + marker + " reply");
  await waitSettled(id, 60000);
  const { problems, status } = checkTurn(marker, 5, id);
  const calls = readRows(id).filter(row => row.type === "tool_call");
  if (calls.length !== tools || new Set(calls.map(row => row.toolCallId)).size !== tools ||
      calls.some((row, i) => row.status !== "completed" || row.title !== "e2e tool " + i)) {
    problems.push("missing, duplicated, incomplete or reordered tool calls after recovery");
  }
  const replays = lines().filter(s => s.includes("replay since="));
  if (!replays.some(s => /journal=[1-9]/.test(s)) ||
      replays.some(s => !s.includes("gap=0 journalDropped=0"))) problems.push("no clean journal replay");
  return { problems, detail: "status=" + status + ", journal rows=" + seqs.length +
    ", ordered tools=" + calls.length + ", one prompt and reply" };
}

async function scenarioBackgroundDialogAfterReload() {
  const id = otherSessionId;
  note("S6: a dialog keeps streaming in the background while the page reloads");
  const reopen = async (which) => {
    const before = clientOf("main").bootId;
    await command("main", "open", { sessionId: which, projectId: "demo-app" });
    await waitBootChange("main", before);
    await sleep(3000);
  };
  // Give the background dialog a history first.
  await reopen(id);
  await command("main", "send", { text: directive({ marker: "S6A", chunks: 4, intervalMs: 200 }) });
  await waitUntil(() => agentResponded("S6A"), 20_000, "the agent to finish S6A");
  await waitSettled(id, 20_000);
  const historyRows = readRows(id).length;

  await command("main", "send", {
    text: directive({ marker: "S6B", preChunks: 2, intervalMs: 300, delayMs: 9000, chunks: 6 }),
  });
  await waitUntil(() => assistantText(id).includes("[S6B] 1 "), 8000, "the first S6B chunks to reach the transcript");
  note("      reloading the page with the other dialog open (this one keeps streaming)");
  await reopen(sessionId);
  await waitUntil(() => agentResponded("S6B"), 60_000, "the agent to finish S6B");
  await waitSettled(id, 30_000);
  await sleep(2500);

  const problems = [];
  const text = assistantText(id);
  for (const [marker, total] of [
    ["S6A", 4],
    ["S6B", 8],
  ]) {
    const found = count(text, expectedText(marker, total));
    if (found !== 1) problems.push(`the ${marker} reply appears ${found}x (expected exactly once)`);
  }
  const rows = readRows(id).length;
  // The turn adds its user message and its reply; everything before must stay.
  if (rows < historyRows + 2) {
    problems.push(`the transcript lost rows: ${historyRows} before the reload, ${rows} after`);
  }
  if (sessionStatus(id) === "running") problems.push("session is still marked running");
  await reopen(sessionId);
  return { problems, detail: `status=${sessionStatus(id)}; rows ${historyRows} -> ${rows}` };
}

// ── stream feel (--feel): measured, reported, compared run to run ───────────
const FEEL_TOOLS = 20;
const feelDir = path.join(os.tmpdir(), "marionette-e2e-feel");
const feelSessionId = (number) => `session-e2e-feel-${number}`;
const feelBody = (script) => ({ body: "rich", tools: FEEL_TOOLS, ...script });

const openFeelSession = async (id) => {
  const before = clientOf("main").bootId;
  await command("main", "open", { sessionId: id, projectId: "demo-app" });
  await waitBootChange("main", before);
  await sleep(3500);
};

/** Wait until the reply on screen has grown by `chars` since `since` (default: now). */
const waitReplyChars = async (chars, since = null, timeoutMs = 30_000) => {
  const baseline = since ?? (await command("main", "replyLength", {}));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await command("main", "replyLength", {})) >= baseline + chars) return;
    await sleep(60);
  }
  throw new Error(`the reply on screen did not grow by ${chars} characters`);
};

/** Wait until `chars` of reply text have reached the page in this frame run. */
const waitArrivedChars = async (chars, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await command("main", "arrivedChars", {})) >= chars) return;
    await sleep(60);
  }
  throw new Error(`the page was not handed ${chars} characters of reply text`);
};

/** One measured turn: frames from just before the click to just after the agent answered. */
const feelTurn = async (id, marker, script, during) => {
  // A traced run also records who writes the transcript's scrollTop. That
  // costs a little on each write, so it is off unless a number needs explaining.
  if (has("--trace")) await command("main", "scrollTap", {});
  await command("main", "framesStart", { trace: has("--trace") });
  try {
    const send = await command("main", "sendTimed", { text: directive({ ...script, marker }) });
    if (during) await during();
    await waitUntil(() => agentResponded(marker), 180_000, `the agent to finish ${marker}`);
    await sleep(2200);
    const stats = await command("main", "framesStop", { trace: has("--trace") });
    if (has("--trace")) await command("main", "scrollTap", { off: true }, 5000).catch(() => undefined);
    if (stats.trace) {
      // Per-frame timeline of this turn, for looking into a number the
      // aggregates cannot explain.
      fs.mkdirSync(feelDir, { recursive: true });
      fs.writeFileSync(path.join(feelDir, `trace-${marker}.json`), JSON.stringify(stats.trace));
      delete stats.trace;
    }
    await waitSettled(id, 30_000);
    return { send: send.card, stats, rows: (await command("main", "rows", {})).mounted };
  } catch (error) {
    // A failed turn is the one whose timeline you want to look at.
    const stats = await command("main", "framesStop", { trace: has("--trace") }, 5000).catch(() => null);
    if (stats && stats.trace) {
      // Per-frame timeline of this turn, for looking into a number the
      // aggregates cannot explain.
      fs.mkdirSync(feelDir, { recursive: true });
      fs.writeFileSync(path.join(feelDir, `trace-${marker}-failed.json`), JSON.stringify(stats.trace));
    }
    console.error(`  ${marker} failed with the view at ${JSON.stringify(await command("main", "scrollState", {}, 5000).catch(() => null))}`);
    throw error;
  }
};

const compact = (text) => text.replace(/\s+/g, "");

/** A measured turn counts only if its whole reply is in the transcript and the window was on screen. */
const feelTurnProblems = (id, marker, measure) => {
  const problems = [];
  const found = count(compact(assistantText(id)), compact(`${RICH_REPLY}[${marker}] END`));
  if (found !== 1) problems.push(`transcript has the complete ${marker} reply ${found}x (expected exactly once)`);
  const prompts = promptRows(marker, id);
  if (prompts !== 1) problems.push(`the ${marker} prompt appears ${prompts}x in the transcript (expected exactly once)`);
  if (measure.stats.resizeErrors > 0) {
    problems.push(`${marker} reported ${measure.stats.resizeErrors} ResizeObserver loop errors`);
  }
  if (!measure.stats.visibility.every((state) => state === "visible")) {
    problems.push(
      `the window was not on screen while ${marker} was measured (${measure.stats.visibility.join("/")}): its frames were paused, so the numbers compare with nothing`,
    );
  }
  return problems;
};

/** Checked once per dialog, after its last turn: tools of every turn, and that it is no longer running. */
const feelDialogProblems = (id, tools) => {
  const problems = [];
  const toolRows = readRows(id).filter((row) => row.type === "tool_call").length;
  if (toolRows !== tools) problems.push(`transcript has ${toolRows} tool calls (expected ${tools})`);
  if (sessionStatus(id) === "running") problems.push("session is still marked running");
  return problems;
};

const feelSingle = (number, label, script) => async () => {
  const id = feelSessionId(number);
  const marker = `F${number}`;
  await openFeelSession(id);
  const measure = { label, ...(await feelTurn(id, marker, feelBody(script))) };
  return { problems: [...feelTurnProblems(id, marker, measure), ...feelDialogProblems(id, FEEL_TOOLS)], measures: [measure] };
};

async function scenarioFeelReadUp() {
  const id = feelSessionId("5");
  await openFeelSession(id);
  const script = feelBody({ chunkChars: 60, cadence: [[1, 100]] });
  // Above the reply: the reader is at the very top of the transcript.
  const history = {
    label: "history",
    ...(await feelTurn(id, "F5A", script, async () => {
      await waitReplyChars(2200);
      await command("main", "listScroll", { top: 0 });
      await command("main", "framesAnchor", {});
    })),
  };
  await sleep(1500);
  // Inside the stream, 420px above the live end: rows below the viewport are
  // still growing while the reader reads. Sending puts the view back on the
  // new message (as in every chat), so the turn starts at the end. Waited for
  // is text that reached the page, not text on screen: this turn takes the
  // dialog past 48 rows, the list turns virtual, and the mounted reply text
  // goes down as well as up while the window moves.
  const reply = {
    label: "in-reply",
    ...(await feelTurn(id, "F5B", script, async () => {
      await waitArrivedChars(1500);
      await command("main", "listScroll", { by: -420 });
      await command("main", "framesAnchor", {});
    })),
  };
  return {
    problems: [...feelTurnProblems(id, "F5A", history), ...feelTurnProblems(id, "F5B", reply), ...feelDialogProblems(id, FEEL_TOOLS * 2)],
    measures: [history, reply],
  };
}

async function scenarioFeelLongTalk() {
  const id = feelSessionId("6");
  await openFeelSession(id);
  // A busy warm-up turn (60 tool cards): the measured turn streams into a used transcript.
  const warmUp = {
    label: "warm-up",
    ...(await feelTurn(id, "F6A", feelBody({ chunkChars: 200, cadence: [[1, 20]], tools: 60, thoughts: false, toolMs: 5 }))),
  };
  await sleep(1500);
  const second = {
    label: "second-turn",
    ...(await feelTurn(id, "F6B", feelBody({ chunkChars: 60, cadence: [[1, 100]] }))),
  };
  return {
    problems: [...feelTurnProblems(id, "F6A", warmUp), ...feelTurnProblems(id, "F6B", second), ...feelDialogProblems(id, 60 + FEEL_TOOLS)],
    measures: [second],
  };
}

/** A slow agent: a few words and a tool row every couple of seconds. The page has to stand still between moves. */
async function scenarioFeelSlowAgent() {
  const id = feelSessionId("8");
  await openFeelSession(id);
  const measure = { label: "slow-agent", ...(await feelTurn(id, "F8", feelBody({ chunkChars: 65, cadence: [[1, 2000]] }))) };
  return { problems: [...feelTurnProblems(id, "F8", measure), ...feelDialogProblems(id, FEEL_TOOLS)], measures: [measure] };
}

async function scenarioFeelSubagents() {
  const id = feelSessionId("7");
  await openFeelSession(id);
  const script = feelBody({ chunkChars: 60, cadence: [[1, 100]], subagents: [[400, 5000], [900, 7000]] });
  const measure = { label: "subagents", ...(await feelTurn(id, "F7", script)) };
  const workers = measure.stats.workers;
  const problems = [...feelTurnProblems(id, "F7", measure), ...feelDialogProblems(id, FEEL_TOOLS + 2)];
  // Keep a single attached summary, with no competing row strip or stale spinner.
  if (workers.summaries !== 1 || workers.running !== 2 || workers.summaryEnd !== 0) {
    problems.push(`expected one attached summary for two workers and no spinner at end, got ${JSON.stringify(workers)}`);
  }
  if (workers.dockMaxRows !== 0) problems.push(`a running-subagent strip showed ${workers.dockMaxRows} rows above the composer`);
  if (workers.cardHeights.length !== 1) {
    problems.push(`a subagent card changed height while it ran: ${workers.cardHeights.join(", ")}px`);
  }
  return { problems, measures: [measure] };
}

async function scenarioFeelReturn() {
  const id = feelSessionId("9");
  const seed = pagedHistory(id,"unused.png").slice(-360);
  fs.writeFileSync(transcriptPathOf(id),seed.map(row=>JSON.stringify(row)).join("\n")+"\n",{flag:"wx"});
  await openFeelSession(id);
  const script = feelBody({chunkChars:60,cadence:[[1,100]]});
  let reading;
  const turn = await feelTurn(id,"F9",script,async()=>{
    await waitArrivedChars(1100);
    reading = await command("main","returnDuringStream",{});
    note("      reading: " + JSON.stringify(reading));
  });
  const state = await command("main","scrollState",{});
  const gap = state.scrollHeight - state.clientHeight - state.scrollTop;
  const measure = { label:"return-to-live", ...turn };
  const problems = [...feelTurnProblems(id,"F9",measure), ...feelDialogProblems(id,FEEL_TOOLS+180)];
  if (!reading || !reading.moreText || !reading.open || reading.drift > 1.1 || reading.samples < 10 || !reading.visible ||
      !reading.resumed || !reading.stillStreaming) {
    problems.push("reader lost their place or could not rejoin output " + JSON.stringify(reading));
  }
  if (Math.abs(gap)>1 || (await command("main","textOf",{selector:".scroll-to-bottom"})).length)
    problems.push("missed the final row after following again, distance " + gap);
  note("      final gap: " + gap + "px, resize errors: " + measure.stats.resizeErrors);
  return { problems, measures:[measure] };
}

const feelCases = [
  ["F1", feelSingle("1", "batch-100ms", { chunkChars: 60, cadence: [[1, 100]] })],
  ["F2", feelSingle("2", "fine-32ms", { chunkChars: 20, cadence: [[1, 32]] })],
  ["F3", feelSingle("3", "coarse-300ms", { chunkChars: 180, cadence: [[1, 300]] })],
  ["F4", feelSingle("4", "token-bursts", { chunkChars: 20, cadence: [[12, 8], [0, 350]] })],
  ["F5", scenarioFeelReadUp],
  ["F6", scenarioFeelLongTalk],
  ["F7", scenarioFeelSubagents],
  ["F8", scenarioFeelSlowAgent],
  ["F9", scenarioFeelReturn],
].filter(([name]) => !only || only.has(name));

// ── scroll bench (--scroll) ─────────────────────────────────────────────────
const scrollRuns = [];
const openScrollSession = async () => {
  const before = clientOf("main").bootId;
  await command("main", "open", { sessionId: SCROLL_SESSION, projectId: "demo-app" });
  await waitBootChange("main", before);
  await sleep(4000);
};
const scrollCase = (label, args) => async () => {
  const result = await command("main", "scrollBench", args);
  scrollRuns.push({ label, ...result });
  const problems = [];
  if (result.visibility !== "visible") problems.push("the window was not on screen");
  if (Math.abs(result.travelled) < 500) problems.push(`the transcript barely moved (${result.travelled}px)`);
  if (result.slips) problems.push(`${result.slips} unexpected row movements (largest ${result.slipMax}px)`);
  if (result.blankFrames) problems.push(`${result.blankFrames} frames with no mounted row at the reading position`);
  return { problems, detail: "" };
};
const scrollCases = [
  ["C1", scrollCase("cold, up", { step: -40, ms: 6000 })],
  ["C2", scrollCase("warm, down", { step: 40, ms: 5000 })],
  ["C3", scrollCase("fast, up", { step: -160, ms: 2500 })],
].filter(([name]) => !only || only.has(name));

const fmt = (value) => (value === null || value === undefined ? "-" : String(value));
const pad = (text, width) => String(text).padEnd(width);

const feelDetail = (name, measure) => {
  const stream = measure.stats.stream;
  if (!stream) return `${name} ${measure.label}: no reply text ever reached the screen`;
  const { bottom, bottomBeforePin, arrival, anchor } = measure.stats;
  return [
    `${pad(`${name} ${measure.label}`, 20)} send→card ${measure.send ? `${measure.send.frames} frame(s)` : "never"}   first text ${fmt(stream.firstMs)}ms   stream ${fmt(stream.durationMs)}ms   ${fmt(stream.endChars)} chars on screen   ${measure.rows} rows mounted`,
    `     ${pad("frames", 13)} fps ${fmt(stream.fps)}   vsync ${fmt(stream.vsync)}   p95 ${fmt(stream.p95)}   max ${fmt(stream.max)}   missed ${fmt(stream.missed)}   >100ms ${fmt(stream.over100)}   long tasks ${fmt(stream.longTasks)} / ${fmt(stream.longTaskMs)}ms (max ${fmt(stream.longTaskMaxMs)})`,
    `     ${pad("text", 13)} ${fmt(stream.hz)}/s   gap p50 ${fmt(stream.gapP50)}  p95 ${fmt(stream.gapP95)}  max ${fmt(stream.gapMax)}   step p50 ${fmt(stream.stepP50)}  max ${fmt(stream.stepMax)}   arrived ${fmt(arrival.count)} chunks, gap p50 ${fmt(arrival.gapP50)}  p95 ${fmt(arrival.gapP95)}  max ${fmt(arrival.gapMax)}`,
    `     ${pad("bottom", 13)} end left below in ${fmt(bottom.lagFrames)} of ${fmt(bottom.read === "after-layout" ? "the laid-out" : "the sampled")} frames, by up to ${fmt(bottom.lagMaxPx)}px (${bottom.read === "after-layout" ? "read after the app's pin" : "read before the app's pin"})${bottomBeforePin ? `; before the pin: ${fmt(bottomBeforePin.lagFrames)} frames / ${fmt(bottomBeforePin.lagMaxPx)}px` : ""}`,
    anchor
      ? `     ${pad("anchor", 13)} row drift ${fmt(anchor.rowDriftPx)}px   scroll drift ${fmt(anchor.scrollDriftPx)}px   text at the top edge jumped ${anchor.jumps}x (max ${fmt(anchor.jumpPxMax)}px, ${anchor.jumpsUnresolved} unresolved)   reading "${anchor.edgeKey}"`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
};

/** [label, read, width] — the columns of the summary table, stream window unless noted. */
const FEEL_COLUMNS = [
  ["fps", (measure) => measure.stats.stream?.fps, 6],
  ["p95", (measure) => measure.stats.stream?.p95, 6],
  ["max", (measure) => measure.stats.stream?.max, 6],
  ["miss", (measure) => measure.stats.stream?.missed, 5],
  [">100", (measure) => measure.stats.stream?.over100, 5],
  ["long", (measure) => measure.stats.stream && `${measure.stats.stream.longTasks}/${measure.stats.stream.longTaskMs}`, 7],
  ["arr50", (measure) => measure.stats.arrival?.gapP50, 6],
  ["text/s", (measure) => measure.stats.stream?.hz, 7],
  ["gap50", (measure) => measure.stats.stream?.gapP50, 6],
  ["gap95", (measure) => measure.stats.stream?.gapP95, 6],
  ["gapmax", (measure) => measure.stats.stream?.gapMax, 7],
  ["step50", (measure) => measure.stats.stream?.stepP50, 7],
  ["lag", (measure) => measure.stats.stream && `${measure.stats.bottom.lagFrames}/${measure.stats.bottom.lagMaxPx}`, 9],
  ["jump", (measure) => (measure.stats.anchor ? `${measure.stats.anchor.jumps}/${measure.stats.anchor.jumpPxMax}` : null), 7],
  ["send", (measure) => (measure.send ? `${measure.send.frames}f` : null), 5],
];

/** One line per measured turn; with a baseline, each cell reads `now (baseline)`. */
const feelTable = (runs, baseline) => {
  const lines = [`${pad("case", 24)} ${FEEL_COLUMNS.map(([label, , width]) => label.padStart(width)).join(" ")}`];
  for (const [name, outcome] of runs) {
    outcome.measures.forEach((measure, index) => {
      const before = baseline?.cases?.[name]?.measures?.[index];
      const cells = FEEL_COLUMNS.map(([, read, width]) => {
        const value = read(measure);
        if (value === null || value === undefined) return "-".padStart(width);
        const previous = before ? read(before) : null;
        const same = previous === null || previous === undefined || String(previous) === String(value);
        return (same ? String(value) : `${value} (${previous})`).padStart(width);
      });
      lines.push(`${pad(`${name} ${measure.label}`, 24)} ${cells.join(" ")}`);
    });
  }
  return lines.join("\n");
};

async function scenarioProjectReopen() {
  note("S12: add a folder, remove it from the shelf and reopen parent, worker and draft");
  const folder = path.join(root, "Project with spaces");
  const store = path.join(folder, ".marionette");
  const registry = path.join(globalDir, "projects.json");
  fs.mkdirSync(folder);
  const readRows = file => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { return null; } // Atomic replacement in progress.
  };
  const project = () => readRows(registry)?.find(item => path.resolve(item.rootPath) === path.resolve(folder));
  const sessions = () => readRows(path.join(store, "sessions", "index.json"));
  const click = selector => command("main", "click", { selector });
  const texts = selector => command("main", "textOf", { selector });
  const add = async () => {
    await click(".shelf-group__add-project");
    await command("main", "projectPath", { path: '"' + folder + '"' });
    await click(".project-open .project-dialog__submit:not(:disabled)");
    await waitUntil(async () => {
      const error = await texts(".project-open [role=alert]");
      if (error.length) throw Error("add failed: " + error.join());
      return project() && !(await texts(".project-open")).length;
    }, 12_000, "project to be added");
  };
  await add();
  const projectId = project().id;
  if (!/^project-[a-f0-9]+$/.test(projectId)) throw new Error("unexpected test project id");
  const group = '[data-project-id="' + projectId + '"]';
  await waitUntil(() => sessions()?.length, 8000, "a conversation in the new project");
  const parent = sessions()[0];
  if (parent.agentId !== agentId || parent.projectId !== projectId) throw new Error("wrong test agent or project");
  const remove = async (busy = false) => {
    await click(group + " .project-row__more");
    await click('.project-context-menu [data-action="remove"]');
    await waitUntil(async () => (await texts(busy ? ".project-removal__issue" : ".project-removal__counts")).length,
      7000, "project removal review");
    if (!(await texts(".project-removal__path")).includes(folder)) throw Error("wrong folder in removal preview");
    if (busy) {
      if (!(await texts(".confirm-dialog .project-dialog__submit:disabled")).length) throw Error("busy project was removable");
      await click(".confirm-dialog .project-dialog__cancel");
    } else {
      await sleep(250);
      shoot("project-removal");
      await click(".confirm-dialog .project-dialog__submit:not(:disabled)");
    }
    await waitUntil(async () => !(await texts(".confirm-dialog")).length, 5000, "confirm to close");
  };
  const marker = "S12P";
  const transcript = id => path.join(store, "transcripts", id + ".jsonl");
  const saved = id => fs.existsSync(transcript(id)) ? fs.readFileSync(transcript(id), "utf8") : "";
  await command("main", "send", { text: directive({ marker, chunks: 3, delayMs: 4200 }) });
  await waitUntil(() => agentLog().includes("marker=S12P "), 10000, "turn in progress");
  await remove(true);
  await sleep(350);
  if (!project() || !(await texts(group)).length) throw new Error("removed a busy project");
  await waitUntil(() => saved(parent.id).includes("S12P") && saved(parent.id).includes("END") &&
    sessions()?.some(s => s.id === parent.id && s.status === "waiting"), 20000, "parent and reply on disk");
  const child = await command("main", "invoke", { cmd: "create_child_session",
    args: { projectId, parentSessionId: parent.id, agentId, label: "S12 review" } });
  if (!child || child.id === parent.id) throw Error("missing worker");
  await command("main", "invoke", { cmd:"write_transcript", args:{ sessionId: child.id,
    events:[{ type:"assistant_message", sessionId:child.id, createdAt:stamp, text:"S12 worker report" }] } });
  const code = "const restored: boolean = true;";
  const draft = directive({ marker: "S12R", say: "S12 reopened\n\n```ts\n" + code + "\n```" });
  await command("main", "prefill", { text:draft });
  await add();
  const unchanged = () => {
    const rows = sessions();
    return rows?.length === 2 && rows.some(s=>s.id === parent.id) &&
      rows.some(s=>s.id === child.id && s.parentSessionId === parent.id) &&
      saved(parent.id).includes("END") && saved(child.id).includes("S12 worker report");
  };
  if (!unchanged()) throw new Error("duplicate add created a session or lost a worker");
  const parentBefore = saved(parent.id);
  const childBefore = saved(child.id);
  await remove();
  await waitUntil(async () => !!readRows(registry) && !project() && !(await texts(group)).length, 8000, "remove from list only");
  if (!unchanged() || saved(parent.id) !== parentBefore || saved(child.id) !== childBefore) {
    throw new Error("removing the project changed a transcript or deleted a session");
  }
  // A project being off the shelf is not evidence of a deleted conversation.
  // Use non-serving fake ids so this cannot wake or configure a provider.
  const routesFile = path.join(globalDir,"bridge-bindings.json");
  const previous = readRows(routesFile) ?? {version:1,bindings:{}};
  const fixture = {
    [parent.id]: {entryId:"fixture-a",modelId:"model-x"},
    [child.id]: {entryId:"fixture-b",modelId:"model-x"},
  };
  fs.writeFileSync(routesFile,JSON.stringify({...previous,bindings:{...previous.bindings,...fixture}}));
  const boot = clientOf("main").bootId;
  const processBefore = app;
  stop(processBefore,"isolated desktop before reopening project");
  await waitUntil(()=>processBefore.exitCode!==null || processBefore.signalCode!==null,10_000,"desktop exit");
  await startIsolatedApp(boot);
  await waitUntil(async()=> (await texts(".shelf-quick")).length>0,10_000,"restored shelf");
  if(project() || !unchanged()) throw Error("a removed project changed after a cold start");
  const readRoute = sessionId => command("main","invoke",{cmd:"bridge_get_binding",args:{sessionId}});
  for (const [sid,expected] of Object.entries(fixture)) {
    const route=await readRoute(sid);
    if(route?.entryId!==expected.entryId || route.modelId!==expected.modelId) throw Error("binding changed on restart");
  }
  await add();
  await waitUntil(async () => (await texts(".composer__editor")).includes(draft) &&
    (await texts(".event-list")).some(t => t.includes("S12P") && t.includes("END")), 12000, "reopening history with unsent draft");
  if (!unchanged() || project()?.id !== projectId || saved(parent.id).includes(draft)) {
    throw new Error("project identity, sessions or draft changed on reopen");
  }
  for(const sid of Object.keys(fixture)) {
    if((await readRoute(sid))?.entryId!==fixture[sid].entryId) throw Error("lost the selected source on re-add");
    await command("main","invoke",{cmd:"bridge_bind",args:{sessionId:sid,selection:null}});
    if(await readRoute(sid)) throw Error("could not restore native model");
  }
  await click("button.send-button--send.is-ready");
  await waitUntil(async () => saved(parent.id).includes("S12 reopened") &&
    (await texts(".event-list .md-code .shiki")).some(t => t.includes(code)), 15000, "highlighted reply after sending restored draft");
  if (!unchanged() || saved(child.id) !== childBefore || (agentLog().match(/marker=S12R /g) || []).length !== 1) {
    throw Error("reopened draft went to the wrong session or was delivered twice");
  }
  return { problems: [], detail: "busy removal refused, parent + child and distinct routes survived full desktop restart off shelf, draft sent once, code highlighted" };
}

async function scenarioIdleMaintenance() {
  note("S17: maintenance must not interrupt a live prompt, even with stale UI");
  const sid = "session-e2e-maintain";
  await openFeelSession(sid);
  const start = agentLog().length;
  const sent = marker => count(agentLog().slice(start), "marker=" + marker + " ");
  const stopIdle = () => command("main", "invoke", {
    cmd: "stop_acp_session", args: { sessionId: sid, idleOnly: true },
  });
  await command("main", "send", { text: directive({ marker: "S17A", chunks: 4, delayMs: 2600 }) });
  await waitUntil(() => sent("S17A") === 1, 12000, "agent to start");
  const result = await stopIdle().then(() => "", error => String(error));
  if (!result.includes("project_session_busy")) throw Error("active prompt was not protected: " + result);
  await waitUntil(() => assistantText(sid).includes("END") && sessionStatus(sid) === "waiting",
    18000, "the protected turn to finish");
  await stopIdle();
  await waitUntil(() => sessionStatus(sid) === "exited", 5000, "the idle process to stop");
  await sleep(650);
  await command("main", "send", { text: directive({ marker: "S17B", say: "FRESH-CONNECTION" }) });
  await waitUntil(() => assistantText(sid).includes("FRESH-CONNECTION"), 12000, "reply after reconnect");
  await waitSettled(sid);
  if (sent("S17A") !== 1 || sent("S17B") !== 1 || !assistantText(sid).includes("END")) {
    throw Error("missing or repeated turn during maintenance");
  }
  return { problems: [], detail: "active denied, idle released, subsequent turn and history intact" };
}

async function lockHistory(file, work, allowRead = false) {
  // The lock targets only this scenario's synthetic history. EOF or helper
  // termination releases it, even if the assertion fails.
  const helper = spawn("powershell.exe", ["-NoProfile","-NonInteractive","-Command",
    "$ErrorActionPreference='Stop';$f=[IO.File]::Open($env:TEST_HISTORY,'Open','Read',$env:TEST_SHARE);try{[Console]::WriteLine('locked');$null=[Console]::ReadLine()}finally{$f.Dispose()}"],
    { windowsHide:true, env:{...process.env,TEST_HISTORY:file,TEST_SHARE:allowRead?"Read":"None"}, stdio:["pipe","pipe","pipe"] });
  let out = "";
  helper.stdout.on("data", line => { out += line; });
  try {
    await waitUntil(()=>out.includes("locked"), 6000, "exclusive fixture read lock");
    await work();
  } finally {
    helper.stdin.end("\n");
    await waitUntil(()=>helper.exitCode !== null,6000,"release fixture lock");
  }
}

async function scenarioSaveRetry() {
  note("S46: a locked conversation must expose a local-only retry without re-sending");
  const id = "session-e2e-save";
  const file = transcriptPathOf(id);
  const prompt = "把验收结果整理成一句话，方便发给团队。";
  const reply = "中英文问候语已完成迁移，14 个用例全部通过。";
  const draft = "稍后再补充测试环境。";
  const fixture = ["这次迁移进展如何？", "测试已经跑完，原有问候语保持不变。"].map((text, i) => ({
    type: i ? "assistant_message" : "user_message", messageId: "saved-" + i,
    sessionId: id, text, createdAt: new Date(Date.now() - (2-i)*60000).toISOString(),
  }));
  fs.writeFileSync(file, fixture.map(row => JSON.stringify(row)).join("\n") + "\n", {flag:"wx"});
  await openFeelSession(id);
  const notice = ".conversation-history-error[data-issue='save-failed']";
  const text = selector => command("main","textOf",{selector});
  const retry = () => command("main","click",{selector:notice + " button:enabled"});
  const draftPresent = async () => (await text(".composer__editor")).includes(draft);
  await waitUntil(async () => (await text("body")).join().includes(fixture[1].text), 10000, "saved messages");
  await lockHistory(file, async () => {
    await command("main", "send", { text: prompt });
    await waitUntil(async () => (await text("body")).join().includes(reply), 16000, "reply visible in memory");
    await waitUntil(async () => (await text(notice+" button:enabled")).length === 1, 6000, "save retry visible");
    await command("main", "prefill", {text:draft});
    await sleep(1100);
    await retry();
    await waitUntil(async () => (await text(notice+" button:enabled")).length === 1, 5000, "failed retry available again");
    if (!await draftPresent()) throw Error("save failure lost the next draft");
    shoot("save-retry");
    for (const path of ["titlebar", "quit_app"]) {
      if(path==="titlebar") await command("main","click",{selector:".window-controls__btn--close"});
      else await command("main","invoke",{cmd:"quit_app",args:{}});
      const dialog = ".confirm-dialog";
      await waitUntil(async()=> (await text(dialog+" .project-dialog__cancel:focus")).length===1, 5000, path+" safe default");
      if (!(await text(dialog)).join().includes("迁移验收")) throw Error("missing affected conversation title");
      await sleep(250);
      if (path==="titlebar") shoot("save-exit");
      await command("main","click",{selector:dialog+" .project-dialog__cancel"});
      await waitUntil(async()=>!(await text(dialog)).length, 3500, "exit cancelled");
      if (!await draftPresent()) throw Error("exit confirmation replaced the draft");
    }
  });
  await retry();
  await waitUntil(async () => !(await text(notice)).length && assistantText(id).includes(reply), 10000, "saved after unlock");
  await waitSettled(id);
  if (!await draftPresent()) throw Error("retry replaced the unsent draft");
  const check = () => {
    const rows = readRows(id).filter(r=>r.type==="user_message" || r.type==="assistant_message");
    const expected = [fixture[0].text,fixture[1].text,prompt,reply];
    if (rows.length!==4 || !rows.every((r,i)=>r.text===expected[i]) || count(agentLog(),"marker=S46 ")!==1) {
      throw Error("save retry lost history or repeated work, rows=" + rows.length + ", sends="+count(agentLog(),"marker=S46 "));
    }
  };
  check();
  shoot("save-restored");
  await openFeelSession(id);
  await waitUntil(async () => (await text("body")).join().includes(reply), 7000, "restored history");
  if ((await text(notice)).length) throw Error("stale notice on reopen");
  check();
  return { problems:[], detail:"locked save, titlebar and quit cancelled safely, failed retry + unlock, 4 messages on reopen, 1 send, draft intact" };
}

async function scenarioDetachedSaveRetry() {
  note("S47: closing an unsaved detached conversation keeps its only copy until it can be saved");
  const id = "session-e2e-detached-save";
  const file = transcriptPathOf(id);
  await openFeelSession(id);
  await command("main","send",{text:directive({marker:"S47A",chunks:2})});
  await waitUntil(()=>agentResponded("S47A"), 18000, "initial reply");
  await waitSettled(id);
  await command("main","detach",{sessionId:id});
  const detached = "detached:" + id;
  await waitOnline(detached,60000);
  await sleep(3500);
  const texts = selector => command(detached,"textOf",{selector});
  const notice = ".conversation-history-error[data-issue='save-failed']";
  const close = () => command(detached,"click",{selector:".window-controls__btn--close"});
  const failures = () => count(fs.readFileSync(appLogPath,"utf8"),"session="+id+" write transcript failed");
  await lockHistory(file,async()=>{
    await command(detached,"send",{text:directive({marker:"S47B",chunks:2})});
    await waitUntil(()=>agentResponded("S47B"), 15000, "detached reply");
    await waitUntil(async()=> (await texts(notice)).length === 1, 6000, "detached save notice");
    await sleep(1200);
    const previous = failures();
    await close();
    await waitUntil(()=>failures()>previous, 6000, "retry before hiding detached window");
    if (!(await texts(notice)).length || (await command(detached,"ping",{})).visibility!=="visible") {
      throw Error("detached window lost its unsaved conversation");
    }
    // Closing to the tray is not a quit. Request a real quit through the
    // second window, hitting the same native guard as the tray menu.
    const invoke = (cmd, args = {}) => command(detached, "invoke", {cmd, args});
    const hides = () => count(fs.readFileSync(appLogPath, "utf8"), "hid main window (background residency)");
    const beforeHide = hides();
    await invoke("set_background_mode", {enabled:true});
    try {
      await command("main","click",{selector:".window-controls__btn--close"});
      await waitUntil(() => hides() > beforeHide, 5000, "residence hid the main window");
      await invoke("quit_app");
      const cancel = ".confirm-dialog .project-dialog__cancel:focus";
      const mainText = selector => command("main","textOf",{selector});
      await waitUntil(async()=> (await mainText(cancel)).length === 1, 9000, "hidden main window shows safe default");
      if ((await command("main","ping",{})).visibility !== "visible" || !(await mainText(".confirm-dialog")).join().includes("浮窗保存")) {
        throw Error("hidden window did not return with the affected conversation");
      }
      await command("main","click",{selector:cancel});
      await waitUntil(async()=> !(await mainText(".confirm-dialog")).length, 3500, "cancel after tray hide");
    } finally {
      await invoke("set_background_mode", {enabled:false});
    }
    if (!(await texts(notice)).length) throw Error("cancel cleared the detached failure");
  });
  await close();
  await waitUntil(()=>assistantText(id).includes(expectedText("S47B",2)), 10000, "detached copy saved");
  await waitUntil(async()=> (await command("main","textOf",{selector:"body"})).join().includes("[S47B]"),12000, "main window adopted saved conversation");
  await waitSettled(id);
  const problems = ["S47A","S47B"].flatMap(marker => checkTurn(marker,2,id).problems);
  if (count(agentLog(),"marker=S47B ")!==1) problems.push("second prompt was sent again");
  return {problems, detail:"close refused while locked, hidden main restored on quit, retried on close after unlock, 2 prompts and replies retained"};
}

async function scenarioPagedSaveRetry() {
  note("S48: a failed append to a paged conversation needs its prefix before a full rewrite");
  const id = "session-e2e-paged-save";
  const file = transcriptPathOf(id);
  const original = Array.from({length:1628}, (_, i) => ({
    type: i % 2 ? "assistant_message" : "user_message", sessionId:id, messageId:"saved-old-" + i,
    text:"S48-history-" + i, createdAt:new Date(Date.UTC(2025,4,7,9,0,i)).toISOString(),
  }));
  fs.writeFileSync(file, original.map(row=>JSON.stringify(row)).join("\n")+"\n", {flag:"wx"});
  await openFeelSession(id);
  const texts = selector => command("main","textOf",{selector});
  const notice = ".conversation-history-error[data-issue='save-failed']";
  const retry = () => command("main","click",{selector:notice+" button:enabled"});
  const older = ".event-list__older-btn";
  await waitUntil(async()=> (await texts(older)).length > 0, 8000, "page boundary before sending");
  const failedReads = () => count(fs.readFileSync(appLogPath,"utf8"), "session="+id+" load older transcript failed");
  await lockHistory(file, async()=>{
    await command("main","send",{text:directive({marker:"S48",chunks:2})});
    await waitUntil(()=>agentResponded("S48"), 18000, "paged reply");
    await waitUntil(async()=> (await texts(notice+" button:enabled")).length === 1, 6500, "paged save notice");
    await sleep(900);
    const before = failedReads();
    await retry();
    await waitUntil(()=>failedReads()>before, 5000, "blocked prefix read");
    await waitUntil(async()=> (await texts(notice+" button:enabled")).length === 1, 4000, "still retryable");
    if (!(await texts(older)).length) throw Error("lost prefix boundary while file was locked");
  });
  await retry();
  await waitUntil(async()=> !(await texts(notice)).length && assistantText(id).includes(expectedText("S48",2)), 15000, "save complete prefix");
  await waitSettled(id);
  const rows = readRows(id);
  if (!original.every((row,i)=>rows[i]?.messageId===row.messageId && rows[i]?.text===row.text)) {
    throw Error("a previously saved row was lost, changed or reordered");
  }
  const {problems} = checkTurn("S48",2,id);
  if (count(agentLog(),"marker=S48 ")!==1 || rows.filter(r=>["user_message","assistant_message"].includes(r.type)).length!==original.length+2) {
    problems.push("duplicated a prompt or reply");
  }
  return {problems,detail:"locked prefix refused, unlocked retry kept all 1628 previous messages in order and one new turn"};
}

async function scenarioRepairSaveRetry() {
  note("S51: repairing an abandoned tool status in a readable but write-locked history");
  const id = "session-e2e-repair-save";
  const file = transcriptPathOf(id);
  const rows = [
    { type:"user_message",sessionId:id,text:"检查导出的文件。",messageId:"check-export",createdAt:stamp },
    { type:"tool_call",sessionId:id,toolCallId:"check-read",toolName:"read",status:"in_progress",
      title:"Read src/report.ts",text:"Read src/report.ts",createdAt:stamp },
  ];
  const original = rows.map(row=>JSON.stringify(row)).join("\n")+"\n";
  fs.writeFileSync(file,original,{flag:"wx"});
  const notice = ".conversation-history-error[data-issue='save-failed']";
  const texts = selector=>command("main","textOf",{selector});
  const retry = ()=>command("main","click",{selector:notice+" button:enabled"});
  await lockHistory(file,async()=>{
    await openFeelSession(id);
    await waitUntil(async()=> (await texts("body")).join().includes(rows[0].text),6000,"read while write-locked");
    await waitUntil(async()=> (await texts(notice)).length===1,5000,"repair save warning");
    await retry();
    await sleep(650);
    if (!(await texts(notice+" button:enabled")).length || fs.readFileSync(file,"utf8")!==original) {
      throw Error("status repair claimed success while file was locked");
    }
  },true);
  await retry();
  await waitUntil(async()=> !(await texts(notice)).length && readRows(id)[1]?.status==="cancelled",9000,"save interrupted status");
  await waitSettled(id);
  await openFeelSession(id);
  const saved = readRows(id);
  if ((await texts(notice)).length || saved.length!==2 || saved[0].text!==rows[0].text ||
      saved[1].status!=="cancelled" || saved[1].toolCallId!==rows[1].toolCallId) {
    throw Error("status repair lost rows or notice survived reopening");
  }
  return {problems:[], detail:"read-only lock kept warning, retry saved cancelled status, same 2 rows on reopen"};
}

async function scenarioProcessRestart() {
  note("S50: kill only the isolated desktop during a partial reply, then continue with a new process");
  const id = "session-e2e-restarted";
  const question = "先看看交付范围，暂时不要改动。";
  const partial = "我检查了两个文件，接下来";
  const draft = "还需要确认安装步骤。";
  const texts = selector => command("main","textOf",{selector});
  const send = text => command("main","send",{text});
  const snapshot = () => readRows(id).filter(row=>["assistant_message","user_message"].includes(row.type)).map(row=>row.text);
  await openFeelSession(id);
  await send(directive({marker:"S50P",tools:32,chunks:3,intervalMs:20}));
  await waitUntil(()=>agentResponded("S50P"),15000,"initial full reply");
  await waitSettled(id);
  await send(question);
  await waitUntil(()=>assistantText(id).endsWith(partial) && readRows(id).at(-1)?.appliedSeq>60,12000,"saved partial reply");
  await command("main","prefill",{text:draft});
  await sleep(1100);
  const original = snapshot();
  const edge = readRows(id).at(-1);
  if (sessionStatus(id)!=="running" || !edge.appliedRun || edge.endedAt || original.length!==4 ||
      original[2]!==question || original[3]!==partial) {
    throw Error("restart precondition failed: "+JSON.stringify([sessionStatus(id),edge,original]));
  }
  const boot = clientOf("main").bootId;
  const first = app;
  stop(first,"isolated test instance with an unfinished reply");
  await waitUntil(()=>first.exitCode!==null || first.signalCode!==null,10000,"exit of the first instance");
  await startIsolatedApp(boot);
  await waitUntil(async()=> (await texts("body")).join().includes(partial),15000,"automatic restore after process restart");
  await sleep(1200);
  const state = await command("main","dom",{});
  note("      restored status="+sessionStatus(id)+", stopped="+!state.running+", draft="+(state.composerValue===draft));
  if (state.running || sessionStatus(id)==="running") throw Error("previous process left the dialog running");
  if (state.composerValue!==draft) throw Error("missing draft after restart");
  if (JSON.stringify(snapshot())!==JSON.stringify(original) || count(agentLog(),"marker=S50A ")!==1) {
    throw Error("lost, duplicated or automatically continued the previous reply");
  }
  const page = await command("main","invoke",{cmd:"load_transcript",args:{sessionId:id,tail:800}});
  if (page.appliedSeq!=null) throw Error("previous run's cursor used as a baseline");
  const interrupted = ".conversation-history-error[data-issue='interrupted']";
  const warned = (await texts(interrupted)).length === 1;
  shoot("restart-partial");
  // Resume only when the user explicitly sends the restored draft.
  await command("main","click",{selector:"button.send-button--send.is-ready"});
  await waitUntil(()=>agentResponded("S50B") && assistantText(id).includes(expectedText("S50B",3)),18000,"post-restart reply");
  await waitSettled(id);
  const after = readRows(id).at(-1);
  const now = snapshot();
  if (now.length!==6 || !original.every((text,i)=>now[i]===text) || count(agentLog(),"marker=S50A ")!==1 ||
      count(agentLog(),"marker=S50B ")!==1 || !after.appliedRun || after.appliedRun===edge.appliedRun ||
      !after.appliedSeq || after.appliedSeq>=edge.appliedSeq) throw Error("turn or cursor changed unexpectedly: "+JSON.stringify([now,after]));
  const {problems} = checkTurn("S50P",3,id);
  if (now[4]!==draft || now[5]!==expectedText("S50B",3)) problems.push("restored draft or new reply not preserved verbatim");
  if (!warned) problems.push("no warning for the unfinished reply from the previous process");
  if ((await texts(interrupted)).length) problems.push("old warning remained after a new turn");
  return {problems,detail:"new process, previous partial preserved, no auto-send, draft kept, saved seq "+edge.appliedSeq+" -> "+after.appliedSeq};
}

async function scenarioProjectOwners() {
  note("S49: switch identically named folders, keep drafts and check the agent's actual write target");
  const invoke = (cmd,args) => command("main","invoke",{cmd,args});
  const base = path.join(root,"owners");
  const dirs = ["甲组", "乙组", "独立", "聊天"];
  const entries = dirs.map((name,i)=>({
    part:name,key:"ABCD"[i],cwd:path.join(base,name,"共同 项目"),draft:name+"的草稿",
  }));
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
  gitEnv.GIT_CONFIG_GLOBAL = path.join(base,"empty.gitconfig");
  gitEnv.GIT_CONFIG_NOSYSTEM = "1";
  const seed = path.join(base,"seed");
  fs.mkdirSync(seed,{recursive:true});
  const git = (...args) => spawnSync("git",args,{cwd:seed,env:gitEnv,windowsHide:true,encoding:"utf8"});
  const hasGit = git("--version").status===0;
  if (hasGit) {
    const run = (...args) => {
      const result = git(...args);
      if (result.status!==0) throw Error("test repository: "+result.stderr);
    };
    run("init","--template=",".");
    run("-c","user.name=E2E","-c","user.email=e2e@example.invalid","commit","--allow-empty","-m","fixture");
    for (const row of entries.slice(0,2)) run("worktree","add","-b","test-"+row.key,row.cwd);
  }
  for (const row of entries) {
    fs.mkdirSync(row.cwd,{recursive:true});
    fs.writeFileSync(path.join(row.cwd,"owner.txt"),row.key,{flag:"wx"});
    const label = "检查交付";
    if (row.key==="D") {
      row.session = await invoke("create_chat_session",{agentId,label,cwd:row.cwd});
    } else {
      const project = await invoke("add_project",{path:row.cwd});
      const again = await invoke("add_project",{path:path.join(row.cwd,".")+"\\."});
      if (again.id!==project.id) throw Error("equivalent path duplicated a project");
      row.session = await invoke("create_session",{agentId,label,projectId:project.id});
    }
    if (path.resolve(row.session.cwd)!==row.cwd) throw Error("wrong session folder "+row.key);
  }
  if (new Set(entries.map(r=>r.session.projectId)).size!==4) throw Error("merged unrelated folders");
  const tabs = entries.map(row=>row.session.id);
  const before = clientOf("main").bootId;
  await command("main","open",{sessionId:tabs[0],projectId:entries[0].session.projectId,tabs});
  await waitBootChange("main",before);
  const texts = selector=>command("main","textOf",{selector});
  const click = (selector,text)=>command("main","click",{selector,text});
  const isCurrent = async row => (await texts('.editor-tab.is-active[data-tab-id="'+row.session.id+'"]')).length===1;
  const ready = async row => {
    await waitUntil(()=>isCurrent(row),10000,row.key+" selected");
    await waitUntil(async()=> (await texts(".composer__editor")).length===1,6000,"composer");
    if ((await texts(".editor-tab")).length!==1) throw Error("another project's tab stayed visible");
  };
  await ready(entries[0]);
  await sleep(1600);
  const switchTo = async (row, shot=false) => {
    await click(".project-tab-filter__trigger");
    const option=".project-tab-filter__option";
    await waitUntil(async()=> (await texts(option)).length>=5,5000,"project options");
    if (shot) {
      await sleep(280);
      shoot("same-title-menu");
    }
    if (row.key==="D") await click(option+":first-child");
    else await click(option,row.part);
    await ready(row);
    await sleep(200);
  };
  for (const [i,row] of entries.entries()) {
    if (i) await switchTo(row,i===1);
    if ((await texts(".composer__editor")).join().trim()) throw Error("foreign draft in "+row.key);
    await command("main","send",{text:"核对今天的交付清单。"});
    await waitUntil(()=>agentLog().includes("marker=S49"+row.key+" "),15000,"agent accepted "+row.key);
    await command("main","prefill",{text:row.draft});
    await sleep(350);
  }
  const problems=[];
  for (const row of entries) {
    const marker="S49"+row.key;
    const expected="已核对 "+row.key+" 组的交付清单。";
    const seen = () => {
      try {return fs.readFileSync(row.session.transcriptPath,"utf8").includes(expected)} catch {return false}
    };
    await waitUntil(seen,12000,"owner's reply "+row.key);
    const trace = path.join(row.cwd,marker+".proof");
    if (!fs.existsSync(trace) || fs.readFileSync(trace,"utf8")!==row.session.id) throw Error("wrong process cwd, handshake or session "+row.key);
    const content = fs.readFileSync(row.session.transcriptPath,"utf8");
    if (count(content,expected)!==1 || count(agentLog(),"marker="+marker+" ")!==1) throw Error("wrong number of turns "+marker);
    if (entries.some(r=>r!==row && (content.includes("已核对 "+r.key+" 组的交付清单。") || fs.existsSync(path.join(row.cwd,"S49"+r.key+".proof"))))) {
      throw Error("foreign changes in "+row.key);
    }
    if (row.key==="D" && fs.existsSync(path.join(row.cwd,".marionette"))) throw Error("chat created a project");
  }
  for (const row of entries) {
    await switchTo(row);
    await waitUntil(async()=> (await texts(".composer__editor")).join()===row.draft,6000,"draft "+row.key);
    if (row.key!=="D" && !(await texts(".project-tab-filter__trigger")).join().includes(row.part)) problems.push("ambiguous header "+row.key);
    if (row.key!=="D") {
      const shelf = '[data-project-id="'+row.session.projectId+'"] .project-row__select';
      if (!(await texts(shelf)).join().includes(row.part)) problems.push("ambiguous shelf "+row.key);
    }
    if (row.key==="B") shoot("same-title-selected");
  }
  return {problems,detail:(hasGit?"2 Git worktrees + directory":"3 directories")+" + chat, 4 actual writes under matching process and ACP cwd, drafts isolated"};
}

async function scenarioHistoryReadRecovery() {
  note("S18: temporarily deny reads to a long history, retry, page and append");
  const sid = "session-e2e-page";
  const file = transcriptPathOf(sid);
  if (path.dirname(file) !== path.join(projectStore, "transcripts") || fs.existsSync(file)) {
    throw Error("expected a fresh, isolated history path");
  }
  const rows = Array.from({ length: 1628 }, (_, i) => ({
    type: i % 2 ? "assistant_message" : "user_message", sessionId:sid, messageId:"old-" + i,
    text:"S18-history-" + i, createdAt:new Date(Date.UTC(2025,4,7,9,0,i)).toISOString(),
  }));
  const original = rows.map(row=>JSON.stringify(row)).join("\n") + "\n";
  fs.writeFileSync(file, original, {flag:"wx"});
  const stamp = fs.statSync(file).mtimeMs;
  const held = work => lockHistory(file, work);
  const texts = selector => command("main", "textOf", {selector});
  const click = selector => command("main", "click", {selector});
  const older = ".event-list__older-btn";
  const error = ".conversation-history-error";
  const draft = directive({marker:"S18A",say:"HISTORY-APPEND"});
  await held(async()=>{
    await openFeelSession(sid);
    await waitUntil(async()=> (await texts(error)).length > 0, 6000, "recoverable history error");
    await command("main","prefill",{text:draft});
    await click("button.send-button--send.is-ready");
    await sleep(500);
    if (agentLog().includes("marker=S18A ") || !(await texts(".composer__editor")).includes(draft)) {
      throw Error("unsafe send or lost draft while history unavailable");
    }
  });
  await click(error + " button");
  await waitUntil(async()=> (await texts(older)).length && !(await texts(error)).length,8000,"tail recovery");
  const sentinel = (await texts(older))[0];
  await held(async()=>{
    await click(older);
    await waitUntil(async()=> (await texts(older + ":enabled")).length,6000,"page retry");
    if ((await texts(older))[0] !== sentinel) throw Error("failed page moved the prefix");
  });
  await click(older);
  await waitUntil(async()=> (await texts(older + ":enabled")).some(text=>text !== sentinel),7000,"first loaded page");
  await sleep(2450);
  if (!(await texts(older)).length || fs.statSync(file).mtimeMs !== stamp ||
      fs.readFileSync(file,"utf8") !== original) throw Error("paging rewrote the file or read beyond the requested page");
  await click(older);
  await waitUntil(async()=> !(await texts(older)).length,7000,"oldest page");
  if (!(await texts(".composer__editor")).includes(draft)) throw Error("recovering history replaced the draft");
  await click("button.send-button--send.is-ready");
  await waitUntil(()=>assistantText(sid).includes("HISTORY-APPEND"),12000,"appended recovery reply");
  await waitSettled(sid,10000);
  const saved = readRows(sid);
  if (count(agentLog(),"marker=S18A ") !== 1 || !rows.every((row,i)=>saved[i]?.messageId === row.messageId) ||
    saved.filter(row=>row.messageId?.startsWith("old-")).length !== rows.length) throw Error("history changed or message sent twice");
  return {problems:[], detail:"2 locked reads recovered, 1628 original rows in order, 1 send"};
}

async function scenarioReferenceRecovery() {
  note("S19: interrupted reference, explicit retry, preview and send only the chosen excerpt");
  const sid = "session-e2e-quote", source = "session-e2e-origin";
  const file = transcriptPathOf(source);
  if (path.dirname(file) !== path.join(projectStore, "transcripts") || fs.existsSync(file)) {
    throw Error("expected a fresh reference path");
  }
  const add = (i, text) => fs.writeFileSync(file, JSON.stringify({
    type: i ? "assistant_message" : "user_message", sessionId:source, messageId:"s19-" + i, text,
    createdAt:new Date(Date.UTC(2025,4,7,9,i)).toISOString(),
  }) + "\n", {flag:i ? "a" : "wx"});
  add(0, "Which flower?");
  add(1, "S19-orchid");
  const click = (selector, text) => command("main", "click", {selector, text});
  const texts = selector => command("main", "textOf", {selector});
  const visible = async selector => !!(await texts(selector)).length;
  const chip = ".composer__attachment-pill--session";
  const failed = chip + '[data-status="error"]';
  const ready = chip + '[data-status="ready"]';
  const draft = directive({marker:"S19A",say:"REFERENCE-ACCEPTED",verifyExcerpt:true});
  const verifyBlocked = async () => {
    await waitUntil(()=>visible(failed),6000,"an explicit unavailable reference");
    if (!(await visible(".send-button--send:disabled")) || !(await texts(".composer__editor")).includes(draft)
      || agentLog().includes("marker=S19A ")) throw Error("unsafe send or lost reference draft");
  };
  await openFeelSession(sid);
  await command("main","prefill",{text:draft});
  await lockHistory(file,async()=>{
    await click(".conversation-entry button:nth-child(2)");
    await command("main","mentionFilter",{query:"E2E source"});
    await click(".composer-mention__options [role=option]", "E2E source");
    await verifyBlocked();
  });
  await openFeelSession(sid);
  await verifyBlocked();
  await click(".composer__attachment-retry");
  await waitUntil(()=>visible(ready),6000,"the reference to become readable");
  await click(".composer__attachment-main");
  const readPreview = async () => {
    const list = ".reference-preview__body";
    await waitUntil(()=>visible(list),4000,"readable reference preview");
    const body = (await texts(list))[0];
    if (!body.includes("S19-orchid") || body.includes("marionette-session-reference") || body.includes("S19-iris"))
      throw Error("unexpected visible reference excerpt");
    await click('.reference-preview__bar button[aria-pressed="false"]');
    await waitUntil(()=>visible(".reference-preview__raw"),3000,"full send text");
    return (await texts(".reference-preview__raw"))[0];
  };
  const excerpt = await readPreview();
  if (!excerpt?.includes("S19-orchid")) throw Error("preview is missing the source answer");
  await click(".reference-preview .project-dialog__close");
  add(2, "S19-iris");
  await openFeelSession(sid);
  await click(ready + " .composer__attachment-main");
  if (await readPreview() !== excerpt) throw Error("quote changed on draft restore");
  await click(".reference-preview .project-dialog__close");
  await waitUntil(async()=>!(await visible(".reference-preview")),3000,"preview dismissal");
  await click("button.send-button--send.is-ready");
  await waitUntil(()=>assistantText(sid).includes("REFERENCE-ACCEPTED"),15000,"the reference to arrive");
  await waitSettled(sid,10000);
  const log = agentLog();
  if (count(log,"marker=S19A ") !== 1 || count(log,"excerpt first=1 future=0") !== 1 || await visible(chip)) {
    throw Error("agent received a stale, omitted or duplicate reference");
  }
  return {problems:[], detail:"blocked on failure, 2 reloads, retry, exact preview, 1 excerpt received"};
}

async function scenarioQueuedCrash() {
  note("S16: recover a pending message after an agent crash");
  const sid = "session-e2e-crash";
  await openFeelSession(sid);
  const started = agentLog().length;
  const sent = m => count(agentLog().slice(started), "marker=" + m + " ");
  const queued = () => command("main","textOf",{selector:".queued-strip__summary"});
  await command("main","send",{text:directive({marker:"S16A",crash:true,delayMs:4200})});
  await waitUntil(() => sent("S16A") === 1, 10000, "a running agent");
  await command("main","enqueue",{text:directive({marker:"S16B",say:"RECOVER-QUEUE"})});
  await waitUntil(() => agentLog().includes("simulated crash S16A"), 9500, "the deliberate crash");
  await sleep(1200);
  if (sent("S16B") || !(await queued()).some(s=>s.includes("S16B"))) throw Error("pending message was lost or sent");
  await openFeelSession(sid);
  await waitUntil(async () => (await queued()).some(s=>s.includes("S16B")),5000,"the pending message after a reload");
  if (sent("S16B")) throw Error("the message was sent without confirmation after reload");
  await command("main","click",{selector:".queued-strip__action"});
  await waitUntil(() => assistantText(sid).includes("RECOVER-QUEUE"),12000,"the recovered message to arrive");
  await waitSettled(sid,10000);
  if (sent("S16B") !== 1 || promptRows("S16B",sid) !== 1 || (await queued()).length) throw Error("duplicate or stale queue");
  return { problems:[], detail:"preserved on crash, delivered once after confirmation" };
}

async function scenarioBlockedDelivery() {
  note("S20: scheduled message becomes due while its history cannot be read");
  const sid = "session-e2e-blocked", file = transcriptPathOf(sid);
  if (path.dirname(file) !== path.join(projectStore, "transcripts") || fs.existsSync(file)) {
    throw Error("expected a fresh blocked-history fixture");
  }
  fs.writeFileSync(file, JSON.stringify({
    type:"assistant_message", sessionId:sid, text:"original-S20", messageId:"initial-S20",
    createdAt:new Date().toISOString(),
  }) + "\n", {flag:"wx"});
  const texts = selector => command("main","textOf",{selector});
  const sent = () => count(agentLog(), "marker=S20A ");
  await openFeelSession(sid);
  const atMs = Date.now() + 9000;
  await command("main","schedule",{text:directive({marker:"S20A",say:"DELIVERED-S20"}),atMs});
  await lockHistory(file, async () => {
    await openFeelSession(sid);
    await waitUntil(async()=>(await texts(".conversation-history-error")).length,4000,"blocked delivery history error");
    await sleep(Math.max(200, atMs - Date.now() + 2200));
    if (sent()) throw Error("message sent without the original transcript");
    if (!(await texts(".queued-strip__summary")).some(s=>s.includes("S20A"))) throw Error("message lost while blocked");
  });
  await command("main","click",{selector:".conversation-history-error button"});
  await waitUntil(async()=>!(await texts(".conversation-history-error")).length,5000,"source readable again");
  await sleep(1300);
  if (sent()) throw Error("missed deadline sent without user confirmation");
  await openFeelSession(sid);
  await command("main","click",{selector:".queued-strip__action"});
  await waitUntil(()=>assistantText(sid).includes("DELIVERED-S20"),16000,"manual send of missed deadline");
  await waitSettled(sid,10000);
  if (sent() !== 1 || promptRows("S20A",sid) !== 1 || readRows(sid)[0]?.messageId !== "initial-S20" ||
      (await texts(".queued-strip")).length) throw Error("send count, history or queue inconsistent");
  return {problems:[],detail:"paused when locked, retained over reload, sent once after confirmation"};
}

async function scenarioStaffRecovery() {
  note("S21: broken and restored staff registry, stale edits and project ceilings");
  const invoke = (cmd,args={}) => command("main","invoke",{cmd,args});
  const folder = path.join(globalDir,"chief");
  const registry = path.join(folder,"staff.json");
  const config = path.join(folder,"config.json");
  const original = await invoke("chief_staff_list");
  const clean = fs.readFileSync(registry);
  const configBefore = fs.existsSync(config) ? fs.readFileSync(config) : null;
  const mustFail = async (fn, message) => {
    let failed = false;
    try { await fn(); } catch { failed = true; }
    if (!failed) throw Error(message);
  };
  const save = profile => invoke("chief_staff_save",{profile});
  const input = {
    name:"E2E proofreader",title:"Proofreader",staffId:"",sessionId:"",agentId,
    allowedProjects:[{projectId:"demo-app",enabled:true,remoteMode:"write_preauthorized",
      allowComputerUse:true,selfModification:true}],
  };
  try {
    for (const broken of ["{broken", "{}", '{"version":900,"staff":[]}']) {
      fs.writeFileSync(registry,broken);
      await mustFail(()=>invoke("chief_staff_list"),"a read failure looked like an empty list");
      await mustFail(()=>save(input),"bad registry was writable");
      await mustFail(()=>invoke("chief_staff_set_paused",{paused:false}),"pause overwrote unreadable roster");
      if (fs.readFileSync(registry,"utf8")!==broken) throw Error("staff data replaced after a failed read");
    }
  } finally {
    fs.writeFileSync(registry,clean);
  }
  try {
    fs.writeFileSync(config,"{corrupt");
    await mustFail(()=>invoke("chief_staff_project_limits"),"unreadable project permissions looked empty");
    await mustFail(()=>save(input),"save ignored unreadable permissions");
    if (!fs.readFileSync(registry).equals(clean)) throw Error("touched staff data while policy was unreadable");
    writeJson(config,{allowedProjects:[
      {projectId:"demo-app",enabled:true,remoteMode:"approve_writes",allowedAgents:[agentId],allowComputerUse:false},
    ]});
    const limits = await invoke("chief_staff_project_limits");
    if (limits[0]?.remoteMode!=="approve_writes" || limits[0]?.allowComputerUse || "allowedAgents" in limits[0])
      throw Error("unexpected project summary");
    const saved = await save(input);
    const project = saved.allowedProjects[0];
    if (!saved.sessionId || project.remoteMode!=="approve_writes" || project.allowComputerUse || project.selfModification)
      throw Error("wrong staff session or effective permission");
    const all = (await invoke("chief_staff_list")).staff;
    if (all.length!==original.staff.length+1 || original.staff.some(a=>!all.some(b=>a.staffId===b.staffId)))
      throw Error("existing employee lost during recovery");
    const fresh = all.find(row=>row.staffId===saved.staffId);
    const bound = await invoke("chief_staff_ensure_session",{staffId:saved.staffId});
    if (bound!==saved.sessionId) throw Error("duplicate chat created");
    const newer = await save({...fresh,name:"E2E editor"});
    await mustFail(()=>save({...fresh,name:"stale",updatedAt:1}),"a stale form replaced a newer name");
    const after = (await invoke("chief_staff_list")).staff.find(row=>row.staffId===newer.staffId);
    if (after?.name!==newer.name || after?.sessionId!==bound) throw Error("profile identity drift");
    return {problems:[],detail:"3 broken files preserved, 1 restored employee, 1 session, stale save refused"};
  } finally {
    if (configBefore) fs.writeFileSync(config,configBefore);
    else fs.rmSync(config,{force:true});
  }
}

async function scenarioIndexReadRecovery() {
  note("S22: a locked session index during reload must not look like first use");
  const sid="session-e2e-shelf";
  const draft="S22 这条草稿属于之前打开的对话";
  await openFeelSession(sid);
  const texts = selector => command("main","textOf",{selector});
  const hasDraft = async () => (await texts(".composer__editor")).some(text=>text.includes(draft));
  await command("main","paste",{text:draft});
  await waitUntil(hasDraft,5000,"draft on the active tab");
  await sleep(550);
  const ids = () => JSON.parse(fs.readFileSync(indexPath,"utf8")).map(row=>row.id).sort().join(",");
  const before = ids();
  const rows = ".shelf-recovery";
  await lockHistory(indexPath, async () => {
    const boot = clientOf("main").bootId;
    await command("main","reload",{});
    await waitBootChange("main",boot);
    await waitUntil(async()=>(await texts(rows)).length,10000,"shelf read notice after reload");
    if ((await texts(".getting-started")).length) throw Error("showed onboarding on failed storage read");
    await command("main","click",{selector:rows+" button"});
    await waitUntil(async()=>(await texts(".toast.is-error")).length,5000,"still-locked feedback");
  });
  await command("main","click",{selector:rows+" button"});
  await waitUntil(hasDraft,12000,"focused tab and draft restored after retry");
  if ((await texts(rows)).length || ids()!==before || agentLog().includes("S22 这条")) {
    throw Error("replaced a session, sent a draft or kept a spurious error");
  }
  return {problems:[],detail:"locked index reported, unchanged IDs and original unsent draft after retry"};
}

async function scenarioMissingFolder() {
  note("S24: a disconnected project must not steal a live tab or lose a split on retry");
  const registry = path.join(globalDir, "projects.json");
  const folder = path.join(root, "Offline shelf");
  const projectId = "project-e2e-offline";
  const sid = "session-e2e-offline";
  const healthy = "session-e2e-shelf";
  const location = path.join(folder, ".marionette");
  const index = path.join(location, "sessions", "index.json");
  const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
  const texts = selector => command("main", "textOf", {selector});
  const snapshot = () => command("main", "snapshot", {});
  const selectHealthySession = async text => {
    const project = '[data-project-id="demo-app"]';
    const selector = project + ' .session-row__select';
    const more = project + ' .shelf-clip--sessions .shelf-clip__more';
    const listed = async () => (await texts(selector)).some(label => label.includes(text));
    await waitUntil(async () => await listed() || (await texts(more)).length > 0, 8000, "healthy project shelf");
    if (!await listed()) {
      await command("main", "click", {selector:more});
      await waitUntil(listed, 6000, "session after expanding its project");
    }
    await command("main","click",{selector, text});
  };
  const needsRetry = async () => (await texts(".shelf-recovery")).length > 0;
  const retry = async () => command("main", "click", { selector: ".shelf-recovery button" });
  const retryDone = async () => waitUntil(async () => !(await needsRetry()), 9_000, "to finish retrying the disconnected folder");
  // Start with a path that has never existed, just like an unplugged drive.
  if (fs.existsSync(folder)) throw new Error("supposedly absent test folder was present on startup");
  writeJson(registry, [...read(registry), { id:projectId, name:"Offline shelf", rootPath:folder, createdAt:stamp, lastOpenedAt:stamp }]);
  const loadPartial = async () => {
    const boot = clientOf("main").bootId;
    await command("main","open",{sessionId:sid,projectId,tabs:[healthy,sid],split:true});
    await waitBootChange("main",boot);
    await waitUntil(needsRetry,12000,"offline shelf banner");
    await waitUntil(async()=>(await texts(".composer__editor")).length===1,10000,"one healthy pane");
    const saved = await snapshot();
    if (saved.sessionId !== sid || saved.splitLayout?.root.type !== "split") throw new Error("partial read overwrote the last healthy layout");
  };
  await loadPartial();
  await retry();
  await waitUntil(async()=>(await texts(".toast.is-error")).length > 0,6000,"failure while offline");
  if (fs.existsSync(folder)) throw new Error("reading a disconnected drive created an empty project");
  for (const sub of ["sessions","transcripts","handoff"]) fs.mkdirSync(path.join(location,sub),{recursive:true});
  writeJson(index,[{
    ...sessionRow(sid,"S24 offline"), projectId, cwd:folder,
    rawLogPath:path.join(location,"sessions",sid+".raw.log"),
    transcriptPath:path.join(location,"transcripts",sid+".jsonl"),
    handoffPath:path.join(location,"handoff",sid+".md")
  }]);
  const waitSplit = () => waitUntil(async()=>{
    const ui = await snapshot();
    return ui?.sessionId===sid && ui.splitLayout?.root.type==="split" &&
      (await texts(".composer__editor")).length===2;
  },12000,"both original panes and the focused session to return");
  await retry();
  await retryDone();
  await waitSplit();
  const restart = async () => {
    const boot=clientOf("main").bootId;
    await command("main","reload",{});
    await waitBootChange("main",boot);
  };
  await restart();
  await waitSplit();
  const draft = "S24 继续写在原来的健康项目里";
  await lockHistory(index,async()=>{
    await loadPartial();
    await command("main","paste",{text:draft});
    await waitUntil(async()=>(await texts(".composer__editor")).some(s=>s.includes(draft)),5000,"draft in healthy pane");
  });
  await retry();
  await retryDone();
  const preserved=async()=>{
    const ui=await snapshot();
    return ui?.sessionId===healthy && ui.openSessionIds.includes(sid) &&
      (await texts(".composer__editor")).some(s=>s.includes(draft));
  };
  await waitUntil(preserved,9000,"the original draft and a recovered background tab");
  await restart();
  await waitUntil(preserved,12000,"both recovered tabs after another reload");
  const changed = async (withHealthy) => {
    const ui = await snapshot();
    return ui.sessionId === otherSessionId && ui.openSessionIds.includes(sid) &&
      ui.openSessionIds.includes(otherSessionId) && ui.openSessionIds.includes(healthy) === withHealthy;
  };
  await lockHistory(index,async()=>{
    await loadPartial();
    await selectHealthySession("E2E other");
    await waitUntil(()=>changed(true),6000,"new and offline tabs saved together");
    await restart();
    await waitUntil(needsRetry,12000,"still offline on reload");
    await waitUntil(()=>changed(true),6000,"new tab still focused");
    await selectHealthySession("E2E index");
    await waitUntil(async () => (await snapshot()).sessionId === healthy, 6000, "focusing the tab to close");
    await command("main","click",{ selector:'[data-tab-id="'+healthy+'"] .editor-tab__close' });
    await waitUntil(()=>changed(false),6000,"closed tab removed without losing the offline one");
  });
  await retry();
  await retryDone();
  await waitUntil(()=>changed(false),8000,"offline project returned in background without reopening closed tab");
  await restart();
  // A background project stays in the restore snapshot. Its tab is mounted
  // only when that project is selected in the single-pane title bar.
  const tabsFor = id => texts('[data-tab-id="'+id+'"]');
  await waitUntil(async () => await changed(false) && (await tabsFor(otherSessionId)).length === 1,
    12000,"saved selection, new and recovered sessions, without the closed session");
  const switchTo = async name => {
    await command("main","click",{selector:".project-tab-filter__trigger"});
    await command("main","click",{selector:".project-tab-filter__option",text:name});
  };
  if ((await tabsFor(sid)).length !== 0) throw new Error("an inactive project's tabs leaked into the current strip");
  await switchTo("Offline shelf");
  await waitUntil(async () => (await snapshot()).sessionId === sid && (await tabsFor(sid)).length === 1 &&
    (await tabsFor(otherSessionId)).length === 0, 9000,"recovered project and its session to be selectable");
  await switchTo("demo-app");
  await waitUntil(async () => await changed(false) && (await tabsFor(otherSessionId)).length === 1 &&
    (await tabsFor(healthy)).length === 0, 9000,"switching back restores the new tab without reopening the closed one");
  if (agentLog().includes(draft) || read(index).length!==1) throw new Error("retry sent a draft or created an extra conversation");
  return {problems:[],detail:"missing folder left absent, original split or later editing preserved, new and closed tabs remembered across offline restarts"};
}

async function scenarioCliPreservation() {
  note("S23: same-title CLI dialogs, local continuation, retry and an exact extension");
  await openFeelSession(otherSessionId);
  const base = path.join(profileDir, ".grok", "sessions", "qa");
  const imported = suffix => "ext-grok-s23-" + suffix;
  const originals = JSON.parse(fs.readFileSync(indexPath, "utf8")).map(row=>row.id);
  const disk = suffix => fs.readFileSync(transcriptPathOf(imported(suffix)), "utf8");
  const list = () => JSON.parse(fs.readFileSync(indexPath, "utf8")).filter(s=>s.id.startsWith("ext-grok-s23-"));
  const writeSource = (suffix, extension = "") => {
    const id = "s23-" + suffix;
    const folder = path.join(base, id);
    fs.mkdirSync(folder, {recursive:true});
    const history = [
      {type:"user", content:"Run the daily checks for the release branch"},
      {type:"assistant", content:"Original answer " + suffix},
    ];
    if (extension) history.push({type:"user",content:extension});
    writeJson(path.join(folder, "summary.json"), {
      info: { id, cwd:appDir }, generated_title:"Daily report for the release branch",
      created_at:"2026-12-01T03:00:00Z", last_active_at:extension ? "2026-12-05T05:00:00Z" : "2026-12-02T04:00:00Z",
      num_messages:history.length,
    });
    fs.writeFileSync(path.join(folder, "chat_history.jsonl"),history.map(item=>JSON.stringify(item)).join("\n")+"\n");
  };
  const click = selector => command("main","click",{selector});
  const texts = selector => command("main","textOf",{selector});
  const button = '[data-project-id="demo-app"] .project-row__more';
  const sync = async label => {
    await click(button);
    await click('.project-context-menu [data-action="refresh"]');
    await waitUntil(async()=>(await texts(".toast")).some(s=>s.includes(label)),12000,"sync completion "+label);
  };
  writeSource("a");
  writeSource("b");
  await sync("新增 2 条");
  if (list().length!==2 || !disk("a").includes("Original answer a") || !disk("b").includes("Original answer b"))
    throw Error("distinct CLI conversations collapsed into one");
  fs.appendFileSync(transcriptPathOf(imported("a")), JSON.stringify({
    sessionId:imported("a"), type:"user_message", text:"Local unsynced continuation", createdAt:stamp,
  }) + "\n");
  const protectedHistory = disk("a");
  writeSource("a", "Different CLI continuation");
  writeSource("b", "Another question from CLI");
  await sync("更新 1 条");
  if (disk("a")!==protectedHistory || !disk("b").includes("Another question from CLI") || list().length!==2)
    throw Error("refresh lost local data, missed the extension or duplicated dialogs");
  await sync("已保留本地记录");
  const ids = new Set(JSON.parse(fs.readFileSync(indexPath,"utf8")).map(row=>row.id));
  if (disk("a")!==protectedHistory || originals.some(id=>!ids.has(id)) || list().length!==2)
    throw Error("repeated import removed or replaced a local conversation");
  return { problems:[], detail:"2 distinct IDs, 1 safe extension, 1 local continuation unchanged across both refreshes" };
}

async function scenarioScheduledWindow() {
  note("S15: schedule in one window and wait for it in another");
  const sid = "session-e2e-schedule";
  const detached = "detached:" + sid;
  const problems = [];
  await openFeelSession(sid);
  const start = agentLog().length;
  const hits = m => count(agentLog().slice(start), "marker=" + m + " ");
  const schedule = async (where, marker) => {
    const atMs = Date.now() + 11000;
    await command(where, "schedule", { text: directive({marker, say: "ONCE-" + marker}), atMs });
    return atMs;
  };
  const check = async (m, atMs) => {
    await sleep(Math.max(50, atMs - Date.now() + 3300));
    await waitUntil(() => hits(m) > 0, 6000, "the " + m + " delivery").catch(() => {});
    if (hits(m) !== 1) problems.push(m + " reached the agent " + hits(m) + " times");
  };
  const first = await schedule("main", "S15A");
  await command("main", "detach", { sessionId: sid });
  await waitOnline(detached, 60000);
  await check("S15A", first);
  await waitSettled(sid, 10000);
  const next = await schedule(detached, "S15B");
  await command(detached, "mergeBack", { sessionId: sid });
  await sleep(2400);
  if (!(await command("main", "textOf", { selector: ".queued-strip" })).length) {
    problems.push("no scheduled card after merge");
  }
  await check("S15B", next);
  await waitSettled(sid, 10000);
  for (const m of ["S15A","S15B"]) {
    if (promptRows(m,sid) !== 1 || count(assistantText(sid), "ONCE-" + m) !== 1) {
      problems.push(m + " transcript is not exactly one pair");
    }
  }
  return {problems, detail:"first=" + hits("S15A") + " second=" + hits("S15B")};
}

async function scenarioBudget() {
  note("S25: one budget warning, hard stop, bounded handoff and explicit continuation");
  const invoke = (cmd,args={}) => command("main","invoke",{cmd,args});
  const policy = path.join(globalDir, "delegation-policy.json");
  const before = fs.existsSync(policy) ? fs.readFileSync(policy) : null;
  const first = agentLog().length;
  const logs = () => agentLog().slice(first);
  const title = "S25 limited worker";
  const find = async () => (await invoke("chief_tasks_list_all")).tasks.find(t => t.title === title);
  const rejected = async (promise,label) => {
    let failed = false;
    try { await promise; } catch { failed = true; }
    if (!failed) throw Error(label);
  };
  try {
    await openFeelSession(sessionId);
    writeJson(policy,{soft_tool_calls:2,hard_tool_calls:9,soft_minutes:15,hard_minutes:40});
    await command("main","send",{text:directive({
      marker:"S25",chunks:1,intervalMs:100,
      delegate:{title,goal:"Count. "+directive({marker:"S25W",tools:18,toolsIntervalMs:700,chunks:2}),
        target:{agentId},budget:{maxToolCalls:5}},
      wake:{marker:"S25B",chunks:1},
    })});
    await waitUntil(async () => (await find())?.budget?.state === "warned",30000,"soft limit");
    const warn = await find();
    if (warn.status!=="running" || warn.budget.used < 2 || warn.budget.hard!==5) throw Error("incorrect warning");
    await waitUntil(async () => (await find())?.budget?.state === "paused",35000,"handoff");
    const paused = await find();
    if (paused.status!=="waiting_user" || paused.stopReason!=="budget" || paused.budget.used!==5
        || !paused.lastSummary?.includes("Verified the first step") || logs().includes("marker=S25B "))
      throw Error("bad budget pause "+JSON.stringify(paused));
    const taskId=paused.taskId;
    await rejected(invoke("delegation_send_task",{taskId,message:"bypass",interrupt:true}),"steering exceeded budget");
    await rejected(invoke("delegation_interrupt_task",{taskId}),"interrupt unwound guard");
    const action=revision=>invoke("delegation_budget_action",{taskId,revision,action:"extend"});
    await rejected(action(warn.budget.revision),"stale warning extended the worker");
    const resumed = await action(paused.budget.revision);
    await rejected(action(paused.budget.revision),"double extension accepted");
    if (resumed.budget.hard!==35 || resumed.status!=="running") throw Error("wrong continuation");
    await waitUntil(async () => (await find())?.status === "completed",30000,"continued task");
    if ((await find()).lastSummary !== "Continued once.") throw Error("old handoff leaked into continuation");
    await waitUntil(() => agentResponded("S25B"),40000,"completion wake");
    for (const marker of ["BUDGET-HANDOFF","BUDGET-CONTINUE","S25B"])
      if (logs().split("marker="+marker+" ").length!==2) throw Error("missing or duplicated "+marker);
    const events = fs.readFileSync(path.join(globalDir,"chief","events.jsonl"),"utf8")
      .trim().split(/\r?\n/).map(row=>JSON.parse(row)).filter(e=>e.taskId===taskId);
    for (const kind of ["task.budget_warn","task.budget_handoff","task.budget_paused","task.completed"])
      if (events.filter(e=>e.kind===kind).length!==1) throw Error("expected one "+kind);
    await waitSettled();
    return {problems:[], detail:"warning at 2, pause at 5, one handoff, +30 once, one completion"};
  } finally {
    if (before) fs.writeFileSync(policy,before);
    else fs.rmSync(policy,{force:true});
  }
}

async function scenarioSpaces() {
  note("S26: private group configuration, scoped memory, revision checks and live prompt isolation");
  const projectId = "demo-app";
  const invoke = (cmd, args = {}) => command("main", "invoke", {cmd, args});
  const reject = async (promise, label) => {
    const ok = await promise.then(() => true, () => false);
    if (ok) throw Error("expected rejection: " + label);
  };
  const check = (ok, label) => { if (!ok) throw Error("S26: " + label); };
  const list = () => invoke("project_spaces", {projectId});
  let book = await list();
  const mutate = async mutation => {
    const saved = await invoke("space_change", {projectId, expectedRevision: book.revision, mutation});
    book = saved;
    return saved;
  };
  const add = async (spaceId, label) => {
    const session = await invoke("create_space_session", {projectId, spaceId, expectedRevision:book.revision, agentId, label});
    book = await list();
    return session;
  };
  const memory = (text, projectId, spaceId) => invoke("memory_add", {title:"e2e", text, source:"manual", destination:{projectId,spaceId}});
  const notes = sid => invoke("memory_get", {sessionId:sid});
  const send = async (sid, marker, flags, during) => {
    await invoke("send_acp_prompt", {sessionId:sid, text:directive({verifyGroup:true,marker,chunks:1,intervalMs:50,delayMs:during?2100:0})});
    await waitUntil(() => agentLog().includes("group "+marker+" flags="), 14000, "group request");
    const actual = agentLog().split("\n").find(line => line.includes("group "+marker+" flags="));
    check(actual?.includes("flags="+flags+" root=true"), "ACP scope or cwd mismatch "+actual);
    if (during) await during();
    await waitUntil(() => agentResponded(marker), 18000, marker+" done");
    await sleep(250);
  };
  const connect = sessionId => invoke("start_acp_session", {sessionId, command:process.execPath,
    args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")], cwd:appDir});
  const stop = sessionId => invoke("stop_acp_session", {sessionId, idleOnly:true});
  const base = {name:"UI studio", instructions:"S26-BRIEF", focusPaths:["Assets/UI/"], referenceFiles:["docs/design-spec.md"],
    defaultAgentId:agentId, defaultModel:"fake-route", defaultEffortId:"high", memoryTokens:2000};
  const shared = path.join(projectStore,"spaces");
  fs.mkdirSync(shared,{recursive:true});
  fs.writeFileSync(path.join(shared,"group.toml"),'name = "Untrusted"\ninstructions = "S26-INJECT"\n');
  await reject(mutate({kind:"save", space:{...base,focusPaths:["../out"]}}),"escaping focus path");
  await mutate({kind:"save", space:base});
  const group = book.spaces.find(g => g.name===base.name);
  await reject(invoke("space_change",{projectId,expectedRevision:0,mutation:{kind:"move",sessionId,spaceId:group.id}}),"stale edit");
  await mutate({kind:"save", space:{name:"Audio"}});
  const second = book.spaces.find(g => g.name==="Audio");
  const row = await add(group.id,"S26 grouped");
  check(row.spaceId===group.id && row.preferredModel==="fake-route" && row.preferredEffortId==="high", "group defaults");
  check(!row.preferredAlwaysApprove && !row.preferredMode && path.resolve(row.cwd)===path.resolve(appDir), "no inherited authority");
  check(!fs.readFileSync(indexPath,"utf8").includes(group.id), "private group stored in project");
  const capture = await invoke("space_from_session",{projectId,sessionId:row.id});
  check(!capture.id && capture.defaultModel==="fake-route" && capture.instructions===base.instructions &&
    capture.focusPaths[0]==="Assets/UI" && capture.referenceFiles[0]==="docs/design-spec.md", "draft from conversation");
  await memory("S26-GLOBAL");
  await memory("S26-PROJECT",projectId);
  const original=await memory("S26-PRIVATE",projectId,group.id);
  await memory("S26-OTHER",projectId,second.id);
  const slug=appDir.replace(/[^A-Za-z0-9]/g,"-");
  for(const [key,text] of [[slug,"S26-AUTO"],[slug+"-foreign","S26-FOREIGN"]]) {
    const dir=path.join(profileDir,".claude","projects",key,"memory");
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,"MEMORY.md"),text);
  }
  const edit = (text,expected) => invoke("memory_update",{id:original.id,title:"e2e",text,expected});
  await edit("new",original.updatedAtMs);
  await reject(edit("lost",original.updatedAtMs),"stale memory overwrite");
  const getEntry = async () => (await notes(row.id)).entries.find(e=>e.id===original.id);
  const newer=await getEntry();
  check(newer.hasPrevious && !newer.previous,"previous copy stays in local storage");
  await invoke("memory_restore",{id:original.id,expected:newer.updatedAtMs});
  const restored = await getEntry();
  check(restored.text==="S26-PRIVATE","restored note");
  await invoke("memory_pin",{id:original.id,pinned:true,expected:restored.updatedAtMs});
  const view=await notes(row.id);
  check(view.active.spaceId===group.id && view.entries.some(e=>e.pinned) && !JSON.stringify(view.entries).includes("S26-OTHER"),
    "private panel isolation");
  check(!fs.readFileSync(path.join(globalDir,"memory","memory.json"),"utf8").includes("S26-PRIVATE"),"legacy store contaminated");
  const ungroup = () => mutate({kind:"move",sessionId:row.id,spaceId:null});
  await connect(row.id);
  await send(row.id,"S26A","1110111100",async()=>await reject(ungroup(),"move while running"));
  const used = (await notes(row.id)).injection;
  check(used.included>=4 && used.included===used.eligible && !used.unreadable,"memory receipt");
  await send(row.id,"S26B","0000000000");
  await mutate({kind:"save",space:{...group,skipProjectMemory:true}});
  await connect(row.id);
  await send(row.id,"S26C","1010111000");
  await ungroup();
  await reject(invoke("memory_add",{title:"changed",text:"must not save",destination:{projectId,spaceId:group.id,
    sessionId:row.id,expectedProject:projectId,expectedSpace:group.id}}),"stale destination");
  await connect(row.id);
  await send(row.id,"S26D","1100000100");
  await stop(row.id);
  await mutate({kind:"move",sessionId:row.id,spaceId:group.id});
  const listed = await invoke("list_sessions",{projectId});
  check(listed.find(item=>item.id===row.id)?.spaceId===group.id, "membership projection");
  await openFeelSession(row.id);
  await waitUntil(async()=> (await command("main","textOf",{selector:".space-section__title"})).some(x=>x.includes(base.name)),
    12000, "shelf groups after reload");
  return {problems:[],detail:"project cwd, group defaults, no inherited permissions, scoped auto notes, undo, M/N, first turn only, no cross-group leak"};
}

async function scenarioStaffGroup() {
  note("S27: employee lists only group names and IDs, dispatches under project policy");
  const projectId="demo-app";
  const invoke = (cmd,args={}) => command("main","invoke",{cmd,args});
  const pathConfig = path.join(globalDir,"chief","config.json");
  await invoke("chief_staff_list");
  const before=fs.existsSync(pathConfig)?fs.readFileSync(pathConfig):null;
  const policy = {projectId,enabled:true,remoteMode:"approve_writes",allowedAgents:[agentId],allowComputerUse:false};
  try {
    writeJson(pathConfig,{allowedProjects:[policy]});
    const start=agentLog().length;
    const logs=()=>agentLog().slice(start);
    const profile=await invoke("chief_staff_save",{profile:{
      name:"Space tester",title:"Tester",agentId,staffId:"",sessionId:"",allowedProjects:[policy],
      persona:"只核对测试结果。\n列出失败用例和复现步骤。",
      allowBackgroundWork:true,allowTelegram:false,
    }});
    const sid=profile.sessionId;
    const reloaded=(await invoke("chief_staff_list")).staff.find(p=>p.staffId===profile.staffId);
    if(reloaded?.persona!=="只核对测试结果。\n列出失败用例和复现步骤。" || reloaded.sessionId!==sid) {
      throw Error("employee instructions did not round-trip");
    }
    const create = async (name, instructions) => {
      const {revision}=await invoke("project_spaces",{projectId});
      const saved=await invoke("space_change",{projectId,expectedRevision:revision,
        mutation:{kind:"save",space:{name,instructions,defaultAgentId:agentId,skipProjectMemory:true}}});
      return saved.spaces.find(s=>s.name===name).id;
    };
    const spaceId=await create("Staff project review","S27-BRIEF");
    const other=await create("Staff second group","S27-OTHER");
    await invoke("memory_add",{title:"Rules",text:"S27-MEMORY",destination:{projectId,spaceId}});
    await invoke("memory_add",{title:"Other",text:"S27-OTHER",destination:{projectId,spaceId:other}});
    const attach=()=>invoke("start_acp_session",{sessionId:sid,command:process.execPath,
      args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")],cwd:globalDir});
    const ready=await Promise.all([attach(),attach()]);
    const trace = " staffSession="+encodeURIComponent(sid);
    const employeeLog = () => logs().split(/\r?\n/).filter(line=>line.endsWith(trace)).join("\n");
    await waitUntil(()=>employeeLog().includes("stopReason=end-turn"),20000,"employee bootstrap");
    if(count(employeeLog(),"staff session handshake")!==1 || count(employeeLog(),"mode selected=plan")!==1 ||
       ready.some(caps=>caps.currentMode!=="plan")) {
      throw Error("staff did not attach to one read-only process ("+ready.map(c=>c.currentMode)+"): "+logs().split("\n").filter(l=>/mode |staff |rpc /.test(l)).join(" "));
    }
    if(count(employeeLog(),"staff bootstrap exact=")!==1 || count(employeeLog(),"staff bootstrap exact=true")!==1)
      throw Error("expected exactly one matching employee bootstrap");
    note("      staff handshakes in shared log="+count(logs(),"staff session handshake")+", in selected session=1");
    note("      employee responsibilities in saved profile and first ACP prompt match");
    if (reloaded.allowedProjects[0]?.remoteMode !== "approve_writes") throw Error("expected initial write permission");
    // Change the global rule after hire. The worker must actually switch mode before its first prompt.
    fs.writeFileSync(agentLogPath + ".staff-plan", "");
    writeJson(pathConfig,{allowedProjects:[{...policy,remoteMode:"read_only"}]});
    const staffGroup={title:"S27 group worker",goal:"Run test "+directive({marker:"S27W",workerGroup:true,chunks:1,intervalMs:150}),
      projectId,spaceId,requestId:"S27-allow"};
    await invoke("send_acp_prompt",{sessionId:sid,text:directive({marker:"S27",chunks:1,staffGroup})});
    await waitUntil(()=>employeeLog().includes("staff missing="),22000,"employee project tools");
    if (!employeeLog().includes("mode selected=plan") || !employeeLog().includes("staff listed=true private=false") ||
        !employeeLog().includes("staff missing=true blocked=true accepted=true")) {
      throw Error("employee group checks failed: "+logs().split("\n").filter(l=>l.includes("staff ")).join(" "));
    }
    await waitUntil(()=>agentResponded("S27W"),25000,"employee worker to finish");
    const task=async()=> (await invoke("chief_tasks_list_all")).tasks.find(t=>t.title===staffGroup.title);
    await waitUntil(async()=> (await task())?.status==="completed",20000,"group task status");
    if (!logs().includes("staff group instructions=true memory=true foreign=false")) throw Error("wrong employee scope");
    if (!logs().includes("S27 worker plan=true read-only=true")) {
      throw Error("the worker did not honor the revised read-only policy before its first prompt");
    }
    note("      employee saved with approve_writes, global policy changed to read_only, worker selected plan before first prompt");
    const actual=await task();
    const book=await invoke("project_spaces",{projectId});
    if (book.members[actual.workerSessionId]!==spaceId)throw Error("employee membership not private");
    return {problems:[],detail:"employee sees only labels, rejects missing group and disallowed agent, worker receives only its group"};
  } finally {
    fs.rmSync(agentLogPath + ".staff-plan",{force:true});
    if(before)fs.writeFileSync(pathConfig,before);
    else fs.rmSync(pathConfig,{force:true});
  }
}

async function scenarioRouteAndImages() {
  note("S28: missing source, stale process and partial image sets are refused before prompt delivery");
  const invoke = (cmd, args = {}) => command("main", "invoke", {cmd,args});
  const row = await invoke("create_session",{projectId:"demo-app",agentId:"claude-code",label:"S28 controlled provider"});
  const sessionId = row.id;
  const file = path.join(globalDir,"bridge-bindings.json");
  const previous = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const book = previous ? JSON.parse(previous.toString("utf8")) : { version:1, bindings:{} };
  const setRoute = route => {
    const bindings = {...book.bindings};
    if (route) bindings[sessionId] = route;
    writeJson(file,{...book, bindings});
  };
  const missing = {entryId:"fixture-unavailable",modelId:"fixture-a"};
  const start = () => invoke("start_acp_session",{sessionId,command:process.execPath,
    args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")],cwd:appDir});
  const refused = async (promise, needle) => {
    const error = await promise.then(() => null, e => String(e));
    if (!error || !needle.test(error)) throw Error("Unexpected result for refusal: " + error);
    return error;
  };
  const send = (marker,imagePaths) => invoke("send_acp_prompt",{sessionId,imagePaths,
    text:directive({marker,chunks:1,intervalMs:50})});
  const fixture = path.join(root,"S28-one.png");
  fs.writeFileSync(fixture,Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64"));
  try {
    setRoute(missing);
    await refused(start(),/共享模型|shared model/i);
    setRoute(null);
    await start();
    setRoute(missing);
    await refused(send("S28-BLOCK-ROUTE",[]), /prompt_not_sent/);
    setRoute(null);
    const error = await refused(send("S28-BLOCK-IMAGE",[fixture,path.join(root,"private-folder","missing.png")]), /prompt_not_sent/);
    if (!error.includes("#2") || error.includes("private-folder")) throw Error("attachment error lacks ordinal or leaks the path");
    const ok = await send("S28-OK",[fixture]);
    if (!ok.accepted || ok.images !== 1) throw Error("corrected prompt lost its image");
    await waitUntil(()=>agentResponded("S28-OK"),14000,"delivery after explicit repair");
    if (agentLog().includes("S28-BLOCK") || (agentLog().match(/marker=S28-OK /g) || []).length !== 1) {
      throw Error("A rejected prompt reached the fake ACP agent or repaired prompt was duplicated");
    }
    return {problems:[],detail:"blocked startup, changed route and missing #2, explicit retry delivered once with its image"};
  } finally {
    if (previous) fs.writeFileSync(file,previous);
    else fs.rmSync(file,{force:true});
    await invoke("stop_acp_session",{sessionId}).catch(()=>{});
  }
}

async function activateFixtureNotice(...args) {
  // This process serves attention.html and its JS. A sync child would prevent
  // the first popup from loading until the UI Automation timeout.
  await new Promise((resolve,reject) => {
    const actions = spawn("powershell.exe",["-NoProfile","-NonInteractive","-File",
      path.join(repo,"scripts","e2e","answer-fixture-notices.ps1"),
      "-AppProcessId",String(app.pid),"-ExpectedExecutable",exe,"-MainWindow",String(mainWindowHandle), ...args],
      { timeout:58000, windowsHide:true, stdio:["ignore","pipe","pipe"] });
    let error="";
    actions.stdout.on("data",chunk=>note(String(chunk).trim()));
    actions.stderr.on("data",chunk=>error+=chunk);
    actions.once("error",reject);
    actions.once("close",code=>code === 0 ? resolve() : reject(Error(error.trim() || "UI Automation failed")));
  });
}

async function scenarioDetachedNotice() {
  note("S54: open the actual owner of a multi-select notice, leaving main minimized");
  const sid = "session-e2e-notice-owner";
  const detached = "detached:" + sid;
  const invoke = (cmd,args={}) => command("main","invoke",{cmd,args});
  await openFeelSession(sid);
  await invoke("desktop_notify_set_enabled",{enabled:true});
  await invoke("desktop_notify_set_prefs",{prefs:{sound:false, volume:0, taskbar:true,
    whenFocused:false, done:false, action:true, failure:false}});
  await command("main","detach",{sessionId:sid});
  await waitOnline(detached,60000);
  await sleep(3500);
  const click = (selector,text) => command(detached,"click",{selector,text});
  const start = agentLog().length;
  try {
    if (!/iconic=True/i.test(winops("minimize"))) throw Error("main did not minimize");
    await command(detached,"send",{text:directive({marker:"S54",startDelayMs:3500,say:"S54 delivered"})});
    await waitUntil(()=>agentLog().slice(start).includes("marker=S54 "),12000,"detached agent to start");
    await click(".window-controls__btn:nth-last-child(3)");
    await activateFixtureNotice("-OpenFixture");
    await sleep(750);
    if (!/iconic=True/i.test(winops("state"))) throw Error("opened main instead of the detached owner");
    const owner = await command(detached,"windowState",{});
    note("      owner "+JSON.stringify(owner));
    if (owner.minimized || !owner.visible || owner.label!=="detached-"+sid) throw Error("owning window did not return");
    await click(".ask-card__option","S29 Answer S54");
    await click(".ask-card__option","Other");
    await click(".ask-card__btn--primary:not(:disabled)");
    await waitUntil(()=>assistantText(sid).includes("S54 delivered"),13000,"exact multi-select answer");
    await waitSettled(sid);
    if (count(agentLog().slice(start),"notice answered ")!==1) throw Error("missing or repeated reply");
  } finally { winops("restore"); }
  await command(detached,"mergeBack",{sessionId:sid});
  await sleep(2200);
  if ((await invoke("attention_popup_state")).view) throw Error("stale detached prompt");
  // The same conversation now belongs to main. Opening a notice must leave
  // the settings tab, while direct answers must never raise it (S29).
  const again = agentLog().length;
  const inMain = (selector, text) => command("main","click",{selector,text});
  const contents = selector => command("main","textOf",{selector}).then(rows=>rows.join(" "));
  await command("main","send",{text:directive({marker:"S54",startDelayMs:4800,say:"S54 returned"})});
  await waitUntil(()=>agentLog().slice(again).includes("marker=S54 "),12000,"merged agent to start");
  await inMain(".app-dock__settings");
  await waitUntil(()=>contents(".settings-tab"),3000,"settings tab");
  try {
    if (!/iconic=True/i.test(winops("minimize"))) throw Error("main did not minimize after merge");
    await activateFixtureNotice("-OpenFixture");
    await sleep(750);
    if (/iconic=True/i.test(winops("state"))) throw Error("merged conversation did not open in main");
    await waitUntil(async()=>!(await contents(".settings-tab")) &&
      (await contents(".ask-card__option")).includes("S29 Answer S54"),6000,"return to question from settings");
    shoot("notice-after-merge");
    await inMain(".ask-card__option","S29 Answer S54");
    await inMain(".ask-card__option","Other");
    await inMain(".ask-card__btn--primary:not(:disabled)");
    await waitUntil(()=>assistantText(sid).includes("S54 returned"),13000,"answer after merge");
    await waitSettled(sid);
    if (count(agentLog().slice(again),"notice answered ")!==1) throw Error("reply missing or repeated after merge");
  } finally {
    if (/iconic=True/i.test(winops("state"))) winops("restore");
  }
  return {problems:[],detail:"complex prompt opens detached owner only, then main from settings after merge; one answer each"};
}

async function scenarioPopupReuse() {
  note("S29: answer four isolated notices with the main window minimized");
  const invoke = (cmd,args={}) => command("main","invoke",{cmd,args});
  const sid = "session-e2e-prompt";
  await openFeelSession(sid);
  await invoke("desktop_notify_set_enabled",{enabled:true});
  await invoke("desktop_notify_set_prefs",{prefs:{sound:false, volume:0, taskbar:true,
    whenFocused:false, done:false, action:true, failure:false}});
  const initial = agentLog().length;
  const log = () => agentLog().slice(initial);
  await command("main", "send", {text:directive({marker:"S29",startDelayMs:3500, notices:true, say:"S29-delivered"})});
  await waitUntil(()=>log().includes("marker=S29 "),14000,"S29 agent to start");
  try {
    if (!/iconic=True/i.test(winops("minimize"))) throw Error("main did not minimize");
    await activateFixtureNotice();
    await waitUntil(()=>agentResponded("S29"),10000,"acknowledgement of the last choice");
    if (!/iconic=True/i.test(winops("state"))) throw Error("answering a notice opened the main window");
  } finally {
    winops("restore");
  }
  await waitUntil(()=>assistantText(sid).includes("S29-delivered"),15000,"popup result in history");
  await waitSettled(sid);
  const snapshot = await invoke("attention_popup_state");
  if (snapshot.view || count(log(),"notice answered ") !== 4 || log().includes("unexpected duplicate notice")) {
    throw Error("stale notice, missing or duplicate response");
  }
  return {problems:[], detail:"same WebView2 popup, two denials and two answers, four exact responses, no focus switch"};
}

async function scenarioCrossSearch() {
  note("S33: find a message in another long dialog and recover from a stale search hit");
  const source = "session-e2e-finder", target = "session-e2e-results";
  const sourceFile = transcriptPathOf(source), targetFile = transcriptPathOf(target);
  const encode = rows => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
  const from = encode(pagedHistory(source, "unused.png", 9));
  const rows = pagedHistory(target, "unused.png", 850);
  const original = encode(rows);
  fs.writeFileSync(sourceFile, from, { flag: "wx" });
  fs.writeFileSync(targetFile, original, { flag: "wx" });
  await openFeelSession(source);
  const text = selector => command("main", "textOf", { selector });
  const contains = async (selector, marker) => (await text(selector)).some(body => body.includes(marker));
  const click = (selector, label) => command("main", "click", { selector, text: label });
  const draft = "把剩下的运单也看一下。";
  await command("main", "prefill", { text: draft });
  await command("main", "listScroll", { top: 142 });
  await sleep(350);
  const start = await command("main", "scrollState", {});
  if (Math.abs(start.scrollTop - 142) > 1) throw Error("source did not settle in reading mode");
  const query = n => "核对导出记录 " + n + "。";
  const hit = ".command-palette [data-key^='b:" + target + ":']";
  const search = async n => {
    await click(".shelf-search__hint");
    await command("main", "searchBody", { query: query(n) });
    await waitUntil(() => contains(hit, query(n)), 8000, "indexed result for " + n);
  };
  // The sidecar result is visible. Change one generated row before clicking
  // to test recovery without truncating the user's source or destination.
  await search(822);
  if (fs.readFileSync(targetFile, "utf8") !== original) throw Error("unexpected test transcript before stale hit");
  const index = 4 * (822 - 1);
  rows[index] = { ...rows[index], messageId: "replacement", text: "这一行已经替换。" };
  const changed = encode(rows);
  fs.writeFileSync(targetFile, changed);
  await click(hit, query(822));
  await waitUntil(() => contains(".toast__action", "返回原对话"), 6500, "stale hit recovery");
  if ((await text(".search-excerpt,.is-locate-hit")).length) throw Error("stale hit selected another event");
  shoot("stale-result");
  await click(".toast__action", "返回原对话");
  await waitUntil(() => contains(".composer__editor", draft), 4000, "source draft restored");
  await sleep(450);
  const back = await command("main", "scrollState", {});
  const drift = Math.abs(back.scrollTop - start.scrollTop);
  if (drift > 1.1) throw Error("return changed the source reading position by " + drift);
  note("      stale hit: previous conversation restored, draft retained, drift " + drift + "px");
  // 3,400 events. Only the final 800 are mounted or in the initial page.
  await search(42);
  await click(hit, query(42));
  await waitUntil(() => contains(".search-excerpt article[aria-current]", query(42)), 6000, "bounded excerpt");
  if ((await text(".search-excerpt article")).length > 11) throw Error("unbounded history excerpt");
  shoot("search-excerpt");
  await click(".search-excerpt header button");
  for (const n of [764, 592]) {
    await search(n);
    await click(hit, query(n));
    await waitUntil(() => contains(".is-locate-hit .event-card--user_message", query(n)), 6000, "selected row " + n);
    await command("main", "checkHistoryJump", {});
    note("      selected question " + n + " is fully visible");
    await sleep(1300);
  }
  await click(".editor-tab__select", "清点货单");
  await waitUntil(() => contains(".composer__editor", draft), 4000, "source draft after successful search");
  if (fs.readFileSync(sourceFile, "utf8") !== from || fs.readFileSync(targetFile, "utf8") !== changed)
    throw Error("a search or return rewrote the transcript");
  return { problems: [], detail: "cross-session hit, stale ID recovery, excerpt, virtualized row and earlier page, files intact" };
}

async function scenarioOutlinePages() {
  note("S52: read earlier prompts from the outline and expand a search across three pages");
  const sid = "session-e2e-older-prompts";
  const file = transcriptPathOf(sid);
  const draft = "帮我检查一下最后的修改。";
  const query = "环境变量";
  const message = n => n === 7 ? "需要设置哪些环境变量？" : "请检查第 " + n + " 份导出设置。";
  const rows = Array.from({ length: 1656 }, (_,i) => ({
    type: i%2 ? "assistant_message" : "user_message",
    sessionId: sid, messageId: "export-" + i, createdAt: new Date(Date.UTC(2026,10,15,9,i,0)).toISOString(),
    text: i%2 ? "已检查第 " + ((i+1)/2) + " 份设置，导出目录可用。" : message(i/2+1),
  }));
  const original = rows.map(row => JSON.stringify(row)).join("\n")+"\n";
  fs.writeFileSync(file,original,{flag:"wx"});
  const texts = selector => command("main","textOf",{selector});
  const click = selector => command("main","click",{selector});
  const page = query => command("main","outlinePage",{query});
  const more = ".message-outline__earlier:enabled";
  await openFeelSession(sid);
  await command("main","prefill",{text:draft});
  const seen = await command("main","previewHistory",{});
  const start = await page();
  if (seen.count!==400 || !seen.atEnd || !start.earlier || !start.editor ||
      start.header!=="已载入 400 条消息") throw Error("incomplete page hidden: "+JSON.stringify(start));
  await lockHistory(file,async()=>{
    await click(more);
    await waitUntil(async()=> (await texts(more)).length,6000,"outline can retry an unreadable page");
    const retry = await page();
    if (!(await texts(more)).some(text=>text.includes("重试")) || (await texts(".toast__text")).some(t=>t.includes("更早的消息"))) {
      throw Error("missing inline retry or toast covering the outline");
    }
    shoot("history-retry");
    if (retry.count!==400 || !retry.editor || !retry.visible.includes(message(828))) {
      throw Error("failed page moved the list: "+JSON.stringify(retry));
    }
  });
  await click(more);
  await waitUntil(async()=> (await page()).count===800,7000,"second page loaded without leaving the outline");
  await sleep(250);
  const older = await page();
  if (!older.editor || !older.visible.includes(message(428)) || !older.earlier || older.header!=="已载入 800 条消息") {
    throw Error("did not show the previous page boundary: "+JSON.stringify(older));
  }
  if (!(await texts(".message-outline__idx")).every(text=>/^\d{2}:\d{2}$/.test(text))) {
    throw Error("partial pages cannot know the full question numbers");
  }
  shoot("history-earlier");
  await click(".message-outline__panel-head");
  const empty = await page(query);
  if (!empty.search || empty.count || !empty.earlier || !(await texts(".jump-list__empty")).some(t=>t.includes("已载入"))) {
    throw Error("empty search concealed earlier matches: "+JSON.stringify(empty));
  }
  shoot("history-extend");
  await click(more);
  await waitUntil(async()=> (await page()).count===1,6000,"first page search result");
  const found = await page();
  if (!found.search || found.query!==query || found.selected!==message(7) || found.earlier) {
    throw Error("search lost focus, selection or query: "+JSON.stringify(found));
  }
  await sleep(160);
  shoot("history-match");
  await click(".jump-list__row.is-active");
  await command("main","checkHistoryJump",{});
  if (!(await texts(".is-locate-hit .event-card--user_message")).some(text=>text.includes(message(7))) ||
    !(await texts(".composer__editor")).includes(draft) || fs.readFileSync(file,"utf8")!==original) {
    throw Error("did not locate the seventh question cleanly");
  }
  const full = await command("main","previewHistory",{});
  const final = await page();
  if (full.count!==828 || final.header!=="828 条消息" || final.earlier || !full.focusPreserved ||
      (await texts(".message-outline__idx")).at(-1)!=="828") {
    throw Error("full history still presented as partial: "+JSON.stringify(final));
  }
  return {problems:[],detail:"828 questions, locked read and retry, page boundary, search from no match to seventh question, draft + file kept"};
}

async function scenarioPagedHistory() {
  note("S32: read a long reply with image, code and tools open while paging");
  const sid = "session-e2e-paged";
  const file = transcriptPathOf(sid);
  writePng(path.join(appDir,"export.png"), 912, 540, 2);
  const rows = pagedHistory(sid, "export.png");
  const original = rows.map(row=>JSON.stringify(row)).join("\n") + "\n";
  fs.writeFileSync(file, original, {flag:"wx"});
  await openFeelSession(sid);
  const draft = "记得核对日期。";
  await command("main","prefill",{text:draft});
  await command("main","expandHistory",{});
  shoot("reading-before");
  const result = await command("main","pageHistory",{});
  note("      page: " + JSON.stringify(result));
  if (result.maxDrift>1.1 || result.disconnected || !result.expanded || result.index!==600 || result.after<30) {
    throw Error("history prepend changed the visible row or its disclosures");
  }
  shoot("reading-after");
  const seen = await command("main","previewHistory",{});
  if (seen.count!==400 || !seen.focusPreserved) throw Error("unexpected outline " + JSON.stringify(seen));
  await command("main","click",{selector:".jump-list__row",text:"核对导出记录 51。"});
  const texts = selector => command("main","textOf",{selector});
  await waitUntil(async ()=>(await texts(".is-locate-hit .event-card--user_message")).some(t=>t.includes("核对导出记录 51。")),
    4000,"first loaded question");
  await command("main","checkHistoryJump",{});
  shoot("reading-jump");
  await command("main","click",{selector:".scroll-to-bottom"});
  await waitUntil(async ()=>(await texts(".event-card--assistant_message")).some(t=>t.includes("第 450 份记录已核对。"))
    && !(await texts(".scroll-to-bottom")).length, 5000, "return to latest").catch(async error => {
      note("      end: " + JSON.stringify({
        scroll:await command("main","scrollState",{}), chip:await texts(".scroll-to-bottom"),
        last:(await texts(".event-card--assistant_message")).at(-1),
      }));
      shoot("reading-end");
      throw error;
    });
  if (!(await texts(".composer__editor")).some(t=>t.includes(draft)) || fs.readFileSync(file,"utf8")!==original)
    throw Error("reading changed the draft or transcript");
  return {problems:[],detail:"1,800 events, expanded code, tool and image retained, max drift " + result.maxDrift +
    "px, earlier prompt fully visible, back to latest, draft and file kept"};
}

// Model another Marionette window's atomic writer (storage/atomic.rs):
// re-attempt only a Windows sharing failure, on the same staged file.
// Do not retry application reads, shorten the burst or bypass a locked index.
async function publishStagedIndex(stage) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(stage, indexPath);
      return;
    } catch (error) {
      if (process.platform !== "win32" || attempt >= 2 ||
          !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      note("      " + path.basename(stage) + " external index rename " +
        error.code + ", retry " + (attempt + 1) + "/2");
      await sleep(40);
    }
  }
}

async function scenarioLiveIndex() {
  note("S34: external index writes, focus, interrupted reads, overflow and retained typing");
  const sid = "session-e2e-live";
  const probe = (action = "inspect") => command("main", "liveShelf", { action });
  await openFeelSession(sid);
  const draft = "继续核对读写顺序";
  await command("main", "prefill", { text: draft });
  await sleep(650); // Allow the first keystroke's lazy agent warm-up to persist.
  const first = await probe();
  if (!first.active || !first.focused || !first.calls.some(c => c.id === "demo-app")) {
    throw Error("live shelf not ready " + JSON.stringify(first));
  }
  const rows = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  const row = rows.find(item => item.id === sid);
  const stage = path.join(projectStore, "sessions", "s34.tmp");
  const replace = label => {
    row.label = label;
    writeJson(stage, rows);
    return publishStagedIndex(stage);
  };
  const shown = async label => (await probe()).active?.includes(label);
  await probe("clear");
  await replace("来自另一窗口");
  try { await waitUntil(() => shown("来自另一窗口"), 6500, "external title"); }
  catch (e) { note("      after external write " + JSON.stringify(await probe())); throw e; }
  const next = await probe();
  if (!next.focused || first.position !== next.position || first.draft !== next.draft ||
      next.calls.some(c => c.id !== "demo-app") || !next.calls.some(c => c.rows)) {
    throw Error("wrong group, focus or selection " + JSON.stringify(next));
  }
  await probe("clear");
  const focus = await probe("focus");
  if (focus.calls.length) throw Error("fresh focus performed work " + JSON.stringify(focus.calls));
  const baseline = await probe("type");
  const normal = baseline.frames;
  if (baseline.stalls.length) note("      baseline long frames " + JSON.stringify([baseline.stalls, baseline.animation]));
  await probe("clear");
  const typing = probe("type");
  await sleep(55);
  for (let i = 1; i <= 100; i++) await replace("批量修订 " + i);
  const {frames:loaded, scriptTimes, checks, stalls, animation} = await typing;
  if (stalls.length) note("      burst long frames " + JSON.stringify([stalls, animation]));
  if (!checks) throw Error("typing did not overlap any live index check");
  await waitUntil(() => shown("批量修订 100"), 6500, "final title after 100 atomic replacements");
  await sleep(400);
  const burst = await probe();
  if (!burst.focused || burst.position !== first.position + normal.length + loaded.length ||
      burst.draft !== first.draft + "字".repeat(normal.length + loaded.length) ||
      burst.calls.length > 5 || !burst.calls.length || burst.calls.some(c => c.id !== "demo-app")) {
    throw Error("burst affected draft or other projects " + JSON.stringify(burst));
  }
  const p95 = ms => ms.slice().sort((a,b) => a-b)[Math.ceil(ms.length * 0.95) - 1];
  note("      insert handler (ms) p95 baseline/burst=" + p95(baseline.scriptTimes) + "/" + p95(scriptTimes) +
    ", max=" + Math.max(...baseline.scriptTimes) + "/" + Math.max(...scriptTimes));
  note("      fresh focus x10 calls=0, overlapped checks=" + checks + ", burst x100 calls=" + JSON.stringify(burst.calls) +
    ", insert-to-rAF (ms) baseline=" + JSON.stringify(normal) + " burst=" + JSON.stringify(loaded));

  fs.writeFileSync(indexPath, "[{");
  await sleep(1200);
  if (!(await shown("批量修订 100")) || fs.readFileSync(indexPath, "utf8") !== "[{") {
    throw Error("an invalid index was accepted or rewritten");
  }
  await replace("恢复后的记录");
  await waitUntil(() => shown("恢复后的记录"), 5000, "updated title after a truncated index");
  await probe("clear");
  await probe("overflow");
  await waitUntil(async () => (await probe()).calls.some(c => c.id === "demo-app" && c.force && c.rows), 4500, "overflow rescan");
  const overflow = await probe();
  if (!overflow.calls.some(c => c.id === "project-chat" && c.force)) throw Error("overflow missed chat");
  await sleep(1000);
  if ((await probe()).calls.length !== overflow.calls.length) throw Error("repeated idle reads");
  try {
    if (!/iconic=True/i.test(winops("minimize"))) throw Error("could not minimize");
    await sleep(700);
    for (let i = 1; i <= 8; i++) await replace("后台修订 " + i);
    await sleep(1250);
  } finally { winops("restore"); }
  await waitUntil(() => shown("后台修订 8"), 7000, "latest title after restoring the window");
  const restored = await probe();
  if (restored.draft !== burst.draft || agentLog().includes(draft)) throw Error("draft changed or sent");
  return { problems: [], detail: "10 fresh focus events=0 reads, 100 replaces=" + burst.calls.length +
    " project checks, input rAF p95 " + p95(normal) + "/" + p95(loaded) +
    "ms, corrupt index preserved, simulated overflow rechecked both groups, restored latest edit and draft" };
}

async function scenarioIndexOwnership() {
  note("S35: conflicting ownership never replaces an existing project list");
  const sid = "session-e2e-live";
  await openFeelSession(sid);
  const texts = selector => command("main", "textOf", { selector });
  const visible = async name => (await texts(".project-tree .session-row")).some(text => text.includes(name));
  const initial = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  const original = initial.find(row => row.id === sid);
  await waitUntil(() => visible(original.label), 5000, "active session on shelf");
  const extra = { ...sessionRow("session-e2e-extra", "临时新增记录"), pinnedAt: new Date().toISOString() };
  const publish = rows => {
    const temp = path.join(projectStore, "sessions", "s35.tmp");
    writeJson(temp, rows);
    return publishStagedIndex(temp);
  };
  const bad = [{ ...extra, projectId: "project-chat" }, ...initial.filter(r => r.id !== sid)];
  await publish(bad);
  try {
    await waitUntil(async () => (await texts(".toast.is-error")).some(text =>
        text.includes("demo-app") && /归属|ownership/i.test(text)), 6000, "ownership warning with project name");
    if (!await visible(original.label) || await visible(extra.label) ||
        fs.readFileSync(indexPath, "utf8") !== JSON.stringify(bad, null, 2)) {
      throw Error("accepted, rewrote or hid a conflicting index");
    }
    await publish([extra, ...initial]);
    await waitUntil(() => visible(extra.label), 6000, "new external session without reloading");
    if (!await visible(original.label)) throw Error("external addition displaced active session");
  } finally { await publish(initial); }
  await waitUntil(async () => !await visible(extra.label), 6000, "closed external row removed");
  if (!await visible(original.label)) throw Error("lost current session on external removal");
  return { problems: [], detail: "wrong project explained, no rewrite, external addition and removal with selection retained" };
}

async function scenarioCompaction() {
  note("S39: compact progress, provider token counts, plain summary and error after reload");
  const id = "session-e2e-compact";
  const text = selector => command("main", "textOf", {selector});
  const lines = () => text(".turn-compaction__line");
  const click = fragment => command("main","click",{selector:".turn-compaction summary",text:fragment});
  await openFeelSession(id);
  await command("main","send",{text:directive({marker:"S39",say:"继续核对交付清单。"})});
  await waitUntil(async () => /正在压缩|Compacting context/.test((await lines()).join()),12000,"live progress row");
  await waitUntil(()=>agentResponded("S39"),15000,"finish compaction");
  await waitSettled(id);
  const verify = async () => {
    const titles = await lines();
    note("      "+JSON.stringify(titles));
    if (titles.length!==4 || !/手动|Manual/.test(titles[0]) || !titles[0].includes("241,000 → 60,200")
        || !/自动|Automatic/.test(titles[1]) || !titles[1].includes("85,000") || titles[1].includes("→")
        || /[0-9]|token/.test(titles[2]) || !/失败|failed/i.test(titles[3])) throw Error("compaction titles");
    const rows = readRows(id).filter(row => row.compaction);
    const replies = assistantText(id);
    if (rows.length!==4 || rows.some(row => row.type!=="notice") || rows[0].description!=="保留用户的原始需求。" ||
        !replies.includes("已确认原始需求。") || !replies.includes("继续核对交付清单。") || replies.includes("60,200")) {
      throw Error("compaction replaced or contaminated the original replies: "+JSON.stringify({rows,replies}));
    }
    await click("241,000");
    const body = await text(".turn-compaction[open] .turn-compaction__summary");
    if (body.length!==1 || body[0]!==rows[0].description ||
        (await text(".turn-compaction[open] button")).length!==1) throw Error("summary or copy missing");
    await click(titles[3]);
    if (!(await text(".turn-compaction[open] .turn-compaction__error")).join().includes("服务暂时不可用")) {
      throw Error("error missing");
    }
  };
  await verify();
  shoot("compaction");
  await openFeelSession(id);
  await verify();
  return {problems:[], detail:"4 rows retained across reload, partial/full/no counts, copy available, failure and replies distinct"};
}

async function scenarioLocalService() {
  note("S62: one real local listener in project A, no cross-project action, stop on suspension");
  const call = (op, args = {}) => command("main", op, args);
  const invoke = (cmd, args = {}) => call("invoke", { cmd, args });
  const texts = selector => call("textOf", { selector });
  const click = (selector, text) => call("click", { selector, text });
  const has = async (selector, part = "") => (await texts(selector)).some(text => text.includes(part));
  const setup = async label => {
    const cwd = path.join(root, label);
    fs.mkdirSync(cwd, { recursive: true });
    const { id: projectId } = await invoke("add_project", { path: cwd });
    return invoke("create_session", { agentId, projectId, label });
  };
  const a = await setup("服务端 A"), b = await setup("无服务 B");
  const ready = row => waitUntil(() => has('.editor-tab.is-active[data-tab-id="' + row.id + '"]'), 12000, row.label);
  const switchTo = async row => {
    await click(".project-tab-filter__trigger");
    await waitUntil(() => has(".project-tab-filter__option", row.label), 3000, "project menu");
    await click(".project-tab-filter__option", row.label);
    await ready(row);
  };
  const expand = async () => {
    if (await has(".workspace-grid.is-right-collapsed")) await click(".rail-toggle--right");
    await waitUntil(() => has(".si-sec .rail-heading"), 4000, "environment section");
    if (await has('.si-sec .rail-heading[aria-expanded="false"]')) await click(".si-sec .rail-heading");
    await waitUntil(() => has(".si-env__project"), 4000, "visible environment");
  };
  const initial = clientOf("main").bootId;
  await call("open", { sessionId: a.id, projectId: a.projectId, tabs: [a.id, b.id] });
  await waitBootChange("main", initial);
  await ready(a);
  await sleep(1600);
  try {
    await expand();
    await call("send", { text: directive({ marker: "S62", say: "本地测试服务已启动" }) });
    await waitUntil(() => agentLog().includes("S62 service"), 15000, "agent test terminal started");
    await waitUntil(() => has("button.si-dev__label", "127.0.0.1:"), 18000, "only the reported local URL");
    const [origin] = await texts("button.si-dev__label");
    const port = new URL(origin).port;
    const service = (await invoke("list_acp_terminals")).find(row => row.sessionId === a.id && row.running);
    if (!service || !await has(".toast", origin)) throw Error("missing owner or notification");
    shoot("service-ready");
    await switchTo(b);
    await expand();
    if (await has(".si-env__dev")) throw Error("service leaked into the second project");
    await click(".toast__action", "在对话旁打开");
    await waitUntil(() => has(".toast", "原对话中的服务"), 3000, "old notice cannot open here");
    await ready(b);
    await switchTo(a);
    await expand();
    await waitUntil(() => has("button.si-dev__label", origin), 3000, "service after return");
    if (!/iconic=True/i.test(winops("minimize"))) throw Error("main did not minimize");
    try {
      // WebView2 is suspended. End the fixture independently of renderer IPC.
      fs.writeFileSync(agentLogPath + ".s62-stop", "stop", { flag: "wx" });
      await waitUntil(() => fs.existsSync(agentLogPath + ".s62-stop.closed"), 5000, "listener closed while minimized");
    } finally { winops("restore"); }
    await waitUntil(() => has(".si-env__dev", "暂时无法连接"), 11000, "stopped service marked unreachable");
    if (await has("button.si-dev__label")) throw Error("stale action remained");
    // innerText inserts a line break between the two flex items.
    const [host] = await texts(".si-env__dev .si-env__dir");
    const [suffix] = await texts(".si-env__dev .si-env__base");
    if (host !== "127.0.0.1" || suffix !== ":" + port) throw Error("lost service address: " + JSON.stringify([host, suffix]));
    await waitUntil(async () => !await has(".toast", "原对话中的服务"), 10000, "old notice dismissed");
    shoot("service-stopped");
    if (await invoke("browser_probe_loopback_url", { url: origin })) throw Error("test listener still open");
    return { problems: [], detail: "one loopback listener, no B row, stale A notice refused in B, disabled after stop" };
  } finally {
    await invoke("stop_acp_session", { sessionId: a.id }).catch(() => {});
  }
}

async function scenarioOpenHere() {
  note("S61: startup folder and two simultaneous requests from other Windows processes");
  const folders = ["初次 打开", "中文 路径 α", "文件 所在目录"].map(name => path.join(root, "定位 61", name));
  for (const dir of folders) fs.mkdirSync(dir, { recursive: true });
  const file = path.join(folders[2], "仅定位到目录 💡.md");
  fs.writeFileSync(file, "preserve", { flag: "wx" });
  const chats = () => command("main", "invoke", { cmd: "list_sessions", args: { projectId: "project-chat" } });
  const counts = async () => {
    const rows = await chats();
    return folders.map(dir => rows.filter(row =>
      row.cwd && path.resolve(row.cwd).toLowerCase() === dir.toLowerCase()).length).join(",");
  };
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const previous = clientOf("main").bootId;
  const first = app;
  stop(first, "isolated desktop before --open-path");
  await waitUntil(() => first.exitCode !== null || first.signalCode !== null, 10000, "previous instance to close");
  await startIsolatedApp(previous, ["--open-path", folders[0]]);
  await waitUntil(async () => await counts() === "1,0,0", 14000, "open-here on launch");
  const pid = app.pid;
  const originalBoot = clientOf("main").bootId;
  const pending = path.join(globalDir, "pending-open-path.txt");
  const before = agentLog().split("\n").filter(line => line.includes("rpc session/prompt")).length;
  try {
    check(/iconic=True/i.test(winops("minimize")), "main did not minimize");
    const results = await Promise.all([
      launchIsolatedRequest(["--open-here=" + folders[1]]),
      launchIsolatedRequest([file]),
    ]);
    check(results.every(code => code === 0), "handoff exit codes " + results);
    await waitUntil(() => !fs.existsSync(pending), 8500, "both requests received");
    check(!/iconic=True/i.test(winops("state")), "main remained minimized");
    await waitUntil(async () => await counts() === "1,1,1", 10000, "both folders exactly once");
    check(await launchIsolatedRequest(["-p", path.join(root, "missing 61")]) === 2, "missing folder reported success");
    check(await launchIsolatedRequest(["--open-path"]) === 2, "missing argument reported success");
    check(await launchIsolatedRequest([]) === 0, "focus failed");
    await waitUntil(() => !fs.existsSync(pending), 8500, "focus consumed");
    await sleep(700);
    check(await counts() === "1,1,1", "duplicate folder opened");
    check(pid === app.pid && app.exitCode === null && clientOf("main").bootId === originalBoot, "lost original window");
    check(fs.readFileSync(file, "utf8") === "preserve", "opened file changed");
    check(!folders.some(dir => fs.existsSync(path.join(dir, ".marionette"))), "created a project from plain folders");
    check(agentLog().split("\n").filter(line => line.includes("rpc session/prompt")).length === before, "opening a path sent a prompt");
  } finally {
    if (/iconic=True/i.test(winops("state"))) winops("restore");
  }
  return { problems: [], detail: "cold start, two concurrent handoffs, one restored main window, no duplicate, file unchanged, invalid requests exit 2" };
}

async function scenarioDiagnosticPrivacy() {
  note("S60: two local diagnostic requests, separate output and fake private fields");
  const invoke = (cmd, args) => command("main", "invoke", { cmd, args });
  const probe = "session-e2e-diagnostic";
  const sent = () => agentLog().split("\n").filter(line => line.includes("prompt ")).length;
  const before = sent();
  await invoke("append_debug_log", {
    source: "acp", level: "error", sessionId: probe, summary: "S60 transport disconnected",
    detail: 'https://example.invalid/?token=secret-60-alpha | {"key":"secret-60-beta two words"} | hostname=machine-60-z',
  });
  const request = (id) => invoke("build_diagnostic_bundle", { request: {
    schemaVersion: 1,
    summary: id + "\nD:\\customers-60-z\\very private\\notes.txt\nprompt=body-60-z",
    uiState: {
      activeSession: { id: probe, agent: { id: "codex", transcript: "body-60-z" }, cwd: "customers-60-z" },
      unauthorized: { key: "secret-60-gamma" },
      lastVisibleError: { source: "acp", message: "token=secret-60-delta" },
    },
  } });
  const ids = ["S60-ticket-A", "S60-ticket-B"];
  const bundles = await Promise.all(ids.map(request));
  if (bundles[0].directory === bundles[1].directory) throw Error("diagnostic output collided");
  for (const [index, bundle] of bundles.entries()) {
    if (path.dirname(path.resolve(bundle.directory)) !== path.resolve(globalDir, "diagnostics")) {
      throw Error("bundle was not under the isolated profile");
    }
    const files = [bundle.reportPath, bundle.manifestPath, bundle.logTailPath];
    const [report, manifest, tail] = files.map(file => {
      if (path.dirname(file) !== bundle.directory) throw Error("file outside bundle");
      const body = fs.readFileSync(file, "utf8");
      if (/secret-60-|body-60-z|customers-60-z|machine-60-z/i.test(body)) {
        throw Error("private sample in " + path.basename(file));
      }
      return body;
    });
    if (!report.includes(ids[index]) || report.includes(ids[1-index]) ||
        JSON.parse(manifest).uiState.activeSession.agent.id !== "codex" ||
        !tail.includes("S60 transport disconnected") || !bundle.redactions) {
      throw Error("missing diagnostic context or mixed output");
    }
  }
  if (sent() !== before) throw Error("diagnostics started an agent prompt");
  return { problems: [], detail: "two independent reports, six files scrubbed, useful error retained, no prompt" };
}

async function scenarioProjectRemovalReview() {
  note("S59: read-only review, cancellation, new child, nested file, live work and offline folder");
  const invoke=(cmd,args={})=>command("main","invoke",{cmd,args});
  const cwd=path.join(root,"项目 59","资料 项目");
  const nested=path.join(cwd,"assets","media");
  fs.mkdirSync(nested,{recursive:true});
  const projectId=(await invoke("add_project",{path:cwd})).id;
  const key={projectId};
  const check=(yes,msg)=>{if(!yes)throw Error(msg)};
  const preview=()=>invoke("preview_project_removal",key);
  const consume=({ticket})=>invoke("delete_project",{ticket,projectId});
  const cancel=({ticket})=>invoke("cancel_project_removal",{ticket});
  const registry=path.join(globalDir,"projects.json");
  const index=path.join(cwd,".marionette","sessions","index.json");
  function snapshot() {
    return [registry,index].map(f=>fs.existsSync(f)?[fs.statSync(f).mtimeMs,fs.readFileSync(f,"utf8")]:null);
  }
  const registered=()=>JSON.parse(fs.readFileSync(registry,"utf8")).some(p=>p.id===projectId);
  const refuse=async (what,attempt,why)=>{
    let error="";
    try { await attempt(); } catch(cause) { error=String(cause); }
    check(error.includes(why),what+" expected "+why+", got "+(error||"success"));
    check(registered(),what+" removed registration");
    note("      kept project after "+what);
  };
  const before=JSON.stringify(snapshot());
  const empty=await preview();
  check(empty.rootPath===cwd && empty.conversations===0 && !empty.archived && !empty.workers,"bad empty preview");
  await cancel(empty);
  await refuse("cancelled preview",()=>consume(empty),"project_review_changed");
  check(before===JSON.stringify(snapshot()),"preview or cancellation wrote an index");
  const first=await invoke("create_session",{...key,agentId,label:"存档"});
  await invoke("set_session_presentation",{sessionId:first.id,state:"archived",snoozedUntil:null});
  const archived=await preview();
  check(archived.archived===1 && archived.conversations===1,"archive count");
  const child=await invoke("create_child_session",{...key,parentSessionId:first.id,agentId,label:"S59 复核"});
  await refuse("new child",()=>consume(archived),"project_review_changed");
  const afterChild=await preview();
  check(afterChild.workers===1 && afterChild.conversations===1,"worker counted as conversation");
  const newFile=path.join(nested,"素材 59.txt");
  fs.writeFileSync(newFile,"work in progress",{flag:"wx"});
  await sleep(240);
  await refuse("nested file added",()=>consume(afterChild),"project_review_changed");
  const ready=await preview();
  const sessionId=child.id;
  try {
    await invoke("start_acp_session",{sessionId,command:process.execPath,
      args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")],cwd});
    await invoke("send_acp_prompt",{sessionId,text:directive({marker:"S59C",chunks:1,intervalMs:60,delayMs:2600})});
    await waitUntil(()=>agentLog().includes("marker=S59C "),12000,"child prompt running");
    await refuse("child began working",()=>consume(ready),"project_session_busy");
    await refuse("live child at preview",preview,"project_session_busy");
    await waitUntil(()=>agentResponded("S59C"),9000,"child finished normally");
  } finally {
    await invoke("stop_acp_session",{sessionId});
  }
  await sleep(500);
  const online=await preview();
  const offline=cwd+".offline";
  fs.renameSync(cwd,offline);
  try {
    await refuse("folder went offline",()=>consume(online),"project_review_");
    await refuse("offline at preview",preview,"project_review_unavailable");
    check(!fs.existsSync(cwd),"offline folder was recreated");
  } finally {fs.renameSync(offline,cwd)}
  const snapshotBefore=snapshot()[1];
  const valid=await preview();
  await consume(valid);
  check(!registered(),"project still registered");
  check(JSON.stringify(snapshotBefore)===JSON.stringify(snapshot()[1]),"conversation index mutated");
  check(fs.readFileSync(newFile,"utf8")==="work in progress","workspace file lost");
  const restored=await invoke("add_project",{path:cwd});
  const rows=JSON.parse(fs.readFileSync(index,"utf8"));
  check(restored.id===projectId && rows.some(r=>r.id===first.id && r.presentation?.state==="archived") &&
    rows.some(r=>r.id===child.id && r.parentSessionId===first.id),"archive or child lost on re-add");
  return {problems:[],detail:"empty and archived counts, no preview writes, stale reviews rejected, nested files and child preserved"};
}

async function scenarioMemoryIsolation() {
  note("S58: two same-name projects, handoff and offline memory, separate staff with the same name");
  const invoke=(cmd,args={})=>command("main","invoke",{cmd,args});
  const refuse=async (cmd,args)=>invoke(cmd,args).then(()=>{
    throw Error("unexpected success: "+cmd);
  },()=>{});
  const agentStartup=row=>({sessionId:row.id, command:process.execPath,
    args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")],cwd:row.cwd});
  const notes=row=>invoke("memory_get",{sessionId:row.id});
  const create=async key=>{
    const cwd=path.join(root,"memory-owners",key,"Demo");
    fs.mkdirSync(cwd,{recursive:true});
    const project=await invoke("add_project",{path:cwd});
    const row=await invoke("create_session",{agentId,label:"核对交付",projectId:project.id});
    const folder=path.join(profileDir,".claude","projects",cwd.replace(/[^A-Za-z0-9]/g,"-"),"memory");
    fs.mkdirSync(folder,{recursive:true});
    const file=path.join(folder,"MEMORY.md");
    fs.writeFileSync(file,"AUTO-"+key+"-58",{flag:"wx"});
    await invoke("memory_add",{title:"交付要求",text:"PRIVATE-"+key+"-58",destination:{projectId:project.id}});
    await invoke("write_transcript",{sessionId:row.id,
      events:[{type:"user_message",sessionId:row.id,text:"request-"+key+"-58",createdAt:stamp}]});
    return {...row,file};
  };
  const a=await create("A"), b=await create("B");
  const chat=await invoke("create_chat_session",{agentId,label:"同目录聊天",cwd:a.cwd});
  await invoke("memory_add",{title:"共同偏好",text:"COMMON-58"});
  const check=(condition,what)=>{if(!condition)throw Error(what)};
  const start=async (row,marker,flags,prefix="")=>{
    await invoke("start_acp_session",agentStartup(row));
    await invoke("send_acp_prompt",{sessionId:row.id,text:prefix+"\n"+directive({marker,chunks:1,intervalMs:60})});
    await waitUntil(()=>agentLog().includes("memory "+marker+"=") && agentResponded(marker),14000,"receipt "+marker);
    const receipt=agentLog().split("\n").find(s=>s.includes("memory "+marker+"="));
    check(receipt?.trim().endsWith("="+flags),"incorrect memory flags "+receipt);
    await invoke("stop_acp_session",{sessionId:row.id});
  };
  const employee=()=>invoke("chief_staff_save",{profile:{
    name:"小满",title:"核对文案",staffId:"",sessionId:"",agentId,
    persona:"只核对本次对话中附上的文案。",allowedProjects:[],allowTelegram:false,allowBackgroundWork:false,
  }});
  const dismiss=(staffId,clearMemory)=>invoke("chief_staff_delete",{staffId,deleteSession:true,clearMemory});
  try {
    const own=await notes(a);
    const shared=await invoke("memory_get");
    for (const peer of [a,b]) {
      const owner=shared.targets.find(row=>row.id===peer.projectId);
      check(owner?.rootPath && path.resolve(owner.rootPath)===path.resolve(peer.cwd),"ambiguous memory owner");
    }
    check(own.targets.length===1 && own.targets[0].id===a.projectId,"unexpected project in scoped view");
    check(own.active.projectId===a.projectId && own.entries.some(e=>e.text==="AUTO-A-58") &&
      !JSON.stringify(own).includes("-B-58"),"wrong notes in the project panel");
    const targetAgentId="custom-reviewer";
    const args={sessionId:a.id,projectId:a.projectId,targetAgentId,sourceAgentId:agentId};
    await refuse("generate_handoff",{...args,projectId:b.projectId});
    await refuse("generate_handoff",{...args,projectId:"project-chat"});
    check(!fs.existsSync(path.join(b.cwd,".marionette","handoff",a.id+".md")),"cross-project handoff created");
    await refuse("start_acp_session",{...agentStartup(a),cwd:b.cwd});
    await start(a,"S58A","10101");
    await start(b,"S58B","01011");
    await start(chat,"S58C","00001");
    const handoff=await invoke("generate_handoff",args);
    const body=fs.readFileSync(handoff.handoffPath,"utf8");
    check(body.includes("request-A-58") && !body.includes("request-B-58") &&
      !/PRIVATE-|AUTO-[AB]-58|latest shortcut/.test(body+handoff.prompt),"unexpected handoff content");
    await invoke("update_session_agent",{sessionId:a.id,agentId:targetAgentId});
    await start(a,"S58D","10101",handoff.prompt);
    fs.renameSync(a.file,a.file+".offline");
    const list=(await notes(a)).entries;
    check(!list.some(e=>e.text==="AUTO-A-58") && list.some(e=>e.text==="PRIVATE-A-58"),"offline note still visible");
    const cache=path.join(globalDir,"memory","scoped.toml");
    check(fs.readFileSync(cache,"utf8").includes("AUTO-A-58"),"lost local copy");
    await start(a,"S58E","10001");
    fs.renameSync(a.file+".offline",a.file);
    const item=(await notes(a)).entries.find(e=>e.text==="AUTO-A-58");
    await invoke("memory_set_entry_enabled",{id:item.id,enabled:false,expected:item.updatedAtMs});
    await start(a,"S58F","10001");
    await start(b,"S58G","01011");
    note("      actual prompt flags A and B, chat, handoff, offline and disabled sources verified");
    await invoke("chief_staff_list");
    const old=await employee(), key={staffId:old.staffId};
    const call=(op,args={})=>command("main",op,args);
    const has=async selector=>(await call("textOf",{selector})).length>0;
    const click=selector=>call("click",{selector});
    const edit=text=>call("staffNote",{text});
    const boot=clientOf("main").bootId;
    await call("open",{sessionId:old.sessionId,projectId:"project-chat",tabs:[old.sessionId]});
    await waitBootChange("main",boot);
    await waitUntil(()=>has(".rail-toggle--right"),7500,"employee session");
    if(await has('.rail-toggle--right[aria-expanded="false"]'))await click(".rail-toggle--right");
    await click("#context-tab-current");
    const profile=".staff-section__hero-actions button:first-child", tabs=".staff-section__tabs button";
    const primary=".staff-section__note-actions .is-primary", conflict=".staff-section__conflict";
    await click(profile);
    await edit("draft-58");
    const [form,field]=await call("boxes",{selector:".staff-section__commitment-form, .staff-section__commitment-form input:first-child"});
    check(field[3]>=form[3]-2 && field[3]>138,"commitment squeezed by date picker");
    await click(tabs+":last-child");
    await edit("state-58");
    await click(profile);
    await click(profile);
    check(await edit()==="state-58","closing profile cleared state draft");
    await click(tabs+":first-child");
    check(await edit()==="draft-58","switching tabs cleared pinned draft");
    await invoke("chief_staff_memory_write",{...key,layer:"pinned",text:"retired-58",expected:""});
    await click(primary);
    await waitUntil(()=>has(conflict),5000,"stale edit warning");
    check(await edit()==="draft-58" && (await call("textOf",{selector:conflict+" pre"}))[0]==="retired-58",
      "conflict needs both versions");
    await sleep(300);
    shoot("staff-note-conflict");
    await click(".staff-section__discard");
    check(await edit()==="retired-58","discard didn't use latest version");
    await click(tabs+":last-child");
    check(await edit()==="state-58","discard cleared sibling draft");
    await click(primary);
    await waitUntil(async()=>!(await has(".staff-section__dirty")),5000,"staff state saved");
    const saved=await invoke("chief_staff_memory",key);
    check(saved.pinned==="retired-58" && saved.state==="state-58","wrong saved layers");
    note("      draft survived switching and folding, stale write rejected and both versions visible");
    await refuse("chief_staff_memory_write",{...key,layer:"state",text:"stale-58",expected:""});
    await dismiss(old.staffId,false);
    await refuse("chief_staff_ensure_session",key);
    await refuse("chief_staff_memory",key);
    await refuse("chief_staff_memory_write",{...key,layer:"pinned",text:"late edit",expected:"retired-58"});
    await refuse("chief_staff_memory_forget",key);
    await refuse("chief_staff_memory_resolve_proposal",{...key,proposalId:"unknown",accept:false});
    const fresh=await employee();
    check(old.staffId!==fresh.staffId && old.sessionId!==fresh.sessionId,"reused staff binding");
    const snapshot=await invoke("chief_staff_memory",{staffId:fresh.staffId});
    check(!JSON.stringify(snapshot).includes("retired-58"),"old note adopted by new employee");
    await dismiss(fresh.staffId,true);
    return {problems:[],detail:"two MEMORY.md files, project notes, chat, reviewer, offline copy, opt-out and dismissed staff isolated"};
  } finally {
    for(const row of [a,b,chat]) await invoke("stop_acp_session",{sessionId:row.id}).catch(()=>{});
    if(fs.existsSync(a.file+".offline") && !fs.existsSync(a.file))fs.renameSync(a.file+".offline",a.file);
  }
}

async function scenarioFolderAccess() {
  note("S57: grant once in A, open B with the same name, revoke across active and idle agents");
  const call=(op,args={})=>command("main",op,args);
  const invoke=(cmd,args={})=>call("invoke",{cmd,args});
  const texts=selector=>call("textOf",{selector});
  const has=async selector=>(await texts(selector)).length>0;
  const click=selector=>call("click",{selector});
  const base=path.join(root,"access-local"), dir=path.join(base,"artwork"), file=path.join(dir,"draft.txt");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,"test",{flag:"wx"});
  fs.writeFileSync(agentLogPath+".folders","fixture",{flag:"wx"});
  const create=async key=>{
    const cwd=path.join(base,key,"同名项目");
    fs.mkdirSync(cwd,{recursive:true});
    const project=await invoke("add_project",{path:cwd});
    // Simulate a previously shared .marionette folder in either copy.
    writeJson(path.join(cwd,".marionette","context.json"),{version:1,workspaceRoots:[dir]});
    return invoke("create_session",{agentId,label:"检查素材清单",projectId:project.id});
  };
  const a=await create("甲"), b=await create("乙");
  const extra=await invoke("create_session",{agentId,label:"核对补充信息",projectId:a.projectId});
  const chat=await invoke("create_chat_session",{agentId,label:"普通对话",cwd:a.cwd});
  const list=row=>invoke("list_workspace_roots",{projectId:row.projectId});
  const check=async row=>invoke("check_outside_project_paths",{projectId:row.projectId,paths:[file]});
  const connect=row=>invoke("start_acp_session",{sessionId:row.id,command:process.execPath,
    args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")],cwd:row.cwd});
  const test=async (row,marker,expected,delayMs=0)=>{
    await invoke("send_acp_prompt",{sessionId:row.id,text:directive({marker,delayMs,chunks:1,intervalMs:60})});
    await waitUntil(()=>agentLog().includes("folders "+marker+"="),8000,marker+" receipt");
    if(!agentLog().includes("folders "+marker+"="+expected)) throw Error("scope mismatch "+marker);
    if(!delayMs) {
      await waitUntil(()=>agentResponded(marker),12000,marker+" response");
      await sleep(220);
    }
  };
  try {
    if((await check(a)).length!==1 || (await list(b)).length) throw Error("project file became a local grant");
    await invoke("grant_workspace_root",{projectId:b.projectId,sessionId:a.id,dirs:[dir]}).then(
      ()=>{throw Error("granted to wrong owner")},()=>{});
    const boot=clientOf("main").bootId;
    await call("open",{sessionId:a.id,projectId:a.projectId,tabs:[a.id,b.id]});
    await waitBootChange("main",boot);
    await sleep(2300);
    await call("send",{text:file+" 请核对这份素材。"});
    await waitUntil(()=>has(".path-grant .project-dialog__submit"),6000,"ask before granting");
    if(!(await texts(".path-grant code")).includes(dir)) throw Error("wrong folder in prompt");
    await click(".path-grant .project-dialog__submit");
    await waitUntil(()=>agentLog().includes("folders S57A=artwork") && agentResponded("S57A"),14000,"authorized message");
    if((await list(a)).length!==1 || (await check(a)).length || (await check(b)).length!==1) throw Error("grant scope");
    await connect(b); await test(b,"S57B","none");
    await connect(chat); await test(chat,"S57C","none");
    await connect(extra); await test(extra,"S57D","artwork");
    await sleep(350);
    if(await has('.rail-toggle--right[aria-expanded="false"]'))await click(".rail-toggle--right");
    await waitUntil(()=>has("#context-tab-shared"),6000,"share tab");
    await click("#context-tab-shared");
    const group=".shared-folders .share-toggle", action=".shared-folder > button";
    await waitUntil(()=>has(group),6000,"folder access section");
    if(await has(group+'[aria-expanded="false"]'))await click(group);
    await waitUntil(()=>has(action),4500,"revoke folder access");
    await click(action);
    await waitUntil(()=>has(".shared-folder p"),3000,"confirm");
    await sleep(300);
    shoot("folder-access");
    await click(".shared-folder__decision button:first-child");
    if((await list(a)).length!==1) throw Error("cancel changed grant");
    await test(extra,"S57E","artwork",3500);
    await click(action); await click(".shared-folder__decision button:last-child");
    await waitUntil(async()=>!(await list(a)).length && !await has(group),6000,"revoke confirmed");
    if((await check(a)).length!==1)throw Error("revoked folder still suppressed consent");
    const caps=row=>invoke("get_session_capabilities",{sessionId:row.id});
    if((await caps(a)) || !await caps(b) || !await caps(extra))throw Error("wrong connection retired");
    await waitUntil(()=>agentResponded("S57E"),8500,"running turn was interrupted");
    await waitUntil(async()=>!await caps(extra),5000,"stale connection still available");
    await invoke("send_acp_prompt",{sessionId:extra.id,text:directive({marker:"S57STALE"})}).then(
      ()=>{throw Error("old process accepted new work")},()=>{});
    await connect(extra); await test(extra,"S57F","none");
    await connect(a); await test(a,"S57G","none");
    if(agentLog().includes("marker=S57STALE"))throw Error("revoked request reached agent");
    const prev=clientOf("main").bootId, first=app;
    stop(first,"isolated instance after folder revocation");
    await waitUntil(()=>first.exitCode!==null || first.signalCode!==null,10000,"exit after revocation");
    await startIsolatedApp(prev);
    if((await list(a)).length || (await check(a)).length!==1) throw Error("grant revived on restart");
    await connect(a); await test(a,"S57H","none");
    return {problems:[],detail:"legacy copy ignored, project and chat isolated, cancel kept grant, live turn finished, revoke persisted across restart"};
  } finally {
    for(const row of [a,b,extra,chat]) await invoke("stop_acp_session",{sessionId:row.id}).catch(()=>{});
    fs.unlinkSync(agentLogPath+".folders");
  }
}

async function scenarioCommandOwners() {
  note("S56: closing one dialog leaves the other's silent command alive, Stop resolves its wait");
  const a="session-e2e-job-a", b="session-e2e-job-b", before=clientOf("main").bootId;
  const call=(op,args={})=>command("main",op,args);
  const invoke=(cmd,args={})=>call("invoke",{cmd,args});
  const rows=()=>invoke("list_acp_terminals");
  const has=async selector=>(await call("textOf",{selector})).length>0;
  const click=selector=>call("click",{selector});
  const start=agentLog().length;
  const log=()=>agentLog().slice(start);
  await call("open",{sessionId:a,projectId:"demo-app",tabs:[a,b]});
  await waitBootChange("main",before);
  await sleep(2500);
  try {
    await call("send",{text:directive({marker:"S56A",say:"A ready"})});
    await waitUntil(()=>assistantText(a).includes("A ready"),12000,"first agent finished its turn");
    await waitSettled(a,8000);
    const tab='.editor-tab[data-tab-id="'+b+'"]';
    await click(tab+" .editor-tab__select");
    await waitUntil(()=>has(tab+".is-active"),3000,"second command owner");
    await call("send",{text:directive({marker:"S56B",say:"B stopped"})});
    await waitUntil(()=>log().includes("S56B quiet"),12000,"second agent parked on wait");
    const ids=[...log().matchAll(/S56[AB] quiet session=([^\s]+)/g)].map(m=>m[1]);
    if(ids.length!==2 || ids[0]!==ids[1])throw Error("fixture needs two identical local session ids");
    const first=await rows();
    const quiet=(list,sid)=>list.find(row=>row.sessionId===sid && row.running && !row.outputTail);
    if(!quiet(first,a) || !quiet(first,b) || !first.some(row=>row.sessionId===b && !row.running &&
        row.exitStatus?.exitCode===0 && row.outputTail.trim()==="ready"))throw Error("incorrect short or quiet command state");
    await invoke("stop_acp_session",{sessionId:a,idleOnly:true});
    const after=await rows();
    if(after.some(row=>row.sessionId===a) || quiet(after,b)?.terminalId!==quiet(first,b).terminalId) {
      throw Error("closing one dialog affected another command");
    }
    if(await has('.rail-toggle--right[aria-expanded="false"]'))await click(".rail-toggle--right");
    const section="#context-tasks .rail-heading";
    await waitUntil(()=>has(section),6000,"task section");
    if(await has(section+'[aria-expanded="false"]'))await click(section);
    const stop="#context-tasks .rail-bg .rail-ib";
    await waitUntil(async()=>{
      const labels=await call("textOf",{selector:"#context-tasks .rail-bg"});
      return labels.some(s=>s.includes("S56B")) && !labels.some(s=>s.includes("S56A")) &&
        (await call("textOf",{selector:stop})).length===1;
    },12000,"silent command next to an exited command");
    shoot("command-owner");
    await click(stop);
    await waitUntil(()=>log().includes("S56B stopped by user") && assistantText(b).includes("B stopped"),12000,"stop resolves agent wait");
    await waitUntil(async()=>!await has(stop),6000,"retire Stop");
    const final=await rows();
    if(quiet(final,b) || final.filter(row=>row.sessionId===b && !row.running).length!==2)throw Error("missing final exit state");
    return {problems:[],detail:"two local ids equal; short result complete, quiet task kept, one Stop resolved second agent"};
  } finally {
    for (const sessionId of [a,b]) await invoke("stop_acp_session",{sessionId}).catch(()=>{});
  }
}

async function scenarioDraftFiles() {
  note("S55: switch while two text files and an image are staging, then restart the isolated app");
  const items = ["a","b"].map((key,i)=>{
    const id = "session-e2e-draft-"+key;
    const fixture = path.join(appDir, "图片 "+key+".png");
    writePng(fixture, 64, 48, i+1);
    const label = i ? "请核对验收记录" : "保留迁移前的说明";
    const texts = [label+"第一部分\n", label+"第二部分\n"].map(value=>value.repeat(1500));
    const source="session-e2e-cite-"+key, excerpt=i ? "验收时需要中英文测试" : "不改问候语的行为";
    const file=transcriptPathOf(source);
    if (path.dirname(file)!==path.join(projectStore,"transcripts")) throw Error("unexpected reference path");
    fs.writeFileSync(file,JSON.stringify({type:"user_message",sessionId:source,messageId:"source-"+key,
      createdAt:"2026-12-31T09:30:00.000Z",text:excerpt})+"\n",{flag:"wx"});
    return {id,label,texts,source,excerpt,bytes:fs.readFileSync(fixture)};
  });
  const [a,b] = items;
  const before = clientOf("main").bootId;
  const calls = (op,args={}) => command("main",op,args);
  const select = async item => {
    const selector = '.editor-tab[data-tab-id="'+item.id+'"]';
    await calls("click",{selector:selector+" .editor-tab__select"});
    await waitUntil(async()=> (await calls("textOf",{selector:selector+".is-active"})).length > 0,4000,item.id);
  };
  const state = item => calls("draftState",{sessionId:item.id});
  const readCopy = (folder,file) => {
    const location = path.join(globalDir,folder);
    if (!file || path.dirname(path.resolve(file))!==location ||
        path.dirname(fs.realpathSync(file))!==fs.realpathSync(location)) {
      throw Error("unexpected staging location for "+folder);
    }
    return fs.readFileSync(file);
  };
  const ready='.composer__attachment-pill--session[data-status="ready"]';
  const verify = async item => {
    await waitUntil(async()=>{
      const snapshot = await state(item);
      return snapshot.stored?.images?.length===1 && snapshot.stored?.filePaths?.length===2 &&
        snapshot.images===1 && snapshot.text?.includes(item.label);
    },10000,"stored and visible draft for "+item.id);
    const {text,stored}=await state(item);
    const references=stored.references;
    if(references?.length!==1 || references[0].target.sessionId!==item.source ||
      !references[0].snapshot?.text.includes(item.excerpt) ||
      (await calls("textOf",{selector:ready})).length!==1) throw Error("reference ownership "+item.id);
    const [first,second] = stored.filePaths;
    if (first===second || !stored.text.startsWith(item.label) || !text.includes(first) ||
        !text.includes(second) || text.indexOf(first)>=text.indexOf(second) ||
        stored.text.lastIndexOf("\uFFF9")<=stored.text.indexOf(second)) throw Error("attachment order "+item.id);
    for (const [i,file] of stored.filePaths.entries()) {
      if (readCopy("attachments/pasted-text",file).toString("utf8")!==item.texts[i]) throw Error("wrong file "+i);
    }
    if (!readCopy("clipboard",stored.images[0].path).equals(item.bytes)) throw Error("wrong image");
    if (item.draft && item.draft!==stored.text) throw Error("draft text changed during restart");
    item.draft = stored.text;
  };
  const start = agentLog().length;
  await calls("open",{sessionId:a.id,projectId:"demo-app",tabs:[a.id,b.id]});
  await waitBootChange("main",before);
  await sleep(3000);
  for (const item of items) {
    await select(item);
    await calls("prefill",{text:item.label});
    await calls("paste",{text:"marionette://session/"+item.source+"?project=demo-app"});
    await waitUntil(async()=> (await calls("textOf",{selector:ready})).length===1 &&
      (await state(item)).stored?.references?.[0]?.status==="ready",6500,"ready reference "+item.id);
    await calls("draftBatch",{texts:item.texts,image:"data:image/png;base64,"+item.bytes.toString("base64")});
  }
  await verify(b);
  await select(a);
  await verify(a);
  const boot = clientOf("main").bootId;
  const first = app;
  stop(first,"isolated instance with two unsent drafts");
  await waitUntil(()=>first.exitCode!==null || first.signalCode!==null,10000,"first process exit");
  await startIsolatedApp(boot);
  await verify(a);
  shoot("draft-restored");
  await select(b);
  await verify(b);

  // Only alter an extra fixture file below the isolated profile. Re-pasting
  // must not silently accept a changed file of the exact same length.
  const original="未发送的示例。".repeat(2100);
  const staged=await calls("invoke",{cmd:"save_pasted_text",args:{text:original}});
  if (readCopy("attachments/pasted-text",staged.path).toString("utf8")!==original) throw Error("missing control text");
  const changed=original.replace("未","已");
  fs.writeFileSync(staged.path, changed, {flag:"r+"});
  await calls("paste",{text:original});
  try {
    await waitUntil(async()=> (await state(b)).stored?.text.includes(original),8000,"inline recovery after file edit");
  } catch (error) {
    shoot("draft-fallback");
    const {text,stored}=await state(b);
    note("      editor="+text?.length+", saved="+stored?.text?.length+", paths="+stored?.filePaths?.length+
      ", visible="+text?.includes(original)+", bytes="+Buffer.byteLength(JSON.stringify(stored ?? null)));
    throw error;
  }
  const fallback=(await state(b)).stored;
  if (fallback.filePaths.length!==2 || fallback.images.length!==1 || !fallback.text.includes(b.label) ||
       !fallback.references?.[0]?.snapshot?.text.includes(b.excerpt) ||
      readCopy("attachments/pasted-text",staged.path).toString("utf8")!==changed) throw Error("unexpected fallback change");
  await select(a);
  await verify(a);
  if (agentLog().slice(start).includes("rpc session/prompt") || items.some(item=>readRows(item.id).length)) {
    throw Error("unsent draft produced a turn");
  }
  return {problems:[],detail:"two restored drafts, four exact text files, two distinct PNGs, two exact excerpts, changed file protected, no send"};
}

async function scenarioParallelPrompts() {
  note("S53: questions in two tabs and two approvals arriving together");
  const a = "session-e2e-ask-a", b = "session-e2e-ask-b";
  const before = clientOf("main").bootId;
  await command("main", "open", {sessionId:a, projectId:"demo-app", tabs:[a,b]});
  await waitBootChange("main", before);
  await sleep(3500);
  const start = agentLog().length;
  const log = () => agentLog().slice(start);
  const text = selector => command("main","textOf",{selector}).then(rows => rows.join(" "));
  const click = (selector, label) => command("main","click",{selector,text:label});
  const tab = async id => {
    const selector = '.editor-tab[data-tab-id="' + id + '"]';
    await click(selector + " .editor-tab__select");
    await waitUntil(async () => !!await text(selector + ".is-active"), 3000, id+" selected");
  };
  const send = marker => command("main","send",{text:directive({marker,say:marker+" delivered"})});
  const has = async marker => (await text(".ask-card__option")).includes("S29 Answer " + marker);
  for (const marker of ["S53A", "S53B"]) {
    if (marker==="S53B") await tab(b);
    await send(marker);
    await waitUntil(() => has(marker), 12000, marker+" choices");
  }
  // Go back to the first question while the second is still pending.
  for (const [sid, marker] of [[a,"S53A"],[b,"S53B"]]) {
    await tab(sid);
    await sleep(500);
    note("      "+marker+" choices visible="+JSON.stringify(await text(".ask-card__option")));
    if(!await has(marker)) {
      shoot("parallel-missing");
      throw Error("unanswered question lost its controls on tab switch " + marker);
    }
    if (sid === a) shoot("parallel-return");
    await click(".ask-card__option", "S29 Answer "+marker);
    await click(".ask-card__btn--primary:not(:disabled)");
    await waitUntil(()=>assistantText(sid).includes(marker+" delivered"), 10000, marker+" answered");
    await waitSettled(sid);
    const prompts = readRows(sid).filter(row=>row.type==="ask_prompt");
    if (prompts.length!==1 || prompts[0].status!=="answered") throw Error("wrong prompt history "+marker);
  }
  await send("S53P");
  const choices = ".permission-dialog__actions button";
  await waitUntil(()=>log().includes("notice request s29-permission-second"),12000,"two permission requests");
  for(const suffix of ["first","second"]) {
    const label = "S29 Reject "+suffix;
    await waitUntil(async()=> (await text(choices)).includes(label), 5500, label);
    if(suffix==="first") shoot("parallel-approvals");
    await click(choices, label);
    await waitUntil(()=>log().includes("notice answered s29-permission-"+suffix),5000,"acknowledged refusal "+suffix);
  }
  await waitUntil(()=>assistantText(b).includes("S53P delivered"),10000,"both permission refusals");
  await waitSettled(b);
  if (count(log(),"notice answered ")!==4 || log().includes("unexpected duplicate notice") || await text(choices)) {
    throw Error("missing or repeated answer or stale permission");
  }
  return {problems:[], detail:"both questions answered from their own tab, both permissions rejected in order, four exact replies"};
}

async function scenarioExitWhileAsking() {
  note("S38: a request expires on exit. Only the new process may use a repeated request id");
  const problems = [];
  const text = selector => command("main","textOf",{selector});
  const click = (selector,label) => command("main","click",{selector,text:label});
  const allRequests = ".permission-dialog, .event-card--ask_prompt.is-pending";
  for (const [kind,letter,active] of [["question","Q",".ask-card__btn--primary"],["permission","P",".permission-dialog__actions button"]]) {
    const id = "session-e2e-dead-" + letter.toLowerCase();
    await openFeelSession(id);
    const start = agentLog().length;
    const log = () => agentLog().slice(start);
    const asked = () => readRows(id).filter(row => row.type==="ask_prompt");
    const send = marker => command("main","send",{text:directive({marker,say:"恢复后继续 " + marker})});
    const marker = "S38A"+letter;
    await send(marker);
    await waitUntil(async()=> (await text(active)).length,12000,kind+" pending before fixture exit");
    await waitUntil(()=>log().includes("exit awaiting "+marker),8500,kind+" exit");
    await waitSettled(id,12000);
    const status = asked().map(row=>row.status);
    const buttonCount = (await text(allRequests)).length;
    const popup = await command("main","invoke",{cmd:"attention_popup_state",args:{}});
    const rows = readRows(id).map(row=>[row.type,row.status,(row.text||"").slice(0,85)]);
    note("      "+kind+" exit "+JSON.stringify({status,buttonCount,popup:!!popup.view,rows}));
    shoot("exit-"+kind);
    if (buttonCount || popup.view || log().includes("notice answered ")) throw Error("stale "+kind+" controls after exit");
    if (!assistantText(id).includes("已完成第一步 "+marker)) problems.push(kind+" lost the last reply");
    const after = readRows(id).filter(row=>row.type==="notice" || (row.type==="assistant_message" && !row.text.includes("已完成第一步")));
    if (after.length!==1 || after[0].type!=="notice" || after[0].severity!=="error" ||
        !/Agent 已退出|Agent has exited/.test(after[0]?.title) ||
        (await text(".event-card--notice.is-notice--error")).length!==1 ||
        /找人看|Review with/.test((await text(".event-card--notice")).join(""))) {
      problems.push(kind+" did not leave one recovery notice");
    }
    if (kind==="question" && (status.length!==1 || status[0]==="pending" || asked()[0]?.endReason!=="process_exit" ||
        !/已中断|Interrupted/.test((await text(".event-card--ask_prompt")).join("")))) problems.push("question needs an interruption reason");
    await openFeelSession(id);
    if ((await text(allRequests)).length) throw Error("stale "+kind+" reappeared at reload");
    if (kind==="question" && !/已中断|Interrupted/.test((await text(".event-card--ask_prompt")).join(""))) problems.push("lost interruption reason after reload");
    if ((await text(".event-card--notice.is-notice--error")).length!==1) problems.push(kind+" lost recovery notice at reload");
    const retry = "S38B"+letter;
    await send(retry);
    await waitUntil(async()=> (await text(active)).length,12000,kind+" on restart");
    if ((await text(allRequests)).length!==1) throw Error("multiple pending requests after restart");
    if (kind==="question") {
      await click(".ask-card__option","S29 Answer S38");
      await click(".ask-card__btn--primary:not(:disabled)");
    } else await click(".permission-dialog__actions button","S29 Reject S38");
    await waitUntil(()=>assistantText(id).includes("恢复后继续 "+retry),14000,"only new "+kind+" delivered");
    await waitSettled(id,12000);
    const settled = asked().map(row=>row.status);
    note("      "+kind+" after restart "+JSON.stringify(settled));
    if (count(log(),"notice answered ")!==1 || (await text(allRequests)).length ||
        (kind==="question" && (settled.length!==2 || settled[0]!==status[0] || settled[1]!=="answered"))) {
      problems.push(kind+" reply or history changed after request ID reuse");
    }
  }
  return {problems,detail:"process exit during question and permission, prior reply retained, same ID on restart"};
}

async function scenarioWorkerReturn() {
  note("S37: opening history and starting the next turn must not revive old worker announcements");
  const id = "session-e2e-return";
  const records = [
    {type:"user_message",text:"请在后台检查依赖。"},
    {type:"tool_call",toolName:"spawn_subagent",toolCallId:"past-start",title:"昨天的检查",
      text:"昨天的检查",status:"completed",detail:"Subagent started in background\nsubagent_id: old-scan\ndescription: 昨天的检查"},
    {type:"tool_call",toolName:"spawn_subagent",toolCallId:"past-cancel",title:"已取消的检查",
      text:"已取消的检查",status:"cancelled",detail:"Subagent started in background\nsubagent_id: old-stop\ndescription: 已取消的检查"},
    {type:"assistant_message",text:"旧的交付结果仍在原处。"},
  ].map((row,i) => ({...row, sessionId:id, messageId:"past-"+i,createdAt:new Date(Date.UTC(2026,11,28,2,0,i*10)).toISOString()}));
  fs.writeFileSync(transcriptPathOf(id),records.map(row=>JSON.stringify(row)).join("\n")+"\n",{flag:"wx"});
  const summary = () => command("main","textOf",{selector:".composer-slot__input .crew__trigger"});
  await openFeelSession(id);
  const first = await summary();
  const run = await feelTurn(id,"S37",feelBody({tools:0,thoughts:false,chunkChars:250,cadence:[[1,35]],subagents:[[200,3900]]}),async () => {
    await sleep(2600);
    note("      worker trigger during turn "+JSON.stringify(await summary()));
    shoot("worker-return");
  });
  const {summaries,running,summaryEnd} = run.stats.workers;
  const last = await summary();
  note("      worker counts "+JSON.stringify({first,summaries,running,summaryEnd,last}));
  const problems = [];
  if (first.length || last.length || summaries!==1 || running!==1 || summaryEnd!==0) problems.push("old work appeared in current worker count");
  await openFeelSession(id);
  if ((await summary()).length || !(await command("main","textOf",{selector:".event-list"})).join("").includes("旧的交付结果仍在原处")) {
    problems.push("history lost or a finished run reactivated after reload");
  }
  return {problems,detail:problems.length ? "worker state after replay" :
    "archived starts ignored, one new worker counted, finished state and prior result retained on reload"};
}

async function scenarioCanvasReading() {
  note("S36: read a long collection of canvases, change theme, filter and return after eviction");
  const ids = ["session-e2e-canvas", "session-e2e-review"];
  const items = [
    ["导出文件名", "中文和空格保持原样。", "导出"],
    ["日期范围", "只包含所选日期内的记录。", "导出"],
    ["历史记录", "切换项目、关闭再打开后，仍能找到上次的版本。", "恢复"],
    ["草稿", "断线后保留没有发出的文字。", "恢复"],
    ["附件", "原始图片和说明保留在同一条消息里。", "恢复"],
    ["引用来源", "选择其中几项后可以先预览。", "引用"],
    ["目标会话", "在分屏中也能找到使用这份结果的会话。", "引用"],
    ["复制内容", "复制后仍能保留编号和段落。", "导出"],
  ].map(([title, text, tag], i) => ({ id: "item-" + i, title, text, tags:[tag] }));
  const spec = { type:"canvas", version:1, title:"发布前核对表", groups:[
    {id:"report",title:"内容与格式",items:items.slice(0,2)},
    {id:"links",title:"恢复与引用",items:items.slice(2)},
  ] };
  const fence = ["```spec",JSON.stringify(spec),"```"].join("\n");
  const files = ids.map((sid, agent) => {
    const file = transcriptPathOf(sid);
    const turns = Array.from({length:agent ? 1 : 36}, (_,i) =>
      ["请检查第 " + (i+1) + " 份记录。",fence]).flat();
    if (agent) turns[0] += "\n\n请按这个示例复核。\n" + fence;
    const original = turns.map((text,i) => JSON.stringify({
      type:i%2 ? "assistant_message":"user_message", sessionId:sid, messageId:"report-"+i, text,
      createdAt:new Date(Date.UTC(2026,11,31,2,0,i*20)).toISOString(),
    })).join("\n") + "\n";
    fs.writeFileSync(file,original,{flag:"wx"});
    return {file,original};
  });
  const before = fs.readdirSync(appDir).sort().join("|");
  await openFeelSession(ids[0]);
  const draft = "还要核对时区。";
  await command("main","prefill",{text:draft});
  const result = await command("main","canvasReading",{});
  note("      canvas " + JSON.stringify(result));
  if (result.maxDrift>1.1 || result.disconnected || !result.checked || result.filter!=="导出" ||
      !result.innerRestored || !result.resetOnFilter || !result.after || result.mounted>=36 || !result.before || result.siblingSelected || !result.themeChanged) {
    throw Error("lost reader position, selection or virtual row isolation");
  }
  shoot("canvas-review");
  if (!(await command("main","dom",{})).composerValue?.includes(draft)) throw Error("lost draft");
  await openFeelSession(ids[1]);
  await command("main","canvasExample",{});
  if (before!==fs.readdirSync(appDir).sort().join("|") || agentLog().includes(draft) ||
      files.some(({file,original}) => fs.readFileSync(file,"utf8")!==original)) {
    throw Error("canvas mutated report, project or conversation");
  }
  return {problems:[],detail:"36 canvases, two fixture Agent IDs, example literal, theme, selection and filter restored, max drift "+
    result.maxDrift+"px, "+ result.mounted+" mounted"};
}

async function scenarioHistoryPreview() {
  note("S31: show numbered history without taking focus, navigate, then open search");
  const sid = "session-e2e-outline";
  const file = transcriptPathOf(sid);
  const rows = historyExample.flat().map((text,i) => ({
    type: i % 2 ? "assistant_message" : "user_message", sessionId:sid, messageId:"outline-" + i, text,
    createdAt: new Date(Date.UTC(2026,11,31,1,0,i*30)).toISOString(),
  }));
  const original = rows.map(row=>JSON.stringify(row)).join("\n") + "\n";
  fs.writeFileSync(file, original, {flag:"wx"});
  await openFeelSession(sid);
  const draft = "再帮我检查一遍示例。";
  const texts = selector => command("main","textOf",{selector});
  await waitUntil(async () => (await texts(".project-tree .session-row.is-active")).some(t=>t.includes("中英文问候语")),
    5000, "restored history to remain selected above the shelf's More action");
  await command("main","prefill",{text:draft});
  const seen = await command("main","previewHistory",{});
  if (!seen.atEnd || !seen.focusPreserved || seen.count !== historyExample.length || seen.dots !== 8) {
    throw new Error("unexpected history state " + JSON.stringify(seen));
  }
  await sleep(240);
  shoot("history-preview");
  await command("main","click",{selector:".jump-list__row",text:historyExample[5][0]});
  await waitUntil(async ()=>(await texts(".is-locate-hit .event-card--user_message")).some(s=>s.includes(historyExample[5][0])),
    4000,"the sixth question to be highlighted");
  await command("main","click",{selector:".message-outline__rail"});
  await waitUntil(async ()=>(await texts(".jump-bar input")).length === 1,4000,"explicit search");
  await sleep(320);
  shoot("history-search");
  await command("main","click",{selector:".jump-bar button"});
  if ((await texts(".jump-list")).length || !(await texts(".composer__editor")).some(t=>t.includes(draft))
      || fs.readFileSync(file,"utf8") !== original) throw Error("history navigation changed the draft or transcript");
  return {problems:[],detail:"restored active shelf row, nine prompts, last visible, hover kept focus, sixth prompt located, search and draft retained"};
}

async function scenarioColdMinimize() {
  note("S30: minimize during initialization, before the first prompt leaves the UI");
  const sid = "session-e2e-cold";
  await openFeelSession(sid);
  const before = agentLog().length;
  const since = fs.readFileSync(appLogPath, "utf8").length;
  const logs = () => fs.readFileSync(appLogPath, "utf8").slice(since);
  const actions = () => agentLog().slice(before);
  const cold = agentLogPath + ".cold";
  fs.writeFileSync(cold, "", {flag:"wx"});
  try {
    await command("main", "send", {text:directive({marker:"S30", say:"S30 cold delivery"})});
    if (!/iconic=True/i.test(winops("minimize"))) throw Error("did not minimize");
    if (actions().includes("cold handshake ready")) throw Error("fixture did not overlap startup");
    await waitUntil(()=>actions().includes("cold handshake started"), 8000, "the cold handshake");
    await waitUntil(()=>agentResponded("S30"), 16000, "the agent to answer while minimized");
    await waitUntil(()=>logs().includes("webview suspended (TrySuspend)"), 6000, "the webview to suspend after sending");
    const sent = logs().indexOf("session=" + sid + " session/prompt sent");
    if (sent < 0 || logs().indexOf("webview suspended (TrySuspend)") < sent) {
      throw Error("unexpected suspension before transport handoff");
    }
  } finally {
    // Scope the simulated four-second delay to this scenario's handshake.
    try { winops("restore"); } finally { fs.unlinkSync(cold); }
  }
  await waitUntil(()=>assistantText(sid).includes("S30 cold delivery"), 12000, "the answer to be restored");
  await waitSettled(sid);
  if (count(actions(),"marker=S30 ") !== 1 || count(assistantText(sid),"S30 cold delivery") !== 1) {
    throw Error("duplicate send or reply");
  }
  if (flag("--shots")) {
    shoot("navigation");
    await command("main","click",{selector:".project-tab-filter__trigger"});
    await sleep(400);
    shoot("navigation-projects");
    await command("main","click",{selector:".project-tab-filter__trigger"});
  }
  return {problems:[],detail:"cold handshake, sent once before suspend, response while minimized, restored once"};
}

async function scenarioLateStop(neverAck) {
  const marker = neverAck ? "S14" : "S13";
  const sid = "session-stop-" + marker;
  const first = marker + "A";
  const second = marker + "B";
  const reply = "RECOVERED-" + marker;
  const draft = directive({ marker: second, say: reply });
  note(marker + ": cancel a prompt, queue the next one with " + (neverAck ? "missing" : "delayed") + " acknowledgement");
  await openFeelSession(sid);
  const texts = selector => command("main", "textOf", { selector });
  const click = selector => command("main", "click", { selector });
  const initialLog = agentLog().length;
  const log = () => agentLog().slice(initialLog);
  await command("main", "send", { text: directive({ marker:first, delayMs:35000, lateAfterCancel:true, neverAck }) });
  await waitUntil(() => log().includes("marker=" + first + " "), 10000, "a running prompt");
  await command("main", "prefill", { text:draft });
  await click("button.send-button--stop");
  await waitUntil(async () => (await texts(".composer__editor")).includes(draft) &&
    (await texts("button.send-button--send.is-ready")).length, 5000, "preserved next draft");
  if (neverAck) {
    await waitUntil(() => readRows(sid).some(r=>r.type === "notice" && r.severity === "warning"), 19000,
      "a warning about the missing acknowledgement");
  }
  await click("button.send-button--send.is-ready");
  await waitUntil(() => assistantText(sid).includes(reply), 10000, "the next reply on disk");
  await waitSettled(sid, 10000);
  const late = "OLD-CANCEL-CHUNK";
  if (!log().includes("late chunk " + first)) throw Error("the fixture did not deliver late text");
  if (assistantText(sid).includes(late) || (await texts(".event-list")).some(s=>s.includes(late))) {
    throw Error("cancelled text leaked into the conversation");
  }
  const ack = log().indexOf("cancel ack " + first);
  if (!neverAck && (ack < 0 || ack > log().indexOf("marker=" + second))) throw Error("overlapping prompts");
  if (count(log(),"marker=" + second + " ") !== 1 || promptRows(second,sid) !== 1 ||
      promptRows(first,sid) !== 1 || count(assistantText(sid),reply) !== 1) throw Error("missed or duplicate delivery");
  if (count(log(),"fake agent started") !== (neverAck ? 2 : 1)) throw Error("unexpected agent restart count");
  return { problems: [], detail: "no late text, draft sent once " + (neverAck ? "after restart" : "after ack") };
}

async function scenarioPartialCapabilities() {
  note("S40: partial settings, separate controls despite the permission named mode, model withdrawal");
  const sessionId = "session-e2e-caps";
  const invoke = (cmd,args={}) => command("main","invoke",{cmd,args:{sessionId,...args}});
  const check = async (mode,permission,effort,models) => {
    const caps = await invoke("get_session_capabilities");
    if (caps?.modeConfigId!=="agent" || caps.permissionConfigId!=="mode" ||
        caps.currentMode!==mode || caps.currentPermission!==permission ||
        caps.currentEffortId!==effort || caps.models.map(m=>m.id).join(",")!==models ||
        (caps.currentModel || "")!==(models ? "first" : "")) {
      throw Error("unexpected partial capabilities " + JSON.stringify(caps));
    }
  };
  const set = (configId,value) => invoke("update_acp_session",{config:{configId,value}});
  try {
    await invoke("start_acp_session",{command:process.execPath,
      args:[path.join(repo,"scripts","e2e","fake-acp-agent.mjs")],cwd:appDir});
    await check("standard","workspace-write","high","first,second");
    await set("effort","low");
    await check("standard","workspace-write","low","first,second");
    await set("mode","read-only");
    await check("standard","read-only","low","first,second");
    await set("agent","minimal");
    await check("minimal","read-only","low","first,second");
    const denied = await set("mode","unknown").then(()=>false,()=>true);
    if (!denied || agentLog().includes("S40 patch mode=unknown")) throw Error("unadvertised permission reached agent");
    await check("minimal","read-only","low","first,second");
    await set("effort","high");
    await check("minimal","read-only","high","first");
    await set("effort","max");
    await check("minimal","read-only","max","");
    return {problems:[],detail:"effort-only echo, mode and permission changed independently, unknown rejected before RPC, models 2 to 1 to 0"};
  } finally {
    await invoke("stop_acp_session").catch(()=>{});
  }
}

async function scenarioToolRetry() {
  note("S41: rejected MCP handshake, continued chat, explicit retry and local history");
  const id = "session-e2e-tools", flag = agentLogPath + ".reject-tools";
  const notice = ".composer__mcp-notice";
  const text = selector => command("main", "textOf", {selector});
  const click = selector => command("main", "click", {selector});
  const opens = () => [...agentLog().matchAll(/S41 connect (tools|empty|other)/g)].map(m=>m[1]).join();
  const caps = () => command("main","invoke",{cmd:"get_session_capabilities",args:{sessionId:id}});
  const send = async marker => {
    await command("main","send",{text:directive({marker, say:marker==="S41A" ? "S41_HISTORY_ANCHOR" : "收到后续消息。" })});
    await waitUntil(()=>agentResponded(marker),15000,"reply to "+marker);
    await waitSettled(id);
  };
  fs.writeFileSync(flag,"");
  try {
    await openFeelSession(id);
    await send("S41A");
    const state = await caps();
    note("      MCP attempts=" + opens() + ", omitted=" + JSON.stringify(state?.omittedMcpServers));
    if (opens()!=="tools,empty" || !state?.omittedMcpServers?.includes("marionette-tools")) throw Error("missing fallback or unbounded retries");
    await click(notice+" summary");
    const names = await text(notice+" li");
    if (!names.includes("marionette-tools") || !assistantText(id).includes("S41_HISTORY_ANCHOR")) throw Error("missing service or reply");
    if ((await text("body")).join().includes("TEST_ONLY_PRIVATE_ECHO") || JSON.stringify(readRows(id)).includes("TEST_ONLY_PRIVATE_ECHO")) {
      throw Error("recovered RPC failure surfaced in conversation");
    }
    shoot("tools-notice");
    fs.unlinkSync(flag);
    await click(notice+" button");
    await waitUntil(async () => opens().endsWith(",tools") && (await caps())?.modes != null &&
      !(await text(notice)).length, 15000,"manual reconnect with MCP");
    if ((await caps())?.omittedMcpServers?.length) throw Error("stale omitted tools on a fresh session");
    await send("S41B");
    await send("S41C");
    const replay = [...agentLog().matchAll(/S41 replayed=(true|false)/g)].map(m=>m[1]).join();
    note("      MCP attempts="+opens()+", local history on prompts="+replay);
    if (opens()!=="tools,empty,tools" || replay!=="false,true,false" || (await text(notice)).length ||
        !assistantText(id).includes("收到后续消息。")) throw Error("reconnect duplicated a message, kept stale status or lost local history");
    return {problems:[], detail:"one fallback, skipped tools named, chat retained, explicit retry cleared notice, history restored once"};
  } finally { if (fs.existsSync(flag)) fs.unlinkSync(flag); }
}

async function scenarioReplayWindow() {
  note("S42: restore a dialog of 45 pairs, show the reconnect strategy, include the latest 40 replies only once");
  const id = "session-e2e-history-limit";
  const rows = Array.from({length:90}, (_, i) => {
    const n = Math.floor(i/2)+1;
    return {type:i%2 ? "assistant_message" : "user_message", sessionId:id, messageId:"reopen-"+i,
      text:i%2 ? "第 "+n+" 组样例通过。" : "请核对第 "+n+" 组样例。",
      createdAt:new Date(Date.UTC(2026,11,31,2,0,i*30)).toISOString()};
  });
  fs.writeFileSync(transcriptPathOf(id), rows.map(row=>JSON.stringify(row)).join("\n")+"\n",{flag:"wx"});
  await openFeelSession(id);
  const ring = () => command("main","click",{selector:".session-info-ring"});
  await ring();
  const recovery = () => command("main","textOf",{selector:".session-info__recovery"});
  await waitUntil(async ()=>(await recovery()).some(text=>text.includes("40") && /本地记录|local turns/.test(text)),
    6500,"recent local turns disclosure");
  await sleep(240);
  shoot("recent-turns");
  await ring();
  for(const marker of ["S42A","S42B"]){
    await command("main","send",{text:directive({marker,say:"复核完成。"})});
    await waitUntil(()=>agentResponded(marker),14000,"reply to "+marker);
    await waitSettled(id);
  }
  const replay = [...agentLog().matchAll(/S42 local=(\w+)/g)].map(m=>m[1]).join();
  note("      local history windows=" + replay);
  const saved = readRows(id).filter(row=>row.type==="user_message"||row.type==="assistant_message");
  if (replay!=="recent,none" || saved.length!==94 || saved[0]?.text!==rows[0].text ||
      saved[89]?.text!==rows[89].text || saved.some(row=>row.text?.includes("[Marionette — prior conversation"))) {
    throw Error("stale, duplicate or persisted replay. wire="+replay+", rows="+saved.length);
  }
  return {problems:[], detail:"45 pairs, prompts and replies 6–45 on first send only, full local conversation preserved"};
}

async function scenarioForkHandoff() {
  note("S43: fork the first of two identical replies, then hand only that prefix to another Agent");
  const id="session-e2e-fork", label="验收文案", next="custom-reviewer";
  const texts = ["先确认中文文案。","已确认。","暂不交接的日文草稿。","已确认。"];
  const source = texts.map((text,i)=>({
    type:i%2?"assistant_message":"user_message", sessionId:id, text,
    createdAt:new Date(Date.UTC(2026,11,31,1,0,30*i)).toISOString(),
  }));
  const write=source.map(row=>JSON.stringify(row)).join("\n")+"\n";
  fs.writeFileSync(transcriptPathOf(id),write,{flag:"wx"});
  await openFeelSession(id);
  const click=selector=>command("main","click",{selector});
  const readIndex=()=>JSON.parse(fs.readFileSync(indexPath,"utf8"));
  const branch=()=>readIndex().find(row=>row.id!==id && row.label.startsWith(label));
  const promptCount=()=>count(agentLog(),"prompt id=");
  const initial=promptCount();
  const earlier='[data-unit-index]:has(~ [data-unit-index] .event-card--assistant_message) .event-card__fork';
  if ((await command("main","textOf",{selector:earlier})).length!==1) throw Error("expected exactly one earlier reply");
  await click(earlier);
  await waitUntil(()=>branch() && readRows(branch().id).length>=2,7000,"written fork");
  const fork=branch(), copied=readRows(fork.id);
  note("      copied rows="+copied.length+" source="+readRows(id).length+" label="+fork.label);
  if(copied.length!==2 || copied.some((r,i)=>r.sessionId!==fork.id || r.text!==texts[i]) ||
      fork.agentId!==agentId || fork.projectId!=="demo-app") throw Error("fork included another turn or wrong owner");
  await click(".composer-select--agent");
  const cold = agentLogPath + ".cold";
  fs.writeFileSync(cold, "", {flag:"wx"});
  try {
    await click('.composer-menu--agent [title="E2E Reviewer"]');
    await waitUntil(async () => (await command("main","textOf",{selector:".composer__warming"})).length===1,
      8000,"a single connection status above the draft");
    const selector='.composer__editor[data-placeholder*="E2E Reviewer"]';
    await waitUntil(async () => (await command("main","textOf",{selector})).length===1,
      1800,"recipient in the editor during slow startup");
    await sleep(220);
    shoot("fork-connecting");
  } finally {
    fs.unlinkSync(cold);
  }
  const file=path.join(projectStore,"handoff",fork.id+".md");
  await waitUntil(()=>fs.existsSync(file) && branch()?.agentId===next,9000,"handoff to the reviewer");
  await waitUntil(async ()=>(await command("main","textOf",{selector:".composer-select--agent"})).some(s=>s.includes("E2E Reviewer")),9000,"reviewer bound");
  const body=fs.readFileSync(file,"utf8");
  if(![fork.id, fork.label, agentId, next, texts[0],texts[1]].every(s=>body.includes(s)) || body.includes(texts[2])) {
    throw Error("wrong source, target or transcript in handoff");
  }
  if(promptCount()!==initial || fs.readFileSync(transcriptPathOf(id),"utf8")!==write ||
      readIndex().find(row=>row.id===id)?.agentId!==agentId || fs.existsSync(path.join(projectStore,"handoff",id+".md"))) {
    throw Error("agent switch sent a message or changed the source");
  }
  const attribution = async () => {
    const labels = await command("main","textOf",{selector:".event-card__who"});
    const notes = (await command("main","textOf",{selector:".handoff-rule"})).join("");
    return /^(助手|Assistant)$/.test(labels[0]) && notes.includes("E2E Fake Agent") && notes.includes("E2E Reviewer");
  };
  await waitUntil(attribution,5000,"honest reply label and both handoff participants");
  await waitUntil(async () => !(await command("main","textOf",{selector:".composer__warming"})).length,
    10000,"connection status retired");
  await sleep(300);
  shoot("fork-handoff");
  await openFeelSession(fork.id);
  await waitUntil(attribution,5000,"handoff labels after reload");
  for (const marker of ["S43A","S43B"]) {
    await command("main","send",{text:directive({marker,say:"可以继续。"})});
    await waitUntil(()=>agentResponded(marker),14000,"reply to "+marker);
    await waitSettled(fork.id);
  }
  const delivery = [...agentLog().matchAll(/S43 branch=(\w+)/g)].map(m=>m[1]).join();
  if (delivery!=="prefix,none" || fs.readFileSync(transcriptPathOf(id),"utf8")!==write) {
    throw Error("unexpected handoff replay or source rewrite: " + delivery);
  }
  return {problems:[],detail:"first no-ID duplicate only, restored authorship, correct handoff sent once on demand, original untouched"};
}

const scenarios = [
  ["S1", scenarioSuspendDuringTurn],
  ["S2", scenarioReloadMidTurn],
  ["S3", scenarioTearOffAndMergeBack],
  ["S4", scenarioLongSuspension],
  ["S5", scenarioTurnWhilePageIsAway],
  ["S6", scenarioBackgroundDialogAfterReload],
  ["S7", scenarioReloadRightAfterSend],
  ["S8", scenarioWorkerWakesParent],
  ["S9", scenarioConversationLinks],
  ["S10", scenarioNewWatcher],
  ["S11", scenarioShelfFamily],
  ["S12", scenarioProjectReopen],
  ["S13", () => scenarioLateStop(false)],
  ["S14", () => scenarioLateStop(true)],
  ["S15", scenarioScheduledWindow],
  ["S16", scenarioQueuedCrash],
  ["S17", scenarioIdleMaintenance],
  ["S18", scenarioHistoryReadRecovery],
  ["S19", scenarioReferenceRecovery],
  ["S20", scenarioBlockedDelivery],
  ["S21", scenarioStaffRecovery],
  ["S22", scenarioIndexReadRecovery],
  ["S23", scenarioCliPreservation],
  ["S24", scenarioMissingFolder],
  ["S25", scenarioBudget],
  ["S26", scenarioSpaces],
  ["S27", scenarioStaffGroup],
  ["S28", scenarioRouteAndImages],
  ["S29", scenarioPopupReuse],
  ["S30", scenarioColdMinimize],
  ["S31", scenarioHistoryPreview],
  ["S32", scenarioPagedHistory],
  ["S33", scenarioCrossSearch],
  ["S34", scenarioLiveIndex],
  ["S35", scenarioIndexOwnership],
  ["S36", scenarioCanvasReading],
  ["S37", scenarioWorkerReturn],
  ["S38", scenarioExitWhileAsking],
  ["S39", scenarioCompaction],
  ["S40", scenarioPartialCapabilities],
  ["S41", scenarioToolRetry],
  ["S42", scenarioReplayWindow],
  ["S43", scenarioForkHandoff],
  ["S44", scenarioJournalRecovery],
  ["S45", () => scenarioJournalRecovery(true)],
  ["S46", scenarioSaveRetry],
  ["S47", scenarioDetachedSaveRetry],
  ["S48", scenarioPagedSaveRetry],
  ["S49", scenarioProjectOwners],
  ["S50", scenarioProcessRestart],
  ["S51", scenarioRepairSaveRetry],
  ["S52", scenarioOutlinePages],
  ["S53", scenarioParallelPrompts],
  ["S54", scenarioDetachedNotice],
  ["S55", scenarioDraftFiles],
  ["S56", scenarioCommandOwners],
  ["S57", scenarioFolderAccess],
  ["S58", scenarioMemoryIsolation],
  ["S59", scenarioProjectRemovalReview],
  ["S60", scenarioDiagnosticPrivacy],
  ["S61", scenarioOpenHere],
  ["S62", scenarioLocalService],
].filter(([name]) => !only || only.has(name));

// ── run ──────────────────────────────────────────────────────────────────────
let app = null;
let startIsolatedApp;
let launchIsolatedRequest;
let staticServer = null;
let exitCode = 1;
let selected = [];
/** The run never got as far as its cases (busy port, missing build, …): not a pass. */
let aborted = false;

const stop = (child, name) => {
  if (!child || child.exitCode !== null) return;
  note(`stopping ${name} (pid ${child.pid})`);
  try {
    if (process.platform === "win32") {
      // Kill the whole tree: the app owns WebView2 and the fake agent.
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    /* already gone */
  }
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

try {
  // A fixed port: it is baked into the frontend build, so `--skip-build` can
  // only work when the control server keeps its address between runs.
  await new Promise((resolve, reject) => {
    control.once("error", reject);
    control.listen(CONTROL_PORT, "127.0.0.1", resolve);
  });
  controlPort = CONTROL_PORT;

  // Frontend: a production bundle with the harness, built outside the repo.
  const viteJs = path.join(repo, "node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteJs)) throw new Error("vite is not installed; run `npm install` first");
  if (has("--skip-build") && fs.existsSync(path.join(distDir, "index.html"))) {
    note(`reusing the frontend build in ${distDir}`);
  } else {
    fs.rmSync(distDir, { recursive: true, force: true });
    note("building the frontend (production bundle with the test harness)…");
    const build = spawnSync(
      process.execPath,
      [viteJs, "build", "--outDir", distDir, "--emptyOutDir", ...(has("--no-minify") ? ["--minify", "false"] : [])],
      {
      cwd: repo,
      env: {
        ...process.env,
        VITE_MARIONETTE_E2E: "1",
        VITE_MARIONETTE_E2E_URL: `http://127.0.0.1:${CONTROL_PORT}`,
      },
      encoding: "utf8",
    });
    if (build.status !== 0) {
      throw new Error(`frontend build failed:\n${(build.stderr || build.stdout || "").slice(-2000)}`);
    }
  }
  // The window's landing page for S5: no app code, hence no `acp-event`
  // listener — only a poll of the control server until it is sent back.
  // (An external script, not an inline one: inline code would be up against
  // the app's content security policy.)
  fs.writeFileSync(
    path.join(distDir, "e2e-parked.html"),
    '<!doctype html><meta charset="utf-8"><title>parked</title><body style="background:#111"><script src="/e2e-parked.js"></script>',
  );
  fs.writeFileSync(
    path.join(distDir, "e2e-parked.js"),
    `"use strict";
(async () => {
  const base = ${JSON.stringify(`http://127.0.0.1:${CONTROL_PORT}`)};
  const client = "main-parked";
  let n = 0;
  for (;;) {
    try {
      await fetch(base + "/hello", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client, bootId: "parked", href: location.href }),
      });
      for (;;) {
        const response = await fetch(base + "/next?client=" + client + "&bootId=parked&n=" + n, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const command = await response.json();
        if (!command || typeof command.id !== "number") continue;
        n = command.id + 1;
        if (command.op === "return") setTimeout(() => location.replace("/"), 100);
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
})();
`,
  );

  staticServer = http.createServer((request, response) => {
    let filePath;
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      filePath = path.normalize(path.join(distDir, pathname));
    } catch {
      response.statusCode = 400;
      response.end();
      return;
    }
    if (!filePath.startsWith(distDir)) {
      response.statusCode = 403;
      response.end();
      return;
    }
    // Single-page app: anything that is not a built file gets the shell.
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, "index.html");
    }
    response.setHeader("content-type", MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream");
    fs.createReadStream(filePath).on("error", () => response.destroy()).pipe(response);
  });
  await new Promise((resolve, reject) => {
    staticServer.once("error", (error) => reject(new Error(`cannot listen on 127.0.0.1:5173 (${error.message}); is a dev server already running?`)));
    staticServer.listen(5173, "127.0.0.1", resolve);
  });
  note(`frontend served on 127.0.0.1:5173 (control port ${CONTROL_PORT})`);

  // The app gets a PATH without the user's real agents: only the fake agent
  // (started by absolute path) can answer, so a scenario can never spend
  // quota or touch a real agent's session store.
  const appEnv = { ...process.env };
  delete appEnv.Path;
  delete appEnv.PATH;
  const windowsDir = process.env.SystemRoot || "C:\\Windows";
  appEnv.PATH = [
    path.join(windowsDir, "System32"),
    path.join(windowsDir, "WindowsPowerShell", "v1.0"),
    windowsDir,
    path.dirname(process.execPath),
  ].join(path.delimiter);
  appEnv.USERPROFILE = profileDir;
  appEnv.HOME = profileDir;
  // CLI import tests must never scan external runtime directories.
  for (const key of Object.keys(appEnv)) {
    if (/^(CLAUDE_CONFIG_DIR|CLINE_DIR|CODEBUDDY_CONFIG_DIR|CODEX_HOME|CURSOR_CONFIG_DIR|DEEPSEEK_ACP_SESSIONS_ROOT|DSH_HOME|DSH_SESSION_ROOT|GEMINI_CLI_HOME|GROK_HOME|KIMI_CODE_HOME|OMP_HOME|OPENCODE_DATA_DIR|PI_CODING_AGENT_DIR|PI_CODING_AGENT_SESSION_DIR|XDG_CONFIG_HOME|ZCODE_HOME)$/i.test(key)) delete appEnv[key];
  }
  appEnv.GROK_HOME = path.join(profileDir, ".grok");
  appEnv.WEBVIEW2_USER_DATA_FOLDER = webviewDir;
  appEnv.MARIONETTE_SKIP_AGENT_AUTO_UPDATE = "1";
  appEnv.MARIONETTE_SKIP_SHELL_REGISTRATION = "1";
  appEnv.FAKE_ACP_LOG = agentLogPath;
  if (!feel && !scrollBench && (!only || only.has("S29") || only.has("S54"))) {
    appEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = [appEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
      "--force-renderer-accessibility"].filter(Boolean).join(" ");
  }
  if (has("--no-journal")) appEnv.MARIONETTE_DISABLE_ACP_JOURNAL = "1";
  if (feel || scrollBench) {
    // The browser pauses the frames of a window another window covers
    // completely. The bench needs frames whether or not it is on top.
    appEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = [
      appEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
      "--disable-features=CalculateNativeWinOcclusion",
    ]
      .filter(Boolean)
      .join(" ");
  }

  launchIsolatedRequest = args => new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: root, env: appEnv, stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => {
      stop(child, "unresponsive secondary instance");
      reject(Error("open-path handoff did not exit"));
    }, 15000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => { clearTimeout(timer); resolve(code); });
  });
  startIsolatedApp = async (previousBoot, args = []) => {
    app = spawn(exe, args, { cwd: repo, env: appEnv, stdio: "ignore" });
    note(`launched ${exe} (pid ${app.pid}) with profile ${profileDir}`);
    app.on("exit", (code) => note(`app exited with code ${code}`));

    // The isolated instance must be writing inside the throwaway profile. If it
    // is not, the profile override failed and it may have handed off to the
    // user's real instance: stop right here.
    await waitUntil(() => fs.existsSync(appLogPath), 30_000, "the isolated instance's dev.log");
    // The first dev-server page load transforms the whole app: slow on a cold cache.
    if (previousBoot) await waitBootChange("main",previousBoot);
    else await waitOnline("main", 180_000);
    const handle = spawnSync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", winopsPath, "-Action", "handle", "-Expect", exe],
      { encoding: "utf8" },
    );
    if (handle.status !== 0 || !/^\d+$/.test(handle.stdout.trim())) {
      throw new Error(`could not find the test instance's main window: ${handle.stderr.trim()}`);
    }
    mainWindowHandle = Number(handle.stdout.trim());
    note(`harness connected (window handle ${mainWindowHandle})`);
  };
  await startIsolatedApp();
  // A first-launch profile opens on an empty workspace: open the seeded dialog
  // the way a relaunch would (restore snapshot + reload).
  const firstBoot = clientOf("main").bootId;
  await command("main", "open", { sessionId, projectId: "demo-app" });
  await waitBootChange("main", firstBoot);
  // Opening a dialog does not necessarily start its agent; the first send does.
  // If it does start, wait for it so the first scenario does not race it.
  await waitUntil(() => agentLog().includes("rpc initialize"), 8_000, "the app to start the fake agent").catch(() => {
    note("      (the agent is started lazily; the first send will start it)");
  });
  note("seeded dialog is open; letting the app settle");
  await sleep(4000);

  if (has("--probe")) {
    console.log(JSON.stringify({ sessions: await command("main", "sessions"), dom: await command("main", "dom") }, null, 2));
  }

  selected = has("--probe") ? [] : feel ? feelCases : scrollBench ? scrollCases : scenarios;
  if (scrollBench) await openScrollSession();
  for (const [name, run] of selected) {
    try {
      const outcome = await run();
      results.push([name, outcome.problems]);
      if (feel) {
        feelRuns.push([name, outcome]);
        for (const measure of outcome.measures) note(feelDetail(name, measure));
      }
      note(`${outcome.problems.length === 0 ? "PASS" : "FAIL"} ${name}${feel ? "" : ` ${outcome.detail}`}`);
      for (const problem of outcome.problems) note(`      - ${problem}`);
    } catch (error) {
      results.push([name, [error.message]]);
      note(`FAIL ${name} ${error.message}`);
    }
  }

  if (scrollRuns.length > 0) {
    console.table(Object.fromEntries(scrollRuns.map(({ label, visibility, at, ...row }) => [label, row])));
    fs.mkdirSync(feelDir, { recursive: true });
    if (flag("--save")) fs.writeFileSync(path.join(feelDir, `scroll-${flag("--save")}.json`), JSON.stringify(scrollRuns, null, 2));
  }
  if (feel && feelRuns.length > 0) {
    const report = { stamp: new Date().toISOString(), exe, cases: Object.fromEntries(feelRuns.map(([name, outcome]) => [name, { measures: outcome.measures }])) };
    fs.mkdirSync(feelDir, { recursive: true });
    const lastPath = path.join(feelDir, "last.json");
    fs.writeFileSync(lastPath, JSON.stringify(report, null, 2));
    const saveName = flag("--save");
    if (saveName) fs.writeFileSync(path.join(feelDir, `${saveName}.json`), JSON.stringify(report, null, 2));
    let baseline = null;
    if (flag("--baseline")) {
      const file = fs.existsSync(flag("--baseline")) ? flag("--baseline") : path.join(feelDir, `${flag("--baseline")}.json`);
      baseline = JSON.parse(fs.readFileSync(file, "utf8"));
    }
    console.log(`\n${feelTable(feelRuns, baseline)}`);
    console.log(
      `\n[feel] report saved to ${lastPath}${saveName ? ` and ${saveName}.json` : ""}${baseline ? "; cells read now (baseline)" : ""}`,
    );
  }
} catch (error) {
  aborted = true;
  exitCode = 1;
  note(`ABORTED: ${error.message} (control server saw ${requestsSeen} requests)`);
} finally {
  stop(app, "app");
  if (staticServer) {
    staticServer.closeAllConnections?.();
    staticServer.close();
  }
  control.close();
  if (!keep) {
    await sleep(1000);
    fs.rmSync(root, { recursive: true, force: true });
  } else {
    note(`kept ${root}`);
  }
}

const probeOnly = has("--probe");
const failed = results.filter(([, problems]) => problems.length > 0);
exitCode =
  aborted
    ? 1
    : probeOnly
      ? 0
      : failed.length === 0 && results.length === selected.length
        ? 0
        : 1;
if (!probeOnly) {
  console.log(
    `\n[verify-durability-e2e] ${results.length - failed.length}/${selected.length} ${feel || scrollBench ? "bench cases passed their checks" : "scenarios passed"}${failed.length ? `; failed: ${failed.map(([name]) => name).join(", ")}` : ""}`,
  );
}
process.exit(exitCode);
