/**
 * OpenCode-style 3×3 activity grid. Pure CSS — no React state clock, so parent
 * transcript cards do not re-render every frame (selection-safe).
 */
export function NineDotSpinner({
  label,
  compact = false,
  orbit = false,
}: {
  label?: string;
  /** Smaller grid for summary rows. */
  compact?: boolean;
  /** Clockwise edge, with the surrounding control providing the accessible label. */
  orbit?: boolean;
}) {
  return (
    <span
      className={`nine-dot-spinner${compact ? " is-compact" : ""}${orbit ? " is-orbit" : ""}${label ? " has-label" : ""}`}
      role={orbit ? undefined : "status"}
      aria-hidden={orbit || undefined}
      aria-live={orbit ? undefined : "polite"}
      aria-label={orbit ? undefined : (label ?? "Working")}
    >
      <span className="nine-dot-spinner__grid" aria-hidden>
        {Array.from({ length: 9 }, (_, i) => (
          <span
            key={i}
            className="nine-dot-spinner__dot"
            style={{ animationDelay: orbit ? `${([0, 1, 2, 7, 0, 3, 6, 5, 4][i]! - 8) * 150}ms` : `${(i % 3) * 0.12 + Math.floor(i / 3) * 0.08}s` }}
          />
        ))}
      </span>
      {label ? <span className="nine-dot-spinner__label">{label}</span> : null}
    </span>
  );
}
