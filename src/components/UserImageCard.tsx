import { useState } from "react";
import type { ImageAttachment, ImageMark } from "../lib/imageAttachments";
import { imagePreviewStyle, useLocalImage } from "../lib/localImageCache";
import { ImageLightbox } from "./ImageLightbox";

type UserImageCardProps = {
  attachments: ImageAttachment[];
};

/** Renders sent image attachments with mark overlays on a You card. */
export function UserImageCard({ attachments }: UserImageCardProps) {
  if (!attachments.length) return null;
  return (
    <div className="user-images">
      {attachments.map((att) => (
        <UserImageThumb key={att.id} attachment={att} />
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

function UserImageThumb({ attachment }: { attachment: ImageAttachment }) {
  const { image, dimensions, failed: unreadable } = useLocalImage(attachment.path);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const failed = broken || unreadable;

  return (
    <div className="user-image-card">
      <button
        type="button"
        className="user-image-card__frame"
        style={imagePreviewStyle(dimensions, 260, 180, 13 / 9)}
        onClick={() => {
          if (image && !failed) setOpen(true);
        }}
        title={attachment.path}
      >
        {failed && <span className="user-image-card__error">{attachment.name}</span>}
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
      {open && image ? (
        <ImageLightbox
          src={image.fullSrc}
          alt={attachment.name}
          caption={attachment.path}
          onClose={() => setOpen(false)}
        >
          <AttachmentMarks marks={attachment.marks} />
        </ImageLightbox>
      ) : null}
    </div>
  );
}
