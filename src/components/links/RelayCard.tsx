import { useT } from "../../lib/i18n";
import type { RelayMeta } from "../../lib/links";
import { ExpandableBody } from "../ExpandableBody";
import { MarkdownBody } from "../MarkdownBody";
import "./links.css";

export type RelayCardProps = {
  relay: RelayMeta;
  text: string;
  onOpenSource?(): void;
};

/** A "you" card whose text came from another dialog. */
export function RelayCard({ relay, text, onOpenSource }: RelayCardProps) {
  const t = useT();
  const rounds = relay.rounds ?? 1;

  let template: string;
  switch (relay.kind) {
    case "round":
      template =
        rounds > 1
          ? t("links.relayRoundMany", { count: rounds })
          : t("links.relayRound");
      break;
    case "feedback":
      template = t("links.relayFeedback");
      break;
    default:
      template = t("links.relaySend");
      break;
  }

  // `{label}` is left literal by t() without a label param; swap just that
  // span for the source button, keeping the rest of the sentence intact.
  const at = template.indexOf("{label}");
  const before = at >= 0 ? template.slice(0, at) : template;
  const after = at >= 0 ? template.slice(at + "{label}".length) : "";
  const label = relay.fromLabel;
  const source = onOpenSource ? (
    <button type="button" className="link-relay__source" onClick={onOpenSource}>
      {label}
    </button>
  ) : (
    label
  );

  return (
    <div className="link-relay">
      <div className="link-relay__title">
        {at >= 0 ? (
          <>
            {before}
            {source}
            {after}
          </>
        ) : (
          template
        )}
        {relay.auto ? (
          <span className="link-relay__auto">{` · ${t("links.relayAuto")}`}</span>
        ) : null}
      </div>
      <ExpandableBody>
        <MarkdownBody text={text} />
      </ExpandableBody>
    </div>
  );
}
