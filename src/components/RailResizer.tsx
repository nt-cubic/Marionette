import { memo, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useT } from "../lib/i18n";

export type RailSize = {
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
  defaultWidth: number;
  /** Space kept for the center and the opposite rail when it is open. */
  reserve: number;
  onCommit: (width: number) => void;
};

function subscribe(resize: () => void) {
  window.addEventListener("resize", resize);
  return () => window.removeEventListener("resize", resize);
}

type Drag = { id: number; move: (x: number) => void; finish: (x?: number) => void };

export const RailResizer = memo(function RailResizer({ rail }: { rail: RailSize }) {
  const { side, width, min, defaultWidth, onCommit } = rail;
  const t = useT();
  const drag = useRef<Drag | null>(null);
  const sign = side === "left" ? 1 : -1;
  const max = useSyncExternalStore(subscribe, () =>
    Math.max(width, Math.min(rail.max, window.innerWidth - rail.reserve)));
  const bound = (value: number) => Math.max(min, Math.min(max, Math.round(value)));

  useLayoutEffect(() => () => drag.current?.finish(), [rail, max]);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t(side === "left" ? "workspace.resizeLeft" : "workspace.resizeRight")}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      title={t("workspace.resize")}
      className={`panel-resizer panel-resizer--${side}`}
      onKeyDown={event => {
        if (drag.current || event.altKey || event.ctrlKey || event.metaKey) return;
        const step = sign * (event.shiftKey ? 1 : 8);
        let next: number;
        switch (event.key) {
          case "ArrowLeft": next = width - step; break;
          case "ArrowRight": next = width + step; break;
          case "Home": next = min; break;
          case "End": next = max; break;
          case "Enter": next = defaultWidth; break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        onCommit(bound(next));
      }}
      onDoubleClick={() => onCommit(bound(defaultWidth))}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || document.body.classList.contains("is-panel-resizing")) return;
        const grip = event.currentTarget;
        const grid = grip.closest<HTMLElement>(".workspace-grid");
        if (!grid) return;
        event.preventDefault();
        const { pointerId: id, clientX: start } = event;
        grip.setPointerCapture(id);
        const property = `--${side}-panel-width`;
        const at = (x: number) => bound(width + sign * (x - start));
        let frame = 0;
        let latest = width;
        const paint = (value: number) => {
          grid.style.setProperty(property, value + "px");
          grip.setAttribute("aria-valuenow", String(value));
        };
        // Pointer capture keeps the gesture local. Preview via CSS only, and
        // commit the release position even if the last paint hasn't run.
        const finish = (x?: number) => {
          if (!drag.current) return;
          drag.current = null;
          cancelAnimationFrame(frame);
          const next = x === undefined ? width : at(x);
          paint(next);
          document.body.classList.remove("is-panel-resizing");
          grip.classList.remove("is-dragging");
          window.removeEventListener("blur", cancel);
          window.removeEventListener("keydown", escape, true);
          if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
          if (next !== width) onCommit(next);
        };
        const cancel = () => finish();
        const escape = (key: KeyboardEvent) => {
          if (key.key !== "Escape") return;
          key.preventDefault();
          key.stopImmediatePropagation();
          cancel();
        };
        document.body.classList.add("is-panel-resizing");
        grip.classList.add("is-dragging");
        window.addEventListener("blur", cancel);
        window.addEventListener("keydown", escape, true);
        drag.current = {
          id, finish,
          move(x) {
            latest = at(x);
            if (!frame) frame = requestAnimationFrame(() => {
              frame = 0;
              paint(latest);
            });
          },
        };
      }}
      onPointerMove={e => { if (drag.current?.id === e.pointerId) drag.current.move(e.clientX); }}
      onPointerUp={e => { if (drag.current?.id === e.pointerId) drag.current.finish(e.clientX); }}
      onPointerCancel={e => { if (drag.current?.id === e.pointerId) drag.current.finish(); }}
      onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) drag.current.finish(); }}
    />
  );
});
