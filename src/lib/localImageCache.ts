import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { imagePreview, isTauriRuntime } from "./api";

/** A local image as a card shows it. */
export type LocalImage = {
  /** The file actually found: a near-miss name resolves to the real one. */
  path: string;
  /** Card-sized raster. */
  src: string;
  /** The original, for the full-screen viewer. */
  fullSrc: string;
  width?: number;
  height?: number;
};

export type ImageDimensions = {
  width: number;
  height: number;
};

type CacheEntry = {
  promise: Promise<LocalImage>;
  value?: LocalImage;
};

/** Entries are a few URLs each; the browser owns (and discards) the pixels. */
const MAX_ENTRIES = 300;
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

/** An already visited path, usable synchronously on remount. */
export function peekLocalImage(path: string): LocalImage | undefined {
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
 * Shared bounded cache of resolved transcript images. A row scrolled back into
 * view paints from this map immediately instead of asking Rust again and
 * growing from a placeholder.
 */
export function loadLocalImage(path: string): Promise<LocalImage> {
  const key = localImageCacheKey(path);
  const hit = loaded.get(key);
  if (hit) {
    touch(key, hit);
    return hit.promise;
  }

  const entry: CacheEntry = {
    promise: imagePreview(path).then((result) => {
      const url = (file: string) => `${convertFileSrc(file)}?v=${result.version}`;
      const value: LocalImage = {
        path: result.path,
        src: url(result.preview),
        fullSrc: url(result.path),
        ...(result.width && result.height ? { width: result.width, height: result.height } : {}),
      };
      entry.value = value;
      if (value.width && value.height) {
        rememberImageDimensions(path, value.width, value.height);
        rememberImageDimensions(value.path, value.width, value.height);
      }
      return value;
    }).catch((error) => {
      if (loaded.get(key) === entry) loaded.delete(key);
      throw error;
    }),
  };
  loaded.set(key, entry);
  while (loaded.size > MAX_ENTRIES) {
    const oldest = loaded.keys().next().value;
    if (oldest == null) break;
    loaded.delete(oldest);
  }
  return entry.promise;
}

/**
 * One local image for a card. `path` null = nothing to load (a remote or
 * inline picture). `failed` also covers a plain browser, which has no files.
 */
export function useLocalImage(path: string | null): {
  image: LocalImage | null;
  dimensions: ImageDimensions | undefined;
  failed: boolean;
} {
  const [state, setState] = useState<{ path: string | null; image: LocalImage | null; failed: boolean }>(() => ({
    path,
    image: path ? peekLocalImage(path) ?? null : null,
    failed: false,
  }));
  useEffect(() => {
    if (!path) return;
    if (!isTauriRuntime()) {
      setState({ path, image: null, failed: true });
      return;
    }
    const cached = peekLocalImage(path);
    if (cached) {
      setState((current) => (current.image === cached ? current : { path, image: cached, failed: false }));
      return;
    }
    let live = true;
    loadLocalImage(path).then(
      (image) => live && setState({ path, image, failed: false }),
      () => live && setState({ path, image: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [path]);
  const image = state.path === path ? state.image : null;
  const failed = state.path === path && state.failed;
  const dimensions =
    image?.width && image.height
      ? { width: image.width, height: image.height }
      : path
        ? peekImageDimensions(path)
        : undefined;
  return { image, dimensions, failed };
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
