/** Image attachments + annotations for Composer pills and You cards. */

import { getLocale, translateFor } from "./i18n";

export type ImagePointAnnotation = {
  id: string;
  kind: "point";
  /** Normalized 0–1 relative to natural image size. */
  nx: number;
  ny: number;
  comment: string;
};

export type ImageRectAnnotation = {
  id: string;
  kind: "rect";
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  comment: string;
};

export type ImageMark = ImagePointAnnotation | ImageRectAnnotation;

export type ImageAttachment = {
  id: string;
  path: string;
  name: string;
  mimeType: string;
  marks: ImageMark[];
};

export type ImageCropRect = {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
};

export type ImageCropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const FULL_IMAGE_CROP: ImageCropRect = { nx: 0, ny: 0, nw: 1, nh: 1 };

const IMAGE_EXT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
]);

export function isImagePath(path: string): boolean {
  const base = stripFileUri(path).replace(/[/\\]+$/, "").split(/[/\\]/).pop() ?? path;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXT.has(base.slice(dot).toLowerCase());
}

/** `file:///D:/x.png` / `file://localhost/C:/x` → filesystem path. */
export function normalizeWindowsDrivePath(value: string): string {
  // Some agents add a leading slash to drive paths inside Markdown URLs.
  return value.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
}

