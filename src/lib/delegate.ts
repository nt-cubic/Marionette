import { prettyModelLabel } from "./modelLabel";
import { cachedCapabilitiesFor } from "./capabilityCache";
import type { AgentConfig } from "./types";
import {
  splitModelDisplay,
  suggestPresetAlias,
  type RecentSubagentPick,
  type RoutingSnapshot,
} from "./subagentPresets";

/** Short aliases used for fuzzy search expansion. */
const SEARCH_ALIASES: Record<string, string[]> = {
  "claude-code": ["cc", "claude"],
  codex: ["gpt", "codex"],
  opencode: ["oc", "opencode"],
  "grok-build": ["grok"],
  deepseek: ["ds", "dsh", "deepseek"],
  zcode: ["zc", "zcode"],
};

export type DelegateToken = {
  /** Inclusive start of `@…` in draft. */
  start: number;
  /** Exclusive end of `@…` in draft (caret position). */
  end: number;
  /** Raw query text after `@`. */
  raw: string;
};

export type SubagentMentionBinding = {
  alias: string;
  agentId: string;
  agentLabel: string;
  modelId: string | null;
  modelLabel: string | null;
  sourceLabel: string | null;
};

export type SubagentCandidate = {
  key: string;
  section: "presets" | "all";
  alias: string;
  agentId: string;
  agentLabel: string;
  modelId: string | null;
  modelLabel: string | null;
  sourceLabel: string | null;
  isDefault?: boolean;
  isPreset?: boolean;
  isRecent?: boolean;
  presetId?: string;
};

/**
 * Detect an active `@query` mention at the caret anywhere in the draft.
 * Triggers at start-of-line, after whitespace, or after CJK/punctuation (e.g. `让@ds`),
 * while ignoring email addresses (`foo@bar`) and escaped `@@`.
 */
export function delegateQueryAtCursor(
  draft: string,
  cursor: number,
): DelegateToken | null {
  if (!draft.includes("@")) return null;
  const before = draft.slice(0, Math.max(0, cursor));
  const lineStart = before.lastIndexOf("\n") + 1;
  const line = before.slice(lineStart);
  const m = line.match(/(?:^|[^A-Za-z0-9._@-])@([^\s@\uFFF9\uFFFC]*)$/);
  if (!m) return null;
  const raw = m[1]!;
  const atOffsetInLine = line.length - raw.length - 1;
  if (atOffsetInLine > 0 && line[atOffsetInLine - 1] === "@") return null;
  return {
    start: lineStart + atOffsetInLine,
    end: cursor,
    raw,
  };
}

function compactStr(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function scoreCandidate(c: SubagentCandidate, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    if (c.isDefault) return 1000;
    if (c.isPreset) return 900;
    if (c.isRecent) return 800;
    // Keep browser sign-in bridges below ready local agents for a bare @.
    return (c.modelId ? 200 : 300) - (c.agentId.startsWith("web-") ? 150 : 0);
  }

  const aliasLower = c.alias.toLowerCase();
  const aliasCompact = compactStr(c.alias);
  const qCompact = compactStr(q);
  const extraAliases = SEARCH_ALIASES[c.agentId] ?? [];
  const haystack = [
    c.alias,
    c.agentId,
    c.agentLabel,
    c.modelId ?? "",
    c.modelLabel ?? "",
    c.sourceLabel ?? "",
    ...extraAliases,
  ]
    .join(" ")
    .toLowerCase();
  const haystackCompact = compactStr(haystack);

  // Split query into loose tokens (supports `@flash`, `@codex/ds`, `@4.1`, `@opencode-go`)
  const tokens = q.split(/[\s/,:_-]+/).filter(Boolean);
  const expandedTokens = tokens.map((tok) => (tok === "ds" ? ["ds", "deepseek"] : [tok]));

  const allMatch = expandedTokens.every((variants) =>
    variants.some(
      (v) =>
        haystack.includes(v) ||
        (v.length >= 2 && haystackCompact.includes(compactStr(v))),
    ),
  );
  if (!allMatch) return -1;

  let score = 100;
  if (aliasLower === q || (qCompact && aliasCompact === qCompact)) score += 500;
  else if (aliasLower.startsWith(q) || (qCompact && aliasCompact.startsWith(qCompact))) score += 320;
  else if (aliasLower.includes(q)) score += 180;

  if (c.modelLabel && c.modelLabel.toLowerCase().includes(q)) score += 140;
  if (c.modelId && c.modelId.toLowerCase().includes(q)) score += 120;
  if (c.sourceLabel && c.sourceLabel.toLowerCase().includes(q)) score += 80;
  if (c.agentLabel.toLowerCase().includes(q) || c.agentId.toLowerCase().includes(q)) score += 60;

  if (c.isDefault) score += 90;
  else if (c.isPreset) score += 70;
  else if (c.isRecent) score += 50;

  return score;
}

