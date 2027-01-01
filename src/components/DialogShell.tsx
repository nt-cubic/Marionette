import { useLayoutEffect, createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Matches `--dur-fast` in motion.css; the exit fade must finish before onClose runs. */
const DIALOG_EXIT_MS = 120;

const DialogCloseContext = createContext<(() => void) | null>(null);

/**
 * Lets a child of DialogShell close the dialog through the same exit path as
 * Esc and backdrop clicks. Returns null outside a shell; callers fall back to
 * their own close handler in that case.
 */
export function useDialogRequestClose(): (() => void) | null {
  return useContext(DialogCloseContext);
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

type DialogShellProps = {
  children: ReactNode;
  /** Called once the exit path finishes (Esc, backdrop click, or requestClose). Callers may guard this for busy states. */
  onClose: () => void;
  /** Veto before the exit fade, e.g. to ask about unsaved edits without flashing. */
  beforeClose?: () => boolean;
  /** Classes for the fixed backdrop wrapper (previously each dialog's outer div). */
  className?: string;
  /** Classes for the dialog panel (previously each dialog's inner div). */
  dialogClassName?: string;
  /** Original trigger for flows which remount after visiting another dialog. */
  returnFocusTo?: HTMLElement | null;
  /** Accessible name when no visible title id is available. */
  label?: string;
  /** id of the element that labels the dialog. Takes precedence over `label`. */
  labelledBy?: string;
  /** id of the element that describes the dialog. */
  describedBy?: string;
  /** ConfirmDialog uses alertdialog; everything else uses dialog. */
  role?: "dialog" | "alertdialog";
};

/**
 * Shared modal shell: backdrop, Esc, aria wiring, initial focus and the exit
 * fade. Keeps each caller's existing class names so no styling changes are needed.
 *
 * Exit: Esc / backdrop / requestClose set data-state="closing" on the backdrop
 * and panel, wait DIALOG_EXIT_MS, then call onClose. If onClose is refused by a
 * caller guard and the shell is still mounted, the closing state is cleared so
 * the dialog comes back instead of staying invisible.
 */
export function DialogShell({
  children,
  onClose,
  beforeClose,
  className,
  dialogClassName,
  returnFocusTo,
  label,
  labelledBy,
  describedBy,
  role = "dialog",
}: DialogShellProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const beforeCloseRef = useRef(beforeClose);
  const mountedRef = useRef(false);
  const closingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    beforeCloseRef.current = beforeClose;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current || beforeCloseRef.current?.() === false) return;
    closingRef.current = true;
    if (prefersReducedMotion()) {
      onCloseRef.current();
      // A refused close (busy guard) must leave the dialog closable again.
      if (mountedRef.current) closingRef.current = false;
      return;
    }
    setClosing(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onCloseRef.current();
      if (mountedRef.current) {
        // Still mounted: the caller refused the close (busy guard). Undo the fade.
        closingRef.current = false;
        setClosing(false);
      }
    }, DIALOG_EXIT_MS);
  }, []);

  useModalFocus(dialogRef, requestClose, returnFocusTo);

  const state = closing ? "closing" : undefined;

  const node = (
    <div
      className={className}
      data-state={state}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        className={dialogClassName}
        data-state={state}
        role={role}
        aria-modal="true"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <DialogCloseContext.Provider value={requestClose}>{children}</DialogCloseContext.Provider>
      </div>
    </div>
  );

  // Portal to document.body so modals mounted inside Composer / SessionView /
  // ContextPanel are never trapped behind workspace-titlebar or rail stacking contexts.
  return typeof document !== "undefined" ? createPortal(node, document.body) : node;
}

const MODAL = '[aria-modal="true"][role="dialog"], [aria-modal="true"][role="alertdialog"]';
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]';

/** Preserve focus across nested shells and custom approval windows. Resolve the top
 * modal on each keydown: child portals also mount when the parent effect hasn't run. */
export function useModalFocus(dialogRef: React.RefObject<HTMLElement>, onEscape?: () => void, returnFocusTo?: HTMLElement | null) {
  // Capture before any autoFocus in the portal steals the active element.
  const [origin] = useState(() => returnFocusTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const topDialog = () => {
      const modals = document.querySelectorAll(MODAL);
      return modals[modals.length - 1];
    };
    const isTop = () => topDialog() === dialog;
    if (isTop() && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          (event.key !== "Tab" && event.key !== "Escape") || !isTop()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) onEscape?.();
        return;
      }
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el =>
        el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") &&
        el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
        event.preventDefault();
        (items[event.shiftKey ? items.length - 1 : 0] ?? dialog).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (!origin) return;
      // A confirmation and its parent can unmount together. Resolve the remaining
      // dialog after both portals are gone, then restore only inside that scope.
      queueMicrotask(() => {
        if (dialog.isConnected || !origin.isConnected || document.activeElement !== document.body) return;
        const top = topDialog();
        if (!top || top.contains(origin)) origin.focus({ preventScroll: true });
      });
    };
  }, [dialogRef, onEscape, origin]);
}
