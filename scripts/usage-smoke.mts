/**
 * Usage-panel smoke test.
 *
 * Run: npx tsx scripts/usage-smoke.mts   (or `node --experimental-strip-types`)
 *
 * Every payload below is a real capture from `initialize`/`session/prompt`
 * against the installed adapters, so these assertions pin the wire shapes we
 * actually have to parse — not an idealised reading of the ACP spec.
 */
import assert from "node:assert/strict";
import { contextReading } from "../src/lib/sessionInfo.ts";
import {
  emptySessionUsage,
  applyGrokLiveContext,
  buildTurnStats,
  buildUsageSnapshot,
  cumulativeFromEvents,
  extractTurnTokens,
  extractUsageFromAcpData,
  formatTurnStatsTag,
  grokTurnUsageToTurnTokens,
  generatedOutputTokens,
  mergeGrokBilling,
  mergeGrokCallUsage,
  mergeUsageFromAcp,
  mergeUsageFromPromptResult,
  mergeUsageFromText,
  parseAntigravityUsageText,
  parseClaudeUsageText,
  parseCodexStatusRateLimits,
  parseGrokBilling,
  parseGrokCallUsage,
  parseGrokCostText,
  applyModelContextSize,
  usageLimitCommandForAgent,
} from "../src/lib/usage.ts";
import { measureTurnDecodeMs, tokenBuckets } from "../src/lib/sessionStats.ts";
import type { SessionEvent } from "../src/lib/types.ts";
import { applyLocale } from "../src/lib/i18n.ts";

// Node ≥24 derives the default locale from the OS (this machine is ja-JP); the
// assertions below pin the zh-CN strings a zh user sees. Pin it like the app does.
await applyLocale("zh-CN");

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log("usage_update (standard ACP)");

check("context + cost parse out of a usage_update", () => {
  const u = extractUsageFromAcpData({
    params: {
      update: {
        sessionUpdate: "usage_update",
        used: 53000,
        size: 200000,
        cost: { amount: 0.045, currency: "USD" },
      },
    },
  });
  assert.equal(u?.contextUsed, 53000);
  assert.equal(u?.contextSize, 200000);
  assert.equal(u?.costAmount, 0.045);
  assert.equal(u?.costCurrency, "USD");
});

check("Claude _claude/rateLimit meta becomes a rate_limit window", () => {
  const u = extractUsageFromAcpData({
    params: {
      update: {
        sessionUpdate: "usage_update",
        used: 1000,
        size: 200000,
        _meta: {
          "_claude/rateLimit": {
            status: "allowed",
            rateLimitType: "five_hour",
            utilization: 0.42,
            resetsAt: Math.floor(Date.now() / 1000) + 7200,
          },
        },
      },
    },
  });
  const w = u?.rateWindows.find((r) => r.id === "five-hour");
  assert.ok(w, "expected a five-hour window");
  assert.equal(w.percentage, 42);
  assert.equal(w.kind, "rate_limit");
});

check("Codex /status markdown yields used% (not the printed left%)", () => {
  const rows = parseCodexStatusRateLimits(
    "**Token usage:** 1k\n**5h limit:** 58% left · resets in 2h\n**Weekly limit:** 90% left"
  );
  const five = rows.find((r) => r.id === "five-hour");
  assert.equal(five?.percentage, 42, "58% left must render as 42% used");
  assert.ok(rows.some((r) => r.id === "weekly"));
});

console.log("\nClaude /usage (the only on-demand source for plan limits)");

// Verbatim capture from claude-agent-acp 0.61.0.
const CLAUDE_USAGE = `You are currently using your subscription to power your Claude Code usage

Current session: 18% used · resets Jul 28, 3:10am (Asia/Tokyo)
Current week (all models): 68% used · resets Jul 30, 7pm (Asia/Tokyo)

What's contributing to your limits usage?
Last 24h · 47 requests · 1 session
  100% of your usage was at >150k context`;

check("session + weekly parse out of real /usage output", () => {
  const rows = parseClaudeUsageText(CLAUDE_USAGE);
  const five = rows.find((r) => r.id === "five-hour");
  const weekly = rows.find((r) => r.id === "weekly");
  assert.equal(five?.percentage, 18, "these are % used, not % left");
  assert.equal(five?.label, "5-hour limit");
  assert.match(five?.detail ?? "", /resets Jul 28/);
  assert.equal(weekly?.percentage, 68);
  assert.equal(weekly?.label, "Weekly limit");
});

