// Presentation helpers for the diff viewer. Nothing here rewrites the patch:
// the same parsed lines are just classified for display (whitespace-only
// add/del pairs, inline word/char changes) and searched. DiffPage and
// UnifiedDiffView both use these so the find counter and the highlighted rows
// can never disagree.

import { parseUnifiedDiff, type DiffLine } from "./annotations";

/** Same row ceiling as the transcript diff card (audit P1-A). */
export const DIFF_MAX_RENDER_LINES = 1000;

/** A half-open `[start, end)` span inside a line's text (without its +/- marker). */
export type DiffRange = { start: number; end: number };

export type DiffDisplayLine = {
  line: DiffLine;
  /** Index in the untruncated parse, for stable keys. */
  rawIndex: number;
  /** Collapsed hunk gap marker (only with `elideUnchanged`). */
  elide: boolean;
  /** The truncation announcement sits after this row. */
  showTruncation: boolean;
  /** add/del pair whose only difference is whitespace. */
  wsIgnored: boolean;
  /** Presentation-only changed spans (word / CJK char level) inside `diffLineText(line)`. */
  inline: DiffRange[];
};

export type DiffDisplay = {
  lines: DiffDisplayLine[];
  elidedMiddle: number;
};

export type DiffMatch = {
  /** Row in `DiffDisplay.lines`. */
  row: number;
  /** Offsets into the line text without its +/-/space marker. */
  start: number;
  end: number;
};

/** Whitespace-insensitive comparison key for one diff line. */
export function squashDiffText(raw: string): string {
  return raw.replace(/^[-+ ]/, "").replace(/\s+/g, "");
}

type DiffToken = {
  start: number;
  end: number;
  text: string;
  /** Whitespace runs never show a highlight by themselves. */
  space: boolean;
};

/** CJK, kana, hangul and full-width forms are compared per character. */
function isWideChar(codePoint: number): boolean {
  return (
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef) ||
    (codePoint >= 0x20000 && codePoint <= 0x2fa1f)
  );
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const WHITESPACE = /\s/;

function tokenizeDiffText(text: string): DiffToken[] {
  const tokens: DiffToken[] = [];
  let index = 0;
  while (index < text.length) {
    const codePoint = text.codePointAt(index)!;
    const char = String.fromCodePoint(codePoint);
    const width = char.length;
    if (WHITESPACE.test(char)) {
      let end = index + width;
      while (end < text.length) {
        const next = String.fromCodePoint(text.codePointAt(end)!);
        if (!WHITESPACE.test(next)) break;
        end += next.length;
      }
      tokens.push({ start: index, end, text: text.slice(index, end), space: true });
      index = end;
      continue;
    }
    if (isWideChar(codePoint)) {
      tokens.push({ start: index, end: index + width, text: char, space: false });
      index += width;
      continue;
    }
    if (WORD_CHAR.test(char)) {
      let end = index + width;
      while (end < text.length) {
        const nextCp = text.codePointAt(end)!;
        const next = String.fromCodePoint(nextCp);
        if (isWideChar(nextCp) || !WORD_CHAR.test(next)) break;
        end += next.length;
      }
      tokens.push({ start: index, end, text: text.slice(index, end), space: false });
      index = end;
      continue;
    }
    tokens.push({ start: index, end: index + width, text: char, space: false });
    index += width;
  }
  return tokens;
}

function trimSpaceRange(text: string, range: DiffRange): DiffRange | null {
  let { start, end } = range;
  while (start < end && /\s/.test(text[start]!)) start += 1;
  while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
  return end > start ? { start, end } : null;
}

/** Merge adjacent changed tokens and drop whitespace-only spans. */
function rangesFromChanged(
  text: string,
  tokens: DiffToken[],
  changed: boolean[],
): DiffRange[] {
  const ranges: DiffRange[] = [];
  let cursor = 0;
  while (cursor < tokens.length) {
    if (!changed[cursor]) {
      cursor += 1;
      continue;
    }
    const first = tokens[cursor]!;
    const start = first.start;
    let end = first.end;
    cursor += 1;
    while (cursor < tokens.length && changed[cursor]) {
      end = tokens[cursor]!.end;
      cursor += 1;
    }
    const merged = trimSpaceRange(text, { start, end });
    if (merged) {
      const previous = ranges[ranges.length - 1];
      if (previous && merged.start <= previous.end) {
        previous.end = Math.max(previous.end, merged.end);
      } else {
        ranges.push(merged);
      }
    }
  }
  return ranges;
}

/**
 * Word- / character-level diff of two paired lines (markers already stripped).
 * English/digits compare per word, CJK per character, punctuation per char.
 * Only the genuinely changed middle is returned; the patch text is untouched.
 */