/** The installed catalogue is authoritative for availability. A routing
 * snapshot adds delegation policy. Unknown model ids can be valid saved picks
 * from an idle agent, so only explicit denials remove an exact binding. */
export function subagentPolicy(snapshot: RoutingSnapshot | null, ready: ReadonlySet<string>) {
  const rules = new Map(snapshot?.settings.agents.map(rule => [rule.agentId, rule]));
  const disabled = new Set<string>();
  const denied = new Set<string>();
  for (const agent of snapshot?.agents ?? []) {
    if (!agent.enabled) disabled.add(agent.agentId);
    for (const model of agent.models) {
      if (model.allowed === false) denied.add(agent.agentId + "::" + model.id);
    }
  }
  return (id: string, modelId: string | null) => {
    const rule = rules.get(id);
    if (!ready.has(id) || disabled.has(id) || rule?.disabled) return false;
    if (!modelId) return rule?.allowedModels == null;
    if (denied.has(id + "::" + modelId)) return false;
    const key = modelId.replace(/^models\//, "");
    return rule?.allowedModels == null ||
      rule.allowedModels.some(allowed => allowed.replace(/^models\//, "") === key);
  };
}

/** Build once per open picker. Keystrokes only score its in-memory rows. */
export function subagentCatalog(
  snapshot: RoutingSnapshot | null,
  fallbackAgents: AgentConfig[],
  recentPicks: RecentSubagentPick[],
  allowed = subagentPolicy(snapshot, new Set(fallbackAgents.filter(a => a.enabled).map(a => a.id))),
) {
  const sourceLabelMap = new Map<string, string>();
  for (const s of snapshot?.sources ?? []) {
    const label = s.label ?? s.host ?? s.id;
    sourceLabelMap.set(s.id, label);
    for (const alias of s.ids) sourceLabelMap.set(alias, label);
  }

  const agentLabelMap = new Map<string, string>();
  for (const a of fallbackAgents) agentLabelMap.set(a.id, a.label);
  for (const a of snapshot?.agents ?? []) agentLabelMap.set(a.agentId, a.label);

  // Native custom agents frequently publish opaque ids with much clearer
  // localized names. Keep those display names across the main/recent lists.
  const labels = new Map<string, string>();
  const cached = new Map<string, ReturnType<typeof cachedCapabilitiesFor>>();
  for (const agent of snapshot?.agents ?? []) {
    for (const model of agent.models) {
      if (model.label && model.label !== model.id) labels.set(agent.agentId + "::" + model.id, model.label);
    }
  }
  for (const agent of fallbackAgents) {
    if (!agent.enabled) continue;
    const provided = snapshot?.agents.find(row => row.agentId === agent.id);
    if (provided?.models.every(model => model.label && model.label !== model.id)) continue;
    const caps = cachedCapabilitiesFor(agent.id);
    cached.set(agent.id, caps);
    for (const model of caps?.models ?? []) {
      if (model.label && model.label !== model.id) labels.set(agent.id + "::" + model.id, model.label);
    }
  }
  function display(agentId: string, modelId: string | null) {
    const split = splitModelDisplay(modelId, sourceLabelMap);
    if (!modelId) return split;
    const label = labels.get(agentId + "::" + modelId);
    if (label) split.modelText = prettyModelLabel({ id: modelId, label });
    return split;
  }
  const seenKeys = new Set<string>();
  const presetItems: SubagentCandidate[] = [];
  const allItems: SubagentCandidate[] = [];

  // 1. Saved presets (default first)
  const presets = [...(snapshot?.settings.presets ?? [])];
  const defaultId = snapshot?.settings.defaultPresetId ?? null;
  presets.sort((a, b) => (a.id === defaultId ? -1 : b.id === defaultId ? 1 : 0));

  for (const p of presets) {
    if (!allowed(p.agentId, p.modelId)) continue;
    const key = `${p.agentId}::${p.modelId ?? ""}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const { modelText, sourceText } = display(p.agentId, p.modelId);
    presetItems.push({
      key,
      section: "presets",
      alias: p.alias,
      agentId: p.agentId,
      agentLabel: agentLabelMap.get(p.agentId) ?? p.agentId,
      modelId: p.modelId,
      modelLabel: modelText,
      sourceLabel: sourceText,
      isDefault: p.id === defaultId,
      isPreset: true,
      presetId: p.id,
    });
  }

  // 2. Recent picks not already in presets
  for (const r of recentPicks) {
    if (!allowed(r.agentId, r.modelId)) continue;
    const key = `${r.agentId}::${r.modelId ?? ""}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const { modelText, sourceText } = display(r.agentId, r.modelId);
    presetItems.push({
      key,
      section: "presets",
      alias: r.alias || suggestPresetAlias(r.agentId, r.modelId),
      agentId: r.agentId,
      agentLabel: agentLabelMap.get(r.agentId) ?? r.agentId,
      modelId: r.modelId,
      modelLabel: modelText,
      sourceLabel: sourceText,
      isRecent: true,
    });
  }

  // 3. All available Harness × Model combinations
  const reported = snapshot?.agents ?? [];
  const known = new Set(reported.map(agent => agent.agentId));
  const agentSources = [
    ...reported.filter(agent => agent.enabled),
    ...fallbackAgents
        .filter(a => a.enabled && !known.has(a.id))
        .map((a) => ({
          agentId: a.id,
          label: a.label,
          enabled: a.enabled,
          models: (cached.get(a.id)?.models ?? []).map((m) => ({
            id: m.id,
            label: m.label,
            sourceId: null as string | null,
            allowed: true,
          })),
        })),
  ];

  for (const agent of agentSources) {
    // Agent default entry
    const defaultKey = `${agent.agentId}::`;
    if (allowed(agent.agentId, null) && !seenKeys.has(defaultKey)) {
      seenKeys.add(defaultKey);
      allItems.push({
        key: defaultKey,
        section: "all",
        alias: suggestPresetAlias(agent.agentId, null),
        agentId: agent.agentId,
        agentLabel: agent.label,
        modelId: null,
        modelLabel: null,
        sourceLabel: null,
      });
    }
    // Agent models (native + bridged)
    for (const m of agent.models) {
      if (!allowed(agent.agentId, m.id)) continue;
      const key = `${agent.agentId}::${m.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const { modelText, sourceText } = display(agent.agentId, m.id);
      allItems.push({
        key,
        section: "all",
        alias: suggestPresetAlias(agent.agentId, m.id),
        agentId: agent.agentId,
        agentLabel: agent.label,
        modelId: m.id,
        modelLabel: modelText ?? m.label,
        sourceLabel: sourceText ?? (m.sourceId ? sourceLabelMap.get(m.sourceId) ?? m.sourceId : null),
      });
    }
  }

  return { presetItems, allItems };
}

export function filterSubagentCandidates(
  { presetItems, allItems }: ReturnType<typeof subagentCatalog>, rawQuery: string,
): SubagentCandidate[] {
  const scoredPresets = presetItems
    .map((item) => ({ item, score: scoreCandidate(item, rawQuery) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);

  const scoredAll = allItems
    .map((item) => ({ item, score: scoreCandidate(item, rawQuery) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, rawQuery.trim() ? 12 : 8)
    .map((x) => x.item);

  return [...scoredPresets.slice(0, 6), ...scoredAll].slice(0, 14);
}

/** User-created aliases take precedence. Machine ids remain searchable and are
 * available in the title for disambiguating accounts and model revisions. */
export function subagentOption(item: SubagentCandidate, defaultModel: string) {
  const named = !!item.alias && item.alias !== suggestPresetAlias(item.agentId, item.modelId);
  const title = named ? item.alias : item.modelLabel || item.agentLabel;
  const detail = [...new Set([
    item.agentLabel, item.modelLabel ?? defaultModel, item.sourceLabel,
  ].filter(value => value && value !== title))].join(" · ");
  return { title, detail, hint: ["@" + item.alias, item.agentLabel, item.modelId, item.sourceLabel].filter(Boolean).join(" · ") };
}

/** A short model alias can occur on more than one route. Keep one alias per
 * selected route so removing a mention in a later edit removes only that route.
 * The saved presets and the agent/model parameters are never rewritten. */
export function distinctPromptAliases<T extends SubagentMentionBinding>(bindings: T[]): T[] {
  if (bindings.length < 2) return bindings;
  const reserved = new Set(bindings.map(item => item.alias));
  const assigned = new Map<string, string>();
  const counts = new Map<string, number>();
  return bindings.map(item => {
    const route = JSON.stringify([item.alias, item.agentId, item.modelId]);
    let alias = assigned.get(route);
    if (!alias) {
      let n = (counts.get(item.alias) ?? 0) + 1;
      if (n > 1) while (reserved.has(item.alias + "-" + n)) n++;
      alias = n === 1 ? item.alias : item.alias + "-" + n;
      reserved.add(alias);
      assigned.set(route, alias);
      counts.set(item.alias, n);
    }
    return alias === item.alias ? item : { ...item, alias };
  });
}

/** Replace the `@query` token with an inline pill sentinel (`\uFFFC`) + trailing space. */
export function applySubagentMention(
  draft: string,
  start: number,
  end: number,
  candidate: SubagentCandidate,
): { nextDraft: string; nextCaret: number; binding: SubagentMentionBinding } {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const needsSpaceAfter = !after.startsWith(" ") && !after.startsWith("\n");
  // An empty insertion range comes from the start page. Separate the alias
  // from the previous word so it cannot look like an email in the wire text.
  const gap = start === end && before && !/\s$/.test(before) ? " " : "";
  const inserted = `${gap}\uFFFC${needsSpaceAfter ? " " : ""}`;
  const nextDraft = `${before}${inserted}${after}`;
  const nextCaret = before.length + inserted.length;
  return {
    nextDraft,
    nextCaret,
    binding: {
      alias: candidate.alias,
      agentId: candidate.agentId,
      agentLabel: candidate.agentLabel,
      modelId: candidate.modelId,
      modelLabel: candidate.modelLabel,
      sourceLabel: candidate.sourceLabel,
    },
  };
}

/**
 * Append a compact, unambiguous structured routing hint for the parent agent
 * when the user attached one or more subagent target pills.
 */
export const SUBAGENT_HINT_HEADER = "[Marionette subagent targets selected by the user — pass these exact parameters to marionette_delegate_task when delegating:";

export function appendSubagentTargetHints(
  text: string,
  bindings: SubagentMentionBinding[],
): string {
  if (bindings.length === 0) return text;
  const unique: SubagentMentionBinding[] = [];
  const seen = new Set<string>();
  for (const b of bindings) {
    const k = `${b.agentId}::${b.modelId ?? ""}`;
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(b);
  }
  const lines = unique.map((b) =>
    b.modelId
      ? `- ${b.modelLabel ?? b.alias} (${b.agentLabel}) -> agentId: "${b.agentId}", model: "${b.modelId}"`
      : `- ${b.agentLabel} -> agentId: "${b.agentId}" (use default model)`,
  );
  return `${text.trimEnd()}\n\n${SUBAGENT_HINT_HEADER}\n${lines.join("\n")}]`;
}

