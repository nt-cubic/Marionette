import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  activitySpanLayout,
  activityTimeline,
  ACTIVITY_FOLD_MS,
  clipTeaser,
  formatStepDuration,
  formatSpanDuration,
  LIVE_AXIS_FLOOR_MS,
  liveTraceDelayMs,
  liveAxisMs,
  oneLine,
  toolKindVerb,
  type ActivitySummary,
  type ActivityCommunicationSpan,
  type ActivityTimelineData,
  type ActivityDetailItem,
} from "../lib/turnActivity";
import { ClippedBody } from "./ClippedBody";
import { MarkdownBody } from "./MarkdownBody";
import { RollingText } from "./RollingText";
import { ToolImageThumbs } from "./ToolImageThumbs";
import { useLocale, useT } from "../lib/i18n";
import { agentInkStyle } from "../lib/agentInk";
import { prefersReducedMotion } from "../lib/reducedMotion";
import { useDwelledValue } from "../lib/useDwelledValue";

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
/**
 * A live status word must hold this long before it shows (Rune
 * STATUS_SETTLE): what the run is doing can flip and flip back within
 * milliseconds, and a flip that turns back never reaches the screen. Counts
 * in the tally don't wait — they only ever grow.
 */
const STATUS_SETTLE_MS = 250;

function FoldSummary({
  summary,
  cwd,
  dwellMs = 0,
}: {
  summary: ActivitySummary;
  cwd?: string | null;
  dwellMs?: number;
}) {
  const t = useT();
  const locale = useLocale();
  const segments = summary.segments?.map(segment => ({
    key: segment.key,
    text: locale === "en" ? segment.text : t(
      segment.key === "command" ? "trace.tallyCommand" : segment.key === "agent" ? "trace.tallyTask" : "trace.tallyItem",
      { word: t(`trace.${segment.key}`), n: segment.count },
    ),
  }));
  const title = segments?.map(segment => segment.text).join(t("trace.join")) || summary.title;
  // No elapsed time on the summary (2026-12-10): a counting "7s" beside the
  // tally was one more thing moving while the turn ran, and it said little.
  return (
    <summary className="activity-panel__summary" title={title}>
      {/* Counts roll in place; a kind that joins the tally just appears. */}
      {segments && segments.length > 0 ? (
        <span className="activity-panel__title" title={title}>
          {segments.map((segment, index) => (
            <Fragment key={segment.key}>
              {index > 0 ? t("trace.join") : null}
              <RollingText text={segment.text} dwellMs={dwellMs} />
            </Fragment>
          ))}
        </span>
      ) : (
        <RollingText
          className="activity-panel__title"
          text={clipTeaser(summary.title, 96)}
          dwellMs={dwellMs}
          settleMs={dwellMs > 0 ? STATUS_SETTLE_MS : 0}
        />
      )}
      {summary.preview ? (
        <span className="activity-panel__preview-wrap">
          <RollingText
            className="activity-panel__preview"
            text={summary.preview}
            dwellMs={dwellMs}
            settleMs={dwellMs > 0 ? STATUS_SETTLE_MS : 0}
          />
        </span>
      ) : null}
      {/* What it came to, always at the far right. */}
      <span className="activity-panel__tail">
        <ToolImageThumbs
          srcs={summary.images}
          cwd={cwd}
          className="activity-panel__thumbs"
        />
        {summary.diff ? <DiffBadge diff={summary.diff} /> : null}
        {summary.failed ? <span className="activity-panel__failed">{t("trace.failedCount", { n: summary.failed })}</span> : null}
      </span>
    </summary>
  );
}

type FoldProps = {
  summary: ActivitySummary;
  open: boolean;
  live?: boolean;
  /** Agent whose ink colours the live outline and trace bars. */
  agentId?: string | null;
  /** Session working directory for relative image paths. */
  cwd?: string | null;
  onToggle: (open: boolean) => void;
  /** The live trace is about to fold away; let the transcript anchor its tally first. */
  onTraceExitStart?: () => void;
  children: ReactNode;
  trace?: ReactNode;
};

/**
 * A fold opening or shutting, as Rune's timeline disclosures do it
 * (opencode-rune `disclosure.rs`: a critically damped 0.20s spring, no speed
 * caps, the moving bottom edge feathered over 24pt). The body mounts at once
 * and only its height moves; shutting keeps it mounted until the fold has
 * closed over it, so the content is folded away rather than vanishing and
 * leaving an empty box to shrink.
 *
 * The easing is the spring itself, sampled into a CSS `linear()` curve.
 */
