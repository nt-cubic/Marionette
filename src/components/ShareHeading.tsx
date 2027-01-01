import { ChevronRight, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useT } from "../lib/i18n";
import { readSection, rememberSection, type WorkbenchSection } from "../lib/sectionVisibility";

/** A jump from search or a new handoff is a one-off reveal. It must not
 * override the user's own preference on the next launch. */
export function useShareGroup(id: WorkbenchSection, reveal?: string) {
  const [open, setOpen] = useState(() => !!reveal || readSection(id, false));
  const bodyId = useId();
  useEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  return { open, bodyId, reveal: () => setOpen(true), toggle: () => {
    rememberSection(id, !open);
    setOpen(!open);
  } };
}

export function ShareHeading({ group, label, summary, children }: {
  group: ReturnType<typeof useShareGroup>;
  label: string;
  summary?: string;
  children?: ReactNode;
}) {
  return <div className="share-heading">
    <button className="share-toggle" type="button" aria-expanded={group.open} aria-controls={group.bodyId}
      onClick={group.toggle}>
      <ChevronRight size={14} aria-hidden />
      <span>{label}</span>
      {summary && <small title={summary}>{summary}</small>}
    </button>
    {children}
  </div>;
}

/** Searching a project should never toggle an item, even when an IME
 * confirms its candidate with Enter. */
export function ShareFilter({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return <div className="share-filter">
    <Search size={14} aria-hidden />
    <input ref={input} type="text" value={value} aria-label={t("share.search")} placeholder={t("share.search")}
      onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape" && value) {
          e.preventDefault();
          e.stopPropagation();
          onChange("");
        }
      }} />
    {value && <button type="button" aria-label={t("share.clear")} onClick={() => {
      onChange("");
      input.current?.focus();
    }}><X size={13} aria-hidden /></button>}
  </div>;
}
