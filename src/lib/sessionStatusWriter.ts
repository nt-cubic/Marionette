import type { SessionStatus } from "./types";

type Pending = {
  latest?: SessionStatus;
  done: Promise<void>;
};

/**
 * A suspended webview can replay several whole turns in a single event loop
 * tick. Tauri runs each async storage command independently. Never let a slow
 * "running" write finish after the final "waiting" write for the same dialog.
 * Only the most recent unsaved state matters. Other dialogs run independently.
 */
export function createSessionStatusWriter(
  save: (id: string, status: SessionStatus) => Promise<void>,
  owns: (id: string) => boolean,
  report: (id: string, status: SessionStatus, error: unknown) => void,
) {
  const pending = new Map<string, Pending>();

  async function drain(id: string, entry: Pending) {
    try {
      let retry = false;
      while (entry.latest !== undefined && owns(id)) {
        const status = entry.latest;
        entry.latest = undefined;
        try {
          await save(id, status);
        } catch (error) {
          // A newer state supersedes the failed one. Retry a final state once.
          if (entry.latest === undefined) {
            if (!retry) {
              entry.latest = status;
              retry = true;
              continue;
            }
            report(id, status, error);
          }
        }
        retry = false;
      }
    } finally {
      pending.delete(id);
    }
  }

  return {
    write(id: string, status: SessionStatus) {
      if (!owns(id)) return;
      const current = pending.get(id);
      if (current) {
        current.latest = status;
        return;
      }
      const entry: Pending = { latest: status, done: Promise.resolve() };
      pending.set(id, entry);
      entry.done = drain(id, entry);
    },
    async flush(id: string) {
      while (pending.has(id)) await pending.get(id)!.done;
    },
  };
}
