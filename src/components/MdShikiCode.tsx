import { useEffect, useState } from "react";
import { resolveLangId, type HighlightRequest } from "../lib/codeGrammar";

const cache = new Map<string, { html: string | null; bytes: number }>();
const CACHE_LIMIT = 120;
/** Cap total retained Shiki HTML + key strings (~6 MB UTF-16 chars) so large logs/dumps cannot balloon WebView2 heap. */
const CACHE_CHAR_BUDGET = 3_000_000;
/** Skip highlighting/caching huge single blocks (>64 KB) to avoid multi-MB HTML bloat and UI stalls. */
const MAX_HIGHLIGHT_CODE_CHARS = 65_536;
let cacheChars = 0;

function cacheGet(key: string): string | null | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  // Refresh LRU order.
  cache.delete(key);
  cache.set(key, entry);
  return entry.html;
}

function cachePut(key: string, html: string | null): void {
  const prev = cache.get(key);
  if (prev) {
    cacheChars -= prev.bytes;
    cache.delete(key);
  }
  const bytes = key.length + (html ? html.length : 0);
  if (bytes > CACHE_CHAR_BUDGET) return;
  while (cache.size >= CACHE_LIMIT || (cacheChars + bytes > CACHE_CHAR_BUDGET && cache.size > 0)) {
    const oldest = cache.entries().next().value;
    if (!oldest) break;
    cacheChars -= oldest[1].bytes;
    cache.delete(oldest[0]);
  }
  cache.set(key, { html, bytes });
  cacheChars += bytes;
}

// A transcript may remount the same block in several panes. Share work,
// remove offscreen requests, and bound both queued text and idle lifetime.
type Listener = (html: string | null) => void;
interface Job {
  key: string;
  input: HighlightRequest;
  listeners: Set<Listener>;
}
const pending = new Map<string, Job>();
let active: Job | undefined;
let worker: Worker | undefined;
let timer: number | undefined;

function disposeWorker() {
  window.clearTimeout(timer);
  worker?.terminate();
  worker = undefined;
  window.removeEventListener("pagehide", disposeWorker);
  // A broken worker must not poison the LRU or keep detached panes alive.
  active = undefined;
  pending.clear();
}

function pump() {
  if (active) return;
  window.clearTimeout(timer);
  const job = pending.values().next().value;
  if (!job) {
    timer = window.setTimeout(disposeWorker, 60_000);
    return;
  }
  active = job;
  try {
    if (!worker) {
      const instance = new Worker(new URL("../lib/codeHighlight.worker.ts", import.meta.url), {
        type: "module",
        name: "marionette-code",
      });
      worker = instance;
      window.addEventListener("pagehide", disposeWorker);
      instance.onmessage = (event: MessageEvent<string | null>) => {
        const done = active;
        if (instance !== worker || !done) return;
        active = undefined;
        pending.delete(done.key);
        if (done.listeners.size) {
          cachePut(done.key, event.data);
          for (const notify of done.listeners) notify(event.data);
        }
        pump();
      };
      const onError = (event: Event) => {
        event.preventDefault();
        if (worker === instance) disposeWorker();
      };
      instance.onerror = onError;
      instance.onmessageerror = onError;
    }
    // A pathological grammar should not keep a core busy indefinitely.
    timer = window.setTimeout(disposeWorker, 8000);
    worker.postMessage(job.input);
  } catch {
    // Workers may be unavailable. The plain, copyable code is already visible.
    disposeWorker();
  }
}

function subscribe(key: string, input: HighlightRequest, notify: Listener) {
  const cached = cacheGet(key);
  if (cached !== undefined) {
    notify(cached);
    return;
  }
  let job = pending.get(key);
  if (!job) {
    if (pending.size >= 80) return;
    job = { key, input, listeners: new Set() };
    pending.set(key, job);
  }
  job.listeners.add(notify);
  pump();
  return () => {
    job.listeners.delete(notify);
    if (job !== active && !job.listeners.size && pending.get(key) === job) pending.delete(key);
  };
}

/** An old completion must never hide new streaming text, even for one frame. */
export function useShikiHtml(lang: string, code: string): string | null {
  const id = lang && code && code.length <= MAX_HIGHLIGHT_CODE_CHARS ? resolveLangId(lang) : null;
  const key = id ? id + "\u0000" + code : "";
  const [result, setResult] = useState<{ key: string; html: string | null }>();
  const cached = key ? cache.get(key) : undefined;
  useEffect(() => {
    if (!key || !id || cacheGet(key) !== undefined) return;
    let unsubscribe: (() => void) | undefined;
    const debounce = window.setTimeout(() => {
      unsubscribe = subscribe(key, { code, lang: id }, (html) => setResult({ key, html }));
    }, 200);
    return () => {
      window.clearTimeout(debounce);
      unsubscribe?.();
    };
  }, [code, id, key]);

  return result?.key === key ? result.html : cached?.html ?? null;
}