export function stripFileUri(value: string): string {
  const trimmed = value.trim();
  if (!/^file:/i.test(trimmed)) return normalizeWindowsDrivePath(trimmed);
  const fromUrl = (url: URL): string => {
    let rest = decodeURIComponent(url.pathname);
    if (url.hostname && url.hostname.toLowerCase() !== "localhost") {
      rest = `//${url.hostname}${rest}`;
    }
    if (/^\/[a-zA-Z]:/.test(rest)) rest = rest.slice(1);
    else if (/^\/[a-zA-Z]\|/.test(rest)) rest = `${rest.charAt(1)}:${rest.slice(3)}`;
    return rest;
  };
  try {
    return normalizeWindowsDrivePath(fromUrl(new URL(trimmed)));
  } catch {
    // Non-standard `file://D:/x` (two slashes + drive) — strip manually.
    let rest = trimmed.replace(/^file:\/\//i, "").replace(/^file:/i, "");
    if (/^\/[a-zA-Z]:/.test(rest)) rest = rest.slice(1);
    try {
      rest = decodeURIComponent(rest);
    } catch {
      // keep the raw remainder
    }
    return normalizeWindowsDrivePath(rest);
  }
}

/** Stable comparison key for paths that may arrive as `file:///`, `D:/`, or `D:\\`. */
export function imagePathKey(path: string): string {
  return stripFileUri(path).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function pathFromToolInputJson(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const key of ["path", "filePath", "file_path", "uri"]) {
        const value = parsed[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  // Plain string: a real path (`D:\a.png`, `screenshot.png`), not `ls foo.png`.
  if (!isImagePath(trimmed)) return undefined;
  const base = trimmed.replace(/[/\\]+$/, "").split(/[/\\]/).pop() ?? trimmed;
  if (base !== trimmed) return trimmed;
  return /\s/.test(trimmed) ? undefined : trimmed;
}

/**
 * Image srcs a tool card can preview: ACP `images[]`, `locations` path, and
 * structured `rawInput` path fields. Never treats a shell command as a path.
 */
export function collectToolImageSrcs(event: {
  path?: string;
  input?: string;
  images?: string[];
}): string[] {
  const srcs: string[] = [];
  const add = (raw?: string) => {
    if (!raw) return;
    const src = stripFileUri(raw);
    if (!src || src.startsWith("data:")) return;
    const http = /^https?:\/\//i.test(src);
    if (!http && !isImagePath(src)) return;
    if (srcs.some((existing) => existing.replace(/\\/g, "/").toLowerCase() === src.replace(/\\/g, "/").toLowerCase())) {
      return;
    }
    srcs.push(src);
  };
  if (Array.isArray(event.images)) {
    for (const src of event.images) add(src);
  }
  add(event.path);
  add(pathFromToolInputJson(event.input ?? ""));
  return srcs;
}

export function mimeFromImagePath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

export function fileNameFromPath(path: string): string {
  return path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;
}

export function newAttachmentId(): string {
  return `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function newMarkId(): string {
  return `mk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function attachmentFromPath(path: string): ImageAttachment {
  return {
    id: newAttachmentId(),
    path,
    name: fileNameFromPath(path),
    mimeType: mimeFromImagePath(path),
    marks: [],
  };
}

/**
 * Composer attachment merge used by both file drops and “annotate from viewer”.
 * One path stays one pill; a newer annotation updates that pill instead of
 * producing a duplicate image block or a second numbered mark set.
 */
export function mergeImageAttachments(
  current: readonly ImageAttachment[],
  incoming: readonly ImageAttachment[],
): ImageAttachment[] {
  const next = [...current];
  const byPath = new Map(next.map((attachment, index) => [imagePathKey(attachment.path), index]));
  for (const attachment of incoming) {
    const key = imagePathKey(attachment.path);
    const existingIndex = byPath.get(key);
    if (existingIndex === undefined) {
      byPath.set(key, next.length);
      next.push({ ...attachment, marks: attachment.marks ?? [] });
      continue;
    }
    const existing = next[existingIndex]!;
    next[existingIndex] = {
      ...existing,
      ...attachment,
      id: existing.id,
      marks: attachment.marks ?? [],
    };
  }
  return next;
}

/** Text block for session/prompt describing marks on one or more images. */
export function formatImageMarksForSend(attachments: ImageAttachment[], locale = getLocale()): string {
  const blocks: string[] = [];
  let n = 0;
  for (const att of attachments) {
    if (!att.marks?.length) continue;
    for (const m of att.marks) {
      n += 1;
      if (m.kind === "point") {
        blocks.push(
          `${n}. ${att.name} @ (${m.nx.toFixed(3)}, ${m.ny.toFixed(3)})\n${translateFor(locale, "annotations.commentLine", { comment: m.comment.trim() })}`,
        );
      } else {
        blocks.push(
          `${n}. ${att.name} rect (${m.nx.toFixed(3)}, ${m.ny.toFixed(3)}, ${m.nw.toFixed(3)}×${m.nh.toFixed(3)})\n${translateFor(locale, "annotations.commentLine", { comment: m.comment.trim() })}`,
        );
      }
    }
  }
  return blocks.join("\n\n");
}

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function isFullImageCrop(rect: ImageCropRect, epsilon = 0.0005): boolean {
  return (
    Math.abs(rect.nx) <= epsilon &&
    Math.abs(rect.ny) <= epsilon &&
    Math.abs(rect.nw - 1) <= epsilon &&
    Math.abs(rect.nh - 1) <= epsilon
  );
}

/** Keep a normalized crop rectangle inside the image and above the minimum size. */
export function clampImageCropRect(rect: ImageCropRect, minSize = 0.01): ImageCropRect {
  const min = Math.min(1, Math.max(0.001, minSize));
  let nx = clamp01(rect.nx);
  let ny = clamp01(rect.ny);
  const nw = Math.min(1, Math.max(min, Number.isFinite(rect.nw) ? rect.nw : 1));
  const nh = Math.min(1, Math.max(min, Number.isFinite(rect.nh) ? rect.nh : 1));
  if (nx + nw > 1) nx = Math.max(0, 1 - nw);
  if (ny + nh > 1) ny = Math.max(0, 1 - nh);
  return { nx, ny, nw, nh };
}

/** Resize one edge/corner by a normalized pointer delta. */
export function resizeImageCrop(
  start: ImageCropRect,
  handle: ImageCropHandle,
  dx: number,
  dy: number,
  minSize = 0.02,
): ImageCropRect {
  const base = clampImageCropRect(start, minSize);
  const min = Math.min(1, Math.max(0.005, minSize));
  let left = base.nx;
  let top = base.ny;
  let right = base.nx + base.nw;
  let bottom = base.ny + base.nh;

  if (handle.includes("w")) left = Math.min(right - min, Math.max(0, base.nx + dx));
  if (handle.includes("e")) right = Math.max(left + min, Math.min(1, base.nx + base.nw + dx));
  if (handle.includes("n")) top = Math.min(bottom - min, Math.max(0, base.ny + dy));
  if (handle.includes("s")) bottom = Math.max(top + min, Math.min(1, base.ny + base.nh + dy));

  return { nx: left, ny: top, nw: right - left, nh: bottom - top };
}

/** Marks are stored against the original image; move them into cropped space. */
export function remapMarksForCrop(marks: readonly ImageMark[], crop: ImageCropRect): ImageMark[] {
  const box = clampImageCropRect(crop);
  const right = box.nx + box.nw;
  const bottom = box.ny + box.nh;
  const out: ImageMark[] = [];

  for (const mark of marks) {
    if (mark.kind === "point") {
      if (mark.nx < box.nx || mark.nx > right || mark.ny < box.ny || mark.ny > bottom) continue;
      out.push({
        ...mark,
        nx: clamp01((mark.nx - box.nx) / box.nw),
        ny: clamp01((mark.ny - box.ny) / box.nh),
      });
      continue;
    }

    const left = Math.max(box.nx, mark.nx);
    const top = Math.max(box.ny, mark.ny);
    const rectRight = Math.min(right, mark.nx + mark.nw);
    const rectBottom = Math.min(bottom, mark.ny + mark.nh);
    if (rectRight <= left || rectBottom <= top) continue;
    out.push({
      ...mark,
      nx: clamp01((left - box.nx) / box.nw),
      ny: clamp01((top - box.ny) / box.nh),
      nw: clamp01((rectRight - left) / box.nw),
      nh: clamp01((rectBottom - top) / box.nh),
    });
  }
  return out;
}

/**
 * Does an Enter keydown inside the annotator count as pressing 完成? The
 * comment input owns Enter (it commits the pending mark) and a form control
 * keeps its native Enter, so only focus on plain content confirms. A button
 * that just went disabled (重置裁剪 after resetting) is no exception: the
 * browser retargets its key events to the page, so that case lands here too.
 */
export function enterPressesDone(target: { closest(selector: string): unknown } | null): boolean {
  if (!target) return false;
  if (target.closest(".image-annotator__comment-input")) return false;
  return !target.closest("button, input, textarea, select");
}