check("prose lines with % are not mistaken for limits", () => {
  // "100% of your usage was at >150k context" must not become a window.
  const rows = parseClaudeUsageText(CLAUDE_USAGE);
  assert.equal(rows.length, 2, `got ${JSON.stringify(rows.map((r) => r.id))}`);
});

check("per-model weekly buckets get their own row", () => {
  const rows = parseClaudeUsageText(
    "Current week (Opus): 4% used · resets Jul 30, 7pm\nCurrent week (all models): 68% used"
  );
  assert.equal(rows.find((r) => r.id === "weekly-opus")?.percentage, 4);
  assert.equal(rows.find((r) => r.id === "weekly-opus")?.label, "Weekly (Opus)");
  assert.equal(rows.find((r) => r.id === "weekly")?.percentage, 68);
});

check("/usage text flows through mergeUsageFromText into the panel", () => {
  const state = mergeUsageFromText(undefined, CLAUDE_USAGE);
  assert.ok(state, "expected /usage text to produce usage state");
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state: state!,
    connected: true,
  });
  assert.equal(snap.windows.find((w) => w.id === "five-hour")?.percentage, 18);
  assert.equal(snap.windows.find((w) => w.id === "weekly")?.percentage, 68);
  // The "click refresh" hint must be gone once the rows are real.
  assert.doesNotMatch(snap.note ?? "", /Plan limits/);
});

check("Codex /status still parses as % left", () => {
  // Guard the two formats against each other: Codex prints remaining, Claude used.
  const rows = parseCodexStatusRateLimits("**5h limit:** 58% left");
  assert.equal(rows[0]?.percentage, 42);
  assert.deepEqual(parseClaudeUsageText("**5h limit:** 58% left"), []);
});

console.log("\nAntigravity /usage (ACP-markdown quota report)");

check("local usage probes follow the canonical agent ids", () => {
  assert.equal(usageLimitCommandForAgent("codex"), "/status");
  assert.equal(usageLimitCommandForAgent("claude-code"), "/usage");
  assert.equal(usageLimitCommandForAgent("antigravity"), "/usage");
  assert.equal(usageLimitCommandForAgent("opencode"), null);
});

const ANTIGRAVITY_USAGE = `### Session Usage
- **Session total:** 1,200 tokens (prompt: 1,000, completion: 200)

### Quota Limits
- **Gemini Models**
  - **Five Hour Limit Remaining:** 100% remaining (resets Nov 21, 2026, 11:35 UTC)
  - **Weekly Limit Remaining:** 91% remaining (resets Oct 02, 2026)
- **Claude and GPT models**
  - **Five Hour Limit Remaining:** 100% remaining (resets Nov 21, 2026, 11:35 UTC)
  - **Weekly Limit Remaining:** 100% remaining
- **Gemini 4 Argon**
  - **Gemini 4 Argon Weekly Limit:** 21% remaining (resets Nov 25, 2026, 08:17 UTC)`;

check("remaining % becomes used % for each Antigravity quota family", () => {
  const rows = parseAntigravityUsageText(ANTIGRAVITY_USAGE);
  assert.equal(rows.length, 5);
  const gemini = rows.find((r) => r.id === "antigravity-gemini-weekly");
  const claude = rows.find((r) => r.id === "antigravity-claude-gpt-weekly");
  const argon = rows.find((r) => r.id === "antigravity-gemini-4-argon-weekly");
  assert.equal(gemini?.percentage, 9, "91% remaining must render as 9% used");
  assert.equal(claude?.percentage, 0, "100% remaining must render as 0% used");
  assert.equal(argon?.percentage, 79, "21% remaining must render as 79% used");
  assert.equal(argon?.label, "Gemini 4 Argon \u00b7 Weekly");
  assert.match(gemini?.detail ?? "", /91% left/);
  assert.match(gemini?.detail ?? "", /resets Oct 02, 2026/);
});

