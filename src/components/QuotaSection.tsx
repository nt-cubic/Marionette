import { ChevronLeft, ChevronRight, MoreHorizontal, RefreshCw } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { openModelSettings } from "../lib/modelSettings";
import {
  buildQuotaView,
  compactReset,
  formatPct,
  groupBalance,
  isExhausted,
  periodLabel,
  quotaDisplaySections,
  resetHint,
  tightestWindow,
  usagePeriod,
  windowBalance,
  type QuotaPrimary,
  type UsageGroup,
} from "../lib/quotaRail";
import type { UsageSnapshot, UsageWindow } from "../lib/types";
import { BrandMark } from "./BrandMark";

type QuotaSectionProps = {
  usage: UsageSnapshot;
  agentId?: string;
  /** Model the current conversation runs on — decides who is billed this turn. */
  modelId?: string | null;
  onRefresh: () => void;
  /** A refresh round is in flight (native probe / engine live query). */
  refreshing?: boolean;
};

const RINGS_PER_PAGE = 12;
const DIAL_WARN_PCT = 80;
const TICK_COUNT = 20;

/** One window: period · percentage · 20-segment tick bar · reset caption. */
function MeterRow({ window: w, source, tight, label }: { window: UsageWindow; source: string; tight: boolean; label?: string }) {
  const t = useT();
  const pct = Math.min(100, Math.max(0, w.percentage as number));
  const tone = dialTone(pct);
  const lit = Math.round((pct / 100) * TICK_COUNT);
  const full = resetHint(w);
  const reset = formatResetCaption(full, t);
  const title = w.detail ?? (full ? t("rail.resetAt", { when: full }) : undefined);
  return (
    <div className={`quota-card__meter is-${tone}${tight ? " is-tight" : ""}`} title={title}>
      <div className="quota-card__meter-top">
        <span className="quota-card__meter-label">{periodLabel(label ?? usagePeriod(w, source))}</span>
        <span className="quota-card__meter-val">{formatPct(pct)}</span>
      </div>
      <div className="quota-ticks" aria-hidden="true">
        {Array.from({ length: TICK_COUNT }, (_, idx) => (
          <span key={idx} className={`quota-tick${idx < lit ? " is-on" : ""}`} />
        ))}
      </div>
      {reset && <span className="quota-card__meter-sub">{reset}</span>}
    </div>
  );
}

/** A balance-only window (e.g. DeepSeek ¥28.30): label · money. */
function BalanceRow({ window: w, source, label }: { window: UsageWindow; source: string; label?: string }) {
  const money = windowBalance(w);
  if (!money) return null;
  return (
    <div className="quota-card__meter" title={w.detail ?? undefined}>
      <div className="quota-card__meter-top">
        <span className="quota-card__meter-label">{periodLabel(label ?? usagePeriod(w, source))}</span>
        <span className="quota-card__meter-val">{centreMoney(money)}</span>
      </div>
    </div>
  );
}

function GroupRows({ group, tight }: { group: UsageGroup; tight: UsageWindow | null }) {
  const sections = quotaDisplaySections(group.windows);
  return (
    <>
      {sections.map((section) => {
        const rows = section.rows.map(({ window: w, label }) =>
          w.percentage != null ? (
            <MeterRow key={w.id} window={w} source={group.name} tight={w === tight} label={label} />
          ) : (
            <BalanceRow key={w.id} window={w} source={group.name} label={label} />
          ),
        );
        return section.heading ? (
          <div className="quota-family" key={section.rows[0]!.window.id}>
            <div className="quota-family__name">{section.heading}</div>
            {rows}
          </div>
        ) : rows;
      })}
    </>
  );
}

type DialTone = "ok" | "warn" | "hot";

/** ≥80% is nearly full; exhausted is full. The ring and its caption share the tone. */
function dialTone(pct: number | null): DialTone {
  if (pct == null) return "ok";
  if (isExhausted(pct)) return "hot";
  return pct >= DIAL_WARN_PCT ? "warn" : "ok";
}

/** ¥16.73 → ¥16.7: compact display for narrow dial captions. */
function centreMoney(balance: string): string {
  const match = /^([^\d-]*)([\d,]+)(?:\.(\d+))?/.exec(balance);
  if (!match) return balance;
  return `${match[1]}${match[2]}${match[3] ? `.${match[3][0]}` : ""}`;
}

function dialValue(group: UsageGroup, t: ReturnType<typeof useT>): { text: string; tone: DialTone } {
  if (group.peak == null) {
    const balance = groupBalance(group);
    return { text: balance ? centreMoney(balance) : "—", tone: "ok" };
  }
  const tone = dialTone(group.peak);
  if (tone === "hot") return { text: t("rail.quotaFullShort"), tone };
  return { text: `${Math.round(group.peak)}%`, tone };
}

