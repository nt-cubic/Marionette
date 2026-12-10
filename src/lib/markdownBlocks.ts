/**
 * Top-level block ranges of a Markdown text, so a long message can be
 * rendered piece by piece: while a reply streams, only the piece that is
 * still growing is parsed again; the pieces before it keep what they
 * rendered.
 *
 * A range ends where a blank line ends a top-level block. Blank lines inside
 * a construct never end one:
 *
 * - fenced code (``` / ~~~), display math (`$$ … $$`, when `math`), raw HTML
 *   that runs to a closing tag (`<pre>`, `<script>`, `<style>`, `<textarea>`,
 *   `<!-- … -->`);
 * - a list: a blank line followed by an indented line or another item
 *   continues it (a loose list is one block in CommonMark);
 * - indented code: a blank line between two indented lines.
 *
 * A blank line at the very end of the text ends nothing yet — whether it does
 * depends on the next non-blank line, which has not arrived. It becomes a
 * boundary only once that line has, which is what keeps ranges stable while
 * text is appended: a range followed by a boundary never changes again.
 *
 * Link reference definitions are document-wide in Markdown, so they are
 * collected separately (`definitions`) and the caller prepends them to every
 * piece; on their own they render nothing.
 *
 * Footnotes (remark-gfm has them) are document-wide too and cannot be moved
 * into the pieces that way: every piece would grow its own footnote section.
 * A text that defines a footnote is therefore returned as one range — parsed
 * whole, as before. Definitions arrive at the end of a reply, so the stretch
 * before them still renders block by block.
 *
 * Pure string work, no React: scripts/verify-markdown-blocks.mts runs it
 * directly and checks, piece by piece, that rendering the ranges in sequence
 * renders the same as rendering the whole text.
 */

export type MarkdownBlockRange = { start: number; end: number };

export type MarkdownBlocks = {
  /**
   * Non-empty top-level blocks, in order; the last one may still be growing. A
   * block that is only link reference definitions renders nothing and is not
   * listed.
   */
  ranges: MarkdownBlockRange[];
  /** Link reference definitions found outside code, first one per label, in document order. */
  definitions: string;
};

const BLANK = /^[ \t\r\f\v]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const LIST_MARKER = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
/** A footnote definition (`[^1]: note`): the text has to stay in one piece. */
const FOOTNOTE_DEFINITION = /^ {0,3}\[\^[^\]\s]+\]:/;
/**
 * A complete link reference definition: label, destination, optionally one
 * complete title. While a title is still arriving (`[docs]: /x "Doc`) the
 * line is not a definition yet and CommonMark shows it as prose — so it must
 * not match here either.
 */
