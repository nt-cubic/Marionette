import { useState } from "react";
import { resolveToolImagePath, type ToolImageRef } from "../lib/toolBody";
import { imagePreviewStyle, useLocalImage } from "../lib/localImageCache";
import { ImageLightbox } from "./ImageLightbox";

type ToolImageStripProps = {
  images: ToolImageRef[];
  /** Session working directory — relative tool paths resolve against it. */
  cwd?: string | null;
};

/**
 * Images a tool actually looked at. Read cards used to show only the path, so
 * "the model saw this screenshot" was invisible in the transcript.
 */
export function ToolImageStrip({ images, cwd }: ToolImageStripProps) {
  if (images.length === 0) return null;
  return (
    <div className="tool-images">
      {images.map((image) => (
        <ToolImageThumb
          key={image.kind === "data" ? image.label : image.path}
          image={image}
          cwd={cwd}
        />
      ))}
    </div>
  );
}

function ToolImageThumb({ image, cwd }: { image: ToolImageRef; cwd?: string | null }) {
  const resolvedPath = image.kind === "data" ? null : resolveToolImagePath(image.path, cwd);
  const local = useLocalImage(resolvedPath);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const src = image.kind === "data" ? image.dataUrl : local.image?.src;
  const fullSrc = image.kind === "data" ? image.dataUrl : local.image?.fullSrc;
  const failed = broken || local.failed;

  const title = image.kind === "data" ? image.label : image.path;

  return (
    <div className="tool-image-card">
      <button
        type="button"
        className="tool-image-card__frame"
        style={imagePreviewStyle(local.dimensions, 260, 180, 13 / 9)}
        onClick={() => {
          if (src && !failed) setOpen(true);
        }}
        title={title}
      >
        {src && !failed && (
          <img
            src={src}
            alt={image.label}
            className="tool-image-card__img"
            decoding="async"
            onError={() => setBroken(true)}
          />
        )}
        {!src && !failed && <span className="tool-image-card__muted">…</span>}
        {failed && <span className="tool-image-card__error">{image.label}</span>}
      </button>
      <span className="tool-image-card__caption" title={title}>
        {image.label}
      </span>
      {open && fullSrc ? (
        <ImageLightbox
          src={fullSrc}
          alt={image.label}
          caption={title}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
