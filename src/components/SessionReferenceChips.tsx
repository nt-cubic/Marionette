import { useState } from "react";
import { MessagesSquare, X } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import { useLocale, useT } from "../lib/i18n";
import { sessionTime } from "../lib/localDates";
import { formatByteSize } from "../lib/pastedTextFold";
import {
  guardSessionReferencePaths,
  type SessionReferenceChipState,
  type SessionReferenceTarget,
} from "../lib/sessionReferenceChip";
import { DialogShell, useDialogRequestClose } from "./DialogShell";

type Props = {
  chips: SessionReferenceChipState[];
  onRemove: (target: SessionReferenceTarget) => void;
  onRetry: (chip: SessionReferenceChipState) => void;
};

function PreviewClose() {
  const t = useT();
  const close = useDialogRequestClose();
  return (
    <button type="button" className="project-dialog__close" onClick={() => close?.()}
      title={t("common.close")} aria-label={t("common.close")}>
      <X size={15} aria-hidden />
    </button>
  );
}

// Quoting history never fetches Markdown images or gives paths, URLs or
// embedded HTML interactive behavior. The guarded send text stays available.
const previewElements: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt, src }) => <span>{alt || src}</span>,
};

function Excerpt({ snapshot, counts }: {
  snapshot: NonNullable<SessionReferenceChipState["snapshot"]>;
  counts: string;
}) {
  const t = useT();
  const locale = useLocale();
  const [showRaw, setShowRaw] = useState(false);
  const parts = snapshot.preview;
  const raw = showRaw || !parts?.length;
  return (
    <>
      <div className="reference-preview__bar">
        <div className="reference-preview__counts">{counts}</div>
        {Boolean(parts?.length) && (
          <div role="group" aria-label={t("reference.source")}>
            <button type="button" aria-pressed={!raw} onClick={() => setShowRaw(false)}>
              {t("reference.quoted")}
            </button>
            <button type="button" aria-pressed={raw} onClick={() => setShowRaw(true)}>
              {t("reference.fullText")}
            </button>
          </div>
        )}
      </div>
      {raw ? (
        <pre aria-label={t("reference.fullText")} tabIndex={0}
          className="reference-preview__raw custom-scrollbar">{guardSessionReferencePaths(snapshot.text)}</pre>
      ) : (
        <div className="reference-preview__body custom-scrollbar" role="region" tabIndex={0}
          aria-label={t("reference.quoted")}>
          {parts.map(part => {
            const body = snapshot.text.slice(part.from, part.to);
            if (part.kind === "outside") return <p key={part.from} className="reference-preview__gap">{t("reference.outside")}</p>;
            const time = sessionTime(part.time, locale);
            return (
              <article key={part.from} data-kind={part.kind}>
                <header>
                  <strong>{t(`reference.${part.kind}`)}</strong>
                  {time && <span>{time}</span>}
                </header>
                {part.kind === "answer"
                  ? <ReactMarkdown remarkPlugins={[remarkBreaks]} components={previewElements}>{body}</ReactMarkdown>
                  : <div className="reference-preview__plain" dir="auto">{body}</div>}
              </article>
            );
          })}
        </div>
      )}
      <span className="reference-preview__foot">{t("reference.about")}</span>
    </>
  );
}

export function SessionReferenceChips({ chips, onRemove, onRetry }: Props) {
  const t = useT();
  const [preview, setPreview] = useState<SessionReferenceChipState | null>(null);
  if (!chips.length) return null;
  return (
    <div className="composer-references custom-scrollbar">
      {chips.map((chip) => {
        const label = chip.snapshot?.metadata.label || chip.target.label || chip.target.sessionId;
        const counts = chip.snapshot?.truncation;
        const ready = chip.status === "ready" && !!counts;
        const details = counts && t("composer.sessionReferenceCounts", {
          turns: counts.turnsKept, tools: counts.toolOutcomesKept, size: formatByteSize(counts.bytes),
        });
        const badge = ready
          ? counts.truncated ? t("reference.partial")
            : counts.turnsKept ? t("reference.turns", { count: counts.turnsKept }) : formatByteSize(counts.bytes)
          : chip.status === "loading" ? t("composer.sessionReferenceLoading")
          : chip.error === "desktop_required" ? t("composer.sessionReferenceErrorDesktop")
          : chip.error === "not_found" ? t("composer.sessionReferenceErrorNotFound")
          : chip.error === "empty" ? t("reference.empty")
          : chip.error === "needs_reload" ? t("reference.reload")
          : t("composer.sessionReferenceErrorReadFailed");
        const title = [label, details || badge, ready ? t("reference.inspect") : chip.errorDetail]
          .filter(Boolean).join("\n");
        return (
          <div key={chip.target.sessionId} className="composer__attachment-pill composer__attachment-pill--session"
            data-status={chip.status} title={title}>
            <button type="button" className="composer__attachment-main" disabled={!ready}
              aria-haspopup={ready ? "dialog" : undefined}
              aria-label={t(ready ? "reference.preview" : "composer.sessionReferenceChip", { label })}
              onClick={() => setPreview(chip)}>
              <MessagesSquare size={14} aria-hidden />
              <span className="composer__attachment-name">{label}</span>
            </button>
            <span role="status" className="composer__attachment-badge">{badge}</span>
            {chip.status === "error" && chip.error !== "desktop_required" && (
              <button type="button" className="composer__attachment-retry"
                aria-label={t("reference.retry", { label })} onClick={() => onRetry(chip)}>
                {t("common.retry")}
              </button>
            )}
            <button type="button" className="composer__attachment-x"
              title={t("composer.sessionReferenceRemove", { label })}
              aria-label={t("composer.sessionReferenceRemove", { label })}
              onClick={() => onRemove(chip.target)}>
              <X size={13} aria-hidden />
            </button>
            {preview === chip && ready && chip.snapshot && (
              <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog reference-preview"
                label={t("reference.preview", { label })} onClose={() => setPreview(null)}>
                <header className="project-dialog__header">
                  <MessagesSquare size={16} aria-hidden />
                  <strong title={label}>{label}</strong>
                  <PreviewClose />
                </header>
                <Excerpt snapshot={chip.snapshot}
                  counts={counts.truncated ? t("composer.sessionReferenceTruncated", { counts: details }) : details!} />
              </DialogShell>
            )}
          </div>
        );
      })}
    </div>
  );
}
