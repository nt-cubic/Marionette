import { FolderOpen } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime, listWorkspaceRoots, revokeWorkspaceRoot } from "../lib/api";
import { useT } from "../lib/i18n";
import { showToast } from "../lib/toast";
import { ShareHeading, useShareGroup } from "./ShareHeading";

/** Keyed by the selected project, independent of MCP scanning. Even if the
 * project goes offline we can still review and revoke local authorizations. */
export function SharedFolders({ projectId, revision }: { projectId: string; revision?: string }) {
  const t = useT();
  const group = useShareGroup("folders");
  const [folders, setFolders] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const serial = useRef(0);
  const pending = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<string>("");
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root) return;
    if (confirm) {
      root.querySelector<HTMLButtonElement>(".shared-folder__decision button")?.focus();
    } else if (lastFocus.current) {
      const row = Array.from(root.querySelectorAll(".shared-folder")).find(
        el => el.querySelector(".shared-folder__path")?.textContent === lastFocus.current);
      row?.querySelector<HTMLButtonElement>("button")?.focus();
    }
    lastFocus.current = confirm;
  }, [confirm]);
  const load = useCallback(async () => {
    if (pending.current) return;
    const id = ++serial.current;
    try {
      const result = await listWorkspaceRoots(projectId);
      if (id !== serial.current) return;
      setFolders(result);
      setConfirm(current => result.includes(current) ? current : "");
      setError(false);
    } catch {
      if (id === serial.current) setError(true);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load, revision]);
  useEffect(() => {
    let live = true;
    const listener = isTauriRuntime() ? listen<string>("project-folders-changed", event => {
      if (live && event.payload === projectId) void load();
    }) : null;
    window.addEventListener("focus", load);
    return () => {
      live = false;
      serial.current++;
      window.removeEventListener("focus", load);
      void listener?.then(off => off()).catch(() => {});
    };
  }, [projectId, load]);

  const revoke = async (dir: string) => {
    if (pending.current) return;
    const id = ++serial.current;
    pending.current = true;
    setBusy(true);
    try {
      const result = await revokeWorkspaceRoot(projectId, dir);
      showToast({ tone: result.pending ? "info" : "ok", text: result.pending
        ? t("perm.folderPending", { count: result.pending }) : t("perm.folderRevoked") });
      if (id !== serial.current) return;
      if (panel.current?.contains(document.activeElement)) {
        const target = result.workspaceRoots.length ? panel.current.querySelector<HTMLButtonElement>(".share-toggle")
          : document.getElementById("context-tab-shared");
        target?.focus();
      }
      setFolders(result.workspaceRoots);
      setError(false);
      setConfirm("");
    } catch {
      showToast({ tone: "error", text: t("perm.revokeFailed") });
    } finally {
      pending.current = false;
      setBusy(false);
      if (id === serial.current) void load();
    }
  };
  if (!folders.length && !error) return null;
  return <div className="shared-folders" ref={panel}>
    {!!folders.length && <>
      <ShareHeading group={group} label={t("perm.folders")} summary={String(folders.length)} />
      <div className="share-details" id={group.bodyId} hidden={!group.open}>
        {folders.map(dir => <div className="shared-folder" key={dir} onKeyDown={e => {
          if (e.key === "Escape" && dir === confirm && !busy) {
            e.stopPropagation();
            setConfirm("");
          }
        }}>
          <FolderOpen size={15} aria-hidden />
          <span className="shared-folder__name" title={dir} dir="auto">{dir.split(/[\\/]/).filter(Boolean).pop() || dir}</span>
          {confirm !== dir ? <button type="button" className="folder-action" disabled={busy}
            aria-label={t("perm.folderRevokeFor", { dir })}
            onClick={() => setConfirm(dir)}>{t("perm.folderRevoke")}</button> : null}
          <span className="shared-folder__path" data-expanded={confirm === dir} title={dir} dir="auto">{dir}</span>
          {confirm === dir && <div className="shared-folder__decision">
            <p className="share-message">{t("perm.folderEffect")}</p>
            <div>
              <button className="folder-action" type="button" disabled={busy}
                onClick={() => setConfirm("")}>{t("common.cancel")}</button>
              <button className="folder-action" type="button" disabled={busy}
                aria-label={t("perm.folderConfirmFor", { dir })}
                onClick={() => void revoke(dir)}>{t("perm.folderConfirm")}</button>
            </div>
          </div>}
        </div>)}
        {!confirm && <p className="share-message">{t("perm.folderScope")}</p>}
      </div>
    </>}
    {error && <p className="share-message share-error" role="alert">
      {t("perm.folderReadFailed")} <button type="button" className="folder-action" onClick={load}>{t("common.retry")}</button>
    </p>}
  </div>;
}
