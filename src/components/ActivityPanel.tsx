import { useEffect, useState, type ReactNode } from "react";
import {
  activitySpanLayout,
  activityTimeline,
  clipTeaser,
  formatStepDuration,
  formatSpanDuration,
  LIVE_AXIS_FLOOR_MS,
  liveAxisMs,
  oneLine,
  tallyWord,
  toolKindVerb,
  type ActivitySummary,
  type ActivityCommunicationSpan,
  type ActivityTimelineData,
  type ActivityDetailItem,
} from "../lib/turnActivity";
import { ClippedBody } from "./ClippedBody";
import { PacedMarkdown } from "./PacedMarkdown";
import { RollingText } from "./RollingText";
import { TallyTravel } from "./TallyTravel";
import { ToolImageThumbs } from "./ToolImageThumbs";
import { useT } from "../lib/i18n";
import { agentInkStyle } from "../lib/agentInk";
import { useSoftStyle } from "./soft/softIcons";

function DiffBadge({ diff }: { diff: { add: number; del: number } }) {
  return (
    <span className="event-card__tool-diff">
      <span className={`event-card__tool-diff-add${diff.add === 0 ? " is-zero" : ""}`}>+{diff.add}</span>
      <span className={`event-card__tool-diff-del${diff.del === 0 ? " is-zero" : ""}`}>−{diff.del}</span>
    </span>
  );
}

/**
 * How long a live status word or count stays on screen before the next one
 * may replace it. Tools that take 100ms each would otherwise roll the row
 * several times a second; with the dwell the row shows the latest state at
 * most twice a second and never flickers.
 */
const STATUS_DWELL_MS = 500;

function FoldSummary({
  summary,
  liveIcon,
  cwd,
  dwellMs = 0,
}: {
  summary: ActivitySummary;
  liveIcon?: ReactNode;
  cwd?: string | null;
  dwellMs?: number;
}) {
  const soft = useSoftStyle();
  const elapsed = summary.elapsed || (soft ? summary.liveElapsed : "");
  return (
    <summary className="activity-panel__summary" title={summary.title}>
      {/* A tally travels: a segment inserted first pushes the rest right, and
          its count rolls in place. A verb title just rolls its words. */}
      {summary.segments && summary.segments.length > 0 ? (
        <TallyTravel
          className="activity-panel__title"
          segments={summary.segments}
          dwellMs={dwellMs}
          title={summary.title}
        />
      ) : (
        <RollingText className="activity-panel__title" text={clipTeaser(summary.title, 96)} dwellMs={dwellMs} />
      )}
      {summary.preview ? (
        <span className="activity-panel__preview-wrap">
          <RollingText className="activity-panel__preview" text={summary.preview} dwellMs={dwellMs} />
        </span>
      ) : null}
      {elapsed ? (
        <span className="activity-panel__elapsed">{elapsed}</span>
      ) : null}
      {summary.diff ? <DiffBadge diff={summary.diff} /> : null}
      {summary.failed ? <span className="activity-panel__failed">{summary.failed} failed</span> : null}
      {liveIcon}
      <ToolImageThumbs
        srcs={summary.images}
        cwd={cwd}
        className="activity-panel__thumbs"
      />
    </summary>
  );
}

type FoldProps = {
  summary: ActivitySummary;
  open: boolean;
  live?: boolean;
  /** Agent whose ink colours the live outline and trace bars. */
  agentId?: string | null;
  liveIcon?: ReactNode;
  /** Session working directory for relative image paths. */
  cwd?: string | null;
  onToggle: (open: boolean) => void;
  children: ReactNode;
  trace?: ReactNode;
};

/**
 * `<details open>` writes the attribute on every state flip, and that write
 * fires `toggle` again. Only a real click can leave the DOM disagreeing with
 * the `open` prop, so anything else is our own controlled sync.
 */
function userToggled(details: HTMLDetailsElement, open: boolean): boolean {
  return details.open !== open;
}

/**
 * Codex / Claude-Code style activity fold: one summary row, nested folds inside.
 * Body mounts only while open so a 400-tool turn stays cheap until expanded.
 *
 * The live chart is outside the detail fold, so the details can stay closed
 * while time bars update. After the run the chart hides; opening the fold
 * shows the same occupancy freeze-frame inside. Ignore controlled attribute
 * changes in onToggle.
 */
