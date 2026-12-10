import { useEffect, useRef, useState } from "react";
import { dwellRemaining } from "./rollText";

/**
 * The value to show when changes must not flicker: the one on screen stays
 * for at least `dwellMs`, then the latest value replaces it. A value that
 * keeps changing never starves the screen (it is shown as soon as the dwell
 * is over) and is never more than one dwell stale.
 *
 * `settleMs` (Rune working/steady.rs STATUS_SETTLE): a new value must also
 * have held for this long before it shows. A change that turns back sooner
 * (Thinking for 30ms between two tool calls) never reaches the screen.
 *
 * With both 0 the value shows as it comes — for a state that is final and
 * must not wait (a run that ended).
 */
export function useDwelledValue<T>(value: T, dwellMs: number, settleMs = 0): T {
  const [state, setState] = useState(() => ({ shown: value, at: performance.now() }));
  const latestRef = useRef(value);
  const sinceRef = useRef(0);
  if (!Object.is(latestRef.current, value)) {
    latestRef.current = value;
    sinceRef.current = performance.now();
  }
  const waits = dwellMs > 0 || settleMs > 0;

  useEffect(() => {
    if (Object.is(state.shown, value)) return;
    if (!waits) {
      setState({ shown: value, at: performance.now() });
      return;
    }
    const now = performance.now();
    const dwell = dwellMs > 0 ? dwellRemaining(state.at, now, dwellMs) : 0;
    const settle = Math.max(0, settleMs - (now - sinceRef.current));
    const timer = setTimeout(() => {
      setState({ shown: latestRef.current, at: performance.now() });
    }, Math.max(dwell, settle));
    return () => clearTimeout(timer);
  }, [dwellMs, settleMs, state, value, waits]);

  return waits ? state.shown : value;
}
