import type { zh } from "./fe-v2usage.zh";

export const en = {
  "usageV2.view.label": "View",
  "usageV2.view.cost": "Cost",
  "usageV2.view.tokens": "Tokens",
  "usageV2.view.limits": "Limits",

  "usageV2.status.period": "Last {days} days",
  "usageV2.status.coverage": "Price coverage {pct}",
  "usageV2.status.coverageNone": "Price catalog unavailable",
  "usageV2.status.limit": "Tightest limit {name} {pct}",
  "usageV2.status.limitNone": "No subscription limits available",
  "usageV2.status.stale": "last snapshot",

  "usageV2.hero.session": "Sessions",
  "usageV2.hero.turnsCell": "Turns",
  "usageV2.hero.activeDays": "Active days",
  "usageV2.hero.tokensCell": "Tokens",
  "usageV2.hero.costCell": "Cost",


  "usageV2.more.expand": "Show detailed analysis",
  "usageV2.more.collapse": "Hide detailed analysis",
  "usageV2.more.meta": "Time split, tools and files, rhythm, sessions, per-turn detail, backfill and CSV",

  "usageV2.limits.coverage.title": "Price coverage",
  "usageV2.limits.coverage.meta": "API list-price conversion, not subscription spend",
  "usageV2.limits.coverage.rate": "Coverage",
  "usageV2.limits.coverage.cost": "Converted cost",
  "usageV2.limits.coverage.reported": "Agent reported",
  "usageV2.limits.coverage.peak": "Peak surcharge",
  "usageV2.limits.coverage.unavailable": "No listed price for these models",
  "usageV2.limits.coverage.note": "Unpriced tokens are left out of the money figure; coverage = priced tokens / all tokens.",

  "usageV2.limits.quota.title": "Subscription limits",
  "usageV2.limits.quota.meta": "From the model-sharing engine; without its agent open this may be the last snapshot",
  "usageV2.limits.quota.empty": "No subscription limits available. Open a chat with the agent and its limits show in the right rail.",
  "usageV2.limits.quota.balance": "Balance {balance}",
  "usageV2.limits.quota.resets": "Resets {when}",
  "usageV2.limits.quota.stale": "Last snapshot {when}",
  "usageV2.limits.quota.staleNoWhen": "Last snapshot",

  "usageV2.status.customPrices": "Includes custom prices (estimates); agent-reported cost wins",

  "usageV2.source.custom": "Custom price (estimate)",

  "usageV2.ov.title": "Custom prices and model mapping",
  "usageV2.ov.meta": "Custom prices are estimates; agent-reported cost wins",
  "usageV2.ov.reset": "Clear all",
  "usageV2.ov.note": "Price per million tokens (USD). It only prices the usage the agent did not report itself; reported cost is never overwritten.",
  "usageV2.ov.empty": "No model in this period, and nothing saved yet.",
  "usageV2.ov.col.model": "Model",
  "usageV2.ov.col.alias": "Maps to",
  "usageV2.ov.col.input": "Input",
  "usageV2.ov.col.output": "Output",
  "usageV2.ov.col.cacheRead": "Cache read",
  "usageV2.ov.col.cacheWrite": "Cache write",
  "usageV2.ov.col.filter": "Filter",
  "usageV2.ov.aliasPlaceholder": "e.g. vendor/model",
  "usageV2.ov.aliasAria": "Map {model} to another id",
  "usageV2.ov.filterAria": "Display filter for model {model}",
  "usageV2.ov.filter.all": "All",
  "usageV2.ov.filter.include": "Only",
  "usageV2.ov.filter.exclude": "Hide",
  "usageV2.ov.filterNote": "The filter only changes the model breakdown and shares; period totals still include every model.",

  "usageV2.limits.coverage.customNote": "Money that uses custom prices is an estimate; agent-reported cost stays authoritative and is not overwritten.",

  "usageV2.schedule.action": "Send after reset",
  "usageV2.schedule.prompt": "Text to send at that time",
  "usageV2.schedule.placeholder": "e.g. continue the task we were on",
  "usageV2.schedule.at": "Will join the existing scheduled send at {when}",
  "usageV2.schedule.confirm": "Add scheduled send",
  "usageV2.schedule.hint": "Uses the existing scheduled-send queue; cancel it above the conversation. It never retries automatically.",
  "usageV2.schedule.scheduled": "Added to the scheduled send at {when}",
  "usageV2.schedule.saved": "Reset-send request saved for {when}; it is enqueued once the host wires the schedule hook",
  "usageV2.schedule.saveFailed": "Could not save the reset-send request",
} satisfies Record<keyof typeof zh, string>;
