import { useEffect, useReducer, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { useLatestCallback } from "../lib/useLatestCallback";
import { SendQueues, type DeliveryTicket, type ScheduledSend } from "../lib/sendQueues";
import { dismissToast, showToast } from "../lib/toast";

export function useSendQueues(main: boolean) {
  const [queuedStripTick, changed] = useReducer(n => n + 1, 0);
  const [sendQueues] = useState(() => {
    let failure: number | undefined;
    return new SendQueues(changed, key => {
      if (failure) dismissToast(failure);
      failure = showToast({ tone: "error", text: t(key) });
    }, () => {
      if (failure) dismissToast(failure);
      failure = undefined;
    });
  });
  const pendingSendsRef = useRef(sendQueues.pending);
  const scheduledSendsRef = useRef(sendQueues.scheduled);
  useEffect(() => sendQueues.connect(main), [main, sendQueues]);
  return { sendQueues, pendingSendsRef, scheduledSendsRef, queuedStripTick };
}

type Delivery = {
  canSend: (sid: string, item: ScheduledSend) => boolean;
  prepare: (sid: string) => Promise<unknown>;
  send: (sid: string, item: ScheduledSend, ticket: DeliveryTicket) => Promise<unknown>;
};

/** No polling in an empty workspace. Re-read the earliest time after every
 * mutation, resume, or window handover. A hidden main window still owns work. */
export function useScheduledDelivery(queues: SendQueues, revision: number, delivery: Delivery) {
  const ready = useLatestCallback(delivery.canSend);
  const prepare = useLatestCallback(delivery.prepare);
  const send = useLatestCallback(delivery.send);
  useEffect(() => {
    if (!queues.scheduled.size) return;
    let disposed = false;
    let timer: number;
    const check = async () => {
      clearTimeout(timer);
      let delay = 60_000;
      for (const [sid, items] of queues.scheduled) {
        const item = items[0];
        if (!item) continue;
        const left = item.atMs - Date.now();
        if (left > 0) {
          delay = Math.min(delay, left);
          continue;
        }
        delay = Math.min(delay, 1000);
        if (!ready(sid, item)) continue;
        try {
          await prepare(sid);
          // Each conversation has its own lock. A slow Agent must not
          // hold back deadlines for unrelated conversations.
          void queues.deliver(sid, "scheduled", item.id, () => !disposed && ready(sid, item),
            (next, ticket) => send(sid, next, ticket));
        } catch (error) {
          console.warn("[queue] could not prepare scheduled message", error);
        }
      }
      if (!disposed) timer = window.setTimeout(check, delay);
    };
    void check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [queues, revision, prepare, ready, send]);
}
