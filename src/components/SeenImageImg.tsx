import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isTauriRuntime, readImageDataUrl } from "../lib/api";
import { getSeenImageThumbnail } from "../lib/seenImageThumbnails";

const REMOTE = /^(?:https?|data|blob):/i;

/**
 * <img> for a seen image: remote / data URLs as they are; local files through the
 * asset protocol (the browser lazy-loads and discards decoded bitmaps off-screen, so
 * hundreds of thumbnails stay cheap), with the Rust reader as the fallback for a
 * refused format. Renders an empty placeholder (`is-broken`) when nothing loads.
 */
export function SeenImageImg({
  src,
  className,
  alt = "",
  eager = false,
  thumbnail,
  cacheKey,
}: {
  src: string;
  className?: string;
  alt?: string;
  /** The big picture in the viewer loads right away; thumbnails are lazy. */
  eager?: boolean;
  /** Use the cached small raster instead of decoding the full original. */
  thumbnail?: { width: number; height: number };
  /** Changes when the source file itself changes, invalidating the front cache entry. */
  cacheKey?: string;
}) {
  const remote = REMOTE.test(src);
  const [fallback, setFallback] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [thumbSrc, setThumbSrc] = useState<string | null>(null);
  const [thumbPending, setThumbPending] = useState(Boolean(thumbnail));
  const [thumbFailed, setThumbFailed] = useState(false);
  const [thumbVisible, setThumbVisible] = useState(!thumbnail || eager);
  const hostRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!thumbnail || eager) {
      setThumbVisible(true);
      return;
    }
    setThumbVisible(false);
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver === "undefined") {
      setThumbVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setThumbVisible(true);
        observer.disconnect();
      },
      { rootMargin: "240px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [src, eager, Boolean(thumbnail)]);
  useEffect(() => {
    setFallback(null);
    setFailed(false);
    setThumbSrc(null);
    setThumbFailed(false);
    if (!thumbnail || remote || !isTauriRuntime()) {
      setThumbPending(false);
      return;
    }
    if (!thumbVisible) {
      setThumbPending(true);
      return;
    }
    let live = true;
    setThumbPending(true);
    void getSeenImageThumbnail(
      src,
      thumbnail.width,
      thumbnail.height,
      cacheKey,
    ).then((path) => {
      if (!live) return;
      setThumbSrc(path ? convertFileSrc(path) : null);
      setThumbPending(false);
    });
    return () => {
      live = false;
    };
  }, [src, remote, thumbnail?.width, thumbnail?.height, cacheKey, thumbVisible]);
  const direct = remote ? src : isTauriRuntime() ? convertFileSrc(src) : null;
  const display = fallback ?? (!thumbFailed ? thumbSrc : null) ?? (thumbPending ? null : direct);
  if (!display || failed) {
    return (
      <span
        ref={(node) => {
          hostRef.current = node;
        }}
        className={`${className ?? ""} ${failed ? "is-broken" : "is-loading"}`.trim()}
        aria-hidden="true"
      />
    );
  }
  return (
    <img
      ref={(node) => {
        hostRef.current = node;
      }}
      src={display}
      alt={alt}
      className={className}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={eager ? "high" : "low"}
      draggable={false}
      onError={() => {
        if (thumbSrc && display === thumbSrc) {
          setThumbFailed(true);
          return;
        }
        if (remote || fallback || !isTauriRuntime()) {
          setFailed(true);
          return;
        }
        void readImageDataUrl(src)
          .then((result) => setFallback(result.dataUrl))
          .catch(() => setFailed(true));
      }}
    />
  );
}
