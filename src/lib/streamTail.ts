/**
 * A stream's tail, parsed as what it is about to become (port of
 * opencode-rune's `rune-kit/src/markdown/stream.rs::close_tail`):
 *
 * - an emphasis, strike or code span opened in the last paragraph and not yet
 *   closed is parsed as already closed — its closers are added at the end —
 *   so the reply never shows a literal `**`, `~~` or backtick while the
 *   closer is still arriving;
 * - a link still arriving (`[text`, `[text](https://ex`) is parsed with its
 *   `]()` or `)` added, so its brackets never show;
 * - a run of markers at the very end, which may yet open or close a span
 *   (`and **`), is left out until the next character says which;
 * - a `[` at the end that may still become a task box (`- [x`) is left out
 *   with what follows.
 *
 * Only openers at a word's start count (`2 * 3` and `snake_case` stay text),
 * `~` counts only as `~~`, and anything inside a fence, indented code, raw
 * HTML block or display math is left alone: there, markers are text.
 *
 * Every change is at the end of the text, so offsets before it mean the same.
 * A finished document never comes here: settling renders the text as written.
 */

/** Block kinds whose tail is not an inline run: markers inside are text. */
const NOT_INLINE = [/^ {0,3}(`{3,}|~{3,})/, /^(?: {4}|\t)/, /^ {0,3}</, /^ {0,3}\$\$/];
/** A line that starts its own inline run: what was open above does not reach here. */
const NEW_RUN = /^ {0,3}(?:[-+*]|\d{1,9}[.)]|>|#{1,6}(?:\s|$))/;

const WHITESPACE = /\s/;
const isSpace = (ch: string | undefined) => ch == null || WHITESPACE.test(ch);
const isPunct = (ch: string | undefined) =>
  ch != null && !/[\p{L}\p{N}]/u.test(ch) && !WHITESPACE.test(ch);
const wordStart = (before: string | undefined) => isSpace(before) || isPunct(before);

type Open = {
  /** Where the opener starts in the source. */
  at: number;
  ch: string;
  /** How many marker characters are open. */
  n: number;
};

/** Length of the run of `ch` starting at `at`. */
function runLength(text: string, at: number): number {
  const ch = text[at]!;
  let end = at;
  while (end < text.length && text[end] === ch) end += 1;
  return end - at;
}

/** The start of the first later run of exactly `n` backticks, if any. */
function closingTicks(text: string, from: number, n: number): number | null {
  let at = from;
  while (at < text.length) {
    if (text[at] !== "`") {
      at += 1;
      continue;
    }
    const length = runLength(text, at);
    if (length === n) return at;
    at += length;
  }
  return null;
}

/** A bare URL starts here: its `_`, `*` and `~` are part of it. */
function urlAt(text: string, at: number): boolean {
  const rest = text.slice(at);
  const before = at > 0 ? text[at - 1] : undefined;
  return (
    (rest.startsWith("https://") || rest.startsWith("http://") || rest.startsWith("www.")) &&
    (before == null || WHITESPACE.test(before) || "(<[".includes(before))
  );
}

/** Whether a run of `ch` between `before` and `after` can open and can close a span. */
function flanks(ch: string, before: string | undefined, after: string): [boolean, boolean] {
  const left = !isSpace(after) && (!isPunct(after) || wordStart(before));
  const right = !isSpace(before) && (!isPunct(before) || wordStart(after));
  if (ch === "_") {
    return [left && (!right || isPunct(before)), right && (!left || isPunct(after))];
  }
  return [left && wordStart(before), right];
}

type Patch = { cut: number; closers: string };

/**
 * How to end `run` (which starts at `base` in the source) for its parse, or
 * null when it ends on nothing open.
 */
