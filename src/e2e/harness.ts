/**
 * In-page control channel for the durability scenarios
 * (`scripts/verify-durability-e2e.mjs`).
 *
 * The scenario driver cannot attach a debugger to WebView2 (recent runtimes
 * ignore `--remote-debugging-port`), so the page itself polls a local control
 * server for commands and posts results back. Everything a command does goes
 * through the real UI or the real IPC: `send` prefills the composer and clicks
 * its send button, `reload` navigates, `detach` / `mergeBack` call the same
 * functions the tear-off drag uses.
 *
 * Opt-in only: `src/main.tsx` imports this module when the build defines
 * `VITE_MARIONETTE_E2E=1`. A production build leaves the branch dead, so the
 * module is not part of the bundle.
 *
 * Protocol (HTTP long-poll, no WebSocket dependency):
 *   POST /hello              { client, bootId, href }
 *   GET  /next?client=&n=    -> { id, op, args } | { id: null } after 25s
 *   POST /result             { client, id, ok, result }
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { listProjects, listSessions } from "../lib/api";
import {
  openDetachedSessionWindow,
  readDetachedSessionId,
  requestMergeBack,
} from "../lib/detachedWindow";
import { SPEC_ACTION_EVENT } from "../lib/specSchema";
import type { Session } from "../lib/types";
import { saveUiRestore } from "../lib/uiRestore";

type E2EWindow = Window & { __e2eMarker?: string };

const BASE: string | undefined = import.meta.env.VITE_MARIONETTE_E2E_URL;
const detachedSessionId = readDetachedSessionId();
const client = detachedSessionId ? `detached:${detachedSessionId}` : "main";
/** New for every page load: how the driver tells a reload from a reconnect. */
const bootId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function post(pathname: string, body: unknown): Promise<void> {
  await fetch(`${BASE}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
}

async function waitFor<T>(probe: () => T | null | undefined, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(100);
  }
}

async function currentProjectId(): Promise<string> {
  const projects = await listProjects();
  const project = projects[0];
  if (!project) throw new Error("no project in this profile");
  return project.id;
}

async function findSession(sessionId: string): Promise<Session> {
  const session = (await listSessions(await currentProjectId())).find((s) => s.id === sessionId);
  if (!session) throw new Error(`session not found: ${sessionId}`);
  return session;
}

const composerArea = () =>
  document.querySelector<HTMLElement>('[aria-label="Prompt composer"]');
const sendButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button.send-button")).map(
    (button) => `${button.className} | ${button.title} | ${button.getAttribute("aria-label")}`,
  );

/** Prefill through the same event spec-card buttons use, then click Send. */
async function sendFromComposer(text: string): Promise<boolean> {
  window.dispatchEvent(new CustomEvent<string>(SPEC_ACTION_EVENT, { detail: text }));
  const button = await waitFor<HTMLButtonElement>(
    () => document.querySelector<HTMLButtonElement>("button.send-button--send.is-ready"),
    5000,
  );
  if (!button) {
    const area = composerArea();
    const hasVal = area instanceof HTMLTextAreaElement ? Boolean(area.value) : Boolean(area?.textContent);
    throw new Error(
      `composer never became ready to send (textarea=${hasVal ? "has text" : area ? "empty" : "absent"}; buttons: ${sendButtons().join(" ; ") || "none"})`,
    );
  }
  button.click();
  return true;
}

const countOccurrences = (haystack: string, needle: string): number =>
  needle ? haystack.split(needle).length - 1 : 0;

/**
 * Every `acp-event` this page was handed, counted the moment it arrives — the
 * same delivery the app's own listener gets. While the page is suspended the
 * counter cannot move, so the difference across a suspend says exactly what
 * the webview did with the events emitted in the meantime: queue them (the
 * counter jumps on resume) or drop them (it stays flat, and only a replay
 * brings them back).
 */
const live = { total: 0, bySession: new Map<string, { count: number; maxSeq: number }>() };
let unlistenLive: UnlistenFn | null = null;
void listen<unknown>("acp-event", (event) => {
  const payload = event.payload as { sessionId?: string; seq?: number } | null;
  live.total += 1;
  const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : "(none)";
  const entry = live.bySession.get(sessionId) ?? { count: 0, maxSeq: 0 };
  entry.count += 1;
  if (typeof payload?.seq === "number" && payload.seq > entry.maxSeq) entry.maxSeq = payload.seq;
  live.bySession.set(sessionId, entry);
})
  .then((unlisten) => {
    unlistenLive = unlisten;
  })
  .catch(() => undefined);

type Op = (args: Record<string, unknown>) => unknown | Promise<unknown>;

const OPS: Record<string, Op> = {
  ping: () => ({
    client,
    bootId,
    visibility: document.visibilityState,
    marker: (window as E2EWindow).__e2eMarker ?? null,
  }),
  liveStats: ({ sessionId }) => ({
    total: live.total,
    listening: unlistenLive !== null,
    session:
      typeof sessionId === "string"
        ? live.bySession.get(sessionId) ?? { count: 0, maxSeq: 0 }
        : null,
  }),
  mark: ({ value }) => {
    (window as E2EWindow).__e2eMarker = String(value);
    return String(value);
  },
  send: async ({ text }) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("send: text is required");
    return sendFromComposer(text);
  },
  reload: () => {
    // Answer first; the navigation itself happens on the next tick.
    setTimeout(() => window.location.reload(), 100);
    return "reloading";
  },
  /**
   * Leave the app entirely: the window shows a page with no app on it, so
   * nothing listens to `acp-event` until the driver sends that page back.
   */
  park: () => {
    setTimeout(() => {
      window.location.href = "/e2e-parked.html";
    }, 100);
    return "parking";
  },
  /** Open a dialog the way a relaunch would: restore snapshot, then reload. */
  open: ({ sessionId, projectId }) => {
    if (typeof sessionId !== "string" || typeof projectId !== "string") {
      throw new Error("open: sessionId and projectId are required");
    }
    saveUiRestore({ sessionId, projectId, openSessionIds: [sessionId] });
    setTimeout(() => window.location.reload(), 100);
    return "reloading";
  },
  dom: () => {
    const area = composerArea();
    const composerValue =
      area instanceof HTMLTextAreaElement ? area.value : (area?.textContent ?? null);
    return {
      href: window.location.href,
      textarea: Boolean(area),
      composerValue,
      sendButtons: sendButtons(),
      bodyHead: document.body.innerText.slice(0, 1200),
    };
  },
  bodyHas: ({ text }) => {
    const body = document.body.innerText;
    return typeof text === "string" ? countOccurrences(body, text) : 0;
  },
  sessions: async () => {
    const sessions = await listSessions(await currentProjectId());
    return sessions.map((session) => ({
      id: session.id,
      agentId: session.agentId,
      status: session.status,
      label: session.label,
    }));
  },
  detach: async ({ sessionId }) => {
    if (typeof sessionId !== "string") throw new Error("detach: sessionId is required");
    return openDetachedSessionWindow(await findSession(sessionId));
  },
  mergeBack: async ({ sessionId }) => {
    if (typeof sessionId !== "string") throw new Error("mergeBack: sessionId is required");
    await requestMergeBack(sessionId);
    return true;
  },
  invoke: ({ cmd, args }) => {
    if (typeof cmd !== "string" || !/^[a-z_]+$/.test(cmd)) {
      throw new Error("invoke: cmd must be a command name");
    }
    return invoke(cmd, (args ?? {}) as Record<string, unknown>);
  },
};

let nextId = 0;

async function poll(): Promise<{ id: number; op: string; args: Record<string, unknown> } | null> {
  const response = await fetch(
    `${BASE}/next?client=${encodeURIComponent(client)}&n=${nextId}`,
    { cache: "no-store" },
  );
  if (!response.ok) throw new Error(`control server answered ${response.status}`);
  const command = (await response.json()) as { id: number | null; op?: string; args?: unknown } | null;
  if (!command || typeof command.id !== "number") return null;
  if (command.id !== nextId) nextId = command.id;
  nextId += 1;
  return { id: command.id, op: command.op ?? "", args: (command.args ?? {}) as Record<string, unknown> };
}

async function run(command: { id: number; op: string; args: Record<string, unknown> }): Promise<void> {
  let ok = true;
  let result: unknown = null;
  try {
    const op = OPS[command.op];
    if (!op) throw new Error(`unknown op: ${command.op}`);
    result = await op(command.args);
  } catch (error) {
    ok = false;
    result = error instanceof Error ? error.message : String(error);
  }
  try {
    await post("/result", { client, id: command.id, ok, result });
  } catch {
    /* the driver is gone; nothing to report to */
  }
}

async function main(): Promise<void> {
  if (!BASE) return;
  // A suspend (minimize → TrySuspend) freezes this loop mid-request; the fetch
  // rejects on resume and the loop simply reconnects.
  for (;;) {
    try {
      await post("/hello", { client, bootId, href: window.location.href });
      for (;;) {
        const command = await poll();
        if (!command) continue;
        await run(command);
      }
    } catch {
      await sleep(1000);
    }
  }
}

void main();
