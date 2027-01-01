import { Bot, X } from "lucide-react";
import { memo } from "react";
import {
  DELEGATED_TASK_STATE_LABEL,
  summarizeBackgroundTasks,
  type BackgroundTaskRow,
} from "../lib/backgroundTasks";
import { useT } from "../lib/i18n";
import { agentDisplayName, agentInkStyle } from "../lib/agentInk";
import { shortAge } from "../lib/shortAge";
import { RailHeading, useRailDetails } from "./RailHeading";
import { WorkerBudget } from "./WorkerBudget";

type AgentsSectionProps = {
  tasks?: BackgroundTaskRow[];
  onOpenTask?: (row: BackgroundTaskRow) => void;
  onStopTask?: (taskId: string) => void;
};

const EMPTY_AGENT_TASKS: BackgroundTaskRow[] = [];

function stateLabel(row: BackgroundTaskRow, t: ReturnType<typeof useT>): string {
  // Only the six-state lifecycle may be rendered here; no local status words.
  if (!row.lifecycle) return "";
  return t(DELEGATED_TASK_STATE_LABEL[row.lifecycle]);
}

/** Parent-thread subagents, kept separate from project tasks and commands. */
export const AgentsSection = memo(function AgentsSection({
  tasks = EMPTY_AGENT_TASKS,
  onOpenTask,
  onStopTask,
}: AgentsSectionProps) {
  const t = useT();
  const details = useRailDetails("agents", tasks.find(row => row.state === "attention" || row.state === "failed")?.key);
  const { soft } = details;
  if (tasks.length === 0) return null;
  const summary = summarizeBackgroundTasks(tasks);

  return (
    <section className="rail-sec" id="context-agents" aria-label={t("agents.title")}>
      <div className="rail-sh">
        <RailHeading
          details={details}
          label={t("agents.title")}
          meta={summary || (soft ? t("railDetails.count", { count: tasks.length }) : null)}
        />
      </div>
      {details.open && <ul className="rail-list rail-agents custom-scrollbar scrollbar-autohide">
        {tasks.map((row) => {
          const label = stateLabel(row, t);
          const canStop =
            row.state === "running" ||
            row.state === "queued" ||
            row.state === "attention";
          const agent = row.agentId && agentDisplayName(row.agentId);
          const detail = !row.lifecycle || !agent ? row.detail : canStop && row.detail
            ? row.detail.toLocaleLowerCase().startsWith(agent.toLocaleLowerCase()) ? row.detail : agent + " · " + row.detail
            : agent;
          const tip = [row.title, row.detail].filter(Boolean).join("\n");
          return (
            <li key={row.key} className={`rail-ln rail-agent-row is-${row.state}${row.budget && row.budget.state !== "running" ? " with-budget" : ""}`}>
              <button
                type="button"
                className="rail-agent__main"
                title={tip}
                onClick={() => onOpenTask?.(row)}
              >
                {soft && row.goal ? (
                  // Soft (canvas): agent-ink bar, goal + age, then the worker line.
                  <span className="rail-agent__card" style={agentInkStyle(row.agentId)}>
                    <span className="rail-agent__head">
                      <span className="rail-agent__title">{row.goal}</span>
                      <span className="rail-agent__age">{label || shortAge(Date.now() - row.startedAtMs)}</span>
                    </span>
                    {detail && <span className="rail-agent__detail">{detail}</span>}
                  </span>
                ) : (
                  <>
                    <Bot className="rail-agent__icon" size={13} strokeWidth={1.5} aria-hidden />
                    <span className="rail-agent__copy">
                      <span className="rail-agent__title">{row.title}</span>
                      {detail && <span className="rail-agent__detail">{detail}</span>}
                    </span>
                    <span className="rail-agent__state">{label}</span>
                  </>
                )}
              </button>
              {canStop && onStopTask && (
                <button
                  type="button"
                  className="rail-ib rail-ib--sm rail-agent__stop"
                  title={t("context.killTask")}
                  aria-label={t("rail.backgroundKill", { title: row.title })}
                  onClick={() => onStopTask(row.key.slice("agent-delegate:".length))}
                >
                  <X size={11} strokeWidth={1.5} />
                </button>
              )}
              {row.budget && row.budget.state !== "running" &&
                <WorkerBudget taskId={row.key.slice("agent-delegate:".length)} budget={row.budget} summary={row.handoff} />}
            </li>
          );
        })}
      </ul>}
    </section>
  );
});
