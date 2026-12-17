/** Pieces the shelf draws for `lib/shelfFamily.ts`: fold, summary, link mark. */
import { ChevronDown, ChevronRight, Link2 } from "lucide-react";
import { useT } from "../../lib/i18n";
import type { ShelfFamily } from "../../lib/shelfFamily";
import "./shelf-family.css";

export function FamilyFold({
  family,
  label,
  onToggle,
}: {
  family: ShelfFamily;
  label: string;
  onToggle: () => void;
}) {
  const t = useT();
  const text = t(family.folded ? "shelf.familyOpen" : "shelf.familyFold", {
    name: label,
    n: family.total,
  });
  return (
    <button
      type="button"
      className="shelf-family__fold"
      aria-expanded={!family.folded}
      aria-label={text}
      title={text}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {family.folded ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
    </button>
  );
}

/** Folded only: what the hidden workers are doing. Waiting beats running. */
export function FamilySummary({ family }: { family: ShelfFamily }) {
  const t = useT();
  if (!family.folded) return null;
  if (family.needsYou > 0) {
    return (
      <span className="shelf-family__sum is-waiting">
        {t("shelf.familyNeedsYou", { n: family.needsYou })}
      </span>
    );
  }
  return (
    <span className="shelf-family__sum">
      {family.running > 0
        ? t("shelf.familyRunning", { n: family.running })
        : t("shelf.familyTotal", { n: family.total })}
    </span>
  );
}

/** Two dialogs that read each other stay level; this says they belong together. */
export function LinkMark({ title }: { title: string | undefined }) {
  if (!title) return null;
  return (
    <span className="shelf-family__link" role="img" aria-label={title} title={title}>
      <Link2 size={11} />
    </span>
  );
}