check("Antigravity quota report reaches the live usage snapshot", () => {
  const state = mergeUsageFromText(undefined, ANTIGRAVITY_USAGE);
  assert.ok(state, "expected /usage text to produce usage state");
  const snap = buildUsageSnapshot({
    agentId: "antigravity",
    agentLabel: "Google Antigravity",
    state: state!,
    connected: true,
  });
  assert.equal(
    snap.windows.find((w) => w.id === "antigravity-gemini-weekly")?.percentage,
    9,
  );
  assert.equal(
    snap.windows.find((w) => w.id === "antigravity-claude-gpt-weekly")?.percentage,
    0,
  );
});

console.log("\nsession/prompt result (the only usage Grok reports)");

check("Grok: _meta token counts, no usage_update anywhere", () => {
  // Real Grok 0.2.104 turn result.
  const tokens = extractTurnTokens({
    result: {
      stopReason: "end_turn",
      _meta: {
        totalTokens: 12759,
        modelId: "grok-4.5",
        inputTokens: 12729,
        outputTokens: 29,
        cachedReadTokens: 2816,
      },
    },
  });
  assert.deepEqual(tokens, {
    input: 9913,
    output: 29,
    cached: 2816,
    cacheCreation: null,
    reasoning: null,
    total: 12759,
  });
});

check("Claude / OpenCode: standard PromptResponse.usage", () => {
  const tokens = extractTurnTokens({
    result: {
      stopReason: "end_turn",
      usage: {
        inputTokens: 2,
        outputTokens: 4,
        cachedReadTokens: 0,
        cachedWriteTokens: 38061,
        totalTokens: 38067,
      },
    },
  });
  assert.equal(tokens?.input, 2);
  assert.equal(tokens?.total, 38067);
  assert.equal(tokens?.cacheCreation, 38061);
});

check("ACP usage_update naming: cache_creation_input_tokens", () => {
  const tokens = extractTurnTokens({
    result: {
      stopReason: "end_turn",
      usage: {
        input_tokens: 30,
        output_tokens: 6,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 120,
      },
    },
  });
  assert.equal(tokens?.cached, 900);
  assert.equal(tokens?.cacheCreation, 120);
});

check("Codex: _meta.quota.token_count naming (cachedInputTokens)", () => {
  const tokens = extractTurnTokens({
    result: {
      stopReason: "end_turn",
      usage: { totalTokens: 14201, inputTokens: 4212, outputTokens: 5 },
      _meta: {
        quota: {
          token_count: {
            totalTokens: 14201,
            inputTokens: 4212,
            cachedInputTokens: 9984,
            outputTokens: 5,
            reasoningOutputTokens: 0,
          },
        },
      },
    },
  });
  assert.equal(tokens?.cached, 9984);
  assert.equal(tokens?.total, 14201);
});

check("a session/update notification is not mistaken for a turn result", () => {
  assert.equal(
    extractTurnTokens({
      method: "session/update",
      params: { update: { sessionUpdate: "usage_update", used: 1, size: 2 } },
    }),
    null
  );
});

check("Grok _x.ai/session_notification turn_completed.usage", () => {
  // Live capture from grok agent stdio 0.2.104
  const tokens = extractTurnTokens({
    method: "_x.ai/session_notification",
    params: {
      sessionId: "s1",
      update: {
        sessionUpdate: "turn_completed",
        usage: {
          inputTokens: 12826,
          outputTokens: 37,
          totalTokens: 12863,
          cachedReadTokens: 2816,
          reasoningTokens: 32,
        },
      },
    },
  });
  assert.equal(tokens?.input, 10010);
  assert.equal(tokens?.output, 37);
  assert.equal(tokens?.cached, 2816);
  assert.equal(tokens?.reasoning, 32);
  assert.equal(tokens?.total, 12863);
});

