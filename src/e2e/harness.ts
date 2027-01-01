/**
 * In-page control channel for the end-to-end scenarios
 * (`scripts/verify-durability-e2e.mjs`, with `--feel` for the stream bench).
 *
 * The scenario driver cannot attach a debugger to WebView2 (recent runtimes
 * ignore `--remote-debugging-port`), so the page itself polls a local control
 * server for commands and posts results back. Everything a command does goes
 * through the real UI or the real IPC: `send` prefills the composer and clicks
 * its send button, `reload` navigates, `detach` / `mergeBack` call the same
 * functions the tear-off drag uses. The `frames*` commands sample what the
 * page painted, frame by frame, while a reply streamed.
 *
 * Opt-in only: `src/main.tsx` imports this module when the build defines
 * `VITE_MARIONETTE_E2E=1`. A production build leaves the branch dead, so the
 * module is not part of the bundle.
 *
 * Protocol (HTTP long-poll, no WebSocket dependency):
 *   POST /hello              { client, bootId, href }
 *   GET  /next?client=&bootId=&n=    -> { id, op, args } | { id: null } after 25s
 *   POST /result             { client, id, ok, result }
 */
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { listProjects, listSessions } from "../lib/api";
import {
  openDetachedSessionWindow,
  readDetachedSessionId,
  requestMergeBack,
} from "../lib/detachedWindow";
import { SPEC_ACTION_EVENT } from "../lib/specSchema";
import { readStoredDraft } from "../lib/promptDraft";
import { SEEN_IMAGE_DRAG_TYPE, encodeSeenImageDrag } from "../lib/seenImageDrag";
import { getSessionUpdate, getSessionUpdateKind } from "../lib/acpTranscript";
import type { Session } from "../lib/types";
import { loadUiRestore, saveUiRestore } from "../lib/uiRestore";
import { migrateFromFlat, serialize, splitPane } from "../lib/splitWorkspace";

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
  document.querySelector<HTMLElement>('.composer__editor[role="textbox"][contenteditable="true"]');
const sendButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button.send-button")).map(
    (button) => `${button.className} | ${button.title} | ${button.getAttribute("aria-label")}`,
  );

/** Prefill through the same event spec-card buttons use, then hand back the enabled Send button. */
async function readySendButton(text: string, immediate = false): Promise<HTMLButtonElement> {
  window.dispatchEvent(new CustomEvent<string>(SPEC_ACTION_EVENT, { detail: text }));
  const ready = () => {
    // A draft restored on reload can already have an enabled Send button.
    // Wait for this prompt to reach its own editor before clicking.
    const area = composerArea();
    if (!area || area.textContent !== text) return null;
    return area.closest(".composer")?.querySelector<HTMLButtonElement>("button.send-button--send.is-ready") ?? null;
  };
  // S45 clicks on the first available paint. A 100 ms polling interval
  // masks a first send that beats all Agent handshake events to disk.
  const button = immediate ? await new Promise<HTMLButtonElement | null>(resolve => {
    const observer = new MutationObserver(check);
    const timeout = window.setTimeout(() => { observer.disconnect(); resolve(null); }, 5000);
    function check() {
      const button = ready();
      if (!button) return;
      observer.disconnect();
      window.clearTimeout(timeout);
      resolve(button);
    }
    observer.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
    check();
  }) : await waitFor<HTMLButtonElement>(ready, 5000);
  if (!button) {
    const area = composerArea();
    const hasVal = area instanceof HTMLTextAreaElement ? Boolean(area.value) : Boolean(area?.textContent);
    throw new Error(
      `composer never became ready to send (textarea=${hasVal ? "has text" : area ? "empty" : "absent"}; buttons: ${sendButtons().join(" ; ") || "none"})`,
    );
  }
  return button;
}

/** Prefill through the same event spec-card buttons use, then click Send. */
async function sendFromComposer(text: string, immediate = false): Promise<boolean> {
  (await readySendButton(text, immediate)).click();
  return true;
}

const countOccurrences = (haystack: string, needle: string): number =>
  needle ? haystack.split(needle).length - 1 : 0;

// ── stream feel probes ──────────────────────────────────────────────────────
//
// What the screen showed, frame by frame, while a reply streamed. A rAF
// callback runs before its frame's style and layout, so each sample is the
// layout that frame is about to paint. Reading it forces that layout early and
// the frame then reuses it: no extra layout pass, only the reads themselves.

/** One frame's layout, read just before that frame is painted. */
type FrameSample = {
  at: number;
  /** Transcript left below the viewport, px; -1 when there is no transcript. */
  bottom: number;
  scrollTop: number;
  /** Reply text on screen: every mounted Reply card, added up. */
  replyLen: number;
  /** Top edge of the anchored row; NaN once that row is no longer mounted. */
  anchorTop: number;
  /**
   * The newest row (the tail the stream is writing into) and the row above it,
   * in viewport px from the transcript's top edge. `tailGap` is the empty strip
   * between them; `tailKey` says which unit the numbers belong to.
   */
  tailKey: string;
  tailKind: string;
  tailTop: number;
  tailH: number;
  prevBottom: number;
  prevH: number;
  prevKind: string;
  /** Invisible room under the transcript (SessionView `holdSpare`), px. */
  spare: number;
};

/** The text the reader had at the viewport's top edge when the anchor was taken. */
type EdgeMark = { key: string; node: Text; offset: number; top: number };

type FrameRun = {
  raf: number;
  startedAt: number;
  list: HTMLElement | null;
  samples: FrameSample[];
  /**
   * Bottom distance read after the app's own resize callbacks have run — the
   * layout the frame then paints. A rAF sample runs before them, so it shows
   * the transcript end as the app left it before pinning.
   */
  laid: { at: number; bottom: number }[];
  resizeObserver: ResizeObserver | null;
  rowsObserver: MutationObserver | null;
  resizeErrors: number;
  ticks: number;
  /** When reply text chunks reached the page, for the arrival cadence. */
  arrivals: number[];
  /** Characters in those chunks: what the page was handed, mounted or not. */
  arrivedChars: number;
  longTasks: { at: number; ms: number }[];
  observer: PerformanceObserver | null;
  frameObserver: PerformanceObserver | null;
  blockingFrames: PerformanceEntry[];
  visibility: Set<string>;
  anchor: { row: HTMLElement; key: string | null; top: number } | null;
  anchorAt: number;
  anchorScrollTop: number;
  edge: EdgeMark | null;
  edgeJumps: number[];
  edgeUnresolved: number;
  /** The single attached summary must track simultaneous workers without adding a second strip. */
  workers: { dockMaxRows: number; summaries: number; running: number; cardHeights: Set<number> };
};
let frameRun: FrameRun | null = null;
function recordResizeError(event: ErrorEvent) {
  if (frameRun && event.message?.startsWith("ResizeObserver loop")) frameRun.resizeErrors++;
}

const dockRowCount = () => document.querySelectorAll(".worker-dock__row").length;

