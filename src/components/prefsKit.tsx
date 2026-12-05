import type { ReactNode } from "react";

/** Building blocks of the 设置 pages (prefs-dialog.css): a title + hint row with
 * its control on the right, a switch, and a segmented choice. */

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
  return (
    <div className="prefs-seg" role="radiogroup" aria-label={label}>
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
