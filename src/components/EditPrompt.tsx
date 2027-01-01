import { useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PromptEdit } from "../app/usePromptEditors";
import { useT } from "../lib/i18n";
import { editedPrompt, promptParts, type UserPrompt } from "../lib/promptPresentation";
import type { UserMessageAnchor } from "../lib/messageEdit";
import { PromptDetails } from "./SentPrompt";
import { UserImageCard } from "./UserImageCard";

export function EditPrompt({ event, edit, running, onClose, onResend }: {
  event: UserPrompt;
  edit: PromptEdit;
  running: boolean;
  onClose: () => void;
  onResend: (anchor: UserMessageAnchor, text: string, keepLegacyHint: boolean) => Promise<boolean>;
}) {
  const t = useT();
  const helpId = useId();
  const original = useMemo(() => promptParts(event), [event]);
  const { draft, keepHint, busy } = useSyncExternalStore(edit.subscribe, edit.snapshot);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    if (!edit.opened) {
      edit.opened = true;
      field.focus();
    } else if (edit.selection) {
      const { start, end, direction } = edit.selection;
      field.setSelectionRange(start, end, direction);
      field.scrollTop = edit.selection.scrollTop;
    }
    return () => {
      // DOM selection can move without a React select event (IME, touch
      // handles, or a virtual row leaving the tree during selection).
      const { selectionStart: start, selectionEnd: end, selectionDirection: direction, scrollTop } = field;
      edit.selection = { start, end, direction, scrollTop };
    };
  }, [edit]);
  const cancel = () => {
    if (edit.snapshot().busy) return;
    const card = input.current?.closest("article");
    onClose();
    requestAnimationFrame(() => {
      if (card?.isConnected && document.activeElement === document.body) {
        card.querySelector<HTMLButtonElement>(".event-card__edit")?.focus({ preventScroll: true });
      }
    });
  };
  const legacy = !!original.hint && !event.promptTargets?.length;
  const details = useMemo(() => {
    if (!original.hint || legacy) return original;
    const updated = editedPrompt(event, edit.wire(draft));
    return promptParts({ text: updated.composed, attachments: updated.attachments, promptTargets: updated.targets });
  }, [edit, event, draft, legacy, original]);
  const canSend = !!(draft.trim() || event.attachments?.length || original.references.length);
  const submit = async () => {
    if (edit.snapshot().busy || running || !canSend) return;
    edit.update({ busy: true });
    try {
      if (await onResend(edit.anchor, edit.wire(draft.trim()), keepHint)) {
        onClose();
        return;
      }
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) input.current?.focus({ preventScroll: true });
      });
    } finally {
      edit.update({ busy: false });
    }
  };
  return <div className="event-card__edit-form" aria-busy={busy}>
    {event.attachments?.length ? <UserImageCard attachments={event.attachments}
      showComments={!!original.annotations} /> : null}
    <textarea
      ref={input}
      aria-label={t("edit.field")}
      aria-describedby={helpId}
      className="event-card__edit-input"
      value={draft}
      rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))}
      readOnly={busy}
      onChange={e => edit.update({ draft: e.target.value })}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat || busy) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopPropagation();
          void submit();
        }
      }}
    />
    {legacy && <label className="event-card__edit-legacy">
      <input type="checkbox" checked={keepHint} disabled={busy} onChange={e => edit.update({ keepHint: e.target.checked })} />
      {t("edit.legacyKeep")}
    </label>}
    <PromptDetails parts={details} />
    <p id={helpId} className="event-card__edit-hint" role="status">
      {running && !busy ? t("edit.busy") : t("edit.notice")}
      {!!(event.attachments?.length || original.references.length) && " " + t("edit.attachments")}
    </p>
    <div className="event-card__edit-actions">
      <button type="button" className="pill-action event-card__edit-cancel"
        disabled={busy} onClick={cancel}>{t("common.cancel")}</button>
      <button type="button" className="pill-action event-card__edit-confirm"
        disabled={busy || !canSend || running} onClick={() => void submit()}>
        {busy ? t("edit.sending") : <>{t("edit.confirm")}<kbd>Ctrl ↵</kbd></>}
      </button>
    </div>
  </div>;
}