check("Grok nested _meta.usage session snapshot is not this turn", () => {
  // Live capture (grok-build, session-1793715015013): sibling fields are this
  // turn; `_meta.usage` is the whole-dialog running total (numTurns=234).
  const tokens = extractTurnTokens({
    result: {
      stopReason: "end_turn",
      _meta: {
        totalTokens: 119936,
        modelId: "source-eb6e68d5c47ab23e/deepseek-v4.1-flash",
        inputTokens: 119291,
        outputTokens: 645,
        cachedReadTokens: 119168,
        reasoningTokens: 0,
        usage: {
          inputTokens: 25361233,
          outputTokens: 297922,
          totalTokens: 25659155,
          cachedReadTokens: 25164672,
          cacheCreationTokens: 0,
          reasoningTokens: 0,
          modelCalls: 234,
          numTurns: 234,
        },
      },
    },
  });
  assert.equal(tokens?.output, 645, "must not take the 297922 session total");
  assert.equal(tokens?.cached, 119168);
  assert.equal(tokens?.total, 119936);
  assert.equal(tokens?.input, 123, "Grok input is fresh: 119291 − 119168 cache");
});

check("OpenCode PromptResponse.usage stays a per-turn split", () => {
  const tokens = extractTurnTokens({
    result: {
      stopReason: "end_turn",
      usage: {
        inputTokens: 5376,
        outputTokens: 527,
        totalTokens: 152452,
        thoughtTokens: 2677,
        cachedReadTokens: 143872,
      },
    },
  });
  assert.equal(tokens?.input, 5376);
  assert.equal(tokens?.output, 527);
  assert.equal(tokens?.cached, 143872);
  assert.equal(tokens?.reasoning, 2677);
});

check("usage_update stays authoritative for contextUsed", () => {
  const withUpdate = mergeUsageFromAcp(undefined, {
    params: { update: { sessionUpdate: "usage_update", used: 500, size: 200000 } },
  });
  const after = mergeUsageFromPromptResult(withUpdate!, {
    result: { usage: { inputTokens: 9, outputTokens: 1, totalTokens: 10 } },
  });
  assert.equal(after?.contextUsed, 500, "turn total must not clobber usage_update");
  assert.equal(after?.turnTokens?.total, 10);
});

check("with no usage_update, the turn total seeds contextUsed", () => {
  const grok = mergeUsageFromPromptResult(undefined, {
    result: { _meta: { totalTokens: 12759, inputTokens: 12729, outputTokens: 29 } },
  });
  assert.equal(grok?.contextUsed, 12759);
  assert.equal(contextReading(grok!).used, null, "a seeded turn does not measure the window");
  const limit = applyModelContextSize(grok!, 50000)!;
  assert.equal(contextReading(limit).pct, null);
  assert.equal(contextReading(limit).modelLimit, true);
  const live = mergeUsageFromAcp(limit, {params:{update:{sessionUpdate:"usage_update", used:12500}}})!;
  assert.equal(contextReading(live).pct, 25);
  const actual = mergeUsageFromAcp(live, {params:{update:{sessionUpdate:"usage_update", used:0, size:250000}}})!;
  assert.equal(contextReading(actual).pct, 0);
  assert.equal(contextReading(actual).modelLimit, false);
  for (const value of [-1, 0.5, NaN, Infinity]) {
    assert.equal(contextReading({...actual,contextSize:value}).pct,null);
    assert.equal(contextReading({...actual,contextUsed:value}).used,null);
  }
});

console.log("\nGrok account weekly credits (_x.ai/billing / TUI /usage)");

check("parses live _x.ai/billing shape", () => {
  const parsed = parseGrokBilling({
    config: {
      creditUsagePercent: 5,
      currentPeriod: {
        type: "USAGE_PERIOD_TYPE_WEEKLY",
        start: "2026-07-24T16:12:39.595605+00:00",
        end: "2026-07-31T16:12:39.595605+00:00",
      },
      billingPeriodEnd: "2026-07-31T16:12:39.595605+00:00",
    },
    subscription_tier: "SuperGrok",
  });
  assert.ok(parsed);
  assert.equal(parsed!.tier, "SuperGrok");
  assert.equal(parsed!.windows.length, 1);
  assert.equal(parsed!.windows[0].id, "weekly");
  assert.equal(parsed!.windows[0].percentage, 5);
  assert.ok(parsed!.windows[0].detail?.toLowerCase().includes("reset"));
});

