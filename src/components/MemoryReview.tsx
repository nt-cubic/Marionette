import { useEffect, useId, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { destination, MemoryScopeSelect } from "./MemoryScope";
import { type MemoryStore, type GroupDraft, spaceDraft, memoryAdd, memoryDistill, memoryDistillPreview, memoryDistillRoutes, type MemoryRoutes } from "../lib/api";
import { useT } from "../lib/i18n";
import { showToast } from "../lib/toast";
import { DialogShell } from "./DialogShell";
import { ConfirmDialog } from "./ConfirmDialog";

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Local excerpt → an explicit, editable request → review the result before
 * committing it to shared memory. Saving the excerpt can skip inference. */
export function MemoryReview({ session, current, onClose, onSaved, onDraft, store, manual = false }: {
  store?: MemoryStore;
  manual?: boolean;
  onDraft?: (draft: GroupDraft) => void;
  session: string;
  current?: string | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const t = useT();
  const id = useId();
  // Freeze the owner when opening. Never send a stale form to a new group.
  const [owner, setOwner] = useState(store);
  const [target, setTarget] = useState(() => owner ? destination(owner) : undefined);
  const [title, setTitle] = useState("");
  const [preview, setPreview] = useState<string | null>(manual ? "" : null);
  const [draft, setDraft] = useState<string | null>(manual ? "" : null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [routes, setRoutes] = useState<MemoryRoutes>({ models: [], preferred: null });
  const [model, setModel] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const running = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const sending = draft === null;
  const changedSession = session !== current;
  const checkingOwner = !changedSession && !!owner?.active && !store?.active;
  const moved = !changedSession && !!owner?.active && !!store?.active && (
    (owner.active.projectId ?? null) !== (store.active.projectId ?? null) ||
    (owner.active.spaceId ?? null) !== (store.active.spaceId ?? null)
  );
  const stale = changedSession || moved || checkingOwner;
  const none = !manual && !sending && draft === "";
  const valid = !!text.trim() && (!sending || Array.from(text).length <= 18000);

  useEffect(() => {
    if (manual) return;
    let cancelled = false;
    setError("");
    memoryDistillPreview(session).then(({ excerpt, routes }) => {
      if (cancelled) return;
      setRoutes(routes);
      setModel(routes.preferred ?? "");
      setPreview(excerpt);
      setText(excerpt);
    }).catch(reason => {
      if (!cancelled) setError(errorText(reason));
    });
    return () => { cancelled = true; };
  }, [session, attempt, manual]);

  useEffect(() => {
    if (preview !== null && editor.current) {
      editor.current.focus();
      editor.current.setSelectionRange(0, 0);
      editor.current.scrollTop = 0;
    }
  }, [preview, sending]);

  const close = () => {
    if (running.current) return;
    if (title || text !== (draft ?? preview ?? "")) setConfirm(true);
    else onClose();
  };
  const refresh = async () => {
    if (refreshing || busy || stale) return;
    setRefreshing(true);
    setError("");
    try {
      const next = await memoryDistillRoutes();
      setRoutes(next);
      setModel(previous => next.models.includes(previous) ? previous : "");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setRefreshing(false);
    }
  };
  const submit = async (direct = false) => {
    if (sending && !direct && (!model || refreshing || !routes.models.includes(model))) return;
    if (running.current || !valid || stale || none || preview === null) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (sending && !direct) {
        if (onDraft) {
          onDraft(await spaceDraft(text, model));
          return;
        }
        const reply = (await memoryDistill(text, model)).draft.trim();
        const suggested = reply === "NONE" ? "" : reply;
        setDraft(suggested);
        setText(suggested);
      } else {
        const date = new Date().toISOString().slice(0, 10);
        await memoryAdd(title.trim() || (manual ? text.trim().split(/\r?\n/)[0]!.slice(0, 40)
          : t("memory.sessionNotesTitle", { date })), text, manual ? "manual" : "session", target);
        showToast({ text: t("share.saved"), tone: "info" });
        onSaved?.();
        onClose();
      }
    } catch (reason) {
      // Keep exactly what the user edited. A save retry is local only.
      setError(errorText(reason));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const status = manual ? t("notes.newHint") : onDraft ? t("space.draftPreview") : sending ? t("share.previewScope") : none ? t("share.noDraft") : t("share.draftHint");
  return <>
    <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog memory-review"
      labelledBy={id} describedBy={id + "-scope"} onClose={close}>
      <h2 id={id}>{manual ? t("notes.new") : onDraft ? t("space.extract") : sending ? t("share.previewTitle") : t("share.draftTitle")}</h2>
      <p id={id + "-scope"}>{status}</p>
      {preview === null && !error && <p role="status">{t("share.checking")}</p>}
      {!sending && !none && <input type="text" className="panel-form__input" maxLength={160}
        placeholder={t("notes.optionalTitle")} aria-label={t("share.memoryTitle")} readOnly={busy}
        value={title} onChange={e => setTitle(e.target.value)} />}
      {preview !== null && !none && <textarea ref={editor} className="panel-form__input custom-scrollbar"
        aria-label={sending ? t("share.previewText") : t("share.memoryBody")}
        spellCheck={false} readOnly={busy} value={text} onChange={e => setText(e.target.value)} />}
      {sending && preview !== null && <div className="memory-review__target">
        <label htmlFor={id + "-model"}>{t("share.model")}</label>
        <select id={id + "-model"} className="panel-form__input" title={model} disabled={busy || refreshing || stale}
          value={model} onChange={e => { setError(""); setModel(e.target.value); }}>
          <option value="">{t(routes.models.length ? "share.selectModel" : "share.noModels")}</option>
          {routes.models.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <button type="button" className="memory-review__refresh" title={t("share.refreshModels")}
          aria-label={t("share.refreshModels")} onClick={() => void refresh()} disabled={refreshing || busy || stale}>
          <RefreshCw className={refreshing ? "is-spinning" : undefined} size={14} />
        </button>
      </div>}
      {!onDraft && target && owner?.active && !none && <MemoryScopeSelect
        store={owner} target={target} onChange={setTarget} busy={busy || stale} />}
      {checkingOwner && <p role="status">{t("share.checking")}</p>}
      {moved && store && <div>
        <p role="alert">{t("notes.moved")}</p>
        <button type="button" className="pill-action" disabled={busy} onClick={() => {
          setOwner(store);
          setTarget(destination(store));
          setError("");
        }}>{t("notes.reviewScope")}</button>
      </div>}
      {(changedSession || (error && !moved)) && <p role="alert">{changedSession ? t("share.changedSession") : error}</p>}
      <div className="project-dialog__actions">
        <button type="button" className="project-dialog__cancel" disabled={busy} onClick={close}>
          {none ? t("common.close") : t("common.cancel")}
        </button>
        {preview === null && error && !stale &&
          <button type="button" className="project-dialog__submit" onClick={() => setAttempt(n => n + 1)}>{t("common.retry")}</button>}
        {sending && !onDraft && preview !== null && <button type="button" className="project-dialog__cancel memory-review__direct"
          disabled={busy || !valid || stale} onClick={() => void submit(true)}>{t("share.directSave")}</button>}
        {preview !== null && !none && <button type="button" className="project-dialog__submit"
          disabled={busy || !valid || stale || (sending && (!model || refreshing))} onClick={() => void submit()}>
          {sending ? (busy ? t("memory.distilling") : t("share.sendExcerpt")) : t("memory.saveAsMemory")}
        </button>}
      </div>
    </DialogShell>
    {confirm && <ConfirmDialog title={t("share.discardTitle")} confirmLabel={t("share.discardChanges")}
      cancelLabel={t("share.keepEditing")} onConfirm={onClose} onCancel={() => setConfirm(false)} />}
  </>;
}
