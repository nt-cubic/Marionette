/**
 * UsageDailyHeatmap - the GitHub-style activity calendar on the one-screen
 * Token page (WP9). Seven rows of 13px cells, columns are weeks. Data comes
 * from aggregateInsights via `ins.daily`; the component never reads the ledger.
 */
import { useState, type CSSProperties } from "react";
import { useT } from "../../lib/i18n";
import type { DayPoint, UsageInsights } from "../../lib/usageInsights";
import { SectionHead, Seg, fmtTokens } from "./primitives";

type Mode = "tokens" | "turns";

type Cell = { key: string; day?: DayPoint; index: number };

function ramp(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, 1 + Math.floor(Math.sqrt(value / max) * 4));
}

export function UsageDailyHeatmap({ ins }: { ins: UsageInsights }) {
  const t = useT();
  const [mode, setMode] = useState<Mode>("tokens");
  const days = ins.daily;
  const valueOf = (day: DayPoint) => (mode === "tokens" ? day.total : day.turns);
  const max = Math.max(0, ...days.map(valueOf));
  const lead = days.length > 0 ? (days[0]!.weekday + 6) % 7 : 0;
  const weeks = Math.max(1, Math.ceil((lead + days.length) / 7));
  const cells: Cell[] = [];
  for (let i = 0; i < lead; i += 1) cells.push({ key: `lead-${i}`, index: i });
  days.forEach((day, i) => cells.push({ key: day.key, day, index: lead + i }));
  while (cells.length < weeks * 7) cells.push({ key: `pad-${cells.length}`, index: cells.length });
  const active = days.filter((day) => valueOf(day) > 0).length;

  return (
    <section className="uv2-sec uv2-heat">
      <SectionHead
        title={t("usageV2.heat.title")}
        meta={t("usageV2.heat.meta", { days: days.length, count: active })}
        right={
          <Seg<Mode>
            label={t("usageV2.heat.mode")}
            value={mode}
            options={[
              { value: "tokens", label: t("usageV2.heat.tokens") },
              { value: "turns", label: t("usageV2.heat.turns") },
            ]}
            onChange={setMode}
          />
        }
      />
      {max <= 0 ? (
        <p className="uv2-heat__empty">{t("usageV2.heat.empty")}</p>
      ) : (
        <div
          className="uv2-heat__grid"
          role="img"
          aria-label={t("usageV2.heat.aria", { weeks })}
          style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}
        >
          {cells.map((cell) => {
            const row = cell.index % 7;
            const col = Math.floor(cell.index / 7);
            const value = cell.day ? valueOf(cell.day) : 0;
            const level = cell.day ? ramp(value, max) : 0;
            const delay = Math.min((row + col) * 6, 300);
            const valueText = mode === "tokens" ? `${fmtTokens(value)} token` : `${value}`;
            return (
              <i
                key={cell.key}
                className={`uv2-heat__cell${level > 0 ? ` s${level}` : ""}${cell.day ? "" : " is-empty"}`}
                style={{ "--d": `${delay}ms` } as CSSProperties}
                title={cell.day ? t("usageV2.heat.cell", { date: cell.day.label, value: valueText }) : undefined}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
