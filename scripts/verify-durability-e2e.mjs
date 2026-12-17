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
 *       height and the workers dock must show them until they are done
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
import { buildScrollTranscript } from "./e2e/scroll-bench-fixture.mjs";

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
  ...(feel ? ["1", "2", "3", "4", "5", "6", "7", "8"].map((n) => sessionRow(`session-e2e-feel-${n}`, `E2E feel ${n}`)) : []),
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
public static extern bool GetWindowRect(System.IntPtr hWnd, int[] rect);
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
  $r = New-Object int[] 4
  [void][Win32.Native]::GetWindowRect($h, $r)
  $bmp = New-Object System.Drawing.Bitmap ($r[2] - $r[0]), ($r[3] - $r[1])
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  [void][Win32.Native]::PrintWindow($h, $hdc, 2)
  $g.ReleaseHdc($hdc)
  $bmp.Save($Expect)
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
        state.bootId = String(body.bootId);
        const waiters = state.onlineWaiters;
        state.onlineWaiters = [];
        for (const resolve of waiters) resolve(state.bootId);
        response.end("ok");
        return;
      }
      if (request.method === "GET" && url.pathname === "/next") {
        const state = clientOf(url.searchParams.get("client") ?? "");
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
    if (probe()) return true;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Wait until the transcript stops changing and the dialog is no longer running. */
async function waitSettled(id = sessionId, timeoutMs = 20_000) {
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
  return false;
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
  await waitSettled(20_000);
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
  await waitSettled(20_000);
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
  await waitSettled(20_000);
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
  await command("main", "click", { selector: ".send-to-menu__row .send-to-menu__follow" });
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
  await sleep(600);
  const mentions = await command("main", "textOf", { selector: ".composer-slash__name" });
  if (!mentions.some((name) => name.includes("E2E other"))) problems.push(`@ does not offer the other dialog: ${JSON.stringify(mentions)}`);
  shoot("mention");
  await command("main", "prefill", { text: " " });

  await command("main", "click", { selector: ".event-card__share" });
  await command("main", "click", { selector: ".send-to-menu__list > .send-to-menu__main", text: "E2E Fake Agent" });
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
  await waitSettled(20_000);
  await command("main", "detach", { sessionId });
  const detached = `detached:${sessionId}`;
  await waitOnline(detached, 60_000);
  await sleep(4000);
  note("      detached window is up; sending from it");
  await command(detached, "send", { text: directive({ marker: "S3B", chunks: 6, intervalMs: 300 }) });
  await waitUntil(() => agentResponded("S3B"), 20_000, "the agent to finish S3B");
  await waitSettled(20_000);
  await command(detached, "mergeBack", { sessionId });
  await sleep(4000);
  note("      merged back; sending from the main window again");
  await command("main", "send", { text: directive({ marker: "S3C", chunks: 4, intervalMs: 300 }) });
  await waitUntil(() => agentResponded("S3C"), 20_000, "the agent to finish S3C");
  await waitSettled(20_000);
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
  await waitSettled(40_000);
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
  await command("main", "framesStart", {});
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
  if (workers.dockMaxRows !== 2) problems.push(`the dock showed at most ${workers.dockMaxRows} workers (expected 2)`);
  if (workers.dockEndRows !== 0) problems.push(`${workers.dockEndRows} workers left in the dock after the turn`);
  if (workers.cardHeights.length !== 1) {
    problems.push(`a subagent card changed height while it ran: ${workers.cardHeights.join(", ")}px`);
  }
  return { problems, measures: [measure] };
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
].filter(([name]) => !only || only.has(name));

// ── run ──────────────────────────────────────────────────────────────────────
let app = null;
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
        const response = await fetch(base + "/next?client=" + client + "&n=" + n, { cache: "no-store" });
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
  appEnv.WEBVIEW2_USER_DATA_FOLDER = webviewDir;
  appEnv.MARIONETTE_SKIP_AGENT_AUTO_UPDATE = "1";
  appEnv.FAKE_ACP_LOG = agentLogPath;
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

  app = spawn(exe, [], { cwd: repo, env: appEnv, stdio: "ignore" });
  note(`launched ${exe} (pid ${app.pid}) with profile ${profileDir}`);
  app.on("exit", (code) => note(`app exited with code ${code}`));

  // The isolated instance must be writing inside the throwaway profile. If it
  // is not, the profile override failed and it may have handed off to the
  // user's real instance: stop right here.
  await waitUntil(() => fs.existsSync(appLogPath), 30_000, "the isolated instance's dev.log");
  // The first dev-server page load transforms the whole app: slow on a cold cache.
  await waitOnline("main", 180_000);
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
