import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { X } from "lucide-react";
import { dismissToast, subscribeToasts, type Toast } from "../lib/toast";
import { useT } from "../lib/i18n";

function ToastItem({ toast, paused, depth }: { toast: Toast; paused: boolean; depth: number }) {
  // Remaining life survives pauses, so hovering never resets the clock.
  const t = useT();
  const left = useRef(toast.duration);
  useLayoutEffect(() => {
    if (!toast.hold) return;
    toast.hold(paused);
    return () => toast.hold?.(true);
  }, [toast, paused]);
  useEffect(() => {
    if (paused || toast.hold) return;
    const started = performance.now();
    const id = window.setTimeout(() => dismissToast(toast.id), left.current);
    return () => {
      window.clearTimeout(id);
      left.current = Math.max(0, left.current - (performance.now() - started));
    };
  }, [paused, toast]);
  return (
    <div
      className={`toast is-${toast.tone}`}
      role={toast.tone === "error" ? "alert" : "status"}
      style={{ "--toast-depth": depth } as CSSProperties}
    >
      <span className="toast__dot" aria-hidden />
      <div className="toast__copy">
        <span className="toast__text">{toast.text}</span>
        {toast.detail && <span className="toast__detail">{toast.detail}</span>}
      </div>
      {toast.action && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            dismissToast(toast.id);
            toast.action?.run();
          }}
        >
          {toast.action.label}
        </button>
      )}
      {!toast.hold && (
        <button type="button" className="toast__close" aria-label={t("common.close")} onClick={() => dismissToast(toast.id)}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** A deadline is only useful while the Undo button is reachable. Observe
 * modal transitions only while a timed action exists. Avoid polling during
 * streaming and ignore ordinary changes in the transcript. */
function usePauseNotices(active: boolean, hasDeadline: boolean) {
  const [paused, setPaused] = useState(false);
  useLayoutEffect(() => {
    if (!active) return;
    const selector = '[aria-modal="true"]';
    const read = () => setPaused(document.hidden || (hasDeadline && !!document.querySelector(selector)));
    read();
    document.addEventListener("visibilitychange", read);
    const observer = hasDeadline ? new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes" || [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector)))) {
          read();
          break;
        }
      }
    }) : null;
    observer?.observe(document.body, { childList: true, subtree: true, attributeFilter: ["aria-modal"] });
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", read);
    };
  }, [active, hasDeadline]);
  return paused;
}

/**
 * Result stack: the newest in front, older ones tucked behind a
 * few pixels each; pointing at the stack fans it out and pauses every timer.
 */
export function ToastStack() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => subscribeToasts(setToasts), []);
  useEffect(() => {
    if (!toasts.length) {
      setHover(false);
      setFocused(false);
    }
  }, [toasts.length]);
  const blocked = usePauseNotices(toasts.length > 0, toasts.some(item => !!item.hold));
  if (toasts.length === 0) return null;
  // The newest action stays at the same coordinates when the mouse enters.
  // Hidden items remain mounted so an expired Undo never comes back to life.
  const shown = [...toasts].reverse();
  return (
    <div
      className={`toast-stack${hover || focused ? " is-fanned" : ""}`}
      onFocus={() => setFocused(true)}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {shown.map((toast, i) => (
        <ToastItem
          key={toast.id}
          toast={toast}
          paused={hover || focused || blocked || (i !== 0 && !!toast.hold)}
          depth={i}
        />
      ))}
    </div>
  );
}
