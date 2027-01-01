import { useEffect, useState } from "react";
import { engineModelImages } from "../lib/api";
import { bridgeCatalogId, imageInputStatus, type ImageInputStatus } from "../lib/imageSupport";
import type { CapabilitySnapshot } from "../lib/types";

/** Only bridged routes need this lookup. Read the local catalog without waking the engine. */
export function useImageInput(
  modelId: string | null | undefined,
  caps: CapabilitySnapshot | null | undefined,
  engineRoute = true,
): ImageInputStatus {
  const bridge = engineRoute && caps?.agentPromptImage !== false ? bridgeCatalogId(modelId) : null;
  const [snapshot, setSnapshot] = useState<{ id: string; flags: Record<string, boolean> } | null>(null);
  useEffect(() => {
    if (!bridge) {
      setSnapshot(null);
      return;
    }
    let active = true;
    void engineModelImages().then(flags => {
      if (active) setSnapshot({ id: bridge, flags });
    }).catch(() => { if (active) setSnapshot(null); });
    return () => { active = false; };
  }, [bridge]);
  return imageInputStatus({
    modelId,
    agentPromptImage: caps?.agentPromptImage,
    modelImages: caps?.modelImages,
    engineImages: bridge && snapshot?.id === bridge ? snapshot.flags : null,
  });
}
