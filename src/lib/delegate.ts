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
  const m = line.match(/(?:^|[^A-Za-z0-9._@-])@([^\s@]*)$/);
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
    return c.modelId ? 200 : 300;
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

export function filterSubagentCandidates(
  snapshot: RoutingSnapshot | null,
  fallbackAgents: AgentConfig[],
  recentPicks: RecentSubagentPick[],
  rawQuery: string,
): SubagentCandidate[] {
  const sourceLabelMap = new Map<string, string>();
  for (const s of snapshot?.sources ?? []) {
    const label = s.label ?? s.host ?? s.id;
    sourceLabelMap.set(s.id, label);
    for (const alias of s.ids) sourceLabelMap.set(alias, label);
  }

  const agentLabelMap = new Map<string, string>();
  for (const a of fallbackAgents) agentLabelMap.set(a.id, a.label);
  for (const a of snapshot?.agents ?? []) agentLabelMap.set(a.agentId, a.label);

  const disabledAgents = new Set(
    (snapshot?.settings.agents ?? []).filter((r) => r.disabled).map((r) => r.agentId),
  );

  const seenKeys = new Set<string>();
  const presetItems: SubagentCandidate[] = [];
  const allItems: SubagentCandidate[] = [];

  // 1. Saved presets (default first)
  const presets = [...(snapshot?.settings.presets ?? [])];
  const defaultId = snapshot?.settings.defaultPresetId ?? null;
  presets.sort((a, b) => (a.id === defaultId ? -1 : b.id === defaultId ? 1 : 0));

  for (const p of presets) {
    if (disabledAgents.has(p.agentId)) continue;
    const key = `${p.agentId}::${p.modelId ?? ""}`;
    seenKeys.add(key);
    const { modelText, sourceText } = splitModelDisplay(p.modelId, sourceLabelMap);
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
    if (disabledAgents.has(r.agentId)) continue;
    const key = `${r.agentId}::${r.modelId ?? ""}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const { modelText, sourceText } = splitModelDisplay(r.modelId, sourceLabelMap);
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
  const agentSources = snapshot?.agents.length
    ? snapshot.agents.filter((a) => a.enabled && !disabledAgents.has(a.agentId))
    : fallbackAgents
        .filter((a) => a.enabled && !disabledAgents.has(a.id))
        .map((a) => ({
          agentId: a.id,
          label: a.label,
          enabled: a.enabled,
          models: (cachedCapabilitiesFor(a.id)?.models ?? []).map((m) => ({
            id: m.id,
            label: m.label,
            sourceId: null as string | null,
            allowed: true,
          })),
        }));

  for (const agent of agentSources) {
    // Agent default entry
    const defaultKey = `${agent.agentId}::`;
    if (!seenKeys.has(defaultKey)) {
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
      if (m.allowed === false) continue;
      const key = `${agent.agentId}::${m.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const { modelText, sourceText } = splitModelDisplay(m.id, sourceLabelMap);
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
  const inserted = `\uFFFC${needsSpaceAfter ? " " : ""}`;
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

/** Keep only bindings whose `@alias` still appears in the draft. */
export function pruneMentionBindings(
  draft: string,
  bindings: SubagentMentionBinding[],
): SubagentMentionBinding[] {
  if (bindings.length === 0) return bindings;
  return bindings.filter((b) => draft.includes(`@${b.alias}`));
}

/** Remove `@alias` (and an optional trailing space) from the draft. */
export function removeMentionFromDraft(draft: string, alias: string): string {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return draft.replace(new RegExp(`@${escaped} ?`, "g"), "");
}

/**
 * Append a compact, unambiguous structured routing hint for the parent agent
 * when the user attached one or more subagent target pills.
 */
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
  return `${text.trimEnd()}\n\n[Marionette subagent targets selected by the user — pass these exact parameters to marionette_delegate_task when delegating:\n${lines.join("\n")}]`;
}

export function formatSubtaskDuration(ms: number): string {
  if (ms < 1000) return "0:00";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}:${r.toString().padStart(2, "0")}`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}
