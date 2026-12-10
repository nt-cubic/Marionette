/**
 * A line of text that changes in place: the stretch that differs rolls up and
 * out, its replacement comes in from below, and nothing else moves (height
 * included). For words that change often — a live status, a step count — a
 * dwell keeps each one on screen long enough to be read.
 *
 * Motion only: transform and opacity, the tokens of ui-language.md, and the
 * global reduced-motion rule turns the roll into a plain swap.
 */
import { useEffect, useState } from "react";
import { diffRoll } from "../lib/rollText";
import { useDwelledValue } from "../lib/useDwelledValue";

/** The leaving stretch is gone after its exit; kept until the entry has landed so the line does not resize twice. */
const ROLL_MS = 200;

type View = { text: string; leaving: string | null; tick: number };

export function RollingText({
  text,
  className,
  dwellMs = 0,
  settleMs = 0,
  title,
}: {
  text: string;
  className?: string;
  /** Each value stays on screen at least this long; 0 shows every change at once. */
  dwellMs?: number;
  /** A new value shows only once it has held this long (see useDwelledValue). */
  settleMs?: number;
  title?: string;
}) {
  const shown = useDwelledValue(text, dwellMs, settleMs);
  const [view, setView] = useState<View>(() => ({ text: shown, leaving: null, tick: 0 }));
  // A new value arrived: what is on screen now becomes the leaving stretch. A
  // roll still under way is settled first (its text is what the reader sees).
  if (view.text !== shown) {
    setView({ text: shown, leaving: view.text, tick: view.tick + 1 });
  }
  const current = view;

  useEffect(() => {
    if (current.leaving == null) return;
    const timer = setTimeout(
      () => setView((latest) => (latest.tick === current.tick ? { ...latest, leaving: null } : latest)),
      ROLL_MS,
    );
    return () => clearTimeout(timer);
  }, [current]);

  const roll = current.leaving == null ? null : diffRoll(current.leaving, current.text);
  // Text appended at the end (a tally gaining "· Read 6 files") slides out to
  // the right under the line's own edge, like Rune's layout travel; a changed
  // stretch in the middle (a count) keeps the vertical roll.
  const appending = roll != null && roll.out === "";
  return (
    <span className={className} title={title}>
      {roll ? (
        <>
          {roll.before}
          <span className="roll__slot">
            <span key={`out-${current.tick}`} className="roll__cell is-leaving" aria-hidden>
              {roll.out}
            </span>
            <span
              key={`in-${current.tick}`}
              className={appending ? "roll__cell is-entering is-appending" : "roll__cell is-entering"}
            >
              {roll.into}
            </span>
          </span>
          {roll.after}
        </>
      ) : (
        current.text
      )}
    </span>
  );
}
