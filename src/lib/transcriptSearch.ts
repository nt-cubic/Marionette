import type { TranscriptSearchHit } from "./api";

export type SearchCandidate = { id: string; label: string };
export type SearchBatch = { hits: TranscriptSearchHit[]; consumed: number; failed: number };
export type BodyProgress = { hits: TranscriptSearchHit[]; checked: number; total: number };
export type SearchRun = { signal: AbortSignal; progress: (page: BodyProgress) => void };

/** Each command may rebuild only two cold sidecars. Continue with the
 * unvisited suffix while the original query is still visible. A single
 * result limit applies to the whole search. Never reorder earlier matches. */
export async function searchBatches(
  sessions: SearchCandidate[],
  limit: number,
  read: (candidates: SearchCandidate[], remaining: number) => Promise<SearchBatch>,
  run?: SearchRun,
) {
  const hits: TranscriptSearchHit[] = [];
  const unique = [...new Map(sessions.map(s => [s.id, s])).values()];
  const total = unique.length;
  let checked = 0, failed = 0;
  while (checked < total && hits.length < limit) {
    if (run?.signal.aborted) break;
    const chunk = unique.slice(checked, checked + 32);
    const page = await read(chunk, limit - hits.length);
    if (run?.signal.aborted) break;
    if (!Number.isInteger(page.consumed) || page.consumed < 1 || page.consumed > chunk.length) {
      throw new Error("Invalid transcript index cursor");
    }
    checked += page.consumed;
    failed += page.failed;
    hits.push(...page.hits.slice(0, limit - hits.length));
    if (checked < total || failed) run?.progress({ hits: hits.slice(), checked, total });
  }
  if (failed && !run?.signal.aborted) throw new Error("Some conversations could not be indexed");
  return hits;
}

/** Map the UTF-16 offsets of a folded match back to whole source characters
 * when a case mapping expands, e.g. Turkish dotted I. */
export function matchSpans(text: string, query: string): [number, number][] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hay = text.toLowerCase();
  const spans: [number, number][] = [];
  let offset = 0;
  while (offset < hay.length) {
    const at = hay.indexOf(q, offset);
    if (at < 0) break;
    offset = at + q.length;
    spans.push([at, offset]);
  }
  if (!spans.length || hay.length === text.length) return spans;
  let source = 0, folded = 0, i = 0;
  for (const ch of text) {
    const next = folded + ch.toLowerCase().length;
    const span = spans[i];
    if (!span) break;
    if (span[0] >= folded && span[0] < next) span[0] = source;
    source += ch.length;
    if (span[1] <= next) {
      span[1] = source;
      i++;
    }
    folded = next;
  }
  return spans;
}
