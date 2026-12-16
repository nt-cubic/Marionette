/**
 * OpenCode-style 3×3 activity grid. Pure CSS — no React state clock, so parent
 * transcript cards do not re-render every frame (selection-safe).
 */
export function NineDotSpinner({
  label,
  compact = false,
}: {
  label?: string;
  /** Smaller grid for summary rows. */
  compact?: boolean;
}) {
  return (
    <div
      className={`nine-dot-spinner${compact ? " is-compact" : ""}${label ? " has-label" : ""}`}
      role="status"
      aria-live="polite"
      aria-label={label ?? "Working"}
    >
      <div className="nine-dot-spinner__grid" aria-hidden>
        {Array.from({ length: 9 }, (_, i) => (
          <span
            key={i}
            className="nine-dot-spinner__dot"
            style={{ animationDelay: `${(i % 3) * 0.12 + Math.floor(i / 3) * 0.08}s` }}
          />
        ))}
      </div>
      {label ? <span className="nine-dot-spinner__label">{label}</span> : null}
    </div>
  );
}
