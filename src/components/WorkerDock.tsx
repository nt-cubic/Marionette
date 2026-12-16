import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agentDisplayName, agentInkStyle } from "../lib/agentInk";
import { useT } from "../lib/i18n";
import { useDwelledValue } from "../lib/useDwelledValue";
import { shortAge, type WorkerDockRow } from "../lib/workerDock";
import "./WorkerDock.css";

/** A worker can fire several tools a second; each one shown stays readable. */
const ACTION_DWELL_MS = 900;
/** Matches the fold-away in WorkerDock.css. */
const LEAVE_MS = 200;

type DockLine = { row: WorkerDockRow; leaving: boolean };

/**
 * Rows on screen: a finished worker folds away instead of vanishing, and a
 * row that was there when the dialog opened does not play its entrance.
 */
function useDockLines(rows: readonly WorkerDockRow[]): DockLine[] {
  const lastRef = useRef<readonly WorkerDockRow[]>(rows);
  const [leaving, setLeaving] = useState<readonly WorkerDockRow[]>([]);
  const live = new Set(rows.map((row) => row.key));
  const keys = rows.map((row) => row.key).join("\n");

  useEffect(() => {
    const now = new Set(keys ? keys.split("\n") : []);
    const gone = lastRef.current.filter((row) => !now.has(row.key));
    if (gone.length === 0) return;
    setLeaving((current) => [...current, ...gone]);
    const goneKeys = new Set(gone.map((row) => row.key));
    // Not cleared on the next change: every departure runs its own course.
    window.setTimeout(() => {
      setLeaving((current) => current.filter((row) => !goneKeys.has(row.key)));
    }, LEAVE_MS);
  }, [keys]);
  useEffect(() => {
    lastRef.current = rows;
  });

  return [
    ...rows.map((row) => ({ row, leaving: false })),
    ...leaving.filter((row) => !live.has(row.key)).map((row) => ({ row, leaving: true })),
  ].sort((a, b) => a.row.startedAtMs - b.row.startedAtMs || (a.row.key < b.row.key ? -1 : 1));
}

function DockRow({
  line: { row, leaving },
  nowMs,
  entering,
  fallbackAgentId,
  onOpen,
  onStop,
}: {
  line: DockLine;
  nowMs: number;
  entering: boolean;
  fallbackAgentId: string;
  onOpen: (row: WorkerDockRow) => void;
  onStop?: (row: WorkerDockRow) => void;
}) {
  const t = useT();
  const action = useDwelledValue(
    row.state === "waiting_user"
      ? t("session.subagentWaitingHint")
      : row.action ??
          (row.state === "starting" ? t("session.subagentStateStarting") : t("session.subagentStateRunning")),
    ACTION_DWELL_MS,
  );
  const agentId = row.agentId ?? fallbackAgentId;
  return (
    <li
      className={`worker-dock__row is-${row.state}${leaving ? " is-leaving" : entering ? " is-entering" : ""}`}
      style={agentInkStyle(agentId)}
    >
      <button
        type="button"
        className="worker-dock__main"
        title={`${agentDisplayName(agentId)} · ${row.title}\n${action}`}
        onClick={() => onOpen(row)}
      >
        <span className="worker-dock__title">{row.title}</span>
        <span className="worker-dock__action">{action}</span>
        <span className="worker-dock__age">{shortAge(nowMs - row.startedAtMs)}</span>
      </button>
      {onStop && row.kind !== "native" ? (
        <button
          type="button"
          className="worker-dock__stop"
          title={t("session.subtaskStop")}
          aria-label={`${t("session.subtaskStop")}: ${row.title}`}
          onClick={() => onStop(row)}
        >
          <X size={12} strokeWidth={1.5} aria-hidden />
        </button>
      ) : (
        <span className="worker-dock__stop" aria-hidden />
      )}
    </li>
  );
}

/** Subagents running in this dialog (see lib/workerDock). */
export function WorkerDock({
  rows,
  fallbackAgentId,
  onOpen,
  onStop,
}: {
  rows: readonly WorkerDockRow[];
  /** Native subagents carry the dialog's own agent. */
  fallbackAgentId: string;
  onOpen: (row: WorkerDockRow) => void;
  onStop?: (row: WorkerDockRow) => void;
}) {
  const t = useT();
  const lines = useDockLines(rows);
  const initialRef = useRef(new Set(rows.map((row) => row.key)));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const ticking = rows.length > 0;
  useEffect(() => {
    if (!ticking) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  if (lines.length === 0) return null;
  return (
    <ul className="worker-dock scrollbar-hidden" aria-label={t("session.workerDock")}>
      {lines.map((line) => (
        <DockRow
          key={line.row.key}
          line={line}
          nowMs={nowMs}
          entering={!initialRef.current.has(line.row.key)}
          fallbackAgentId={fallbackAgentId}
          onOpen={onOpen}
          onStop={onStop}
        />
      ))}
    </ul>
  );
}
