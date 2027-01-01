import { useId, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import type { ComposerPrefill } from "../app/useComposerPrefill";
import { useT } from "../lib/i18n";

/** An incoming excerpt is not part of the message until explicitly added. */
export function ComposerIncoming({ request, disabled, onResolve, onFindModel, empty }: {
  request: ComposerPrefill;
  disabled: boolean;
  empty: boolean;
  onFindModel?: (model: string) => void;
  onResolve: (add: boolean) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const images = request.attachments ?? [];
  return <div className="composer-incoming" onKeyDown={event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    event.preventDefault();
    if (expanded) setExpanded(false);
    else onResolve(false);
  }}>
    {request.notice && <div className="composer-incoming__note" role="status">{request.notice}</div>}
    {request.suggested && <div className="composer-incoming__note">
      <span>{t("links.modelHint", { name: request.suggested })}</span>
      {onFindModel && <button type="button" disabled={disabled} className="composer-incoming__add"
        onClick={() => onFindModel(request.suggested!)}>{t("links.findModel")}</button>}
    </div>}
    <div className="composer-incoming__row">
      <button type="button" className="composer-incoming__summary"
        aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
        <ChevronDown size={13} aria-hidden />
        <span role="status">{t("composer.incoming")}</span>
        {images.length > 0 && <span>{t("composer.incomingImages", { n: images.length })}</span>}
        <span className="composer-incoming__excerpt">{request.text.slice(0, 180)}</span>
      </button>
      <button type="button" className="composer-incoming__add" disabled={disabled}
        onClick={() => onResolve(true)}>{t(empty ? "composer.insertDraft" : "composer.append")}</button>
      <button type="button" className="composer-incoming__dismiss" title={t("composer.skipInsert")}
        aria-label={t("composer.skipInsert")} onClick={() => onResolve(false)}><X size={14} aria-hidden /></button>
    </div>
    <div id={id} className="composer-incoming__detail custom-scrollbar" hidden={!expanded} tabIndex={0}>
      {expanded && <>
        {request.text}
        {images.map(image => <div key={image.id}>{image.name}</div>)}
      </>}
    </div>
  </div>;
}
