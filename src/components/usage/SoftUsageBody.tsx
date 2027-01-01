import { useMemo, useState, type ReactElement } from "react";
import { aggregateInsights } from "../../lib/usageInsights";
import { dayKeyOf, useUsageLedger } from "../../lib/usageLedger";
import { getLocale, t as tr, useT } from "../../lib/i18n";

type SoftRange = 7 | 30 | 90 | 180;

function rangeOptions(): readonly { value: SoftRange; label: string }[] {
  return [
    { value: 7, label: tr("usoft.range7") },
    { value: 30, label: tr("usoft.range30") },
    { value: 90, label: tr("usoft.range90") },
    { value: 180, label: tr("usoft.rangeAll") },
  ];
}

function providerOf(model: string): string {
  const zhipu = tr("usoft.providerZhipu");
  const table: Record<string, string> = {
  "GLM-5.4": zhipu,
  "GLM-5.3": zhipu,
  "DeepSeek V4.1 Flash": "Ollama",
  "opus-5.5": tr("bridge.claudeSubscription"),
  "qwen4-max": "Alibaba",
  "gemini-3-pro": "Google",
  "mistral-large": "Mistral",
  "llama4-scout": "Meta",
  };
  return table[model] ?? "";
}

const LANE_COLORS = [
  "var(--text-strong)",
  "var(--lane2)",
  "color-mix(in srgb, var(--lane2) 55%, var(--lane))",
  "var(--accent)",
  "var(--lane)",
];

function cn(n: number): string {
  if (getLocale() !== "zh-CN") {
    if (n >= 1e9) return `${Math.round((n / 1e9) * 100) / 100}B`;
    if (n >= 1e6) return `${Math.round((n / 1e6) * 10) / 10}M`;
    if (n >= 1e3) return `${Math.round(n / 1e3).toLocaleString("en-US")}K`;
    return Math.round(n).toLocaleString("en-US");
  }
  if (n >= 1e8) {
    const v = Math.round((n / 1e8) * 100) / 100;
    return tr("usage.hundredMillion", { amount: v });
  }
  if (n >= 1e4) return tr("usage.tenThousand", { amount: Math.round(n / 1e4).toLocaleString("en-US") });
  return Math.round(n).toLocaleString("en-US");
}

function pct(ratio: number | null): string {
  return ratio == null ? "—" : `${Math.round(ratio * 100)}%`;
}

function atOffset(now: Date, offset: number): Date {
  const date = new Date(now);
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - offset);
  return date;
}

function levelOf(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, 1 + Math.floor(Math.pow(value / max, 1 / 3) * 3.999));
}

const levelBg = [
  "var(--sunk)",
  "color-mix(in srgb, var(--lane2) 27%, var(--sunk))",
  "color-mix(in srgb, var(--lane2) 44%, var(--sunk))",
  "color-mix(in srgb, var(--lane2) 61%, var(--sunk))",
  "color-mix(in srgb, var(--lane2) 78%, var(--sunk))",
];

type DayBar = { label: string; total: number; segments: number[] };

