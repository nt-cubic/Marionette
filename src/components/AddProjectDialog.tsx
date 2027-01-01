import { useRef, useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { pickFolderStrict } from "../lib/api";
import { useT } from "../lib/i18n";
import { projectFolderPath } from "../lib/projectLifecycle";
import { useModalFocus } from "./DialogShell";

type AddError = "project.readFailed" | "project.chatFailed" | "project.inUse";
type Failure = AddError | "project.notFolder" | "project.unreachable" | "project.noAccess" | "project.pickFailed" | "project.addFailed";

function folderError(error: unknown): Failure {
  const message = String(error);
  if (/Project path must be a directory/i.test(message)) return "project.notFolder";
  if (/Create \.marionette|os error 5\b|permission denied|access is denied/i.test(message)) return "project.noAccess";
  if (/Project path is not accessible|os error [23]\b/i.test(message)) return "project.unreachable";
  return "project.addFailed";
}

export function AddProjectDialog({ onAdd, onBusy, onClose }: {
  onAdd: (folder: string) => Promise<AddError | void>;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState("");
  const [error, setError] = useState<Failure | null>(null);
  const [phase, setPhase] = useState<"pick" | "open" | null>(null);
  const locked = useRef(false);
  const close = () => { if (!locked.current) onClose(); };
  useModalFocus(root, close);
  const folder = projectFolderPath(path);

  const run = async (action: "pick" | "open") => {
    if (locked.current || (action === "open" && !folder)) return;
    locked.current = true;
    onBusy(true);
    setPhase(action);
    setError(null);
    let opened = false;
    try {
      if (action === "pick") {
        const picked = await pickFolderStrict();
        if (picked) setPath(picked);
      } else {
        const failure = await onAdd(folder);
        if (failure) setError(failure);
        else {
          opened = true;
          onClose();
        }
      }
    } catch (cause) {
      setError(action === "pick" ? "project.pickFailed" : folderError(cause));
    } finally {
      locked.current = false;
      onBusy(false);
      setPhase(null);
      if (!opened) requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    }
  };

  return <div className="project-dialog-backdrop" role="presentation"
    onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <form ref={root} className="project-dialog project-open" role="dialog" aria-modal="true"
      aria-labelledby="project-dialog-title" aria-busy={!!phase} tabIndex={-1}
      onSubmit={event => { event.preventDefault(); void run("open"); }}>
      <div className="project-dialog__header">
        <strong id="project-dialog-title">{t("v2dialogs.addProject")}</strong>
        <button className="project-dialog__close" type="button" title={t("common.close")}
          aria-label={t("common.close")} onClick={close} disabled={!!phase}><X size={14} /></button>
      </div>
      <div className="project-dialog__field">
        <label htmlFor="project-path">{t("v2dialogs.folder")}</label>
        <div className="project-dialog__path-row">
          <input id="project-path" ref={field} autoFocus readOnly={!!phase}
            value={path} aria-invalid={!!error && error !== "project.pickFailed"} aria-describedby={error ? "project-path-error" : "project-path-help"}
            onChange={event => { setPath(event.target.value); setError(null); }}
            placeholder={t("project.pathPlaceholder")} spellCheck={false} autoComplete="off" />
          <button type="button" className="project-dialog__browse" disabled={!!phase} onClick={() => void run("pick")}>
            <FolderOpen size={15} strokeWidth={1.6} aria-hidden="true" />
            <span>{t("v2dialogs.browse")}</span>
          </button>
        </div>
      </div>
      {error ? <p className="project-dialog__error" id="project-path-error" role="alert">{t(error)}</p>
        : <p className="project-dialog__helper" id="project-path-help">{t("project.pathHelp")}</p>}
      <div className="project-dialog__actions">
        <button type="button" className="project-dialog__cancel" onClick={close} disabled={!!phase}>{t("common.cancel")}</button>
        <button type="submit" className="project-dialog__submit" disabled={!!phase || !folder}>
          {t(phase === "open" ? "v2dialogs.adding" : "v2dialogs.add")}
        </button>
      </div>
    </form>
  </div>;
}
