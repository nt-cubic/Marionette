import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject, type ButtonHTMLAttributes } from "react";

const KEY = "marionette-composer-height";
const MAX = 480;

function readPreference() {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem("agentshell-composer-height");
    if (!raw) return null;
    const n = Number(raw);
    // Older versions wrote the style's initial height on every mount.
    return !Number.isFinite(n) || n === 93 || n === 112 ? null : n;
  } catch {
    return null;
  }
}

type Drag = { pointer: number; top: number; height: number };

/** Keep a manual preference separate from soft wrapping, IME and attachment
 * growth. A small pane only constrains the view, never the saved height. */
export function useComposerHeight(ref: RefObject<HTMLElement | null>, extra: number, soft: boolean) {
  const minimum = soft ? 93 : 100;
  const initial = soft ? 93 : 112;
  const clamp = (n: number) => Math.min(MAX, Math.max(minimum, Math.round(n)));
  const [preference, setPreference] = useState(readPreference);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<Drag | null>(null);
  const height = preference === null ? initial : clamp(preference);
  const auto = !resizing && height === initial;
  const expanded = height > initial + 40;
  const save = (value: number) => {
    const next = clamp(value);
    if (next === height && preference === null) return;
    setPreference(next === initial ? null : next);
    try {
      localStorage.setItem(KEY, next === initial ? "auto" : String(next));
    } catch {
      // The preference still applies to the current composer.
    }
  };

  useLayoutEffect(() => {
    if (!resizing) return;
    const cancel = () => {
      const active = drag.current;
      if (!active) return;
      drag.current = null;
      const grip = ref.current?.querySelector(".composer__resize");
      if (grip?.hasPointerCapture(active.pointer)) grip.releasePointerCapture(active.pointer);
      setResizing(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    const el = ref.current;
    document.body.classList.add("is-composer-resizing");
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
    return () => {
      el?.style.removeProperty("--composer-drag-height");
      document.body.classList.remove("is-composer-resizing");
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [resizing, ref]);

  const at = (g: Drag, y: number) => clamp(g.height + (g.top - y) - extra);
  const grip: ButtonHTMLAttributes<HTMLButtonElement> = {
    role: "separator",
    "aria-orientation": "horizontal",
    "aria-valuemin": minimum,
    "aria-valuemax": MAX,
    "aria-valuenow": height,
    onKeyDown(event) {
      if (!["ArrowUp", "ArrowDown", "Home", "End", "Enter"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const current = (ref.current?.offsetHeight ?? height + extra) - extra;
      save(event.key === "Home" || event.key === "Enter" ? initial
        : event.key === "End" ? MAX : current + (event.key === "ArrowUp" ? 22 : -22));
    },
    onDoubleClick: () => save(initial),
    onPointerDown(event) {
      const el = ref.current;
      if (!el || event.button !== 0 || !event.isPrimary || drag.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const box = el.getBoundingClientRect();
      drag.current = { pointer: event.pointerId, top: event.clientY, height: box.height };
      el.style.setProperty("--composer-drag-height", box.height + "px");
      setResizing(true);
    },
    onPointerMove(event) {
      const g = drag.current;
      if (g?.pointer !== event.pointerId) return;
      ref.current?.style.setProperty("--composer-drag-height", at(g, event.clientY) + extra + "px");
    },
    onPointerUp(event) {
      const g = drag.current;
      if (g?.pointer !== event.pointerId) return;
      drag.current = null;
      if (Math.abs(g.top - event.clientY) > 1) save(at(g, event.clientY));
      setResizing(false);
    },
    onLostPointerCapture(event) {
      if (drag.current?.pointer !== event.pointerId) return;
      drag.current = null;
      setResizing(false);
    },
  };

  const style: CSSProperties = {
    height: resizing ? "var(--composer-drag-height)" : auto ? "auto" : height + extra,
    minHeight: auto ? height + extra : undefined,
    maxHeight: auto ? undefined : `max(${minimum + extra}px, var(--composer-limit, calc(100vh - 150px)))`,
  };
  return {
    auto, resizing, expanded, style, grip,
    reset: () => save(initial),
    toggle: () => save(expanded ? initial : window.innerHeight * 0.36),
  };
}
