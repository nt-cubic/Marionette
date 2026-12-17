/**
 * verify-quota-dedupe — 右栏订阅额度的「同一家族只出一个卡」回归
 * (lib/usage.ts + lib/globalQuota.ts，2026-12-17 codex 重复排查批)
 *
 * 1. parseAcpQuotaStatusUpdate：codex-acp 2.16+ 的 `quota/status_update`
 *    （pools[].meters[]，window=ISO-8601）→ 原生 rate 窗口行；
 *    credits 池（张数不是百分比）不出行；坏形状安静空表。
 * 2. mergeGlobalProviderProbe：已知家族（ChatGPT/OpenCode Go/GLM…）的
 *    rate_limit 探针行进 byFamily、不再进 providerWindows——旧形状会把
 *    它们当成「当前会话 agent 的自有订阅」渲染成第二个静止表盘；
 *    余额/凭据行照旧留在 providerWindows 并带 providerSlug。
 * 3. loadGlobalQuota：旧存储里的 rate_limit provider 行被清掉（自愈）。
 * 4. buildUsageSnapshot：原生行 vs 引擎行按槽位+时间戳只出一份——
 *    codex 会话与旁系会话都不得出现两个 codex 组。
 *
 * 跑法：npx tsx scripts/verify-quota-dedupe.mts
 */

import {
  buildUsageSnapshot,
  emptySessionUsage,
  mergeAcpQuotaStatus,
  mergeProviderProbe,
  parseAcpQuotaStatusUpdate,
  type ProviderUsageProbe,
} from "../src/lib/usage";
import {
  emptyGlobalQuota,
  mergeGlobalProviderProbe,
  providerProbeFamily,
  type GlobalQuotaState,
} from "../src/lib/globalQuota";
import { groupUsageBySource } from "../src/lib/quotaRail";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.error(`FAIL  ${name}`, detail !== undefined ? detail : "");
  }
}

// ── 1. quota/status_update 解析（形状取自 2026-12-16 dev.log 真机通知）────
const codexStatusUpdate = {
  jsonrpc: "2.0",
  method: "quota/status_update",
  params: {
    pools: [
      {
        poolId: "codex",
        state: "available",
        meters: [
          { label: "5h limit", meterId: "primary", resetsAt: "2026-12-16T12:47:21.000Z", usedPercent: 95, window: "PT5H" },
          { label: "Weekly limit", meterId: "secondary", resetsAt: "2026-12-23T07:47:21.000Z", usedPercent: 15, window: "P7D" },
        ],
      },
      {
        poolId: "credits",
        state: "exhausted",
        meters: [{ meterId: "balance", remaining: 0, status: "exceeded", unit: "credits" }],
      },
    ],
  },
};

{
  const rows = parseAcpQuotaStatusUpdate(codexStatusUpdate);
  check("status_update 解析出 5h/weekly 两行", rows.length === 2, rows);
  const five = rows.find((r) => r.id === "five-hour");
  const weekly = rows.find((r) => r.id === "weekly");
  check("PT5H → five-hour 95% used", five?.percentage === 95 && five?.label === "5-hour limit", five);
  check("P7D → weekly 15% used", weekly?.percentage === 15, weekly);
  check("detail 带 % left 与重置提示", !!five?.detail?.includes("5% left") && !!five?.detail?.includes("resets"), five?.detail);

  // credits 池缺 usedPercent 的 meter 不出行（remaining 是张数）
  const creditsOnly = { params: { pools: [codexStatusUpdate.params.pools[1]] } };
  check("credits 池（张数）不出行", parseAcpQuotaStatusUpdate(creditsOnly).length === 0);

  // 坏形状
  check("非对象 → 空表", parseAcpQuotaStatusUpdate("nope").length === 0);
  check("无 pools → 空表", parseAcpQuotaStatusUpdate({ params: {} }).length === 0);
  check("window 不是 ISO 时长 → 不出行", parseAcpQuotaStatusUpdate({ params: { pools: [{ meters: [{ usedPercent: 10, window: "5 hours" }] }] } }).length === 0);

  // 裸 params（无 jsonrpc 包装）也吃
  check("裸 params 形状可解析", parseAcpQuotaStatusUpdate(codexStatusUpdate.params).length === 2);

  const merged = mergeAcpQuotaStatus(undefined, codexStatusUpdate);
  check("mergeAcpQuotaStatus 写入原生窗口", Object.keys(merged?.windows ?? {}).length === 2, merged);
  check("mergeAcpQuotaStatus 标记来源", merged?.source === "quota/status_update", merged?.source);
  check("mergeAcpQuotaStatus 无窗口返回 null", mergeAcpQuotaStatus(undefined, { params: {} }) === null);

  // 非常规时长 → Nh/Nm/Nd 槽位 id
  const odd = parseAcpQuotaStatusUpdate({ params: { pools: [{ meters: [{ usedPercent: 3, window: "PT30M" }] }] } });
  check("PT30M → 30m 槽位", odd.length === 1 && odd[0]!.id === "30m", odd);
}

