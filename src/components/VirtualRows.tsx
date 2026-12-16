import { memo, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref, type RefObject } from "react";
import { useVirtualWindow } from "../lib/useVirtualWindow";

/** What the transcript view needs from its mounted rows. Stable while they live. */
export type VirtualRowsHandle = {
  offsetOf: (index: number) => number;
  syncFromDom: () => void;
  forceRemeasure: () => void;
  shiftSizes: (added: number) => void;
};

export type VirtualRow = { key: string; className?: string; node: ReactNode };

const measureCallbacks = new WeakMap<Element, () => void>();
let sharedObserver: ResizeObserver | null = null;

function getSharedObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  sharedObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) measureCallbacks.get(entry.target)?.();
  });
  return sharedObserver;
}

/**
 * Virtualized row wrapper that reports its own height back to the list's
 * size map on mount and whenever content reflows (collapsed tool cards
 * expanding, async markdown/images, streaming text). Shares a single
 * ResizeObserver across all mounted rows instead of allocating one per row.
 */
const VirtualRowItem = memo(function VirtualRowItem({
  index,
  unitKey,
  measureRef,
  className,
  children,
}: {
  index: number;
  unitKey: string;
  measureRef: (index: number, node: HTMLElement | null) => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    measureRef(index, el);
    const observer = getSharedObserver();
    if (!observer) return;
    measureCallbacks.set(el, () => measureRef(index, el));
    observer.observe(el);
    return () => {
      observer.unobserve(el);
      measureCallbacks.delete(el);
    };
  }, [index, measureRef]);
  return (
    <div
      ref={ref}
      data-unit-index={index}
      data-unit-key={unitKey}
      className={className ? `event-list__virt-item ${className}` : "event-list__virt-item"}
    >
      {children}
    </div>
  );
});

/**
 * The mounted part of the transcript: all of a short one, a window of a long one.
 *
 * It owns the window, so scrolling renders this component and nothing above
 * it, and it keeps the rows it already built: a row entering the window is the
 * only one that renders. `renderRow` is a new function whenever the transcript
 * view itself rendered, which is what throws the kept rows away.
 */
export function VirtualRows({
  handleRef,
  listRef,
  count,
  resetKey,
  estimate,
  overscan,
  gap,
  windowed,
  renderRow,
  initialTop,
  onCompensate,
  onTotalSize,
}: {
  handleRef?: Ref<VirtualRowsHandle>;
  listRef: RefObject<HTMLElement | null>;
  count: number;
  resetKey: string;
  estimate: number;
  overscan: number;
  gap: number;
  /** Mount only the rows near the viewport; false keeps a short list whole. */
  windowed: boolean;
  renderRow: (index: number) => VirtualRow | null;
  initialTop?: () => number;
  onCompensate?: () => void;
  /** After a commit that changed the list's total height. */
  onTotalSize?: () => void;
}) {
  const view = useVirtualWindow(listRef, count, { estimate, overscan, gap, windowed, resetKey, initialTop, onCompensate });
  const { offsetOf, syncFromDom, forceRemeasure, shiftSizes, totalSize } = view;
  useImperativeHandle(
    handleRef,
    () => ({ offsetOf, syncFromDom, forceRemeasure, shiftSizes }),
    [forceRemeasure, offsetOf, shiftSizes, syncFromDom],
  );
  const reportedSize = useRef(totalSize);
  useLayoutEffect(() => {
    if (reportedSize.current === totalSize) return;
    reportedSize.current = totalSize;
    onTotalSize?.();
  });

  const built = useRef<{ from: typeof renderRow; rows: Map<number, VirtualRow | null> } | null>(null);
  if (built.current?.from !== renderRow) built.current = { from: renderRow, rows: new Map() };
  const rows = built.current.rows;
  const nodes: ReactNode[] = [];
  for (let index = view.start; index < view.end; index += 1) {
    let row = rows.get(index);
    if (row === undefined) {
      row = renderRow(index);
      rows.set(index, row);
    }
    if (!row) continue;
    nodes.push(
      <VirtualRowItem
        key={row.key}
        index={index}
        unitKey={row.key}
        measureRef={view.measureRef}
        className={row.className}
      >
        {row.node}
      </VirtualRowItem>,
    );
  }
  return (
    <>
      {windowed ? <div className="event-list__virt-spacer" style={{ height: view.paddingTop }} aria-hidden /> : null}
      {nodes}
      {windowed ? <div className="event-list__virt-spacer" style={{ height: view.paddingBottom }} aria-hidden /> : null}
    </>
  );
}
