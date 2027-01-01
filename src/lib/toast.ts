/**
 * App-wide result toasts. For async outcomes that land
 * after the user has moved on — an engine that finished starting, a turn that
 * was undone. In-place confirmations (Copied) stay on their own button.
 */

export type ToastTone = "info" | "ok" | "error";

export type ToastAction = { label: string; run: () => void };

export type Toast = {
  id: number;
  text: string;
  detail?: string;
  tone: ToastTone;
  action?: ToastAction;
  /** Action with its own deadline. The stack must not run a second clock. */
  hold?: (paused: boolean) => void;
  /** ms on screen; errors stay longer. */
  duration: number;
};

type Listener = (toasts: Toast[]) => void;

const LIMIT = 6;
let nextId = 1;
let queue: Toast[] = [];
const listeners = new Set<Listener>();

// Keep a bounded, window-local record after the transient alert disappears.
// Never retain callbacks (e.g. an expired Undo), user objects or timers here.
type ErrorNotice = { id: number; text: string; detail?: string; at: number };
let recentErrors: readonly ErrorNotice[] = [];
export const getRecentErrors = () => recentErrors;
export function clearRecentErrors() {
  recentErrors = [];
  emit();
}

function emit() {
  for (const listener of listeners) listener(queue);
}

export function showToast(input: {
  text: string;
  detail?: string;
  tone?: ToastTone;
  action?: ToastAction;
  hold?: (paused: boolean) => void;
  duration?: number;
}): number {
  const tone = input.tone ?? "info";
  const toast: Toast = {
    id: nextId++,
    text: input.text,
    detail: input.detail,
    tone,
    action: input.action,
    hold: input.hold,
    duration: input.duration ?? (tone === "error" ? 6500 : 4000),
  };
  if (tone === "error") {
    const notice = { id: toast.id, text: toast.text.slice(0, 512), detail: toast.detail?.slice(0, 1024), at: Date.now() };
    recentErrors = [notice, ...recentErrors.filter(item => item.text !== notice.text || item.detail !== notice.detail)].slice(0, 10);
  }
  // Duplicate passive notices need one slot. Action callbacks may point at
  // different sessions even when the displayed messages look identical.
  const next = queue.filter(item => toast.action || toast.hold || item.action || item.hold ||
    item.tone !== toast.tone || item.text !== toast.text || item.detail !== toast.detail);
  next.push(toast);
  // Never evict a pending destructive action. Its deadline only advances
  // while the corresponding Undo is visible at the front of the stack.
  const max = LIMIT + next.filter(item => item.hold).length;
  while (next.length > max) {
    const passive = next.findIndex(item => !item.action && !item.hold);
    const index = passive >= 0 ? passive : next.findIndex(item => !item.hold);
    if (index < 0) break;
    next.splice(index, 1);
  }
  queue = next;
  emit();
  return toast.id;
}

export function dismissToast(id: number) {
  const next = queue.filter((toast) => toast.id !== id);
  if (next.length === queue.length) return;
  queue = next;
  emit();
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  listener(queue);
  return () => {
    listeners.delete(listener);
  };
}