check("creditUsagePercent 1.0 is 1% used, not a 100% fraction", () => {
  // Captured 2026-10-03 from `_x.ai/billing` while the Usage panel showed 100%.
  const parsed = parseGrokBilling({
    config: {
      creditUsagePercent: 1.0,
      currentPeriod: {
        type: "USAGE_PERIOD_TYPE_WEEKLY",
        start: "2026-09-26T12:09:03.306900+00:00",
        end: "2026-10-03T12:09:03.306900+00:00",
      },
      billingPeriodEnd: "2026-10-03T12:09:03.306900+00:00",
    },
    subscription_tier: "SuperGrok",
  });
  assert.equal(parsed!.windows[0].percentage, 1);
});

check("creditUsagePercent 0 and 100 stay at the ends of the bar", () => {
  assert.equal(
    parseGrokBilling({ config: { creditUsagePercent: 0 } })!.windows[0].percentage,
    0
  );
  assert.equal(
    parseGrokBilling({ config: { creditUsagePercent: 100 } })!.windows[0].percentage,
    100
  );
});

check("parses TUI Weekly limit text fallback", () => {
  const rows = parseGrokCostText(
    "Weekly limit: 5%\nNext reset: August 1, 01:12"
  );
  assert.equal(rows[0]?.id, "weekly");
  assert.equal(rows[0]?.percentage, 5);
  assert.ok(rows[0]?.detail?.includes("August 1"));
});

check("mergeGrokBilling paints a weekly row for grok-build snapshot", () => {
  const state = mergeGrokBilling(undefined, {
    config: {
      creditUsagePercent: 5,
      currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-07-31T16:12:39Z" },
    },
    subscription_tier: "SuperGrok",
  });
  const snap = buildUsageSnapshot({
    agentId: "grok-build",
    agentLabel: "Grok Build",
    state: state!,
    connected: true,
  });
  const weekly = snap.windows.find((w) => w.id === "weekly");
  assert.ok(weekly, "expected weekly row");
  assert.equal(weekly!.percentage, 5);
});

console.log("\nsession/ready context ceiling");

check("applies a model ceiling, but a live usage_update owns the number", () => {
  const applied = applyModelContextSize(undefined, 500000);
  assert.equal(applied?.contextSize, 500000);
  // A model switch must be able to replace a model-derived size…
  assert.equal(applyModelContextSize(applied!, 123)?.contextSize, 123);
  assert.equal(applyModelContextSize(applied!, undefined)?.contextSize, null);
  const ignored = mergeUsageFromAcp(applied!, {params:{update:{sessionUpdate:"usage_update",size:-1,used:-3}}})!;
  assert.equal(ignored.contextSize, 500000);
  assert.equal(ignored.contextSizeSource, "model");
  assert.equal(ignored.contextUsed,null);
  assert.equal(applyModelContextSize(undefined, 0), null, "0 is not a ceiling");
  assert.equal(applyModelContextSize(undefined, null), null);
  // …but never a size the agent measured itself.
  const live = { ...applied!, contextSizeSource: "usage" as const };
  assert.equal(applyModelContextSize(live, 123), null, "live usage_update wins");
});

console.log("\nsnapshot rendering");

check("Grok shows a real meter from set-up size + turn result", () => {
  let state = applyModelContextSize(undefined, 500000)!;
  state = mergeUsageFromPromptResult(state, {
    result: { _meta: { totalTokens: 12759, inputTokens: 12729, outputTokens: 29, cachedReadTokens: 2816 } },
  })!;
  const snap = buildUsageSnapshot({
    agentId: "grok-build",
    agentLabel: "Grok Build",
    state,
    connected: true,
  });
  const ctx = snap.windows.find((w) => w.id === "context");
  assert.equal(ctx?.percentage, 2.6, "12759/500000 = 2.6%");
  assert.equal(
    snap.windows.find((w) => w.id === "last-turn"),
    undefined,
    "Last turn is not shown"
  );
  assert.ok(
    !snap.windows.some((w) => w.detail === "Waiting for agent usage_update"),
    "no stale placeholder row"
  );
});

