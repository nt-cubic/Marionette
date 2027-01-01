import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";
import { useLatestCallback } from "../lib/useLatestCallback";
import { createPortal } from "react-dom";
import { Columns2, Rows2, SquareArrowOutUpRight } from "lucide-react";
import { useT } from "../lib/i18n";

export type OpenBesideEdge = "right" | "bottom";

/** One row in the shared tab menu. */
export type TabMenuItem = {
  key: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  /** Draw a separator above this row (first row of a new section). */
  separatorBefore?: boolean;
  /** Red label: closes or discards something. */
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
};

type MenuPosition = {
  x: number;
  y: number;
  trigger?: HTMLElement | null;
  align?: "start" | "end";
  label?: string;
  className?: string;
  onClose: () => void;
};

/** Shelf and tab menus share viewport bounds, keyboard travel and dismissal.
 * Position the measured menu, including separators and translated labels. */
export function FloatingMenu({
  x, y, trigger, align = "start", label, className = "", onClose, children,
}: MenuPosition & { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const origin = useRef(trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const close = useLatestCallback(onClose);
  const restore = () => {
    if (origin.current?.isConnected) origin.current.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const items = () => [...el.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')];
    const place = () => {
      const left = align === "end" ? x - el.offsetWidth : x;
      el.style.left = Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8)) + "px";
      const top = trigger && y + el.offsetHeight > innerHeight - 8
        ? trigger.getBoundingClientRect().top - 4 - el.offsetHeight : y;
      el.style.top = Math.max(8, Math.min(top, innerHeight - el.offsetHeight - 8)) + "px";
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    place();
    (items()[0] ?? el).focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target;
      if (event.type === "focusin" && target === origin.current) return;
      // Auto-following a live answer should never dismiss a shelf menu.
      if (event.type === "scroll" && target instanceof Node && !target.contains(trigger ?? origin.current)) return;
      if (target instanceof Node && (el.contains(target) || trigger?.contains(target))) return;
      close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Tab") {
        restore();
        close();
        return;
      }
      if (!["Escape", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        restore();
        close();
        return;
      }
      const all = items();
      if (!all.length) return;
      const at = all.findIndex(item => item === document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 :
        (at + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length;
      all[next]?.focus({ preventScroll: true });
      all[next]?.scrollIntoView({ block: "nearest" });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", place);
    window.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", outside, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", close);
    };
  }, [align, close, trigger, x, y]);
  return createPortal(
    <div ref={ref} className={("split-beside-menu action-menu custom-scrollbar " + className).trim()}
      role="menu" aria-label={label} tabIndex={-1}
      onClickCapture={event => {
        if ((event.target as Element).closest("button:not(:disabled)")) restore();
      }}
      onMouseDown={event => event.stopPropagation()}
      onContextMenu={event => event.preventDefault()}>
      {children}
    </div>,
    document.body,
  );
}

export function TabMenu({
  items, ...menu
}: MenuPosition & { items: readonly TabMenuItem[] }) {
  if (!items.length) return null;
  return (
    <FloatingMenu {...menu}>
      {items.map(item => (
        <Fragment key={item.key}>
          {item.separatorBefore && <div className="split-beside-menu__sep" role="separator" />}
          <button type="button" role="menuitem" data-action={item.key} title={item.hint}
            className={item.danger ? "is-danger" : undefined} disabled={item.disabled}
            onClick={() => { menu.onClose(); item.run(); }}>
            {item.icon}
            {item.label}
          </button>
        </Fragment>
      ))}
    </FloatingMenu>
  );
}

export function SplitBesideMenu({
  x,
  y,
  onPick,
  extraItems,
  onClose,
  canSplit = true,
  onPopOut,
}: {
  x: number;
  y: number;
  onPick: (edge: OpenBesideEdge) => void;
  extraItems?: TabMenuItem[];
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
  if (extraItems) items.push(...extraItems.map((item, i) => ({ ...item, separatorBefore: i === 0 })));
  return <TabMenu x={x} y={y} items={items} onClose={onClose} />;
}
