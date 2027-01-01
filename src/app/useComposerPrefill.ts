import { useCallback, useState } from "react";
import type { ImageAttachment } from "../lib/imageAttachments";

/** An explicit insertion request, never a send. Keep its text and captures
 * together until the destination can take both. No draft data is copied. */
export type ComposerPrefill = {
  sessionId: string;
  text: string;
  attachments?: ImageAttachment[];
  pending?: boolean;
  notice?: string;
  suggested?: string;
};

export function useComposerPrefill() {
  const [requests, setRequests] = useState<ComposerPrefill[]>([]);
  const requestPrefill = useCallback((request: ComposerPrefill) => {
    if (!request.sessionId || (!request.text.trim() && !request.attachments?.length)) return;
    // A second pane may have its own unaccepted request. Don't replace it.
    // Keep only the latest proposal per conversation and bound inactive ones.
    setRequests(items => [...items.filter(item => item.sessionId !== request.sessionId).slice(-11), request]);
  }, []);
  const resolvePrefill = useCallback((request: ComposerPrefill, action: "offer" | "done") => {
    setRequests(items => {
      if (!items.includes(request)) return items;
      return action === "offer"
        ? items.map(item => item === request ? { ...request, pending: true } : item)
        : items.filter(item => item !== request);
    });
  }, []);
  return { requests, requestPrefill, resolvePrefill };
}
