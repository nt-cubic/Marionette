import { expandAcpConfigAttempts } from "./acpSupplements";
import type { BridgeSelection, BridgeModelsResult } from "./api";
import { peekBridgeModels } from "./bridge";
import { bridgeSubmissionModelId, reportsNativeBridgeModel } from "./bridgeRouting";
import { applyRetryModel } from "./delegateRetry";
import { LOCALES, t, translateFor } from "./i18n";
import { RelayRefusal } from "./relayDelivery";
import { expandHiddenProviders, libraryGroups, visibleLibraryGroups, type useModelLibrary } from "./modelLibrary";
import { cachedCapabilitiesFor } from "./capabilityCache";
import { modelRouteLabel, modelRowLabel, type ModelRouteSource } from "./modelLabel";
import { getLastUsedDefaults } from "./recentModels";
import type { AgentConfig, CapabilitySnapshot, ModelDef, Session, SessionComposerPrefs } from "./types";

export type ReviewModel = { id: string; label: string; binding?: BridgeSelection };
export type ReviewRoute = { agentId: string; model?: ReviewModel; mode?: string | null };
export type ReviewAgent = {
  id: string;
  label: string;
  selected?: ReviewModel;
  models: ReviewModel[];
};

/** Render cached choices only. Opening a menu must not wake a CLI or browser. */
type Option = ModelDef & { binding?: BridgeSelection; providerLabel?: string };

export function reviewModels(models: readonly Option[], sources: readonly ModelRouteSource[]) {
  const unique = new Map<string, ReviewModel>();
  const counts = new Map<string, number>();
  for (const model of models) {
    if (!model.id?.trim() || unique.has(model.id)) continue;
    const label = modelRouteLabel({
      modelId: model.id, modelLabel: modelRowLabel(model), providerLabel: model.providerLabel, sources,
    }) || model.id;
    unique.set(model.id, { id: model.id, label, ...(model.binding ? { binding: model.binding } : {}) });
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...unique.values()].map(model =>
    (counts.get(model.label) ?? 0) > 1 ? { ...model, label: model.label + " · " + model.id } : model,
  );
}

type Library = Pick<ReturnType<typeof useModelLibrary>, "preferences" | "sources" | "aliases" | "accounts">;

const codex = (id: string) => id === "codex" || id === "codex-acp";

export function reviewCatalog(
  id: string, native: ModelDef[], bridge: BridgeModelsResult | null, library: Library,
) {
  const { preferences, sources, aliases, accounts } = library;
  // Offer shared entries only where the adapter can verify the route.
  // Native bridge agents report the exact wire id. Codex validates its
  // engine alias in Rust immediately before every prompt.
  const shared = codex(id) || reportsNativeBridgeModel(id) ? bridge : null;
  const groups = native.length || shared?.models.length
    ? libraryGroups(id, native, shared, sources, aliases, accounts) : [];
  const visible = visibleLibraryGroups(groups, expandHiddenProviders(preferences, groups));
  const options: Option[] = [];
  for (const group of visible) {
    for (const row of group.rows) {
      if (row.native) options.push(row.native);
      else if (row.bridge?.entryId === "engine") {
        const { entryId, modelId } = row.bridge;
        options.push({ id: bridgeSubmissionModelId(id, modelId), label: row.label,
          providerLabel: group.label, binding: { entryId, modelId } });
      }
    }
  }
  const models = reviewModels(options, sources);
  const listed = (modelId: string) => groups.some(g => g.rows.some(r =>
    r.native?.id === modelId || (r.bridge && bridgeSubmissionModelId(id, r.bridge.modelId) === modelId)));
  return { models, listed };
}

export function reviewAgents(agents: readonly AgentConfig[], from: string, library: Library): ReviewAgent[] {
  const rank = (id: string) => Number(id.startsWith("web-")) * 2 + Number(id === from);
  return [...agents].sort((a, b) => rank(a.id) - rank(b.id)).map(({ id, label }) => {
    const cached = cachedCapabilitiesFor(id);
    const { models, listed } = reviewCatalog(id, cached?.models ?? [], peekBridgeModels(id), library);
    const modelId = getLastUsedDefaults(id)?.modelId;
    // Respect a hidden native model even if it was the last one used.
    // An unknown saved route stays explicit so preflight can reject stale ids.
    const selected = modelId ? models.find(m => m.id === modelId) ??
      (listed(modelId) ? undefined
        : { id: modelId, label: modelRouteLabel({ modelId, sources: library.sources }) || modelId }) : undefined;
    return { id, label, selected, models };
  });
}

/** Pin the exact model the reader clicked. Never inherit the last conversation's
 * permissions or apply its reasoning setting to a different model. */
export function reviewPrefs(agentId: string, choice: ReviewModel | undefined): SessionComposerPrefs {
  const last = getLastUsedDefaults(agentId);
  const model = choice?.id;
  return {
    ...(model ? { preferredModel: model } : {}),
    ...(model && last && model === last.modelId
      ? { preferredEffort: last.effort, preferredEffortId: last.effortId } : {}),
  };
}

export function isReadOnlyMode(value: string) {
  const mode = value.trim();
  return /^read[-_ ]?only$/i.test(mode) ||
    LOCALES.some(locale => mode === translateFor(locale, "staff.projectModeReadOnly"));
}

/** Configure the new conversation before sending anything or subscribing it.
 * A modes list can include a planning mode which still permits edits. Only
 * advertise read-only when the process actually accepts a read-only mode. */
export async function configureReview(
  agentId: string, model: ReviewModel | undefined, caps: CapabilitySnapshot | null,
  update: (patch: Record<string, unknown>) => Promise<unknown>, active: () => boolean,
): Promise<string | undefined> {
  if (!caps || !active()) throw new Error(t("links.missingTarget"));
  if (model && !(codex(agentId) && model.binding?.entryId === "engine")) {
    const known = caps.currentModel === model.id || caps.models.some(m => m.id === model.id);
    if (!known || !await applyRetryModel({ agentId, modelId: model.id }, caps, update, active)) {
      throw new Error(t("app.modelSyncFailed", { model: model.label }));
    }
  }
  const mode = caps.modes.find(m => isReadOnlyMode(m.id) || isReadOnlyMode(m.label));
  if (!mode) return;
  if (mode.id === caps.currentMode && !codex(agentId)) return mode.id;
  for (const attempt of expandAcpConfigAttempts(agentId, { mode: mode.id }, caps)) {
    if (!active()) throw new Error(t("links.missingTarget"));
    try {
      await update(attempt);
      return mode.id;
    } catch {
      // Another adapter config id may implement the same mode.
    }
  }
  throw new RelayRefusal("links.readOnlyFailed");
}

export function checkReviewSession(route: ReviewRoute, session: Session | undefined) {
  if (session?.agentId !== route.agentId ||
      (route.mode && session.preferredMode !== route.mode) ||
      (route.model && session.preferredModel !== route.model.id)) {
    throw new RelayRefusal("links.targetChanged");
  }
}

/** A queued review keeps the original recipient even across a retry. A changed
 * recipient needs a new user choice. The binding is read back from the host. */
export function checkReviewRoute(
  route: ReviewRoute, session: Session | undefined, binding?: BridgeSelection | null,
) {
  checkReviewSession(route, session);
  const expected = route.model?.binding;
  if (expected && (binding?.entryId !== expected.entryId || binding.modelId !== expected.modelId)) {
    throw new RelayRefusal("links.targetChanged");
  }
}