function dialLabel(
  group: UsageGroup,
  primary: QuotaPrimary | null,
  t: ReturnType<typeof useT>,
  agentLabel: string,
): string {
  if (primary ? primary.own : group.key === "agent") return t("rail.ownSub", { agent: agentLabel });
  return group.name;
}

function dialTitle(
  group: UsageGroup,
  primary: QuotaPrimary | null,
  t: ReturnType<typeof useT>,
  agentLabel: string,
): string | undefined {
  const note = primary?.unknown
    ? t("rail.quotaUnknown")
    : primary && !primary.own
      ? t("rail.quotaVia", { agent: agentLabel })
      : null;
  return [group.name, note, groupTitle(group)].filter(Boolean).join("\n") || undefined;
}

/** A reset inside the next 24h reads as a countdown, "1:42". */
function softCountdown(hint: string | null, now: Date = new Date()): string | null {
  const m = hint ? /^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})$/.exec(hint) : null;
  if (!m) return null;
  const at = new Date(now.getFullYear(), Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]));
  if (at.getTime() < now.getTime() - 180 * 86_400_000) at.setFullYear(at.getFullYear() + 1);
  const ms = at.getTime() - now.getTime();
  if (ms <= 0 || ms > 86_400_000) return null;
  const minutes = Math.ceil(ms / 60_000);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

function formatResetCaption(hint: string | null, t: ReturnType<typeof useT>): string | null {
  if (!hint) return null;
  const left = softCountdown(hint);
  if (left) return t("rail.resetIn", { when: left });
  const when = compactReset(hint);
  return when ? t("rail.resetAt", { when }) : null;
}

/** QuotaBar-style ring: provider brand mark inside the disc, crisp figure below. */
function ProviderRing({ group }: { group: UsageGroup }) {
  const t = useT();
  const { text, tone } = dialValue(group, t);
  const isBalance = group.peak == null;
  const pct = isBalance ? 0 : Math.min(100, Math.max(0, group.peak as number));
  const c = 24;
  const r = 21;
  const len = 2 * Math.PI * r;

  return (
    <>
      <span className="quota-dial__ring rg">
        <svg className="quota-dial__svg" width={48} height={48} viewBox="0 0 48 48" aria-hidden="true">
          {isBalance ? (
            <circle className="quota-dial__track is-balance" cx={c} cy={c} r={r} />
          ) : (
            <>
              <circle className="quota-dial__track" cx={c} cy={c} r={r} />
              {/* Never draw a round-linecap dot at 0%: omit the arc when pct <= 0. */}
              {pct > 0 && (
                <circle
                  className={`quota-dial__arc is-${tone}`}
                  cx={c}
                  cy={c}
                  r={r}
                  strokeDasharray={`${((pct / 100) * len).toFixed(2)} ${len.toFixed(2)}`}
                  transform={`rotate(-90 ${c} ${c})`}
                />
              )}
            </>
          )}
        </svg>
        <span className="quota-dial__logo">
          <BrandMark id={group.key} label={group.name} size={20} tone="brand" />
        </span>
      </span>
      <span className={`quota-dial__num is-${tone}`}>{text}</span>
      <span className="quota-dial__pip" aria-hidden="true" />
    </>
  );
}

function QuotaPager({
  page,
  totalPages,
  onChange,
}: {
  page: number;
  totalPages: number;
  onChange: (next: number) => void;
}) {
  const t = useT();
  if (totalPages <= 1) return null;
  return (
    <div className="quota-pager">
      <button
        type="button"
        className="quota-pager__btn"
        disabled={page <= 0}
        aria-label={t("rail.quotaPrevPage")}
        title={t("rail.quotaPrevPage")}
        onClick={() => onChange(Math.max(0, page - 1))}
      >
        <ChevronLeft size={12} strokeWidth={2} />
      </button>
      <div className="quota-pager__dots" role="tablist">
        {Array.from({ length: totalPages }, (_, i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={i === page}
            aria-label={t("rail.quotaPage", { n: String(i + 1) })}
            className={`quota-pager__dot${i === page ? " is-on" : ""}`}
            onClick={() => onChange(i)}
          />
        ))}
      </div>
      <button
        type="button"
        className="quota-pager__btn"
        disabled={page >= totalPages - 1}
        aria-label={t("rail.quotaNextPage")}
        title={t("rail.quotaNextPage")}
        onClick={() => onChange(Math.min(totalPages - 1, page + 1))}
      >
        <ChevronRight size={12} strokeWidth={2} />
      </button>
    </div>
  );
}

/**
 * Paginated QuotaBar-inspired ring grid with a click-to-expand segmented-bar
 * detail slot underneath.
 */
