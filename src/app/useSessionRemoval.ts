import { useEffect, useRef, useState } from "react";
import { cancelRemovalOnInput } from "../lib/composerBuffer";
import { useT } from "../lib/i18n";
import { dismissToast, showToast } from "../lib/toast";
import { useLatestCallback } from "../lib/useLatestCallback";

const WINDOW_MS = 8000;
type Pending = { cancel: () => void };

/** Hide the row immediately. Until expiry no draft, queued item, link or
 * process is changed. Keep the row hidden during the host write as well. */
export function useSessionRemoval(commit: (id: string) => Promise<void>) {
  const t = useT();
  const run = useLatestCallback(commit);
  const pendingDeletesRef = useRef(new Map<string, Pending>());
  const [pendingDeleteIds, setPendingDeleteIds] = useState(new Set<string>());

  useEffect(() => {
    const pending = pendingDeletesRef.current;
    return () => {
      for (const item of pending.values()) item.cancel();
      pending.clear();
    };
  }, []);

  const scheduleRemoval = useLatestCallback((id: string, label: string) => {
    const pending = pendingDeletesRef.current;
    if (!id || pending.has(id)) return;
    let left = WINDOW_MS;
    let started = 0;
    let timer: number | undefined;
    let committing = false;
    let toastId: number;
    let watch: (() => void) | undefined;
    const stop = () => {
      window.clearTimeout(timer);
      timer = undefined;
      watch?.();
      dismissToast(toastId);
    };
    const finish = () => {
      pending.delete(id);
      setPendingDeleteIds(new Set(pending.keys()));
    };
    const undo = () => {
      if (committing || !pending.has(id)) return;
      finish();
      stop();
    };
    const expire = async () => {
      if (committing || !pending.has(id)) return;
      committing = true;
      stop();
      try {
        await run(id);
      } catch (error) {
        showToast({ text: t("removal.failed"), tone: "error",
          detail: error instanceof Error && error.message === t("removal.retry")
            ? error.message : t("removal.checkFolder") });
      } finally {
        finish();
      }
    };
    const hold = (paused: boolean) => {
      if (committing || !pending.has(id)) return;
      if (paused && timer != null) {
        window.clearTimeout(timer);
        timer = undefined;
        left = Math.max(0, left - (performance.now() - started));
      } else if (!paused && timer == null) {
        started = performance.now();
        timer = window.setTimeout(() => void expire(), left);
      }
    };
    pending.set(id, { cancel: undo });
    setPendingDeleteIds(new Set(pending.keys()));
    watch = cancelRemovalOnInput(id, () => {
      undo();
      showToast({ text: t("removal.changed"), tone: "info" });
    });
    toastId = showToast({
      text: t("removal.pending", { label }),
      action: { label: t("common.undo"), run: undo },
      duration: WINDOW_MS,
      hold,
    });
    // The stack starts the timer on the first visible layout.
  });
  return { pendingDeleteIds, pendingDeletesRef, scheduleRemoval };
}
