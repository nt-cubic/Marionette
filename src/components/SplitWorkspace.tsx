import type { ReactNode } from "react";
import type {
  DropKind,
  HitTestInput,
  PaneLeaf,
  RectLike,
  SplitNode,
  SplitWorkspaceState,
} from "../lib/splitWorkspace";
import { collectLeaves, isLeaf, splitFootprint } from "../lib/splitWorkspace";
import { useLayoutEffect, useRef, useState } from "react";
import { PaneSplitter } from "./PaneSplitter";
import { SessionPane } from "./SessionPane";
import { SplitDropOverlay } from "./SplitDropOverlay";
import { t } from "../lib/i18n";

function toRect(dom: DOMRect): RectLike {
  return {
    left: dom.left,
    top: dom.top,
    right: dom.right,
    bottom: dom.bottom,
    width: dom.width,
    height: dom.height,
  };
}

function tabXsFrom(tablist: Element): number[] {
  return [...tablist.querySelectorAll(".editor-tab")].map(
    (el) => el.getBoundingClientRect().left,
  );
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/"/g, '\\"');
}

/** Snapshot pane / tab-strip geometry for `hitTestDropZone`. */
export function collectDropGeometry(
  geometry: HitTestInput["geometry"],
  leaves: PaneLeaf[],
): HitTestInput["panes"] {
  if (geometry === "titlebar-plus-center") {
    const leaf = leaves[0];
    if (!leaf) return [];
    const center = document.querySelector(".center-workspace");
    const tablist = document.querySelector(".workspace-titlebar .editor-tabs__tablist");
    if (!center || !tablist) return [];
    return [
      {
        paneId: leaf.id,
        pane: toRect(center.getBoundingClientRect()),
        tabStrip: toRect(tablist.getBoundingClientRect()),
        tabXs: tabXsFrom(tablist),
      },
    ];
  }

  const out: HitTestInput["panes"] = [];
  for (const leaf of leaves) {
    const el = document.querySelector(`[data-pane-id="${cssEscape(leaf.id)}"]`);
    if (!el) continue;
    const tablist = el.querySelector(".editor-tabs__tablist");
    const pane = toRect(el.getBoundingClientRect());
    const tabStrip = tablist
      ? toRect(tablist.getBoundingClientRect())
      : {
          left: pane.left,
          top: pane.top,
          right: pane.right,
          bottom: pane.top,
          width: pane.width,
          height: 0,
        };
    out.push({
      paneId: leaf.id,
      pane,
      tabStrip,
      tabXs: tablist ? tabXsFrom(tablist) : [],
    });
  }
  return out;
}

export function dropKindsEqual(a: DropKind | null, b: DropKind | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === "split" && b.kind === "split") return a.paneId === b.paneId && a.edge === b.edge;
  if (a.kind === "activate" && b.kind === "activate") return a.paneId === b.paneId;
  if (a.kind === "insert-tab" && b.kind === "insert-tab") {
    return a.paneId === b.paneId && a.index === b.index;
  }
  if (a.kind === "cancel" && b.kind === "cancel") return a.reason === b.reason;
  return true;
}

export function ghostHintForDrop(drop: DropKind | null, opts?: { atMax?: boolean }): string {
  if (!drop) return t("split.releaseNewWindow");
  switch (drop.kind) {
    case "split":
      return drop.edge === "left"
        ? t("split.releaseSplitLeft")
        : drop.edge === "right"
          ? t("split.releaseSplitRight")
          : drop.edge === "top"
            ? t("split.releaseSplitTop")
            : t("split.releaseSplitBottom");
    case "activate":
      return opts?.atMax ? t("split.atMaxDropHere") : t("split.releaseDropHere");
    case "insert-tab":
      return t("split.releaseInsertHere");
    case "detach":
      return t("split.releaseNewWindow");
    case "cancel":
      if (drop.reason === "self-split-last-tab") return t("split.noSelfSplitLastTab");
      if (drop.reason === "too-narrow") return t("split.tooNarrowToSplit");
      if (drop.reason === "back-on-source") return t("split.releaseCancel");
      return t("split.releaseCancel");
  }
}

export function SplitWorkspace({
  state,
  paneLabel,
  dropPreview,
  dropPanes,
  geometry,
  onFocusPane,
  onResize,
  renderLeaf,
}: {
  state: SplitWorkspaceState;
  paneLabel: (id: string) => string;
  dropPreview: DropKind | null;
  dropPanes: HitTestInput["panes"];
  geometry: HitTestInput["geometry"];
  onFocusPane: (paneId: string) => void;
  onResize: (splitId: string, ratio: number) => void;
  /** `atTop`: the pane's strip touches the window top (it doubles as the titlebar). */
  renderLeaf: (leaf: PaneLeaf, focused: boolean, atTop: boolean) => { tabs: ReactNode; body: ReactNode };
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);
  const min = splitFootprint(state.root);
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!root) return;
    const measure = () => setStacked(root.clientWidth < min.width || root.clientHeight < min.height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [min.width, min.height]);

  // Preserve the split tree and mounted editors. This is a temporary view,
  // not a tab move, so restoring the width also restores the user's ratios.
  const slotStyle = (node: SplitNode) => {
    if (stacked) return collectLeaves(node).some(leaf => leaf.id === state.focusedPaneId)
      ? { flex: "1 1 auto" } : { display: "none" };
    const size = splitFootprint(node);
    return { minWidth: size.width, minHeight: size.height };
  };
  const render = (node: SplitNode, atTop = true, atRight = true, atLeft = true): ReactNode => {
    if (isLeaf(node)) {
      const slot = renderLeaf(node, node.id === state.focusedPaneId, atTop && !stacked);
      return (
        <SessionPane
          leaf={node}
          focused={node.id === state.focusedPaneId}
          onFocus={onFocusPane}
          windowCorner={atTop && atRight && !stacked}
          windowStart={atTop && atLeft && !stacked}
          tabs={slot.tabs}
        >
          {slot.body}
        </SessionPane>
      );
    }
    return (
      <div
        className={`split-branch is-${node.axis}`}
        data-split-id={node.id}
        style={{ ["--split-ratio" as string]: String(node.ratio) }}
      >
        <div className="split-a" style={slotStyle(node.a)}>{render(node.a, atTop, atRight && node.axis === "horizontal", atLeft)}</div>
        <PaneSplitter axis={node.axis} splitId={node.id} onCommit={onResize} />
        {/* A vertical axis puts b beside a; a horizontal one puts it below. */}
        <div className="split-b" style={slotStyle(node.b)}>{render(node.b, atTop && node.axis === "vertical", atRight, false)}</div>
      </div>
    );
  };

  return (
    <div ref={viewport} className={stacked ? "split-workspace is-stacked" : "split-workspace"}>
      {stacked && <nav className="split-workspace__switch" aria-label={t("split.switchPanes")}>
        {collectLeaves(state.root).map((leaf, i) => (
          <button type="button" key={leaf.id} onClick={() => onFocusPane(leaf.id)}
            title={paneLabel(leaf.activeTabId)} aria-pressed={state.focusedPaneId === leaf.id}>
            {i + 1} · {paneLabel(leaf.activeTabId)}
          </button>
        ))}
      </nav>}
      {render(state.root)}
      <SplitDropOverlay preview={dropPreview} panes={dropPanes} geometry={geometry} root={state.root} />
    </div>
  );
}