export function SoftUsageBody() {
  const t = useT();
  const ranges = rangeOptions();
  const ledger = useUsageLedger();
  const [range, setRange] = useState<SoftRange>(30);

  const ins = useMemo(() => aggregateInsights(ledger, { range }), [ledger, range]);

  const view = useMemo(() => {
    const now = new Date();
    const days: { label: string; date: Date; total: number; models: Map<string, number> }[] = [];
    let input = 0;
    let output = 0;
    let cached = 0;
    let cacheCreation = 0;
    const modelMap = new Map<string, number>();
    let peak = { total: -1, label: "" };
    for (let i = range - 1; i >= 0; i -= 1) {
      const date = atOffset(now, i);
      const key = dayKeyOf(date);
      const day = ledger.days[key];
      const models = new Map<string, number>();
      let total = 0;
      if (day) {
        input += day.input;
        output += day.output;
        cached += day.cached;
        cacheCreation += day.cacheCreation;
        total = day.input + day.output + day.cached + day.cacheCreation;
        for (const [id, m] of Object.entries(day.models)) {
          const value = m.input + m.output + m.cached + m.cacheCreation;
          if (value <= 0) continue;
          models.set(id, value);
          modelMap.set(id, (modelMap.get(id) ?? 0) + value);
        }
      }
      const label = `${date.getMonth() + 1}/${String(date.getDate()).padStart(2, "0")}`;
      days.push({ label, date, total, models });
      if (total > peak.total) peak = { total, label };
    }
    const total = input + output + cached + cacheCreation;
    const hit = input + cached + cacheCreation > 0 ? cached / (input + cached + cacheCreation) : null;
    const models = [...modelMap.entries()]
      .map(([id, value]) => ({ id, total: value }))
      .sort((a, b) => b.total - a.total);
    return { days, total, hit, models, peak: peak.total > 0 ? peak : null };
  }, [ledger, range]);

  const year = useMemo(() => {
    const now = new Date();
    const points: { key: string; weekday: number; total: number }[] = [];
    for (let i = 364; i >= 0; i -= 1) {
      const date = atOffset(now, i);
      const key = dayKeyOf(date);
      const day = ledger.days[key];
      const total = day ? day.input + day.output + day.cached + day.cacheCreation : 0;
      points.push({ key, weekday: date.getDay(), total });
    }
    return points;
  }, [ledger]);

  const heat = useMemo(() => {
    const activeCount = year.filter((p) => p.total > 0).length;
    const max = Math.max(0, ...year.map((p) => p.total));
    const cells: { key: string; level: number }[] = year.map((point) => ({
      key: point.key,
      level: levelOf(point.total, max),
    }));
    const totalCells = 53 * 7;
    for (let i = cells.length; i < totalCells; i += 1) cells.push({ key: `pad-${i}`, level: -1 });
    return { activeCount, cells };
  }, [year]);

  const streak = useMemo(() => {
    let current = 0;
    for (let i = year.length - 1; i >= 0; i -= 1) {
      if (year[i]!.total > 0) current += 1;
      else break;
    }
    let longest = 0;
    let run = 0;
    for (const point of year) {
      if (point.total > 0) {
        run += 1;
        if (run > longest) longest = run;
      } else run = 0;
    }
    return { current, longest };
  }, [year]);

  const topModels = view.models.slice(0, 4);
  const rest = view.models.slice(4);
  const restTotal = rest.reduce((sum, row) => sum + row.total, 0);
  const topIds = topModels.map((row) => row.id);

  const bars: DayBar[] = view.days.map((day) => {
    const segments = topIds.map((id) => day.models.get(id) ?? 0);
    const topSum = segments.reduce((sum, n) => sum + n, 0);
    segments.push(Math.max(0, day.total - topSum));
    return { label: day.label, total: day.total, segments };
  });

  const chartMax = Math.max(1, ...bars.map((bar) => bar.total));
  const n = Math.max(1, bars.length);
  const gap = 8;
  const width = 820;
  const height = 120;
  const baseY = 103;
  const colW = (width - gap * (n - 1)) / n;
  const chartTop = 1;
  const labelIndex = (k: number): number => Math.floor((k * (n - 1)) / 4);
  const labelSet = new Set([0, 1, 2, 3, 4].map(labelIndex));

  const donutSlices = [
    ...topModels.map((row, i) => ({ key: row.id, total: row.total, color: LANE_COLORS[i]! })),
    ...(restTotal > 0 ? [{ key: "__other", total: restTotal, color: LANE_COLORS[4]! }] : []),
  ];
  let offsetAcc = 0;

  return (
    <div className="usoft">
      <div className="usoft-top">
        <h1>{t("usoft.title")}</h1>
        <span className="usoft-seg" role="group" aria-label={t("usoft.rangeAria")}>
          {ranges.map((r) => (
            <button
              key={r.value}
              type="button"
              className={range === r.value ? "is-on" : undefined}
              aria-pressed={range === r.value}
              onClick={() => setRange(r.value)}
            >
              {r.label}
            </button>
          ))}
        </span>
        <span className="usoft-chip">
          {t("usoft.allAgents")}
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
            <path d="M4 6l4 4 4-4" />
          </svg>
        </span>
        <button type="button" className="usoft-more" aria-label={t("usoft.more")}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
            <circle cx="3.5" cy="8" r="1" />
            <circle cx="8" cy="8" r="1" />
            <circle cx="12.5" cy="8" r="1" />
          </svg>
        </button>
      </div>

      <div className="usoft-kpis">
        <div className="usoft-kpi">
          <span className="usoft-big">{cn(view.total)}</span>
          <span className="usoft-cap">Token</span>
        </div>
        <div className="usoft-kpi">
          <span className="usoft-big">{ins.usd.value == null ? "—" : `$${ins.usd.value.toFixed(2)}`}</span>
          <span className="usoft-cap">{t("usoft.capCost")}</span>
        </div>
        <div className="usoft-kpi">
          <span className="usoft-big">{pct(view.hit)}</span>
          <span className="usoft-cap">{t("usoft.capCache")}</span>
        </div>
        <div className="usoft-kpi">
          <span className="usoft-big">{view.peak ? cn(view.peak.total) : "—"}</span>
          <span className="usoft-cap">{`${t("usoft.capPeak")}${view.peak ? ` · ${view.peak.label}` : ""}`}</span>
        </div>
        <div className="usoft-kpi">
          <span className="usoft-big">{t("usoft.days", { n: streak.current })}</span>
          <span className="usoft-cap">{t("usoft.capStreak", { n: streak.longest })}</span>
        </div>
      </div>

      <div className="usoft-sections">
        <section className="usoft-sec">
          <div className="usoft-sechead">
            <b>{t("usoft.activity")}</b>
            <span className="usoft-headright">
              <span className="usoft-meta">{t("usoft.activityMeta", { n: heat.activeCount })}</span>
              <span className="usoft-seg">
                <button type="button" className="is-on">Token</button>
                <button type="button">{t("usoft.turns")}</button>
              </span>
            </span>
          </div>
          <div className="usoft-hm">
            <div className="usoft-hm-grid">{heat.cells.map((cell) => (
              <i key={cell.key} style={cell.level < 0 ? { opacity: 0 } : { background: levelBg[cell.level] }} />
            ))}</div>
            <div className="usoft-hm-months">
              {Array.from({ length: 12 }, (_, m) => new Date(2000, m, 1).toLocaleString(getLocale(), { month: "short" })).map((label, i) => (
                <span key={label} style={{ left: `${(i / 12) * 100}%` }}>{label}</span>
              ))}
            </div>
          </div>
        </section>

        <section className="usoft-sec">
          <div className="usoft-sechead">
            <b>{t("usoft.dailyTokens")}</b>
            <span className="usoft-headright">
              <span className="usoft-legend">
                {topModels.map((row, i) => (
                  <span key={row.id}><i className="usoft-usw" style={{ background: LANE_COLORS[i] }} />{row.id}</span>
                ))}
              </span>
              <span className="usoft-seg">
                <button type="button" className="is-on">{t("usoft.byModel")}</button>
                <button type="button">{t("usoft.byAgent")}</button>
              </span>
            </span>
          </div>
          <svg className="usoft-chart" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label={t("usoft.chartAria")}>
            <line x1={0} x2={width} y1={52} y2={52} stroke="var(--line)" strokeDasharray="2 3" />
            {bars.map((bar, i) => {
              const x = i * (colW + gap);
              if (bar.total <= 0) {
                return <rect key={i} x={x} y={baseY} width={colW} height={1} fill="var(--line)" />;
              }
              const totalH = (Math.sqrt(bar.total / chartMax)) * (baseY - chartTop);
              let y = baseY;
              const rects: ReactElement[] = [];
              bar.segments.forEach((value, si) => {
                if (value <= 0) return;
                const h = (value / bar.total) * totalH;
                y -= h;
                rects.push(<rect key={si} x={x} y={y} width={colW} height={h} fill={LANE_COLORS[si]} />);
              });
              return <g key={i}>{rects}</g>;
            })}
            {bars.map((bar, i) => {
              if (!labelSet.has(i)) return null;
              return <text key={i} x={i * (colW + gap) + colW / 2} y={116} textAnchor="middle" fontSize={9.5} fill="var(--text-faint)">{bar.label}</text>;
            })}
          </svg>
        </section>

        <section className="usoft-sec">
          <div className="usoft-sechead">
            <b>{t("usoft.modelUsage")}</b>
            <span className="usoft-headright">
              <span className="usoft-seg">
                <button type="button" className="is-on">Token</button>
                <button type="button">{t("usoft.cost")}</button>
              </span>
            </span>
          </div>
          <div className="usoft-models">
            <span className="usoft-ring">
              <svg width={196} height={196} viewBox="0 0 140 140" role="img" aria-label={t("usoft.donutAria")}>
                <circle cx="70" cy="70" r="52" fill="none" stroke="var(--sunk)" strokeWidth={16} />
                {donutSlices.map((slice) => {
                  const share = view.total > 0 ? slice.total / view.total : 0;
                  const len = share * 100;
                  const start = offsetAcc;
                  offsetAcc += len;
                  return (
                    <circle
                      key={slice.key}
                      cx="70"
                      cy="70"
                      r="52"
                      fill="none"
                      pathLength={100}
                      stroke={slice.color}
                      strokeWidth={16}
                      strokeDasharray={`${len} 100`}
                      strokeDashoffset={-start}
                      transform="rotate(-90 70 70)"
                    />
                  );
                })}
                <text x="70" y="68" textAnchor="middle" fontSize="17" fontWeight="600" fill="var(--text-strong)">{cn(view.total)}</text>
                <text x="70" y="86" textAnchor="middle" fontSize="10.5" fill="var(--text-faint)">token</text>
              </svg>
            </span>
            <div className="usoft-mlist">
              {topModels.map((row, i) => (
                <div className="usoft-mrow" key={row.id}>
                  <i className="usoft-dot" style={{ background: LANE_COLORS[i] }} />
                  <span className="usoft-mname">{row.id}</span>
                  <span className="usoft-msub">{providerOf(row.id)}</span>
                  <span className="usoft-mval">{cn(row.total)}</span>
                  <span className="usoft-mpct">{`${view.total > 0 ? Math.round((row.total / view.total) * 100) : 0}%`}</span>
                </div>
              ))}
              {restTotal > 0 && (
                <div className="usoft-mrow">
                  <i className="usoft-dot" style={{ background: LANE_COLORS[4] }} />
                  <span className="usoft-mname">{t("usoft.others", { n: rest.length })}</span>
                  <span className="usoft-msub" />
                  <span className="usoft-mval">{cn(restTotal)}</span>
                  <span className="usoft-mpct">{`${view.total > 0 ? Math.round((restTotal / view.total) * 100) : 0}%`}</span>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
