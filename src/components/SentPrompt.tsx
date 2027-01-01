import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Image as Picture, MessagesSquare, Users } from "lucide-react";
import { useT } from "../lib/i18n";
import { isImageMarker, matchesPromptAlias, promptParts, type UserPrompt, type PromptParts } from "../lib/promptPresentation";
import { ExpandableBody } from "./ExpandableBody";
import { MarkdownBody } from "./MarkdownBody";
import { PromptInlineContext } from "./LinkedText";
import { UserImageCard } from "./UserImageCard";

export function PromptDetails({ parts }: { parts: PromptParts }) {
  const t = useT();
  const names = [...new Set(parts.targets.map(target =>
    target.modelId ? [target.agentLabel, target.modelLabel || target.alias, target.sourceLabel].filter(Boolean).join(" · ")
      : target.agentLabel))].join(", ");
  return <>
    {parts.references.map((ref, i) => (
      <details className="prompt-attachment" key={i}>
        <summary><MessagesSquare size={13}/><span>{t("prompt.references", { title: ref.title })}</span><ChevronRight size={12}/></summary>
        <pre className="custom-scrollbar">{ref.text}</pre>
      </details>
    ))}
    {parts.hint && <details className="prompt-attachment">
      <summary title={names || undefined}><Users size={13}/><span>{names ? t("prompt.selected", { names }) : t("prompt.targetDetails")}</span><ChevronRight size={12}/></summary>
      <pre className="custom-scrollbar">{parts.hint}</pre>
    </details>}
  </>;
}

/**
 * Only text runs in the original prompt receive chips. Markdown links, code
 * samples, assistant replies and relayed content retain their own semantics.
 */
export function SentPrompt({ event }: { event: UserPrompt }) {
  const t = useT();
  const parts = useMemo(() => promptParts(event), [event]);
  const [preview, setPreview] = useState<number | null>(null);
  const images = event.attachments;
  const inline = useCallback((text: string): ReactNode => {
    if (!text.includes("@") && !text.includes("#")) return text;
    // Do not turn a model name, an arbitrary path or a pasted target into a link.
    const fragments: ReactNode[] = [];
    let start = 0;
    for (const match of text.matchAll(/\[[^\]\r\n]{1,16} #(\d+)\]|@/g)) {
      const pos = match.index!;
      const index = Number(match[1]) - 1;
      if (images?.[index] && isImageMarker(match[0], index + 1)) {
        const label = t("composer.inlineImage", { n: index + 1 });
        fragments.push(text.slice(start, pos),
          <button className="prompt-chip" type="button" key={pos}
            aria-label={t("prompt.viewImage", { label })} onClick={() => setPreview(index)}>
            <Picture size={12} aria-hidden />{label}
          </button>);
        start = pos + match[0].length;
      } else if (match[0] === "@") {
        const target = parts.targets.find(item => matchesPromptAlias(text, pos, item.alias));
        if (!target) continue;
        const name = target.modelId ? target.modelLabel ?? target.alias : target.agentLabel;
        const detail = [...new Set([name, target.agentLabel, target.sourceLabel, "@" + target.alias].filter(Boolean))].join(" · ");
        fragments.push(text.slice(start, pos),
          <span className="prompt-chip is-agent" key={pos} title={t("prompt.target", { name: detail })}>
            @{name}
          </span>);
        start = pos + 1 + target.alias.length;
      }
    }
    if (!fragments.length) return text;
    fragments.push(text.slice(start));
    return fragments;
  }, [images, parts, t]);
  return <>
    {images?.length ? <UserImageCard attachments={images} preview={preview} onPreview={setPreview}
      showComments={!!parts.annotations} /> : null}
    {parts.body.trim() && <ExpandableBody>
      <PromptInlineContext.Provider value={images?.length || parts.targets.length ? inline : null}>
        <MarkdownBody text={parts.body} literalSpecs/>
      </PromptInlineContext.Provider>
    </ExpandableBody>}
    <PromptDetails parts={parts}/>
  </>;
}
