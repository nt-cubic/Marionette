import { useState } from "react";
import { useLocalImage } from "../lib/localImageCache";
import { resolveToolImagePath } from "../lib/toolBody";
import { ImageLightbox } from "./ImageLightbox";

const REMOTE_SRC = /^(?:https?|data|blob):/i;

type ToolImageThumbsProps = {
  srcs?: readonly string[] | null;
  /** Session working directory — relative paths are joined to it. */
  cwd?: string | null;
  max?: number;
  className?: string;
};

/** Film-cell thumbs on tool / activity rows. */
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
  const { image, failed } = useLocalImage(remote ? null : resolved);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  if (failed || broken) return null;
  // The cell keeps its place while the preview is on its way.
  const display = remote ? resolved : image?.src;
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
        {display ? (
          <img
            src={display}
            alt=""
            decoding="async"
            draggable={false}
            onError={() => setBroken(true)}
          />
        ) : null}
      </button>
      {open && display ? (
        <ImageLightbox
          src={(remote ? resolved : image?.fullSrc) ?? ""}
          alt=""
          caption={resolved}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
