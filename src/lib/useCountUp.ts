import { useEffect, useRef, useState } from "react";

/** True when the OS asks for reduced motion or matchMedia is unavailable. */
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Animate a number with requestAnimationFrame.
 *
 * On mount it counts 0 -> value over `duration` (600ms, decelerating). Later
 * value changes tween from the currently displayed number over 280ms, so range
 * switches update in place instead of replaying the entry. The final frame is
 * always set to the exact value. Reduced motion returns the value immediately.
 */
export function useCountUp(value: number, duration = 600): number {
  const [display, setDisplay] = useState(() => (prefersReducedMotion() ? value : 0));
  const shown = useRef(prefersReducedMotion() ? value : 0);
  const mounted = useRef(false);

  useEffect(() => {
    if (!Number.isFinite(value)) return;
    if (prefersReducedMotion()) {
      mounted.current = true;
      shown.current = value;
      setDisplay(value);
      return;
    }

    const from = mounted.current ? shown.current : 0;
    const ms = mounted.current ? Math.min(280, duration) : duration;
    mounted.current = true;

    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = from + (value - from) * eased;
      shown.current = next;
      setDisplay(next);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        shown.current = value;
        setDisplay(value);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);

  return display;
}