check("Grok later calls overwrite contextUsed (not seed-once)", () => {
  const mk = (input: number, cacheRead: number, output: number) =>
    parseGrokCallUsage({
      method: "_x.ai/session_notification",
      params: {
        update: {
          sessionUpdate: "response_completed",
          usage: {
            input_tokens: input,
            cache_read_input_tokens: cacheRead,
            cache_creation_input_tokens: 0,
            output_tokens: output,
            reasoning_tokens: 0,
          },
        },
      },
    })!;
  const first = mk(1000, 2000, 10);
  const second = mk(1500, 8000, 20);
  let accum = mergeGrokCallUsage(undefined, first);
  let state = applyGrokLiveContext(undefined, grokTurnUsageToTurnTokens(accum)!);
  assert.equal(state.contextUsed, 3000, "creates state when none exists; 1000+2000");
  accum = mergeGrokCallUsage(accum, second);
  state = applyGrokLiveContext(state, grokTurnUsageToTurnTokens(accum)!);
  assert.equal(state.contextUsed, 9500, "later call must overwrite, not keep 3000");
  const snap = buildUsageSnapshot({
    agentId: "grok-build",
    agentLabel: "Grok Build",
    state: applyModelContextSize(state, 200000) ?? state,
    connected: true,
  });
  assert.equal(snap.windows.find((w) => w.id === "context")?.percentage, 4.8);
});

check("buildTurnStats derives TTFT and both speeds from local timings", () => {
  const tokens = extractTurnTokens({
    result: { _meta: { totalTokens: 12759, inputTokens: 12729, outputTokens: 29, cachedReadTokens: 2816 } },
  })!;
  const sent = 1_000_000;
  const stats = buildTurnStats(tokens, {
    sentAt: sent,
    firstChunkAt: sent + 1200,
    endedAt: sent + 1200 + 5000,
  });
  assert.equal(stats.ttftMs, 1200, "TTFT = first chunk − send");
  assert.equal(stats.durationMs, 5000, "generation window = end − first chunk");
  assert.equal(tokens.input, 9913, "Grok input is fresh (cache netted out)");
  assert.ok(Math.abs(stats.outputTps! - 5.8) < 0.01, `29 out / 5s ≈ 5.8 tok/s, got ${stats.outputTps}`);
  assert.ok(Math.abs(stats.ppTps! - 10607.5) < 0.01, `billed prompt 12729 / 1.2s, got ${stats.ppTps}`);
});

check("OpenCode thoughtTokens count toward tok/s, Grok reasoning already in output does not", () => {
  assert.equal(
    generatedOutputTokens({
      input: 5376,
      output: 527,
      cached: 143872,
      cacheCreation: null,
      reasoning: 2677,
      total: 152452,
    }),
    3204,
  );
  assert.equal(
    generatedOutputTokens({
      input: 10010,
      output: 37,
      cached: 2816,
      cacheCreation: null,
      reasoning: 32,
      total: 12863,
    }),
    37,
  );
});

check("buildTurnStats pairs output with decodeMs, not the tool-wait wall", () => {
  const stats = buildTurnStats(
    { input: 100, output: 100, cached: 0, cacheCreation: null, reasoning: null, total: 200 },
    {
      sentAt: 0,
      firstChunkAt: 1_000,
      endedAt: 11_000,
      decodeMs: 2_000,
    }
  );
  assert.equal(stats.durationMs, 10_000, "wall clock still first-chunk → end");
  assert.ok(Math.abs(stats.outputTps! - 50) < 0.01, `100 out / 2s decode, got ${stats.outputTps}`);
});

check("measureTurnDecodeMs skips tool waits between steps", () => {
  const sid = "s1";
  const events: SessionEvent[] = [
    { type: "user_message", sessionId: sid, text: "go", createdAt: "2026-01-01T00:00:00.000Z" },
    { type: "thought", sessionId: sid, text: "…", createdAt: "2026-01-01T00:00:01.000Z" },
    {
      type: "tool_call",
      sessionId: sid,
      text: "read",
      createdAt: "2026-01-01T00:00:02.000Z",
      completedAt: "2026-01-01T00:00:12.000Z",
    },
    { type: "assistant_message", sessionId: sid, text: "done", createdAt: "2026-01-01T00:00:12.000Z" },
  ];
  const endedAt = Date.parse("2026-01-01T00:00:15.000Z");
  assert.equal(measureTurnDecodeMs(events, sid, endedAt), 4_000);
});

