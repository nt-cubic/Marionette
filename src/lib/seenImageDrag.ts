import { savePastedImage } from "./api";
import type { SeenImage } from "./seenImages";

export const SEEN_IMAGE_DRAG_TYPE = "application/x-marionette-seen-image";

export type SeenImageDragPayload = {
  src: string;
  name: string;
};

const REMOTE = /^(?:https?|data|blob):/i;

export function encodeSeenImageDrag(image: Pick<SeenImage, "src" | "name">): string {
  return JSON.stringify({ src: image.src, name: image.name });
}

export function decodeSeenImageDrag(raw: string | null): SeenImageDragPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { src?: unknown; name?: unknown };
    if (typeof parsed.src !== "string" || !parsed.src.trim()) return null;
    return {
      src: parsed.src,
      name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name : "image",
    };
  } catch {
    return null;
  }
}

export function hasSeenImageDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(SEEN_IMAGE_DRAG_TYPE);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/**
 * Turn the drag payload into an absolute local path the Composer/memo store can
 * own. Local paths pass through; data/blob/remote images are persisted through
 * the existing pasted-image channel when WebView2 can read their bytes.
 */
export async function materializeSeenImageSource(src: string): Promise<string | null> {
  if (!REMOTE.test(src)) return src;
  try {
    if (/^data:/i.test(src)) {
      return (await savePastedImage(src)).path;
    }
    const response = await fetch(src);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob.type.startsWith("image/")) return null;
    const base64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    return (await savePastedImage(base64, blob.type)).path;
  } catch {
    return null;
  }
}