function closeTail(base: number, run: string): Patch | null {
  const length = run.length;
  const open: Open[] = [];
  let code: { at: number; n: number } | null = null;
  let cut = length;
  let at = 0;
  // Line starts that begin a new run drop what was open above them.
  const lineRunStarts = new Set<number>();
  {
    let line = 0;
    while (line < run.length && line >= 0) {
      const next = run.indexOf("\n", line);
      const end = next < 0 ? run.length : next;
      if (NEW_RUN.test(run.slice(line, end))) lineRunStarts.add(line);
      line = next < 0 ? -1 : next + 1;
    }
  }

  while (at < length) {
    const ch = run[at]!;
    if (ch === "\\") {
      at += 2;
      continue;
    }
    if (ch === "\n") {
      if (lineRunStarts.has(at + 1)) open.length = 0;
      at += 1;
      continue;
    }
    if (ch === "`") {
      const n = runLength(run, at);
      const closing = closingTicks(run, at + n, n);
      if (closing == null) {
        code = { at, n };
        break;
      }
      at = closing + n;
      continue;
    }
    if (ch === "!" && at + 1 === length && wordStart(run[at - 1])) {
      // At the very end: hidden while it may still open an image.
      cut = at;
      break;
    }
    if (ch === "[" && wordStart(run[at - 1])) {
      const start = at > 0 && run[at - 1] === "!" ? at - 1 : at;
      open.push({ at: start, ch: "[", n: at + 1 - start });
      at += 1;
      continue;
    }
    if (ch === "]") {
      let index = -1;
      for (let i = open.length - 1; i >= 0; i -= 1) {
        if (open[i]!.ch === "[") {
          index = i;
          break;
        }
      }
      if (index < 0) {
        at += 1;
        continue;
      }
      const next = run[at + 1];
      if (next == null) {
        // At the very end: hidden while it may still go on to `](`.
        cut = at;
        break;
      }
      if (next === "(") {
        const close = run.indexOf(")", at + 2);
        if (close >= 0) {
          open.length = index;
          at = close + 1;
        } else {
          open.length = index + 1;
          // Nothing closed the destination yet. A title still arriving (its
          // opening quote after the destination's whitespace) needs its quote
          // before the parenthesis, or the parse reads the whole thing as text.
          const rest = run.slice(at + 2);
          const title = rest.split(/\s/, 2)[1] ?? "";
          const quote = title[0];
          open[index]!.ch =
            (quote === '"' || quote === "'") && !(title.length > 1 && title.endsWith(quote))
              ? quote
              : "(";
          break;
        }
      } else {
        open.splice(index, 1);
        at += 1;
      }
      continue;
    }
    if ((ch === "h" || ch === "w") && urlAt(run, at)) {
      const space = run.slice(at).search(/\s/);
      at = space < 0 ? length : at + space;
      continue;
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      const n = runLength(run, at);
      const before = at > 0 ? run[at - 1] : undefined;
      const after = run[at + n];
      if (after == null) {
        // At the very end: hidden while it may still open or close a span.
        const mayClose = !isSpace(before) && open.some((o) => o.ch === ch);
        if (wordStart(before) || mayClose) cut = at;
        break;
      }
      if (ch === "~" && n !== 2) {
        at += n;
        continue;
      }
      const [opens, closes] = flanks(ch, before, after);
      let left = n;
      if (closes) {
        while (left > 0) {
          let index = -1;
          for (let i = open.length - 1; i >= 0; i -= 1) {
            if (open[i]!.ch === ch) {
              index = i;
              break;
            }
          }
          if (index < 0) break;
          const used = Math.min(open[index]!.n, left);
          open[index]!.n -= used;
          left -= used;
          if (open[index]!.n === 0) open.splice(index, 1);
        }
      }
      if (left > 0 && opens) open.push({ at: at + n - left, ch, n: left });
      at += n;
      continue;
    }
    at += 1;
  }

  if (code) {
    const content = run.slice(0, cut).replace(/`+$/, "").trimEnd().length;
    if (content <= code.at + code.n) {
      cut = code.at;
      code = null;
    } else {
      cut = content;
    }
  }
  if (!code) {
    // An opener with nothing after it yet is left out with what follows, as
    // is a `[x` that may still be a task box's.
    while (open.length > 0) {
      const last = open[open.length - 1]!;
      const rest = run.slice(last.at + last.n, cut).trimEnd();
      const empty = rest === "" || (last.ch === "[" && last.n === 1 && (rest === "x" || rest === "X"));
      if (!empty) break;
      cut = last.at;
      open.pop();
    }
  }

  let closers = "";
  if (code) {
    // A code span's content loses one space at each end only when it has both.
    if (run[code.at + code.n] === " ") closers += " ";
    closers += "`".repeat(code.n);
  }
  for (let i = open.length - 1; i >= 0; i -= 1) {
    const o = open[i]!;
    if (o.ch === "[") closers += "]()";
    else if (o.ch === "(") closers += ")";
    else if (o.ch === '"' || o.ch === "'") closers += `${o.ch})`;
    else closers += o.ch.repeat(o.n);
  }
  if (cut >= length && closers === "") return null;
  return { cut: base + cut, closers };
}

/**
 * Where the trailing `|` line starts, when it may still become a table's
 * header or row and so must not draw as a full-width paragraph first (port of
 * the same in Rune's stream.rs): a lone `|` line still arriving, a finished
 * one that may be a header waiting for its delimiter row, or a header with its
 * delimiter row still arriving. A row of a table whose delimiter already
 * landed is not held — it is a row, and shows as it grows.
 */
function heldTable(src: string): number | null {
  const body = src.endsWith("\n") ? src.slice(0, -1) : src;
  const open = body.length === src.length;
  const lines = body.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const piped = (line: string) => line.trimStart().startsWith("|");
  const delim = (line: string) => line.trim() !== "" && /^[|:\- ]+$/.test(line.trim());
  const last = lines.length - 1;
  if (last < 0 || !piped(lines[last]!)) return null;
  let block = last;
  while (block > 0 && piped(lines[block - 1]!)) block -= 1;
  let hasDelimiter = false;
  for (let i = block; i < last; i += 1) {
    if (delim(lines[i]!)) hasDelimiter = true;
  }
  if (open) {
    if (delim(lines[last]!)) {
      // A delimiter row still arriving: its header waits with it, when the
      // two are a block of their own.
      return block === last - 1 && !delim(lines[block]!) ? starts[block]! : starts[last]!;
    }
    // The last line is a row of a table that already has its delimiter row.
    if (hasDelimiter) return null;
    return starts[last]!;
  }
  // A finished line under another pipe line isn't a header, and it isn't.
  return last === 0 || !piped(lines[last - 1]!) ? starts[last]! : null;
}

/**
 * `source` with its streaming tail closed: the block renders as what it is
 * about to become, never as half-typed markers. A source that ends on nothing
 * open comes back unchanged.
 */
export function closeStreamingTail(source: string): string {
  if (source.length === 0) return source;
  // Not an inline run at all: markers in there are text.
  const firstLine = source.slice(0, source.indexOf("\n") < 0 ? source.length : source.indexOf("\n"));
  if (NOT_INLINE.some((test) => test.test(firstLine))) return source;

  const hold = heldTable(source);
  if (hold != null) source = source.slice(0, hold).replace(/\s+$/, "");
  // A list item that is only a task box so far: the box is not a link, and
  // until its label starts it would show as `[]`. It waits like a lone marker.
  const taskOnly = /(?:^|\n)(?: {0,3}[-+*]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]*$/.exec(source);
  if (taskOnly) {
    const at = taskOnly.index + (taskOnly[0].startsWith("\n") ? 1 : 0);
    source = source.slice(0, at).replace(/\s+$/, "");
  }
  if (source.length === 0) return source;

  // The run the source ends in: after the last blank line.
  let start = source.lastIndexOf("\n\n");
  start = start < 0 ? 0 : start + 2;
  // A table row's tail is one cell: only what is after its last pipe counts.
  const lineStart = source.lastIndexOf("\n", source.length - 1) + 1;
  if (source.slice(lineStart).trimStart().startsWith("|")) start = source.lastIndexOf("|", source.length - 1) + 1;

  const run = source.slice(start);
  const patch = closeTail(start, run);
  if (!patch) return source;
  return source.slice(0, patch.cut).trimEnd() + patch.closers;
}