check("tokenBuckets treats input as fresh and keeps cache write", () => {
  const grok = tokenBuckets({
    input: 123,
    output: 645,
    cached: 119168,
    cacheCreation: 0,
    reasoning: 0,
    total: 119936,
  });
  assert.equal(grok.uncachedInputTokens, 123);
  assert.equal(grok.cacheReadTokens, 119168);
  assert.equal(grok.outputTokens, 645);
  const oc = tokenBuckets({
    input: 2,
    output: 4,
    cached: 0,
    cacheCreation: 38061,
    reasoning: null,
    total: 38067,
  });
  assert.equal(oc.uncachedInputTokens, 2);
  assert.equal(oc.cacheWriteTokens, 38061);
});

check("buildTurnStats keeps speeds null when timings are missing", () => {
  const tokens = extractTurnTokens({
    result: { usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } },
  })!;
  const stats = buildTurnStats(tokens, { sentAt: null, firstChunkAt: null, endedAt: 0 });
  assert.equal(stats.ttftMs, undefined);
  assert.equal(stats.outputTps, undefined);
  assert.equal(stats.ppTps, undefined);
  assert.equal(stats.input, 10);
});

check("cumulativeFromEvents sums per-turn stats per dialog only", () => {
  const mk = (id: string, stats: unknown) =>
    ({ type: "assistant_message", sessionId: id, text: "x", createdAt: "2026-01-01T00:00:00Z", turnStats: stats }) as any;
  const events = [
    mk("s1", { input: 100, output: 10, cached: 5 }),
    mk("s2", { input: 999, output: 999 }),
    mk("s1", { input: 50, output: 5, reasoning: 2 }),
    mk("s1", null),
    { type: "user_message", sessionId: "s1", text: "hi", createdAt: "2026-01-01T00:00:00Z" },
  ];
  const sum = cumulativeFromEvents(events as any, "s1");
  assert.deepEqual(sum, { input: 150, output: 15, cached: 5, reasoning: 2, turns: 2 });
  assert.equal(cumulativeFromEvents(events as any, "s3"), null);
});

check("session-total and last-turn rows are not shown", () => {
  const state: any = {
    ...emptySessionUsage(),
    turnTokens: { input: 12729, output: 29, cached: 2816, reasoning: null, total: 12759 },
    lastTurnStats: {
      input: 12729,
      output: 29,
      cached: 2816,
      reasoning: null,
      total: 12759,
      ttftMs: 1200,
      durationMs: 5000,
      outputTps: 5.8,
      ppTps: 10607.5,
    },
  };
  const snap = buildUsageSnapshot({
    agentId: "grok-build",
    agentLabel: "Grok Build",
    state,
    connected: true,
    cumulative: { input: 25_458, output: 58, cached: 5632, reasoning: 0, turns: 2 },
  });
  assert.equal(snap.windows.find((w) => w.id === "session-total"), undefined);
  assert.equal(snap.windows.find((w) => w.id === "last-turn"), undefined);
  assert.ok(!snap.windows.some((w) => w.kind === "tokens"));
});

check("formatTurnStatsTag renders the reply-footer line, null without stats", () => {
  assert.equal(formatTurnStatsTag(null), null);
  assert.equal(formatTurnStatsTag({}), null);
  const tag = formatTurnStatsTag({
    input: 12729,
    output: 29,
    cached: 2816,
    reasoning: null,
    total: 12759,
    ttftMs: 1200,
    outputTps: 5.8,
  });
  assert.equal(tag, "13K in · 29 out · 2.8K cached · TTFT 1.2s · 5.8 tok/s out");
});

check("Claude with no rate_limit_event shows no empty limit rows", () => {
  const state = mergeUsageFromAcp(undefined, {
    params: {
      update: {
        sessionUpdate: "usage_update",
        used: 38067,
        size: 1000000,
        cost: { amount: 0.229013, currency: "USD" },
      },
    },
  })!;
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state,
    connected: true,
  });
  assert.ok(
    !snap.windows.some((w) => w.kind === "rate_limit"),
    "limit rows must be omitted until the agent reports them"
  );
  assert.ok(
    snap.windows.some((w) => w.id === "cost" && w.detail?.includes("0.229")),
    "cost row missing"
  );
  // The plan-limits explainer note was retired with the dead rows; with real
  // data present the footer stays quiet.
  assert.equal(snap.note, null);
});

