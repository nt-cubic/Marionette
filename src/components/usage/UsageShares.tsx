/**
 * UsageShares - the first-screen "which models used the most" band.
 *
 * One large donut with a model legend, matching canvas boards E/Q (WP9). The
 * ring is the only chart whose entry animation is not a transform (the SVG
 * arcs draw themselves with stroke-dasharray); the soft theme floats the ring
 * with a drop-shadow class. Agent-level breakdown stays in UsageAgents behind
 * the expandable layer.
 */
import type { CSSProperties } from "react";
import { useT } from "../../lib/i18n";
import { agentDisplayName } from "../../lib/agentInk";
import type { UsageInsights } from "../../lib/usageInsights";
import { SectionHead, fmtPct, fmtTokens } from "./primitives";

const TOP_MODELS = 4;
/** Circumference is normalised to 100 with pathLength, so shares are percents. */
const COLORS = [
  "var(--text-strong)",
  "var(--lane2, var(--text-muted))",
  "color-mix(in srgb, var(--lane2, var(--text-muted)) 55%, var(--lane, var(--border)))",
  "var(--accent)",
  "var(--border-strong)",
];

type Slice = {
  key: string;
  label: string;
  sub?: string;
  total: number;
  share: number;
  color: string;
};

type ModelRow = {
  key: string;
  label: string;
  sub: string;
  total: number;
};

function modelRows(ins: UsageInsights): ModelRow[] {
  return ins.agents
    .flatMap((agent) =>
      agent.models.map((model) => ({
        key: `${agent.agentId}\u0000${model.modelId}`,
        label: model.modelId,
        sub: agentDisplayName(agent.agentId),
        total: model.total,
      })),
    )
    .sort((a, b) => b.total - a.total);
}

export function UsageShares({ ins }: { ins: UsageInsights }) {
  const t = useT();
  const total = ins.totals.total;
  const all = modelRows(ins);
  const top = all.slice(0, TOP_MODELS);
  const restTotal = all.slice(TOP_MODELS).reduce((sum, row) => sum + row.total, 0);

  const slices: Slice[] = top.map((row, i) => ({
    ...row,
    share: total > 0 ? row.total / total : 0,
    color: COLORS[i] ?? COLORS[COLORS.length - 1]!,
  }));
  if (restTotal > 0 && total > 0) {
    slices.push({
      key: "__other",
      label: t("usageV2.models.other"),
      total: restTotal,
      share: restTotal / total,
      color: COLORS[TOP_MODELS] ?? COLORS[COLORS.length - 1]!,
    });
  }

  let offset = 0;

  return (
    <section className="uv2-sec uv2-models">
      <SectionHead title={t("usageV2.models.title")} meta={t("usageV2.models.meta")} />
      {slices.length === 0 || total <= 0 ? (
        <p className="uv2-models__none">{t("usageV2.models.empty")}</p>
      ) : (
        <div className="uv2-models__body">
          <span className="uv2-ring">
            <svg
              viewBox="0 0 140 140"
              width="150"
              height="150"
              role="img"
              aria-label={t("usageV2.models.aria", { n: slices.length })}
            >
              <circle cx="70" cy="70" r="52" fill="none" stroke="var(--sunk, var(--panel-muted))" strokeWidth="16" />
              {slices.map((slice, i) => {
                const start = offset;
                const len = slice.share * 100;
                offset += len;
                return (
                  <circle
                    key={slice.key}
                    className="uv2-ring__arc"
                    cx="70"
                    cy="70"
                    r="52"
                    fill="none"
                    pathLength={100}
                    stroke={slice.color}
                    strokeWidth="16"
                    strokeDasharray={`${len} 100`}
                    strokeDashoffset={-start}
                    transform="rotate(-90 70 70)"
                    style={{ "--len": `${len}`, "--d": `${i * 80}ms` } as CSSProperties}
                  />
                );
              })}
              <text x="70" y="68" textAnchor="middle" fontSize="17" fontWeight="600" fill="var(--text-strong)">
                {fmtTokens(total)}
              </text>
              <text x="70" y="86" textAnchor="middle" fontSize="10.5" fill="var(--text-faint)">
                token
              </text>
            </svg>
          </span>
          <div className="uv2-models__legend">
            {slices.map((slice, i) => (
              <div
                className="uv2-models__row"
                key={slice.key}
                style={{ "--i": i } as CSSProperties}
                title={slice.sub ? `${slice.label} \u00b7 ${slice.sub}` : slice.label}
              >
                <i className="uv2-models__dot" style={{ background: slice.color }} aria-hidden="true" />
                <span className="uv2-models__name">
                  <b>{slice.label}</b>
                  {slice.sub && <em>{slice.sub}</em>}
                </span>
                <span className="num">{fmtTokens(slice.total)}</span>
                <span className="num uv2-models__pct">{fmtPct(slice.share, 0)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