// ── 2. 探针行按家族路由 ────────────────────────────────────────────────────
function probe(over: Partial<ProviderUsageProbe>): ProviderUsageProbe {
  return {
    provider: "openai",
    providerLabel: "ChatGPT",
    model: null,
    modelLabel: null,
    windows: [],
    note: null,
    refreshedAt: new Date().toISOString(),
    source: "chatgpt wham/usage",
    ok: true,
    ...over,
  };
}

{
  check("openai/chatgpt/codex 探针族 → codex", providerProbeFamily("openai") === "codex" && providerProbeFamily("chatgpt") === "codex" && providerProbeFamily("codex") === "codex");
  check("opencode-go 探针族", providerProbeFamily("opencode-go") === "opencode-go");
  check("glm/zhipu 探针族 → zhipu", providerProbeFamily("glm") === "zhipu");
  check("未知探针族 → null（走旧 providerWindows 路径）", providerProbeFamily("logfare") === null);

  const chatgptProbe = probe({
    windows: [
      { id: "five-hour", label: "5-hour limit", percentage: 42, detail: null, kind: "rate_limit" },
      { id: "weekly", label: "Weekly limit", percentage: 8, detail: null, kind: "rate_limit" },
    ],
  });
  const next = mergeGlobalProviderProbe(emptyGlobalQuota(), chatgptProbe);
  check("ChatGPT rate 行进 byFamily.codex", Object.keys(next.byFamily.codex?.windows ?? {}).length === 2, next.byFamily);
  check("byFamily 行带 providerSlug", next.byFamily.codex?.windows["five-hour"]?.providerSlug === "openai");
  check("rate 行不再进 providerWindows（旧的 agent 组伪装源）", Object.keys(next.providerWindows).length === 0, next.providerWindows);
  check("探针写过行 → providerUpdatedAt 刷新（auto-probe 冷却用）", next.providerUpdatedAt != null);

  const deepseekProbe = probe({
    provider: "deepseek",
    providerLabel: "DeepSeek API",
    source: "deepseek /user/balance",
    windows: [{ id: "balance", label: "Balance", percentage: null, detail: "余额 ¥28.30", kind: "provider" }],
  });
  const ds = mergeGlobalProviderProbe(emptyGlobalQuota(), deepseekProbe);
  check("余额行留在 providerWindows", ds.providerWindows["balance"]?.detail === "余额 ¥28.30", ds.providerWindows);
  check("余额行不进 byFamily", Object.keys(ds.byFamily).length === 0);
  check("余额行带 providerSlug", ds.providerWindows["balance"]?.providerSlug === "deepseek");

  // 失败探针：不写窗口、不清旧行
  const failing = probe({ ok: false, note: "boom" });
  const keep = mergeGlobalProviderProbe(ds, failing);
  check("失败探针不动 providerWindows", keep.providerWindows["balance"] != null);
  check("失败探针不写 byFamily", Object.keys(keep.byFamily).length === 0);

  // 未知家族的 rate 行（老行为）：留在 providerWindows
  const alien = probe({
    provider: "logfare",
    windows: [{ id: "five-hour", label: "5-hour limit", percentage: 9, detail: null, kind: "rate_limit" }],
  });
  const legacy = mergeGlobalProviderProbe(emptyGlobalQuota(), alien);
  check("未知家族 rate 行留 providerWindows（不猜）", legacy.providerWindows["five-hour"] != null);
}

// ── 3. 旧存储自愈：rate_limit provider 行被清 ──────────────────────────────
{
  const KEY = "marionette-global-quota";
  const storage = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
  };
  const { loadGlobalQuota } = await import("../src/lib/globalQuota");
  const now = Date.now();
  storage.set(KEY, JSON.stringify({
    version: 1,
    savedAt: now,
    state: {
      byFamily: {},
      providerWindows: {
        "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 30, detail: null, kind: "rate_limit" },
        balance: { id: "balance", label: "Balance", percentage: null, detail: "¥28.30", kind: "provider" },
      },
      providerUpdatedAt: now,
      providerModel: "x",
      providerError: null,
      refreshedAt: null,
    },
  }));
  const loaded = loadGlobalQuota();
  check("旧 rate_limit provider 行被清", loaded.providerWindows["five-hour"] == null, loaded.providerWindows);
  check("余额行保留", loaded.providerWindows["balance"] != null);
}