function trackWorkers(run: FrameRun): void {
  run.workers.dockMaxRows = Math.max(run.workers.dockMaxRows, dockRowCount());
  const summaries = document.querySelectorAll<HTMLElement>('.composer-slot__input .crew__trigger[data-state="running"]');
  run.workers.summaries = Math.max(run.workers.summaries, summaries.length);
  if (summaries.length) {
    const count = Number(summaries[0]?.textContent?.match(/\d+/)?.[0] ?? 0);
    run.workers.running = Math.max(run.workers.running, count);
  }
  for (const card of document.querySelectorAll<HTMLElement>(".event-card.is-tool-working-block")) {
    run.workers.cardHeights.add(card.offsetHeight);
  }
}

const transcriptList = () => document.querySelector<HTMLElement>(".event-list");

/** One write to the transcript's `scrollTop` by app code (see the `scrollTap` op). */
type ScrollTap = { at: number; from: number; to: number; where: string[] };
let scrollTap: { restore: () => void; entries: ScrollTap[] } | null = null;

let replyCardsOf: HTMLElement | null = null;
let replyCards: HTMLCollectionOf<Element> | null = null;
function replyLength(list: HTMLElement | null): number {
  if (!list) return -1;
  // The collection is live: taken once per transcript, it follows the DOM.
  if (list !== replyCardsOf || !replyCards) {
    replyCardsOf = list;
    replyCards = list.getElementsByClassName("event-card--assistant_message");
  }
  let total = 0;
  for (let index = 0; index < replyCards.length; index += 1) {
    const body = (replyCards[index] as HTMLElement).querySelector(".md-body");
    if (body) total += body.textContent?.length ?? 0;
  }
  return total;
}

const EDGE_BLOCK = "p, li, h1, h2, h3, h4, h5, h6, pre, td, th, dt, dd";

/**
 * Where the newest row (the tail the stream writes into) and the row above it
 * sit right now, in px from the transcript's own top edge. The tail's top edge
 * is what the eye reads as "the card moving" while text streams into it.
 */
function tailLayout(list: HTMLElement | null): {
  tailKey: string;
  tailKind: string;
  tailTop: number;
  tailH: number;
  prevBottom: number;
  prevH: number;
  prevKind: string;
  spare: number;
} {
  const blank = {
    tailKey: "",
    tailKind: "",
    tailTop: NaN,
    tailH: -1,
    prevBottom: NaN,
    prevH: -1,
    prevKind: "",
    spare: -1,
  };
  if (!list) return blank;
  const top = list.getBoundingClientRect().top;
  const units = list.querySelectorAll<HTMLElement>("[data-unit-key]");
  const last = units.length > 0 ? units[units.length - 1]! : null;
  const prev = units.length > 1 ? units[units.length - 2]! : null;
  const kindOf = (node: HTMLElement | null) => {
    if (!node) return "";
    if (node.querySelector(".event-card--assistant_message")) return "reply";
    if (node.querySelector(".activity-group")) return "activity";
    return "other";
  };
  const spare = list.querySelector<HTMLElement>(".event-list__spare");
  const lastRect = last?.getBoundingClientRect();
  const prevRect = prev?.getBoundingClientRect();
  return {
    tailKey: last?.dataset.unitKey ?? "",
    tailKind: kindOf(last),
    tailTop: lastRect ? lastRect.top - top : NaN,
    tailH: lastRect ? lastRect.height : -1,
    prevBottom: prevRect ? prevRect.bottom - top : NaN,
    prevH: prevRect ? prevRect.height : -1,
    prevKind: kindOf(prev),
    spare: spare ? spare.offsetHeight : -1,
  };
}

/** The text position under a point, whatever the DOM shape around it. */
function caretAt(x: number, y: number): { node: Text; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    if (!position) return null;
    node = position.offsetNode;
    offset = position.offset;
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    if (!range) return null;
    node = range.startContainer;
    offset = range.startOffset;
  } else {
    return null;
  }
  if (node.nodeType === Node.TEXT_NODE) return { node: node as Text, offset };
  // An element rather than a character: its first text, in document order.
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  return first ? { node: first as Text, offset: 0 } : null;
}

/** Up to `max` characters from (node, offset) on, inside the block they belong to. */
function textKeyAt(node: Text, offset: number, max = 24): string {
  const block = node.parentElement?.closest(EDGE_BLOCK) ?? node.parentElement;
  if (!block) return node.data.slice(offset, offset + max);
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  let text = "";
  let current: Node | null = node;
  let skip = offset;
  while (current && text.length < max) {
    text += (current as Text).data.slice(skip);
    skip = 0;
    current = walker.nextNode();
  }
  return text.slice(0, max);
}

/** Top of the line the character at (node, offset) is on. */
function topOfPosition(node: Text, offset: number): number | null {
  const range = document.createRange();
  const start = Math.min(offset, node.data.length);
  range.setStart(node, start);
  range.setEnd(node, Math.min(node.data.length, start + 1));
  const rects = range.getClientRects();
  if (rects.length > 0) return rects[0]!.top;
  return node.parentElement?.getBoundingClientRect().top ?? null;
}

/**
 * Where the text a mark was taken on starts now. The mark's own node is
 * usually still there; when a re-render replaced it, the text it held is
 * looked up again, most specific first.
 */
function findTextPosition(list: HTMLElement, mark: EdgeMark): { node: Text; offset: number } | null {
  if (mark.node.isConnected) return { node: mark.node, offset: mark.offset };
  const heads = [...new Set([mark.node.data.slice(mark.offset), mark.key.slice(0, 6), mark.key.slice(0, 3)])]
    .filter((head) => head.trim().length >= 2);
  for (const head of heads) {
    const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node as Text).data.indexOf(head);
      if (at >= 0) return { node: node as Text, offset: at };
    }
  }
  return null;
}

/** The text at the transcript viewport's top edge, and where its line sits. */
function edgeMark(list: HTMLElement): EdgeMark | null {
  const rect = list.getBoundingClientRect();
  const x = rect.left + Math.min(160, rect.width / 2);
  for (const dy of [14, 28, 44, 64]) {
    const caret = caretAt(x, rect.top + dy);
    if (!caret) continue;
    const key = textKeyAt(caret.node, caret.offset);
    const top = key.trim().length >= 4 ? topOfPosition(caret.node, caret.offset) : null;
    if (top != null) return { key, node: caret.node, offset: caret.offset, top };
  }
  return null;
}

