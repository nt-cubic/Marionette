import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

/** Building blocks of the 设置 pages (prefs-dialog.css): a title + hint row with
 * its control on the right, a switch, and a segmented choice. */

/**
 * A highlight that slides to whichever child matches `selector` (the nav's
 * current page, a segmented control's checked item). Measured after layout;
 * the first placement does not animate, so it never flies in from 0,0.
 */
export function useSlidingIndicator(
  container: RefObject<HTMLElement | null>,
  selector: string,
  deps: readonly unknown[],
): CSSProperties | null {
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const root = container.current;
    const measure = () => {
      const target = root?.querySelector<HTMLElement>(selector);
      if (!root || !target) {
        setBox(null);
        return;
      }
      setBox({ x: target.offsetLeft, y: target.offsetTop, w: target.offsetWidth, h: target.offsetHeight });
    };
    measure();
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  if (!box) {
    placed.current = false;
    return null;
  }
  const style: CSSProperties = {
    width: box.w,
    height: box.h,
    transform: `translate(${box.x}px, ${box.y}px)`,
    transition: placed.current ? undefined : "none",
  };
  placed.current = true;
  return style;
}

export function Seg<T extends string | number>({
  value,
  options,
  label,
  onChange,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  label: string;
  onChange: (value: T) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const indicator = useSlidingIndicator(ref, '[aria-checked="true"]', [value, options.length]);
  return (
    <div ref={ref} className="prefs-seg" role="radiogroup" aria-label={label}>
      {indicator ? <span className="prefs-seg__glide" style={indicator} aria-hidden /> : null}
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className="prefs-seg__item"
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={on ? "prefs-switch is-on" : "prefs-switch"}
      onClick={() => onChange(!on)}
    >
      <span className="prefs-switch__thumb" />
    </button>
  );
}

export function Row({
  title,
  hint,
  children,
  dim,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
  dim?: boolean;
}) {
  return (
    <div className={dim ? "prefs-row is-dim" : "prefs-row"}>
      <div className="prefs-row__text">
        <div className="prefs-row__title">{title}</div>
        {hint ? <div className="prefs-row__hint">{hint}</div> : null}
      </div>
      <div className="prefs-row__control">{children}</div>
    </div>
  );
}
