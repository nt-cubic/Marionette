import { Bot, X } from "lucide-react";
import { memo } from "react";
import {
  DELEGATED_TASK_STATE_LABEL,
  summarizeBackgroundTasks,
  type BackgroundTaskRow,
} from "../lib/backgroundTasks";
import { useT } from "../lib/i18n";
import { agentInkStyle } from "../lib/agentInk";
import { useSoftStyle } from "./soft/softIcons";

/** `42s`, `3m`, `2h` — the rail's one-glance age. */
function shortAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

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
  const soft = useSoftStyle();
  if (tasks.length === 0) return null;
  const summary = summarizeBackgroundTasks(tasks);

  return (
    <section className="rail-sec" id="context-agents" aria-label={t("agents.title")}>
      <div className="rail-sh">
        <span>{t("agents.title")}</span>
        {summary && <span className="rail-sh__meta">{summary}</span>}
      </div>
      <ul className="rail-list rail-agents custom-scrollbar scrollbar-autohide">
        {tasks.map((row) => {
          const label = stateLabel(row, t);
          const canStop =
            row.state === "running" ||
            row.state === "queued" ||
            row.state === "attention";
          const tip = [row.title, row.detail].filter(Boolean).join("\n");
          return (
            <li key={row.key} className={`rail-ln rail-agent-row is-${row.state}`}>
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
                      <span className="rail-agent__age">{shortAge(Date.now() - row.startedAtMs)}</span>
                    </span>
                    {row.detail && <span className="rail-agent__detail">{row.detail}</span>}
                  </span>
                ) : (
                  <>
                    <Bot className="rail-agent__icon" size={13} strokeWidth={1.5} aria-hidden />
                    <span className="rail-agent__copy">
                      <span className="rail-agent__title">{row.title}</span>
                      {row.detail && <span className="rail-agent__detail">{row.detail}</span>}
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
            </li>
          );
        })}
      </ul>
    </section>
  );
});
