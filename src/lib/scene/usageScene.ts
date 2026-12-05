import type { AgentDayDetail, LedgerDay, LedgerModelUsage, UsageLedger } from "../usageLedger";

type ModelDef = { id: string; tokens: number; usd: number };

const MODEL_DEFS: ModelDef[] = [
  { id: "GLM-5.4", tokens: 103_000_000, usd: 84.0 },
  { id: "DeepSeek V4.1 Flash", tokens: 44_100_000, usd: 33.6 },
  { id: "GLM-5.3", tokens: 16_500_000, usd: 14.4 },
  { id: "opus-5.5", tokens: 14_700_000, usd: 12.6 },
  { id: "qwen4-max", tokens: 2_400_000, usd: 1.2 },
  { id: "gemini-3-pro", tokens: 1_500_000, usd: 1.0 },
  { id: "mistral-large", tokens: 900_000, usd: 0.6 },
  { id: "llama4-scout", tokens: 700_000, usd: 0.8 },
];

const WINDOW_TOTAL = MODEL_DEFS.reduce((sum, model) => sum + model.tokens, 0);
const WINDOW_USD = MODEL_DEFS.reduce((sum, model) => sum + model.usd, 0);

const pad = (n: number): string => String(n).padStart(2, "0");

function dayKeyOf(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function atOffset(now: Date, offset: number): Date {
  const date = new Date(now);
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - offset);
  return date;
}

function makeBuckets(total: number, outShare: number, cacheShare: number, writeShare: number) {
  const output = Math.round(total * outShare);
  const cached = Math.round(total * cacheShare);
  const cacheCreation = Math.round(total * writeShare);
  const input = Math.max(0, total - output - cached - cacheCreation);
  return { input, output, cached, cacheCreation };
}

function agentDetail(total: number, turns: number): AgentDayDetail {
  const buckets = makeBuckets(total, 0.06, 0.6674, 0.0326);
  return {
    input: buckets.input,
    output: buckets.output,
    cached: buckets.cached,
    cacheCreation: buckets.cacheCreation,
    reasoning: Math.round(buckets.output * 0.35),
    turns,
    wallMs: turns * 42_000,
    timing: { ttft: turns * 900, think: turns * 8_000, answer: turns * 20_000, tool: turns * 9_000, other: turns * 4_000 },
    ttftHist: new Array(16).fill(0),
    tpsHist: new Array(16).fill(0),
    ctxHist: new Array(10).fill(0),
    tools: {},
    cmds: {},
    skills: {},
    edits: { ops: 0, add: 0, del: 0 },
    est: { user: Math.round(buckets.input * 0.4), attach: Math.round(buckets.input * 0.1), toolIo: Math.round(buckets.input * 0.2) },
    gitEdits: { ops: 0, add: 0, del: 0 },
    compactions: 0,
    turnFails: 0,
    turnCancels: 0,
    reads: {},
    edited: {},
  };
}

function makeDay(total: number, offset: number, withModels: boolean): LedgerDay {
  const buckets = makeBuckets(total, 0.06, 0.6674, 0.0326);
  const turns = Math.max(1, Math.round(total / 180_000));
  const hours = new Array(24).fill(0);
  const base = 9 + ((offset * 7) % 9);
  for (let i = 0; i < turns; i += 1) hours[(base + (i % 8)) % 24] = (hours[(base + (i % 8)) % 24] ?? 0) + 1;
  const day: LedgerDay = {
    ...buckets,
    reasoning: Math.round(buckets.output * 0.35),
    turns,
    ms: turns * 42_000,
    agents: { zcode: { output: buckets.output, turns } },
    models: {},
    hours,
    sessionIds: offset < 30 ? ["scene-usage-greet", "scene-usage-readme"] : [],
  };
  if (!withModels) return day;
  const models: Record<string, LedgerModelUsage> = {};
  const dayShare = total / WINDOW_TOTAL;
  const dayUsd = WINDOW_USD * dayShare;
  for (const def of MODEL_DEFS) {
    const modelTotal = Math.round(def.tokens * dayShare);
    if (modelTotal <= 0) continue;
    const b = makeBuckets(modelTotal, 0.06, 0.6674, 0.0326);
    const repUsd = dayUsd * (def.usd / WINDOW_USD);
    models[def.id] = {
      ...b,
      turns: Math.max(1, Math.round(turns * (def.tokens / WINDOW_TOTAL))),
      agent: "zcode",
      rep: {
        input: b.input,
        output: b.output,
        cached: b.cached,
        cacheCreation: b.cacheCreation,
        turns: Math.max(1, Math.round(turns * (def.tokens / WINDOW_TOTAL))),
      },
      repUsd,
    };
  }
  day.models = models;
  day.detail = { zcode: agentDetail(total, turns) };
  return day;
}

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export function buildUsageSceneLedger(now: Date = new Date()): string {
  const days: Record<string, LedgerDay> = {};

  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const peakDate = new Date(today.getFullYear(), 10, 30, 12, 0, 0, 0);
  const rawPeakOffset = Math.round((today.getTime() - peakDate.getTime()) / 86_400_000);
  const peakOffset = Math.min(29, Math.max(0, rawPeakOffset));
  const peakTotal = 92_400_000;
  const remaining = WINDOW_TOTAL - peakTotal;

  const shape: { offset: number; weight: number }[] = [
    { offset: 18, weight: 2.0 },
    { offset: 17, weight: 2.3 },
    { offset: 14, weight: 2.7 },
    { offset: 12, weight: 3.0 },
    { offset: 7, weight: 3.5 },
    { offset: 6, weight: 3.8 },
    { offset: 3, weight: 5.5 },
    { offset: 2, weight: 6.2 },
    { offset: 1, weight: 7.0 },
    { offset: 0, weight: 7.8 },
  ].filter((point) => point.offset !== peakOffset);
  const shapeSum = shape.reduce((sum, point) => sum + point.weight, 0);

  shape.forEach((point) => {
    const date = atOffset(now, point.offset);
    const total = Math.round((remaining * point.weight) / shapeSum);
    days[dayKeyOf(date)] = makeDay(total, point.offset, true);
  });
  days[dayKeyOf(atOffset(now, peakOffset))] = makeDay(peakTotal, peakOffset, true);

  const olderActive = new Set<number>();
  const rnd = lcg(0x5eed1234);
  const forced = new Set<number>();
  for (let o = 100; o < 112; o += 1) forced.add(o);
  const isOn = (o: number): boolean => olderActive.has(o) || forced.has(o);
  const targetActive = 214;
  const activeCount = (): number => {
    return shape.length + 1 + forced.size + olderActive.size;
  };
  let guard = 0;
  while (activeCount() < targetActive && guard < 4000) {
    guard += 1;
    const o = 30 + Math.floor(rnd() * 335);
    if (forced.has(o) || olderActive.has(o) || o === 99 || o === 112) continue;
    let left = o;
    while (left > 0 && isOn(left - 1)) left -= 1;
    let right = o;
    while (right < 364 && isOn(right + 1)) right += 1;
    if (right - left + 1 > 12) continue;
    olderActive.add(o);
  }
  for (const o of olderActive) {
    const date = atOffset(now, o);
    const total = 1_200_000 + Math.round(rnd() * 9_000_000);
    days[dayKeyOf(date)] = makeDay(total, o, false);
  }
  for (const o of forced) {
    const date = atOffset(now, o);
    const total = 2_000_000 + Math.round(rnd() * 7_000_000);
    days[dayKeyOf(date)] = makeDay(total, o, false);
  }

  const ledger: UsageLedger = { version: 1, days };
  return JSON.stringify(ledger);
}
