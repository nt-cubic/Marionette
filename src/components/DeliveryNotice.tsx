import { useSyncExternalStore, type RefObject } from "react";
import { useT } from "../lib/i18n";
import type { DeliveryIssues, DeliveryRetry } from "../lib/deliveryIssues";

export function DeliveryNotice({ sessionId, store, retry, save }: {
  sessionId: string;
  store: DeliveryIssues;
  retry: RefObject<DeliveryRetry>;
  save: (id: string) => Promise<boolean>;
}) {
  const t = useT();
  const notice = useSyncExternalStore(store.subscribe, () => store.current(sessionId));
  if (!notice) return null;
  const { kind } = notice.issue;
  const gap = kind === "gap";
  return (
    <div className="conversation-history-error" data-issue={kind} role="status">
      <span>{t(kind === "handler-failed" ? "delivery.processPaused"
        : kind === "history-failed" ? "delivery.historyPaused"
        : kind === "publish-failed" ? "delivery.viewPaused"
        : kind === "save-failed" ? "delivery.unsaved"
        : kind === "interrupted" ? "delivery.interrupted"
        : gap ? "delivery.incomplete" : "delivery.replayPaused")}</span>
      {gap || kind === "interrupted" ? (
        <button type="button" onClick={() => store.acknowledge(notice)}>{t("common.close")}</button>
      ) : kind === "save-failed" ? (
        <button type="button" disabled={notice.retrying} onClick={() => void store.retrySave(notice, save)}>
          {t(notice.retrying ? "history.retrying" : "delivery.retrySave")}
        </button>
      ) : (
        <button type="button" disabled={notice.retrying} onClick={() => store.retry(notice, retry.current)}>
          {t(notice.retrying ? "history.retrying"
            : kind === "publish-failed" ? "delivery.refreshView"
            : kind === "handler-failed" ? "delivery.retryProcess" : "delivery.retryRead")}
        </button>
      )}
    </div>
  );
}
