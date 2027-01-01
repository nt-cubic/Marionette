import { useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { isTauriRuntime, loadTranscriptWindow, type TranscriptSearchHit } from "../lib/api";
import { focusDetachedWindow } from "../lib/detachedWindow";
import { findSeenEventIndex, type SeenImageRef } from "../lib/seenImages";
import { parseTranscriptEvents } from "../lib/transcript";
import type { HistoryHead, TranscriptPager } from "../lib/transcriptPaging";
import type { SessionEvent } from "../lib/types";
import { useLatestCallback } from "../lib/useLatestCallback";
import { showToast } from "../lib/toast";
import { t } from "../lib/i18n";

const SEARCH_LOCATION = "marionette-search-location";
type Location = Omit<TranscriptSearchHit, "snippet">;
type Destination = { windowId: string; location: Location };
type JumpRequest = Location & { from: string };
type SearchNavigation = {
  currentId: string;
  detachedId: string | null;
  isDetached: (id: string) => boolean;
  open: (id: string) => boolean;
  load: (id: string) => Promise<void>;
  head: (id: string) => HistoryHead | undefined;
  pager: TranscriptPager;
  pageSize: number;
};
export type SearchExcerpt = { events: SessionEvent[]; index: number };
export type SearchAnchor = { ref: SeenImageRef; finish: (found: boolean) => void };

function reference(hit: Location): SeenImageRef {
  const { messageId, createdAt } = hit;
  return hit.kind === "tool_call"
    ? { type: "tool_call", toolCallId: messageId, createdAt }
    : { type: hit.kind as Exclude<SeenImageRef["type"], "tool_call">, messageId, createdAt };
}

/** Open only the selected session. Wait for its actual disk load and let the
 * mounted list locate by event identity. Delayed results must never pull the
 * user back after they have changed tabs. */
export function useSearchJump(env: SearchNavigation) {
  const [request, setRequest] = useState<JumpRequest | null>(null);
  // Cancel immediately, even if a disk response races the effect cleanup.
  const pending = useRef<JumpRequest | null>(null);
  const [anchor, setAnchor] = useState<SearchAnchor | null>(null);
  const [excerpt, setExcerpt] = useState<SearchExcerpt | null>(null);
  const [busy, setBusy] = useState(false);
  const clear = useLatestCallback(() => {
    pending.current = null;
    setRequest(null);
    setAnchor(null);
    setExcerpt(null);
    setBusy(false);
  });
  const missing = useLatestCallback(() => {
    clear();
    showToast({ text: t("palette.missing"), tone: "info" });
  });
  const getEnv = useLatestCallback(() => env);
  const stop = useLatestCallback((text: string, tone: "info" | "error") => {
    const target = pending.current;
    clear();
    if (!target || target.sessionId !== env.currentId) return;
    const { from } = target;
    // Offer the way back without pulling someone out of a new draft.
    const action = from && from !== target.sessionId ? {
      label: t("palette.returnToPrevious"),
      run: () => {
        clear();
        if (!getEnv().open(from)) showToast({ text: t("palette.missing") });
      },
    } : undefined;
    showToast({ text, tone, action });
  });
  const cancel = useLatestCallback(() => stop(t("palette.locateCanceled"), "info"));
  const openLocal = useLatestCallback((hit: Location) => {
    const next = { ...hit, from: env.currentId };
    if (!env.open(hit.sessionId)) return missing();
    clear();
    pending.current = next;
    setRequest(next);
  });
  const open = useLatestCallback(async ({ sessionId, kind, index, createdAt, messageId }: TranscriptSearchHit) => {
    const location = { sessionId, kind, index, createdAt, messageId };
    const owner = env.isDetached(sessionId) || env.detachedId === sessionId ? sessionId : "";
    if (!isTauriRuntime() || owner === (env.detachedId || "")) return openLocal(location);
    try {
      if (owner) {
        if (!await focusDetachedWindow(owner)) return missing();
      } else {
        const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        const main = await WebviewWindow.getByLabel("main");
        if (!main) return missing();
        await main.show();
        await main.unminimize();
        await main.setFocus();
      }
      // Send only the identity to the other WebView. It resolves the message
      // against its own rail, including a live, unflushed continuation.
      await emit(SEARCH_LOCATION, { windowId: owner, location });
    } catch { missing(); }
  });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unbind = listen<Destination>(SEARCH_LOCATION, ({ payload }) => {
      if (active && payload?.windowId === (env.detachedId || "") && payload.location?.sessionId) {
        openLocal(payload.location);
      }
    });
    return () => {
      active = false;
      void unbind.then(stop => stop()).catch(() => undefined);
    };
  }, [env.detachedId, openLocal]);

  useEffect(() => {
    if (!request || pending.current !== request) return;
    const id = request.sessionId;
    if (id !== env.currentId) return clear();
    let active = true;
    const ref = reference(request);
    const alive = () => active && pending.current === request && getEnv().currentId === id;
    const timer = window.setTimeout(() => { if (alive()) setBusy(true); }, 220);
    const ready = () => {
      window.clearTimeout(timer);
      setBusy(false);
    };
    const fail = () => { if (alive()) stop(t("palette.missing"), "info"); };
    const readFailed = () => { if (alive()) stop(t("history.pageFailed"), "error"); };
    const context = async () => {
      // Avoid loading thousands of intervening rows just to see an old hit.
      // This read-only excerpt never enters the writable transcript.
      const page = await loadTranscriptWindow(id, Math.max(0, request.index - 6), 11);
      if (!alive()) return;
      const events = parseTranscriptEvents(page.events).filter(e => e.sessionId === id);
      const index = findSeenEventIndex(events, ref);
      if (index < 0) return fail();
      ready();
      setExcerpt({ events, index });
    };
    const run = async () => {
      const { load, head, pager, pageSize } = getEnv();
      await load(id);
      if (!alive()) return;
      if (head(id)?.problem) return stop(t("history.unavailable"), "error");
      let pages = 0;
      while (request.index > 0 && request.index <= (head(id)?.firstLine ?? 0)) {
        const distance = (head(id)?.firstLine ?? 0) + 1 - request.index;
        if (pages++ >= 2 || distance > pageSize * 2) return context();
        if (!await pager.previous(id)) return readFailed();
        if (!alive()) return;
      }
      setAnchor({ ref, finish: found => {
        if (!alive()) return;
        if (found) return clear();
        setAnchor(null);
        // Keep the progress and cancellation control throughout the fallback.
        void context().catch(readFailed);
      } });
    };
    void run().catch(readFailed);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request, env.currentId, clear, stop, getEnv]);
  return { open, sessionId: request?.sessionId, anchor, excerpt, busy, clear, cancel };
}
