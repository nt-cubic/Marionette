import type { AppUpdateInfo } from "./api";

type Result = AppUpdateInfo | null;

/** The native check consumes the result of the last install. Share a pending
 * request so the startup timer and a click cannot race to consume it. */
export function createAppUpdateChecks(load: () => Promise<Result>) {
  let pending: Promise<Result> | null = null;
  let requested = false;
  function check() {
    pending ??= Promise.resolve().then(load).finally(() => { pending = null; });
    return pending;
  }
  return {
    async startup(): Promise<Result> {
      if (requested) return null;
      const info = await check().catch(() => null);
      if (requested) return null;
      return info?.updateAvailable || info?.applyFailed ? info : null;
    },
    manual() {
      requested = true;
      return check();
    },
  };
}