const FOLD_SPRING_S = 0.2;
const FOLD_EASING = (() => {
  const omega = (2 * Math.PI) / FOLD_SPRING_S;
  const at = (t: number) => 1 - (1 + omega * t) * Math.exp(-omega * t);
  const end = at(ACTIVITY_FOLD_MS / 1000);
  const points: string[] = [];
  for (let i = 0; i <= 24; i += 1) points.push((at(((ACTIVITY_FOLD_MS / 1000) * i) / 24) / end).toFixed(4));
  const curve = `linear(${points.join(", ")})`;
  return typeof CSS !== "undefined" && CSS.supports?.("animation-timing-function", curve)
    ? curve
    : "cubic-bezier(0.25, 1, 0.5, 1)";
})();

/**
 * The live chart and thought fold away when the run ends instead of vanishing
 * in one frame. Removed at once, the card lost ~170px just as the reply began
 * from nothing, and the transcript dropped and climbed back ("往上往下",
 * 2026-12-18). Same spring as the fold; `onExitStart` lets the transcript
 * anchor the tally first, so the reply grows while this folds in place.
 */
function useTraceExit(trace: ReactNode, onExitStart?: () => void) {
  const slot = useRef<HTMLDivElement>(null);
  const held = useRef<ReactNode>(null);
  const startRef = useRef(onExitStart);
  startRef.current = onExitStart;
  const [, settle] = useState(0);
  if (trace != null) held.current = trace;
  const leaving = trace == null && held.current != null;
  useLayoutEffect(() => {
    if (!leaving) return;
    startRef.current?.();
    const node = slot.current;
    const done = () => {
      held.current = null;
      settle((n) => n + 1);
    };
    const height = node?.getBoundingClientRect().height ?? 0;
    if (!node || height === 0 || prefersReducedMotion() || typeof node.animate !== "function") {
      done();
      return;
    }
    const animation = node.animate(
      [
        { height: `${height}px`, opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      { duration: ACTIVITY_FOLD_MS, easing: FOLD_EASING, fill: "forwards" },
    );
    animation.onfinish = done;
    return () => animation.cancel();
  }, [leaving]);
  return { slot, shown: held.current, leaving };
}

/**
 * Controlled fold for a `<details>`: the summary click is taken over (the
 * native toggle would hide the content before any motion), and `shown` stays
 * true while the fold is still shutting.
 */
function useFold(open: boolean, onToggle: (open: boolean) => void) {
  const body = useRef<HTMLDivElement>(null);
  const motion = useRef<Animation | null>(null);
  const shutting = useRef(false);
  const lastOpen = useRef(open);
  const [, settle] = useState(0);
  if (lastOpen.current !== open) {
    // Decided during render, so the body is still there in the very commit
    // the fold starts to shut.
    shutting.current = !open;
  }
  const shown = open || shutting.current;

  useLayoutEffect(() => {
    if (lastOpen.current === open) return;
    lastOpen.current = open;
    const node = body.current;
    const finish = () => {
      motion.current = null;
      if (shutting.current) {
        // Stays clipped at its closed frame until it unmounts with this render.
        shutting.current = false;
        settle((n) => n + 1);
      } else {
        node?.classList.remove("is-folding");
      }
    };
    if (!node || prefersReducedMotion() || typeof node.animate !== "function") {
      motion.current?.cancel();
      finish();
      return;
    }
    // The body's own margins and padding fold with it: a height of 0 with
    // its 8px margin still there would drop the last few pixels in one step
    // when the body unmounts. Reversing mid-fold starts from where it is now.
    const box = (style: CSSStyleDeclaration, height: number): Keyframe => ({
      height: `${height}px`,
      marginTop: style.marginTop,
      marginBottom: style.marginBottom,
      paddingTop: style.paddingTop,
      paddingBottom: style.paddingBottom,
    });
    const flat: Keyframe = { height: "0px", marginTop: "0px", marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px" };
    const current = motion.current ? box(getComputedStyle(node), node.getBoundingClientRect().height) : null;
    motion.current?.cancel();
    node.classList.add("is-folding");
    const natural = box(getComputedStyle(node), node.getBoundingClientRect().height);
    const from = current ?? (open ? flat : natural);
    const animation = node.animate([from, open ? natural : flat], {
      duration: ACTIVITY_FOLD_MS,
      easing: FOLD_EASING,
      // Shutting holds the closed frame until React unmounts the body: without
      // it the body is back at full height for the frame in between.
      fill: open ? "none" : "forwards",
    });
    motion.current = animation;
    animation.onfinish = () => {
      if (motion.current === animation) finish();
    };
  }, [open]);

  useEffect(() => () => motion.current?.cancel(), []);

  const onClick = (event: MouseEvent<HTMLDetailsElement>) => {
    const summary = (event.target as Element).closest("summary");
    if (!summary || summary.parentElement !== event.currentTarget) return;
    event.preventDefault();
    onToggle(!open);
  };
  return { body, shown, shutting: shutting.current, onClick };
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
  cwd,
  onToggle,
  onTraceExitStart,
  children,
  trace,
}: FoldProps) {
  const t = useT();
  const fold = useFold(open, onToggle);
  const exit = useTraceExit(trace, onTraceExitStart);
  return (
    <section
      className={`activity-group${live ? " is-live" : ""}`}
      style={agentInkStyle(agentId)}
      aria-label={t("trace.group")}
    >
      {exit.leaving ? (
        <div ref={exit.slot} className="activity-live-exit">
          {exit.shown}
        </div>
      ) : (
        trace
      )}
      <details
        className={`activity-panel${live ? " is-live" : ""}${fold.shutting ? " is-shutting" : ""}`}
        open={fold.shown}
        onClick={fold.onClick}
      >
        <FoldSummary
          summary={summary}
         
          cwd={cwd}
          dwellMs={live ? STATUS_DWELL_MS : 0}
        />
        {fold.shown ? (
          <div ref={fold.body} className="activity-panel__body">
            {children}
          </div>
        ) : null}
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

/**
 * The live part of a running group. A run that is over in a moment stays one
 * row: unfolding the chart for a tenth of a second and taking it away again
 * made the whole transcript twitch at every tool call. A group already older
 * than the startup grace when this mounts (tab/window return, resumed backlog)
 * captures a zero delay, so it appears on the first paint instead of unfolding
 * again under the reader.
 */
export function LiveTrace({
  children,
  firstStepMs,
  items,
  thinking,
  onResize,
}: {
  children: ReactNode;
  firstStepMs?: number;
  items: ActivityDetailItem[];
  thinking: boolean;
  onResize: () => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(() => {
    try { return localStorage.getItem("marionette.liveTimeline") === "1"; }
    catch { return false; }
  });
  const [delayMs] = useState(() => liveTraceDelayMs(firstStepMs));
  const [shown, setShown] = useState(delayMs <= 0);
  useEffect(() => {
    if (delayMs <= 0) return;
    const timer = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);
  if (!shown) return null;
  return (
    <div className={expanded ? "activity-live is-expanded" : "activity-live is-brief"}>
      <button type="button" className="activity-live__toggle" aria-expanded={expanded}
        onClick={() => {
          onResize();
          setExpanded(!expanded);
          try { localStorage.setItem("marionette.liveTimeline", expanded ? "0" : "1"); } catch { /* in-memory */ }
        }}>
        {expanded ? t("trace.collapseTimeline") : t("trace.expandTimeline")}
      </button>
      {expanded && children}
      <LiveThoughtPreview items={items} thinking={thinking} brief={!expanded} />
    </div>
  );
}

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

/** Six lines of thought (soft 12.5/1.55, classic 12/18); CSS sets the same height. */
const THOUGHT_MAX_PX = 120;

/** A stable preview, independent of the detail fold and thought/tool switches. */
export function LiveThoughtPreview({
  items,
  thinking,
  brief = false,
}: {
  items: ActivityDetailItem[];
  thinking: boolean;
  brief?: boolean;
}) {
  const t = useT();
  // "Thinking now" ↔ "Recent thought" flips between every two tool calls;
  // only a state that held a moment shows (STATUS_SETTLE / STATUS_DWELL).
  const steadyThinking = useDwelledValue(thinking, STATUS_DWELL_MS, STATUS_SETTLE_MS);
  // Keep the previous text until the next thought has actual content. Empty
  // opening chunks must not blank the preview between two short thoughts.
  let text = "";
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const event = items[i]!.event;
    if (event.type === "thought" && event.text.trim()) {
      text = event.text;
      break;
    }
  }
  if (!text) return null;
  return (
    <div className="activity-thought" role="group" aria-label={t("trace.thoughtPreview")}>
      <div className="activity-thought__heading">{steadyThinking ? t("trace.thinkingNow") : t("trace.recentThought")}</div>
      <ClippedBody className="activity-thought__body" maxHeight={brief ? 40 : THOUGHT_MAX_PX} stickToBottom>
        {/* Not paced: thoughts arrive in big bursts with long gaps, and the
            pacer spread each burst over the gap, so a six-line window kept
            typing for seconds after the text was all there (2026-12-18). */}
        <MarkdownBody text={text} immediate streaming={thinking} className="md-body--reply" />
      </ClippedBody>
    </div>
  );
}

/** Same-kind run inside an activity panel ("Ran 3 commands"). */
export function ActivityKindGroup({
  summary,
  open,
  live = false,
  cwd,
  onToggle,
  children,
}: FoldProps) {
  const fold = useFold(open, onToggle);
  return (
    <details
      className={`activity-kind${live ? " is-live" : ""}${fold.shutting ? " is-shutting" : ""}`}
      open={fold.shown}
      onClick={fold.onClick}
    >
      <FoldSummary summary={summary} cwd={cwd} />
      {fold.shown ? (
        <div ref={fold.body} className="activity-kind__body">
          {children}
        </div>
      ) : null}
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
            <span className="activity-timeline__label">{t(`trace.${bucket}`)}</span>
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
