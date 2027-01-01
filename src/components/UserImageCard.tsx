import { useState } from "react";
import { useT } from "../lib/i18n";
import type { ImageAttachment, ImageMark } from "../lib/imageAttachments";
import { imagePreviewStyle, useLocalImage } from "../lib/localImageCache";
import { ImageLightbox } from "./ImageLightbox";

type UserImageCardProps = {
  attachments: ImageAttachment[];
  preview?: number | null;
  onPreview?: (index: number | null) => void;
  showComments?: boolean;
};

/** Use the same ordinal as the editor and the image blocks sent over ACP. */
export function UserImageCard({ attachments, preview, onPreview, showComments }: UserImageCardProps) {
  const [localPreview, setLocalPreview] = useState<number | null>(null);
  if (!attachments.length) return null;
  const display = onPreview ?? setLocalPreview;
  return (
    <div className={"user-images" + (attachments.length > 1 ? " has-many" : "")}>
      {attachments.map((att, index) => (
        <UserImageThumb key={att.id ?? index} attachment={att} index={index}
          open={(onPreview ? preview : localPreview) === index}
          showComments={showComments} onPreview={display} />
      ))}
    </div>
  );
}

function AttachmentMarks({ marks }: { marks?: ImageMark[] }) {
  // Older transcripts can carry path/name attachments without the marks field.
  if (!marks?.length) return null;
  return (
    <span className="user-image-card__overlay" aria-hidden>
      {marks.map((m, i) =>
        m.kind === "point" ? (
          <span
            key={m.id}
            className="user-image-card__point"
            style={{ left: `${m.nx * 100}%`, top: `${m.ny * 100}%` }}
            title={m.comment}
          >
            {i + 1}
          </span>
        ) : (
          <span
            key={m.id}
            className="user-image-card__rect"
            style={{
              left: `${m.nx * 100}%`,
              top: `${m.ny * 100}%`,
              width: `${m.nw * 100}%`,
              height: `${m.nh * 100}%`,
            }}
            title={m.comment}
          >
            <span className="user-image-card__rect-label">{i + 1}</span>
          </span>
        ),
      )}
    </span>
  );
}

function UserImageThumb({ attachment, index, open, onPreview, showComments }: {
  attachment: ImageAttachment;
  index: number;
  open: boolean;
  onPreview: (index: number | null) => void;
  showComments?: boolean;
}) {
  const t = useT();
  const label = t("composer.inlineImage", { n: index + 1 });
  const { image, dimensions, failed: unreadable } = useLocalImage(attachment.path);
  const [broken, setBroken] = useState(false);
  const failed = broken || unreadable;

  return (
    <div className="user-image-card">
      <button
        type="button"
        className="user-image-card__frame"
        style={imagePreviewStyle(dimensions, 260, 180, 13 / 9)}
        onClick={() => onPreview(index)}
        aria-label={t("prompt.viewImage", { label })}
        title={failed ? t("md.imageReadFailed") : attachment.name}
      >
        <span className="user-image-card__index" aria-hidden>#{index + 1}</span>
        {failed && <span className="user-image-card__error">{t("md.imageReadFailed")}</span>}
        {!failed && !image && <span className="user-image-card__muted">…</span>}
        {image && !failed && (
          <>
            <img
              src={image.src}
              alt={attachment.name}
              className="user-image-card__img"
              decoding="async"
              onError={() => setBroken(true)}
            />
            <AttachmentMarks marks={attachment.marks} />
          </>
        )}
      </button>
      {showComments && attachment.marks?.map((m, i) => (
        <button key={m.id ?? i} type="button" className="user-image-card__comment" onClick={() => onPreview(index)}>
          <span>{i + 1}</span>{m.comment}
        </button>
      ))}
      {open && image && !failed ? (
        <ImageLightbox
          src={image.fullSrc}
          alt={label}
          caption={[label, ...(attachment.marks ?? []).map((m, i) => `${i + 1}. ${m.comment}`)].join(" · ")}
          onClose={() => onPreview(null)}
        >
          <AttachmentMarks marks={attachment.marks} />
        </ImageLightbox>
      ) : open && failed ? (
        <span role="status" className="user-image-card__error">{attachment.name}</span>
      ) : null}
    </div>
  );
}
