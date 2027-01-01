import { useLayoutEffect, useRef } from "react";
import type { SessionEvent } from "./types";

/**
 * Paging adds the original event objects after a freshly parsed prefix.
 * Keep indices used for identity separate from the actual indices used to
 * address the transcript. A tool run may group several events into one row.
 */
export function useHistoryOrigin(session: string, events: SessionEvent[]) {
  const committed = useRef<{session: string; head?: SessionEvent; origin: number}>();
  const previous = committed.current?.session === session ? committed.current : null;
  const head = events[0];
  const added = previous?.head && previous.head !== head ? Math.max(0, events.indexOf(previous.head)) : 0;
  const origin = (previous?.origin ?? 0) - added;
  useLayoutEffect(() => {
    committed.current = { session, head, origin };
  }, [session, head, origin]);
  return { origin, added };
}

type HistoryRow =
  | { kind: "row"; index: number }
  | { kind: "activity"; items: readonly { index: number }[] }
  | { kind: "staff_task" | "delivery" };

/** A partially loaded tool run can acquire earlier steps in the same row. */
export function countPrependedRows(rows: readonly HistoryRow[], added: number) {
  if (!added) return 0;
  const index = rows.findIndex(row => row.kind === "row" ? row.index >= added
    : row.kind === "activity" && row.items[row.items.length - 1]!.index >= added);
  return Math.max(0, index);
}

export function useHistoryRowOrigin(session: string, rows: readonly HistoryRow[], added: number) {
  const committed = useRef<{session: string; origin: number}>();
  const previous = committed.current?.session === session ? committed.current.origin : 0;
  const origin = previous - countPrependedRows(rows, added);
  useLayoutEffect(() => {
    committed.current = { session, origin };
  }, [session, origin]);
  return origin;
}
