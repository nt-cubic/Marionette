import { useRef, useState } from "react";
import { delegationBudgetAction, type TaskBudget } from "../lib/api";
import { useT } from "../lib/i18n";
import { showToast } from "../lib/toast";

/** Only mounted for decisions. The same revision stamps the card in the
 * conversation, the sidebar and any detached windows. */
export function WorkerBudget({ taskId, budget, summary }: {
  taskId: string;
  budget: TaskBudget;
  summary?: string | null;
}) {
  const t = useT();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [sentRevision, setSentRevision] = useState<number | null>(null);
  const act = async (action: "extend" | "hold") => {
    if (inFlight.current || sentRevision === budget.revision) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await delegationBudgetAction(taskId, budget.revision, action);
      setSentRevision(budget.revision);
    } catch (error) {
      showToast({ text: t("workbench.workerControlFailed"),
        detail: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  if (budget.state === "running") return null;
  const paused = budget.state === "paused";
  const warn = budget.state === "warned";
  const hold = budget.onHard === "handoff" ? "budget.hold" : budget.onHard === "ask" ? "budget.pause" : "budget.stop";
  const label = warn ? "budget.warn" : paused ? "budget.paused" : budget.state === "resuming" ? "budget.resuming" : "budget.handoff";
  const disabled = busy || sentRevision === budget.revision;
  const minutes = Math.floor(budget.elapsedMs / 60000);
  const grace = budget.warnedAtMs == null || budget.graceMinutes === 0 ? Infinity
    : Math.ceil((budget.warnedAtMs + budget.graceMinutes * 60000 - budget.elapsedMs) / 60000);
  const remaining = Math.max(0, Math.min(grace, budget.minutes - minutes));
  return <div className="worker-budget">
    <div className="worker-budget__status">
      <span>{t(label)}</span>
      <span>{t("budget.steps", { used: budget.used, total: budget.hard, time: minutes })}</span>
    </div>
    {warn && <div className="worker-budget__notice">
      {t(budget.onHard === "stop" ? "budget.stopAfter" : "budget.remaining", {
        steps: Math.max(0, budget.hard - budget.used), time: remaining,
      })}
    </div>}
    {paused && summary && <details>
      <summary>{t("budget.summary")}</summary>
      <p className="custom-scrollbar">{summary}</p>
    </details>}
    {(warn || paused) && <div className="worker-budget__actions">
      <button type="button" className="pill-action" disabled={disabled} onClick={() => void act("extend")}>
        {t(paused ? "budget.continue" : "budget.extend")}
      </button>
      {warn && <button type="button" className="pill-action" disabled={disabled} onClick={() => void act("hold")}>
        {t(hold)}
      </button>}
    </div>}
  </div>;
}