export function ActivityPanel({
  summary,
  open,
  live = false,
  agentId,
  liveIcon,
  cwd,
  onToggle,
  children,
  trace,
}: FoldProps) {
  const t = useT();
  return (
    <section
      className={`activity-group${live ? " is-live" : ""}`}
      style={agentInkStyle(agentId)}
      aria-label={t("trace.group")}
    >
      {trace}
      <details
        className={`activity-panel${live ? " is-live" : ""}`}
        open={open}
        onToggle={(e) => {
          const details = e.currentTarget as HTMLDetailsElement;
          if (!userToggled(details, open)) return;
          onToggle(details.open);
        }}
      >
        <FoldSummary
          summary={summary}
          liveIcon={live ? liveIcon : null}
          cwd={cwd}
          dwellMs={live ? STATUS_DWELL_MS : 0}
        />
        {open ? <div className="activity-panel__body">{children}</div> : null}
      </details>
    </section>
  );
}

/**
 * Live chart: 60s ruler, occupancy bars, 500ms clock. After the run this
 * unmounts with the fold; opening the tally remounts ActivityTimeline with
 * the same occupancy + floor (not a short-axis tick chart).
 *
 * Each step occupies the track until the next one starts (latest step grows
 * to now, then to the Reply). Instant tools would otherwise stay as ticks
 * while only thought appeared to grow.
 */

/** Own the clock here: growing a live bar must not re-render the transcript. */
export function LiveActivityTimeline({
  items,
  live = true,
  untilMs,
  startedAtMs,
}: {
  items: ActivityDetailItem[];
  /** When false the last live frame freezes — no clock, same occupancy. */
  live?: boolean;
  /** Reply (or other closer) that seals the last step after the run ends. */
  untilMs?: number;
  /** User send anchor; exposes request latency before the first activity step. */
  startedAtMs?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  const t = useT();
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [live]);
  const data = activityTimeline(items, live ? now : undefined, untilMs, startedAtMs);
  if (!data) return null;
  return (
    <div className="activity-trace" role="group" aria-label={live ? t("trace.livePanel") : t("trace.panel")}>
      <div className="activity-trace__heading">{t("trace.heading")}</div>
      <ActivityTimeline data={data} />
    </div>
  );
}

/** A stable preview, independent of the detail fold and thought/tool switches. */
export function LiveThoughtPreview({
  items,
  thinking,
}: {
  items: ActivityDetailItem[];
  thinking: boolean;
}) {
  const t = useT();
  // Keep the previous text until the next thought has actual content. Empty
  // opening chunks must not blank the preview between two short thoughts.
  let text = "";
  let messageKey = "thought-preview";
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const event = items[i]!.event;
    if (event.type === "thought" && event.text.trim()) {
      text = event.text;
      messageKey = `thought-preview-${event.createdAt}`;
      break;
    }
  }
  if (!text) return null;
  return (
    <div className="activity-thought" role="group" aria-label={t("trace.thoughtPreview")}>
      <div className="activity-thought__heading">{thinking ? t("trace.thinkingNow") : t("trace.recentThought")}</div>
      <ClippedBody className="activity-thought__body" maxHeight={72} stickToBottom>
        <PacedMarkdown text={text} live={thinking} messageKey={messageKey} />
      </ClippedBody>
    </div>
  );
}

/** Same-kind run inside an activity panel ("Ran 3 commands"). */
export function ActivityKindGroup({
  summary,
  open,
  live = false,
  liveIcon,
  cwd,
  onToggle,
  children,
}: FoldProps) {
  return (
    <details
      className={`activity-kind${live ? " is-live" : ""}`}
      open={open}
      onToggle={(e) => {
        const details = e.currentTarget as HTMLDetailsElement;
        if (!userToggled(details, open)) return;
        onToggle(details.open);
      }}
    >
      <FoldSummary summary={summary} liveIcon={live ? liveIcon : null} cwd={cwd} />
      {open ? <div className="activity-kind__body">{children}</div> : null}
    </details>
  );
}

