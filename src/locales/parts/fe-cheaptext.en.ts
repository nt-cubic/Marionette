import type { zh } from "./fe-cheaptext.zh";

/** English mirror of the cheap text settings fragment. */
export const en = {
  "cheapText.title": "Auxiliary text model",
  "cheapText.lead":
    "Use one small, inexpensive model for session titles, branch names and commit summaries. It runs outside the conversation and is never counted in agent quota totals; with no usable source, titles keep the first message.",
  "cheapText.enable": "Enable auxiliary text generation",
  "cheapText.secModel": "Model",
  "cheapText.secLimits": "Limits",
  "cheapText.source": "Source",
  "cheapText.sourcePlaceholder": "Automatic (ready out of the box)",
  "cheapText.model": "Model",
  "cheapText.modelPlaceholder": "Enter a model id",
  "cheapText.style": "Title style",
  "cheapText.stylePlaceholder": "Optional, e.g. short and action-oriented",
  "cheapText.maxTokens": "Max output tokens",
  "cheapText.timeout": "Timeout (ms)",
  "cheapText.limitsHint":
    "Output is capped at 16-512 tokens and timeout at 1500-30000 ms. Values outside the range are normalized on save.",
  "cheapText.readinessReady": "Credential ready",
  "cheapText.readinessMissing": "No usable key",
  "cheapText.readinessOff": "Off - first-message titles only",
  "cheapText.readinessUnset": "No source or model selected",
  "cheapText.readinessProtocol": "This source cannot be used for auxiliary text",
  "cheapText.savedReady": "Saved configuration is usable",
  "cheapText.savedMissing": "Saved configuration has no key",
  "cheapText.savedUnset": "No configuration saved yet",
  "cheapText.noSources":
    "No selectable sources yet. Add an API key or a custom source in Model settings first.",
  "cheapText.loading": "Loading settings...",
  "cheapText.save": "Save",
  "cheapText.saving": "Saving...",
  "cheapText.saveFailed": "Could not save",
  "cheapText.savedStatus":
    "Saved. The new configuration applies to later titles, branch names and commit summaries.",
  "cheapText.enhanceSec": "Prompt enhancement",
  "cheapText.enhanceEnable": "Enable prompt enhancement",
  "cheapText.enhanceModel": "Rewrite model",
  "cheapText.enhanceFollow": "Follow the auxiliary text model",
  "cheapText.enhanceOff": "Off - the composer hides the enhance button",
  "cheapText.enhanceUnset": "The followed model is not configured yet",
  "cheapText.enhanceReady": "Ready - the composer shows the enhance button",
  "cheapText.enhanceNote":
    "The sparkle button beside the composer rewrites your draft in place into an executable prompt: it clarifies, it does not invent; paths and commands survive verbatim; uncertain details are tagged as assumptions. One click restores the original.",
  "cheapText.enhancePrivacy":
    "Clicking enhance sends the draft to the source above. It never goes through the agent and is never counted in its quota.",
} satisfies Record<keyof typeof zh, string>;