check("a warmed-but-unused session says what to do, not 'waiting'", () => {
  // Exactly the reported state: Claude connected, agent warmed, zero turns sent,
  // user hit refresh (which stamps refreshedAt + source but carries no data).
  const state = {
    ...emptySessionUsage(),
    refreshedAt: new Date().toISOString(),
    source: "manual refresh",
  };
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state,
    connected: true,
  });
  const ctx = snap.windows.find((w) => w.id === "context");
  assert.equal(ctx?.detail, "Send a message to fill this in");
  // A bare "Source: manual refresh" told the user nothing about why it is empty.
  assert.doesNotMatch(snap.note ?? "", /Source: manual refresh/);
  assert.match(snap.note ?? "", /Send a message/);
});

check("real data still wins over the hint", () => {
  const state = mergeUsageFromAcp(undefined, {
    params: { update: { sessionUpdate: "usage_update", used: 124299, size: 1000000 } },
  })!;
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state: { ...state, source: "manual refresh" },
    connected: true,
  });
  assert.equal(snap.windows.find((w) => w.id === "context")?.percentage, 12.4);
  // Source chains no longer surface in the footer (it is one short line);
  // with real data present there is no hint either.
  assert.equal(snap.note, null);
});

check("a reported limit still renders", () => {
  const state = mergeUsageFromAcp(undefined, {
    params: {
      update: {
        sessionUpdate: "usage_update",
        used: 20,
        size: 100,
        _meta: { "_claude/rateLimit": { rateLimitType: "seven_day", utilization: 12 } },
      },
    },
  })!;
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state,
    connected: true,
  });
  const weekly = snap.windows.find((w) => w.id === "weekly");
  assert.equal(weekly?.percentage, 12);
});

check("engine quota rows merge into Usage; own family falls back per slot (2026-11-11)", () => {
  const snap = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state: emptySessionUsage(),
    connected: true,
    engineQuota: [
      {
        provider: "grok",
        name: "Grok (SuperGrok)",
        windows: [
          {
            name: "7 days",
            used: 15,
            remaining: 85,
            resetsAt: "2026-10-24T12:09:03.306Z",
          },
        ],
      },
      {
        provider: "claude",
        name: "Claude",
        windows: [{ name: "5 hours", used: 10, remaining: 90 }],
      },
      { provider: "deepseek", name: "DeepSeek", windows: [], balance: "12.50" },
    ],
  });
  const grok = snap.windows.find((w) => w.id === "engine:grok:7 days");
  assert.equal(grok?.percentage, 15);
  assert.match(grok?.detail ?? "", /剩 85%/);
  // 原生探针一行都没有时（回合进行中 /status 被拒、会话挂起），own-family
  // 引擎行就是本会话订阅的唯一读数——显示，不再整族跳过。
  const own = snap.windows.find((w) => w.id === "engine:claude:5 hours");
  assert.equal(own?.percentage, 10);
  const balance = snap.windows.find((w) => w.id === "engine:deepseek:balance");
  assert.equal(balance?.detail, "余额 12.50");
  assert.doesNotMatch(snap.note ?? "", /Send a message/);

  // 原生行盖住的槽位引擎让位（同槽位不重复）。
  const withNative = buildUsageSnapshot({
    agentId: "claude-code",
    agentLabel: "Claude Code",
    state: {
      ...emptySessionUsage(),
      windows: {
        "five-hour": {
          id: "five-hour",
          label: "5-hour limit",
          percentage: 42,
          detail: null,
          kind: "rate_limit",
        },
      },
    },
    connected: true,
    engineQuota: [
      {
        provider: "claude",
        name: "Claude",
        windows: [
          { name: "5 hours", used: 10, remaining: 90 },
          { name: "7 days", used: 30, remaining: 70 },
        ],
      },
    ],
  });
  assert.ok(withNative.windows.some((w) => w.id === "five-hour"));
  assert.ok(
    !withNative.windows.some((w) => w.id === "engine:claude:5 hours"),
    "covered slot must not duplicate",
  );
  assert.ok(
    withNative.windows.some((w) => w.id === "engine:claude:7 days"),
    "uncovered slot is filled by the engine row",
  );
});

console.log(`\n${passed} checks passed.`);