const DEFINITION =
  /^ {0,3}\[((?:\\.|[^\]\\]){1,999})\]:[ \t]*(?:<[^<>]*>|\\.|[^\s\\])(?:\\.|[^\s\\])*(?:[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?[ \t]*$/;
const INDENTED_CODE = /^(?: {4}|\t)/;
const INDENTED = /^[ \t]/;
/** Raw HTML blocks that CommonMark lets run across blank lines, and what closes them. */
const HTML_UNTIL: ReadonlyArray<readonly [RegExp, string]> = [
  [/^<!--/, "-->"],
  [/^<pre[\s>]/i, "</pre"],
  [/^<script[\s>]/i, "</script"],
  [/^<style[\s>]/i, "</style"],
  [/^<textarea[\s>]/i, "</textarea"],
];

/** The line that closes an open fence: same marker, at least as long, nothing after ticks. */
function closesFence(line: string, marker: string, length: number): boolean {
  const match = FENCE_OPEN.exec(line);
  if (!match) return false;
  const fence = match[1]!;
  if (fence[0] !== marker || fence.length < length) return false;
  // Info strings are for the opening fence; a backtick closer has nothing after it.
  return marker === "~" || line.slice(match[0].length).trim() === "";
}

/** `$$` at the start of the line with no closing pair on the line: display math opens. */
function opensMath(line: string): boolean {
  if (!/^ {0,3}\$\$/.test(line)) return false;
  let pairs = 0;
  for (let at = line.indexOf("$$", 3); at >= 0; at = line.indexOf("$$", at + 2)) pairs += 1;
  return pairs % 2 === 0;
}

export function splitMarkdownBlocks(text: string, options: { math?: boolean } = {}): MarkdownBlocks {
  const ranges: MarkdownBlockRange[] = [];
  const math = options.math === true;
  const definitions: string[] = [];
  const labels = new Set<string>();

  let fenceMarker: string | null = null;
  let fenceLength = 0;
  let mathOpen = false;
  let htmlClose: string | null = null;
  let inList = false;
  let prevIndented = false;
  /** First character of the block being collected; -1 until it begins. */
  let start = -1;
  /**
   * End of the last non-blank line: where a block ends. The blank lines after
   * it are left out, the line itself is kept as written — trailing spaces are
   * content inside indented code.
   */
  let lineEnd = 0;
  /** A run of blank lines precedes the current line. */
  let afterBlank = false;
  /** The block so far is nothing but link reference definitions. */
  let invisible = false;
  /** Start of the first block; where a whole-text range would begin. */
  let firstStart = -1;
  let hasFootnote = false;

  const lines = text.split("\n");
  let at = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const lineStart = at;
    at += line.length + 1;

    if (BLANK.test(line)) {
      if (start >= 0) afterBlank = true;
      continue;
    }

    if (afterBlank) {
      const inside =
        fenceMarker !== null || mathOpen || htmlClose !== null;
      const continues = inList ? INDENTED.test(line) || LIST_MARKER.test(line) : prevIndented && INDENTED_CODE.test(line);
      if (!inside && !continues) {
        // Blank lines after indented code may or may not be its content, so
        // the block keeps all of them (the parser drops the surplus).
        if (!invisible) ranges.push({ start, end: prevIndented ? lineStart : lineEnd });
        start = lineStart;
        inList = false;
        prevIndented = false;
        invisible = true;
      }
      afterBlank = false;
    } else if (start < 0) {
      start = lineStart;
      invisible = true;
    }
    if (firstStart < 0) firstStart = start;

    // A link reference definition renders nothing on its own, so a block made
    // only of them is left out (it is in `definitions` already).
    const plain = fenceMarker === null && !mathOpen && htmlClose === null;
    const footnote = plain && FOOTNOTE_DEFINITION.test(line);
    if (footnote) hasFootnote = true;
    const definition = plain && !footnote ? DEFINITION.exec(line) : null;
    if (!definition) invisible = false;

    if (fenceMarker !== null) {
      if (closesFence(line, fenceMarker, fenceLength)) fenceMarker = null;
    } else if (mathOpen) {
      if (line.includes("$$")) mathOpen = false;
    } else if (htmlClose !== null) {
      if (line.includes(htmlClose)) htmlClose = null;
    } else {
      const fence = FENCE_OPEN.exec(line);
      if (fence) {
        fenceMarker = fence[1]![0]!;
        fenceLength = fence[1]!.length;
      } else if (math && opensMath(line)) {
        mathOpen = true;
      } else {
        for (const [opens, close] of HTML_UNTIL) {
          if (opens.test(line)) {
            htmlClose = close;
            break;
          }
        }
        if (htmlClose === null) {
          if (!inList && LIST_MARKER.test(line)) inList = true;
          if (definition) {
            const label = definition[1]!.trim().toLowerCase().replace(/\s+/g, " ");
            if (!labels.has(label)) {
              labels.add(label);
              definitions.push(line.trim());
            }
          }
        }
      }
      prevIndented = INDENTED_CODE.test(line);
    }
    lineEnd = lineStart + line.length;
  }

  // Where the last block ends when the text stops. Blank lines after it are
  // left out — except where they may still be its content: inside a fence,
  // display math or a raw HTML block they are; after indented code the
  // parser decides later.
  const end =
    fenceMarker !== null || mathOpen || htmlClose !== null || prevIndented ? text.length : lineEnd;
  if (start >= 0 && !invisible) ranges.push({ start, end });
  if (hasFootnote && firstStart >= 0) {
    return { ranges: [{ start: firstStart, end }], definitions: "" };
  }
  return { ranges, definitions: definitions.join("\n") };
}

/** The Markdown one range renders as: its text, with the document's definitions in front. */
export function markdownBlockSource(text: string, range: MarkdownBlockRange, definitions: string): string {
  const body = text.slice(range.start, range.end);
  return definitions ? `${definitions}\n\n${body}` : body;
}
