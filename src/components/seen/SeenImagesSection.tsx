import { EyeOff } from "lucide-react";
import { useMemo, useState } from "react";
import { agentInkStyle } from "../../lib/agentInk";
import { useT } from "../../lib/i18n";
import type { ImageSupport } from "../../lib/imageSupport";
import {
  countSeenBySource,
  estimateSeenTokens,
  filterSeen,
  formatSeenTime,
  groupSeenByAge,
  type SeenFilter,
  type SeenGroup,
  type SeenImage,
} from "../../lib/seenImages";
import { fmtTokens } from "../usage/primitives";
import { SeenThumb } from "./SeenThumb";

const PAGE = 36;

/** Trim the age groups to at most `cap` thumbnails; a label never appears with zero items. */
function capGroups(groups: readonly SeenGroup[], cap: number): { groups: SeenGroup[]; shown: number } {
  const capped: SeenGroup[] = [];
  let shown = 0;
  for (const group of groups) {
    if (shown >= cap) break;
    const items = group.items.slice(0, cap - shown);
    shown += items.length;
    capped.push({ ...group, items });
  }
  return { groups: capped, shown };
}

/** The "model cannot take images" note: faint eye-off icon + sentence + optional switch button. */
function OffNote({ text, onSwitch }: { text: string; onSwitch?: () => void }): JSX.Element {
  const t = useT();
  return (
    <div className="seen-rail__offnote">
      <EyeOff size={13} strokeWidth={1.5} aria-hidden="true" />
      <span>
        {text}
        {onSwitch && (
          <>
            {" "}
            <button type="button" className="seen-rail__switch" onClick={onSwitch}>
              {t("seenImages.switchModel")}
            </button>
          </>
        )}
      </span>
    </div>
  );
}

export function SeenImagesSection(props: {
  images: SeenImage[];
  support: ImageSupport;
  notSentText?: string | null;
  onSwitchModel?: () => void;
  agentId?: string;
  truncated: boolean;
  onOpen: (index: number) => void;
}): JSX.Element | null {
  const { images, support, notSentText, onSwitchModel, agentId, truncated, onOpen } = props;
  const t = useT();
  const [filter, setFilter] = useState<SeenFilter>("all");
  const [cap, setCap] = useState<number>(PAGE);
  const off = support === "no";
  const counts = useMemo(() => countSeenBySource(images), [images]);

  const tip = (image: SeenImage): string =>
    `${t("seenImages.tip", { via: t(`seenImages.via.${image.via}`), time: formatSeenTime(image.at) })}\n${image.name}`;

  const filtered = useMemo(() => filterSeen(images, filter), [images, filter]);
  const { groups, shown } = useMemo(
    () => capGroups(groupSeenByAge(filtered), cap),
    [filtered, cap],
  );
  const sourceIndex = useMemo(() => {
    const index = new Map<string, number>();
    images.forEach((image, position) => index.set(image.key, position));
    return index;
  }, [images]);
  const filters: { key: SeenFilter; total: number }[] = [
    { key: "all", total: counts.all },
    { key: "you", total: counts.you },
    { key: "tool", total: counts.tool },
    { key: "reply", total: counts.reply },
  ];

  return (
    <section className="rail-sec seen-rail seen-rail--tab" aria-label={t("seenImages.title")} style={agentInkStyle(agentId)}>
      <div className="seen-rail__tabmeta">
        {t("seenImages.meta", { total: images.length, tokens: fmtTokens(estimateSeenTokens(images.filter((image) => !image.replyOnly).length)) })}
      </div>
      <div className="seen-rail__seg" role="tablist" aria-label={t("seenImages.title")}>
        {filters.map(({ key, total }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={filter === key ? "is-on" : ""}
            onClick={() => setFilter(key)}
          >
            {t(`seenImages.filter.${key}`, { total })}
          </button>
        ))}
      </div>
      {off && notSentText && <OffNote text={notSentText} onSwitch={onSwitchModel} />}
      {filtered.length === 0 ? (
        <div className="seen-rail__empty">
          {images.length === 0 ? t("seenImages.empty") : t("seenImages.rail.empty")}
        </div>
      ) : (
        groups.map((group) => (
          <div key={group.key}>
            <div className="seen-rail__gl">
              {/* groupSeenByAge always fills month/day for kind "day"; the ?? 0 only satisfies the type */}
              {group.kind === "day"
                ? t("seenImages.group.day", { month: group.month ?? 0, day: group.day ?? 0 })
                : t(`seenImages.group.${group.kind}`)}
            </div>
            <div className="seen-rail__grid">
              {group.items.map((image) => (
                <SeenThumb
                  key={image.key}
                  image={image}
                  width={84}
                  height={64}
                  showTime
                  dim={off}
                  title={tip(image)}
                  onClick={() => onOpen(sourceIndex.get(image.key) ?? 0)}
                />
              ))}
            </div>
          </div>
        ))
      )}
      {filtered.length > shown && (
        <div className="seen-rail__morebar">
          <button type="button" onClick={() => setCap((prev) => prev + PAGE)}>
            {t("seenImages.rail.more", { shown, total: filtered.length })}
          </button>
        </div>
      )}
      {truncated && <div className="seen-rail__foot">{t("seenImages.partial")}</div>}
    </section>
  );
}
