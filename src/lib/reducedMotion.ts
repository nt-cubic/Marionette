/** The user's "reduce motion" preference, read once and kept current. */
let reduced = false;
let known = false;

export function prefersReducedMotion(): boolean {
  if (!known) {
    known = true;
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const query = window.matchMedia("(prefers-reduced-motion: reduce)");
      reduced = query.matches;
      query.addEventListener?.("change", (event) => {
        reduced = event.matches;
      });
    }
  }
  return reduced;
}
