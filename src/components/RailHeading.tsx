import { ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { readSection, rememberSection, type WorkbenchSection } from "../lib/sectionVisibility";
import { useSoftStyle } from "./soft/softIcons";

/** Ordinary context stays one line until requested. Newly blocked work opens
 * once, so the user can still close it while deciding how to respond. */
export function useRailDetails(section: WorkbenchSection, attentionKey?: string) {
  const soft = useSoftStyle();
  const [expanded, setExpanded] = useState(() => !!attentionKey || readSection(section, false));
  useEffect(() => {
    if (attentionKey) setExpanded(true);
  }, [attentionKey]);
  const toggle = () => {
    setExpanded(!expanded);
    rememberSection(section, !expanded);
  };
  return { soft, open: !soft || expanded, setExpanded, toggle };
}

export function RailHeading({ details, label, meta, title }: {
  details: ReturnType<typeof useRailDetails>;
  label: string;
  meta?: ReactNode;
  title?: string;
}) {
  const content = <>
    <span title={title}>{label}</span>
    {meta != null && meta !== "" && <span className="rail-sh__meta">{meta}</span>}
  </>;
  if (!details.soft) return content;
  return (
    <button
      type="button"
      className="rail-heading"
      aria-expanded={details.open}
      onClick={details.toggle}
    >
      <ChevronRight size={14} aria-hidden />
      {content}
    </button>
  );
}
