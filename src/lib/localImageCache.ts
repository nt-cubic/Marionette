import { readImageDataUrl } from "./api";

export type LoadedLocalImage = {
  path: string;
  mimeType?: string;
  dataUrl: string;
  byteLength?: number;
  width?: number;
  height?: number;
};

export type ImageDimensions = {
  width: number;
  height: number;
};

type CacheEntry = {
  promise: Promise<LoadedLocalImage>;
  value?: LoadedLocalImage;
};

const MAX_ENTRIES = 24;
const MAX_RESOLVED_BYTES = 24 * 1024 * 1024;
const DIMENSIONS_KEY = "marionette-image-dims:v1";
const loaded = new Map<string, CacheEntry>();
const dimensions = new Map<string, ImageDimensions>();
let persistedDimensions: Map<string, ImageDimensions> | null | undefined;
let dimensionTimer: ReturnType<typeof setTimeout> | null = null;

export type ImagePreviewStyle = {
  width: string;
  aspectRatio: string;
};

/** Windows paths are case-insensitive; file:// variants resolve to the same bytes. */
export function localImageCacheKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function touch(key: string, entry: CacheEntry): void {
  loaded.delete(key);
  loaded.set(key, entry);
}

function trim(): void {
  let bytes = 0;
  for (const entry of loaded.values()) bytes += entry.value?.byteLength ?? 0;
  while (loaded.size > MAX_ENTRIES || bytes > MAX_RESOLVED_BYTES) {
    let victim: string | undefined;
    for (const [key, entry] of loaded) {
      if (entry.value) {
        victim = key;
        break;
      }
    }
    if (victim == null) break;
    bytes -= loaded.get(victim)?.value?.byteLength ?? 0;
    loaded.delete(victim);
  }
}

function readPersistedDimensions(): Map<string, ImageDimensions> | null {
  if (persistedDimensions !== undefined) return persistedDimensions;
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    persistedDimensions = null;
    return null;
  }
  const out = new Map<string, ImageDimensions>();
  try {
    const raw = window.localStorage.getItem(DIMENSIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        if (!Array.isArray(row)) continue;
        const key = String(row[0] ?? "");
        const width = Number(row[1]);
        const height = Number(row[2]);
        if (key && width > 0 && height > 0) out.set(key, { width, height });
        if (out.size >= 300) break;
      }
    }
  } catch {
    // Ignore malformed or unavailable storage.
  }
  persistedDimensions = out;
  return out;
}

function flushDimensions(): void {
  dimensionTimer = null;
  const store = persistedDimensions;
  if (!store || typeof window === "undefined" || typeof localStorage === "undefined") return;
  try {
    const rows = Array.from(store, ([key, value]) => [key, value.width, value.height]);
    window.localStorage.setItem(DIMENSIONS_KEY, JSON.stringify(rows));
  } catch {
    // Best effort; the row box still uses the in-memory value.
  }
}

function persistDimensionsSoon(): void {
  if (dimensionTimer != null) return;
  dimensionTimer = setTimeout(flushDimensions, 600);
}

/** Resolved bytes for an already visited path, usable synchronously on remount. */
export function peekLocalImage(path: string): LoadedLocalImage | undefined {
  const key = localImageCacheKey(path);
  const entry = loaded.get(key);
  if (!entry?.value) return undefined;
  touch(key, entry);
  return entry.value;
}

/**
 * Small-to-medium preview box, capped by both axes and centered with
 * object-fit: contain. Unknown dimensions use a stable placeholder ratio.
 */
export function imagePreviewStyle(
  value: ImageDimensions | undefined,
  maxWidth: number,
  maxHeight: number,
  fallbackAspectRatio = 3 / 2,
): ImagePreviewStyle {
  if (!value) {
    return {
      width: `min(${maxWidth}px, 100%)`,
      aspectRatio: String(fallbackAspectRatio),
    };
  }
  const scale = Math.min(maxWidth / value.width, maxHeight / value.height, 1);
  const width = Math.max(1, Math.round(value.width * scale));
  const height = Math.max(1, Math.round(value.height * scale));
  return {
    width: `min(${width}px, 100%)`,
    aspectRatio: `${width} / ${height}`,
  };
}

/**
 * Shared bounded cache for transcript image bytes. Repeated tab switches must
 * paint from this map immediately instead of invoking Rust and growing the row
 * from a placeholder again.
 */
export function loadLocalImage(path: string): Promise<LoadedLocalImage> {
  const key = localImageCacheKey(path);
  const hit = loaded.get(key);
  if (hit) {
    touch(key, hit);
    return hit.promise;
  }

  const entry: CacheEntry = {
    promise: readImageDataUrl(path).then((result) => {
      const value: LoadedLocalImage = {
        ...result,
        ...(result.width && result.height
          ? { width: result.width, height: result.height }
          : {}),
      };
      entry.value = value;
      if (value.width && value.height) {
        rememberImageDimensions(value.path || path, value.width, value.height);
      }
      trim();
      return value;
    }).catch((error) => {
      if (loaded.get(key) === entry) loaded.delete(key);
      throw error;
    }),
  };
  loaded.set(key, entry);
  trim();
  return entry.promise;
}

/** Natural dimensions from <img onLoad>, shared by every image renderer. */
export function rememberImageDimensions(
  path: string,
  width: number,
  height: number,
): void {
  if (!path || !(width > 0) || !(height > 0)) return;
  const key = localImageCacheKey(path);
  dimensions.delete(key);
  dimensions.set(key, { width, height });
  const store = readPersistedDimensions();
  if (store) {
    store.delete(key);
    store.set(key, { width, height });
    while (store.size > 300) {
      const oldest = store.keys().next().value;
      if (oldest == null) break;
      store.delete(oldest);
    }
    persistDimensionsSoon();
  }
  while (dimensions.size > 300) {
    const oldest = dimensions.keys().next().value;
    if (oldest == null) break;
    dimensions.delete(oldest);
  }
}

export function peekImageDimensions(path: string): ImageDimensions | undefined {
  const key = localImageCacheKey(path);
  const hit = dimensions.get(key) ?? readPersistedDimensions()?.get(key);
  if (!hit) return undefined;
  dimensions.delete(key);
  dimensions.set(key, hit);
  return hit;
}

/** Test helper. */
export function resetLocalImageCacheForTests(): void {
  loaded.clear();
  dimensions.clear();
  persistedDimensions = undefined;
  if (dimensionTimer != null) {
    clearTimeout(dimensionTimer);
    dimensionTimer = null;
  }
}
