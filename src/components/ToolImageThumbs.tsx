import { useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../lib/api";
import { resolveToolImagePath } from "../lib/toolBody";
import {
  loadLocalImage,
  peekLocalImage,
} from "../lib/localImageCache";
import { ImageLightbox } from "./ImageLightbox";

const REMOTE_SRC = /^(?:https?|data|blob):/i;

type ToolImageThumbsProps = {
  srcs?: readonly string[] | null;
  /** Session working directory — relative paths are joined to it. */
  cwd?: string | null;
  max?: number;
  className?: string;
};

/**
 * Film-cell thumbs on tool / activity rows. Local files go through the asset
 * protocol; the Rust reader is only the fallback for a near-miss filename or
 * refused format.
 */
export function ToolImageThumbs({
  srcs,
  cwd,
  max = 3,
  className,
}: ToolImageThumbsProps) {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const src of srcs ?? []) {
    if (!src) continue;
    const key = src.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(src);
  }
  if (unique.length === 0) return null;
  const overflow = unique.length > max ? unique.length - (max - 1) : 0;
  const shown = overflow > 0 ? unique.slice(0, max - 1) : unique;
  return (
    <span className={className ? `tool-thumbs ${className}` : "tool-thumbs"}>
      {shown.map((src) => (
        <ToolThumb key={src} src={src} cwd={cwd} />
      ))}
      {overflow > 0 ? (
        <span className="tool-thumb tool-thumb--more" title={`${overflow} more`}>
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}

function ToolThumb({ src, cwd }: { src: string; cwd?: string | null }) {
  const remote = REMOTE_SRC.test(src);
  const resolved = remote ? src : resolveToolImagePath(src, cwd);
  const assetSrc =
    remote || !isTauriRuntime() ? (remote ? resolved : null) : convertFileSrc(resolved);
  const [fallback, setFallback] = useState<string | null>(() =>
    remote ? null : peekLocalImage(resolved)?.dataUrl ?? null,
  );
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const display = fallback ?? assetSrc;
  if (!display || hidden) return null;
  return (
    <>
      <button
        type="button"
        className="tool-thumb"
        title={resolved}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <img
          src={display}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => {
            if (remote || fallback) {
              setHidden(true);
              return;
            }
            setHidden(true);
            void loadLocalImage(resolved)
              .then((result) => {
                setFallback(result.dataUrl);
                setHidden(false);
              })
              .catch(() => setHidden(true));
          }}
        />
      </button>
      {open ? (
        <ImageLightbox
          src={display}
          alt=""
          caption={resolved}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
