import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { type DiffLine } from "../lib/annotations";
import {
  buildDiffDisplay,
  diffLineText,
  findDiffMatches,
  type DiffDisplayLine,
  type DiffMatch,
  type DiffRange,
} from "../lib/diffPresentation";
import { useT } from "../lib/i18n";

export type DiffLineComment = {
  side: "old" | "new";
  lineNumber: number;
  /** Line text without its +/-/space prefix. */
  quoted: string;
};

export type DiffViewMode = "unified" | "split";

type UnifiedDiffViewProps = {
  text: string;
  className?: string;
  /** Click a line -> pin an annotation for the next send. */
  onLineComment?: (comment: DiffLineComment) => void;
  /**
   * Elide the gap between hunks with a clickable gap marker (Codex-style)
   * instead of showing every hunk header; clicking expands the folded hunk.
   * Only matters for multi-hunk diffs.
   */
  elideUnchanged?: boolean;
  /**
   * Presentation only: soften add/del pairs that differ solely in whitespace.
   * Both lines stay rendered and commentable; the patch text is untouched.
   */
  ignoreWhitespace?: boolean;
  /** Presentation only: highlight occurrences in the rendered lines. */
  findQuery?: string;
  /** The active match from `findDiffMatches`; gets the "current" marker. */
  activeMatch?: DiffMatch | null;
  /** Presentation mode: classic single column (default) or old/new side by side. */
  viewMode?: DiffViewMode;
  /** Presentation only: word/CJK-character inline highlight on paired lines (default on). */
  wordDiff?: boolean;
};

function lineClass(line: DiffLine, wsIgnored: boolean): string {
  const base = "file-diff-card__line";
  const withKind =
    line.type === "add"
      ? `${base} is-add`
      : line.type === "del"
        ? `${base} is-del`
        : line.type === "hunk"
          ? `${base} is-hunk`
          : line.type === "meta"
            ? `${base} is-meta`
            : base;
  return wsIgnored ? `${withKind} is-ws-ignored` : withKind;
}

/** Which side a line's number belongs to (context counts as the new file). */
function lineSide(line: DiffLine): "old" | "new" | null {
  if (line.type === "add") return "new";
  if (line.type === "del") return "old";
  if (line.type === "ctx") return "new";
  return null;
}

function clampOffset(value: number, length: number): number {
  return Math.max(0, Math.min(length, value));
}

/**
 * Paint find hits and inline word/char change spans of one rendered line.
 * The active find match is marked so scrollIntoView can land on it.
 */
function renderLineBody(
  content: string,
  hits: DiffMatch[],
  row: number,
  active: DiffMatch | null | undefined,
  inline: DiffRange[],
): ReactNode {
  if (hits.length === 0 && inline.length === 0) return content || " ";
  const points = new Set<number>([0, content.length]);
  for (const hit of hits) {
    points.add(clampOffset(hit.start, content.length));
    points.add(clampOffset(hit.end, content.length));
  }
  for (const range of inline) {
    points.add(clampOffset(range.start, content.length));
    points.add(clampOffset(range.end, content.length));
  }
  const ordered = [...points].sort((a, b) => a - b);
  const nodes: ReactNode[] = [];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const from = ordered[i]!;
    const to = ordered[i + 1]!;
    if (to <= from) continue;
    const slice = content.slice(from, to);
    const hit = hits.find((candidate) => candidate.start <= from && to <= candidate.end);
    const inChanged = inline.some((range) => range.start <= from && to <= range.end);
    if (hit) {
      const current =
        active != null &&
        active.row === row &&
        active.start === hit.start &&
        active.end === hit.end;
      nodes.push(
        <mark
          key={`h-${from}-${to}`}
          className={`file-diff-card__hit${current ? " is-current" : ""}`}
        >
          {inChanged ? <span className="file-diff-card__chg">{slice}</span> : slice}
        </mark>,
      );
    } else if (inChanged) {
      nodes.push(
        <span key={`c-${from}-${to}`} className="file-diff-card__chg">
          {slice}
        </span>,
      );
    } else {
      nodes.push(slice);
    }
  }
  return nodes.length > 0 ? nodes : content || " ";
}

