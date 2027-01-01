import type { BridgeModel } from "./api";
import { bridgeSwitchNeedsRestart, nativeBridgeModelId } from "./bridgeRouting";

export type ModelChoice = { shared: BridgeModel } | { native: string | null };
type Binding = Pick<BridgeModel, "entryId" | "modelId">;
type Actions = {
  bind: (binding: Binding | null) => Promise<void>;
  updateLive: (modelId: string) => Promise<boolean>;
  restart: () => Promise<boolean>;
};

/** A process-wide source must be committed before restarting. A live switch
 * must also be acknowledged by the adapter. Do not commit preferences or
 * let a queued prompt through between those two steps. */
export async function applyModelChoice(
  agentId: string,
  previous: Binding | null,
  choice: ModelChoice,
  live: { currentModel: string | null; models: ReadonlyArray<{ id: string }> } | null,
  actions: Actions,
): Promise<"unchanged" | "updated" | "restart" | "rejected" | "restore-failed"> {
  const next = "shared" in choice ? choice.shared : null;
  const target = "native" in choice ? choice.native : nativeBridgeModelId(agentId, choice.shared.modelId);
  const changeBinding = previous?.entryId !== next?.entryId || previous?.modelId !== next?.modelId;
  const processBound = bridgeSwitchNeedsRestart(agentId);
  if (!changeBinding && (live?.currentModel === target || (next && !live))) return "unchanged";

  if (changeBinding) await actions.bind(next && { entryId: next.entryId, modelId: next.modelId });
  const restart = !target || (changeBinding && processBound) ||
    (!!next && !!live?.models.length && !live.models.some(model => model.id === target));
  try {
    if (!target || restart) {
      if (await actions.restart()) return "restart";
    } else if (await actions.updateLive(target)) return "updated";
  } catch (error) {
    if (changeBinding) {
      try { await actions.bind(previous); }
      catch { return "restore-failed"; }
    }
    throw error;
  }
  if (changeBinding) {
    try { await actions.bind(previous); }
    catch { return "restore-failed"; }
  }
  return "rejected";
}
