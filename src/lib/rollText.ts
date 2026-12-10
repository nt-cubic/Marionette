/**
 * Which part of a text changed, so a status line or a count can replace only
 * that part in place: the old stretch rolls up and out, the new one comes in
 * from below, and the text around it never moves.
 *
 * `9 commands` → `10 commands` rolls the `9`; `12 steps` → `14 steps` rolls
 * the `2` and leaves the `1`. Pure string work: scripts/verify-activity-
 * cluster.mts runs it directly.
 */

export type RollDiff = {
  /** Unchanged text in front of the changed stretch. */
  before: string;
  /** What is on screen now and leaves. */
  out: string;
  /** What replaces it. */
  into: string;
  /** Unchanged text after the changed stretch. */
  after: string;
};

/** The middle differs; the text before and after it is common to both. */
export function diffRoll(previous: string, next: string): RollDiff {
  const limit = Math.min(previous.length, next.length);
  let start = 0;
  while (start < limit && previous[start] === next[start]) start += 1;
  let end = 0;
  while (end < limit - start && previous[previous.length - 1 - end] === next[next.length - 1 - end]) {
    end += 1;
  }
  return {
    before: previous.slice(0, start),
    out: previous.slice(start, previous.length - end),
    into: next.slice(start, next.length - end),
    after: previous.slice(previous.length - end),
  };
}

/**
 * How long a value that has been on screen since `shownAtMs` must stay
 * before it may be replaced (0 once its dwell is over).
 */
export function dwellRemaining(shownAtMs: number, nowMs: number, dwellMs: number): number {
  return Math.max(0, dwellMs - (nowMs - shownAtMs));
}
