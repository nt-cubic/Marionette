import type { TranscriptPage } from "./api";
import type { SessionEvent } from "./types";
import { parseTranscriptEvents } from "./transcript";

export type HistoryProblem = "unavailable" | "incomplete";
export type HistoryHead = { firstLine: number; loading: boolean; problem?: HistoryProblem };

/** An IPC failure, a short read and an unsupported row are all different
 * from a complete history. Never advance the on-disk cursor through a hole. */
export function completePage(
  page: TranscriptPage,
  parsed: SessionEvent[],
  first: number,
  count: number,
  id: string,
) {
  return Number.isSafeInteger(first) && first >= 0 && Number.isSafeInteger(count) && count >= 0 &&
    page.firstLine === first && page.totalLines >= first + count &&
    page.events.length === count && parsed.length === count &&
    parsed.every(event => event.sessionId === id);
}

type Source = {
  get: (id: string) => HistoryHead | undefined;
  set: (id: string, head: HistoryHead | null) => void;
  read: (id: string, first: number, count: number) => Promise<TranscriptPage>;
  prepend: (id: string, events: SessionEvent[]) => void;
  failed: (id: string, error: unknown) => void;
};

/** Share overlapping page requests. An edit or a flush arriving during a
 * manual page waits for it and then reads only the missing prefix. A reload
 * or ownership change replaces the head and invalidates the old response. */
export class TranscriptPager {
  private pending = new Map<string, { marker: HistoryHead; result: Promise<boolean> }>();

  constructor(private source: Source, private pageSize: number) {}

  async previous(id: string, full = false): Promise<boolean> {
    const head = this.source.get(id);
    if (!head) return true;
    if (head.problem) return false;
    const active = this.pending.get(id);
    if (active?.marker === head) {
      if (!await active.result) return false;
      return !full || this.previous(id, true);
    }
    if (head.loading || head.firstLine <= 0) return false;
    const marker: HistoryHead = { ...head, loading: true };
    const first = full ? 0 : Math.max(0, head.firstLine - this.pageSize);
    const count = head.firstLine - first;
    this.source.set(id, marker);
    const result = this.fetch(id, marker, first, count);
    this.pending.set(id, { marker, result });
    try {
      return await result;
    } finally {
      if (this.pending.get(id)?.marker === marker) this.pending.delete(id);
    }
  }

  private async fetch(id: string, marker: HistoryHead, first: number, count: number): Promise<boolean> {
    try {
      const page = await this.source.read(id, first, count);
      if (this.source.get(id) !== marker) return false;
      const parsed = parseTranscriptEvents(page.events);
      if (!completePage(page, parsed, first, count, id)) throw new Error("Incomplete transcript page");
      this.source.prepend(id, parsed);
      this.source.set(id, first ? { firstLine: first, loading: false } : null);
      return true;
    } catch (error) {
      if (this.source.get(id) !== marker) return false;
      this.source.set(id, { firstLine: marker.firstLine, loading: false });
      this.source.failed(id, error);
      return false;
    }
  }
}
