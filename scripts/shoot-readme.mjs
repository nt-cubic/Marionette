#!/usr/bin/env node
// README / site screenshots from the browser preview scene (`?scene=ref`).
//
//   npx vite --port 5199 --strictPort      (in another shell)
//   node scripts/shoot-readme.mjs [--only name,name] [--out docs/screenshots]
//
// Drives headless Edge over CDP (no Playwright dependency): fixed 1440x900
// viewport at 2x, one WebP per shot (q90, ~200 KB). Each shot runs in a fresh
// Edge profile, so seeded state and appearance prefs never leak between shots.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const BASE = process.env.SHOOT_BASE ?? "http://127.0.0.1:5199/";
const W = 1440;
const H = 900;
const SCALE = 2;

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const outDir = resolve(argOf("--out") ?? "docs/screenshots");
const only = argOf("--only")?.split(",");

/** Click the first element whose text (trimmed) equals one of `labels`. */
const clickText = (selector, ...labels) => `(() => {
  const want = ${JSON.stringify(labels)};
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => want.includes(e.textContent.trim()));
  if (!el) throw new Error("not found: " + want.join("/"));
  el.click();
})()`;

/** Click the first element whose text starts with `prefix` (rows end in a timestamp). */
const startsWithText = (selector, prefix) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => e.textContent.trim().startsWith(${JSON.stringify(prefix)}));
  if (!el) throw new Error("not found: " + ${JSON.stringify(prefix)});
  el.click();
})()`;

const SHOTS = [
  { name: "main", q: "pstyle=relaxed&pscheme=light" },
  { name: "main-dark", q: "pstyle=relaxed&pscheme=dark" },
  { name: "compact", q: "pstyle=compact&pscheme=light" },
  { name: "compact-dark", q: "pstyle=compact&pscheme=dark" },
  { name: "split", q: "pstyle=relaxed&pscheme=light&psplit=1" },
  { name: "split-dark", q: "pstyle=relaxed&pscheme=dark&psplit=1" },
  {
    name: "quota",
    q: "pstyle=relaxed&pscheme=light",
    steps: [`document.querySelector('.quota-dial')?.click()`],
  },
  {
    name: "models",
    q: "pstyle=relaxed&pscheme=light",
    steps: [`document.querySelector('.composer-select--model').click()`],
  },
  {
    // The agent picker open over a running conversation: switching mid-chat.
    name: "handoff",
    q: "pstyle=relaxed&pscheme=light",
    steps: [`document.querySelector('.composer-select--agent').click()`],
  },
  {
    name: "memo",
    q: "pstyle=relaxed&pscheme=light",
    steps: [clickText(".project-tree button", "收纳盒", "Memo Box")],
  },
  {
    // Mari's chat: work cards in three states + the staff workbench on the right.
    name: "staff",
    q: "pstyle=relaxed&pscheme=light",
    steps: [
      `new Promise((resolve, reject) => {
        const deadline = Date.now() + 8000;
        let lastClick = 0;
        const tick = () => {
          if (document.querySelector('.project-tree button.staff-row.is-active')) return resolve(true);
          if (Date.now() > deadline) return reject(new Error('staff-row did not become active'));
          const btn = document.querySelector('.project-tree button.staff-row');
          if (btn && Date.now() - lastClick >= 500) {
            lastClick = Date.now();
            btn.click();
          }
          setTimeout(tick, 100);
        };
        tick();
      })`,
    ],
  },
  {
    // A parent conversation that delegated two tasks (one done, one running).
    name: "delegate",
    q: "pstyle=relaxed&pscheme=light",
    steps: [startsWithText(".project-tree button.session-row__select", "测试改成 vitest")],
  },
  {
    // Roundtable run in its rebuttal round.
    name: "council",
    q: "pstyle=relaxed&pscheme=light",
    steps: [
      clickText(".project-tree button", "圆桌", "Roundtable"),
      clickText(".center-workspace *", "存档 v3 迁移方案怎么定"),
    ],
  },
];

function findEdge() {
  const cands = [
    process.env.EDGE_PATH,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ].filter(Boolean);
  const hit = cands.find((p) => existsSync(p));
  if (!hit) throw new Error("msedge.exe not found; set EDGE_PATH");
  return hit;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One Edge per shot with its own profile: the scene's seeded state (staff,
 * layout, appearance) starts identical every time. */
async function shoot(shot) {
  const profile = mkdtempSync(join(tmpdir(), "mshoot-"));
  // Edge sometimes ignores --disable-translate and paints its translate
  // bubble into the capture; the profile pref turns it off for good.
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ translate: { enabled: false }, intl: { accept_languages: "zh-CN,zh,en-US,en" } }));
  const port = 9333 + Math.floor(Math.random() * 400);
  const edge = spawn(findEdge(), [
    // Old headless: the new one paints Edge's translate bubble into captures.
    "--headless=old",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--hide-scrollbars",
    "--disable-translate",
    "--disable-features=Translate,TranslateUI,msEdgeTranslate",
    "--lang=zh-CN",
    "--accept-lang=zh-CN,zh,en-US,en",
    `--window-size=${W},${H}`,
    "about:blank",
  ], { stdio: "ignore" });

  try {
    let wsUrl;
    for (let i = 0; i < 50 && !wsUrl; i++) {
      await sleep(200);
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl;
      } catch {}
    }
    if (!wsUrl) throw new Error("Edge did not expose a page target");

    const ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && pending.has(msg.id)) {
        const { r, j } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? j(new Error(msg.error.message)) : r(msg.result);
      }
    };
    const send = (method, params = {}) => new Promise((r, j) => {
      const id = ++seq;
      pending.set(id, { r, j });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const res = await send("Runtime.evaluate", { expression, awaitPromise: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? "eval failed");
      return res.result?.value;
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await send("Page.navigate", { url: `${BASE}?scene=ref&${shot.q}` });
    await sleep(4000);
    for (const step of shot.steps ?? []) {
      await evaluate(step);
      await sleep(900);
    }
    await evaluate("document.fonts.ready.then(() => 1)");
    await sleep(400);
    const { data } = await send("Page.captureScreenshot", { format: "webp", quality: 90, captureBeyondViewport: false });
    const file = join(outDir, `${shot.name}.webp`);
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log("shot", file);
    ws.close();
  } finally {
    // edge.kill() ends only the launcher; the browser it hands off to and
    // that browser's renderers outlive it (a full run left ~1000
    // msedge.exe behind). Every one of them names this shot's profile dir.
    edge.kill();
    const tag = basename(profile);
    spawnSync("powershell", ["-NoProfile", "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${tag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    ], { stdio: "ignore" });
    await sleep(600);
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  for (const shot of SHOTS) {
    if (only && !only.includes(shot.name)) continue;
    await shoot(shot);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
