/**
 * Own-family engine quota fallback (2026-11-11).
 *
 * 背景：原生探针（codex /status、grok _x.ai/billing）在回合进行中必被
 * 「interrupt it first」拒绝、挂起会话没有进程可问——恰是用户去看额度的
 * 时刻。own-family 引擎行从「整族跳过」改为「按语义槽位兜底」：原生探针
 * 盖住的槽位原生赢，缺位引擎顶上，点一下即显（网关 kept=1 缓存毫秒级）。
 *
 * Run: npx tsx scripts/verify-quota-fallback.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import type { EngineQuotaEntry } from "../src/lib/api";
import { buildUsageSnapshot, emptySessionUsage } from "../src/lib/usage";
import { emptyGlobalQuota, mergeGlobalFamilyWindows } from "../src/lib/globalQuota";
import { buildQuotaView, compactReset, isExhausted, meterTone, pctLevel, periodLabel, quotaDisplaySections, quotaSlotKey, resetHint } from "../src/lib/quotaRail";
import { applyLocale } from "../src/lib/i18n";
import { parseAntigravityUsageText } from "../src/lib/usage";
import { periodHours } from "../src/lib/quotaRail";
import type { UsageWindow } from "../src/lib/types";

let passed = 0;
function ok(name: string, cond: boolean) {
  assert.ok(cond, name);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// ── quotaSlotKey：原生 id 与引擎窗口名归一到同一语义槽位 ──────────────────
console.log("quotaSlotKey normalization");
ok("native five-hour → 5h", quotaSlotKey("five-hour") === "5h");
ok("engine 5 hours → 5h", quotaSlotKey("5 hours") === "5h");
ok("native 5h → 5h", quotaSlotKey("5h") === "5h");
ok("native weekly = engine 7 days", quotaSlotKey("weekly") === quotaSlotKey("7 days"));
ok("engine 7 days → weekly", quotaSlotKey("7 days") === "weekly");
ok("native monthly stays monthly", quotaSlotKey("monthly") === "monthly");
ok("per-model weekly-opus is its own slot", quotaSlotKey("weekly-opus") !== quotaSlotKey("weekly"));
ok("MCP · Month is the mcp slot", quotaSlotKey("MCP · Month") === "mcp");

// periodHours：数字贴着单位取，族名里的数字（Gemini 4 Argon）不参与时长
console.log("periodHours unit anchoring");
ok("5 hours → 5h", periodHours("Claude & GPT · 5 hours") === 5);
ok("7 days → 168h", periodHours("Claude & GPT · 7 days") === 168);
ok("family digits don't leak into the span", periodHours("Gemini 4 Argon · 7 days") === 168);
ok("weekly → 168h", periodHours("Weekly") === 168);

console.log("Antigravity model families and reset times");
{
  const windows = parseAntigravityUsageText(`### Quota Limits
- **Gemini Models**
  - **Five Hour Limit Remaining:** 100% remaining (resets Nov 21, 2026, 20:35 UTC)
  - **Weekly Limit Remaining:** 16% remaining (resets Nov 25, 2026, 10:13 UTC)
- **Claude and GPT models**
  - **Five Hour Limit Remaining:** 100% remaining (resets Nov 21, 2026, 11:35 UTC)
  - **Weekly Limit Remaining:** 49% remaining (resets Nov 25, 2026, 11:58 UTC)
- **Gemini 4 Argon**
  - **Gemini 4 Argon Weekly Limit:** 21% remaining (resets Nov 25, 2026, 08:17 UTC)`);
  const view = buildQuotaView({ windows, agentLabel: "Google Antigravity", agentId: "antigravity" });
  const sections = quotaDisplaySections(view.primary!.group.windows);
  const family = (name: string) => sections.find((section) => section.heading === name);
  ok("three distinct model families are shown", sections.length === 3);
  ok("Gemini has both windows", family("Gemini")?.rows.length === 2);
  ok("Claude & GPT retains its complete name and both windows", family("Claude & GPT")?.rows.length === 2);
  ok("Gemini 4 Argon is not repeated in the period", family("Gemini 4 Argon")?.rows[0]?.label === "Weekly");
  ok("all five percentages are preserved", sections.flatMap((section) => section.rows).length === 5);
  ok("unknown or non-Antigravity labels stay intact", quotaDisplaySections([
    { id: "engine:x:model", label: "Other · Long model", percentage: 10, detail: null, kind: "rate_limit" },
    { id: "antigravity-unknown", label: "Unrecognized label", percentage: 10, detail: null, kind: "rate_limit" },
  ]).every((section) => section.heading === null && section.rows[0]?.label === undefined));

  await applyLocale("zh-CN");
  ok("five-hour window is readable in Chinese", periodLabel("Five Hour") === "5 小时");
  ok("weekly window is readable in Chinese", periodLabel("Weekly") === "7 天");
  await applyLocale("en");
  ok("five-hour window is readable in English", periodLabel("Five Hour") === "5 h");
  ok("weekly window is readable in English", periodLabel("Weekly") === "7 days");
  await applyLocale("zh-CN");

  const originalZone = process.env.TZ;
  try {
    process.env.TZ = "Asia/Tokyo";
    const weekly = windows.find((window) => window.id === "antigravity-gemini-4-argon-weekly")!;
    const laterTodayUtc = windows.find((window) => window.id === "antigravity-gemini-five-hour")!;
    ok("UTC reset is converted to the local date and time", resetHint(weekly) === "11/25 17:17");
    ok("UTC conversion handles crossing midnight", resetHint(laterTodayUtc) === "11/22 05:35");
    ok("future reset displays the date", compactReset(resetHint(weekly), new Date(2026, 10, 21)) === "11/25");
    ok("today's reset displays the time", compactReset(resetHint(weekly), new Date(2026, 10, 25)) === "17:17");
    process.env.TZ = "America/New_York";
    ok("reset follows the user's timezone", resetHint(weekly) === "11/25 03:17");
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
}

// ── 夹具：网关实测形状（kept=1 读数） ─────────────────────────────────────
const codexEntry: EngineQuotaEntry = {
  provider: "codex",
  name: "Codex",
  user: "a@example.com",
  windows: [
    { name: "5 hours", used: 10, remaining: 90, resetsAt: "2026-11-11T21:04:23+09:00" },
    { name: "7 days", used: 91, remaining: 9, resetsAt: "2026-11-11T22:52:30+09:00" },
  ],
};
const grokEntry: EngineQuotaEntry = {
  provider: "grok",
  name: "Grok",
  user: "b@example.com",
  windows: [{ name: "7 days", used: 78, remaining: 22, resetsAt: "2026-11-14T12:09:03Z" }],
};
const deepseekEntry: EngineQuotaEntry = {
  provider: "deepseek",
  name: "DeepSeek",
  windows: [],
  balance: "¥28.30",
};

function snapshotFor(agentId: string, native: Record<string, UsageWindow>, engine: EngineQuotaEntry[]) {
  const state = {
    ...emptySessionUsage(),
    windows: native,
  };
  return buildUsageSnapshot({
    agentId,
    agentLabel: agentId,
    state,
    connected: true,
    engineQuota: engine,
  });
}

const ids = (snap: ReturnType<typeof buildUsageSnapshot>) => snap.windows.map((w) => w.id);

// ── 1. 无原生行：own-family 引擎行出现（此前被整族跳过 = 用户点不出来的根因） ──
console.log("own-family fallback when native probe has nothing");
{
  const snap = snapshotFor("codex", {}, [codexEntry, grokEntry, deepseekEntry]);
  const rowIds = ids(snap);
  ok("codex 5h engine row shown", rowIds.includes("engine:codex:5 hours"));
  ok("codex weekly engine row shown", rowIds.includes("engine:codex:7 days"));
  ok("grok engine row still shown", rowIds.includes("engine:grok:7 days"));
  ok("non-own balance-only entry keeps its balance row", rowIds.includes("engine:deepseek:balance"));
}

// ── 2. 原生行在场：同槽位原生赢，引擎让位 ────────────────────────────────
// 1b. Multiple accounts under one provider keep separate rows and groups.
console.log("multiple subscription accounts stay separate");
{
  const plus: EngineQuotaEntry = {
    provider: "codex",
    name: "Codex",
    user: "plus@example.test",
    plan: "plus",
    windows: [{ name: "5 hours", used: 40, remaining: 60 }],
  };
  const team: EngineQuotaEntry = {
    provider: "codex",
    name: "Codex",
    user: "team@example.test",
    plan: "team",
    windows: [{ name: "5 hours", used: 12, remaining: 88 }],
  };
  const snap = snapshotFor("codex", {}, [plus, team]);
  const ids = snap.windows.map((w) => w.id);
  const view = buildQuotaView({ windows: snap.windows, agentLabel: "Codex", agentId: "codex" });
  const groups = view.primary ? [view.primary.group, ...view.others] : view.others;
  ok("each account gets its own engine row id", new Set(ids).size === ids.length);
  ok(
    "account groups keep both emails",
    ['plus@example.test', 'team@example.test'].every((email) =>
      groups.some((group) => group.name.includes(email)),
    ),
  );
  const withNative = snapshotFor(
    "codex",
    { "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 42, detail: null, kind: "rate_limit" } },
    [plus, team],
  );
  const scopedEngineRows = withNative.windows.filter((window) => window.id.includes("@"));
  ok("native account slot does not hide other engine accounts", scopedEngineRows.length === 2);
}

console.log("native rows claim their slots");
{
  const snap = snapshotFor(
    "codex",
    {
      "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 42, detail: null, kind: "rate_limit" },
      weekly: { id: "weekly", label: "Weekly limit", percentage: 12, detail: null, kind: "rate_limit" },
    },
    [codexEntry, grokEntry],
  );
  const rowIds = ids(snap);
  ok("native five-hour survives", rowIds.includes("five-hour"));
  ok("engine 5 hours suppressed", !rowIds.includes("engine:codex:5 hours"));
  ok("engine 7 days suppressed", !rowIds.includes("engine:codex:7 days"));
  ok("grok rows untouched by codex natives", rowIds.includes("engine:grok:7 days"));
}

// ── 3. 原生只盖住一部分：缺的槽位由引擎补 ────────────────────────────────
console.log("partial native coverage leaves the gap to the engine");
{
  const snap = snapshotFor(
    "codex",
    {
      "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 42, detail: null, kind: "rate_limit" },
    },
    [codexEntry],
  );
  const rowIds = ids(snap);
  ok("engine 5 hours suppressed", !rowIds.includes("engine:codex:5 hours"));
  ok("engine 7 days fills the gap", rowIds.includes("engine:codex:7 days"));
}

// ── 4. 无百分比的原生行（显示层会滤掉）不认领槽位 ────────────────────────
console.log("null-percentage native rows claim nothing");
{
  const snap = snapshotFor(
    "grok",
    {
      weekly: { id: "weekly", label: "Weekly limit", percentage: null, detail: null, kind: "rate_limit" },
    },
    [grokEntry],
  );
  ok("engine grok weekly still shown", ids(snap).includes("engine:grok:7 days"));
}

// ── 4b. Antigravity 引擎直查行（antigravity_account.rs）：窗口名带族 ──────
console.log("Antigravity engine rows (direct quota)");
{
  const agyEntry: EngineQuotaEntry = {
    provider: "antigravity",
    name: "Google Antigravity",
    windows: [
      { name: "Claude & GPT · 7 days", used: 50.8, remaining: 49.2, resetsAt: "2030-01-08T11:58:35Z" },
      { name: "Claude & GPT · 5 hours", used: 0, remaining: 100, resetsAt: "2030-01-02T13:26:27Z" },
      { name: "Gemini · 7 days", used: 87, remaining: 13, resetsAt: "2030-01-03T10:13:00Z" },
      { name: "Gemini · 5 hours", used: 7, remaining: 93, resetsAt: "2030-01-02T12:09:00Z" },
      { name: "Gemini 4 Argon (High) · 7 days", used: 21, remaining: 79, resetsAt: "2030-01-08T08:17:00Z" },
    ],
  };
  // 非反重力会话：全部引擎行都在（圆圈视图的数据源），两个 5 小时窗口并存
  const snap = snapshotFor("opencode", {}, [agyEntry]);
  const agyRows = snap.windows.filter((w) => w.id.startsWith("engine:antigravity:"));
  ok("engine antigravity rows appear outside antigravity sessions", agyRows.length === 5);
  ok("both 5-hour windows survive slot dedup", agyRows.filter((w) => w.label.endsWith("5 hours")).length === 2);
  const view = buildQuotaView({ windows: snap.windows, agentLabel: "OpenCode", agentId: "opencode" });
  const circle = view.others.find((g) => g.key === "antigravity");
  ok("antigravity is its own circle group", circle?.name === "Google Antigravity");
  ok("circle peak is the tightest window", circle?.peak === 87);

  // 反重力会话 + 原生行在场：引擎行整行让位（原生 /usage 一次报齐全部族窗口）
  const nativeWindows = parseAntigravityUsageText(`### Quota Limits
- **Claude and GPT models**
  - **Weekly Limit Remaining:** 49% remaining (resets Nov 25, 2026, 11:58 UTC)`);
  const own = snapshotFor("antigravity", Object.fromEntries(nativeWindows.map((w) => [w.id, w])), [agyEntry]);
  ok("engine rows yield entirely to native usage rows", !own.windows.some((w) => w.id.startsWith("engine:antigravity:")));
  ok("native rows remain in place", own.windows.some((w) => w.id.startsWith("antigravity-")));

  // 点开圆圈的明细：引擎行标签按族拆节，周期名裸列
  const sections = quotaDisplaySections(agyRows);
  const family = (name: string) => sections.find((sec) => sec.heading === name);
  ok("engine labels split into three families", sections.filter((sec) => sec.heading !== null).length === 3);
  ok("Claude & GPT family keeps both windows", family("Claude & GPT")?.rows.length === 2);
  ok("period label is the bare length", family("Claude & GPT")?.rows[0]?.label === "7 days");
}

// ── 4b. 领头圆圈 = 当前模型的提供商，不是 agent harness ─────────────────
console.log("lead dial follows the model's provider");
{
  const goEntry: EngineQuotaEntry = {
    provider: "opencode-go",
    name: "OpenCode Go",
    windows: [{ name: "Month", used: 30, remaining: 70, resetsAt: "2030-01-20T00:00:00Z" }],
  };
  const harness: Record<string, UsageWindow> = {
    "api-key": { id: "api-key", label: "API key", percentage: 0, detail: null, kind: "rate_limit" },
  };
  const snap = snapshotFor("opencode", harness, [goEntry]);
  const native = buildQuotaView({ windows: snap.windows, agentLabel: "OpenCode", agentId: "opencode", modelId: "opencode-go/deepseek-v4.1-flash" });
  ok("native provider/model id leads with that provider", native.primary?.group.name === "OpenCode Go");
  const plain = buildQuotaView({ windows: snap.windows, agentLabel: "OpenCode", agentId: "opencode", modelId: "big-pickle" });
  ok("a harness row never leads for a non-subscription agent", plain.primary === null);
  const codexSnap = snapshotFor("codex", { weekly: { id: "weekly", label: "Weekly limit", percentage: 40, detail: null, kind: "rate_limit" } }, []);
  const codex = buildQuotaView({ windows: codexSnap.windows, agentLabel: "Codex", agentId: "codex", modelId: "gpt-6.2" });
  ok("subscription agent still leads with its own plan", codex.primary?.own === true);
}

// ── 5. own-family 余额条目：原生全无时显示，有原生行时让位 ────────────────
console.log("own-family balance-only entry");
{
  const noNative = snapshotFor("grok", {}, [{ ...grokEntry, windows: [], balance: "¥9.90" }]);
  ok("balance shown without native rows", ids(noNative).includes("engine:grok:balance"));
  const withNative = snapshotFor(
    "grok",
    {
      weekly: { id: "weekly", label: "Weekly limit", percentage: 66, detail: null, kind: "rate_limit" },
    },
    [{ ...grokEntry, windows: [], balance: "¥9.90" }],
  );
  ok("balance hidden once natives exist", !ids(withNative).includes("engine:grok:balance"));
}

// ── 6. 主区块：引擎 own-family 组在无原生时顶上 primary ──────────────────
console.log("primary block promotes own-family engine group");
{
  const snap = snapshotFor("codex", {}, [codexEntry, grokEntry]);
  const view = buildQuotaView({ windows: snap.windows, agentLabel: "Codex", agentId: "codex" });
  ok("codex engine group is primary", view.primary?.group.key === "codex");
  ok("primary marked as own subscription", view.primary?.own === true);
  ok("grok stays a dial", view.others.some((g) => g.key === "grok"));

  // 原生在场时 primary 仍是 agent 组（原生数据优先）。
  const nativeSnap = snapshotFor(
    "codex",
    {
      "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 42, detail: null, kind: "rate_limit" },
    },
    [codexEntry],
  );
  const nativeView = buildQuotaView({ windows: nativeSnap.windows, agentLabel: "Codex", agentId: "codex" });
  ok("native agent group wins primary", nativeView.primary?.group.key === "agent");
}

// ── 6b. 同一把钥匙登记了多个来源：一个圈，用其中任何一个来源都对得上 ──────
console.log("one key registered as several sources");
{
  const go: EngineQuotaEntry = {
    provider: "opencode-go",
    name: "OpenCode Go",
    aliases: ["source-a", "source-b"],
    windows: [{ name: "7 days", used: 4, remaining: 96, resetsAt: "2026-11-23T00:00:00Z" }],
  };
  const claude: EngineQuotaEntry = {
    provider: "claude",
    name: "Claude subscription",
    windows: [{ name: "5 hours", used: 27, remaining: 73 }, { name: "7 days", used: 3, remaining: 97 }],
  };
  const snap = snapshotFor("opencode", {}, [go, claude]);
  const view = (modelId?: string) =>
    buildQuotaView({ windows: snap.windows, agentLabel: "OpenCode", agentId: "opencode", modelId });
  ok("one OpenCode Go dial", view().others.filter((g) => g.key === "opencode-go").length === 1);
  ok("claude dial outside claude sessions", view().others.some((g) => g.key === "claude"));
  ok("merged-away source still finds its quota", view("marionette/source-b/glm-5.3").primary?.group.key === "opencode-go");
  ok("an unrelated source does not borrow it", view("marionette/source-zzzz/glm-5.3").primary?.group.key !== "opencode-go");
}

// ── 7. 颜色档位：唯一来源，表盘/明细行/分组底色同一口径 ──────────────────
console.log("quota colour bands (used %)");
{
  // 这些数字是「已用」百分比：92% used = 只剩 8%，必须是红，不是绿。
  const bands: Array<[number, string]> = [
    [0, "ok"],
    [41, "ok"],
    [74.9, "ok"],
    [75, "warn"],
    [78, "warn"],
    [89.9, "warn"],
    [90, "hot"],
    [92, "hot"],
    [100, "hot"],
  ];
  for (const [pct, level] of bands) {
    ok(`pctLevel(${pct}) = ${level}`, pctLevel(pct) === level);
  }
  ok("pctLevel(null) = ok", pctLevel(null) === "ok");

  // 同一条阈值链上的其它出口必须一致（曾是 95/80 与 90/75 两套并存）。
  const meter = (pct: number, kind = "rate_limit") =>
    meterTone({ id: "x", label: "x", percentage: pct, detail: null, kind });
  ok("meterTone(78) = warn", meter(78) === "warn");
  ok("meterTone(92) = hot", meter(92) === "hot");
  ok("meterTone(cost) = none", meter(92, "cost") === "none");

  // 折叠/「Full」只在真耗尽时触发，红色档仍留在盘面上。
  ok("92% used is not exhausted", !isExhausted(92));
  ok("99.4% used is not exhausted", !isExhausted(99.4));
  ok("99.5% used is exhausted", isExhausted(99.5));

  // 分组底色与单项同口径。
  const snap = snapshotFor("codex", {}, [codexEntry]);
  const groups = buildQuotaView({ windows: snap.windows, agentLabel: "Codex", agentId: "codex" });
  const peak = groups.primary?.group.peak ?? null;
  ok(
    "group tone follows pctLevel",
    groups.primary?.group.tone === (peak == null ? "none" : pctLevel(peak)),
  );
}

// ── 8. 配色口径：语义色 token 两主题齐备、进度条覆盖规则不得吞掉警示档 ────────
console.log("quota colour tokens (css guard)");
{
  const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  ok("--tone-warn defined for both themes", (tokens.match(/--tone-warn:/g) ?? []).length >= 2);
  ok("--tone-hot defined for both themes", (tokens.match(/--tone-hot:/g) ?? []).length >= 2);

  const rail = readFileSync(new URL("../src/styles/rail.css", import.meta.url), "utf8");
  // 右侧栏那条 ink 填充规则排在配色块之后、权重相同——不带 :not() 就会静默胜出，
  // 78% 已用的粗条仍是 agent 墨色（2026-11-11 实锤：表盘变黄、下面的条不变）。
  ok(
    "context-panel ink fill is guarded by :not(.is-warn)",
    rail.includes("is-tight:not(.is-warn):not(.is-hot)"),
  );
  const dialWarn = rail.slice(rail.indexOf(".quota-dial__arc.is-warn"));
  ok("dial warn ring uses the tone token", dialWarn.slice(0, 160).includes("var(--tone-warn)"));
  const barWarn = rail.slice(rail.indexOf(".quota-wr.is-primary.is-warn"));
  ok("tight bar warn fill uses the tone token", barWarn.slice(0, 200).includes("var(--tone-warn)"));
}

// ── 9. 全局额度：切对话不丢数、不同对话看到同一口径数字 ──────────────────
console.log("global quota consistency across conversations");
{
  const t0 = 1_700_000_000_000;
  const t1 = t0 + 60_000;
  const t2 = t1 + 60_000;

  let global = emptyGlobalQuota();
  global = mergeGlobalFamilyWindows(global, {
    agentId: "codex",
    agentLabel: "Codex",
    now: t1,
    windows: {
      "five-hour": { id: "five-hour", label: "5-hour limit", percentage: 6, detail: null, kind: "rate_limit" },
    },
  });

  // 引擎快照比原生旧 (t0 < t1)：Codex 会话与 Antigravity 会话看到同一个 6%，
  // 不会切到 Antigravity 会话时跳回引擎里的旧 10%。
  const inCodex = buildUsageSnapshot({
    agentId: "codex",
    agentLabel: "Codex",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: [codexEntry, grokEntry],
    engineQuotaFetchedAt: t0,
    engineOnline: true,
    globalQuota: global,
  });
  const inAgy = buildUsageSnapshot({
    agentId: "antigravity",
    agentLabel: "Google Antigravity",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: [codexEntry, grokEntry],
    engineQuotaFetchedAt: t0,
    engineOnline: true,
    globalQuota: global,
  });
  const codexInCodex = inCodex.windows.find((w) => w.id === "five-hour");
  const codexInAgy = inAgy.windows.find((w) => w.id === "global:codex:five-hour");
  ok("codex native 6% shown in codex dialog", codexInCodex?.percentage === 6);
  ok("same codex native 6% shown in antigravity dialog", codexInAgy?.percentage === 6);
  ok("stale engine codex 5h row suppressed in other dialogs too", !inAgy.windows.some((w) => w.id === "engine:codex:5 hours"));

  // 当引擎拿到更新的快照 (t2 > t1)：所有对话同步切到更新后的引擎 10%，不留陈旧原生数。
  const freshInCodex = buildUsageSnapshot({
    agentId: "codex",
    agentLabel: "Codex",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: [codexEntry, grokEntry],
    engineQuotaFetchedAt: t2,
    engineOnline: true,
    globalQuota: global,
  });
  const freshInAgy = buildUsageSnapshot({
    agentId: "antigravity",
    agentLabel: "Google Antigravity",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: [codexEntry, grokEntry],
    engineQuotaFetchedAt: t2,
    engineOnline: true,
    globalQuota: global,
  });
  ok(
    "newer engine row wins in codex dialog",
    freshInCodex.windows.find((w) => w.id === "engine:codex:5 hours")?.percentage === 10 &&
      !freshInCodex.windows.some((w) => w.id === "five-hour"),
  );
  ok(
    "newer engine row wins in antigravity dialog too",
    freshInAgy.windows.find((w) => w.id === "engine:codex:5 hours")?.percentage === 10 &&
      !freshInAgy.windows.some((w) => w.id === "global:codex:five-hour"),
  );
}

console.log(`\nverify-quota-fallback: ${passed} checks passed`);
