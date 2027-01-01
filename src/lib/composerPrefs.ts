/**
 * Composer preferences shared between the composer's own menu and
 * 设置 → 通用. The composer keeps its state; this module only carries the
 * storage key and tells every open composer when 设置 changes it.
 */

export const SEND_ON_ENTER_STORAGE_KEY = "marionette-send-on-enter";
const SEND_ON_ENTER_EVENT = "marionette:send-on-enter";

export function readSendOnEnterPref(): boolean {
  try {
    return window.localStorage.getItem(SEND_ON_ENTER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSendOnEnterPref(on: boolean): void {
  try {
    window.localStorage.setItem(SEND_ON_ENTER_STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent<boolean>(SEND_ON_ENTER_EVENT, { detail: on }));
}

export function subscribeSendOnEnter(listener: (on: boolean) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<boolean>).detail === true);
  window.addEventListener(SEND_ON_ENTER_EVENT, handle);
  return () => window.removeEventListener(SEND_ON_ENTER_EVENT, handle);
}

const AUTO_ANNOTATE_STORAGE_KEY = "marionette-auto-annotate";
const AUTO_ANNOTATE_EVENT = "marionette:auto-annotate";

/** Inline attachment chips open the annotator on demand. Preserve explicit opt-in. */
export function readAutoAnnotatePref(): boolean {
  try {
    return window.localStorage.getItem(AUTO_ANNOTATE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeAutoAnnotatePref(on: boolean): void {
  try {
    window.localStorage.setItem(AUTO_ANNOTATE_STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent<boolean>(AUTO_ANNOTATE_EVENT, { detail: on }));
}

export function subscribeAutoAnnotate(listener: (on: boolean) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<boolean>).detail === true);
  window.addEventListener(AUTO_ANNOTATE_EVENT, handle);
  return () => window.removeEventListener(AUTO_ANNOTATE_EVENT, handle);
}
