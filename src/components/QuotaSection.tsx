import { MoreHorizontal, RefreshCw } from "lucide-react";
import { memo, useState } from "react";
import { agentInkStyle } from "../lib/agentInk";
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

function PrimaryBlock({
  primary,
  agentId,
  agentLabel,
}: {
  primary: QuotaPrimary;
  agentId?: string;
  agentLabel: string;
}) {
  const t = useT();
  const { group, own, unknown } = primary;
  const tight = tightestWindow(group);
  const hasBars = group.windows.some((w) => w.percentage != null);
  const balance = hasBars ? null : groupBalance(group);
  const name = own ? t("rail.ownSub", { agent: agentLabel }) : group.name;
  const note = unknown ? t("rail.quotaUnknown") : own ? null : t("rail.quotaVia", { agent: agentLabel });
  // Re-mounting on a new billing source replays the one-shot bar flash.
  const flashKey = `${agentId ?? ""}|${group.key}|${own ? "own" : "bridge"}`;

  return (
    <div key={flashKey} className="quota-cur" style={agentInkStyle(agentId)}>
      <div className="quota-cur__name">
        <span className="quota-cur__title">{name}</span>
        {note && <span className="quota-cur__note">{note}</span>}
      </div>
      {balance != null ? (
        <div className="quota-cur__balance">
          <span className="quota-cur__big">{balance}</span>
          <span className="quota-cur__note">{t("rail.balance")}</span>
        </div>
      ) : (
        <GroupRows group={group} tight={tight} />
      )}
    </div>
  );
}

/** Dials shown before "Show more" (two rows of three). */
const DIAL_PREVIEW = 6;

function otherValue(
  group: UsageGroup,
  t: ReturnType<typeof useT>,
): { text: string; level: "ok" | "warn" | "hot" } {
  if (group.peak != null) {
    const level = pctLevel(group.peak);
    return { text: isExhausted(group.peak) ? t("rail.full") : formatPct(group.peak), level };
  }
  const balance = groupBalance(group);
  return { text: balance ? t("rail.balanceOf", { balance }) : "", level: "ok" };
}

/** Concentric arcs, one per window: the shortest window outermost (Apple-activity style). */
function Dial({ group, tight }: { group: UsageGroup; tight: UsageWindow | null }) {
  const bars = group.windows
    .filter((w) => w.percentage != null)
    .map((w) => ({ w, h: periodHours(usagePeriod(w, group.name)) ?? 9999 }))
    .sort((x, y) => x.h - y.h)
    .slice(0, 3);
  const size = 52;
  const c = size / 2;
  return (
    <svg className="quota-dial__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {bars.map(({ w }, i) => {
        const r = 24 - i * 4.5;
        const len = 2 * Math.PI * r;
        const pct = Math.min(100, Math.max(0, w.percentage as number));
        const level = pctLevel(pct);
        return (
          <g key={w.id}>
            <circle className="quota-dial__track" cx={c} cy={c} r={r} />
            {pct > 0 && (
              <circle
                className={`quota-dial__arc is-${level}${w === tight ? " is-tight" : ""}`}
                cx={c}
                cy={c}
                r={r}
                strokeDasharray={`${((pct / 100) * len).toFixed(2)} ${len.toFixed(2)}`}
                transform={`rotate(-90 ${c} ${c})`}
              />
            )}
          </g>
        );
      })}
      {bars.length === 0 && <circle className="quota-dial__track is-balance" cx={c} cy={c} r={24} />}
    </svg>
  );
}

/**
 * Every other source as a dial in a three-up grid (no boxes): rings = its windows,
 * centre = the tightest %, or the balance; under it the name and the next reset.
 * Picking a dial lays its windows out as bars in one strip under the grid.
 */
function OtherDials({ groups, agentLabel }: { groups: UsageGroup[]; agentLabel: string }) {
  const t = useT();
  const [picked, setPicked] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const current = groups.find((g) => g.key === picked) ?? null;
  // Nearly-used sources float to the front; exhausted ones sink to the back and stay folded
  // (nothing left to spend, so they only show on "Show more"). Stable within a level.
  // Fold on "exhausted", not on the red band: 92% used still has credit left, and a source
  // that vanishes the moment it turns red is exactly the warning the user came to see.
  const rank = (g: UsageGroup) => (g.peak == null ? 1 : isExhausted(g.peak) ? 0 : pctLevel(g.peak) === "warn" ? 2 : 1);
  const ordered = groups.map((g, i) => ({ g, i })).sort((a, b) => rank(b.g) - rank(a.g) || a.i - b.i).map((x) => x.g);
  const usable = ordered.filter((g) => rank(g) > 0);
  const shown = expanded ? ordered : usable.slice(0, DIAL_PREVIEW);
  const hidden = ordered.length - shown.length;
  return (
    <div className="quota-dials">
      <div className="quota-dials__grid" role="list">
        {shown.map((group) => {
          const tight = tightestWindow(group);
          const value = otherValue(group, t);
          const balance = group.peak == null ? groupBalance(group) : null;
          const reset = compactReset(resetHint(tight));
          const label = group.key === "agent" ? t("rail.ownSub", { agent: agentLabel }) : group.name;
          const on = group.key === picked;
          return (
            <button
              key={group.key}
              type="button"
              role="listitem"
              className={`quota-dial${on ? " is-on" : ""} is-${value.level}`}
              aria-pressed={on}
              title={groupTitle(group)}
              onClick={() => setPicked(on ? null : group.key)}
            >
              <span className="quota-dial__ring">
                <Dial group={group} tight={tight} />
                <b className="quota-dial__value">
                  {balance != null
                    ? "¥"
                    : group.peak == null
                      ? "—"
                      : isExhausted(group.peak)
                        ? t("rail.full")
                        : `${Math.round(group.peak)}%`}
                </b>
              </span>
              <span className="quota-dial__name">{label}</span>
              <span className="quota-dial__reset">{balance ?? reset ?? " "}</span>
            </button>
          );
        })}
      </div>
      {!expanded && hidden > 0 && (
        <div className="shelf-clip shelf-clip--lend">
          <button className="shelf-clip__more" type="button" onClick={() => setExpanded(true)}>
            {t("rail.showMore")}
            <span className="shelf-clip__count">{hidden}</span>
          </button>
        </div>
      )}
      {expanded && (usable.length < groups.length || groups.length > DIAL_PREVIEW) && (
        <div className="shelf-clip shelf-clip--lend shelf-clip--expanded">
          <button className="shelf-clip__more" type="button" onClick={() => setExpanded(false)}>
            {t("rail.showLess")}
          </button>
        </div>
      )}
      {current && (
        <div className="quota-dials__detail">
          <div className="quota-dials__detail-head">
            <span>{current.key === "agent" ? t("rail.ownSub", { agent: agentLabel }) : current.name}</span>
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
      {view.primary && <PrimaryBlock primary={view.primary} agentId={agentId} agentLabel={usage.agentLabel} />}
      {view.others.length > 0 && <OtherDials groups={view.others} agentLabel={usage.agentLabel} />}
      {empty && <p className="rail-empty">{t("rail.quotaEmpty")}</p>}
    </section>
  );
});
