/**
 * The activity tally as travelling segments. Rune's layout travel, in a row:
 * when a group gains a command after six reads, the command's segment is
 * inserted first (canonical order) and the read segment *glides right* to its
 * new place instead of the line being rewritten in place.
 *
 * Every segment is its own inline-block; a change measures each one's new x,
 * offsets it back to its old x with no transition, then releases it on
 * `--dur-base` / `--ease-out`. Counts inside a segment roll in place
 * (components/RollingText). Transform only — the layout itself never animates.
 */
import { Fragment, memo, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "../lib/reducedMotion";
import type { ActivityTallySegment } from "../lib/turnActivity";
import { RollingText } from "./RollingText";

export const TallyTravel = memo(function TallyTravel({
  segments,
  dwellMs,
  className,
  title,
}: {
  segments: ActivityTallySegment[];
  /** Each value stays on screen at least this long (see RollingText). */
  dwellMs: number;
  className?: string;
  title?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  /** Where each segment sat at the last render, relative to the row. */
  const placed = useRef(new Map<string, number>());
  /** The segment keys at the last render: travel is only for a segment that joined or left. */
  const keysRef = useRef("");

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const keys = segments.map((segment) => segment.key).join("|");
    // Same segments, new positions: the row was laid out again (a fold changed
    // the title's ink or width, the column resized). Nothing joined the tally,
    // so nothing travels — it just stands where the layout puts it.
    const joined = keysRef.current !== "" && keysRef.current !== keys;
    keysRef.current = keys;
    const base = el.getBoundingClientRect().left;
    const next = new Map<string, number>();
    for (const node of el.querySelectorAll<HTMLElement>("[data-tally-seg]")) {
      const key = node.dataset.tallySeg ?? "";
      const left = node.getBoundingClientRect().left - base;
      next.set(key, left);
      const was = placed.current.get(key);
      if (!joined || was == null || Math.abs(was - left) < 0.5 || prefersReducedMotion()) {
        if (was != null) {
          node.style.transition = "";
          node.style.transform = "";
        }
        continue;
      }
      // Start where it was, then glide to where the layout now puts it.
      node.style.transition = "none";
      node.style.transform = `translateX(${(was - left).toFixed(1)}px)`;
      void node.offsetWidth;
      node.style.transition = "transform var(--dur-base) var(--ease-out)";
      node.style.transform = "";
    }
    placed.current = next;
  });

  return (
    <span ref={root} className={className} title={title}>
      {segments.map((segment, index) => (
        <Fragment key={segment.key}>
          <span className="tally-seg" data-tally-seg={segment.key}>
            {index > 0 ? ", " : null}
            <RollingText text={segment.text} dwellMs={dwellMs} />
          </span>
        </Fragment>
      ))}
    </span>
  );
});
