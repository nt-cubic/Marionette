import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLatestCallback } from "./useLatestCallback";
import { cacheVirtualSizes, flushVirtualSizes, persistSizeMap, shiftVirtualSizes, sizeMapForKey } from "./virtualSizeCache";

const DEFAULT_ESTIMATE = 128;
const DEFAULT_OVERSCAN = 8;
const DEFAULT_GAP = 0;

/**
 * Distance from the ESTIMATED end inside which the whole tail mounts at once.
 *
 * Why: unmeasured rows count at the estimate (48px here) while real cards run
 * 200-600px. Scrolling down a cold transcript, every newly mounted tail row
 * measures larger and pushes scrollHeight away — the bottom recedes faster
 * than the user can reach the ≤8px re-stick band, and they chase it forever
 * (a 200-row cold session is ~70,000px of chase; every app restart is cold
 * because the size cache used to be memory-only). Mounting the tail inside
 * this slack measures everything in one convergence frame, after which the
 * bottom is still and the normal stick pin takes over. Warm sessions with
 * accurate sizes only ever extend the last few rows.
 */
export const TAIL_PREMOUNT_PX = 3000;

export type VirtualWindowInput = {
  itemCount: number;
  scrollTop: number;
  viewportH: number;
  overscan: number;
  /** Prefix sums, length itemCount + 1; offsets[itemCount] === totalSize. */
  offsets: readonly number[];
  totalSize: number;
};

/** Height a row contributes to the virtual prefix sums, including the gap after it. */
export function virtualItemSpan(height: number, gap: number, hasNext: boolean): number {
  return Math.max(0, height) + (hasNext ? Math.max(0, gap) : 0);
}

/** Pure window computation so the tail-premount rule stays testable. */
export function computeVirtualWindow(input: VirtualWindowInput): { start: number; end: number } {
  const { itemCount, scrollTop, viewportH, overscan, offsets, totalSize } = input;
  if (itemCount === 0) return { start: 0, end: 0 };
  // Past the end (a list about to be pinned to its tail) means the tail.
  const viewStart = Math.max(0, Math.min(scrollTop, totalSize - viewportH));
  const viewEnd = viewStart + viewportH;

  // Binary search first index whose bottom > viewStart
  let lo = 0;
  let hi = itemCount - 1;
  let first = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1]! > viewStart) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  lo = first;
  hi = itemCount - 1;
  let last = itemCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid]! < viewEnd) {
      last = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const start = Math.max(0, first - overscan);
  let end = Math.min(itemCount, last + 1 + overscan);
  if (viewEnd >= totalSize - TAIL_PREMOUNT_PX) {
    end = itemCount;
  }
  return { start, end };
}

/**
 * Bookkeeping for the incremental prefix sums: the lowest row measured since
 * they were last rebuilt. It is cleared only when a rebuild has taken it.
 *
 * It must not be cleared by a later "all clean" reset. The rebuild runs one
 * frame after the measurements, and a reset queued in between swallowed whole
 * batches: a list that had just grown to 48 rows kept the 48px estimate for
 * all of them while they measured 30-400px, so the sums said the content was
 * half as tall as it was and every "is this row above the viewport" test came
 * out wrong for the rest of the session.
 */
export function createRebuildTracker() {
  let lowest = Number.MAX_SAFE_INTEGER;
  return {
    /** A row changed height: the sums are wrong from this row on. */
    note(index: number): void {
      if (index < lowest) lowest = index;
    },
    /** The row to rebuild from. Marks every measurement so far as included. */
    take(itemCount: number, builtCount: number): number {
      const from = Math.min(lowest, itemCount, builtCount);
      lowest = Number.MAX_SAFE_INTEGER;
      return from;
    },
  };
}

/**
 * When a row above the viewport grows (estimate → real height), keep the
 * visible cards where they are by shifting scrollTop the same amount.
 *
 * `itemTop` has to be where the row really is, not where the prefix sums put
 * it: they are rebuilt a frame late, and while they are behind they place rows
 * far higher than they are — a row in the viewport then passes for one above
 * it, and the reader is scrolled along with every growth.
 */
export function compensateScrollForSizeChange(
  scrollTop: number,
  itemTop: number,
  oldSize: number,
  newSize: number,
): number {
  const delta = newSize - oldSize;
  if (delta === 0) return scrollTop;
  if (itemTop + oldSize <= scrollTop + 0.5) return Math.max(0, scrollTop + delta);
  return scrollTop;
}

/**
 * The list carries this class while its reader is not following the tail.
 * The stylesheet then turns the browser's own scroll anchoring on: rows that
 * mount or grow above the fold are corrected inside layout, in the same frame,
 * without cutting a wheel animation short. A late `scrollTop` write can do
 * neither, and that is what made cards jump under a scrolling hand.
 */
export const READING_CLASS = "is-reading";

const NATIVE_ANCHORING =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("overflow-anchor", "auto");

/**
 * Variable-height virtual window over a vertical scroll container.
 * Data stays full-length; only the mount range changes.
 *
 * The scroll position is kept in a ref: a scroll event re-renders the caller
 * only when the range of mounted rows changes. VirtualRows is the only caller,
 * so that render is the rows' wrapper, never the whole transcript view.
 */