function QuotaBody({
  primary,
  groups,
  agentLabel,
}: {
  primary: QuotaPrimary | null;
  groups: UsageGroup[];
  agentLabel: string;
}) {
  const t = useT();
  const [picked, setPicked] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const allEntries: Array<{ group: UsageGroup; isPrimary: boolean }> = [
    ...(primary ? [{ group: primary.group, isPrimary: true }] : []),
    ...groups.map((group) => ({ group, isPrimary: false })),
  ];

  const totalPages = Math.max(1, Math.ceil(allEntries.length / RINGS_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);

  useEffect(() => {
    if (page >= totalPages) setPage(Math.max(0, totalPages - 1));
  }, [page, totalPages]);

  const slice = allEntries.slice(safePage * RINGS_PER_PAGE, (safePage + 1) * RINGS_PER_PAGE);
  const currentEntry = picked ? allEntries.find((e) => e.group.key === picked) ?? null : null;

  return (
    <div className="quota-dials">
      <div
        className={`quota-dials__grid${allEntries.length <= 3 ? " is-three" : ""}`}
        role="list"
      >
        {slice.map(({ group, isPrimary }) => {
          const { tone } = dialValue(group, t);
          const on = group.key === picked;
          return (
            <button
              key={group.key}
              type="button"
              role="listitem"
              className={`quota-dial${isPrimary ? " is-primary" : ""}${on ? " is-on" : ""} is-${tone}`}
              aria-pressed={on}
              title={dialTitle(group, isPrimary ? primary : null, t, agentLabel)}
              onClick={() => setPicked(on ? null : group.key)}
            >
              <ProviderRing group={group} />
            </button>
          );
        })}
      </div>

      <QuotaPager page={safePage} totalPages={totalPages} onChange={setPage} />

      {currentEntry && (
        <div className="quota-dials__detail">
          <div className="quota-dials__detail-head">
            <span>{dialLabel(currentEntry.group, currentEntry.isPrimary ? primary : null, t, agentLabel)}</span>
          </div>
          <GroupRows group={currentEntry.group} tight={tightestWindow(currentEntry.group)} />
        </div>
      )}
    </div>
  );
}

function groupTitle(group: UsageGroup): string | undefined {
  const lines = group.windows
    .map((w: UsageWindow) => {
      const bal = windowBalance(w);
      const when = resetHint(w);
      return [w.label, w.percentage != null ? formatPct(w.percentage) : bal, when].filter(Boolean).join(" · ");
    })
    .filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export const QuotaSection = memo(function QuotaSection({
  usage,
  agentId,
  modelId,
  onRefresh,
  refreshing = false,
}: QuotaSectionProps) {
  const t = useT();
  const view = buildQuotaView({ windows: usage.windows, agentLabel: usage.agentLabel, agentId, modelId });
  const empty = !view.primary && view.others.length === 0;
  // 懒启动配套（2026-11-06）：引擎停着时配额行来自上次快照——标注出来，
  // 别让静止的数字冒充实时额度。两种标注共用落点：引擎停着（快照）与
  // 取数失败回退旧快照（2026-11-13 全量审计批——断网/引擎崩时 fetchedAt
  // 不再被刷新，按旧时间戳如实标注）。
  const hasEngineRows = usage.windows.some((w) => w.id.startsWith("engine:"));
  const engineNoteWhen = usage.engineQuotaFetchedAt
    ? new Date(usage.engineQuotaFetchedAt).toLocaleString()
    : null;
  const engineOfflineNote =
    hasEngineRows && engineNoteWhen
      ? !usage.engineOnline
        ? t("rail.quotaEngineOffline", { when: engineNoteWhen })
        : usage.engineQuotaStale
          ? t("rail.quotaEngineStale", { when: engineNoteWhen })
          : null
      : null;
  const refreshTitle = [
    t("rail.quotaRefresh"),
    [usage.note, usage.refreshedAt, engineOfflineNote].filter((part, i, all): part is string => Boolean(part) && all.indexOf(part) === i).join(" · "),
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <section className="rail-sec" id="context-usage" aria-label={t("rail.quota")}>
      <div className="rail-sh">
        <span>{t("rail.quota")}</span>
        <span className="rail-act">
          <button
            type="button"
            className={`rail-ib${refreshing ? " is-spinning" : ""}`}
            title={refreshTitle}
            aria-label={t("rail.quotaRefresh")}
            aria-busy={refreshing || undefined}
            onClick={onRefresh}
          >
            <RefreshCw size={12} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="rail-ib"
            title={t("rail.quotaMore")}
            aria-label={t("rail.quotaMore")}
            onClick={openModelSettings}
          >
            <MoreHorizontal size={13} strokeWidth={1.5} />
          </button>
        </span>
      </div>
      {engineOfflineNote && <p className="rail-empty">{engineOfflineNote}</p>}
      {!empty && (
        <QuotaBody
          primary={view.primary}
          groups={view.others}
          agentLabel={usage.agentLabel}
        />
      )}
      {empty && <p className="rail-empty">{t("rail.quotaEmpty")}</p>}
    </section>
  );
});
