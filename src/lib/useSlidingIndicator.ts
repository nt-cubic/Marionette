import { useLayoutEffect, type RefObject } from "react";

type ActiveKey = string | number | null | undefined;

/**
 * Follow the selected / keyboard-active item inside a container and publish its
 * box as CSS variables: --ind-x, --ind-y, --ind-w, --ind-h.
 *
 * Lookup order: [data-key="<activeKey>"], then [aria-selected="true"]. The
 * container must be a positioning context (position: relative). Measurements
 * stay in the container's scroll coordinates, so the indicator scrolls with
 * the rows; ResizeObserver + window resize keep it honest.
 */
export function useSlidingIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: ActiveKey,
): void {
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let frame = 0;
    let observer: ResizeObserver | null = null;
    let observedTarget: HTMLElement | null = null;
    let mutations: MutationObserver | null = null;

    const findTarget = (): HTMLElement | null => {
      if (activeKey !== null && activeKey !== undefined) {
        const key = String(activeKey);
        const keyed = Array.from(
          container.querySelectorAll<HTMLElement>("[data-key]"),
        ).find((element) => element.dataset.key === key);
        if (keyed) return keyed;
      }
      return container.querySelector<HTMLElement>('[aria-selected="true"]');
    };

    const write = () => {
      const target = findTarget();
      if (!target) {
        if (observer && observedTarget) {
          observer.unobserve(observedTarget);
          observedTarget = null;
        }
        container.style.setProperty("--ind-x", "0px");
        container.style.setProperty("--ind-y", "0px");
        container.style.setProperty("--ind-w", "0px");
        container.style.setProperty("--ind-h", "0px");
        return;
      }
      if (observer && target !== observedTarget) {
        if (observedTarget) observer.unobserve(observedTarget);
        observer.observe(target);
        observedTarget = target;
      }
      // Rects include ancestor transforms: a dialog measured mid open-animation
      // (scale .97) would leave the block 3% short for good. Undo the scale and
      // take the size from layout boxes.
      const box = container.getBoundingClientRect();
      const item = target.getBoundingClientRect();
      const scale = container.offsetWidth > 0 ? box.width / container.offsetWidth || 1 : 1;
      const x = (item.left - box.left) / scale - container.clientLeft + container.scrollLeft;
      const y = (item.top - box.top) / scale - container.clientTop + container.scrollTop;
      container.style.setProperty("--ind-x", `${Math.round(x)}px`);
      container.style.setProperty("--ind-y", `${Math.round(y)}px`);
      container.style.setProperty("--ind-w", `${Math.round(target.offsetWidth || item.width / scale)}px`);
      container.style.setProperty("--ind-h", `${Math.round(target.offsetHeight || item.height / scale)}px`);
    };

    const schedule = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        write();
      });
    };

    write();

    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(schedule);
      observer.observe(container);
      const target = findTarget();
      if (target) {
        observer.observe(target);
        observedTarget = target;
      }
    }
    if (typeof MutationObserver !== "undefined") {
      mutations = new MutationObserver(schedule);
      mutations.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-selected", "data-key"],
      });
    }
    window.addEventListener("resize", schedule);
    void document.fonts?.ready.then(schedule).catch(() => undefined);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [containerRef, activeKey]);
}
