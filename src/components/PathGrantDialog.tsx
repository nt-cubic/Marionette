import { useRef } from "react";
import type { OutsidePath } from "../lib/api";
import { useT } from "../lib/i18n";
import { useModalFocus } from "./DialogShell";

export function PathGrantDialog({ paths, source, busy, onCancel, onConfirm }: {
  paths: OutsidePath[];
  source?: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  useModalFocus(root, onCancel);
  return (
    <div className="project-dialog-backdrop" role="presentation">
      <div ref={root} tabIndex={-1} className="project-dialog path-grant" role="dialog"
        aria-modal="true" aria-labelledby="path-grant-title" aria-describedby="path-grant-desc">
        <div className="project-dialog__header">
          <div>
            <strong id="path-grant-title">{t("app.pathGrantTitle")}</strong>
            {source && <span>{t("perm.fromSession", {label:source})}</span>}
            <span id="path-grant-desc">{t("perm.externalScope")}</span>
          </div>
        </div>
        <ul className="path-grant__list">
          {paths.map((item, index) => (
            <li key={index} title={item.path}>
              <code>{item.dir}</code>
              {!item.isDirectory && <span className="path-grant__from">
                {t("perm.externalName", { name: item.path.split(/[\\/]/).pop() ?? item.path })}
              </span>}
            </li>
          ))}
        </ul>
        <p className="path-grant__hint">{t("perm.externalNote")}</p>
        <div className="project-dialog__actions">
          <button type="button" className="project-dialog__cancel" disabled={busy} onClick={onCancel}>
            {t("app.cancelSend")}
          </button>
          <button type="button" className="project-dialog__submit" disabled={busy} onClick={onConfirm}>
            {busy ? t("app.authorizing") : t("app.authorizeAndSend")}
          </button>
        </div>
      </div>
    </div>
  );
}
