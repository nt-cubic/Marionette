import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuotaSection } from "../src/components/QuotaSection";
import { applyLocale } from "../src/lib/i18n";
import { initialQuotaSnapshot, receiveEngineQuota, type QuotaSnapshot } from "../src/lib/quotaCache";
import { buildUsageSnapshot } from "../src/lib/usage";
import { quotaRailNotice, usedPct } from "../src/lib/quotaRail";

await applyLocale("zh-CN");
const values = new Map<string, string>();
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  localStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  },
} });
const now = Date.now();
const fetchedAt = now - 120_000;
const entries = [
  { provider: "codex", name: "Codex", windows: [{ name: "5h", used: 41 }, { name: "weekly", used: 52 }] },
  { provider: "deepseek", name: "DeepSeek", windows: [], balance: "¥0.00" },
  { provider: "claude", name: "Claude", windows: [{ name: "5h", remaining: 0 }] },
  { provider: "demo", name: "Demo", windows: [], balance: "¥0.05" },
];
const compose = (data: QuotaSnapshot) => buildUsageSnapshot({
  agentId: "codex", agentLabel: "Codex", state: undefined, connected: true,
  engineQuota: data.entries, engineQuotaFetchedAt: data.savedAt,
  engineQuotaStale: data.stale, engineOnline: data.issue !== "offline", engineQuotaIssue: data.issue,
});
const render = (data: QuotaSnapshot) => renderToStaticMarkup(createElement(QuotaSection, {
  usage: compose(data), agentId: "codex", onRefresh: () => {},
}));
const cold = initialQuotaSnapshot();
assert.match(render(cold), /暂无额度/);
const live = receiveEngineQuota({ entries, stale: false, fetchedAt }, cold, now);
const html = render(live);
assert.equal(html.match(/class="quota-dial /g)?.length, 4);
for (const text of [">52%<", ">¥0.0<", ">¥0.05<", ">满<"]) {
  assert.ok(html.includes(text), "missing dial " + text);
}
assert.ok(!html.includes(">93%<"));
assert.equal(usedPct({ name: "x", remaining: 100 }), 0);
assert.equal(usedPct({ name: "x" }), null);
assert.equal(quotaRailNotice(compose(live)), null);
const store = values.get("marionette-quota");
assert.ok(store);
const last = initialQuotaSnapshot();
assert.match(render(last), /快照/);
assert.equal(last.savedAt, fetchedAt);
for (const issue of ["failed", "offline", "rateLimited"] as const) {
  const stale = receiveEngineQuota({ entries: [], stale: true, issue }, last, now);
  const rendered = render(stale);
  assert.match(rendered, issue === "rateLimited" ? /过于频繁/ : issue === "failed" ? /获取失败/ : /未运行/);
  assert.ok(rendered.includes(">52%<"));
  assert.equal(stale.savedAt, fetchedAt);
  assert.equal(values.get("marionette-quota"), store);
}
const unknown = receiveEngineQuota({ entries, stale: true }, cold, now);
assert.equal(unknown.savedAt, null);
assert.match(render(unknown), /上次快照/);
assert.equal(values.get("marionette-quota"), store);
assert.equal(receiveEngineQuota({ entries: [], fetchedAt: fetchedAt-5, stale: false }, live, now), live);
const cleared = receiveEngineQuota({ entries: [], stale: false, fetchedAt: now }, live, now);
assert.equal(cleared.entries.length, 0);
assert.ok(!values.has("marionette-quota"));
values.set("marionette-quota", JSON.stringify({ version: 1, savedAt: now-8*86400000, entries }));
assert.equal(initialQuotaSnapshot().entries.length, 0);
values.set("marionette-quota", JSON.stringify({ version: 1, savedAt: fetchedAt, entries: [null] }));
assert.equal(initialQuotaSnapshot().entries.length, 0);
assert.match(render(receiveEngineQuota({ entries: [], stale: true, issue: "failed" }, cold, now)), /查不到额度/);
delete (globalThis as any).window;
console.log("Quota snapshots passed empty, zero, small balance, multiple periods, exhausted, offline, failure, throttling, stale timestamp, late reply, removal and expiration.");
