/**
 * A row whose layout height is still changing: a streaming reply, or the
 * running activity card. Its height rides Rune's growth spring instead of
 * snapping to the new layout height, so a wrapped line slides down into place
 * and the transcript below is pushed down softly.
 *
 * A new card is not grown in: it mounts at its full height, whole, the moment
 * it arrives. Only growth that happens after it is on screen springs — Rune
 * appears its blocks whole and moves what changes inside them.
 *
 * While the presented height trails the content, the row clips at the spring
 * and its bottom edge is feathered (`--growth-feather`), so the newest line
 * emerges through a soft edge — Rune's `StreamEdge::FEATHER`.
 *
 * The row keeps a real pixel height while it is clipped and returns to
 * `height: auto` once the motion settles and no more growth is expected: no
 * permanent inline height, no lingering clipped card.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { growthAt, stepGrowth } from "../lib/growthSpring";
import { prefersReducedMotion } from "../lib/reducedMotion";

/** Deepest the bottom edge fades while the height catches up. */
const FEATHER_MAX = 16;

export function GrowingRow({
  active,
  settle = false,
  className,
  children,
}: {
  /** The row's height is still changing (streaming, or a running turn). */
  active: boolean;
  /**
   * Catch-up after the page was hidden: take the new height at once, never
   * finish an old spring. The content jumped while nobody was looking; sliding
   * it in now would be a performance of something that already happened.
   */
  settle?: boolean;
  /** Extra class on the outer element (`growing-row--body` for a text body). */
  className?: string;
  children: ReactNode;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const spring = useRef(growthAt(0));
  const target = useRef(0);
  const frame = useRef(0);
  const last = useRef(0);
  const initialized = useRef(false);
  const clipped = useRef(false);
  /** The stream just ended while the spring was still closing: finish it. */
  const finishing = useRef(false);
  const [isClipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const row = outer.current;
    const content = inner.current;
    if (!row || !content) return;
    // A row that mounted already settled (historical cards on dialog switch)
    // needs no height measurement and no ResizeObserver at all — skipping both
    // avoids a synchronous layout storm across dozens of cards (2026-12-15).
    if (!active && !initialized.current) return;
    let disposed = false;
    let live = active;

    const clip = (on: boolean) => {
      if (clipped.current === on) return;
      clipped.current = on;
      setClipped(on);
    };
    const apply = () => {
      row.style.height = `${spring.current.height}px`;
      const shortfall = Math.max(0, Math.min(FEATHER_MAX, target.current - spring.current.height));
      if (shortfall > 1) {
        row.style.setProperty("--growth-feather", `${shortfall.toFixed(1)}px`);
        clip(true);
      } else {
        // Nothing is hidden behind the spring: no clip, no mask — a card that
        // arrives whole paints with its own edges intact.
        row.style.removeProperty("--growth-feather");
        clip(false);
      }
    };
    const settle = () => {
      finishing.current = false;
      row.style.height = "";
      row.style.removeProperty("--growth-feather");
      clip(false);
      // The row is `auto` now; keep the spring at the content height so a
      // later measure cannot resurrect a stale pixel height from the frame
      // where it was last the growing row.
      spring.current = growthAt(target.current);
    };
    const tick = (now: number) => {
      frame.current = 0;
      if (disposed) return;
      const dt = Math.min(0.1, Math.max(0.001, (now - last.current) / 1000));
      last.current = now;
      const moving = stepGrowth(spring.current, target.current, dt);
      apply();
      if (moving) frame.current = requestAnimationFrame(tick);
      else if (!live) settle();
    };
    const warm = () => {
      if (disposed) return;
      if (prefersReducedMotion()) {
        spring.current = growthAt(target.current);
        apply();
        if (!live) settle();
        return;
      }
      if (frame.current) return;
      last.current = performance.now();
      frame.current = requestAnimationFrame(tick);
    };
    const measure = () => {
      if (disposed) return;
      target.current = content.getBoundingClientRect().height;
      // Only a streaming row rides the growth spring. A settled row that
      // changes size (a fold the reader opened, an image that loaded) takes
      // its new height at once: the fold animates itself (ActivityPanel
      // `useFold`), and the growth caps — built to slide one wrapped line —
      // made a fold crawl open at ~110px/s (2026-12-10).
      if (live) warm();
      else if (finishing.current && Math.abs(spring.current.height - target.current) >= 0.5) warm();
      else settle();
    };

    target.current = content.getBoundingClientRect().height;
    const firstLayout = !initialized.current;
    if (firstLayout) {
      initialized.current = true;
      // Arrive whole: the first layout height is the content's own height.
      spring.current = growthAt(target.current);
    }
    if (live) apply();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(content);
    if (live && Math.abs(spring.current.height - target.current) > 0.5) warm();
    // Leaving the growing slot: always return to `auto`, even when the last
    // frame was not clipped. A live card that settled before the reply
    // arrived still carries its last pixel height; if it stays, the card
    // below appears a whole card's height too far down. A row that was mid
    // growth when the stream ended finishes its spring first — settling at
    // once snapped the last few points down at every turn end.
    if (!live) {
      // A row that leaves the growing slot with *less* content than the spring
      // is holding (the live trace and thought unmount the moment the reply
      // mounts) settles at once. Finishing that spring would keep a phantom
      // strip of the vanished card's height under it, and the reply that just
      // mounted below would slide up through the empty strip to attach to the
      // card above — the "card floats into place" the eye catches. A row that
      // left while still *growing* (the stream ended mid-line) finishes its
      // spring first: settling at once snapped the last points down. Catch-up
      // (the page was hidden while the text arrived) always settles at once.
      if (settle || firstLayout || target.current <= spring.current.height + 0.5) settle();
      else {
        finishing.current = true;
        warm();
      }
    }

    return () => {
      disposed = true;
      ro?.disconnect();
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [active, settle]);

  return (
    <div
      ref={outer}
      className={`growing-row${className ? ` ${className}` : ""}${isClipped ? " is-clipped" : ""}${active ? " is-live" : ""}`}
    >
      <div ref={inner} className="growing-row__inner">
        {children}
      </div>
    </div>
  );
}