/** Shared line-numbered diff renderer for tool cards, previews and dialogs. */
export function UnifiedDiffView({
  text,
  className,
  onLineComment,
  elideUnchanged = false,
  ignoreWhitespace = false,
  findQuery = "",
  activeMatch = null,
  viewMode = "unified",
  wordDiff = true,
}: UnifiedDiffViewProps) {
  const t = useT();
  const containerRef = useRef<HTMLElement | null>(null);
  const setContainer = useCallback((node: HTMLElement | null) => {
    containerRef.current = node;
  }, []);
  const [expandedGaps, setExpandedGaps] = useState<Set<number>>(() => new Set());
  const display = useMemo(
    () => buildDiffDisplay(text, { ignoreWhitespace, elideUnchanged, wordDiff }),
    [text, ignoreWhitespace, elideUnchanged, wordDiff],
  );
  const rows = display.lines;
  useEffect(() => {
    setExpandedGaps(new Set());
  }, [text, elideUnchanged]);

  const matchesByRow = useMemo(() => {
    const map = new Map<number, DiffMatch[]>();
    if (!findQuery.trim()) return map;
    for (const match of findDiffMatches(rows, findQuery)) {
      const list = map.get(match.row);
      if (list) list.push(match);
      else map.set(match.row, [match]);
    }
    return map;
  }, [findQuery, rows]);

  // Keep the current match in view. This is a local scrollIntoView on the
  // marker, so it works whether the diff sits in the page or a tool card.
  useEffect(() => {
    if (!activeMatch) return;
    const el = containerRef.current?.querySelector(".file-diff-card__hit.is-current");
    el?.scrollIntoView({ block: "center" });
  }, [activeMatch?.row, activeMatch?.start, viewMode]);

  const toggleGap = (index: number) => {
    setExpandedGaps((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const renderCodeContent = (
    row: DiffDisplayLine,
    index: number,
    options: {
      commentable: boolean;
      side: "old" | "new" | null;
      lineNumber: number | null;
      singleGutter?: { side: "old" | "new"; number: number | null };
    },
  ): ReactNode => {
    const line = row.line;
    const hits = matchesByRow.get(index) ?? [];
    const isCodeLine =
      line.type === "add" || line.type === "del" || line.type === "ctx";
    const marker =
      isCodeLine && /^[-+ ]/.test(line.raw) ? line.raw.slice(0, 1) : "";
    const body = isCodeLine ? (
      <>
        {marker}
        {renderLineBody(diffLineText(line), hits, index, activeMatch, row.inline)}
      </>
    ) : (
      line.raw || " "
    );
    const gutter = options.singleGutter ? (
      <span className="file-diff-card__gutter file-diff-card__gutter--one" aria-hidden>
        <span
          className={`file-diff-card__ln file-diff-card__ln--${options.singleGutter.side}`}
        >
          {options.singleGutter.number ?? ""}
        </span>
      </span>
    ) : (
      <span className="file-diff-card__gutter" aria-hidden>
        <span className="file-diff-card__ln file-diff-card__ln--old">
          {line.oldLine ?? ""}
        </span>
        <span className="file-diff-card__ln file-diff-card__ln--new">
          {line.newLine ?? ""}
        </span>
      </span>
    );
    const canComment =
      options.commentable &&
      Boolean(onLineComment) &&
      options.side != null &&
      options.lineNumber != null &&
      line.type !== "meta";
    const code = canComment ? (
      <button
        type="button"
        className="file-diff-card__code"
        title={t("md.commentThisLine")}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onLineComment?.({
            side: options.side!,
            lineNumber: options.lineNumber!,
            quoted: line.raw.replace(/^[-+ ]/, ""),
          });
        }}
      >
        {body}
      </button>
    ) : (
      <span className="file-diff-card__code">{body}</span>
    );
    return (
      <>
        {gutter}
        {code}
      </>
    );
  };

  const renderUnifiedLine = (row: DiffDisplayLine, index: number, withNewline: boolean): ReactNode => {
    const line = row.line;
    const side = lineSide(line);
    const lineNumber =
      side === "new" ? line.newLine : side === "old" ? line.oldLine : null;
    return (
      <span className={lineClass(line, row.wsIgnored)} key={`row-${index}`}>
        {renderCodeContent(row, index, {
          commentable: true,
          side,
          lineNumber,
        })}
        {withNewline ? "\n" : null}
      </span>
    );
  };

  const renderTruncationMarker = (key: string, withNewline: boolean): ReactNode => (
    <span className="file-diff-card__line is-elide" key={key} aria-hidden>
      <span className="file-diff-card__gutter">
        <span className="file-diff-card__ln" />
        <span className="file-diff-card__ln" />
      </span>
      <span className="file-diff-card__code">
        {t("md.elidedMiddleLines", { n: display.elidedMiddle })}
      </span>
      {withNewline ? "\n" : null}
    </span>
  );

  const renderGap = (index: number, withNewline: boolean): ReactNode => {
    const expanded = expandedGaps.has(index);
    const label = expanded ? t("md.diffGapCollapse") : t("md.diffGapExpand");
    return (
      <button
        type="button"
        key={`gap-${index}`}
        className="file-diff-card__line is-elide file-diff-card__gap"
        title={label}
        aria-label={label}
        aria-expanded={expanded}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          toggleGap(index);
        }}
      >
        <span className="file-diff-card__gutter" aria-hidden>
          <span className="file-diff-card__ln" />
          <span className="file-diff-card__ln" />
        </span>
        <span className="file-diff-card__code">⋯</span>
        {withNewline ? "\n" : null}
      </button>
    );
  };

  if (viewMode === "split") {
    const entries: ReactNode[] = [];
    const renderSplitCell = (
      row: DiffDisplayLine,
      index: number,
      side: "old" | "new",
      lineNumber: number | null,
      commentable: boolean,
      key: string,
    ) => (
      <span
        key={key}
        className={`${lineClass(row.line, row.wsIgnored)} file-diff-card__split-cell`}
      >
        {renderCodeContent(row, index, {
          commentable,
          side,
          lineNumber,
          singleGutter: { side, number: lineNumber },
        })}
      </span>
    );
    const renderEmptyCell = (key: string) => (
      <span
        key={key}
        className="file-diff-card__line file-diff-card__split-cell is-empty"
        aria-hidden
      />
    );
    let i = 0;
    while (i < rows.length) {
      const row = rows[i]!;
      if (row.showTruncation) {
        entries.push(
          <span key={`trunc-wrap-${i}`} className="file-diff-card__split-full">
            {renderTruncationMarker(`trunc-${i}`, false)}
          </span>,
        );
      }
      if (row.elide) {
        const expanded = expandedGaps.has(i);
        entries.push(
          <span key={`gap-wrap-${i}`} className="file-diff-card__split-full">
            {renderGap(i, false)}
          </span>,
        );
        if (!expanded) {
          i += 1;
          continue;
        }
        entries.push(
          <span key={`hunk-wrap-${i}`} className="file-diff-card__split-full">
            {renderUnifiedLine(row, i, false)}
          </span>,
        );
        i += 1;
        continue;
      }
      const line = row.line;
      if (line.type === "del") {
        let delEnd = i;
        while (delEnd < rows.length && rows[delEnd]!.line.type === "del") delEnd += 1;
        let addEnd = delEnd;
        while (addEnd < rows.length && rows[addEnd]!.line.type === "add") addEnd += 1;
        const delCount = delEnd - i;
        const addCount = addEnd - delEnd;
        const count = Math.max(delCount, addCount);
        for (let k = 0; k < count; k += 1) {
          if (k < delCount) {
            const leftRow = rows[i + k]!;
            entries.push(
              renderSplitCell(
                leftRow,
                i + k,
                "old",
                leftRow.line.oldLine,
                true,
                `l-${i + k}`,
              ),
            );
          } else {
            entries.push(renderEmptyCell(`el-${i}-${k}`));
          }
          if (k < addCount) {
            const rightRow = rows[delEnd + k]!;
            entries.push(
              renderSplitCell(
                rightRow,
                delEnd + k,
                "new",
                rightRow.line.newLine,
                true,
                `r-${delEnd + k}`,
              ),
            );
          } else {
            entries.push(renderEmptyCell(`er-${i}-${k}`));
          }
        }
        i = addEnd;
        continue;
      }
      if (line.type === "add") {
        let addEnd = i;
        while (addEnd < rows.length && rows[addEnd]!.line.type === "add") addEnd += 1;
        for (let k = i; k < addEnd; k += 1) {
          const rightRow = rows[k]!;
          entries.push(renderEmptyCell(`el-${k}`));
          entries.push(
            renderSplitCell(
              rightRow,
              k,
              "new",
              rightRow.line.newLine,
              true,
              `r-${k}`,
            ),
          );
        }
        i = addEnd;
        continue;
      }
      if (line.type === "ctx") {
        entries.push(
          renderSplitCell(row, i, "old", line.oldLine, false, `l-${i}`),
          renderSplitCell(row, i, "new", line.newLine, true, `r-${i}`),
        );
        i += 1;
        continue;
      }
      entries.push(
        <span key={`full-${i}`} className="file-diff-card__split-full">
          {renderUnifiedLine(row, i, false)}
        </span>,
      );
      i += 1;
    }
    return (
      <div
        ref={setContainer}
        className={className ? `file-diff-card__split ${className}` : "file-diff-card__split"}
      >
        {entries}
      </div>
    );
  }

  const unified: ReactNode[] = [];
  rows.forEach((row, index) => {
    if (row.showTruncation) unified.push(renderTruncationMarker(`trunc-${index}`, true));
    if (row.elide) {
      unified.push(renderGap(index, true));
      if (!expandedGaps.has(index)) return;
    }
    unified.push(renderUnifiedLine(row, index, true));
  });

  return (
    <pre ref={setContainer} className={className}>
      {unified}
    </pre>
  );
}
