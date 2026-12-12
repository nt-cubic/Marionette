import { Fragment, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Columns2, Rows2, SquareArrowOutUpRight } from "lucide-react";
import { useT } from "../lib/i18n";

export type OpenBesideEdge = "right" | "bottom";

/** One row in the shared tab menu. */
export type TabMenuItem = {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Draw a separator above this row (first row of a new section). */
  separatorBefore?: boolean;
  /** Red label: closes or discards something. */
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
};

/**
 * The one floating menu for tab rows, group headers and the shelf. Same
 * `.split-beside-menu` material as before; callers decide the rows.
 */
export function TabMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: readonly TabMenuItem[];
  onClose: () => void;
}) {
  useEffect(() => {
    const onDown = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  if (items.length === 0) return null;
  // 30px rows + a 9px separator gap; clamped so the menu never leaves the window.
  const separators = items.filter((item) => item.separatorBefore).length;
  const height = items.length * 30 + separators * 9 + 12;
  const left = Math.max(8, Math.min(x, window.innerWidth - 212));
  const top = Math.max(8, Math.min(y, window.innerHeight - height));

  return createPortal(
    <div
      className="split-beside-menu"
      style={{ left, top }}
      role="menu"
      onMouseDown={(event) => event.stopPropagation()}
    >
      {items.map((item) => (
        <Fragment key={item.key}>
          {item.separatorBefore && <div className="split-beside-menu__sep" aria-hidden />}
          <button
            type="button"
            role="menuitem"
            className={item.danger ? "is-danger" : undefined}
            disabled={item.disabled}
            onClick={() => {
              item.run();
              onClose();
            }}
          >
            {item.icon}
            {item.label}
          </button>
        </Fragment>
      ))}
    </div>,
    document.body,
  );
}

export function SplitBesideMenu({
  x,
  y,
  onPick,
  onClose,
  canSplit = true,
  onPopOut,
}: {
  x: number;
  y: number;
  onPick: (edge: OpenBesideEdge) => void;
  onClose: () => void;
  /** False when there is nothing to split beside (one tab): the split items are disabled. */
  canSplit?: boolean;
  /** Tear the tab off into its own window (the tab row has no button for it). */
  onPopOut?: () => void;
}) {
  const t = useT();
  const items: TabMenuItem[] = [
    {
      key: "right",
      label: t("split.openRight"),
      icon: <Columns2 size={13} aria-hidden />,
      disabled: !canSplit,
      run: () => onPick("right"),
    },
    {
      key: "bottom",
      label: t("split.openBottom"),
      icon: <Rows2 size={13} aria-hidden />,
      disabled: !canSplit,
      run: () => onPick("bottom"),
    },
  ];
  if (onPopOut) {
    items.push({
      key: "popout",
      label: t("split.openWindow"),
      icon: <SquareArrowOutUpRight size={13} aria-hidden />,
      run: onPopOut,
    });
  }
  return <TabMenu x={x} y={y} items={items} onClose={onClose} />;
}
