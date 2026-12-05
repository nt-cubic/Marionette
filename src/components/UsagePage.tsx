import { useEffect } from "react";
import { useT } from "../lib/i18n";
import type { ScheduleAfterResetPayload } from "../lib/usageSchedule";
import { UsageV2Body } from "./usage/UsageV2Body";
import { SoftUsageBody } from "./usage/SoftUsageBody";
import { useSoftStyle } from "./soft/softIcons";

/**
 * Token usage page used by the in-app pseudo tab.
 * The mounting tab owns the title and close affordance.
 * the body. Esc closes, unless a nested control already handled it.
 */
export function UsagePage({
  onClose,
  onOpenSession,
  onScheduleAfterReset,
}: {
  onClose: () => void;
  onOpenSession?: (id: string) => void;
  /** Host hook: enqueue through the existing scheduled-send path. */
  onScheduleAfterReset?: (payload: ScheduleAfterResetPayload) => void;
}) {
  const t = useT();
  const soft = useSoftStyle();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="usage-page" role="region" aria-label={t("usageLedger.analysisTitle")}>
      <div className="usage-page__scroll usage-page__scroll--flush">
        {soft ? (
          <SoftUsageBody />
        ) : (
          <UsageV2Body onOpenSession={onOpenSession} onScheduleAfterReset={onScheduleAfterReset} />
        )}
      </div>
    </div>
  );
}
