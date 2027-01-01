import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { readSection, rememberSection } from "../lib/sectionVisibility";
import type { RailSize } from "../components/RailResizer";
import { fitRails, splitFootprint, type SplitNode } from "../lib/splitWorkspace";

const key = "marionette-layout";
export const DOCK_WIDTH = 46;
const leftMin = 180, leftMax = 420, rightMax = 480;

function readWidths(classic: boolean) {
  const defaults = { leftWidth: classic ? 224 : 248, rightWidth: classic ? 270 : 292 };
  try {
    const raw = localStorage.getItem(key) ?? localStorage.getItem("agentshell-layout");
    if (!raw) return defaults;
    const saved = JSON.parse(raw);
    return {
      leftWidth: Number.isFinite(saved?.leftWidth)
        ? Math.max(leftMin, Math.min(leftMax, Math.round(saved.leftWidth))) : defaults.leftWidth,
      rightWidth: Number.isFinite(saved?.rightWidth)
        ? Math.max(220, Math.min(rightMax, Math.round(saved.rightWidth))) : defaults.rightWidth,
    };
  } catch (err) {
    console.warn("[layout] persisted layout read failed", err);
    return defaults;
  }
}

export function useWorkspaceRails(root: SplitNode, split: boolean, classic: boolean, detached: boolean) {
  const gutter = (classic ? 0 : 32) + (detached ? 0 : DOCK_WIDTH);
  const [widths, setWidths] = useState(() => readWidths(classic));
  const warned = useRef(false);
  const [hideLeft, setHideLeft] = useState(() => detached || !readSection("shelf", true));
  const [hideRight, setHideRight] = useState(() => !detached && !readSection("context", false));
  const [priority, setPriority] = useState<"left" | "right">();
  const min = split ? splitFootprint(root).width : 460;
  // Soft shares its header between three tabs and the window controls.
  const rightMin = classic ? 220 : 280;
  const leftWidth = widths.leftWidth;
  const rightWidth = Math.max(widths.rightWidth, rightMin);
  const leftSpace = hideLeft || detached ? 0 : leftWidth;
  const rightSpace = hideRight ? 0 : rightWidth;
  const [visible, setVisible] = useState(() =>
    fitRails(window.innerWidth - gutter, min, leftSpace, rightSpace, priority));

  useLayoutEffect(() => {
    const resize = () => {
      const next = fitRails(window.innerWidth - gutter, min, leftSpace, rightSpace, priority);
      setVisible(prev => next.left === prev.left && next.right === prev.right ? prev : next);
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [min, leftSpace, rightSpace, priority, gutter]);

  const commit = useCallback((field: keyof typeof widths, width: number) => {
    if (widths[field] === width) return;
    const next = { ...widths, [field]: width };
    setWidths(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch (err) {
      if (!warned.current) console.warn("[layout] persist failed", err);
      warned.current = true;
    }
  }, [widths]);
  const leftRail = useMemo<RailSize>(() => ({
    side: "left", width: leftWidth, min: leftMin, max: leftMax, defaultWidth: classic ? 224 : 248,
    reserve: gutter + min + (visible.right ? rightSpace : 0),
    onCommit: width => commit("leftWidth", width),
  }), [classic, commit, leftWidth, min, rightSpace, visible.right]);
  const rightRail = useMemo<RailSize>(() => ({
    side: "right", width: rightWidth, min: rightMin, max: rightMax, defaultWidth: classic ? 270 : 292,
    reserve: gutter + min + (visible.left ? leftSpace : 0),
    onCommit: width => commit("rightWidth", width),
  }), [classic, commit, leftSpace, min, rightMin, rightWidth, visible.left]);

  const setLeftCollapsed = useCallback((hide: boolean, remember = true) => {
    setHideLeft(hide);
    setPriority(hide ? undefined : "left");
    if (remember && !detached) rememberSection("shelf", !hide);
  }, [detached]);
  const setRightCollapsed = useCallback((hide: boolean, remember = true) => {
    setHideRight(hide);
    setPriority(hide ? undefined : "right");
    if (remember && !detached) rememberSection("context", !hide);
  }, [detached]);
  return { leftRail, rightRail, leftCollapsed: !visible.left, rightCollapsed: !visible.right,
    setLeftCollapsed, setRightCollapsed };
}
