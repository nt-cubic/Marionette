import { t } from "./i18n";
import type { PreparedSend } from "./links";

export type DeliveryPhase = "preparing" | "queued" | "accepted" | "uncertain" | "failed" | "withdrawn";
// Keep the policy independent of the language used at failure time.
export type Refusal = "links.targetChanged" | "links.modeFailed" | "links.readOnlyFailed";
export class RelayRefusal extends Error {
  constructor(readonly reason: Refusal) {
    super(t(reason));
  }
}
type Notify = (phase: DeliveryPhase, detail?: string, refusal?: Refusal) => void;

/** A queued item keeps the same PreparedSend through dequeue and undo.
 * Observers stay local to this window. Never serialize them into the transcript. */
const observers = new WeakMap<PreparedSend, Notify>();
export function watchDelivery(prepared: PreparedSend, notify: Notify) {
  observers.set(prepared, notify);
}

export function reportDelivery(prepared: PreparedSend | undefined, phase: DeliveryPhase, detail?: string, refusal?: Refusal) {
  if (!prepared) return false;
  const notify = observers.get(prepared);
  if (!notify) return false;
  if (phase === "accepted" || phase === "failed" || phase === "uncertain") observers.delete(prepared);
  notify(phase, detail, refusal);
  return true;
}

export function withdrawDeliveries(list: readonly { relay?: PreparedSend }[] | undefined) {
  list?.forEach(item => reportDelivery(item.relay, "withdrawn"));
}
