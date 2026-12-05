import { useEffect, useState } from "react";
import { isTauriRuntime } from "../lib/api";
import { resolveToolImagePath, type ToolImageRef } from "../lib/toolBody";
import {
  imagePreviewStyle,
  loadLocalImage,
  peekImageDimensions,
  peekLocalImage,
  rememberImageDimensions,
  type ImageDimensions,
} from "../lib/localImageCache";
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
  const [dataUrl, setDataUrl] = useState<string | null>(() => {
    if (image.kind === "data") return image.dataUrl;
    return resolvedPath ? peekLocalImage(resolvedPath)?.dataUrl ?? null : null;
  });
  const [dimensions, setDimensions] = useState<ImageDimensions | null>(() =>
    resolvedPath ? peekImageDimensions(resolvedPath) ?? null : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (image.kind === "data") {
      setDataUrl(image.dataUrl);
      setError(null);
      return;
    }
    let cancelled = false;
    setError(null);
    if (!isTauriRuntime()) {
      setError("preview unavailable");
      return;
    }
    const cached = peekLocalImage(resolvedPath ?? "");
    if (cached) {
      setDataUrl(cached.dataUrl);
      if (cached.width && cached.height) {
        setDimensions({ width: cached.width, height: cached.height });
      }
      return;
    }
    setDataUrl(null);
    void loadLocalImage(resolvedPath ?? "")
      .then((res) => {
        if (cancelled) return;
        setDataUrl(res.dataUrl);
        if (res.width && res.height) {
          setDimensions({ width: res.width, height: res.height });
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [image, resolvedPath]);

  const title = image.kind === "data" ? image.label : image.path;

  return (
    <div className="tool-image-card">
      <button
        type="button"
        className="tool-image-card__frame"
        style={imagePreviewStyle(dimensions ?? undefined, 260, 180, 13 / 9)}
        onClick={() => {
          if (dataUrl) setOpen(true);
        }}
        title={title}
      >
        {dataUrl && (
          <img
            src={dataUrl}
            alt={image.label}
            className="tool-image-card__img"
            onLoad={(event) => {
              if (!resolvedPath) return;
              const width = event.currentTarget.naturalWidth;
              const height = event.currentTarget.naturalHeight;
              setDimensions({ width, height });
              rememberImageDimensions(resolvedPath, width, height);
            }}
            onError={() => {
              setDataUrl(null);
              setError(image.label);
            }}
          />
        )}
        {!dataUrl && !error && <span className="tool-image-card__muted">…</span>}
        {error && <span className="tool-image-card__error">{image.label}</span>}
      </button>
      <span className="tool-image-card__caption" title={title}>
        {image.label}
      </span>
      {open && dataUrl ? (
        <ImageLightbox
          src={dataUrl}
          alt={image.label}
          caption={title}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
