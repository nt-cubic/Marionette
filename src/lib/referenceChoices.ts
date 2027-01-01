import type { SessionReferenceTarget } from "./referenceDraft";

export type ComposerConversation = SessionReferenceTarget & {
  label: string;
  agentLabel: string;
  projectLabel: string;
  lastActiveAt: string;
};
export type ReferenceChoices = {
  available: () => boolean;
  list: () => readonly ComposerConversation[];
};

const fold = (s: string) => s.normalize("NFKC").trim().toLowerCase();

/** Rank title matches before project/Agent hints. Input rows are already in
 * tab/project/recency order. Apply the display cap only after matching. */
export function matchConversations(
  rows: readonly ComposerConversation[],
  raw: string,
  attached: ReadonlySet<string>,
  expanded: boolean,
) {
  const query = fold(raw.replace(/^@/, ""));
  const buckets: ComposerConversation[][] = [[], [], [], []];
  const limit = expanded || query ? 30 : 3;
  const words = query.split(/\s+/);
  for (const row of rows) {
    if (attached.has(row.sessionId)) continue;
    if (!query) {
      buckets[0]!.push(row);
      if (buckets[0]!.length === limit) break;
      continue;
    }
    const title = fold(row.label);
    const score = title === query ? 0 : title.startsWith(query) ? 1 : title.includes(query) ? 2 : 3;
    if (score === 3) {
      const text = title + " " + fold(row.projectLabel) + " " + fold(row.agentLabel);
      if (!words.every(word => text.includes(word))) continue;
    }
    if (buckets[score]!.length < limit) buckets[score]!.push(row);
    if (buckets[0]!.length === limit) break;
  }
  return buckets.flat().slice(0, limit);
}