const TICK_STEPS_MS = [5_000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000];

/** Interior axis ticks: the smallest round step that leaves at most four, none crowding the end label. */
function axisTicks(totalMs: number): number[] {
  const step = TICK_STEPS_MS.find((ms) => totalMs / ms <= 4.5) ?? TICK_STEPS_MS[TICK_STEPS_MS.length - 1]!;
  const out: number[] = [];
  for (let at = step; at < totalMs - step / 2; at += step) out.push(at);
  return out;
}

/**
 * Run timeline: one communication lane when measured, then one lane per kind
 * (tally order), all on the shared time axis. Native title tooltips keep it
 * free of state. Live sits in the trace slot; the same occupancy + 60s floor
 * is used inside an open historical fold.
 */
export function ActivityTimeline({
  data,
  axisFloorMs = LIVE_AXIS_FLOOR_MS,
}: {
  data: ActivityTimelineData;
  /** Minimum axis span — short runs grow into it instead of stretching. */
  axisFloorMs?: number;
}) {
  const t = useT();
  const total = liveAxisMs(data.durationMs, axisFloorMs);
  const ticks = axisTicks(total);
  const communication = data.communication ?? [];
  const communicationMs = communication.reduce(
    (sum: number, span: ActivityCommunicationSpan) => sum + Math.max(0, span.end - span.start),
    0,
  );
  return (
    <div className="activity-timeline" role="img" aria-label={t("trace.timelineLabel", { span: formatSpanDuration(total) })}>
      {communication.length > 0 && (
        <div className="activity-timeline__lane is-communication">
          <span className="activity-timeline__label">{t("trace.communication")}</span>
          <span className="activity-timeline__track">
            {communication.map((span, i) => {
              const { leftPct, widthPct } = activitySpanLayout(span, total);
              const reason = t(
                span.reason === "send"
                  ? "trace.communicationSend"
                  : "trace.communicationTool",
              );
              return (
                <i
                  key={`${span.reason}-${i}`}
                  className={`activity-timeline__span is-communication${span.open ? " is-open" : ""}`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  title={t("trace.communicationSpan", {
                    reason,
                    duration: formatStepDuration(span.end - span.start),
                  })}
                />
              );
            })}
          </span>
          <span
            className="activity-timeline__count"
            title={t("trace.communicationTotal", {
              duration: formatStepDuration(communicationMs),
            })}
          >
            {formatStepDuration(communicationMs)}
          </span>
        </div>
      )}
      {data.lanes.map((bucket) => {
        const spans = data.spans.filter((span) => span.bucket === bucket);
        return (
          <div key={bucket} className="activity-timeline__lane">
            <span className="activity-timeline__label">{tallyWord(bucket)}</span>
            <span className="activity-timeline__track">
              {spans.map((span, i) => {
                const ev = span.event;
                const what =
                  ev.type === "tool_call"
                    ? `${bucket === "thought" ? "Thought" : toolKindVerb(bucket)} · ${clipTeaser(oneLine(ev.title || ev.path || ""), 60)}`
                    : clipTeaser(oneLine(ev.type === "thought" ? ev.text : ""), 60);
                const { leftPct, widthPct } = activitySpanLayout(span, total);
                return (
                  <i
                    key={i}
                    className={`activity-timeline__span is-${bucket === "thought" ? "thought" : "tool"}${
                      span.failed ? " is-failed" : ""
                    }${span.open ? " is-open" : ""}`}
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                    }}
                    title={`${what} · ${formatSpanDuration(span.end - span.start)}`}
                  />
                );
              })}
            </span>
            <span className="activity-timeline__count">{spans.length}</span>
          </div>
        );
      })}
      <div className="activity-timeline__grid" aria-hidden>
        {ticks.map((ms) => (
          <i key={ms} style={{ left: `${(ms / total) * 100}%` }} />
        ))}
      </div>
      <div className="activity-timeline__axis">
        <span>0s</span>
        {ticks.map((ms) => (
          <span key={ms} className="is-mid" style={{ left: `${(ms / total) * 100}%` }}>
            {formatSpanDuration(ms)}
          </span>
        ))}
        <span>{formatSpanDuration(total)}</span>
      </div>
    </div>
  );
}
