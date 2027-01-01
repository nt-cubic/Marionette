import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { TriangleAlert } from "lucide-react";
import { DialogShell, useDialogRequestClose } from "./DialogShell";
import { useT } from "../lib/i18n";

type ConfirmDialogProps = {
  /** Dialog title, e.g. "删除对话" */
  title: string;
  /** Highlighted target name shown under the title */
  itemName?: string;
  /** Explanation text, e.g. irreversibility notice */
  description?: ReactNode;
  confirmDisabled?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Danger (red) vs normal (accent) confirm button. Defaults to danger. */
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * In-app confirm window replacing `window.confirm`.
 * Native confirm blocks the WebView2 thread and looks foreign —
 * this reuses the existing `project-dialog` styling instead.
 */
export function ConfirmDialog({
  title,
  itemName,
  description,
  confirmDisabled,
  confirmLabel,
  cancelLabel,
  danger = true,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const t = useT();
  const confirmText = confirmLabel ?? t("common.delete");
  const cancelText = cancelLabel ?? t("common.cancel");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const details = [itemName && id + "-name", description && id + "-desc"].filter(Boolean).join(" ");

  // Focus "取消" by default so Enter doesn't accidentally delete.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  return (
    <DialogShell
      className="project-dialog-backdrop confirm-dialog-backdrop"
      dialogClassName={"project-dialog confirm-dialog" + (danger ? " is-danger" : "")}
      role="alertdialog"
      labelledBy={id}
      describedBy={details || undefined}
      onClose={onCancel}
    >
        <div className="project-dialog__header confirm-dialog__header">
          <span className="confirm-dialog__icon" aria-hidden>
            <TriangleAlert size={16} />
          </span>
          <div>
            <strong id={id}>{title}</strong>
            {itemName && (
              <span id={id + "-name"} className="confirm-dialog__item" title={itemName} dir="auto">
                “{itemName}”
              </span>
            )}
          </div>
        </div>
        {description && <p id={id + "-desc"} className="confirm-dialog__desc">{description}</p>}
        <div className="project-dialog__actions">
          <ConfirmCancelButton buttonRef={cancelRef} label={cancelText} onCancel={onCancel} />
          <button
            type="button"
            className={
              danger
                ? "project-dialog__submit project-dialog__submit--danger"
                : "project-dialog__submit"
            }
            disabled={confirmDisabled}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
    </DialogShell>
  );
}

/** Cancel goes through the shell's exit fade (same path as Esc / backdrop). */
function ConfirmCancelButton({
  buttonRef,
  label,
  onCancel,
}: {
  buttonRef: RefObject<HTMLButtonElement>;
  label: string;
  onCancel: () => void;
}) {
  const requestClose = useDialogRequestClose();
  return (
    <button
      ref={buttonRef}
      type="button"
      className="project-dialog__cancel"
      onClick={() => (requestClose ? requestClose() : onCancel())}
    >
      {label}
    </button>
  );
}
