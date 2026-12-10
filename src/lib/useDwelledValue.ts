import { useEffect, useRef, useState } from "react";
import { dwellRemaining } from "./rollText";

/**
 * The value to show when changes must not flicker: the one on screen stays
 * for at least `dwellMs`, then the latest value replaces it. A value that
 * keeps changing never starves the screen (it is shown as soon as the dwell
 * is over) and is never more than one dwell stale.
 *
 * With `dwellMs` 0 the value shows as it comes — for a state that is final
 * and must not wait (a run that ended).
 */
export function useDwelledValue<T>(value: T, dwellMs: number): T {
  const [state, setState] = useState(() => ({ shown: value, at: performance.now() }));
  const latestRef = useRef(value);
  latestRef.current = value;

  useEffect(() => {
    if (Object.is(state.shown, value)) return;
    if (dwellMs <= 0) {
      setState({ shown: value, at: performance.now() });
      return;
    }
    const wait = dwellRemaining(state.at, performance.now(), dwellMs);
    const timer = setTimeout(() => {
      setState({ shown: latestRef.current, at: performance.now() });
    }, wait);
    return () => clearTimeout(timer);
  }, [dwellMs, state, value]);

  return dwellMs <= 0 ? value : state.shown;
}