// ── 4. 面板合成：同一家族原生/引擎只出一份 ────────────────────────────────
const engineCodexRow = [
  {
    provider: "codex",
    name: "Codex",
    user: "me@example.com",
    plan: "team",
    windows: [
      { name: "5 hours", used: 6, remaining: 94, resetsAt: "2026-12-17T06:47:23Z" },
      { name: "7 days", used: 22, remaining: 78, resetsAt: "2026-12-23T07:47:21Z" },
    ],
    balance: null,
    aliases: [],
  },
] as Parameters<typeof buildUsageSnapshot>[0]["engineQuota"];

function familyQuota(updatedAt: number): GlobalQuotaState {
  const gq = emptyGlobalQuota();
  gq.byFamily.codex = {
    family: "codex",
    label: "Codex",
    windows: {
      "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 95, detail: null, kind: "rate_limit" },
      weekly: { id: "weekly", label: "Weekly limit", percentage: 15, detail: null, kind: "rate_limit" },
    },
    updatedAt,
    source: "quota/status_update",
  };
  return gq;
}

function codexGroupCount(windows: { id: string }[]): number {
  const groups = groupUsageBySource(
    windows.filter((w) => w.percentage != null) as never[],
    "Codex CLI",
  );
  return groups.filter((g) => g.key === "codex" || g.key === "agent").length;
}

const now = Date.now();
{
  // 原生（status_update 刚到）比引擎新 → 原生赢，引擎行让位
  const snap = buildUsageSnapshot({
    agentId: "codex-acp",
    agentLabel: "Codex CLI",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: engineCodexRow,
    engineQuotaFetchedAt: now - 60_000,
    engineOnline: true,
    engineQuotaStale: false,
    globalQuota: familyQuota(now),
  });
  const ids = snap.windows.map((w) => w.id);
  check("原生更新时引擎 codex 行让位（不双卡）", !ids.some((id) => id.startsWith("engine:codex:")), ids);
  check("原生行照常渲染", ids.includes("five-hour") && ids.includes("weekly"), ids);
  check("codex 家族只有一个组", codexGroupCount(snap.windows) === 1);
}
{
  // 引擎（90s 轮询）比原生新 → 引擎赢，原生槽位退场
  const snap = buildUsageSnapshot({
    agentId: "codex-acp",
    agentLabel: "Codex CLI",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: engineCodexRow,
    engineQuotaFetchedAt: now,
    engineOnline: true,
    engineQuotaStale: false,
    globalQuota: familyQuota(now - 120_000),
  });
  const ids = snap.windows.map((w) => w.id);
  check("引擎更新时原生槽位退场（不双卡）", !ids.includes("five-hour") && !ids.includes("weekly"), ids);
  check("引擎行照常渲染", ids.some((id) => id.startsWith("engine:codex:")), ids);
  check("codex 家族只有一个组（引擎侧）", codexGroupCount(snap.windows) === 1);
}
{
  // 旁系会话（Claude）：codex 原生行走 global: 前缀，与引擎行同组去重
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: engineCodexRow,
    engineQuotaFetchedAt: now - 60_000,
    engineOnline: true,
    engineQuotaStale: false,
    globalQuota: familyQuota(now),
  });
  const ids = snap.windows.map((w) => w.id);
  check("旁系会话引擎 codex 行让位", !ids.some((id) => id.startsWith("engine:codex:")), ids);
  check("旁系会话 global:codex 行渲染", ids.includes("global:codex:five-hour"), ids);
  const groups = groupUsageBySource(snap.windows.filter((w) => w.percentage != null) as never[], "Claude Code");
  check("旁系会话 codex 只有一个组", groups.filter((g) => g.key === "codex").length === 1, groups.map((g) => g.key));
}
{
  // 旧病灶（修复前）：探针 rate 行挂在 providerWindows → 冒充 agent 组。
  // 修复后 providerWindows 不再收 rate 行；这里钉住「就算有也只出一份」的
  // 现状：global 路径下 providerRows 的 rate 行已无来源，存量为 load 时清除。
  const gq = emptyGlobalQuota();
  gq.providerWindows = {
    "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 30, detail: null, kind: "rate_limit" },
  };
  gq.providerUpdatedAt = now;
  const snap = buildUsageSnapshot({
    agentId: "codex-acp",
    agentLabel: "Codex CLI",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: engineCodexRow,
    engineQuotaFetchedAt: now - 60_000,
    engineOnline: true,
    engineQuotaStale: false,
    globalQuota: gq,
  });
  const agentRows = snap.windows.filter((w) => w.id === "five-hour" && w.kind === "rate_limit");
  check("残留 provider rate 行不与引擎行叠加成双卡", agentRows.length <= 1, snap.windows.map((w) => w.id));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
