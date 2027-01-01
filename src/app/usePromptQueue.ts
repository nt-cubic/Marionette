import { useCallback, useLayoutEffect, useRef, useState } from "react";

type Request = { sessionId: string; requestId: string };
type Entry<T> = { prompt: T; busy: boolean; failed: boolean };

/**
 * The host can receive multiple approvals before it answers any of them.
 * Keep arrival order, except when a new request follows a reply whose IPC
 * acknowledgement hasn't reached the webview yet. Never reuse the object of
 * a previous process even if its provider restarts the request counter.
 */
export function usePromptQueue<T extends Request>() {
  const [items, setItems] = useState<Entry<T>[]>([]);
  const live = useRef(items);
  const sending = useRef(new Set<T>());
  useLayoutEffect(() => { live.current = items; }, [items]);

  const show = useCallback((prompt: T) => {
    setItems(current => {
      if (current.some(({ prompt: p }) =>
        p.sessionId === prompt.sessionId && p.requestId === prompt.requestId)) return current;
      const entry = { prompt, busy: false, failed: false };
      return current.length && current.every(item => item.busy)
        ? [entry, ...current] : [...current, entry];
    });
  }, []);

  // A resolution may come from another window while a different card is on top.
  const dismiss = useCallback((sessionId: string, requestId?: string) => {
    setItems(current => {
      const next = current.filter(({ prompt }) => prompt.sessionId !== sessionId ||
        (requestId !== undefined && prompt.requestId !== requestId));
      return current.length === next.length ? current : next;
    });
  }, []);

  // Only explicit navigation from a desktop notice may change the order.
  const prioritize = useCallback((sessionId: string, requestId: string) => {
    setItems(current => {
      const index = current.findIndex(({ prompt }) => prompt.sessionId === sessionId &&
        prompt.requestId === requestId);
      const target = current[index];
      if (index < 1 || !target || current[0]?.busy) return current;
      return [target, ...current.slice(0, index), ...current.slice(index + 1)];
    });
  }, []);

  const begin = useCallback((prompt: T) => {
    if (sending.current.has(prompt) || !live.current.some(item => item.prompt === prompt)) return false;
    // React can batch two clicks in a single render. Lock the exact object now.
    sending.current.add(prompt);
    setItems(current => current.map(item =>
      item.prompt === prompt ? { prompt, busy: true, failed: false } : item));
    return true;
  }, []);

  const accepted = useCallback((prompt: T) => {
    setItems(current => current.filter(item => item.prompt !== prompt));
  }, []);

  const finish = useCallback((prompt: T) => {
    sending.current.delete(prompt);
    // A successful submit already removed the item. If it is still pending,
    // let the user retry without losing the selection or their notes.
    setItems(current => current.some(item => item.prompt === prompt)
      ? current.map(item => item.prompt === prompt ? { prompt, busy: false, failed: true } : item)
      : current);
  }, []);

  return { items, show, dismiss, prioritize, begin, accepted, finish };
}
