import { MoreHorizontal, RefreshCw } from "lucide-react";
import { useSoftStyle } from "./soft/softIcons";
import { memo, useState } from "react";
import { useT } from "../lib/i18n";
import { openModelSettings } from "../lib/modelSettings";
import {
  buildQuotaView,
  compactReset,
  formatPct,
  groupBalance,
  isExhausted,
  pctLevel,
  periodHours,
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

type QuotaSectionProps = {
  usage: UsageSnapshot;
  agentId?: string;
  /** Model the current conversation runs on — decides who is billed this turn. */
  modelId?: string | null;
  onRefresh: () => void;
  /** A refresh round is in flight (native probe / engine live query). */
  refreshing?: boolean;
};

/** One window: period · bar · used % · when it resets (today = time only). */
function MeterRow({ window: w, source, tight, label }: { window: UsageWindow; source: string; tight: boolean; label?: string }) {
  const t = useT();
  const pct = w.percentage as number;
  const level = tight ? pctLevel(pct) : "ok";
  const full = resetHint(w);
  const reset = compactReset(full);
  return (
    <div className={`quota-wr${tight ? " is-tight" : ""} is-${level}`} title={w.detail ?? undefined}>
      <span>{periodLabel(label ?? usagePeriod(w, source))}</span>
      <i>
        <span style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </i>
      <em>{formatPct(pct)}</em>
      <small className="quota-wr__reset" title={full ? t("rail.resetAt", { when: full }) : undefined}>
        {reset ?? ""}
      </small>
    </div>
  );
}

/** A balance-only window (e.g. DeepSeek ¥28.30): label · money. */
function BalanceRow({ window: w, source, label }: { window: UsageWindow; source: string; label?: string }) {
  const money = windowBalance(w);
  if (!money) return null;
  return (
    <div className="quota-wr quota-wr--balance" title={w.detail ?? undefined}>
      <span>{periodLabel(label ?? usagePeriod(w, source))}</span>
      <em>{money}</em>
    </div>
  );
}

function GroupRows({ group, tight }: { group: UsageGroup; tight: UsageWindow | null }) {
  const t = useT();
  const sections = quotaDisplaySections(group.windows);
  const hasFamilies = sections.some((section) => section.heading !== null);
  return (
    <>
      {hasFamilies && (
        <div className="quota-windows__legend" aria-hidden="true">
          <span />
          <span>{t("rail.quotaUsed")}</span>
          <span>{t("rail.quotaReset")}</span>
        </div>
      )}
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

/** Dials shown before "Show more" (two rows of three). */
const DIAL_PREVIEW = 6;
const DIAL_WARN_PCT = 80;

type DialTone = "ok" | "warn" | "hot";

/** ≥80% is nearly full; exhausted is full. The ring and its caption share the tone. */
function dialTone(group: UsageGroup): DialTone {
  if (group.peak == null) return "ok";
  if (isExhausted(group.peak)) return "hot";
  return group.peak >= DIAL_WARN_PCT ? "warn" : "ok";
}

/** ¥16.73 → ¥16.7: the ring centre only has room for four glyphs. */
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
  const tone = dialTone(group);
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
  return [note, groupTitle(group)].filter(Boolean).join("\n") || undefined;
}

/** Outer ring = shortest window; inner ring = the second window, only when it exists. */
function Dial({ group }: { group: UsageGroup }) {
  const t = useT();
  const bars = group.windows
    .filter((w) => w.percentage != null)
    .map((w) => ({ w, h: periodHours(usagePeriod(w, group.name)) ?? 9999 }))
    .sort((x, y) => x.h - y.h)
    .slice(0, 2);
  const { text, tone } = dialValue(group, t);
  const c = 28;
  return (
    <span className="quota-dial__ring rg">
      <svg className="quota-dial__svg" width={56} height={56} viewBox="0 0 56 56" aria-hidden="true">
        {bars.length === 0 ? (
          <circle className="quota-dial__track is-balance" cx={c} cy={c} r={24} />
        ) : (
          <>
            <circle className="quota-dial__track" cx={c} cy={c} r={24} />
            {bars.length > 1 && <circle className="quota-dial__track is-inner" cx={c} cy={c} r={18} />}
            {bars.map(({ w }, i) => {
              const r = i === 0 ? 24 : 18;
              const len = 2 * Math.PI * r;
              const pct = Math.min(100, Math.max(0, w.percentage as number));
              return (
                <circle
                  key={w.id}
                  className={`quota-dial__arc is-${tone}${i === 1 ? " is-inner" : ""}`}
                  cx={c}
                  cy={c}
                  r={r}
                  strokeDasharray={`${((pct / 100) * len).toFixed(2)} ${len.toFixed(2)}`}
                  transform={`rotate(-90 ${c} ${c})`}
                />
              );
            })}
          </>
        )}
      </svg>
      <b className={`quota-dial__value${text.length > 4 ? " is-long" : ""}`}>{text}</b>
    </span>
  );
}

/** Soft cell: a reset inside the next 24h reads as a countdown, "1:42". */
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

function DialStatus({
  group,
  primary,
  tight,
}: {
  group: UsageGroup;
  primary: QuotaPrimary | null;
  tight: UsageWindow | null;
}) {
  const t = useT();
  const soft = useSoftStyle();
  const tone = dialTone(group);
  // Soft: the ring colour already says "nearly full" / "full"; the cell only
  // carries the billing source's reset time.
  if (soft) {
    if (!primary) return null;
    const hint = resetHint(tight);
    const left = softCountdown(hint);
    if (left) return <span className="quota-dial__reset">{t("rail.resetIn", { when: left })}</span>;
    const when = compactReset(hint);
    return when ? <span className="quota-dial__reset">{t("rail.resetAt", { when })}</span> : null;
  }
  if (tone === "hot") {
    const when = compactReset(resetHint(tight));
    return when ? <span className="quota-dial__reset is-full">{t("rail.quotaRecover", { when })}</span> : null;
  }
  if (tone === "warn") {
    return <span className="quota-dial__reset is-warn">{t("rail.quotaNearlyFull")}</span>;
  }
  if (!primary) return null;
  const when = compactReset(resetHint(tight));
  return when ? <span className="quota-dial__reset">{t("rail.resetAt", { when })}</span> : null;
}

/**
 * One three-up grid: the current billing source is the first, raised cell; every
 * other source follows. Picking a cell lays its complete windows out under the grid.
 */
function QuotaGrid({
  primary,
  groups,
  agentLabel,
}: {
  primary: QuotaPrimary | null;
  groups: UsageGroup[];
  agentLabel: string;
}) {
  const t = useT();
  const soft = useSoftStyle();
  const [picked, setPicked] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const preview = primary ? DIAL_PREVIEW - 1 : DIAL_PREVIEW;
  // Nearly-used sources float to the front; exhausted ones sink to the back and stay folded
  // (nothing left to spend, so they only show on "Show more"). Stable within a level.
  // Fold on "exhausted", not on the red band: 92% used still has credit left, and a source
  // that vanishes the moment it turns red is exactly the warning the user came to see.
  const rank = (g: UsageGroup) => (g.peak == null ? 1 : isExhausted(g.peak) ? 0 : pctLevel(g.peak) === "warn" ? 2 : 1);
  // Soft (canvas): sources keep their own order and an exhausted one stays in
  // place with its recovery date while the grid has room; only overflow folds.
  const ordered = soft
    ? groups
    : groups.map((g, i) => ({ g, i })).sort((a, b) => rank(b.g) - rank(a.g) || a.i - b.i).map((x) => x.g);
  const usable = soft ? ordered : ordered.filter((g) => rank(g) > 0);
  const shown = expanded ? ordered : usable.slice(0, preview);
  const hidden = ordered.length - shown.length;
  const all = [...(primary ? [primary.group] : []), ...groups];
  const current = picked ? all.find((g) => g.key === picked) ?? null : null;
  const currentPrimary = current && primary?.group === current ? primary : null;

  const cell = (group: UsageGroup, isPrimary: boolean) => {
    const tight = tightestWindow(group);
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
        <Dial group={group} />
        <span className="quota-dial__name">
          {soft ? group.name : dialLabel(group, isPrimary ? primary : null, t, agentLabel)}
        </span>
        <DialStatus group={group} primary={isPrimary ? primary : null} tight={tight} />
      </button>
    );
  };

  return (
    <div className="quota-dials">
      <div className="quota-dials__grid" role="list">
        {primary && cell(primary.group, true)}
        {shown.map((group) => cell(group, false))}
      </div>
      {!expanded && hidden > 0 && (
        <div className="shelf-clip shelf-clip--lend">
          <button className="shelf-clip__more" type="button" onClick={() => setExpanded(true)}>
            {t("rail.showMore")}
            <span className="shelf-clip__count">{hidden}</span>
          </button>
        </div>
      )}
      {expanded && (usable.length < groups.length || groups.length > preview) && (
        <div className="shelf-clip shelf-clip--lend shelf-clip--expanded">
          <button className="shelf-clip__more" type="button" onClick={() => setExpanded(false)}>
            {t("rail.showLess")}
          </button>
        </div>
      )}
      {current && (
        <div className="quota-dials__detail">
          <div className="quota-dials__detail-head">
            <span>{dialLabel(current, currentPrimary, t, agentLabel)}</span>
          </div>
          <GroupRows group={current} tight={tightestWindow(current)} />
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
      {!empty && <QuotaGrid primary={view.primary} groups={view.others} agentLabel={usage.agentLabel} />}
      {empty && <p className="rail-empty">{t("rail.quotaEmpty")}</p>}
    </section>
  );
});
