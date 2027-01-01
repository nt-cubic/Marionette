import { useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import type { SearchExcerpt as Excerpt } from "../app/useSearchJump";
import { useT } from "../lib/i18n";
import { searchableText } from "../lib/conversationFind";
import { DialogShell } from "./DialogShell";
import { MessageTimestamp } from "./MessageTimestamp";

export function SearchExcerpt({ excerpt, onClose }: { excerpt: Excerpt; onClose: () => void }) {
  const t = useT();
  const hit = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = hit.current;
    if (el) el.scrollIntoView({ block: el.offsetHeight > window.innerHeight * .45 ? "start" : "center" });
  }, [excerpt]);
  return <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog search-excerpt"
    onClose={onClose} labelledBy="search-context-title">
    <header>
      <h2 id="search-context-title">{t("palette.excerpt")}</h2>
      <button type="button" title={t("common.close")} aria-label={t("common.close")} onClick={onClose}><X size={16}/></button>
    </header>
    <div className="search-excerpt__scroll custom-scrollbar" tabIndex={0}>
      {excerpt.events.map((event, i) => {
        const selected = i === excerpt.index;
        const text = event.type === "tool_call" ? event.title : event.type === "thought" ? event.text : searchableText(event);
        if (!text) return null;
        const role = event.type === "user_message" ? t("export.you") :
          event.type === "assistant_message" ? event.agentLabel || t("export.assistant") :
          event.type === "thought" ? t("export.thinking") : event.type === "tool_call" ? t("export.tool") : t("palette.event");
        return <article key={i} ref={selected ? hit : undefined} aria-current={selected || undefined}>
          <header><strong>{role}</strong><MessageTimestamp createdAt={event.createdAt} /></header>
          <p>{selected || text.length <= 600 ? text : Array.from(text.slice(0,1200)).slice(0,600).join("") + "…"}</p>
        </article>;
      })}
    </div>
  </DialogShell>;
}
