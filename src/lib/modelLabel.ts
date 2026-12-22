import type { ModelDef } from "./types";

/**
 * Display-only cleanup for ACP labels — model names, their menu group, and
 * effort tiers. Wire ids stay untouched for set_model / prefs.
 *
 * Structural heuristics (not per-model tables) so ACP label churn does not require
 * a Marionette release each time.
 */

function firstSegment(text: string): string {
  return text
    .split(/[·•●|]/)[0]
    ?.split(/\s+[—–-]\s+\$/)[0]
    ?.split(/\s+\$/)[0]
    ?.trim() ?? text.trim();
}

function stripNoise(text: string): string {
  let s = firstSegment(text);
  // Context / pricing / marketing tails
  s = s.replace(/\s+with\s+\d[\d.]*\s*[kKmM]?\s*context\b.*$/i, "");
  s = s.replace(/\s+\(?\d[\d.]*\s*[kKmM]\s*context\)?\s*$/i, "");
  s = s.replace(/\s+\d[\d.]*k?\s*context\b.*$/i, "");
  s = s.replace(/\s*\$[\d.,]+(?:\s*\/\s*\w+)?\s*$/i, "");
  // Trailing date stamps on ids/labels: -20250514 or -2024-08-06
  s = s.replace(/-\d{8}$/, "");
  s = s.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  return s.trim();
}

function providerPrefix(text: string): { provider: string; rest: string } | null {
  const idx = text.indexOf("/");
  if (idx > 0 && idx < text.length - 1) {
    return { provider: text.slice(0, idx), rest: text.slice(idx + 1) };
  }
  // zcode-acp-server composes option names as `Provider › Model` (BigModel
  // Coding Plan › GLM-5.3). The group header prints the provider, so the row
  // label must not repeat it.
  const arrow = /^(.+?)\s*›\s*(.+)$/.exec(text);
  if (arrow) return { provider: arrow[1]!.trim(), rest: arrow[2]!.trim() };
  return null;
}

/** Leading `[OpenCode] GLM-5.3` — a Grok catalog `name` tagging the billed host. */
function leadingBracketTag(label: string): { tag: string; rest: string } | null {
  const m = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(label);
  if (!m) return null;
  const tag = m[1]!.trim();
  if (!tag) return null;
  return { tag, rest: m[2]!.trim() };
}

function stripLeadingBracket(label: string): string {
  return leadingBracketTag(label)?.rest || label.trim();
}

/** Humanize common slug tails without maintaining a full catalog. */
function humanizeSlug(slug: string): string {
  let s = slug.trim();
  if (!s) return s;
  // Already spaced / title-ish
  if (/\s/.test(s) && s.length <= 40) return s;
  // A human-authored label with capitals is already display text; do not turn
  // its version hyphen into a space ("GLM-5.3" must stay hyphenated).
  if (/[A-Z]/.test(s)) return s;

  // grok-4.5 → Grok 4.5
  const grok = s.match(/^grok[-_]?([\d.]+(?:[-_][\w.]+)?)$/i);
  if (grok) {
    const rest = grok[1]!.replace(/[-_]/g, " ");
    return `Grok ${rest}`;
  }

  // deepseek-v4.1-flash -> DeepSeek V4.1 Flash
  const deepseek = s.match(/^deepseek[-_](.+)$/i);
  if (deepseek) {
    const rest = deepseek[1]!
      .replace(/[-_]+/g, " ")
      .replace(/\b([a-z])/g, (c) => c.toUpperCase());
    return `DeepSeek ${rest}`;
  }

  const vendor = s.match(/^(gemini|glm|kimi|minimax|mistral|ling|qwen)[-_]?(.+)$/i);
  if (vendor) {
    const names: Record<string, string> = {
      gemini: "Gemini",
      glm: "GLM",
      kimi: "Kimi",
      minimax: "MiniMax",
      mistral: "Mistral",
      ling: "Ling",
      qwen: "Qwen",
    };
    const rest = vendor[2]!
      .replace(/[-_]+/g, " ")
      .replace(/\b([a-z])/g, (c) => c.toUpperCase());
    return `${names[vendor[1]!.toLowerCase()]} ${rest}`;
  }

  // gpt-4o / gpt-5.1-codex-max
  if (/^gpt[-_]/i.test(s) || /^o\d/i.test(s) || /^claude[-_]/i.test(s)) {
    return s
      .replace(/[-_]+/g, " ")
      .replace(/\b([a-z])/g, (c) => c.toUpperCase())
      .replace(/\bGpt\b/g, "GPT")
      .replace(/\bClaude\b/g, "Claude");
  }

  return s;
}