export function useVirtualWindow(
  scrollRef: RefObject<HTMLElement | null>,
  itemCount: number,
  opts?: {
    /** Logical index of the first row. Decreases only on a history prepend. */
    origin?: number;
    estimate?: number;
    overscan?: number;
    /** CSS flex gap between transcript units. Prefix sums must include it. */
    gap?: number;
    /** Force remeasure when content identity changes */
    resetKey?: string;
    /**
     * False while the list is short: every row stays mounted. Its rows are
     * measured all the same, so the list that grows past the limit starts
     * windowing with real heights and without remounting a single row.
     */
    windowed?: boolean;
    /**
     * A row's growth moved the scroll to hold the reader's place (a row above
     * the viewport measured larger). The list's scroll event for it is the
     * app's own, not the reader's: callers that judge stick by scroll events
     * mark it so.
     */
    onCompensate?: () => void;
    /** Where a newly shown list is about to be scrolled, read when `resetKey` changes. */
    initialTop?: () => number;
  }
) {
  const estimate = opts?.estimate ?? DEFAULT_ESTIMATE;
  const overscan = opts?.overscan ?? DEFAULT_OVERSCAN;
  const gap = opts?.gap ?? DEFAULT_GAP;
  const resetKey = opts?.resetKey ?? "";
  const onCompensate = opts?.onCompensate;
  const windowed = opts?.windowed ?? true;
  const windowedRef = useRef(windowed);
  windowedRef.current = windowed;

  const scrollTopRef = useRef<number | null>(null);
  if (scrollTopRef.current == null) scrollTopRef.current = opts?.initialTop?.() ?? 0;
  const viewportRef = useRef(scrollRef.current?.clientHeight || 600);
  // A concurrent render can be abandoned. Don't shift the committed map
  // (which also serves other panes) or change the scroll ref until commit.
  const origin = opts?.origin ?? 0;
  const committed = useRef<{ key: string; origin: number; sizes: Map<number, number> }>();
  const previous = committed.current;
  const sameList = previous?.key === resetKey;
  const added = sameList ? previous.origin - origin : 0;
  const sizes = useMemo(() => {
    const current = committed.current;
    if (!current || current.key !== resetKey) return sizeMapForKey(resetKey);
    return shiftVirtualSizes(current.sizes, current.origin - origin);
  }, [resetKey, origin]);
  const switchedRef = useRef(false);
  if (previous && (!sameList || added)) switchedRef.current = true;
  if (previous && !sameList) scrollTopRef.current = opts?.initialTop?.() ?? scrollTopRef.current;
  useLayoutEffect(() => {
    committed.current = { key: resetKey, origin, sizes };
    cacheVirtualSizes(resetKey, sizes);
  }, [resetKey, origin, sizes]);
  /**
   * The view landed on rows that were not mounted (a jump, a dragged
   * scrollbar): nothing on screen can anchor the commit that mounts them, so
   * the rows above are corrected by hand as they measure.
   */
  const landedRef = useRef(false);
  useLayoutEffect(() => {
    // After the rows' own layout effects, which do the measuring.
    switchedRef.current = false;
    landedRef.current = false;
  });
  // 前缀和重算起点：measure 写入的最小下标，重算消费后才回到干净态（见
  // createRebuildTracker）。全量重算只在初始/reset/forceRemeasure 时发生。
  const rebuildRef = useRef(createRebuildTracker());
  const [rebuildTick, setRebuildTick] = useState(0);

  const getSize = useCallback(
    (index: number) => sizes.get(index) ?? estimate,
    [estimate, sizes]
  );

  // 增量前缀和：流式期间 itemCount 持续增长、measure 偶发改写个别下标，
  // 旧实现每次 version bump 都全量重算 O(n)。现在只在「最早变更下标」之后
  // 重算，缓存里 0..from 的前缀直接复用（流式尾部增长 = O(新增)）。
  const offsetsCacheRef = useRef<{ key: string; offsets: number[] } | null>(null);
  const { offsets, totalSize } = useMemo(() => {
    const offsetsKey = `${resetKey}\u0000${gap}\u0000${origin}`;
    const prev = offsetsCacheRef.current;
    const cached = prev && prev.key === offsetsKey ? prev : null;
    const baseLen = cached ? cached.offsets.length - 1 : 0;
    const from = rebuildRef.current.take(itemCount, baseLen);
    const offsets = (cached ? cached.offsets : [0]).slice(0, from + 1);
    let acc = offsets[offsets.length - 1] ?? 0;
    for (let i = offsets.length - 1; i < itemCount; i += 1) {
      acc += virtualItemSpan(getSize(i), gap, i + 1 < itemCount);
      offsets[i + 1] = acc;
    }
    offsetsCacheRef.current = { key: offsetsKey, offsets };
    return { offsets, totalSize: acc };
  }, [gap, getSize, itemCount, rebuildTick, resetKey, origin]);

  const windowAt = (pad: number, top = scrollTopRef.current ?? 0) =>
    windowed
      ? computeVirtualWindow({
          itemCount,
          scrollTop: top,
          viewportH: viewportRef.current,
          overscan: pad,
          offsets,
          totalSize,
        })
      : { start: 0, end: itemCount };
  // Mount the previous range at its new indices immediately. The pre-paint
  // snapshot restores the exact pixel position once row heights are known.
  const { start, end } = windowAt(overscan, scrollTopRef.current + added * virtualItemSpan(estimate, gap, true));
  const [, setRangeTick] = useState(0);
  /** Re-render only if the rows that should be mounted are no longer these. */
  const syncRange = useLatestCallback(() => {
    const next = windowAt(overscan);
    if (next.start === start && next.end === end) return;
    const visible = windowAt(0);
    if (visible.end <= start || visible.start >= end) landedRef.current = true;
    setRangeTick((tick) => tick + 1);
  });
  const syncFromDom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    scrollTopRef.current = el.scrollTop;
    viewportRef.current = el.clientHeight || 600;
    syncRange();
  }, [scrollRef, syncRange]);

  // Not a layout effect: the list is an ancestor, and when both mount in one
  // commit its ref is attached only after this component's layout effects ran.
  // The listener was then never added and the window never moved again.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    syncFromDom();
    const onScroll = () => {
      scrollTopRef.current = el.scrollTop;
      syncRange();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncFromDom) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [scrollRef, syncFromDom, syncRange]);

  // Batch height writes into one rebuild per frame — unbatched measure
  // during streaming used to thrash layout / flicker the WebView.
  const measureRafRef = useRef(0);
  const measureDirtyRef = useRef(false);
  // What each mounted row last measured. A unit inserted further up hands every
  // row below it another index, and the size stored there belongs to another
  // row: told from that, a card appearing looked like one shrinking above the
  // reader, and the view was moved for nothing.
  const rowHeightRef = useRef(new WeakMap<HTMLElement, number>());
  const measureRef = useCallback(
    (index: number, node: HTMLElement | null) => {
      if (!node) return;
      const h = node.getBoundingClientRect().height;
      if (!Number.isFinite(h) || h <= 0) return;
      const prev = sizes.get(index);
      const own = rowHeightRef.current.get(node);
      if (own == null || Math.abs(own - h) >= 2) rowHeightRef.current.set(node, h);
      // Ignore sub-pixel noise
      if (prev != null && Math.abs(prev - h) < 2) return;
      const oldSize = own ?? prev ?? estimate;
      sizes.set(index, h);
      const el = scrollRef.current;
      const anchored = NATIVE_ANCHORING && !landedRef.current && el?.classList.contains(READING_CLASS);
      // A list that is whole on screen has no estimates to correct.
      if (el && windowedRef.current && h !== oldSize && !switchedRef.current && !anchored) {
        // The list is the rows' offsetParent: offsetTop is the row's place in
        // the scroll's own coordinates, wherever the prefix sums are.
        const rowTop =
          node.offsetParent === el
            ? node.offsetTop
            : node.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientTop + el.scrollTop;
        const nextTop = compensateScrollForSizeChange(el.scrollTop, rowTop, oldSize, h);
        if (nextTop !== el.scrollTop) {
          el.scrollTop = nextTop;
          onCompensate?.();
        }
      }
      rebuildRef.current.note(index);
      measureDirtyRef.current = true;
      if (measureRafRef.current) return;
      measureRafRef.current = requestAnimationFrame(() => {
        measureRafRef.current = 0;
        if (!measureDirtyRef.current) return;
        measureDirtyRef.current = false;
        setRebuildTick((tick) => tick + 1);
        // Heights are the expensive thing to lose: persist them (debounced)
        // so an app restart does not turn every long transcript back into a
        // cold chase for the bottom.
        const current = committed.current;
        if (current) persistSizeMap(current.key, current.sizes);
      });
    },
    [estimate, onCompensate, sizes, scrollRef],
  );

  // Cancel a pending measure frame on unmount — a fired callback on a
  // detached list would call setState on an unmounted hook.
  useEffect(() => {
    return () => {
      if (measureRafRef.current) {
        cancelAnimationFrame(measureRafRef.current);
        measureRafRef.current = 0;
      }
      flushVirtualSizes();
    };
  }, []);

  const paddingTop = offsets[start] ?? 0;
  const paddingBottom = Math.max(0, totalSize - (offsets[end] ?? totalSize));

  const offsetOf = useCallback(
    (index: number) => offsets[Math.max(0, Math.min(index, itemCount))] ?? 0,
    [itemCount, offsets]
  );

  const forceRemeasure = useCallback(() => {
    rebuildRef.current.note(0);
    setRebuildTick((tick) => tick + 1);
  }, []);

  return {
    start,
    end,
    paddingTop,
    paddingBottom,
    totalSize,
    measureRef,
    offsetOf,
    /** After a tab restore writes scrollTop, pull it into the window state. */
    syncFromDom,
    /** Call after stick-to-bottom when sizes may have changed (full recompute). */
    forceRemeasure,
  };
}