/** Frame by frame: has the text at the top edge moved since it was marked? */
function trackEdge(run: FrameRun): void {
  const previous = run.edge;
  if (!run.list || !previous) return;
  const mark = edgeMark(run.list);
  if (!mark || mark.key === previous.key) return;
  const where = findTextPosition(run.list, previous);
  const top = where ? topOfPosition(where.node, where.offset) : null;
  if (top == null) run.edgeUnresolved += 1;
  else {
    const jump = top - previous.top;
    if (Math.abs(jump) >= 1) run.edgeJumps.push(Math.round(jump * 10) / 10);
  }
  run.edge = mark;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const quantile = (sorted: number[], q: number): number | null =>
  sorted.length === 0 ? null : round1(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!);

type LongTask = { at: number; ms: number };

function frameStats(samples: FrameSample[], longTasks: LongTask[], from: number, to: number) {
  const deltas: number[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const before = samples[index - 1]!.at;
    const after = samples[index]!.at;
    if (before >= from && after <= to) deltas.push(after - before);
  }
  const sorted = [...deltas].sort((a, b) => a - b);
  const vsync = quantile(sorted, 0.5) ?? 0;
  const tasks = longTasks.filter((task) => task.at >= from && task.at <= to);
  const durationMs = to - from;
  return {
    frames: deltas.length,
    durationMs: Math.round(durationMs),
    /** The display's frame interval on this machine: the median frame. */
    vsync,
    fps: durationMs > 0 ? round1((deltas.length * 1000) / durationMs) : null,
    p95: quantile(sorted, 0.95),
    p99: quantile(sorted, 0.99),
    max: sorted.length > 0 ? round1(sorted[sorted.length - 1]!) : null,
    /** Frames that dropped at least one vsync. */
    missed: deltas.filter((delta) => delta > vsync * 1.5 + 2).length,
    over100: deltas.filter((delta) => delta > 100).length,
    longTasks: tasks.length,
    longTaskMs: round1(tasks.reduce((sum, task) => sum + task.ms, 0)),
    longTaskMaxMs: tasks.length > 0 ? round1(Math.max(...tasks.map((task) => task.ms))) : null,
  };
}

/** How often the text on screen actually changed, and in what sized steps. */
function textStats(samples: FrameSample[], startedAt: number, from: number, to: number) {
  const gaps: number[] = [];
  const steps: number[] = [];
  let lastAt = -1;
  let lastLen = -1;
  for (const sample of samples) {
    if (sample.at < from || sample.at > to || sample.replyLen < 0) continue;
    if (lastLen >= 0 && sample.replyLen > lastLen) {
      steps.push(sample.replyLen - lastLen);
      if (lastAt >= 0) gaps.push(sample.at - lastAt);
      lastAt = sample.at;
    }
    lastLen = sample.replyLen;
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const sortedSteps = [...steps].sort((a, b) => a - b);
  const spanMs = lastAt - from;
  return {
    firstMs: Math.round(from - startedAt),
    endChars: lastLen,
    updates: steps.length,
    hz: spanMs > 0 && steps.length > 1 ? round1(((steps.length - 1) * 1000) / spanMs) : null,
    gapP50: quantile(sortedGaps, 0.5),
    gapP95: quantile(sortedGaps, 0.95),
    gapMax: sortedGaps.length > 0 ? round1(sortedGaps[sortedGaps.length - 1]!) : null,
    stepP50: quantile(sortedSteps, 0.5),
    stepMax: sortedSteps.length > 0 ? sortedSteps[sortedSteps.length - 1]! : null,
  };
}

/**
 * Frames the transcript end was left below the viewport. `rows` is whichever
 * read is the painted one for this run.
 */
function bottomStats(rows: ReadonlyArray<{ at: number; bottom: number }>, from: number, to: number) {
  let lagFrames = 0;
  let lagMax = 0;
  let end = 0;
  for (const row of rows) {
    if (row.at < from || row.at > to || row.bottom < 0) continue;
    if (row.bottom > 2) {
      lagFrames += 1;
      lagMax = Math.max(lagMax, row.bottom);
    }
    end = row.bottom;
  }
  return { lagFrames, lagMaxPx: round1(lagMax), endPx: round1(Math.max(0, end)) };
}

/** Gaps between consecutive arrivals: the cadence the page was handed. */
function cadenceStats(times: number[], from: number, to: number) {
  const gaps: number[] = [];
  let last = -1;
  for (const time of times) {
    if (time < from || time > to) continue;
    if (last >= 0) gaps.push(time - last);
    last = time;
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    count: gaps.length + (last >= 0 ? 1 : 0),
    gapP50: quantile(sorted, 0.5),
    gapP95: quantile(sorted, 0.95),
    gapMax: sorted.length > 0 ? round1(sorted[sorted.length - 1]!) : null,
  };
}

/** After the reader scrolled away from the end: what moved under them. */
function anchorStats(run: FrameRun, samples: FrameSample[]) {
  const anchor = run.anchor;
  let rowDrift = 0;
  let rowLost = 0;
  let scrollDrift = 0;
  let checked = 0;
  for (const sample of samples) {
    if (sample.at < run.anchorAt) continue;
    checked += 1;
    if (Number.isNaN(sample.anchorTop)) {
      if (anchor) rowLost += 1;
    } else if (anchor) {
      rowDrift = Math.max(rowDrift, Math.abs(sample.anchorTop - anchor.top));
    }
    if (sample.scrollTop >= 0) scrollDrift = Math.max(scrollDrift, Math.abs(sample.scrollTop - run.anchorScrollTop));
  }
  return {
    checkedFrames: checked,
    row: anchor?.key ?? null,
    rowDriftPx: round1(rowDrift),
    rowLostFrames: rowLost,
    scrollDriftPx: round1(scrollDrift),
    edgeKey: run.edge?.key ?? null,
    jumps: run.edgeJumps.length,
    jumpPxMax: round1(run.edgeJumps.reduce((most, jump) => Math.max(most, Math.abs(jump)), 0)),
    jumpsUnresolved: run.edgeUnresolved,
  };
}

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
  const payload = event.payload as { sessionId?: string; seq?: number; data?: unknown } | null;
  live.total += 1;
  const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : "(none)";
  const entry = live.bySession.get(sessionId) ?? { count: 0, maxSeq: 0 };
  entry.count += 1;
  if (typeof payload?.seq === "number" && payload.seq > entry.maxSeq) entry.maxSeq = payload.seq;
  live.bySession.set(sessionId, entry);
  // While a frame run is open, note when reply text reached the page: the
  // on-screen cadence is judged against this one.
  const run = frameRun;
  if (run) {
    const update = getSessionUpdate(payload?.data);
    if (update && getSessionUpdateKind(update) === "agent_message_chunk") {
      run.arrivals.push(performance.now());
      const text = (update.content as { text?: unknown } | undefined)?.text;
      if (typeof text === "string") run.arrivedChars += text.length;
    }
  }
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
  enqueue: async ({ text }) => {
    const primary = await readySendButton(String(text));
    primary.closest(".composer")?.querySelector<HTMLButtonElement>("button.send-button--options")?.click();
    const row = await waitFor(() =>
      Array.from(document.querySelectorAll<HTMLButtonElement>(".composer-menu--send .composer-menu__queue-row")).pop(), 2000);
    if (!row || row.disabled) throw Error("cannot enqueue");
    row.click();
    if (!await waitFor(() => document.querySelector(".queued-strip__row"), 3000)) throw Error("not queued");
    return true;
  },
  schedule: async ({ text, atMs }) => {
    if (typeof text !== "string" || typeof atMs !== "number") throw new Error("invalid schedule");
    const primary = await readySendButton(text);
    primary.closest(".composer")?.querySelector<HTMLButtonElement>("button.send-button--options")?.click();
    const field = await waitFor(() => document.querySelector<HTMLInputElement>(".composer-menu__schedule input"), 3000);
    if (!field) throw new Error("missing date field");
    const date = new Date(atMs);
    const value = new Date(atMs - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(50);
    const schedule = field.parentElement?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    if (!schedule || Date.parse(field.value) !== Date.parse(value)) throw new Error("invalid scheduled date " + field.value);
    schedule.click();
    if (!await waitFor(() => document.querySelector(".queued-strip"), 5000)) throw new Error("no scheduled card");
    return true;
  },
  send: async ({ text, immediate }) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("send: text is required");
    return sendFromComposer(text, immediate === true);
  },
  /** `send`, and how many frames passed before the You card was in the DOM. */
  sendTimed: async ({ text }) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("sendTimed: text is required");
    const list = transcriptList();
    // Virtual rows can leave the DOM in the same commit as a new user card.
    const userCards = () => Array.from((list ?? document).getElementsByClassName("event-card--user_message"));
    const button = await readySendButton(text);
    const before = new Set(userCards());
    const clickedAt = performance.now();
    const card = await new Promise<{ frames: number; ms: number } | null>((resolve) => {
      let frames = 0;
      const tick = () => {
        frames += 1;
        if (userCards().some(card => !before.has(card) && card.textContent?.includes(text.slice(0, 12)))) {
          resolve({ frames, ms: Math.round(performance.now() - clickedAt) });
          return;
        }
        if (performance.now() - clickedAt > 5000) {
          resolve(null);
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      button.click();
    });
    return { card };
  },
  /** Begin sampling the frame the page is about to paint (see `framesStop`). */
  framesStart: ({ trace }) => {
    if (frameRun) throw new Error("frames: a run is already in progress");
    const run: FrameRun = {
      raf: 0,
      startedAt: performance.now(),
      list: transcriptList(),
      samples: [],
      laid: [],
      resizeObserver: null,
      rowsObserver: null,
      resizeErrors: 0,
      ticks: 0,
      arrivals: [],
      arrivedChars: 0,
      longTasks: [],
      observer: null,
      frameObserver: null,
      blockingFrames: [],
      visibility: new Set<string>(),
      anchor: null,
      anchorAt: -1,
      anchorScrollTop: -1,
      edge: null,
      edgeJumps: [],
      edgeUnresolved: 0,
      workers: { dockMaxRows: 0, summaries: 0, running: 0, cardHeights: new Set() },
    };
    // Keep script attribution only for opt-in traces. A slow frame can be
    // caused by one task, by layout, or by several smaller callbacks.
    if (trace && PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
      run.frameObserver = new PerformanceObserver(entries => {
        for (const entry of entries.getEntries()) {
          if (run.blockingFrames.length < 80) run.blockingFrames.push(entry);
        }
      });
      run.frameObserver.observe({ type: "long-animation-frame" });
    }
    // Blocks over 50ms: the stalls a frame-by-frame view cannot tell apart.
    try {
      if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        run.observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) run.longTasks.push({ at: entry.startTime, ms: entry.duration });
        });
        run.observer.observe({ type: "longtask" });
      }
    } catch {
      /* no longtask entries on this runtime: the frame deltas still tell the story */
    }
    frameRun = run;
    window.addEventListener("error", recordResizeError);
    // The transcript's last row is the one that grows. Resize callbacks run
    // after layout and before paint, and observers are notified in the order
    // they were created — so this one is re-created whenever the app rebuilds
    // its own (every time a row is added) to stay the younger one, and read
    // the end where the frame then paints it.
    const onLaid = () => {
      if (frameRun !== run || !run.list) return;
      const { list } = run;
      run.laid.push({ at: performance.now(), bottom: list.scrollHeight - list.scrollTop - list.clientHeight });
    };
    if (run.list && typeof ResizeObserver !== "undefined") {
      const list = run.list;
      // A virtual jump may swap rows without changing their count. Detach
      // before the browser reports the old row's disappearance at size zero.
      const watchTail = () => {
        let row = list.lastElementChild;
        while (row && !row.hasAttribute("data-unit-key")) row = row.previousElementSibling;
        run.resizeObserver?.disconnect();
        run.resizeObserver = new ResizeObserver(onLaid);
        if (row) run.resizeObserver.observe(row);
      };
      watchTail();
      run.rowsObserver = new MutationObserver(watchTail);
      run.rowsObserver.observe(list, { childList: true });
    }
    const tick = (at: number) => {
      if (frameRun !== run) return;
      run.visibility.add(document.visibilityState);
      const { list } = run;
      run.ticks += 1;
      run.samples.push({
        at,
        bottom: list ? list.scrollHeight - list.scrollTop - list.clientHeight : -1,
        scrollTop: list ? list.scrollTop : -1,
        replyLen: replyLength(list),
        anchorTop: run.anchor?.row.isConnected ? run.anchor.row.getBoundingClientRect().top : NaN,
        ...tailLayout(list),
      });
      if (run.edge) trackEdge(run);
      trackWorkers(run);
      run.raf = requestAnimationFrame(tick);
    };
    run.raf = requestAnimationFrame(tick);
    return { started: true, transcript: Boolean(run.list) };
  },
  /**
   * The reader has scrolled away from the end: from here on, the row at the
   * viewport's top edge and the text on that edge are what must not move.
   */
  framesAnchor: () => {
    const run = frameRun;
    if (!run) throw new Error("frames: no run in progress");
    const list = run.list;
    if (!list) throw new Error("frames: no transcript on screen");
    const top = list.getBoundingClientRect().top;
    let row: HTMLElement | null = null;
    for (const candidate of list.querySelectorAll<HTMLElement>("[data-unit-key]")) {
      if (candidate.getBoundingClientRect().bottom > top + 1) {
        row = candidate;
        break;
      }
    }
    run.anchor = row
      ? { row, key: row.getAttribute("data-unit-key"), top: row.getBoundingClientRect().top }
      : null;
    run.anchorAt = performance.now();
    run.anchorScrollTop = list.scrollTop;
    run.edge = edgeMark(list);
    return {
      row: run.anchor?.key ?? null,
      edgeKey: run.edge?.key ?? null,
      scrollTop: list.scrollTop,
    };
  },
  /** `trace: true` adds the per-frame timeline of the run (see `framesStop`). */
  framesStop: ({ trace }) => {
    const run = frameRun;
    if (!run) throw new Error("frames: no run in progress");
    frameRun = null;
    cancelAnimationFrame(run.raf);
    run.observer?.disconnect();
    run.frameObserver?.disconnect();
    run.rowsObserver?.disconnect();
    run.resizeObserver?.disconnect();
    window.removeEventListener("error", recordResizeError);
    const samples = run.samples;
    const end = samples.length > 0 ? samples[samples.length - 1]!.at : run.startedAt;
    // The streaming stretch: from the first Reply text on screen to the last
    // time it grew. Everything else (agent start, turn end) is `whole`.
    let textFrom = -1;
    let textTo = -1;
    let lastLen = -1;
    for (const sample of samples) {
      if (sample.replyLen < 0) continue;
      if (lastLen >= 0 && sample.replyLen > lastLen) {
        if (textFrom < 0) textFrom = sample.at;
        textTo = sample.at;
      }
      lastLen = sample.replyLen;
    }
    const from = textFrom >= 0 ? textFrom : run.startedAt;
    const to = textTo >= 0 ? textTo : end;
    // The end as painted, when the resize probe produced anything; otherwise
    // the pre-pin read, which overstates the lag.
    const painted = run.laid.length > 0 ? run.laid : samples;
    const relative = (time: number) => Math.round(time - run.startedAt);
    return {
      visibility: [...run.visibility],
      resizeErrors: run.resizeErrors,
      workers: {
        dockMaxRows: run.workers.dockMaxRows,
        summaries: run.workers.summaries,
        running: run.workers.running,
        summaryEnd: document.querySelectorAll('.composer-slot__input .crew__trigger[data-state="running"]').length,
        dockEndRows: dockRowCount(),
        cardHeights: [...run.workers.cardHeights],
      },
      stream:
        textFrom >= 0
          ? { ...frameStats(samples, run.longTasks, textFrom, textTo), ...textStats(samples, run.startedAt, textFrom, textTo) }
          : null,
      whole: frameStats(samples, run.longTasks, run.startedAt, end),
      bottom: { ...bottomStats(painted, from, to), read: run.laid.length > 0 ? "after-layout" : "before-layout" },
      bottomBeforePin: run.laid.length > 0 ? bottomStats(samples, from, to) : null,
      arrival: cadenceStats(run.arrivals, from, to),
      anchor: run.anchorAt < 0 ? null : anchorStats(run, samples),
      ...(trace
        ? {
            trace: {
              anchorAt: run.anchorAt < 0 ? null : relative(run.anchorAt),
              anchorScrollTop: run.anchorScrollTop,
              at: samples.map((sample) => relative(sample.at)),
              scrollTop: samples.map((sample) => Math.round(sample.scrollTop)),
              bottom: samples.map((sample) => Math.round(sample.bottom)),
              replyLen: samples.map((sample) => sample.replyLen),
              anchorTop: samples.map((sample) => Math.round(sample.anchorTop)),
              tailKey: samples.map((sample) => sample.tailKey),
              tailKind: samples.map((sample) => sample.tailKind),
              tailTop: samples.map((sample) => Math.round(sample.tailTop)),
              tailH: samples.map((sample) => Math.round(sample.tailH)),
              prevBottom: samples.map((sample) => Math.round(sample.prevBottom)),
              prevH: samples.map((sample) => Math.round(sample.prevH)),
              prevKind: samples.map((sample) => sample.prevKind),
              spare: samples.map((sample) => Math.round(sample.spare)),
              highlighted: document.querySelectorAll(".md-code .shiki").length,
              blockingFrames: run.blockingFrames.map(frame => ({ ...frame.toJSON(), at: relative(frame.startTime) })),
              laidAt: run.laid.map((row) => relative(row.at)),
              laidBottom: run.laid.map((row) => Math.round(row.bottom)),
              scrollTaps: scrollTap ? scrollTap.entries.slice() : null,
            },
          }
        : {}),
    };
  },
  /** Scroll the transcript the way a scrollbar drag does (the stick logic sees a scroll event). */
  listScroll: ({ top, by }) => {
    const list = transcriptList();
    if (!list) throw new Error("listScroll: no transcript on screen");
    const target = typeof top === "number" ? top : list.scrollTop + (typeof by === "number" ? by : 0);
    list.scrollTop = Math.max(0, target);
    return { scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight };
  },
  /**
   * Record who scrolls the transcript. App code scrolls through
   * `el.scrollTop = …`; the tap wraps that setter on the transcript element and
   * notes each write with the caller's position in the bundle (readable only
   * in a build without minification). Scrolls by the browser itself — a
   * wheel, a scrollbar drag — do not pass through it. The records come back
   * with `framesStop` (`trace.scrollTaps`).
   */
  scrollTap: ({ off }) => {
    if (off) {
      scrollTap?.restore();
      scrollTap = null;
      return false;
    }
    if (scrollTap) return true;
    const list = transcriptList();
    if (!list) throw new Error("scrollTap: no transcript on screen");
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    if (!descriptor?.get || !descriptor.set) throw new Error("scrollTap: scrollTop is not an accessor here");
    const entries: ScrollTap[] = [];
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get() {
        return descriptor.get!.call(this);
      },
      set(value: number) {
        const from = descriptor.get!.call(this) as number;
        descriptor.set!.call(this, value);
        if (frameRun && entries.length < 4000) {
          const where = (new Error().stack ?? "")
            .split("\n")
            .slice(2, 7)
            .map((line) => line.replace(/^\s*at\s+/, "").replace(/https?:\/\/[^/]+\//, ""));
          entries.push({ at: Math.round(performance.now() - frameRun.startedAt), from, to: value, where });
        }
      },
    });
    scrollTap = {
      restore: () => {
        Reflect.deleteProperty(list, "scrollTop");
      },
      entries,
    };
    return true;
  },
  /**
   * Scroll bench (`--scroll`): move the transcript a fixed step every frame and
   * report what the reader would see. `slip` is how far a row that stayed on
   * screen moved beyond what the scroll itself explains: any of it reads as
   * content jumping.
   */
  scrollBench: async ({ step, ms }) => {
    const list = transcriptList();
    if (!list) throw new Error("scrollBench: no transcript on screen");
    const perFrame = Number(step ?? -40);
    const until = performance.now() + Number(ms ?? 4000);
    const deltas: number[] = [];
    const slips: number[] = [];
    const longTasks: LongTask[] = [];
    const observer = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) longTasks.push({ at: entry.startTime, ms: entry.duration });
    });
    observer.observe({ type: "longtask" });
    let mutations = 0;
    const mutationObserver = new MutationObserver((records) => {
      mutations += records.length;
    });
    mutationObserver.observe(list, { childList: true, subtree: true });
    const visibleRow = (): { row: HTMLElement; top: number } | null => {
      const box = list.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      for (const row of list.querySelectorAll<HTMLElement>("[data-unit-key]")) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom > middle) return { row, top: rect.top };
      }
      return null;
    };
    const startTop = list.scrollTop;
    let blankFrames = 0;
    let last = 0;
    let marked: { row: HTMLElement; top: number } | null = null;
    await new Promise<void>((resolve) => {
      const tick = (at: number) => {
        if (last > 0) deltas.push(at - last);
        last = at;
        // Where the row marked last frame is now, against where it was.
        const seen: { row: HTMLElement; top: number } | null = marked;
        if (seen?.row.isConnected) {
          const moved = seen.row.getBoundingClientRect().top - seen.top;
          // Clamped at an end: no scroll happened, nothing to compare.
          const atEnd = list.scrollTop <= 0 || list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
          if (!atEnd && Math.abs(moved + perFrame) > 1) slips.push(Math.abs(moved + perFrame));
        } else if (seen) slips.push(list.clientHeight);
        marked = visibleRow();
        if (!marked) blankFrames += 1;
        if (at >= until) {
          resolve();
          return;
        }
        list.scrollTop += perFrame;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    observer.disconnect();
    mutationObserver.disconnect();
    const sorted = [...deltas].sort((a, b) => a - b);
    const vsync = quantile(sorted, 0.5) ?? 0;
    return {
      visibility: document.visibilityState,
      frames: deltas.length,
      vsync,
      p95: quantile(sorted, 0.95),
      p99: quantile(sorted, 0.99),
      max: round1(sorted[sorted.length - 1] ?? 0),
      missed: deltas.filter((delta) => delta > vsync * 1.5 + 2).length,
      longTasks: longTasks.length,
      longTaskMs: round1(longTasks.reduce((sum, task) => sum + task.ms, 0)),
      slips: slips.length,
      slipMax: round1(Math.max(0, ...slips)),
      slipTotal: round1(slips.reduce((sum, value) => sum + value, 0)),
      blankFrames,
      mutations,
      travelled: Math.round(list.scrollTop - startTop),
      at: [Math.round(list.scrollTop), list.scrollHeight],
    };
  },
  /** Reply text on screen right now, in characters. */
  replyLength: () => replyLength(transcriptList()),
  /**
   * Reply text that reached the page since the frame run began, in
   * characters — whether or not it is mounted. On a long dialog the reply is
   * several cards (one per stretch between two tool calls) and the virtual
   * window only mounts the tail, so the mounted sum goes down as well as up.
   */
  arrivedChars: () => frameRun?.arrivedChars ?? 0,
  /** Where the transcript's scroll stands: for the log line of a failed turn. */
  scrollState: () => {
    const list = transcriptList();
    if (!list) return null;
    return {
      scrollTop: Math.round(list.scrollTop),
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
      rows: document.querySelectorAll(".event-list [data-unit-key]").length,
    };
  },
  rows: () => ({ mounted: document.querySelectorAll(".event-list [data-unit-key]").length }),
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
  snapshot: () => loadUiRestore(),
  open: ({ sessionId, projectId, tabs, split }) => {
    if (typeof sessionId !== "string" || typeof projectId !== "string") {
      throw new Error("open: sessionId and projectId are required");
    }
    const openSessionIds = Array.isArray(tabs) ? tabs.map(String) : [sessionId];
    const flat = migrateFromFlat(openSessionIds, sessionId);
    const splitLayout = split ? serialize(splitPane(flat,flat.focusedPaneId,"right",sessionId)) : undefined;
    saveUiRestore({ sessionId, projectId, openSessionIds, splitLayout });
    setTimeout(() => window.location.reload(), 100);
    return "reloading";
  },
  windowState: async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const owner = getCurrentWindow();
    return { label: owner.label, minimized: await owner.isMinimized(), visible: await owner.isVisible() };
  },
  dom: () => {
    const area = composerArea();
    const composerValue =
      area instanceof HTMLTextAreaElement ? area.value : (area?.textContent ?? null);
    return {
      href: window.location.href,
      textarea: Boolean(area),
      composerValue,
      /** What a reader goes by: the stop button. */
      running: document.querySelector("button.send-button.is-interrupting") != null,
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
  liveShelf: async ({ action }) => {
    if (action === "clear") performance.clearMarks("shelf-index");
    if (action === "focus") {
      for (let i = 0; i < 10; i++) window.dispatchEvent(new Event("focus"));
      await sleep(360);
    }
    if (action === "overflow") {
      await emitTo("main", "shelf-index-invalidated", { projects: [], lost: false, rescan: true });
    }
    const editor = composerArea();
    if (action === "type") {
      if (!editor || document.activeElement !== editor) throw Error("editor lost focus");
      const frames: number[] = [];
      const stalls: { index: number; at: number; script: number; total: number }[] = [];
      const scriptTimes: number[] = [];
      const rendered: Promise<void>[] = [];
      const animation: PerformanceEntry[] = [];
      const observer = new PerformanceObserver(entries => animation.push(...entries.getEntries()));
      if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
        observer.observe({ type: "long-animation-frame" });
      }
      const inputStart = performance.now();
      for (let i = 0; i < 72; i++) {
        const start = performance.now();
        if (!document.execCommand("insertText", false, "字")) throw Error("insertText refused");
        const script = performance.now() - start;
        scriptTimes.push(script);
        rendered.push(new Promise<void>(resolve => requestAnimationFrame(() => {
          const total = performance.now() - start;
          if (total > 50) stalls.push({ index: i, at: start, script, total });
          frames[i] = total;
          resolve();
        })));
        // Waiting for paint before dispatching the next input hides how
        // many characters queue up during a single slow WebView frame.
        await sleep(16);
      }
      await Promise.all(rendered);
      animation.push(...observer.takeRecords());
      observer.disconnect();
      const checks = performance.getEntriesByName("shelf-index", "mark").filter(e => e.startTime >= inputStart).length;
      return { frames: frames.map(ms => Math.round(ms * 10) / 10),
        scriptTimes: scriptTimes.map(ms => Math.round(ms * 10) / 10), checks, stalls, animation };
    }
    const caret = window.getSelection();
    const range = document.createRange();
    if (editor && caret?.focusNode && editor.contains(caret.focusNode)) {
      range.selectNodeContents(editor);
      range.setEnd(caret.focusNode, caret.focusOffset);
    }
    return {
      active: document.querySelector(".project-tree .session-row.is-active")?.textContent,
      focused: !!editor && document.activeElement === editor,
      position: range.toString().length,
      draft: editor?.textContent,
      calls: performance.getEntriesByName("shelf-index", "mark").map(e => (e as PerformanceMark).detail),
    };
  },
  prefill: async ({ text }) => {
    window.dispatchEvent(new CustomEvent<string>(SPEC_ACTION_EVENT, { detail: String(text) }));
    await sleep(200);
    composerArea()?.focus();
    const at = window.getSelection();
    const area = composerArea();
    if (at && area) {
      at.selectAllChildren(area);
      at.collapseToEnd();
      area.dispatchEvent(new KeyboardEvent("keyup", { key: "End", bubbles: true }));
    }
    return true;
  },
  staffNote: async ({ text }) => {
    const field = await waitFor(() => document.querySelector<HTMLTextAreaElement>(".staff-section__memory:not([readonly])"), 6000);
    if (!field) throw new Error("Staff note is not editable");
    if (typeof text === "string") {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!setter) throw new Error("Missing textarea setter");
      field.focus();
      setter.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return field.value;
  },
  /** Simulate pasting a path in the real React-controlled project dialog. */
  projectPath: async ({ path }) => {
    const field = await waitFor(() => document.querySelector<HTMLInputElement>(".project-open #project-path"), 5000);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!field || !setValue || field.readOnly) throw new Error("Project path field not ready");
    setValue.call(field, String(path));
    field.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }));
    return field.value;
  },
  searchBody: async ({ query }) => {
    const field = await waitFor(() => document.querySelector<HTMLInputElement>(".command-palette input"), 4000);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!field || !setValue) throw Error("global search did not open");
    field.focus();
    setValue.call(field, String(query));
    field.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    return field.value;
  },
  mentionFilter: async ({ query }) => {
    const field = await waitFor(() => document.querySelector<HTMLInputElement>(".composer-mention__search"), 4000);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!field || !setValue || document.activeElement !== field) throw Error("Mention filter not focused");
    setValue.call(field, String(query));
    field.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    return field.value;
  },
  returnDuringStream: async () => {
    const list = transcriptList();
    if (!list || !frameRun) throw Error("missing live transcript");
    const run = frameRun;
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: -640, bubbles: true }));
    list.scrollTop = 0;
    const summary = await waitFor(() => list.querySelector<HTMLElement>('[data-unit-index="1"] .activity-panel summary'), 3000);
    if (!summary) throw Error("tool row not mounted after scroll");
    await sleep(200);
    const position = () => summary.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const top = position();
    let drift = 0, beforeLayout = 0, samples = 0;
    const before = run.arrivedChars;
    const start = performance.now();
    summary.click();
    while (performance.now() - start < 1250) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      // rAF sees the new CSS animation height before the app's layout
      // correction. Keep that sample and separately verify the painted row.
      beforeLayout = Math.max(beforeLayout, Math.abs(position() - top));
      await new Promise<void>(resolve => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          drift = Math.max(drift, Math.abs(position() - top));
          samples++;
          resolve();
        });
        observer.observe(list);
      });
    }
    const open = summary.isConnected && !!summary.closest(".activity-panel[open]");
    const moreText = run.arrivedChars > before;
    const visible = top >= 0 && top + summary.offsetHeight <= list.clientHeight + 1;
    const chip = document.querySelector<HTMLButtonElement>(".scroll-to-bottom");
    if (!chip) throw Error("jump to latest missing while reading");
    chip.click();
    const resumed = await waitFor(() =>
      !list.classList.contains("is-reading") && !document.querySelector(".scroll-to-bottom") &&
      list.scrollHeight - list.clientHeight - list.scrollTop <= 80, 2500);
    const atReturn = run.arrivedChars;
    const stillStreaming = await waitFor(() => run.arrivedChars > atReturn, 1500);
    return { open, moreText, visible, drift, beforeLayout, samples, resumed: !!resumed, stillStreaming: !!stillStreaming, before, atReturn };
  },
  /** Exercise the actual rich-text widgets in the paged transcript fixture. */
  expandHistory: async () => {
    const list = transcriptList();
    if (!list) throw Error("missing history");
    list.scrollTop = 0;
    const image = await waitFor(() => {
      const el = list.querySelector<HTMLImageElement>(".md-image-card img");
      return el?.naturalWidth && el.complete ? el : null;
    }, 6000);
    if (!image) throw Error("no inline image at the page boundary");
    image.click();
    const close = await waitFor(() => document.querySelector<HTMLElement>(".seen-viewer__x"), 4000);
    if (!close) throw Error("image viewer did not open");
    close.click();
    list.querySelector<HTMLElement>(".md-code__more")?.click();
    list.querySelector<HTMLElement>(".activity-panel summary")?.click();
    await sleep(450);
    list.scrollTop = 0;
    await sleep(250);
    if (!list.querySelector(".activity-panel[open]") || !list.querySelector(".md-code:not(.is-folded)"))
      throw Error("expected expanded tools and code before loading history");
    return true;
  },
  canvasExample: async () => {
    const report = await waitFor(() => document.querySelector<HTMLElement>(".event-card--assistant_message .md-canvas"),4000);
    if (!report || !document.querySelector(".event-card--user_message .md-code") ||
        document.querySelector(".event-card--user_message .md-spec") || report.querySelector('[aria-checked=true]')) {
      throw Error("example activated or selection leaked across sessions");
    }
    const toggle = report.querySelector<HTMLButtonElement>(".md-canvas__toggle")!;
    report.querySelector<HTMLButtonElement>(".md-canvas__select")!.click();
    await sleep(80);
    toggle.click();
    await sleep(80);
    if (report.querySelector(".md-canvas__item")) throw Error("closed report retained its item tree");
    toggle.click();
    if (!await waitFor(() => report.querySelector('[aria-checked=true]'),1500)) throw Error("lost selection while reopening");
    return true;
  },
  canvasReading: async () => {
    const list = transcriptList();
    if (!list) throw Error("missing canvas list");
    const target = () => Array.from(list.querySelectorAll<HTMLElement>(".event-card--user_message"))
      .find(card => card.textContent?.includes("请检查第 2 份记录"));
    const report = () => target()?.closest("[data-unit-index]")?.nextElementSibling?.querySelector<HTMLElement>(".md-canvas");
    async function readOlder() {
      list!.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-1200}));
      list!.scrollTop=0;
      if (!await waitFor(report,4000)) throw Error("second report missing near start");
      await sleep(300);
      const anchor = target()!;
      list!.scrollTop += anchor.getBoundingClientRect().top - list!.getBoundingClientRect().top - 25;
      await sleep(250);
    }
    await readOlder();
    const anchor = target()!, current = report()!;
    const position = () => anchor.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const top = position();
    const before = top>=0 && top<100;
    const theme = document.documentElement.dataset.theme;
    let maxDrift = 0, disconnected = false;
    async function measure() {
      for (let i=0; i<12; i++) {
        await new Promise(requestAnimationFrame);
        if (!anchor.isConnected) disconnected = true;
        maxDrift = Math.max(maxDrift,Math.abs(position()-top));
      }
    }
    const scrollBox = () => current.querySelector<HTMLDivElement>(".md-canvas__groups")!;
    scrollBox().scrollTop = 84;
    await measure();
    const innerTop = scrollBox().scrollTop;
    const toggle = current.querySelector<HTMLButtonElement>(".md-canvas__toggle")!;
    toggle.click();
    await measure();
    toggle.click();
    await measure();
    const innerRestored = innerTop>5 && Math.abs(innerTop - scrollBox().scrollTop)<1.1;
    const select = current.querySelector<HTMLButtonElement>(".md-canvas__select")!;
    select.click();
    await measure();
    const input = current.querySelector<HTMLInputElement>("input[type=search]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"导出");
    input.dispatchEvent(new InputEvent("input",{inputType:"insertText",bubbles:true}));
    await measure();
    const resetOnFilter = scrollBox().scrollTop<1.1;
    const appearance = document.querySelector<HTMLButtonElement>("[data-appearance-trigger]")!;
    appearance.click();
    const choice = await waitFor(() => document.querySelector<HTMLButtonElement>(
      '.appearance-segments [data-key="' + (theme==="dim" ? "light" : "dark") + '"]'),2000);
    if (!choice) throw Error("appearance menu unavailable");
    choice.click();
    await measure();
    if (appearance.getAttribute("aria-expanded")==="true") appearance.click();
    await measure();
    const themeChanged = !!document.documentElement.dataset.theme && theme !== document.documentElement.dataset.theme;
    list.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:1200}));
    list.scrollTop=list.scrollHeight;
    if (!await waitFor(() => !current.isConnected, 4000)) throw Error("off-screen report never released");
    await readOlder();
    const again = report()!;
    const after = (target()!.getBoundingClientRect().top - list.getBoundingClientRect().top)>=0;
    return {
      mounted:list.querySelectorAll(".md-canvas").length,
      checked:!!again.querySelector('[aria-checked=true]'),
      filter:again.querySelector<HTMLInputElement>("input")?.value,
      siblingSelected:Array.from(list.querySelectorAll(".md-canvas")).some(el => el!==again && el.querySelector('[aria-checked=true]')),
      maxDrift, disconnected, before, after, themeChanged, innerRestored, innerTop, resetOnFilter,
    };
  },
  pageHistory: async () => {
    const list = transcriptList();
    const card = list?.querySelector<HTMLElement>(".event-card--user_message");
    const row = card?.closest<HTMLElement>("[data-unit-index]");
    const image = list?.querySelector<HTMLImageElement>(".md-image-card img");
    const button = list?.querySelector<HTMLButtonElement>(".event-list__older-btn");
    if (!list || !row || !image || !button || !card?.textContent?.includes("检查导出的明细"))
      throw Error("expected the first card and pagination button");
    const position = () => card.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const top = position();
    if (top<0 || top>120) throw Error("page anchor outside viewport: " + top);
    let maxDrift = 0, disconnected = false, frames = 0, after = 0;
    const start = performance.now();
    button.click();
    while (after < 30 && performance.now() - start < 6000) {
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
      frames++;
      if (!card.isConnected || !image.isConnected) { disconnected = true; break; }
      maxDrift = Math.max(maxDrift, Math.abs(position()-top));
      if (Number(row.dataset.unitIndex) === 600) after++;
    }
    return {frames, after, maxDrift, disconnected, index:Number(row.dataset.unitIndex),
      expanded: Boolean(image.naturalWidth && list.querySelector(".md-code:not(.is-folded)") &&
        list.querySelector(".activity-panel[open]"))};
  },
  checkHistoryJump: async () => {
    await sleep(320);
    const list = transcriptList();
    const item = list?.querySelector<HTMLElement>(".is-locate-hit .event-card--user_message");
    if (!list || !item) throw Error("history target did not stay mounted");
    const rect = item.getBoundingClientRect(), box = list.getBoundingClientRect();
    if (rect.top<box.top-1 || rect.bottom>box.bottom+1) throw Error("history target outside viewport");
    return true;
  },
  /** Exercise React's hover path without moving the user's system cursor. */
  previewHistory: async () => {
    const rail = await waitFor(() => document.querySelector<HTMLElement>(".message-outline__rail"), 5000);
    if (!rail) throw Error("missing conversation outline");
    const editor = composerArea();
    editor?.focus();
    rail.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, view: window }));
    const list = await waitFor(() => document.querySelector<HTMLElement>(".message-outline__panel.is-preview .jump-list"), 4000);
    if (!list) throw Error("history preview did not open");
    return {
      count: list.querySelectorAll(".jump-list__row").length,
      dots: rail.childElementCount,
      focusPreserved: editor != null && document.activeElement === editor,
      atEnd: list.scrollHeight - list.scrollTop - list.clientHeight <= 1,
    };
  },
  outlinePage: async ({ query }) => {
    const root = document.querySelector<HTMLElement>(".message-outline__panel");
    const list = root?.querySelector<HTMLElement>(".jump-list");
    if (!root || !list) throw Error("outline closed while paging");
    const input = root.querySelector<HTMLInputElement>(".jump-bar input");
    if (typeof query === "string") {
      if (!input || document.activeElement !== input) throw Error("search did not receive focus");
      input.select();
      if (!document.execCommand("insertText", false, query)) throw Error("search input refused");
      await sleep(100);
    }
    const bounds = list.getBoundingClientRect();
    const visible = [...list.querySelectorAll<HTMLElement>(".jump-list__text")].filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    });
    return {
      editor: !!composerArea() && document.activeElement === composerArea(),
      search: !!input && document.activeElement === input,
      query: input?.value,
      visible: visible.map(el => el.innerText),
      count: list.childElementCount,
      earlier: !!root.querySelector(".message-outline__earlier"),
      header: root.querySelector(".message-outline__panel-head span")?.textContent,
      selected: list.querySelector(".jump-list__row.is-active .jump-list__text")?.textContent,
    };
  },
  /** Click the last visible match, through the real UI. */
  click: async ({ selector, text }) => {
    const target = await waitFor(() => {
      const all = [...document.querySelectorAll<HTMLElement>(String(selector))].filter(
        (el) => el.offsetParent !== null && (!text || (el.textContent ?? "").includes(String(text))),
      );
      return all[all.length - 1] ?? null;
    }, 8000);
    if (!target) throw new Error(`click: nothing visible matches ${String(selector)} ${String(text ?? "")}`);
    target.click();
    return target.textContent;
  },
  textOf: ({ selector }) =>
    [...document.querySelectorAll<HTMLElement>(String(selector))].map((el) => el.innerText),
  boxes: ({ selector }) =>
    [...document.querySelectorAll<HTMLElement>(String(selector))].map((el) => {
      const box = el.getBoundingClientRect();
      return [el.className.slice(0, 60), Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)];
    }),
  // The same data-transfer event as the image rail. The test never reads
  // or writes the user's clipboard, and never requests a remote image.
  draftBatch: ({ texts, image }) => {
    const area = composerArea();
    if (!area || !Array.isArray(texts) || typeof image !== "string" ||
        !image.startsWith("data:image/png;base64,")) throw new Error("Invalid draft test input");
    area.focus();
    for (const text of texts) {
      const data = new DataTransfer();
      data.setData("text/plain", String(text));
      area.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }
    const transfer = new DataTransfer();
    transfer.setData(SEEN_IMAGE_DRAG_TYPE, encodeSeenImageDrag({src:image, name:"fixture.png"}));
    area.dispatchEvent(new DragEvent("drop", {dataTransfer:transfer, bubbles:true, cancelable:true}));
    return true;
  },
  draftState: ({ sessionId }) => {
    if (sessionId !== "session-e2e-draft-a" && sessionId !== "session-e2e-draft-b") throw new Error("Expected a fixture draft");
    const editor = composerArea();
    return {
      text: editor?.textContent,
      images: editor?.querySelectorAll("[data-image-id]").length,
      stored: readStoredDraft(sessionId),
    };
  },
  /** Paste plain text into the composer on screen. */
  paste: ({ text }) => {
    const area = composerArea();
    if (!area) throw new Error("paste: no composer");
    area.focus();
    const data = new DataTransfer();
    data.setData("text/plain", String(text));
    area.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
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
    `${BASE}/next?client=${encodeURIComponent(client)}&bootId=${encodeURIComponent(bootId)}&n=${nextId}`,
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
    result = error instanceof Error ? error.message :
      error && typeof error === "object" && "code" in error && error.code === "prompt_not_sent"
        ? JSON.stringify(error) : String(error);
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