function ellipsize(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return "…";
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Short label for menus / chips. Prefer cleaned ACP label; fall back to id tail.
 */
export function prettyModelLabel(
  model: Pick<ModelDef, "id" | "label" | "description">,
  opts?: { maxLen?: number },
): string {
  const maxLen = opts?.maxLen ?? 40;
  const rawLabel = (model.label || "").trim();
  const rawId = (model.id || "").trim();

  let candidate = rawLabel || rawId;
  candidate = stripLeadingBracket(candidate);
  const fromLabel = providerPrefix(candidate);
  let hadProviderPrefix = Boolean(fromLabel);
  if (fromLabel) candidate = fromLabel.rest;

  const beforeRouteCleanup = candidate;
  candidate = stripBridgeModelNoise(candidate);
  // Engine source/revision ids are routing data, not a human-authored label:
  // humanize the remaining slug instead of preserving `deepseek-v4.1-flash`.
  if (candidate !== beforeRouteCleanup) hadProviderPrefix = false;

  candidate = stripNoise(candidate);

  // If label collapsed to something useless, use id tail
  if (!candidate || candidate.length < 2) {
    const idTail = providerPrefix(rawId)?.rest ?? rawId;
    candidate = stripNoise(idTail);
  }

  // Bare family aliases: prefer description head when richer (Claude)
  if (candidate.length <= 12 && model.description) {
    const head = stripNoise(model.description);
    if (head.length > candidate.length) {
      const cl = candidate.toLowerCase();
      const hl = head.toLowerCase();
      if (hl === cl || hl.startsWith(`${cl} `) || hl.includes(cl)) {
        candidate = head;
      }
    }
  }

  // An explicit ACP label is already display text. Preserve its spelling
  // (GLM-5.3, deepseek-v4-pro); only synthesize a human label from a raw id.
  if (!rawLabel || !hadProviderPrefix) candidate = humanizeSlug(candidate);
  candidate = candidate.replace(/\s{2,}/g, " ").trim();
  return ellipsize(candidate || rawId || "model", maxLen);
}

/** Trailing parenthetical of a display name: "… (Teamo)" → "Teamo". */
function trailingTag(label: string): string | null {
  const m = /\(([^()]*)\)\s*$/.exec(label.trim());
  return m ? m[1]!.trim() : null;
}

/**
 * Backend tags users put in a catalog entry's `name`. Grok publishes a flat
 * catalog (`modelId` + `name`, no endpoint), so these tags are the only signal
 * that says *where* a model runs; they beat the family prefix below.
 */
const BACKEND_TAGS: Array<{ match: RegExp; group: string }> = [
  { match: /^teamo\b/i, group: "Team Router" },
  { match: /^local\b/i, group: "Local" },
  // DSH (pi-ai) composes native labels as `model (provider-name)`; the
  // bridge provider's tag routes those rows under the same group as the
  // grok/opencode `marionette/<id>` path prefix.
  { match: /^marionette\b/i, group: "Marionette" },
];

/** Backend words the group header already prints, matched inside a tag. */
const REDUNDANT_TAG_PARTS = /^(teamo|local|official|marionette)\b/i;

/** Family / vendor prefixes, checked against the catalog key, then the label. */
const FAMILY_GROUPS: Array<{ match: RegExp; group: string }> = [
  { match: /^teamo\b/i, group: "Team Router" },
  { match: /^marionette\b/i, group: "Marionette" },
  // Engine catalog rows reached the agent through the cross-use bridge and
  // carry the registered source's internal id (`source-73800e…/model`) —
  // group them under Marionette instead of printing the hash (2026-11-13).
  { match: /^source-[0-9a-f]{6,}$/i, group: "Marionette" },
  { match: /^opencode\b/i, group: "OpenCode" },
  { match: /^openrouter\b/i, group: "OpenRouter" },
  { match: /^deepseek\b/i, group: "DeepSeek" },
  { match: /^(xai|grok)\b/i, group: "xAI" },
  { match: /^(glm|zai|z\.ai|zhipu)\b/i, group: "Z.AI" },
  // 智谱's domestic platform (open.bigmodel.cn) — the provider ZCode's desktop
  // creates from the "BigModel Coding Plan" template. Its own header, not
  // Z.AI: different host and key type, even though both bill GLM models.
  { match: /^bigmodel\b/i, group: "BigModel" },
  // Grok catalog key `home-qwen-dflash` (hyphen continues). OpenCode's path
  // prefix is the exact segment `home-qwen` and must stay that provider name.
  { match: /^home-qwen[-_]/i, group: "SelfHosted" },
  { match: /^(selfhosted|self-hosted)\b/i, group: "SelfHosted" },
  { match: /^(claude|anthropic)\b/i, group: "Claude" },
  { match: /^(gpt|openai)\b/i, group: "OpenAI" },
  { match: /^(gemini|google)\b/i, group: "Google" },
  { match: /^(kimi|moonshot)\b/i, group: "Kimi" },
  { match: /^minimax\b/i, group: "MiniMax" },
  { match: /^(qwen|alibaba)\b/i, group: "Qwen" },
  { match: /^ornith\b/i, group: "Ornith" },
  { match: /^logfare\b/i, group: "Logfare" },
];

/** Claude ACP offers family aliases (`opus`, `sonnet`, `default`) as model ids. */
const CLAUDE_ALIASES = /^(default|best|opusplan|opus|sonnet|haiku|fable)\b/;

function familyGroup(text: string): string | null {
  const hit = FAMILY_GROUPS.find((rule) => rule.match.test(text.trim()));
  return hit ? hit.group : null;
}

/** Provider path prefix of `provider/model` (pi-ai `provider::model` and
 *  zcode `provider\model`) ids and labels. The `::` form is DSH's native
 *  bridge id (`marionette::<id>`); the `\` form is ZCode's. */
function pathPrefix(model: Pick<ModelDef, "id" | "label">): string | null {
  const leading = (text: string): string => {
    const trimmed = text.trim();
    if (trimmed.includes("::")) return trimmed.split("::")[0]!;
    // Adapter display name (`Provider › Model`) — checked before the path
    // separators because the model half may itself contain `/`.
    if (trimmed.includes("›")) return trimmed.split("›")[0]!;
    // ZCode ids are `provider\model`; the model half can contain `/`
    // (`marionette\zhipu/glm-5.3`), so the backslash wins over the slash.
    if (trimmed.includes("\\")) return trimmed.split("\\")[0]!;
    return trimmed.includes("/") ? trimmed.split("/")[0]! : "";
  };
  const idPart = leading(model.id);
  const labelPart = leading(model.label);
  return (labelPart || idPart).trim() || null;
}

/**
 * Group header for one model row. A flat catalog (Grok: `modelId` + `name`
 * only) has no endpoint field, so the billed host is inferred: a backend tag
 * in the name wins, then a `provider/model` path, then the family prefix of the
 * catalog key (`opencode-go-*`, `zhipu-*`), then a leading `[Provider]` tag,
 * then the label. Agents that already advertise paths keep working.
 */
export function modelProviderGroup(model: Pick<ModelDef, "id" | "label">): string {
  const label = (model.label || "").trim();
  const id = (model.id || "").trim();

  const tag = trailingTag(label);
  const tagged = tag ? BACKEND_TAGS.find((rule) => rule.match.test(tag)) : undefined;
  if (tagged) return tagged.group;

  const path = pathPrefix(model);
  if (path) return familyGroup(path) ?? path;

  if (CLAUDE_ALIASES.test(id.toLowerCase())) return "Claude";

  const fromId = familyGroup(id);
  if (fromId) return fromId;

  const bracket = leadingBracketTag(label);
  if (bracket) {
    const fromTag = familyGroup(bracket.tag);
    if (fromTag) return fromTag;
  }

  return familyGroup(stripLeadingBracket(label)) ?? (bracket ? bracket.tag : "Models");
}

/**
 * Strip routing internals that agents leak into display names: ZCode's
 * `Provider › Model`, Marionette's bridge prefix, engine `source-<hex>/`,
 * and the engine's `:1214` revision suffix. The wire model id is untouched.
 */
function stripBridgeModelNoise(model: string): string {
  let value = model.trim();
  if (!value) return "";
  const arrow = value.lastIndexOf("›");
  if (arrow >= 0) value = value.slice(arrow + 1).trim();
  value = value.replace(
    /^marionette(?:\s+(?:engine|模型共享|model\s+share))?\s*[/\\]\s*/i,
    "",
  );
  while (/^source-[0-9a-f]+\//i.test(value)) {
    value = value.replace(/^source-[0-9a-f]+\//i, "");
  }
  value = value.replace(/:\d{4,}$/, "");
  return value.trim();
}

/** Human model name for a delegated-task card and reply footer. */
export function prettyDelegateModelLabel(
  model: string | null | undefined,
): string {
  const raw = stripBridgeModelNoise(model || "");
  if (!raw) return "";
  const tail = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  return prettyModelLabel(
    { id: tail, label: tail, description: undefined },
    { maxLen: 56 },
  );
}

export type ModelRouteSource = {
  id: string;
  label: string;
  endpoint: string;
};

const EXPLICIT_MODEL_PROVIDERS: Record<string, string> = {
  "opencode-go": "OpenCode Go",
  opencode: "OpenCode",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  glm: "GLM",
  zhipu: "GLM",
  moonshot: "Kimi",
  kimi: "Kimi",
  xai: "xAI",
  grok: "xAI",
  claude: "Claude",
  anthropic: "Claude",
  codex: "ChatGPT",
  openai: "OpenAI",
  gemini: "Google",
  google: "Google",
  copilot: "Copilot",
  ollama: "Ollama",
  logfare: "Logfare",
};

export function modelSourceProviderLabel(source: ModelRouteSource): string | null {
  const endpoint = source.endpoint.trim().toLowerCase();
  if (
    endpoint.includes("opencode.ai") &&
    (endpoint.includes("/inference/go") || endpoint.includes("/zen/go"))
  ) {
    return "OpenCode Go";
  }
  if (endpoint.includes("openrouter.ai")) return "OpenRouter";
  if (endpoint.includes("api.deepseek.com") || endpoint.includes("deepseek.com")) return "DeepSeek";
  if (endpoint.includes("open.bigmodel.cn") || endpoint.includes("api.z.ai")) return "GLM";
  if (endpoint.includes("api.kimi.com") || endpoint.includes("api.moonshot")) return "Kimi";
  if (endpoint.includes("api.x.ai")) return "xAI";
  if (endpoint.includes("ollama.com")) return "Ollama";
  return source.label.trim() || null;
}

function splitModelRoute(modelId: string): { providerId: string; modelPart: string } {
  let id = (modelId || "").trim();
  for (const prefix of ["marionette::", "marionette\\", "marionette/"]) {
    if (id.startsWith(prefix)) {
      id = id.slice(prefix.length);
      break;
    }
  }
  id = id.replace(/^models[/\\]/, "");
  const separators = [id.indexOf("/"), id.indexOf("\\"), id.indexOf("::")].filter(
    (index) => index >= 0,
  );
  if (separators.length === 0) return { providerId: "", modelPart: id };
  const cut = Math.min(...separators);
  const width = id.slice(cut, cut + 2) === "::" ? 2 : 1;
  return { providerId: id.slice(0, cut), modelPart: id.slice(cut + width) };
}

/** Resolve only the provider side of a model route. */
export function modelProviderLabelForId(
  modelId: string | null | undefined,
  sources: readonly ModelRouteSource[] = [],
): string | null {
  const route = splitModelRoute(modelId || "");
  if (route.providerId) {
    const source = sources.find((candidate) => candidate.id === route.providerId);
    if (source) return modelSourceProviderLabel(source);
    if (route.providerId.startsWith("source-")) return null;
    return EXPLICIT_MODEL_PROVIDERS[route.providerId.toLowerCase()] ?? null;
  }
  const inferred = modelProviderGroup({ id: route.modelPart, label: route.modelPart });
  return inferred === "Models" ? null : inferred;
}

function isMarionetteBridgeProvider(provider: string | null | undefined): boolean {
  const normalized = (provider || "").trim().toLowerCase();
  return (
    normalized === "marionette" ||
    normalized === "marionette engine" ||
    normalized === "marionette 模型共享" ||
    normalized === "marionette model share"
  );
}

/** Provider/model route for conversation metadata, with source ids resolved. */
export function modelRouteLabel({
  modelId,
  modelLabel,
  providerLabel,
  sources = [],
}: {
  modelId?: string | null;
  modelLabel?: string | null;
  providerLabel?: string | null;
  sources?: readonly ModelRouteSource[];
}): string {
  const route = splitModelRoute(modelId || "");
  const resolved = modelProviderLabelForId(modelId, sources);
  const explicit = (providerLabel || "").trim();
  let provider = explicit || resolved;
  // The bridge is transport, not where the model is billed. Prefer the real
  // source when we can resolve it; otherwise omit the generic bridge label.
  if (isMarionetteBridgeProvider(provider)) {
    provider = resolved && !isMarionetteBridgeProvider(resolved) ? resolved : null;
  }

  let model = prettyDelegateModelLabel(modelLabel || "");
  if (!model) model = prettyDelegateModelLabel(route.modelPart);
  if (!provider) return model;
  const normalizedProvider = provider.toLowerCase();
  for (const duplicate of [provider, provider.split(" ")[0] || ""]) {
    const prefix = `${duplicate.toLowerCase()} `;
    if (duplicate && normalizedProvider !== "opencode go" && model.toLowerCase().startsWith(prefix)) {
      model = model.slice(prefix.length).trim();
      break;
    }
  }
  return model ? `${provider}/${model}` : provider;
}

/**
 * Menu row label: the display name without the backend words the group header
 * already prints. `claude-opus-4-8 (Teamo)` reads as noise under "Team Router",
 * and `(Official)` under "DeepSeek" — while `(Local, 1M)` keeps its `1M`.
 */
export function modelRowLabel(
  model: Pick<ModelDef, "id" | "label" | "description">,
  maxLen = 40,
): string {
  const label = stripLeadingBracket((model.label || "").trim());
  const tag = trailingTag(label);
  let stripped = label;
  if (tag) {
    const kept = tag
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part && !REDUNDANT_TAG_PARTS.test(part));
    const base = label.replace(/\s*\([^()]*\)\s*$/, "").trim();
    stripped = kept.length > 0 ? `${base} (${kept.join(", ")})` : base;
  }
  return prettyModelLabel({ ...model, label: stripped }, { maxLen });
}

/** Group models by {@link modelProviderGroup}, both axes alphabetical. */
export function groupModelsByProvider(
  models: ModelDef[],
): { provider: string; models: ModelDef[] }[] {
  const map = new Map<string, ModelDef[]>();
  for (const model of models) {
    const provider = modelProviderGroup(model);
    const list = map.get(provider);
    if (list) list.push(model);
    else map.set(provider, [model]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([provider, items]) => ({
      provider,
      models: items
        .slice()
        .sort((x, y) => modelRowLabel(x).localeCompare(modelRowLabel(y))),
    }));
}

/** Composer trigger — tighter budget. */
export function prettyModelTrigger(
  label: string | null | undefined,
  id: string | null | undefined,
): string {
  return prettyModelLabel(
    { id: id || "", label: label || id || "model", description: undefined },
    { maxLen: 22 },
  );
}

/**
 * Closed composer chip. Prefix the catalog/backend when the pretty name does
 * not already say where the model runs — "DeepSeek V4 Pro" from Logfare vs
 * official DeepSeek, so the user can see which key is billed.
 */
export function prettyModelChip(
  model: Pick<ModelDef, "id" | "label" | "description">,
  opts?: { maxLen?: number },
): string {
  const name = prettyModelLabel(model, { maxLen: opts?.maxLen ?? 22 });
  const provider = modelProviderGroup(model);
  if (!provider || provider === "Models") return name;
  if (name.toLowerCase().includes(provider.toLowerCase())) return name;
  return `${provider} · ${name}`;
}

/** Full tooltip text (id + description). */
export function modelTooltip(model: Pick<ModelDef, "id" | "label" | "description">): string {
  return [model.label || model.id, model.description, model.id].filter(Boolean).join("\n");
}

/**
 * Effort-tier label without the axis name the composer already prints above the
 * row. Agents name the axis themselves ("High Effort"), so rendering that label
 * verbatim under an "EFFORT" header repeats the word on every button.
 *
 * Falls back to the wire id, which is what Rust substitutes when a tier arrives
 * with no label at all.
 */
export function prettyEffortLabel(
  label: string | null | undefined,
  id?: string | null,
): string {
  const explicitLabel = (label ?? "").trim();
  const raw = explicitLabel || (id ?? "").trim();
  if (!raw) return "";
  // "Max Effort" → "Max"; a label that is only "Effort" is kept as-is.
  const cleaned = raw.replace(/\s+effort$/i, "").trim() || raw;
  if (!explicitLabel) return cleaned;
  return /^[a-z][a-z0-9_-]*$/i.test(cleaned)
    ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
    : cleaned;
}
