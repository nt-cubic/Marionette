import { seenImageThumbnail } from "./api";

const REMOTE = /^(?:https?|data|blob):/i;
const MAX_ACTIVE = 2;
const resolved = new Map<string, Promise<string | null>>();
const pending: Array<() => void> = [];
let active = 0;

function pump(): void {
  while (active < MAX_ACTIVE && pending.length > 0) pending.shift()?.();
}

function schedule(path: string, width: number, height: number): Promise<string | null> {
  return new Promise((resolve) => {
    const run = () => {
      active += 1;
      void seenImageThumbnail(path, width, height)
        .catch(() => null)
        .then(resolve)
        .finally(() => {
          active -= 1;
          pump();
        });
    };
    pending.push(run);
    pump();
  });
}

/**
 * One thumbnail request per source/dimensions/version. Requests are limited to two
 * decodes at a time so a cold rail cannot starve the UI thread with a burst of
 * synchronous image-crate work.
 */
export function getSeenImageThumbnail(
  src: string,
  width: number,
  height: number,
  version = "",
): Promise<string | null> {
  if (REMOTE.test(src)) return Promise.resolve(null);
  const key = `${src}\0${width}x${height}\0${version}`;
  const hit = resolved.get(key);
  if (hit) return hit;
  const request = schedule(src, width, height).then((path) => {
    if (!path) resolved.delete(key);
    return path;
  });
  resolved.set(key, request);
  return request;
}