export function computeInlineDiff(
  oldText: string,
  newText: string,
): { removed: DiffRange[]; added: DiffRange[] } {
  const empty = { removed: [], added: [] };
  if (oldText === newText) return empty;
  // Long lines (minified / generated dumps) stay readable without O(n*m) work.
  if (oldText.length > 4000 || newText.length > 4000) return empty;

  const oldTokens = tokenizeDiffText(oldText);
  const newTokens = tokenizeDiffText(newText);
  let prefix = 0;
  while (
    prefix < oldTokens.length &&
    prefix < newTokens.length &&
    oldTokens[prefix]!.text === newTokens[prefix]!.text
  ) {
    prefix += 1;
  }
  let oldEnd = oldTokens.length;
  let newEnd = newTokens.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldTokens[oldEnd - 1]!.text === newTokens[newEnd - 1]!.text
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const oldMid = oldTokens.slice(prefix, oldEnd);
  const newMid = newTokens.slice(prefix, newEnd);
  if (oldMid.length === 0 && newMid.length === 0) return empty;

  const oldChanged = oldMid.map(() => true);
  const newChanged = newMid.map(() => true);

  // LCS of the changed middle; fall back to "whole middle changed" if huge.
  const cells = oldMid.length * newMid.length;
  if (oldMid.length > 0 && newMid.length > 0 && cells <= 250_000) {
    const rows = oldMid.length;
    const cols = newMid.length;
    const width = cols + 1;
    const table = new Uint16Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = cols - 1; j >= 0; j -= 1) {
        table[i * width + j] =
          oldMid[i]!.text === newMid[j]!.text
            ? table[(i + 1) * width + (j + 1)]! + 1
            : Math.max(table[(i + 1) * width + j]!, table[i * width + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (oldMid[i]!.text === newMid[j]!.text) {
        oldChanged[i] = false;
        newChanged[j] = false;
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j]! >= table[i * width + (j + 1)]!) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }

  return {
    removed: rangesFromChanged(oldText, oldMid, oldChanged),
    added: rangesFromChanged(newText, newMid, newChanged),
  };
}

/**
 * Walk change blocks (del run followed by add run): mark whitespace-only pairs
 * and attach inline word/char ranges to paired rows. They are still rendered
 * (and still commentable) -- only their colour is softened, so "ignore
 * whitespace" never hides a line the reviewer could act on.
 */
function analyzeChangeBlocks(
  lines: DiffLine[],
  ignoreWhitespace: boolean,
  wordDiff: boolean,
): { ws: Set<number>; inline: Map<number, DiffRange[]> } {
  const ws = new Set<number>();
  const inline = new Map<number, DiffRange[]>();
  let i = 0;
  while (i < lines.length) {
    const current = lines[i];
    if (!current || current.type !== "del") {
      i += 1;
      continue;
    }
    let delEnd = i;
    while (delEnd < lines.length && lines[delEnd]?.type === "del") delEnd += 1;
    let addEnd = delEnd;
    while (addEnd < lines.length && lines[addEnd]?.type === "add") addEnd += 1;
    const dels = lines.slice(i, delEnd);
    const adds = lines.slice(delEnd, addEnd);
    const pairs = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairs; k += 1) {
      const removed = dels[k];
      const added = adds[k];
      if (!removed || !added) continue;
      const sameSquashed = squashDiffText(removed.raw) === squashDiffText(added.raw);
      if (ignoreWhitespace && sameSquashed) {
        ws.add(i + k);
        ws.add(delEnd + k);
        continue;
      }
      if (wordDiff) {
        const diff = computeInlineDiff(diffLineText(removed), diffLineText(added));
        if (diff.removed.length > 0) inline.set(i + k, diff.removed);
        if (diff.added.length > 0) inline.set(delEnd + k, diff.added);
      }
    }
    i = addEnd > i ? addEnd : i + 1;
  }
  return { ws, inline };
}

/**
 * Build the rows UnifiedDiffView actually paints: head/tail kept when a diff
 * is oversized, hunk gaps elided on request, whitespace-only pairs softened
 * and inline word/char ranges attached to paired add/del rows.
 */
export function buildDiffDisplay(
  text: string,
  options: { ignoreWhitespace?: boolean; elideUnchanged?: boolean; wordDiff?: boolean } = {},
): DiffDisplay {
  if (!text) return { lines: [], elidedMiddle: 0 };
  const all = parseUnifiedDiff(text);
  let kept = all;
  let elidedMiddle = 0;
  let head = all.length;
  if (all.length > DIFF_MAX_RENDER_LINES) {
    head = Math.floor(DIFF_MAX_RENDER_LINES * 0.7);
    const tail = DIFF_MAX_RENDER_LINES - head;
    kept = [...all.slice(0, head), ...all.slice(all.length - tail)];
    elidedMiddle = all.length - DIFF_MAX_RENDER_LINES;
  }
  const wordDiff = options.wordDiff !== false;
  const analyzed = analyzeChangeBlocks(kept, Boolean(options.ignoreWhitespace), wordDiff);
  let seenHunk = false;
  const lines = kept.map((line, index) => {
    const elide = Boolean(options.elideUnchanged && line.type === "hunk" && seenHunk);
    if (line.type === "hunk") seenHunk = true;
    return {
      line,
      rawIndex: index,
      elide,
      showTruncation: elidedMiddle > 0 && index === head,
      wsIgnored: analyzed.ws.has(index),
      inline: analyzed.inline.get(index) ?? [],
    };
  });
  return { lines, elidedMiddle };
}

/** The searchable body of a diff line: its text without the marker. */
export function diffLineText(line: DiffLine): string {
  return line.raw.replace(/^[-+ ]/, "");
}

/**
 * Case-insensitive matches over the rendered, loaded rows. Hunk headers and
 * file metadata are skipped; matches never span two lines.
 */
export function findDiffMatches(lines: DiffDisplayLine[], query: string): DiffMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: DiffMatch[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const row = lines[index]!;
    if (row.elide) continue;
    if (row.line.type === "hunk" || row.line.type === "meta") continue;
    const hay = diffLineText(row.line).toLowerCase();
    let from = 0;
    while (from <= hay.length) {
      const at = hay.indexOf(needle, from);
      if (at < 0) break;
      matches.push({ row: index, start: at, end: at + needle.length });
      if (matches.length >= 5000) return matches;
      from = at + Math.max(1, needle.length);
    }
  }
  return matches;
}
