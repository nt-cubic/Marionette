import { listen } from "@tauri-apps/api/event";
import { recallNativeModels, rememberNativeModels, withRememberedNativeModels } from "../lib/nativeModelCache";
import { agentInkStyle } from "../lib/agentInk";
import { BrandMark } from "./BrandMark";
import { previewScene } from "../lib/mockScene";
import { useSoftStyle } from "./soft/softIcons";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ArrowUp, Check, ChevronDown, ChevronRight, Clock, History, Inbox, KeyRound, Maximize2, Minimize2, MoreHorizontal, Plus, RotateCcw, Search, SendHorizontal, Settings2, SlidersHorizontal, Sparkles, Square, Star } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
} from "react";
import {
  clampEffortIdToLiveMenu,
  expandAcpConfigAttempts,
  getAcpSupplement,
  mergeAcpCapabilities,
  modelAssertForEffortRefresh,
  normalizeAgentModeId,
  permissionLevelAutoApproves,
} from "../lib/acpSupplements";
import { formatThrownAcpError } from "../lib/errors";
import { setSessionApproval } from "../lib/browserTabs";
import { decodeMemoDrag, MEMO_DRAG_TYPE, memoSavePaths, memoSaveText } from "../lib/memos";
import { showToast } from "../lib/toast";
import {
  enhancePromptDraft,
  getCheapTextSettings,
  subscribeCheapTextChanged,
  type PromptEnhanceView,
} from "../lib/cheapText";
import { requestOpenSettings } from "../lib/shellActions";
import {
  agentPreflight,
  bridgeBind,
  bridgeGetBinding,
  getSessionCapabilities,
  installAgent,
  isTauriRuntime,
  listAgentCommands,
  listCustomAgents,
  pickFiles,
  readClipboardFiles,
  readImageDataUrl,
  removeCustomAgent,
  savePastedImage,
  savePastedText,
  sendAcpPrompt,
  updateAcpSession,
  type BridgeModel,
  type BridgeModelsResult,
  type PreflightResult,
} from "../lib/api";
import { pairPastedFilesWithPaths, snapshotPasteImageFiles } from "../lib/pastedFiles";
import {
  findPastedTextReferenceCaret,
  formatByteSize,
  insertReferenceAtSelection,
  isInlinePasteBypass,
  shouldFoldPastedText,
} from "../lib/pastedTextFold";
import {
  bridgePresetFor,
  getBridgeModels,
  invalidateBridgeModels,
  resolveBridgeSources,
  subscribeBridgeModels,
} from "../lib/bridge";
import {
  bridgeBindingIsStale,
  bridgeSubmissionModelId,
  bridgeSwitchNeedsRestart,
  nativeBridgeModelId,
  reportsNativeBridgeModel,
} from "../lib/bridgeRouting";
import {
  getCachedAgentVersions,
  patchAgentVersion,
  refreshAgentVersions,
  subscribeAgentVersions,
} from "../lib/agentVersionCache";
import {
  cacheAgentCapabilities,
  cachedCapabilitiesFor,
  clearAgentCapabilities,
  invalidateCapsIfAgentUpdated,
} from "../lib/capabilityCache";
import { detectCapabilityDrift } from "../lib/capabilityDrift";
import { t, useT } from "../lib/i18n";
import { ensureModelSources, expandHiddenProviders, libraryGroups, refreshModelSources, visibleLibraryGroups, useModelLibrary } from "../lib/modelLibrary";
import { modeTone } from "../lib/modeTone";
import { isPageDragSource, onDragText } from "../lib/dragText";
import {
  decodeSeenImageDrag,
  hasSeenImageDrag,
  materializeSeenImageSource,
  SEEN_IMAGE_DRAG_TYPE,
} from "../lib/seenImageDrag";
import {
  clearSessionReferenceCache,
  hasSessionReferenceDrag,
  loadSessionReferenceChip,
  normalizeSessionReferenceTarget,
  parseSessionReferenceText,
  readSessionReferenceCache,
  readSessionReferenceDrag,
  SESSION_REFERENCE_DRAG_TYPE,
  SESSION_REFERENCE_EVENT,
  SESSION_REFERENCE_MAX_CHIPS,
  withSessionReferenceText,
  writeSessionReferenceCache,
  type SessionReferenceChipState,
  type SessionReferenceTarget,
} from "../lib/sessionReferenceChip";
import { foldLocalSingleGroups, splitModelMeta } from "../lib/modelMenu";
import {
  modelProviderGroup,
  modelProviderLabelForId,
  modelRowLabel,
  modelTooltip,
  prettyEffortLabel,
  prettyModelChip,
  prettyModelTrigger,
} from "../lib/modelLabel";
import {
  applySlashCommand,
  filterSlashCommands,
  resolveSlashCommands,
  slashQueryAtCursor,
} from "../lib/slashCommands";
import {
  suggestFor,
  suggestionRoundKey,
  suggestionsEnabled,
  SUGGESTIONS_PREF_EVENT,
  type Suggestion,
} from "../lib/suggestions";
import {
  appendSubagentTargetHints,
  applySubagentMention,
  delegateQueryAtCursor,
  filterSubagentCandidates,
  type SubagentCandidate,
} from "../lib/delegate";
import {
  getEditorState,
  hasSubstantialPromptText,
  nextPillUid,
  PILL_CHAR,
  removePillCharAt,
  renderEditorContent,
  serializeDraftPlain,
  setEditorCaret,
  type InlineSubagentPill,
} from "../lib/composerEditor";
import {
  DELEGATION_PRESETS_CHANGED_EVENT,
  fetchDelegationSnapshot,
  getCachedDelegationSnapshot,
  loadRecentSubagents,
  newPresetId,
  recordRecentSubagent,
  saveDelegationRoutingSettings,
  type RecentSubagentPick,
  type RoutingSnapshot,
} from "../lib/subagentPresets";
import { ProviderConfigDialog } from "./ProviderConfigDialog";
import { ModelSettingsDialog } from "./ModelSettingsDialog";
import {
  readAutoAnnotatePref,
  SEND_ON_ENTER_STORAGE_KEY,
  subscribeAutoAnnotate,
  subscribeSendOnEnter,
} from "../lib/composerPrefs";
import { SessionReferenceChips } from "./SessionReferenceChips";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  readStoredDraft,
  removeStoredDraft,
  writeStoredDraft,
} from "../lib/promptDraft";
import {
  filterPromptHistory,
  mergePromptHistory,
  readPromptHistory,
  recordPromptHistory,
  stepPromptHistory,
  writePromptHistory,
} from "../lib/promptHistory";
import { SessionInfoRing } from "./SessionInfoRing";
import type { SessionInfoData } from "../lib/sessionInfo";
import { ImageAnnotator } from "./ImageAnnotator";
import { CustomAgentDialog } from "./CustomAgentDialog";
import { recordModelUsage, getRecentModels, recordLastUsedDefaults } from "../lib/recentModels";
import {
  attachmentFromPath,
  isImagePath,
  mergeImageAttachments,
  type ImageAttachment,
  type ImageMark,
} from "../lib/imageAttachments";

import type {
  AcpEvent,
  AgentCommandStatus,
  AgentConfig,
  AgentVersionInfo,
  AvailableCommand,
  CapabilitySnapshot,
  SessionComposerPrefs,
  SessionEvent,
  SessionStatus,
} from "../lib/types";

let suggestionsEnabledCache: boolean | undefined;
if (typeof window !== "undefined") {
  window.addEventListener(SUGGESTIONS_PREF_EVENT, () => {
    suggestionsEnabledCache = undefined;
  });
}
const suggestionsEnabledCached = (): boolean => {
  if (suggestionsEnabledCache === undefined) {
    suggestionsEnabledCache = suggestionsEnabled();
  }
  return suggestionsEnabledCache;
};

/** A dialog the @ menu can attach as a session reference. */
export type ComposerConversation = SessionReferenceTarget & { label: string; agentLabel: string };

/** Outlives the component: switching dialogs remounts it, and a prefill lands once. */
const appliedPrefillTokens = new Set<number>();

const NO_CONVERSATIONS: readonly ComposerConversation[] = [];

type ComposerProps = {
  agent: AgentConfig;
  agents: AgentConfig[];
  sessionId: string;
  sessionStatus: SessionStatus;
  /**
   * 当场重启会话的 agent 进程（复用挂起机制：历史保留、下一条消息带历史自动
   * 拉起）。跨用模型切换/切回原生时，注入是 spawn 级的（env/配置表），活进程
   * 必须换血才能立即生效 —— 「下次打开才有效」不可接受。
   */
  onRestartAgentSession?: (sessionId: string, banner: string) => void;
  /** Caps pushed from ACP start (avoids invoke race). */
  capabilities?: CapabilitySnapshot | null;
  /** Current session transcript (for suggestion chips). */
  sessionEvents?: SessionEvent[];
  /** Prefill draft (handoff). Applied once per token; does not auto-send. */
  prefillText?: string | null;
  prefillToken?: number;
  /** Image pills produced outside Composer (for example viewer → annotate). */
  imageAttachmentInjection?: {
    token: number;
    attachments: ImageAttachment[];
  } | null;
  /** Parent may discard the one-shot injection after it has been merged. */
  onImageAttachmentInjectionApplied?: (token: number) => void;
  /** Unsent pills restored after this dialog's Composer was unmounted. */
  initialImageAttachments?: ImageAttachment[];
  /** Mirrors unsent image pills so an external annotator can reopen their marks. */
  onImageAttachmentsChange?: (sessionId: string, attachments: ImageAttachment[]) => void;
  /** Disk prefs for this dialog — restored when caps advertise the option. */
  sessionPrefs?: SessionComposerPrefs | null;
  /** Persist model/mode/effort after a successful local change. */
  onSessionPrefsChange?: (prefs: SessionComposerPrefs) => void;
  onAgentChange: (agentId: string) => void;
  /** Other dialogs, the likeliest first. */
  conversations?: readonly ComposerConversation[];
  /** Plain text was pasted (the owner may know which dialog it came from). */
  onPasteText?: (text: string) => void;
  onInterrupt: () => void;
  /**
   * `droppedPaths` are the exact absolute paths the OS reported on drop.
   * They are passed separately because the parent's outside-project check
   * otherwise has to re-find them by parsing the composed text, and the path
   * regex deliberately stops at whitespace — so `…\Screen Shot.png` came back
   * as `…\Screen`, failed the exists() check, and silently skipped the prompt.
   */
  onSend: (
    text: string,
    droppedPaths?: string[],
    imageAttachments?: import("../lib/imageAttachments").ImageAttachment[],
    opts?: {
      /**
       * Composer chip snapshot at send time. Parent must not re-derive mode
       * from stale sessionCapabilities — mode switches skip immediate caps
       * reload (agent often echoes the previous mode for a beat).
       */
      modeId?: string | null;
      modeLabel?: string | null;
      modelId?: string | null;
      modelLabel?: string | null;
      providerLabel?: string | null;
      /**
       * Effort as displayed. The parent persists these with the dialog so a
       * selection that was inherited (never explicitly picked here) is not
       * lost on restart — `preferredEffort` on disk may still be empty.
       */
      effortId?: string | null;
      effort?: number | null;
      effortLabel?: string | null;
    },
    /** Session override used by App-internal senders; Composer passes none. */
    sessionId?: string,
    /** S1: absent/"interrupt" = barge in (current default); "wait" = queue
     *  without cancelling the live turn — flush at its natural end. */
    sendIntent?: "interrupt" | "wait",
    /** Alt+Shift+Enter / Shift+Click: send without jumping a scrolled-up timeline. */
    keepScroll?: boolean,
  ) => void;
  /** Right-click send → 定时发送. Same payload as onSend, plus fire time. */
  onScheduleSend?: (
    atMs: number,
    text: string,
    droppedPaths?: string[],
    imageAttachments?: import("../lib/imageAttachments").ImageAttachment[],
    opts?: {
      modeId?: string | null;
      modeLabel?: string | null;
      modelId?: string | null;
      modelLabel?: string | null;
      providerLabel?: string | null;
      effortId?: string | null;
      effort?: number | null;
      effortLabel?: string | null;
    },
  ) => void;
  /** Notify parent when the active model id changes (for provider balance probes). */
  onActiveModelChange?: (modelId: string | null) => void;
  /** Lazy ACP: warm the agent process without blocking the composer. */
  onWarmAgent?: () => void;
  /** Ensure ACP is ready before set_config_option (returns false if failed). */
  onEnsureAgentReady?: () => Promise<boolean>;
  /**
   * Agent-side housekeeping prompt (Grok `/always-approve`) that Marionette
   * sends on the user's behalf. It still consumes the connection's one turn
   * slot, so it must run through the host pipeline — which marks the session
   * running — instead of a raw `sendAcpPrompt`. Otherwise the replay is
   * invisible and the user's next send is refused as "already in flight".
   */
  onSilentPrompt?: (text: string) => Promise<unknown>;
  /**
   * Provider keys were edited. The agent process reads auth.json only at
   * startup, so the parent must replace it for the new key to take effect.
   */
  onProviderKeysChanged?: () => void | Promise<void>;
  /**
   * Agent CLI binary is about to change / has changed.
   * - `stop`: release the live process so Windows can replace the binary
   * - `restart`: load the new binary into this dialog (session/new)
   */
  onAgentBinaryUpdated?: (
    agentId: string,
    phase: "stop" | "restart",
  ) => void | Promise<void>;
  /** Reload agent list after custom agent add/remove. */
  onAgentsReload?: () => void | Promise<void>;
  /**
   * Live ACP-advertised slash commands for this dialog. Static fallbacks apply
   * when null/empty (see `resolveSlashCommands`).
   */
  availableCommands?: AvailableCommand[] | null;
  /** Focus the textarea on mount (after creating a Chat from an empty workspace). */
  autoFocus?: boolean;
  /**
   * This pane is the workspace focus. Unfocused composers keep their draft
   * but skip extra capability fetches.
   */
  isFocused?: boolean;
  /**
   * Empty workspace: interacting with the composer should create a Chat.
   * Parent dedupes in-flight creates.
   */
  onEmptyActivate?: () => void;
  /** People-facing employee conversation: hide agent workbench controls. */
  staffMode?: boolean;
  staffName?: string | null;
  staffTitle?: string | null;
  /**
   * Fired after the draft (+ image attachments) was saved into the memo box
   * so the App can bump the memo count/revision for an open MemoBox.
   */
  onMemoSaved?: () => void;
  /**
   * Context-window occupancy (ACP `usage_update`) for the session-info ring.
   * Null/absent draws an empty ring.
   */
  contextUsed?: number | null;
  contextSize?: number | null;
  /**
   * Whole-dialog statistics for the ring popover, called only while it is
   * open. Null/absent shows every figure as `—`.
   */
  getSessionInfo?: (() => SessionInfoData | null) | null;
};

/**
 * Agents whose credentials live in OpenCode's `auth.json` — the file the provider
 * key dialog writes. Everything else authenticates its own way.
 */
const OPENCODE_AUTH_AGENTS = new Set(["opencode"]);

/**
 * Native model ids the bridge injects into an agent's own catalog —
 * grok/opencode/pi `marionette/<id>`, DSH `marionette::<id>`, zcode
 * `marionette\<id>`. They must exist in the agent's native list (that is how
 * a pinned cross-use preference keeps working after a restart), but the
 * picker never shows them there: the cross-use sections are the single entry
 * point for shared models.
 */

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatRecentTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return t("composer.justNow");
  if (diff < 3_600_000) return t("common.minutesAgo", { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t("common.hoursAgo", { n: Math.floor(diff / 3_600_000) });
  return t("common.daysAgo", { n: Math.floor(diff / 86_400_000) });
}

function effortLabel(value: number): string {
  if (value <= 0.1) return "Low";
  if (value >= 0.9) return "High";
  if (Math.abs(value - 0.5) < 0.1) return "Auto";
  return value < 0.5 ? "Medium" : "High";
}

function shortTriggerLabel(label: string | null, id: string | null): string {
  return prettyModelTrigger(label, id);
}

/** Menu row: the model's name, its parenthetical facts and origin as quiet trailing meta, a check when chosen. */
function ModelMenuName({ label, hint, selected }: { label: string; hint?: string; selected: boolean }) {
  const { name, meta } = splitModelMeta(label);
  // Inside 本机 the host already says it is local.
  const facts = hint ? meta.split(/,\s*/).filter((part) => !/^local$/i.test(part)).join(", ") : meta;
  const tail = [facts, hint].filter(Boolean).join(" · ");
  return (
    <>
      <span className="composer-menu__model-name">{name}</span>
      {tail && <span className="composer-menu__model-meta">{tail}</span>}
      <span className="composer-menu__model-check" aria-hidden>
        {selected ? <Check size={12} strokeWidth={2.5} /> : null}
      </span>
    </>
  );
}

/**
 * Closed model chip as spans (text nodes in a flex chip never ellipsize):
 * the source shrinks first, the model name holds, effort trails quietly.
 */
function ModelChipLabel({
  text,
  effort,
  hideSource = false,
}: {
  text: string;
  effort: string | null;
  /** Soft: a native model needs no source; the agent chip beside it says it. */
  hideSource?: boolean;
}) {
  const cut = text.indexOf(" · ");
  const source = cut > 0 && !hideSource ? text.slice(0, cut) : "";
  const name = cut > 0 ? text.slice(cut + 3) : text;
  return (
    <>
      {source && <span className="composer-select__source">{source}</span>}
      <span className="composer-select__name">{name}</span>
      {effort && <span className="composer-select__effort">{effort}</span>}
    </>
  );
}

function displayModeSafe(caps: CapabilitySnapshot): string | null {
  return caps.currentMode ?? (caps.modes.length > 0 ? caps.modes[0]!.id : null);
}



const SOFT_ON_LOAD =
  typeof document !== "undefined" && document.documentElement.getAttribute("data-style") === "soft";
/** Soft's composer is the canvas's 93px (one input line + toolbar). */
const COMPOSER_HEIGHT_MIN = SOFT_ON_LOAD ? 93 : 100;
const COMPOSER_HEIGHT_MAX = 480;
const COMPOSER_HEIGHT_DEFAULT = SOFT_ON_LOAD ? 93 : 112;
const COMPOSER_HEIGHT_KEY = "marionette-composer-height";
/** Collapse the chip row into one hub when the composer itself is narrow. */
const COMPACT_TOOLBAR_ENTER_PX = 580;
const COMPACT_TOOLBAR_EXIT_PX = 640;
/** Enter sends immediately (vs default Ctrl+Enter). */
const SEND_ON_ENTER_KEY = SEND_ON_ENTER_STORAGE_KEY;

function readComposerHeight(): number {
  try {
    const raw =
      window.localStorage.getItem(COMPOSER_HEIGHT_KEY) ??
      window.localStorage.getItem("agentshell-composer-height");
    const n = raw ? Number(raw) : NaN;
    if (Number.isFinite(n)) {
      return Math.min(COMPOSER_HEIGHT_MAX, Math.max(COMPOSER_HEIGHT_MIN, n));
    }
  } catch {
    // ignore
  }
  return COMPOSER_HEIGHT_DEFAULT;
}

function readSendOnEnter(): boolean {
  try {
    return window.localStorage.getItem(SEND_ON_ENTER_KEY) === "1";
  } catch {
    return false;
  }
}

function clampComposerHeight(n: number): number {
  return Math.min(COMPOSER_HEIGHT_MAX, Math.max(COMPOSER_HEIGHT_MIN, Math.round(n)));
}

function applyCapabilities(
  result: CapabilitySnapshot | null | undefined,
  setters: {
    setCaps: (c: CapabilitySnapshot | null) => void;
    setCurrentMode: (m: string | null) => void;
    setCurrentModel: (m: string | null) => void;
    setCurrentEffort: (e: number | null) => void;
    setCurrentEffortId: (e: string | null) => void;
    setCurrentPermission: (p: string | null) => void;
    setCurrentSpeed: (s: string | null) => void;
  },
) {
  if (!result) return;
  // Normalize in case arrays arrived missing (event bridge edge cases)
  const normalized: CapabilitySnapshot = {
    ...result,
    modes: result.modes ?? [],
    models: result.models ?? [],
    thinkingEffort: result.thinkingEffort ?? null,
    effortOptions: result.effortOptions ?? [],
    supportsCancel: result.supportsCancel ?? false,
    currentMode: result.currentMode ?? null,
    currentModel: result.currentModel ?? null,
    currentEffort: result.currentEffort ?? null,
    currentEffortId: result.currentEffortId ?? null,
    modelConfigId: result.modelConfigId ?? null,
    modeConfigId: result.modeConfigId ?? null,
    effortConfigId: result.effortConfigId ?? null,
    speedOptions: result.speedOptions ?? [],
    currentSpeed: result.currentSpeed ?? null,
    effortRejectModels: result.effortRejectModels ?? [],
    permissionOptions: result.permissionOptions ?? [],
    permissionConfigId: result.permissionConfigId ?? null,
    currentPermission: result.currentPermission ?? null,
    permissionLabel: result.permissionLabel ?? null,
  };
  setters.setCaps(normalized);
  setters.setCurrentMode(normalized.currentMode);
  setters.setCurrentModel(normalized.currentModel);
  setters.setCurrentEffortId(normalized.currentEffortId);
  setters.setCurrentPermission(normalized.currentPermission);
  setters.setCurrentSpeed(normalized.currentSpeed ?? null);
  if (normalized.currentEffort != null) {
    setters.setCurrentEffort(normalized.currentEffort);
  } else if (normalized.thinkingEffort) {
    setters.setCurrentEffort(normalized.thinkingEffort.default);
  } else {
    setters.setCurrentEffort(null);
  }
}

/**
 * The agent already rejected reasoning-effort writes for this model (grok's
 * per-model gate, latched in Rust from the agent's own -32602 answer). While
 * true the Effort control stays dropped: a click or an automatic re-sync would
 * each be another doomed write.
 */
function effortWriteRejectedFor(
  caps: Pick<CapabilitySnapshot, "effortRejectModels"> | null | undefined,
  model: string | null | undefined,
): boolean {
  if (!model) return false;
  return (caps?.effortRejectModels ?? []).includes(model);
}

/** A pick the user just made, held while the agent echoes the old value back. */
type OptionPins = {
  model?: string;
  mode?: string;
  effortId?: string;
  effort?: number;
  permission?: string;
  speed?: string | null;
};

/** How long a local pick outranks server echoes (agents settle within ~1–2s). */
const OPTION_PIN_MS = 4000;

/**
 * 「增强提示词」 button state. `done.original` is the pre-rewrite draft and
 * `done.enhanced` the text that is currently in the composer; undo is only
 * valid while the draft is still exactly that text (typing invalidates it).
 */
type ComposerEnhanceState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; original: string; enhanced: string };

/**
 * One cross-use (跨用) group in the model picker — 1:1 with a source entry.
 * `hasPresetModels` false means the source's model list is not enumerable
 * (custom-id-only, e.g. openrouter): the group renders a hint line instead.
 */


/**
 * Keep the dialog's saved choice on the chips even when the agent reports its
 * own defaults. Display only — the snapshot stays live, so the restore pass can
 * still tell what needs pushing (and what to revert to).
 *
 * This is what makes the controls stop flickering: disk prefs are the dialog's
 * truth, and every snapshot (cache, handshake, set_config echo) is filtered
 * through them instead of overwriting them.
 */
function applyPreferredDisplay(
  caps: CapabilitySnapshot,
  prefs: SessionComposerPrefs | null | undefined,
  setters: {
    setCurrentMode: (m: string | null) => void;
    setCurrentModel: (m: string | null) => void;
    setCurrentEffort: (e: number | null) => void;
    setCurrentEffortId: (e: string | null) => void;
    setCurrentSpeed?: (s: string | null) => void;
  },
  agentId?: string | null,
) {
  if (!prefs) return;
  const model = prefs.preferredModel?.trim();
  const modeRaw = prefs.preferredMode?.trim();
  const mode = modeRaw
    ? agentId
      ? normalizeAgentModeId(agentId, modeRaw)
      : modeRaw
    : undefined;
  const effortId = prefs.preferredEffortId?.trim();
  const effort = prefs.preferredEffort;
  const speed = prefs.preferredSpeed?.trim().toLowerCase() || null;
  if (model && (caps.models ?? []).some((m) => m.id === model)) setters.setCurrentModel(model);
  if (mode && (caps.modes ?? []).some((m) => m.id === mode)) setters.setCurrentMode(mode);
  if (effortId && (caps.effortOptions ?? []).some((o) => o.id === effortId)) {
    setters.setCurrentEffortId(effortId);
  } else if (
    typeof effort === "number" &&
    Number.isFinite(effort) &&
    caps.thinkingEffort != null &&
    effort >= caps.thinkingEffort.min &&
    effort <= caps.thinkingEffort.max
  ) {
    setters.setCurrentEffort(effort);
  }
  setters.setCurrentSpeed?.(
    speed && (caps.speedOptions ?? []).some((o) => o.id === speed) ? speed : null,
  );
}

/** A pick made seconds ago outranks both the snapshot and the saved prefs. */
function applyPinnedDisplay(
  pin: { pins: OptionPins; until: number } | null,
  setters: {
    setCurrentMode: (m: string | null) => void;
    setCurrentModel: (m: string | null) => void;
    setCurrentEffort: (e: number | null) => void;
    setCurrentEffortId: (e: string | null) => void;
    setCurrentPermission: (p: string | null) => void;
    setCurrentSpeed?: (s: string | null) => void;
  },
) {
  if (!pin || Date.now() >= pin.until) return;
  if (pin.pins.model != null) setters.setCurrentModel(pin.pins.model);
  if (pin.pins.mode != null) setters.setCurrentMode(pin.pins.mode);
  if (pin.pins.effortId != null) setters.setCurrentEffortId(pin.pins.effortId);
  if (pin.pins.effort != null) setters.setCurrentEffort(pin.pins.effort);
  if (pin.pins.permission != null) setters.setCurrentPermission(pin.pins.permission);
  // Speed's "off" is a meaningful pick too, hence the explicit undefined check.
  if ("speed" in pin.pins && setters.setCurrentSpeed) {
    setters.setCurrentSpeed(pin.pins.speed ?? null);
  }
}

/**
 * Unsent composer text survives dialog switches. Composer remounts on
 * `sessionId:agentId` (hard rule so caps never leak); this cache is keyed by
 * session only so draft follows the dialog, not the agent chip.
 */
const MAX_COMPOSER_DRAFT_CACHE = 128;
const draftBySessionId = new Map<string, string>();
const pillsBySessionId = new Map<string, InlineSubagentPill[]>();

function readDraftCache(sessionId: string): string {
  if (!sessionId) return "";
  const val = draftBySessionId.get(sessionId);
  if (val === undefined) return "";
  draftBySessionId.delete(sessionId);
  draftBySessionId.set(sessionId, val);
  return val;
}

function writeDraftCache(sessionId: string, text: string) {
  if (!sessionId) return;
  draftBySessionId.delete(sessionId);
  if (text) {
    while (draftBySessionId.size >= MAX_COMPOSER_DRAFT_CACHE) {
      const oldest = draftBySessionId.keys().next().value;
      if (oldest === undefined) break;
      draftBySessionId.delete(oldest);
    }
    draftBySessionId.set(sessionId, text);
  }
}

function readPillCache(sessionId: string): InlineSubagentPill[] {
  if (!sessionId) return [];
  const val = pillsBySessionId.get(sessionId);
  if (!val) return [];
  pillsBySessionId.delete(sessionId);
  pillsBySessionId.set(sessionId, val);
  return val;
}

function writePillCache(sessionId: string, pills: InlineSubagentPill[]) {
  if (!sessionId) return;
  pillsBySessionId.delete(sessionId);
  if (pills.length > 0) {
    while (pillsBySessionId.size >= MAX_COMPOSER_DRAFT_CACHE) {
      const oldest = pillsBySessionId.keys().next().value;
      if (oldest === undefined) break;
      pillsBySessionId.delete(oldest);
    }
    pillsBySessionId.set(sessionId, pills);
  }
}

/** Carry unsent text from the empty placeholder composer onto a new Chat. */
export function transferEmptyDraft(toSessionId: string): void {
  if (!toSessionId || toSessionId.startsWith("session-empty-")) return;
  let text = "";
  let pills: InlineSubagentPill[] = [];
  for (const [key, value] of draftBySessionId) {
    if (key.startsWith("session-empty-") && value) text = value;
  }
  for (const [key, value] of pillsBySessionId) {
    if (key.startsWith("session-empty-") && value.length > 0) pills = value;
  }
  for (const key of [...draftBySessionId.keys()]) {
    if (key.startsWith("session-empty-")) draftBySessionId.delete(key);
  }
  for (const key of [...pillsBySessionId.keys()]) {
    if (key.startsWith("session-empty-")) pillsBySessionId.delete(key);
  }
  if (text) draftBySessionId.set(toSessionId, text);
  if (pills.length > 0) pillsBySessionId.set(toSessionId, pills);
}

/** Tallest the model menu gets (canvas G); shorter panes shrink it further. */
const MODEL_MENU_MAX_HEIGHT = 460;

export function Composer({
  agent,
  agents,
  sessionId,
  sessionStatus,
  capabilities: capabilitiesProp,
  sessionEvents = [],
  prefillText = null,
  prefillToken = 0,
  imageAttachmentInjection = null,
  onImageAttachmentInjectionApplied,
  initialImageAttachments = [],
  onImageAttachmentsChange,
  sessionPrefs = null,
  onSessionPrefsChange,
  onAgentChange,
  conversations = NO_CONVERSATIONS,
  onPasteText,
  onInterrupt,
  onRestartAgentSession,
  onSend,
  onScheduleSend,
  onActiveModelChange,
  onWarmAgent,
  onEnsureAgentReady,
  onSilentPrompt,
  onProviderKeysChanged,
  onAgentBinaryUpdated,
  onAgentsReload,
  availableCommands = null,
  autoFocus = false,
  isFocused = true,
  onEmptyActivate,
  staffMode = false,
  staffName = null,
  staffTitle = null,
  onMemoSaved,
  contextUsed = null,
  contextSize = null,
  getSessionInfo = null,
}: ComposerProps) {
  const t = useT();
  const softStyle = useSoftStyle();
  /**
   * Offline-first controls: the last catalog this agent advertised, with this
   * dialog's saved model/mode/effort overlaid. Computed once per mount (App
   * remounts Composer whenever dialog identity changes) so the chips are on
   * screen in the first paint instead of appearing after a handshake.
   */
  const initialCaps = useMemo(
    () => cachedCapabilitiesFor(agent.id, sessionPrefs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { preferences: modelPreferences, sources: modelSources, aliases: modelAliases, accounts: engineAccounts } = useModelLibrary();
  const [caps, setCaps] = useState<CapabilitySnapshot | null>(initialCaps);
  const [currentMode, setCurrentMode] = useState<string | null>(initialCaps?.currentMode ?? null);
  const [currentModel, setCurrentModel] = useState<string | null>(initialCaps?.currentModel ?? null);
  const [currentEffort, setCurrentEffort] = useState<number | null>(initialCaps?.currentEffort ?? null);
  const [currentEffortId, setCurrentEffortId] = useState<string | null>(
    initialCaps?.currentEffortId ?? null,
  );
  /**
   * File permission / sandbox level. Never restored from disk or the offline
   * cache (see `capabilityCache.normalize`): a session always starts on the
   * level the agent itself reports, and the chip follows it from there.
   */
  const [currentPermission, setCurrentPermission] = useState<string | null>(
    initialCaps?.currentPermission ?? null,
  );
  /**
   * Speed tier (Codex Fast / Ultrafast). Per-dialog + per-model: only a tier
   * the current model advertises is ever shown, and the agent's own echo is the
   * truth after every write.
   */
  const [currentSpeed, setCurrentSpeed] = useState<string | null>(
    initialCaps?.currentSpeed ?? null,
  );
  /** Effort that was on before Persistent was switched on (for switching back). */
  const effortBeforePersistentRef = useRef<string | null>(null);
  /** Fresh chip snapshot for side effects that must not dep-track every setter. */
  const chipStateRef = useRef<{
    model: string | null;
    mode: string | null;
    effortId: string | null;
    effort: number | null;
  }>({
    model: currentModel,
    mode: currentMode,
    effortId: currentEffortId,
    effort: currentEffort,
  });
  useEffect(() => {
    chipStateRef.current = {
      model: currentModel,
      mode: currentMode,
      effortId: currentEffortId,
      effort: currentEffort,
    };
  }, [currentModel, currentMode, currentEffortId, currentEffort]);
  // Grok always-approve: not an ACP mode. Default false (ask) until prefs/restore say otherwise.
  const [alwaysApprove, setAlwaysApprove] = useState<boolean>(
    sessionPrefs?.preferredAlwaysApprove === true,
  );
  // Keep chip in sync when parent reloads session prefs (disk / new-tab inherit).
  useEffect(() => {
    if (typeof sessionPrefs?.preferredAlwaysApprove === "boolean") {
      setAlwaysApprove(sessionPrefs.preferredAlwaysApprove);
    }
  }, [sessionPrefs?.preferredAlwaysApprove]);
  /** True once caps came from a live agent — cached caps must not act as live. */
  // Mirror the trust decision to the Rust tool channel (browser + Computer
  // Use). Codex full access and Claude bypass are app-wide autonomy just like
  // Grok always-approve. Live caps gate the mode reading so an optimistic chip
  // cannot claim full access before the harness accepted it.
  const [capsLive, setCapsLive] = useState(false);
  const autoApprovesToolPrompts =
    alwaysApprove ||
    (capsLive &&
      (permissionLevelAutoApproves(currentMode) ||
        permissionLevelAutoApproves(currentPermission)));
  useEffect(() => {
    void setSessionApproval(sessionId, autoApprovesToolPrompts);
  }, [sessionId, autoApprovesToolPrompts]);
  const [menu, setMenu] = useState<
    "mode" | "model" | "effort" | "permission" | "speed" | "agent" | "send" | "tools" | "hub" | "info" | null
  >(null);
  const [scheduleCustom, setScheduleCustom] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [draft, setDraft] = useState(() => {
    const cached = readDraftCache(sessionId);
    if (cached) return cached;
    return readStoredDraft(sessionId)?.text ?? "";
  });
  const [mentionBindings, setMentionBindings] = useState<InlineSubagentPill[]>(() => {
    const cached = readPillCache(sessionId);
    if (cached.length > 0) return cached;
    return readStoredDraft(sessionId)?.pills ?? [];
  });
  const [promptHistory, setPromptHistory] = useState<string[]>(() => readPromptHistory(sessionId));
  /** -1 = not browsing; >= 0 = index into the newest-first history list. */
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyIndexRef = useRef(-1);
  historyIndexRef.current = historyIndex;
  const historySavedDraftRef = useRef("");
  const [historyPickerOpen, setHistoryPickerOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyPickerIndex, setHistoryPickerIndex] = useState(0);
  const historyPickerInputRef = useRef<HTMLInputElement>(null);
  const historyPickerOriginalRef = useRef("");
  const draftPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftPersistWarnedRef = useRef(false);
  const mentionBindingsRef = useRef<InlineSubagentPill[]>(mentionBindings);
  mentionBindingsRef.current = mentionBindings;
  const pillRegistryRef = useRef<Map<string, InlineSubagentPill>>(new Map());
  if (pillRegistryRef.current.size === 0 && mentionBindings.length > 0) {
    for (const p of mentionBindings) pillRegistryRef.current.set(p.uid, p);
  }
  /**
   * Explicit session references (P1-4). Same lifecycle as the draft cache:
   * keyed by this dialog, survives a Composer remount, cleared on send.
   */
  const [sessionReferences, setSessionReferences] = useState<SessionReferenceChipState[]>(() => {
    const cached = readSessionReferenceCache(sessionId);
    if (cached.length > 0) return cached;
    const stored = readStoredDraft(sessionId)?.references ?? [];
    return stored as SessionReferenceChipState[];
  });
  const sessionReferencesRef = useRef(sessionReferences);
  sessionReferencesRef.current = sessionReferences;
  /** Image attachments as Codex-style pills (not raw paths in the textarea). */
  const [imageAttachments, setImageAttachments] = useState<ImageAttachment[]>(() => {
    const seed =
      initialImageAttachments.length > 0
        ? initialImageAttachments
        : (readStoredDraft(sessionId)?.images ?? []);
    return seed.map((attachment) => ({
      ...attachment,
      marks: attachment.marks ?? [],
    }));
  });
  const draftPersistRef = useRef({
    sessionId,
    text: draft,
    pills: mentionBindings,
    images: imageAttachments,
    references: sessionReferences,
  });
  draftPersistRef.current = {
    sessionId,
    text: draft,
    pills: mentionBindings,
    images: imageAttachments,
    references: sessionReferences,
  };
  const attachmentsRef = useRef<HTMLDivElement>(null);
  /**
   * Height the attachment pills add inside .composer__field. The field's
   * fixed-height grid otherwise pushes the toolbar below the composer and
   * clips it; growing the composer upward keeps every control where it was
   * (2026-10-24).
   */
  const [attachmentsHeight, setAttachmentsHeight] = useState(0);
  const attachmentsExtra =
    imageAttachments.length > 0 || sessionReferences.length > 0 ? attachmentsHeight + 6 : 0;
  const attachmentsExtraRef = useRef(0);
  attachmentsExtraRef.current = attachmentsExtra;
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);
  /** Draft snapshot right after a file drop — treats path-only draft as "empty" for chips. */
  const [draftAfterDrop, setDraftAfterDrop] = useState<string | null>(null);
  /** Paths from the most recent drop (feeds drop-source chips). */
  const [suggestDroppedPaths, setSuggestDroppedPaths] = useState<string[]>([]);
  /** Round key the user dismissed by typing (show once per event tail). */
  const [dismissedSuggestKey, setDismissedSuggestKey] = useState<string | null>(null);
  /** Mirror of composingRef so chip visibility re-renders on IME start/end. */
  const [isComposing, setIsComposing] = useState(false);
  const [composerHeight, setComposerHeight] = useState(readComposerHeight);
  /** Floating/split: composer narrower than COMPACT_TOOLBAR_ENTER_PX. */
  const [compactByWidth, setCompactByWidth] = useState(false);
  const [resizingComposer, setResizingComposer] = useState(false);
  /** Enter sends immediately instead of Ctrl+Enter. Persisted globally. */
  const [sendOnEnter, setSendOnEnter] = useState(readSendOnEnter);
  // 设置 → 通用 → 发送键 changes it for every open composer.
  useEffect(() => subscribeSendOnEnter(setSendOnEnter), []);
  /** Adding an image opens the annotator right away. 设置 → 通用 switch. */
  const [autoAnnotate, setAutoAnnotate] = useState(readAutoAnnotatePref);
  useEffect(() => subscribeAutoAnnotate(setAutoAnnotate), []);
  const [showProviderDialog, setShowProviderDialog] = useState(false);
  /** Opened from the model menu — display/order settings for every source. */
  const [showModelLibrary, setShowModelLibrary] = useState(false);
  /** A key was added/removed this visit — the agent must restart to see it. */
  const [providerKeysDirty, setProviderKeysDirty] = useState(false);
  /**
   * Cross-use (跨用) model bridge: Marionette-side catalog + the dialog's
   * current binding. Never part of agent-advertised caps — rendered as its own
   * group after the native ones (§4.6/§4.8 of cross-agent-bridge.md).
   */
  const [bridgeCatalog, setBridgeCatalog] = useState<BridgeModelsResult | null>(null);
  const [bridgeSelection, setBridgeSelection] = useState<BridgeModel | null>(null);
  /**
   * Inline custom-model input inside one cross-use group (§ bridge_bind only
   * requires a non-empty model_id — the preset list cannot enumerate every
   * vendor model). Keyed by the group's entryId; one input open at a time.
   */
  const [bridgeCustomEntryId, setBridgeCustomEntryId] = useState<string | null>(null);
  const [bridgeCustomDraft, setBridgeCustomDraft] = useState("");
  const [flashError, setFlashError] = useState("");
  /** 「增强提示词」 readiness for the sparkle button; null until loaded. */
  const [enhanceStatus, setEnhanceStatus] = useState<PromptEnhanceView | null>(null);
  const [enhanceState, setEnhanceState] = useState<ComposerEnhanceState>({ phase: "idle" });
  const enhanceRequestRef = useRef(0);
  /** Live draft for async handlers: a late rewrite must not overwrite new input. */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [dropActive, setDropActive] = useState(false);
  /** CLI availability per agent — loaded when the agent menu opens. */
  const [agentStatuses, setAgentStatuses] = useState<Record<string, AgentCommandStatus>>({});
  /** Versions live in a module cache so remounts / reopening the menu keep them. */
  const [agentVersionInfo, setAgentVersionInfo] = useState<Record<string, AgentVersionInfo>>(
    () => getCachedAgentVersions(),
  );
  const [installingAgentId, setInstallingAgentId] = useState<string | null>(null);
  const [installNote, setInstallNote] = useState("");
  const [pendingDeleteAgent, setPendingDeleteAgent] = useState<{ id: string; label: string } | null>(null);
  const [showCustomAgentDialog, setShowCustomAgentDialog] = useState(false);
  const [customAgentIds, setCustomAgentIds] = useState<Set<string>>(() => new Set());
  const [preflightById, setPreflightById] = useState<Record<string, PreflightResult>>({});
  /** Highlighted row in the `/` autocomplete list. */
  const [slashIndex, setSlashIndex] = useState(0);
  /** Caret position — drives `/` token detection without remounting the textarea. */
  const [caret, setCaret] = useState(0);
  /** One drift toast per (session, agent) after live caps land. */
  const driftCheckedKey = useRef("");
  const errorTimer = useRef<ReturnType<typeof setTimeout>>();
  const updating = useRef(false);
  const modelSearchRef = useRef<HTMLInputElement>(null);
  const bridgeCustomInputRef = useRef<HTMLInputElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelMenuAnchorRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const lastDomTextRef = useRef<string | null>(null);
  const pendingCaretRef = useRef<{ start: number; end: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLElement>(null);
  const dropDepth = useRef(0);
  /** IME composition must not re-render placeholder / warm ACP mid-input. */
  const composingRef = useRef(false);
  const warmedThisFocusRef = useRef(false);
  // Ignore stale getSessionCapabilities responses (starting→null overwriting ready).
  const loadSeq = useRef(0);
  /** Restore disk prefs once per (session, agent) after caps are known. */
  const prefsRestoredKey = useRef("");
  /**
   * Token for the in-flight pref restore. Caps/sessionPrefs identity churn
   * re-runs the restore effect while `prefsRestoredKey` blocks a second job;
   * that must not cancel the running one (always-approve is its last step).
   * Only a dialog change or a dead agent bumps this.
   */
  const restoreGeneration = useRef(0);
  /** One repair for legacy raw-engine ids persisted by the bridge chip. */
  const bridgePrefRepairKey = useRef("");
  /**
   * Grok's Always-approve replay is a `session/prompt`; a live turn would reject
   * it ("already in flight"), so it waits for the session to go idle instead of
   * flashing a warning the user cannot act on.
   */
  const deferredAlwaysApprove = useRef(false);
  /** Latest status for closures that must not re-run when it changes. */
  const sessionStatusRef = useRef(sessionStatus);
  useEffect(() => {
    sessionStatusRef.current = sessionStatus;
  }, [sessionStatus]);
  /** Exact absolute paths from OS drops, kept verbatim for the grant check. */
  const droppedPathsRef = useRef<Set<string>>(new Set());
  /** Ctrl/Cmd+Shift+V is seen on keydown and consumed by the following paste. */
  const inlinePasteRef = useRef(false);
  /** After the user picks an option, ignore server echoes still reporting the old one. */
  const pinsRef = useRef<{ pins: OptionPins; until: number } | null>(null);
  const composerHeightRef = useRef(composerHeight);
  composerHeightRef.current = composerHeight;
  const compactByWidthRef = useRef(compactByWidth);
  compactByWidthRef.current = compactByWidth;
  /** Latest disk prefs, read by effects that must not re-run on every write. */
  const sessionPrefsRef = useRef(sessionPrefs);
  sessionPrefsRef.current = sessionPrefs;
  /** Latest commitUpdate for pickers declared before it (render order). */
  const commitUpdateRef = useRef<
    (patch: Record<string, unknown>, revert: () => void) => Promise<void>
  >(async () => undefined);

  const pinOptions = useCallback((patch: OptionPins) => {
    const live =
      pinsRef.current && Date.now() < pinsRef.current.until ? pinsRef.current.pins : {};
    pinsRef.current = { pins: { ...live, ...patch }, until: Date.now() + OPTION_PIN_MS };
  }, []);

  /** Drop a pin when the agent rejected the change (revert path). */
  const unpinOption = useCallback((key: keyof OptionPins) => {
    const current = pinsRef.current;
    if (!current) return;
    const pins = { ...current.pins };
    delete pins[key];
    pinsRef.current = Object.keys(pins).length > 0 ? { pins, until: current.until } : null;
  }, []);

  // Persist unsent text + inline subagent pills across dialog switches.
  useEffect(() => {
    writeDraftCache(sessionId, draft);
  }, [sessionId, draft]);

  useEffect(() => {
    writePillCache(sessionId, mentionBindings);
  }, [sessionId, mentionBindings]);

  // 1B: the same draft survives reloads/restarts (text + pills + images).
  // Debounced during typing; flushed synchronously on unmount below.
  useEffect(() => {
    if (historyPickerOpen) return;
    if (draftPersistTimerRef.current) clearTimeout(draftPersistTimerRef.current);
    draftPersistTimerRef.current = setTimeout(() => {
      draftPersistTimerRef.current = null;
      const result = writeStoredDraft(sessionId, {
        text: draft,
        pills: mentionBindings,
        images: imageAttachments,
        references: sessionReferences,
      });
      if (result === "too-large" && !draftPersistWarnedRef.current) {
        draftPersistWarnedRef.current = true;
        showToast({ text: t("composer.draftTooLarge"), tone: "error" });
      }
    }, 300);
    return () => {
      if (draftPersistTimerRef.current) clearTimeout(draftPersistTimerRef.current);
    };
  }, [sessionId, draft, mentionBindings, imageAttachments, sessionReferences, t, historyPickerOpen]);

  useEffect(
    () => () => {
      const latest = draftPersistRef.current;
      writeStoredDraft(latest.sessionId, {
        text: latest.text,
        pills: latest.pills,
        images: latest.images,
        references: latest.references,
      });
    },
    [],
  );

  // 1C: prompt history is seeded from the transcript when an older build (or
  // another window) did not record a prompt. Only re-run when a new user
  // message appears — streaming chunks must not touch localStorage.
  const userPromptCount = useMemo(
    () =>
      sessionEvents.reduce(
        (count, event) => (event.type === "user_message" && !event.synthetic ? count + 1 : count),
        0,
      ),
    [sessionEvents],
  );
  const sessionEventsForHistoryRef = useRef(sessionEvents);
  sessionEventsForHistoryRef.current = sessionEvents;
  useEffect(() => {
    if (!sessionId || sessionId.startsWith("session-empty-")) return;
    const stored = readPromptHistory(sessionId);
    const merged = mergePromptHistory(stored, sessionEventsForHistoryRef.current);
    const same =
      merged.length === stored.length && merged.every((entry, index) => entry === stored[index]);
    if (!same) writePromptHistory(sessionId, merged);
    setPromptHistory((current) =>
      current.length === merged.length && current.every((entry, index) => entry === merged[index])
        ? current
        : merged,
    );
  }, [sessionId, userPromptCount]);

  // Same per-dialog lifecycle for explicit session references. Loading chips are
  // never cached: their promise belongs to the unmounted tree.
  useEffect(() => {
    writeSessionReferenceCache(sessionId, sessionReferences);
  }, [sessionId, sessionReferences]);

  const isEmptySession = !sessionId || sessionId.startsWith("session-empty-");
  const activateEmpty = useCallback(() => {
    if (!isEmptySession) return;
    onEmptyActivate?.();
  }, [isEmptySession, onEmptyActivate]);

  useEffect(() => {
    if (!autoFocus) return;
    editorRef.current?.focus();
  }, [autoFocus]);

  // Handoff / external prefill — never auto-send.
  useEffect(() => {
    if (!prefillText || !prefillToken) return;
    if (appliedPrefillTokens.has(prefillToken)) return;
    appliedPrefillTokens.add(prefillToken);
    setHistoryPickerOpen(false);
    setHistoryIndex(-1);
    historySavedDraftRef.current = "";
    lastDomTextRef.current = null;
    setDraft(prefillText);
  }, [prefillText, prefillToken]);

  const appliedImageInjectionToken = useRef(0);
  // Viewer → annotate → same attachment pill path as an OS image drop. The
  // image itself still goes over ACP as an Image block; marks only add text.
  useEffect(() => {
    const injection = imageAttachmentInjection;
    if (!injection || injection.attachments.length === 0) return;
    if (appliedImageInjectionToken.current === injection.token) return;
    appliedImageInjectionToken.current = injection.token;
    setImageAttachments((current) => mergeImageAttachments(current, injection.attachments));
    setSuggestDroppedPaths((current) => [
      ...new Set([...current, ...injection.attachments.map((attachment) => attachment.path)]),
    ]);
    setDraftAfterDrop((current) => current ?? draft);
    onImageAttachmentInjectionApplied?.(injection.token);
    requestAnimationFrame(() => editorRef.current?.focus());
  }, [draft, imageAttachmentInjection, onImageAttachmentInjectionApplied]);

  useEffect(() => {
    onImageAttachmentsChange?.(sessionId, imageAttachments);
  }, [imageAttachments, onImageAttachmentsChange, sessionId]);

  const capSetters = {
    setCaps,
    setCurrentMode,
    setCurrentModel,
    setCurrentEffort,
    setCurrentEffortId,
    setCurrentPermission,
    setCurrentSpeed,
  };

  /**
   * `source` tells the difference between what an agent is really offering
   * right now and what we remembered from last time:
   *  - `acp`      live negotiation → refresh the offline cache
   *  - `handshake` live session/new → also refresh the remembered defaults
   *  - `cache`    replay of the offline snapshot (must not count as live)
   */
  const applyCaps = useCallback(
    (
      result: CapabilitySnapshot | null | undefined,
      source: "acp" | "handshake" | "cache" = "acp",
    ) => {
      applyCapabilities(result, capSetters);
      if (!result) return;
      // Layered display: snapshot → this dialog's saved choice → the pick the
      // user just made. Without this the chips flash agent-default → saved →
      // picked on every connect and every set_config echo.
      applyPreferredDisplay(result, sessionPrefsRef.current, capSetters, agent.id);
      applyPinnedDisplay(pinsRef.current, capSetters);
      if (source === "cache") return;
      setCapsLive(true);
      cacheAgentCapabilities(agent.id, result, { handshake: source === "handshake" });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [agent.id],
  );

  // ── Shared capability loader ────────────────────────────────────────────────
  const loadCapabilities = useCallback(
    (id: string) => {
      const seq = ++loadSeq.current;
      getSessionCapabilities(id).then((result) => {
        if (seq !== loadSeq.current) return;
        // No live ACP session → keep what is on screen (cached catalog / last
        // negotiation). Replacing it with a static supplement stub would drop
        // the real model list and mark a dead agent as live.
        if (!result) return;
        // Merge ACP negotiation with static supplements (e.g. Grok modes).
        const merged = mergeAcpCapabilities(agent.id, result);
        if (merged) applyCaps(merged);
      });
    },
    [agent.id, applyCaps],
  );

  // Measure the attachment strip before paint so adding/removing an image
  // never flashes a clipped toolbar. The composer grows upward by this much.
  useLayoutEffect(() => {
    const el = attachmentsRef.current;
    if (!el) {
      setAttachmentsHeight(0);
      return;
    }
    const apply = () => setAttachmentsHeight(el.offsetHeight);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [imageAttachments.length, sessionReferences.length]);

  // Collapse chips into the compact hub when this composer is narrow.
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const apply = (width: number) => {
      const next =
        width <= COMPACT_TOOLBAR_ENTER_PX
          ? true
          : width >= COMPACT_TOOLBAR_EXIT_PX
            ? false
            : compactByWidthRef.current;
      if (next !== compactByWidthRef.current) setCompactByWidth(next);
    };
    apply(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      apply(width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Persist composer height.
  useEffect(() => {
    try {
      window.localStorage.setItem(COMPOSER_HEIGHT_KEY, String(composerHeight));
    } catch (error) {
      console.warn("[Composer] failed to persist composer height", error);
    }
  }, [composerHeight]);

  // Persist send-on-Enter preference.
  useEffect(() => {
    try {
      window.localStorage.setItem(SEND_ON_ENTER_KEY, sendOnEnter ? "1" : "0");
    } catch (error) {
      console.warn("[Composer] failed to persist send-on-enter preference", error);
    }
  }, [sendOnEnter]);

  // Drag-resize composer from the top edge; the height is remembered.
  useEffect(() => {
    if (!resizingComposer) return;
    let raf = 0;
    let moved = false;
    const onMove = (event: MouseEvent) => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = composerRef.current;
        if (!el) return;
        moved = true;
        const bottom = el.getBoundingClientRect().bottom;
        const clamp = clampComposerHeight;
        // Persist the base height without the attachment strip; the strip is
        // added on top when pills are present.
        const base = clamp(clamp(bottom - event.clientY) - attachmentsExtraRef.current);
        composerHeightRef.current = base;
        el.style.height = `${base + attachmentsExtraRef.current}px`;
      });
    };
    const onUp = () => {
      if (raf) cancelAnimationFrame(raf);
      if (moved) {
        setComposerHeight(composerHeightRef.current);
      }
      setResizingComposer(false);
    };
    document.body.classList.add("is-composer-resizing");
    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mouseup", onUp);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.body.classList.remove("is-composer-resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizingComposer]);

  // HARD RULE: capability state is rebound whenever dialog identity changes.
  // Prevents "OpenCode selected but Claude models still listed". Re-seeding from
  // the cache of *this* agent keeps that rule while avoiding an empty toolbar.
  useEffect(() => {
    loadSeq.current += 1;
    // Any restore still running belongs to the previous dialog.
    restoreGeneration.current += 1;
    setMenu(null);
    setModelQuery("");
    pinsRef.current = null;
    // Keep draft/prefill + remembered height when switching dialog/agent.
    prefsRestoredKey.current = "";
    bridgePrefRepairKey.current = "";
    setCapsLive(false);
    // Cross-use bridge state is dialog-scoped too — the loader below repopulates.
    setBridgeCatalog(null);
    setBridgeSelection(null);
    setBridgeCustomEntryId(null);
    setBridgeCustomDraft("");
    // Rebind from this agent's own last known catalog.
    const rebound = cachedCapabilitiesFor(agent.id, sessionPrefsRef.current);
    if (rebound) {
      applyCaps(rebound, "cache");
    } else {
      setCaps(null);
      setCurrentMode(null);
      setCurrentModel(null);
      setCurrentEffort(null);
      setCurrentEffortId(null);
      setCurrentPermission(null);
      setCurrentSpeed(null);
    }
    return () => {
      // Unmounting this composer also ends any restore job it started.
      restoreGeneration.current += 1;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, agent.id]);

  // ── Cross-use (bridge) catalog + binding restore ──────────────────────────
  // Loaded once per dialog; the module cache (lib/bridge.ts) keeps it cheap.
  // Re-fetched on every invalidation (engine state flip, credential change) so
  // an already-open dialog stops showing the stale "模型共享未运行" note and
  // picks up the 共享 sections once the gateway is actually up (2026-10-23
  // user report: the menu only refreshed after switching sessions).
  const bridgeLoadSeq = useRef(0);
  const reloadBridgeCatalog = useCallback(() => {
    if (!isTauriRuntime()) return;
    if (!sessionId || sessionId.startsWith("session-empty-")) return;
    const seq = (bridgeLoadSeq.current += 1);
    void getBridgeModels(agent.id)
      .then((catalog) => {
        if (seq === bridgeLoadSeq.current) setBridgeCatalog(catalog);
      })
      .catch(() => undefined);
  }, [agent.id, sessionId]);

  useEffect(() => subscribeBridgeModels(reloadBridgeCatalog), [reloadBridgeCatalog]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!sessionId || sessionId.startsWith("session-empty-")) return;
    let cancelled = false;
    const seq = (bridgeLoadSeq.current += 1);
    void (async () => {
      const [catalog, binding] = await Promise.all([
        getBridgeModels(agent.id),
        bridgeGetBinding(sessionId),
      ]);
      if (cancelled) return;
      // A newer reload (engine/key change) already landed — its catalog wins.
      if (seq === bridgeLoadSeq.current) setBridgeCatalog(catalog);
      // Restore the display state for an existing binding (suspend/restart);
      // the backend applies the binding itself at spawn time.
      if (!binding) return;
      const match = catalog.models.find(
        (m) => m.entryId === binding.entryId && m.modelId === binding.modelId,
      );
      if (match) {
        setBridgeSelection(match);
      } else {
        // Custom model ids are never in the preset catalog — keep the binding
        // state and show the raw id as the label instead of dropping it.
        setBridgeSelection({
          entryId: binding.entryId,
          modelId: binding.modelId,
          label: binding.modelId,
          preset: bridgePresetFor(catalog, binding.entryId),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, agent.id]);

  // Parent-pushed caps from startAcpSession + supplements for missing mode/effort.
  useEffect(() => {
    if (capabilitiesProp) {
      loadSeq.current += 1;
      const merged = mergeAcpCapabilities(agent.id, capabilitiesProp);
      if (merged) applyCaps(merged, "handshake");
    } else {
      // Parent cleared caps (session switch / process died). Keep the last known
      // controls on screen, but the agent is gone: the next connect starts from
      // its own defaults, so this dialog's saved prefs must be pushed again.
      setCapsLive(false);
      prefsRestoredKey.current = "";
      restoreGeneration.current += 1;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id, capabilitiesProp, applyCaps]);

  // ── Fetch capabilities when session is ready ────────────────────────────────
  useEffect(() => {
    if (!isFocused) return;
    if (!sessionId || sessionId.startsWith("session-empty-")) {
      return;
    }
    // Do not fetch on "starting": handshake not done yet, null would race-wipe UI.
    // waiting/running: session/new completed and caps are stored server-side.
    if (sessionStatus === "waiting" || sessionStatus === "running") {
      loadCapabilities(sessionId);
    }
  }, [sessionId, sessionStatus, loadCapabilities, isFocused]);

  // ── Apply caps from session/ready (primary path, avoids race with invoke) ──
  useEffect(() => {
    if (!sessionId || sessionId.startsWith("session-empty-") || !isTauriRuntime()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<AcpEvent>("acp-event", (event) => {
      if (disposed) return;
      const payload = event.payload;
      if (payload.sessionId !== sessionId) return;
      if (payload.kind === "system" && payload.method === "session/ready") {
        const data = payload.data as { capabilities?: CapabilitySnapshot } | null;
        if (data?.capabilities) {
          loadSeq.current += 1; // invalidate in-flight null fetches
          const merged = mergeAcpCapabilities(agent.id, data.capabilities);
          if (merged) applyCaps(merged, "handshake");
        } else {
          loadCapabilities(sessionId);
        }
      }
    }).then((dispose) => {
      if (disposed) {
        dispose();
      } else {
        unlisten = dispose;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, loadCapabilities]);

  // ── Update helpers ─────────────────────────────────────────────────────────
  const flash = useCallback((msg: string) => {
    setFlashError(msg);
    if (errorTimer.current) clearTimeout(errorTimer.current);
    errorTimer.current = setTimeout(() => setFlashError(""), 3000);
  }, []);

  // ── 「增强提示词」 ─────────────────────────────────────────────────────
  // Readiness follows the auxiliary-text settings: re-read on mount and after
  // any save (source, key or follow target may have changed).
  useEffect(() => {
    let live = true;
    const load = () => {
      void getCheapTextSettings().then((view) => {
        if (live) setEnhanceStatus(view.promptEnhance);
      });
    };
    load();
    let unlisten: (() => void) | undefined;
    void subscribeCheapTextChanged(load).then((fn) => {
      if (live) unlisten = fn;
      else fn();
    });
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);

  // Undo is scoped to "the draft is still the rewrite we produced" — typing
  // invalidates it so a stale original can never overwrite new input.
  useEffect(() => {
    setEnhanceState((current) => {
      if (current.phase !== "done") return current;
      return draft === current.enhanced ? current : { phase: "idle" };
    });
  }, [draft]);

  // A different session never inherits the previous conversation's undo, and
  // any in-flight result must not land in the new draft.
  useEffect(() => {
    enhanceRequestRef.current += 1;
    setEnhanceState({ phase: "idle" });
  }, [sessionId]);

  /** Localized reason for one failure code (explicit keys, no dynamic cast). */
  const enhanceReason = useCallback(
    (code: string): string => {
      switch (code) {
        case "disabled":
          return t("composer.enhanceReason.disabled");
        case "empty":
          return t("composer.enhanceReason.empty");
        case "too_long":
          return t("composer.enhanceReason.too_long");
        case "no_source":
          return t("composer.enhanceReason.no_source");
        case "empty_output":
          return t("composer.enhanceReason.empty_output");
        case "language":
          return t("composer.enhanceReason.language");
        default:
          return t("composer.enhanceReason.upstream");
      }
    },
    [t],
  );

  const runEnhance = useCallback(async () => {
    const source = serializeDraftPlain(draft, mentionBindingsRef.current).trim();
    if (!source) return;
    const requested = draft;
    const requestId = enhanceRequestRef.current + 1;
    enhanceRequestRef.current = requestId;
    setEnhanceState({ phase: "running" });
    const result = await enhancePromptDraft(source);
    if (enhanceRequestRef.current !== requestId) return;
    // The user typed (or sent) while the model was working: their current text
    // wins. Dropping the rewrite is the only safe outcome.
    if (draftRef.current !== requested) {
      setEnhanceState({ phase: "idle" });
      return;
    }
    if (!result.ok || !result.text) {
      setEnhanceState({ phase: "idle" });
      flash(
        t("composer.enhanceFailed", {
          reason: enhanceReason(result.code ?? "upstream"),
        }),
      );
      return;
    }
    const next = result.text;
    lastDomTextRef.current = null;
    pendingCaretRef.current = { start: next.length, end: next.length };
    setDraft(next);
    setEnhanceState({ phase: "done", original: requested, enhanced: next });
    flash(t("composer.enhanceDone"));
    requestAnimationFrame(() => editorRef.current?.focus());
  }, [draft, enhanceReason, flash, t]);

  const undoEnhance = useCallback(() => {
    if (enhanceState.phase !== "done") return;
    const original = enhanceState.original;
    lastDomTextRef.current = null;
    pendingCaretRef.current = { start: original.length, end: original.length };
    setDraft(original);
    setEnhanceState({ phase: "idle" });
    requestAnimationFrame(() => editorRef.current?.focus());
  }, [enhanceState]);

  /** Only pass fields that actually changed — parent merges with disk snapshot. */
  const persistPrefs = useCallback(
    (patch: SessionComposerPrefs) => {
      if (!onSessionPrefsChange || sessionId.startsWith("session-empty-")) return;
      onSessionPrefsChange(patch);
    },
    [onSessionPrefsChange, sessionId],
  );

  const bridgeActive =
    bridgeSelection != null &&
    currentModel !== nativeBridgeModelId(agent.id, bridgeSelection.modelId);
  /**
   * Truth check for adapters that surface shared models natively (zcode
   * `marionette\…`, opencode/pi `marionette/…`, dsh `marionette::…`): they
   * report the live id in the raw capability snapshot. The displayed
   * `currentModel` is overlaid with disk prefs, so it is not ground truth.
   * A live native fallback also counts as stale: the binding did not take
   * effect at all, and showing the bridge pick anyway hid an OpenRouter GPT
   * burn behind an Ollama DeepSeek chip (2026-11-18).
   */
  const bridgeStale = bridgeBindingIsStale({
    agentId: agent.id,
    binding: bridgeSelection,
    capsLive,
    currentModel: caps?.currentModel,
    models: caps?.models ?? [],
  });

  /**
   * Cross-use pick (§4.8): never sends session/set_model from here — the
   * Two shapes (see bridgeSwitchNeedsRestart):
   * - process-pinned bridges (grok owned TOML table / claude env / codex
   *   providers-set / antigravity gateway): persist `marionette/<modelId>` and
   *   swap the process so a new spawn carries the pick.
   * - catalog-native bridges (opencode / pi / dsh / zcode): the provider is
   *   already in the live model list, so the pick is a plain
   *   session/set_config_option. Restarting there only repaints the harness
   *   default and the chip reads Seaglass Alpha Free until the next prompt.
   */
  const pickBridgeModel = useCallback(
    (model: BridgeModel) => {
      setMenu(null);
      // A second click on the same item is only a no-op when the agent is
      // already on that wire id; a drifted session gets the pick re-asserted.
      if (
        bridgeSelection &&
        bridgeSelection.entryId === model.entryId &&
        bridgeSelection.modelId === model.modelId
      ) {
        const wire = nativeBridgeModelId(agent.id, model.modelId);
        if (wire === caps?.currentModel || !capsLive) return;
        void commitUpdateRef.current({ model: wire }, () => undefined);
        return;
      }
      if (!sessionId || sessionId.startsWith("session-empty-")) return;
      const prev = bridgeSelection;
      setBridgeSelection(model);
      void bridgeBind(sessionId, { entryId: model.entryId, modelId: model.modelId })
        .then(() => {
          // grok / opencode / dsh / pi / zcode：注入是 spawn 级的（owned 表 /
          // OPENCODE_CONFIG provider / dsh llm-pi-ai 路由 / pi models.json
          // provider / zcode provider_config.json 托管 provider），把原生形态的
          // marionette id 钉成偏好，重启后原生目录接管、跨用 chip 退位。
          if (reportsNativeBridgeModel(agent.id)) {
            persistPrefs({ preferredModel: nativeBridgeModelId(agent.id, model.modelId) });
          }
          const wire = nativeBridgeModelId(agent.id, model.modelId);
          if (!bridgeSwitchNeedsRestart(agent.id)) {
            const advertised =
              !caps || caps.models.length === 0 || caps.models.some((m) => m.id === wire);
            if (advertised) {
              // Provider is in the live catalog already: switch it right here.
              // Restarting here only repaints the harness default (OpenCode's
              // seaglass-alpha-free) until the next prompt re-asserts the pick.
              flash(t("composer.bridgeSwitchedFlash", { label: model.label }));
              void commitUpdateRef.current({ model: wire }, () => {
                setBridgeSelection(prev);
                persistPrefs({
                  preferredModel: prev ? nativeBridgeModelId(agent.id, prev.modelId) : null,
                });
              });
              return;
            }
            // Not in this process' model list (spawned before the source
            // existed, or catalog empty at spawn). A fresh process re-injects
            // the whole engine catalog; the saved pref re-asserts the pick.
          }
          // 注入是 spawn 级的（env / 配置表）：活进程当场换血，历史保留，
          // 下一条消息即以新模型继续 —— 不等「下次打开会话」。
          const status = sessionStatusRef.current;
          if (
            onRestartAgentSession &&
            (status === "running" ||
              status === "waiting" ||
              status === "starting" ||
              status === "error")
          ) {
            onRestartAgentSession(
              sessionId,
              t("composer.bridgeSwitchedBanner", { label: model.label }),
            );
            flash(t("composer.bridgeSwitchedFlash", { label: model.label }));
          }
        })
        .catch((error) => {
          setBridgeSelection(prev);
          const msg =
            error instanceof Error ? error.message : typeof error === "string" ? error : "";
          flash(msg.length > 140 ? `${msg.slice(0, 140)}…` : msg || t("composer.bridgeBindFailed"));
        });
    },
    [
      agent.id,
      bridgeSelection,
      caps?.currentModel,
      capsLive,
      flash,
      onRestartAgentSession,
      persistPrefs,
      sessionId,
    ],
  );

  /**
   * Native pick. When a cross-use binding is present this also drops it, but
   * the pick must survive the drop: the model is written to disk BEFORE any
   * process swap so the warm path restores THIS model instead of the harness
   * default. (unbindBridge used to wipe the pref to null and race a restart,
   * leaving OpenCode on seaglass-alpha-free no matter what was clicked.)
   */
  const pickNativeModel = useCallback(
    (modelId: string, prev: string | null) => {
      setMenu(null);
      if (!sessionId || sessionId.startsWith("session-empty-")) return;
      pinOptions({ model: modelId });
      setCurrentModel(modelId);
      if (bridgeSelection) {
        setBridgeSelection(null);
        persistPrefs({ preferredModel: modelId });
        void bridgeBind(sessionId, null).catch(() => undefined);
        if (onRestartAgentSession && bridgeSwitchNeedsRestart(agent.id)) {
          const status = sessionStatusRef.current;
          if (
            status === "running" ||
            status === "waiting" ||
            status === "starting" ||
            status === "error"
          ) {
            onRestartAgentSession(sessionId, t("composer.nativeSwitchedBanner"));
            return;
          }
        }
      }
      void commitUpdateRef.current({ model: modelId }, () => {
        unpinOption("model");
        setCurrentModel(prev);
      });
    },
    [
      agent.id,
      bridgeSelection,
      onRestartAgentSession,
      persistPrefs,
      pinOptions,
      sessionId,
    ],
  );


  /**
   * Confirm the inline custom-model input: validate + trim the id, then bind
   * exactly like a catalog pick (`bridge_bind` only requires a non-empty
   * model_id — preset lists cannot enumerate every vendor model, e.g.
   * opencode-go's cat-jam-free). Empty input keeps the box open.
   */
  const confirmBridgeCustomModel = useCallback(
    (entryId: string) => {
      const modelId = bridgeCustomDraft.trim();
      if (!modelId) return;
      setBridgeCustomEntryId(null);
      setBridgeCustomDraft("");
      const preset = bridgeCatalog ? bridgePresetFor(bridgeCatalog, entryId) : "";
      pickBridgeModel({ entryId, modelId, label: modelId, preset });
    },
    [bridgeCatalog, bridgeCustomDraft, pickBridgeModel],
  );

  const commitUpdate = useCallback(
    async (patch: Record<string, unknown>, revert: () => void) => {
      // Early-exit used to leave optimistic chip paints stuck with no persist.
      // Throw so the caller's revert runs (Always approve was the worst case).
      if (!sessionId) {
        revert();
        return;
      }
      if (updating.current) {
        revert();
        flash("Another setting is still applying — try again in a moment");
        return;
      }
      updating.current = true;
      try {
        // Lazy ACP: mode/model/effort require a live session.
        if (onEnsureAgentReady) {
          const ready = await onEnsureAgentReady();
          if (!ready) {
            throw new Error("Agent is not connected yet — type or wait for ACP warm-up");
          }
        }
        // Agents without session/set_config_option (Grok) are handled in Rust,
        // which retries the pre-v2 per-knob RPCs on -32601.
        // alwaysApprove is a slash command, not set_config — handled separately.
        if (typeof patch.alwaysApprove === "boolean") {
          const aa = getAcpSupplement(agent.id)?.alwaysApprove;
          if (!aa) throw new Error("This agent has no always-approve control");
          const cmd = patch.alwaysApprove ? aa.on : aa.off;
          // Host pipeline when wired: the replay owns the turn slot, and the
          // session has to say so (see onSilentPrompt). Raw send is the fallback
          // for an isolated render.
          if (onSilentPrompt) await onSilentPrompt(cmd);
          else await sendAcpPrompt(sessionId, cmd);
          persistPrefs({ preferredAlwaysApprove: patch.alwaysApprove });
          // Same localStorage last-used path as model/mode so a *new* Grok
          // dialog inherits Always approve instead of always opening as Ask.
          recordLastUsedDefaults(agent.id, {
            alwaysApprove: patch.alwaysApprove,
          });
          return;
        }
        const attempts = expandAcpConfigAttempts(agent.id, patch, caps);
        if (attempts.length === 0) {
          // Launch-time-only options (Grok model): keep the local chip
          // + disk prefs, but do not pretend set_config succeeded on the wire.
          // Effort is NOT launch-time — it routes through legacy_set_config
          // (see effortViaLegacyModel in acpSupplements.ts), so it will have
          // produced an attempt above and this block won't be reached.
          if (agent.id === "grok-build" && typeof patch.model === "string") {
            persistPrefs({ preferredModel: patch.model });
            return;
          }
          if (patch.effortId != null || patch.thinkingEffort != null) {
            throw new Error(
              "This model does not expose an Effort control (not a login issue)",
            );
          }
          if (patch.permission != null) {
            throw new Error("This agent exposes no file-permission control");
          }
          if ("speed" in patch) {
            throw new Error("This model does not expose a speed control");
          }
          throw new Error("No config mapping for this control");
        }
        let lastError: unknown = null;
        let ok = false;
        for (const attempt of attempts) {
          try {
            await updateAcpSession(sessionId, attempt);
            ok = true;
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (!ok) {
          const msg =
            lastError instanceof Error
              ? lastError.message
              : typeof lastError === "string"
                ? lastError
                : "Agent rejected the config change";
          throw new Error(msg);
        }
        // Mode-only: skip immediate caps reload — agent often still echoes the
        // previous currentMode for a beat, which made the chip flicker.
        if (typeof patch.mode !== "string") {
          loadCapabilities(sessionId);
        } else {
          // Soft refresh later after the agent has settled.
          window.setTimeout(() => loadCapabilities(sessionId), 1200);
        }
        // Disk SSOT: only fields that changed (parent merges; never wipe siblings).
        const prefsPatch: SessionComposerPrefs = {};
        if (typeof patch.model === "string") prefsPatch.preferredModel = patch.model;
        if (typeof patch.mode === "string") {
          prefsPatch.preferredMode = normalizeAgentModeId(agent.id, patch.mode);
        }
        if (typeof patch.thinkingEffort === "number") prefsPatch.preferredEffort = patch.thinkingEffort;
        if (typeof patch.effortId === "string") prefsPatch.preferredEffortId = patch.effortId;
        if ("speed" in patch) {
          prefsPatch.preferredSpeed =
            typeof patch.speed === "string" && patch.speed.trim()
              ? patch.speed.trim()
              : null;
        }
        if (typeof patch.alwaysApprove === "boolean") {
          prefsPatch.preferredAlwaysApprove = patch.alwaysApprove;
        }
        if (Object.keys(prefsPatch).length > 0) persistPrefs(prefsPatch);
        // Track recently used model
        if (typeof patch.model === "string") {
          recordModelUsage(patch.model);
        }
        // Remember the chips the user actually settled on — they become the
        // default for the agent's next session.
        recordLastUsedDefaults(agent.id, {
          modelId: typeof patch.model === "string" ? patch.model : chipStateRef.current.model,
          modeId: typeof patch.mode === "string" ? patch.mode : chipStateRef.current.mode,
          effortId:
            typeof patch.effortId === "string" ? patch.effortId : chipStateRef.current.effortId,
          effort:
            typeof patch.thinkingEffort === "number"
              ? patch.thinkingEffort
              : chipStateRef.current.effort,
        });
      } catch (error) {
        revert();
        // Tauri rejects with a plain string for Rust `Err(String)`, and those
        // messages name the real cause ("A turn is already in flight…") — a
        // generic "may not support this option" toast hides exactly that.
        const msg = formatThrownAcpError(error) || "Failed to update (agent may not support this option live)";
        if (msg.includes("does not support reasoning effort")) {
          // grok's per-model gate: Rust just latched the model, so reload caps
          // to drop the Effort control now rather than after the next touch.
          flash(t("composer.effortWriteRejectedFlash"));
          loadCapabilities(sessionId);
        } else {
          // Keep toast short but specific (Claude often rejects wrong effort/mode values).
          flash(msg.length > 140 ? `${msg.slice(0, 140)}…` : msg);
        }
      } finally {
        updating.current = false;
      }
    },
    [sessionId, flash, loadCapabilities, agent.id, caps, onEnsureAgentReady, onSilentPrompt, persistPrefs],
  );
  commitUpdateRef.current = commitUpdate;

  // Early builds persisted the bridge chip's engine-side id as the dialog
  // preference. Normalize it back to the agent-native wire id when the binding
  // loads. If the provider is live, also repair the running session; if spawn
  // injection failed, the stale rule above shows the model that is truly active
  // instead of retrying forever or masking a paid fallback.
  useEffect(() => {
    if (!capsLive || !caps || !bridgeSelection) return;
    if (!reportsNativeBridgeModel(agent.id)) return;
    const stored = sessionPrefs?.preferredModel?.trim() || null;
    if (stored !== bridgeSelection.modelId) return;

    const repairKey = `${sessionId}:${agent.id}:${bridgeSelection.modelId}:${stored}`;
    if (bridgePrefRepairKey.current === repairKey) return;
    bridgePrefRepairKey.current = repairKey;

    const wire = nativeBridgeModelId(agent.id, bridgeSelection.modelId);
    persistPrefs({ preferredModel: wire });
    const advertised =
      caps.models.length === 0 || caps.models.some((model) => model.id === wire);
    if (advertised && caps.currentModel !== wire) {
      void commitUpdateRef.current({ model: wire }, () => undefined);
    }
  }, [
    agent.id,
    bridgeSelection,
    caps,
    capsLive,
    commitUpdate,
    persistPrefs,
    sessionId,
    sessionPrefs?.preferredModel,
  ]);

  // Restore preferred model/mode/effort once caps are available for this dialog.
  // Cached caps only paint the chips — pushing set_config at an agent that is
  // not connected would start a process the user never asked for.
  //
  // Order matters: model first, then wait for the agent to republish effort
  // options for that model, then push effort. OpenCode resets thought level to
  // the model default (often "high") on every set_model — if we skip or race
  // the effort step, a disk-saved "max" never reaches the agent.
  useEffect(() => {
    if (!caps || !capsLive || sessionId.startsWith("session-empty-")) return;
    const key = `${sessionId}:${agent.id}`;
    if (prefsRestoredKey.current === key) return;

    const prefModel = sessionPrefs?.preferredModel?.trim() || null;
    // Codex disk prefs may still hold pre-acp labels (full-auto → agent-full-access).
    const prefModeRaw = sessionPrefs?.preferredMode?.trim() || null;
    const prefMode = prefModeRaw
      ? normalizeAgentModeId(agent.id, prefModeRaw)
      : null;
    const prefEffortId = sessionPrefs?.preferredEffortId?.trim() || null;
    const prefEffort =
      typeof sessionPrefs?.preferredEffort === "number" && Number.isFinite(sessionPrefs.preferredEffort)
        ? sessionPrefs.preferredEffort
        : null;
    const prefAlways =
      typeof sessionPrefs?.preferredAlwaysApprove === "boolean"
        ? sessionPrefs.preferredAlwaysApprove
        : null;
    const aaSpec = getAcpSupplement(agent.id)?.alwaysApprove;

    const modelOk =
      prefModel &&
      (caps.models.length === 0 || caps.models.some((m) => m.id === prefModel));
    const modeOk =
      prefMode &&
      (caps.modes.length === 0 || caps.modes.some((m) => m.id === prefMode));

    // OpenCode may already sit on the preferred model while omitting Effort
    // from session/new. Re-asserting that model is still work we must do even
    // when disk prefs are otherwise empty.
    const modelAssert = modelAssertForEffortRefresh(
      caps,
      modelOk ? prefModel : caps.currentModel,
    );

    const hasAny = Boolean(
      prefModel ||
        prefMode ||
        prefEffortId ||
        prefEffort != null ||
        (aaSpec && prefAlways != null) ||
        modelAssert,
    );
    if (!hasAny) {
      prefsRestoredKey.current = key;
      // Nothing saved for this dialog: adopt the chips the user is looking at
      // (agent cache / harness defaults) as its prefs. Without this a dialog
      // whose model/effort were inherited never wrote them, so the next launch
      // repainted the harness defaults over the selection ("it changes by
      // itself when I click the dialog").
      const adopted: SessionComposerPrefs = {};
      if (caps.currentModel) adopted.preferredModel = caps.currentModel;
      if (caps.currentMode) {
        adopted.preferredMode = normalizeAgentModeId(agent.id, caps.currentMode);
      }
      if (caps.currentEffortId) adopted.preferredEffortId = caps.currentEffortId;
      else if (caps.currentEffort != null) adopted.preferredEffort = caps.currentEffort;
      else if (caps.thinkingEffort != null) adopted.preferredEffort = caps.thinkingEffort.default;
      if (Object.keys(adopted).length > 0) persistPrefs(adopted);
      return;
    }

    // Claim the key before the async work so handshake re-entries do not fan
    // out parallel restores. Failures still leave disk prefs intact for next warm.
    prefsRestoredKey.current = key;

    // Optimistic UI for model/mode; effort waits until we know the model list.
    if (modelOk && prefModel) setCurrentModel(prefModel);
    if (modeOk && prefMode) setCurrentMode(prefMode);
    if (aaSpec && prefAlways != null) setAlwaysApprove(prefAlways);
    // Show saved effort immediately when the *current* catalog already has it
    // (same-model reconnect). After a model switch the list is wrong until live.
    if (
      prefEffortId &&
      (caps.effortOptions ?? []).some((o) => o.id === prefEffortId)
    ) {
      setCurrentEffortId(prefEffortId);
    } else if (
      prefEffort != null &&
      caps.thinkingEffort != null &&
      prefEffort >= caps.thinkingEffort.min &&
      prefEffort <= caps.thinkingEffort.max
    ) {
      setCurrentEffort(prefEffort);
    }

    // Pin so late set_config / loadCapabilities echoes of "high" cannot paint
    // over the dialog's saved "max" while we finish the push.
    if (prefEffortId) pinOptions({ effortId: prefEffortId });
    else if (prefEffort != null) pinOptions({ effort: prefEffort });
    if (prefModel) pinOptions({ model: prefModel });
    if (prefMode) pinOptions({ mode: prefMode });

    // Only a dialog change / dead agent invalidates this job. A cleanup flag
    // here cancelled the sequence whenever caps or sessionPrefs identity
    // changed — which happens as soon as step 1 persists a model — so the
    // always-approve replay (the last step) never ran on startup.
    const generation = ++restoreGeneration.current;
    const alive = () => generation === restoreGeneration.current;

    void (async () => {
      const baseline = caps;

      // 1) Model — switching resets agent-side effort to the model default.
      //    Also re-assert when preferred already matches but Effort was omitted
      //    from session/new (OpenCode / Zed #31961 class of bug).
      if (modelAssert) {
        await commitUpdate({ model: modelAssert.model }, () => {
          if (alive()) setCurrentModel(baseline.currentModel);
        });
      }

      // 2) Wait until live caps reflect the preferred model (effort options
      //    are re-advertised with it). getSessionCapabilities is in-memory and
      //    cheap; a few short polls cover OpenCode's post-set_model refresh.
      const needModelWait = Boolean(modelAssert);
      let live = baseline;
      if (needModelWait && modelAssert) {
        for (let i = 0; i < 8; i++) {
          if (!alive()) return;
          await new Promise((r) => window.setTimeout(r, 80 + i * 40));
          const next = await getSessionCapabilities(sessionId).catch(() => null);
          if (!next) continue;
          live = next;
          const onTarget = next.currentModel === modelAssert.model;
          const effortReady =
            Boolean(next.effortConfigId) || (next.effortOptions?.length ?? 0) > 0;
          // switch: land on the model first; republish: wait for Effort echo.
          if (modelAssert.reason === "switch" ? onTarget : effortReady) break;
        }
      } else {
        const next = await getSessionCapabilities(sessionId).catch(() => null);
        if (next) live = next;
      }
      if (!alive()) return;

      // 3) Drift only after the preferred model is the one we are judging —
      //    otherwise a default-model catalog (no "max") erases a deepseek "max".
      //    Pass agentId so Codex legacy mode labels remap instead of wipe.
      if (driftCheckedKey.current !== key) {
        driftCheckedKey.current = key;
        const drift = detectCapabilityDrift(sessionPrefs, live, agent.id);
        if (drift) {
          // Silent rewrite (legacy full-auto → agent-full-access) — no toast.
          if (drift.issues.length > 0) {
            flash(drift.summary.length > 140 ? `${drift.summary.slice(0, 140)}…` : drift.summary);
          }
          onSessionPrefsChange?.(drift.clearedPrefs);
        }
      }

      // 4) Mode — Codex always re-push: optimistic currentMode can match the
      //    chip while the harness is still on default "agent" (workspace sandbox).
      const codexMode = agent.id === "codex" || agent.id === "codex-acp";
      if (modeOk && prefMode && (codexMode || prefMode !== live.currentMode)) {
        await commitUpdate({ mode: prefMode }, () => {
          if (alive()) setCurrentMode(live.currentMode);
        });
      }

      // 5) Always-approve is session-local on Grok; replay the slash after warm.
      // Only push when the user wants ON — default is ask, so re-sending "off"
      // just burns a turn. A live turn owns the connection, so the replay waits
      // for it to finish rather than being rejected as "already in flight".
      if (aaSpec && prefAlways === true) {
        if (sessionStatusRef.current === "running") {
          deferredAlwaysApprove.current = true;
        } else {
          await commitUpdate({ alwaysApprove: true }, () => {
            if (alive()) setAlwaysApprove(false);
          });
        }
      }

      // 6) Effort — always against post-model caps. OpenCode's model switch
      //    leaves currentEffortId at "high" even when disk says "max".
      //
      // Prefer membership in effortOptions, but after a model switch the
      // refreshed list can lag: if the agent still advertises an effort
      // config id, try the saved value once. Rejection keeps disk intact
      // (commitUpdate reverts the chip).
      const options = live.effortOptions ?? [];
      // A saved "max" from another model is not on this model's menu. Clamp so
      // the chip, the wire and disk all say the same thing (2026-11-27: opencode
      // answered -32602 effort not found: max while the chip still claimed Max).
      const targetEffortId = prefEffortId
        ? clampEffortIdToLiveMenu(prefEffortId, live)
        : null;
      const liveEffortIdOk =
        Boolean(targetEffortId) && options.some((o) => o.id === targetEffortId);
      const liveNumericOk =
        prefEffort != null &&
        live.thinkingEffort != null &&
        prefEffort >= live.thinkingEffort.min &&
        prefEffort <= live.thinkingEffort.max;
      const effortRejectedLive = effortWriteRejectedFor(live, live.currentModel);
      const canTryEffortId =
        !effortRejectedLive &&
        Boolean(targetEffortId) &&
        (liveEffortIdOk || (Boolean(live.effortConfigId) && needModelWait));

      if (targetEffortId && !canTryEffortId) {
        // Not on this model's menu and we have no config id to probe — leave
        // the agent default on the chip; disk still holds the preference.
        if (alive()) setCurrentEffortId(live.currentEffortId);
        unpinOption("effortId");
      } else if (canTryEffortId && targetEffortId) {
        if (alive()) setCurrentEffortId(targetEffortId);
        if (targetEffortId !== live.currentEffortId) {
          await commitUpdate({ effortId: targetEffortId }, () => {
            if (alive()) {
              unpinOption("effortId");
              setCurrentEffortId(live.currentEffortId);
            }
          });
        } else {
          unpinOption("effortId");
        }
      } else if (liveNumericOk && !effortRejectedLive && prefEffort != null) {
        if (alive()) setCurrentEffort(prefEffort);
        if (live.currentEffort == null || Math.abs(live.currentEffort - prefEffort) > 1e-6) {
          await commitUpdate({ thinkingEffort: prefEffort }, () => {
            if (alive()) {
              unpinOption("effort");
              setCurrentEffort(live.currentEffort);
            }
          });
        } else {
          unpinOption("effort");
        }
      } else {
        unpinOption("effortId");
        unpinOption("effort");
      }

      // Drop model/mode pins after the full restore sequence settles.
      unpinOption("model");
      unpinOption("mode");

      // Wholly-unsaved dialog (e.g. OpenCode republished a model to surface the
      // Effort menu): remember the settled live chips, or the next launch will
      // have nothing to restore.
      if (alive() && !prefModel && !prefMode && !prefEffortId && prefEffort == null) {
        const adopted: SessionComposerPrefs = {};
        if (live.currentModel) adopted.preferredModel = live.currentModel;
        if (live.currentMode) {
          adopted.preferredMode = normalizeAgentModeId(agent.id, live.currentMode);
        }
        if (live.currentEffortId) adopted.preferredEffortId = live.currentEffortId;
        else if (live.currentEffort != null) adopted.preferredEffort = live.currentEffort;
        if (Object.keys(adopted).length > 0) persistPrefs(adopted);
      }
    })();

    // commitUpdate / pin helpers are stable enough; re-run only when the
    // dialog's live caps identity or saved prefs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caps, capsLive, sessionId, agent.id, sessionPrefs]);

  // Keep version badges warm for the whole app life: subscribe + background
  // refresh (local `--version` always, registry on a TTL). Opening the menu
  // no longer re-probes from scratch.
  useEffect(() => {
    // Browser preview still subscribes: the reference scene has canned versions.
    if (!isTauriRuntime() && previewScene() !== "ref") return;
    setAgentVersionInfo(getCachedAgentVersions());
    const unsub = subscribeAgentVersions(setAgentVersionInfo);
    void refreshAgentVersions();
    return unsub;
  }, []);

  // Drop offline catalog when the installed CLI version advanced (post-update).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const info = agentVersionInfo[agent.id];
    if (info?.installed) {
      invalidateCapsIfAgentUpdated(agent.id, info.installed);
    }
  }, [agent.id, agentVersionInfo]);

  // ── Send / Interrupt ───────────────────────────────────────────────────────
  // Only a live turn (`running`) blocks send. `starting` must NOT freeze the
  // composer — warm happens in the background; send will wait for ready.
  const isBusy = sessionStatus === "running";
  const isWarming = sessionStatus === "starting";
  // Prefer advertised cancel; still offer interrupt while running (Esc×2 / button).
  const canCancel = isBusy && (caps?.supportsCancel ?? true);

  // Replay a deferred Grok Always-approve once the live turn finishes.
  useEffect(() => {
    if (isBusy || !deferredAlwaysApprove.current) return;
    if (!getAcpSupplement(agent.id)?.alwaysApprove) return;
    if (!sessionId || sessionId.startsWith("session-empty-")) return;
    deferredAlwaysApprove.current = false;
    void commitUpdate({ alwaysApprove: true }, () => setAlwaysApprove(false));
  }, [isBusy, agent.id, sessionId, commitUpdate]);

  const clearDropSuggest = useCallback(() => {
    setDraftAfterDrop(null);
    setSuggestDroppedPaths([]);
  }, []);

  const readySessionReferences = sessionReferences.filter(
    (chip) => chip.status === "ready" && chip.snapshot != null,
  );
  const hasPendingSessionReference = sessionReferences.some(
    (chip) => chip.status === "loading",
  );
  const hasComposerContent =
    hasSubstantialPromptText(draft) ||
    imageAttachments.length > 0 ||
    readySessionReferences.length > 0;

  const submitText = useCallback(
    (
      text: string,
      scheduleAtMs?: number,
      sendIntent?: "interrupt" | "wait",
      keepScroll?: boolean,
    ) => {
      // Busy turns barge in via App (cancel the live prompt, then send).
      // Empty draft while busy still uses the Stop button / Esc x2 for interrupt.
      if (!sessionId) return;
      if (hasPendingSessionReference) {
        flash(t("composer.sessionReferencePending"));
        return;
      }
      const refs = sessionReferences.filter(
        (chip) => chip.status === "ready" && chip.snapshot != null,
      );
      const activePills = mentionBindingsRef.current;
      const plainText = serializeDraftPlain(text, activePills);
      // Allow send with only images / session references / empty text.
      if (!hasSubstantialPromptText(text) && imageAttachments.length === 0 && refs.length === 0) return;
      if (scheduleAtMs != null && !onScheduleSend) return;
      if (scheduleAtMs == null) onWarmAgent?.();
      // 1C: remember what was sent (newest first, max 200) for ArrowUp recall.
      if (plainText.trim()) {
        const nextHistory = recordPromptHistory(sessionId, plainText);
        setPromptHistory(nextHistory);
      }
      setHistoryIndex(-1);
      historySavedDraftRef.current = "";
      setHistoryPickerOpen(false);
      // Chips are quoted in full after the user's own words. A failed chip is
      // left out (and the user is told) instead of sending a half snapshot.
      if (refs.length < sessionReferences.length) {
        flash(t("composer.sessionReferenceSkipped"));
      }
      const outgoingText = withSessionReferenceText(plainText, refs);
      // Images go as ACP image blocks, not as files the agent must open.
      const dropped = [...droppedPathsRef.current].filter(
        (p, i, arr) => arr.indexOf(p) === i,
      );
      const droppedInText = dropped.filter((p) => plainText.includes(p));
      const sentWith = currentModel ?? (caps && caps.models.length > 0 ? caps.models[0]!.id : null);
      if (sentWith) recordModelUsage(sentWith);

      // Snapshot chips the user actually sees (optimistic currentMode/currentModel),
      // not parent sessionCapabilities — mode switch delays caps reload on purpose.
      const modeId = currentMode ?? (caps && caps.modes.length > 0 ? caps.modes[0]!.id : null);
      const modeLabel =
        (modeId && caps?.modes.find((m) => m.id === modeId)?.label) || modeId || null;
      // Cross-use pick: snapshot shows the bridged model the chip displays, not
      // the native id the agent still reports underneath — unless the agent
      // reports a *different* shared id (bridgeStale): then the binding never
      // took effect and the snapshot must tell the truth (2026-10-24 incident:
      // chip said GLM 5.3 while the session ran pay-per-use deepseek-v4-pro).
      const modelId =
        bridgeActive && bridgeSelection && !bridgeStale
          ? bridgeSubmissionModelId(agent.id, bridgeSelection.modelId)
          : sentWith;
      const modelLabel =
        bridgeActive && bridgeSelection && !bridgeStale
          ? bridgeSelection.label
          : (sentWith && caps?.models.find((m) => m.id === sentWith)?.label) || sentWith || null;
      const nativeProvider = sentWith
        ? modelProviderGroup(caps?.models.find((m) => m.id === sentWith) ?? {
            id: sentWith,
            label: sentWith,
            description: undefined,
          })
        : null;
      const providerLabel =
        (bridgeActive && bridgeSelection && !bridgeStale
          ? modelProviderLabelForId(bridgeSelection.modelId, modelSources)
          : modelProviderLabelForId(sentWith, modelSources)) ??
        (nativeProvider && nativeProvider !== "Models" ? nativeProvider : null);
      const effortOpts = caps?.effortOptions ?? [];
      const effortLabelVal =
        currentEffortId != null
          ? prettyEffortLabel(
              effortOpts.find((o) => o.id === currentEffortId)?.label,
              currentEffortId,
            )
          : currentEffort != null
            ? effortLabel(currentEffort)
            : null;

      // Keep draft text clean for the You card. Flush the cache now so an
      // in-flight empty→Chat create cannot resurrect the sent text.
      writeDraftCache(sessionId, "");
      writePillCache(sessionId, []);
      removeStoredDraft(sessionId);
      if (draftPersistTimerRef.current) {
        clearTimeout(draftPersistTimerRef.current);
        draftPersistTimerRef.current = null;
      }
      const snap = {
        modeId,
        modeLabel,
        modelId,
        modelLabel,
        providerLabel,
        effortId: currentEffortId,
        effort: currentEffort,
        effortLabel: effortLabelVal,
      };
      const images = imageAttachments.length > 0 ? imageAttachments : undefined;
      const finalOutgoing = appendSubagentTargetHints(outgoingText, activePills);
      if (scheduleAtMs != null && onScheduleSend) {
        onScheduleSend(scheduleAtMs, finalOutgoing, droppedInText, images, snap);
      } else {
        onSend(finalOutgoing, droppedInText, images, snap, undefined, sendIntent, keepScroll);
      }
      droppedPathsRef.current.clear();
      lastDomTextRef.current = null;
      pendingCaretRef.current = { start: 0, end: 0 };
      setDraft("");
      setMentionBindings([]);
      mentionBindingsRef.current = [];
      setImageAttachments([]);
      sessionReferencesRef.current = [];
      setSessionReferences([]);
      clearSessionReferenceCache(sessionId);
      setAnnotatingId(null);
      clearDropSuggest();
    },
    [
      sessionId,
      onWarmAgent,
      currentModel,
      currentMode,
      currentEffort,
      currentEffortId,
      caps,
      onSend,
      onScheduleSend,
      clearDropSuggest,
      imageAttachments,
      sessionReferences,
      hasPendingSessionReference,
      flash,
      t,
      bridgeActive,
      bridgeSelection,
      bridgeStale,
      agent.id,
    ],
  );

  const submit = useCallback(() => {
    // Empty draft is OK when parent has quote-pins (App merges on send).
    submitText(draft);
  }, [submitText, draft]);

  const suggestRound = useMemo(
    () => suggestionRoundKey(sessionId, sessionEvents),
    [sessionId, sessionEvents],
  );
  const suggestions: Suggestion[] = useMemo(() => {
    if (!suggestionsEnabledCached()) return [];
    if (isComposing) return [];
    if (dismissedSuggestKey === suggestRound) return [];
    if (draft.trim() && !(draftAfterDrop != null && draft === draftAfterDrop)) return [];
    return suggestFor({
      events: sessionEvents,
      sessionStatus,
      droppedPaths: suggestDroppedPaths,
      draft,
      draftAfterDrop,
    });
  }, [
    sessionEvents,
    sessionStatus,
    suggestDroppedPaths,
    draft,
    draftAfterDrop,
    isComposing,
    dismissedSuggestKey,
    suggestRound,
  ]);

  const sendSuggestion = (chip: Suggestion) => {
    // Paths from drop stay in the draft; append chip intent when draft is path-only.
    let text = chip.text;
    if (draftAfterDrop != null && draft === draftAfterDrop && draft.trim()) {
      text = `${draft.trim()}\n${chip.text}`;
    }
    submitText(text);
  };

  /** Insert dropped paths: images → pills; other files → draft text. */
  const insertDroppedPaths = useCallback((paths: string[]) => {
    const unique = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
    if (unique.length === 0) return;
    const images = unique.filter(isImagePath);
    const others = unique.filter((p) => !isImagePath(p));

    if (images.length > 0) {
      setImageAttachments((current) => {
        const existing = new Set(current.map((a) => a.path.toLowerCase()));
        const added = images
          .filter((p) => !existing.has(p.toLowerCase()))
          .map(attachmentFromPath);
        // Auto-open annotator for the first new image, unless 设置 turned it off.
        const firstAdded = added[0];
        if (firstAdded && autoAnnotate) {
          requestAnimationFrame(() => setAnnotatingId(firstAdded.id));
        }
        return [...current, ...added];
      });
      setSuggestDroppedPaths(images);
      // Path-only draft after image drop still counts as "empty" for chips.
      setDraftAfterDrop((d) => d ?? draft);
    }

    if (others.length === 0) return;
    for (const path of others) droppedPathsRef.current.add(path);
    const chunk = others.join("\n");
    const el = editorRef.current;
    if (!el) {
      setDraft((current) => {
        const next = current ? `${current}\n${chunk}` : chunk;
        setDraftAfterDrop(next);
        setSuggestDroppedPaths((prev) => [...new Set([...prev, ...others])]);
        return next;
      });
      return;
    }
    const domState = getEditorState(el);
    const start = domState.caretStart;
    const end = domState.caretEnd;
    const before = domState.text.slice(0, start);
    const after = domState.text.slice(end);
    const needsLead = before.length > 0 && !before.endsWith("\n") && !before.endsWith(" ");
    const needsTrail = after.length > 0 && !after.startsWith("\n") && !after.startsWith(" ");
    const inserted = `${needsLead ? "\n" : ""}${chunk}${needsTrail ? "\n" : ""}`;
    const next = `${before}${inserted}${after}`;
    const nextCaret = before.length + inserted.length;
    lastDomTextRef.current = null;
    pendingCaretRef.current = { start: nextCaret, end: nextCaret };
    setDraft(next);
    setDraftAfterDrop(next);
    setSuggestDroppedPaths((prev) => [...new Set([...prev, ...others])]);
    requestAnimationFrame(() => {
      el.focus();
    });
  }, [autoAnnotate, draft]);

  /** Text/link drops (vendor wry patch channel): insert at the caret, no attachments. */
  const insertDroppedText = useCallback((raw: string) => {
    const chunk = raw.trim();
    if (!chunk) return;
    const el = editorRef.current;
    if (!el) {
      setDraft((current) => (current ? `${current}\n${chunk}` : chunk));
      return;
    }
    const domState = getEditorState(el);
    const start = domState.caretStart;
    const end = domState.caretEnd;
    const before = domState.text.slice(0, start);
    const after = domState.text.slice(end);
    const needsLead = before.length > 0 && !before.endsWith("\n") && !before.endsWith(" ");
    const needsTrail = after.length > 0 && !after.startsWith("\n") && !after.startsWith(" ");
    const inserted = `${needsLead ? "\n" : ""}${chunk}${needsTrail ? "\n" : ""}`;
    const next = `${before}${inserted}${after}`;
    const nextCaret = before.length + inserted.length;
    lastDomTextRef.current = null;
    pendingCaretRef.current = { start: nextCaret, end: nextCaret };
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
    });
  }, []);

  const removeSessionReference = useCallback((target: SessionReferenceTarget) => {
    sessionReferencesRef.current = sessionReferencesRef.current.filter(
      (chip) => chip.target.sessionId !== target.sessionId,
    );
    setSessionReferences((current) =>
      current.filter((chip) => chip.target.sessionId !== target.sessionId),
    );
  }, []);

  /**
   * Add one explicit reference. The id is the dedupe key; the transcript is not
   * touched until this runs, and only this reference's tail window is read.
   */
  const addSessionReference = useCallback(
    (raw: SessionReferenceTarget | null | undefined) => {
      const target = normalizeSessionReferenceTarget(raw);
      if (!target) return;
      const current = sessionReferencesRef.current;
      if (current.some((chip) => chip.target.sessionId === target.sessionId)) {
        flash(t("composer.sessionReferenceDuplicate"));
        return;
      }
      if (current.length >= SESSION_REFERENCE_MAX_CHIPS) {
        flash(t("composer.sessionReferenceLimit", { count: SESSION_REFERENCE_MAX_CHIPS }));
        return;
      }
      const loading: SessionReferenceChipState = {
        target,
        status: "loading",
        snapshot: null,
        error: null,
        errorDetail: null,
      };
      // Update the ref before the state render so a second paste/drop in the
      // same tick cannot slip a duplicate chip past the id check.
      sessionReferencesRef.current = [...current, loading];
      setSessionReferences((existing) => [...existing, loading]);
      void loadSessionReferenceChip(target).then((loaded) => {
        // A chip removed while its read was in flight stays removed.
        sessionReferencesRef.current = sessionReferencesRef.current.map((chip) =>
          chip.target.sessionId === target.sessionId ? loaded : chip,
        );
        setSessionReferences((existing) =>
          existing.map((chip) =>
            chip.target.sessionId === target.sessionId ? loaded : chip,
          ),
        );
      });
    },
    [flash, t],
  );

  /**
   * DOM path for a future session-row drag/context action. Only the focused
   * composer answers, so split panes do not all grow the same chip.
   */
  useEffect(() => {
    if (!isFocused || isEmptySession) return;
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      addSessionReference(normalizeSessionReferenceTarget(detail));
    };
    window.addEventListener(SESSION_REFERENCE_EVENT, onAdd);
    return () => window.removeEventListener(SESSION_REFERENCE_EVENT, onAdd);
  }, [addSessionReference, isEmptySession, isFocused]);

  /**
   * Save a COPY of the draft (+ image attachment paths) into the memo box.
   * The composer keeps its text — this is stash-for-later, not send.
   */
  const saveDraftToMemo = useCallback(() => {
    const text = serializeDraftPlain(draft, mentionBindingsRef.current).trim();
    const paths = imageAttachments.map((attachment) => attachment.path);
    if (!text && paths.length === 0) return;
    void (async () => {
      let ok = true;
      if (text) {
        const saved = await memoSaveText(text, undefined, t("memo.sourceComposer"));
        if (!saved) ok = false;
      }
      if (paths.length > 0) {
        try {
          await memoSavePaths(paths, t("memo.sourceComposer"));
        } catch {
          ok = false;
        }
      }
      if (ok) {
        showToast({ text: t("memo.saved") });
        onMemoSaved?.();
      } else {
        showToast({ text: t("memo.saveFailed"), tone: "error" });
      }
    })();
  }, [draft, imageAttachments, onMemoSaved, t]);

  /** Encode a File/Blob as base64 (chunked — large screenshots blow the call stack with spread). */
  const fileToBase64 = async (file: Blob): Promise<string> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunk = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  };

  /**
   * Clipboard paste:
   * - Explorer copy → pair the pasted `File`s (name+size, no path) with the
   *   OS clipboard's CF_HDROP entries and attach by real path, as a drop is.
   * - Screenshots / "Copy Image" (no file behind them) → temp file → pills.
   * - Plain text keeps the default paste.
   */
  const onComposerPaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      const dt = event.clipboardData;
      if (!dt) return;
      const inlineBypass = inlinePasteRef.current;
      inlinePasteRef.current = false;

      // Prefer image items (Win+Shift+S, browser "Copy Image").
      const imageItems = Array.from(dt.items ?? []).filter(
        (item) => item.kind === "file" && item.type.startsWith("image/"),
      );

      // DataTransferItem is event-scoped in WebView2. Capture the bitmap File
      // now: waiting for the CF_HDROP lookup below can otherwise leave only
      // an expired item whose getAsFile() returns null.
      const pastedImageFiles = snapshotPasteImageFiles(imageItems);

      // Also pick up FileList entries that look like images (Explorer copy + paste).
      const pastedFiles = Array.from(dt.files ?? []);
      const fileListImages = pastedFiles.filter(
        (f) =>
          (f.type && f.type.startsWith("image/")) ||
          isImagePath(f.name) ||
          isImagePath((f as File & { path?: string }).path ?? ""),
      );

      const hasImagePayload = pastedImageFiles.length > 0 || fileListImages.length > 0;
      // Any pasted File may have a real file behind it (Explorer copy); the
      // path pairing needs the desktop clipboard.
      const wantsFileAttach =
        isTauriRuntime() && pastedFiles.length > 0 && imageItems.length === 0;
      if (!hasImagePayload && !wantsFileAttach) {
        const pastedText = dt.getData("text/plain");
        // Always prevent rich HTML paste inside contenteditable.
        event.preventDefault();
        if (!pastedText) return;

        // A link-only paste is an explicit session reference, not draft text.
        if (!inlineBypass) {
          const sessionTarget = parseSessionReferenceText(pastedText);
          if (sessionTarget) {
            addSessionReference(sessionTarget);
            return;
          }
        }
        onPasteText?.(pastedText);

        const field = event.currentTarget;
        const domState = getEditorState(field);
        const start = domState.caretStart;
        const end = domState.caretEnd;
        const baseValue = domState.text;

        if (inlineBypass || !shouldFoldPastedText(pastedText, baseValue, start, end)) {
          const next = baseValue.slice(0, start) + pastedText + baseValue.slice(end);
          const nextCaret = start + pastedText.length;
          lastDomTextRef.current = null;
          pendingCaretRef.current = { start: nextCaret, end: nextCaret };
          setDraft(next);
          setCaret(nextCaret);
          return;
        }

        if (!isTauriRuntime()) {
          const next = baseValue.slice(0, start) + pastedText + baseValue.slice(end);
          const nextCaret = start + pastedText.length;
          lastDomTextRef.current = null;
          pendingCaretRef.current = { start: nextCaret, end: nextCaret };
          setDraft(next);
          setCaret(nextCaret);
          flash(t("composer.pasteTextNeedsDesktop"));
          return;
        }

        void (async () => {
          try {
            const saved = await savePastedText(pastedText);
            droppedPathsRef.current.add(saved.path);

            const existing = findPastedTextReferenceCaret(baseValue, saved.path);
            if (existing >= 0) {
              flash(t("composer.pasteTextAlreadyAttached"));
              const el = editorRef.current;
              if (el) {
                el.focus();
                setEditorCaret(el, existing, existing);
              }
              return;
            }

            const reference = t("composer.pasteTextReference", {
              size: formatByteSize(saved.byteLength),
              path: saved.path,
            });
            const applied = insertReferenceAtSelection(baseValue, start, end, reference);
            let nextCaret = applied.caret;
            lastDomTextRef.current = null;
            setDraft((current) => {
              if (current === baseValue) return applied.value;
              const already = findPastedTextReferenceCaret(current, saved.path);
              if (already >= 0) {
                nextCaret = already;
                return current;
              }
              const next = insertReferenceAtSelection(current, start, end, reference);
              nextCaret = next.caret;
              return next.value;
            });
            pendingCaretRef.current = { start: nextCaret, end: nextCaret };
            requestAnimationFrame(() => {
              editorRef.current?.focus();
            });
          } catch (err) {
            const raw = err instanceof Error ? err.message : String(err);
            const reason = raw.length > 160 ? `${raw.slice(0, 160)}...` : raw;
            flash(t("composer.pasteTextFailed", { reason }));
          }
        })();
        return;
      }

      event.preventDefault();

      void (async () => {
        try {
          if (!isTauriRuntime()) {
            flash("Paste image requires the desktop app");
            return;
          }

          const paths: string[] = [];
          const seen = new Set<string>();

          const absorbFile = async (file: File | null) => {
            if (!file) return;
            const existingPath = (file as File & { path?: string }).path?.trim();
            if (existingPath && isImagePath(existingPath)) {
              const key = existingPath.toLowerCase();
              if (!seen.has(key)) {
                seen.add(key);
                paths.push(existingPath);
              }
              return;
            }
            // Raw clipboard bitmap — no filesystem path; materialize under ~/.marionette/clipboard.
            const mime = file.type && file.type.startsWith("image/") ? file.type : "image/png";
            const b64 = await fileToBase64(file);
            const saved = await savePastedImage(b64, mime);
            const key = saved.path.toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              paths.push(saved.path);
            }
          };

          // 1) Explorer copy: pair each pasted File with its OS clipboard
          //    entry and attach by the real path, as a drop does (also for
          //    images — the real path beats a byte copy). Rest has no file
          //    behind it: screenshots materialize as below, nothing else does.
          if (pastedFiles.length > 0) {
            const entries = await readClipboardFiles();
            if (entries.length > 0) {
              const paired = pairPastedFilesWithPaths(pastedFiles, entries);
              for (const p of paired.paths) {
                const key = p.toLowerCase();
                if (!seen.has(key)) {
                  seen.add(key);
                  paths.push(p);
                }
              }
              for (const file of paired.rest) {
                if (
                  (file.type && file.type.startsWith("image/")) ||
                  isImagePath(file.name)
                ) {
                  await absorbFile(file);
                }
              }
              if (paths.length > 0) {
                insertDroppedPaths(paths);
                return;
              }
            }
          }

          // 2) Bitmap paste without a file behind it.
          if (!hasImagePayload) return;
          if (pastedImageFiles.length > 0) {
            for (const file of pastedImageFiles) {
              await absorbFile(file);
            }
          } else {
            for (const file of fileListImages) {
              await absorbFile(file);
            }
          }

          if (paths.length === 0) {
            flash("Could not read pasted image");
            return;
          }
          insertDroppedPaths(paths);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          flash(msg.length > 140 ? `${msg.slice(0, 140)}…` : msg);
        }
      })();
    },
    [addSessionReference, flash, insertDroppedPaths, onPasteText, t],
  );

  const pathsFromDataTransfer = (dt: DataTransfer | null): string[] => {
    if (!dt) return [];
    const fromFiles: string[] = [];
    if (dt.files?.length) {
      for (const file of Array.from(dt.files)) {
        // Tauri webview File objects often include absolute path.
        const path = (file as File & { path?: string }).path;
        fromFiles.push(path && path.trim() ? path : file.name);
      }
    }
    if (fromFiles.length > 0) return fromFiles;

    const uriList = dt.getData("text/uri-list");
    if (uriList) {
      return uriList
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => {
          if (line.startsWith("file:///")) {
            try {
              const decoded = decodeURIComponent(line.replace(/^file:\/\/\//, "").replace(/^file:\/\//, ""));
              // Windows: file:///D:/foo → D:/foo
              return decoded.replace(/^\/([A-Za-z]:)/, "$1").replace(/\//g, "\\");
            } catch {
              return line;
            }
          }
          return line;
        });
    }

    const plain = dt.getData("text/plain");
    if (plain && /[\\/]/.test(plain)) {
      return plain
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
    return [];
  };

  // Browser mock: HTML5 DnD. Desktop (Tauri) uses onDragDropEvent below for
  // absolute paths — EXCEPT in-page memo drags, which never cross the OS/OLE
  // boundary and only exist as HTML5 events (must match lib/memos.ts).
  const isMemoDrag = (dt: DataTransfer) =>
    Array.from(dt.types).includes("application/x-marionette-memo");
  const isSeenImageDrag = (dt: DataTransfer) => hasSeenImageDrag(dt);
  const isSessionRefDrag = (dt: DataTransfer) => hasSessionReferenceDrag(dt);

  const onComposerDragEnter = (event: ReactDragEvent) => {
    if (
      isTauriRuntime() &&
      !isMemoDrag(event.dataTransfer) &&
      !isSeenImageDrag(event.dataTransfer) &&
      !isSessionRefDrag(event.dataTransfer)
    ) return;
    if (
      ![...event.dataTransfer.types].some(
        (t) =>
          t === "Files" ||
          t === "text/uri-list" ||
          t === "text/plain" ||
          t === "application/x-marionette-memo" ||
          t === SEEN_IMAGE_DRAG_TYPE ||
          t === SESSION_REFERENCE_DRAG_TYPE,
      )
    ) {
      return;
    }
    event.preventDefault();
    dropDepth.current += 1;
    setDropActive(true);
  };

  const onComposerDragOver = (event: ReactDragEvent) => {
    if (
      isTauriRuntime() &&
      !isMemoDrag(event.dataTransfer) &&
      !isSeenImageDrag(event.dataTransfer) &&
      !isSessionRefDrag(event.dataTransfer)
    ) return;
    if (
      ![...event.dataTransfer.types].some(
        (t) =>
          t === "Files" ||
          t === "text/uri-list" ||
          t === "text/plain" ||
          t === "application/x-marionette-memo" ||
          t === SEEN_IMAGE_DRAG_TYPE ||
          t === SESSION_REFERENCE_DRAG_TYPE,
      )
    ) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const onComposerDragLeave = (event: ReactDragEvent) => {
    if (
      isTauriRuntime() &&
      !isMemoDrag(event.dataTransfer) &&
      !isSeenImageDrag(event.dataTransfer) &&
      !isSessionRefDrag(event.dataTransfer)
    ) return;
    event.preventDefault();
    dropDepth.current = Math.max(0, dropDepth.current - 1);
    if (dropDepth.current === 0) setDropActive(false);
  };

  const onComposerDrop = (event: ReactDragEvent) => {
    if (
      isTauriRuntime() &&
      !isMemoDrag(event.dataTransfer) &&
      !isSeenImageDrag(event.dataTransfer) &&
      !isSessionRefDrag(event.dataTransfer)
    ) return;
    event.preventDefault();
    dropDepth.current = 0;
    setDropActive(false);
    // Session references are an in-page HTML5 drag; never let the link fall
    // through to the path heuristic.
    if (isSessionRefDrag(event.dataTransfer)) {
      const target = readSessionReferenceDrag(event.dataTransfer);
      if (target) addSessionReference(target);
      else flash(t("composer.sessionReferenceErrorNotFound"));
      return;
    }
    // Seen-image rail drag: materialize data/blob/remote bytes through the same
    // pasted-image owner first, so Composer only ever accepts a real local path.
    if (isSeenImageDrag(event.dataTransfer)) {
      const dropped = decodeSeenImageDrag(event.dataTransfer.getData(SEEN_IMAGE_DRAG_TYPE));
      if (!dropped) {
        flash(t("composer.dropImageFailed"));
        return;
      }
      void materializeSeenImageSource(dropped.src)
        .then((path) => {
          if (path) insertDroppedPaths([path]);
          else if (/^https?:/i.test(dropped.src)) insertDroppedText(dropped.src);
          else flash(t("composer.dropImageFailed"));
        })
        .catch((error) => {
          const msg = error instanceof Error ? error.message : String(error);
          flash(msg.length > 140 ? `${msg.slice(0, 140)}\u2026` : msg);
        });
      return;
    }
    // In-page memo drag: route by kind BEFORE any path heuristics — a text
    // memo's body can contain "/" and would be misread as a path below.
    const memo = isMemoDrag(event.dataTransfer)
      ? decodeMemoDrag(event.dataTransfer.getData(MEMO_DRAG_TYPE))
      : null;
    if (memo) {
      const plain = event.dataTransfer.getData("text/plain").trim();
      if (memo.kind === "text" || memo.kind === "link") {
        if (plain) insertDroppedText(plain);
        return;
      }
      if (plain) {
        insertDroppedPaths([plain]);
        return;
      }
      flash("Could not read dropped file path");
      return;
    }
    const paths = pathsFromDataTransfer(event.dataTransfer);
    if (paths.length === 0) {
      flash("Could not read dropped file path");
      return;
    }
    insertDroppedPaths(paths);
  };

  // Tauri-native file drops give absolute paths; HTML5 File.path may be missing.

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const field = () => editorRef.current?.closest(".composer__field") as HTMLElement | null;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const payload = event.payload;
        const el = field();
        if (!el) return;

        if (payload.type === "leave") {
          dropDepth.current = 0;
          setDropActive(false);
          return;
        }

        const pos = "position" in payload ? payload.position : null;
        if (!pos) return;
        const rect = el.getBoundingClientRect();
        // Tauri reports physical pixels; scale back to CSS coords.
        const scale = window.devicePixelRatio || 1;
        const x = pos.x / scale;
        const y = pos.y / scale;
        const over =
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

        if (payload.type === "enter" || payload.type === "over") {
          setDropActive(over);
          return;
        }

        if (payload.type === "drop") {
          setDropActive(false);
          dropDepth.current = 0;
          if (!over || !payload.paths?.length) return;
          insertDroppedPaths(payload.paths);
        }
      })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [insertDroppedPaths]);

  // Text/link drags over the field (vendor wry patch channel) while floating.
  // Rect-tested like the file effect above; the memo tab page replaces the
  // composer column while open, so no second consumer competes for the drop.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const field = () => editorRef.current?.closest(".composer__field") as HTMLElement | null;

    void onDragText((event) => {
      if (disposed || isPageDragSource()) return;
      const el = field();
      if (!el) return;
      if (event.kind === "leave") {
        setDropActive(false);
        return;
      }
      const rect = el.getBoundingClientRect();
      // The channel reports physical pixels, same as onDragDropEvent.
      const scale = window.devicePixelRatio || 1;
      const x = event.x / scale;
      const y = event.y / scale;
      const over = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      if (event.kind === "enter" || event.kind === "over") {
        setDropActive(over);
        return;
      }
      setDropActive(false);
      if (event.kind === "drop" && over && event.text.trim()) {
        const target = parseSessionReferenceText(event.text);
        if (target) addSessionReference(target);
        else insertDroppedText(event.text);
      }
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [addSessionReference, insertDroppedText]);

  /** OpenCode-style: Tab cycles execution mode when ≥2 modes exist. */
  const cycleMode = useCallback(
    (direction: 1 | -1) => {
      if (!caps || caps.modes.length < 2) return;
      const modes = caps.modes;
      const current =
        currentMode ?? displayModeSafe(caps) ?? modes[0]?.id ?? null;
      if (!current) return;
      const idx = modes.findIndex((m) => m.id === current);
      const next = modes[(idx < 0 ? 0 : idx + direction + modes.length) % modes.length];
      if (!next || next.id === current) return;
      const prev = current;
      pinOptions({ mode: next.id });
      setCurrentMode(next.id);
      setMenu(null);
      void commitUpdate({ mode: next.id }, () => {
        unpinOption("mode");
        setCurrentMode(prev);
      });
      // No flash toast — label lives on the mode chip; toast felt like flicker.
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [caps, currentMode, commitUpdate, pinOptions, unpinOption],
  );

  const closeInfoMenu = useCallback(
    () => setMenu((current) => (current === "info" ? null : current)),
    [],
  );

  const warmIfNeeded = useCallback(
    (opts?: { force?: boolean }) => {
      // Never start ACP mid-IME — parent status updates re-render and freeze composition.
      if (composingRef.current && !opts?.force) return;
      if (!opts?.force && warmedThisFocusRef.current) return;
      warmedThisFocusRef.current = true;
      // Defer so the keystroke paints first.
      window.setTimeout(() => {
        if (composingRef.current && !opts?.force) return;
        onWarmAgent?.();
      }, 0);
    },
    [onWarmAgent],
  );

  // ── Derived state ──────────────────────────────────────────────────────────
  const hasModes = caps != null && caps.modes.length > 1;
  const hasModels = (caps?.models.length ?? 0) > 0 || (bridgeCatalog?.models.length ?? 0) > 0;
  const effortOptions = caps?.effortOptions ?? [];
  const speedOptions = caps?.speedOptions ?? [];
  const hasSpeed = speedOptions.length > 0;
  const speedLabel =
    speedOptions.find((o) => o.id === (currentSpeed ?? caps?.currentSpeed ?? ""))?.label ??
    null;
  // Codex persistent mode is an *effort level* ("Keep working on long-running
  // tasks"), advertised by the model itself. The chip is the shortcut; the menu
  // keeps the agent's own list.
  const persistentOption = effortOptions.find(
    (o) => o.id.trim().toLowerCase() === "persistent",
  );
  const persistentOn = (currentEffortId ?? "").trim().toLowerCase() === "persistent";
  const togglePersistent = () => {
    if (!persistentOption) return;
    const prev = currentEffortId;
    if (persistentOn) {
      const remember = effortBeforePersistentRef.current;
      const fallback =
        (remember && effortOptions.some((o) => o.id === remember) ? remember : null) ??
        effortOptions.find((o) => o.id.trim().toLowerCase() !== "persistent")?.id ??
        null;
      if (!fallback) {
        flash("This model has no other effort level to return to");
        return;
      }
      setCurrentEffortId(fallback);
      pinOptions({ effortId: fallback });
      void commitUpdate({ effortId: fallback }, () => {
        unpinOption("effortId");
        setCurrentEffortId(prev);
      });
    } else {
      effortBeforePersistentRef.current = currentEffortId;
      setCurrentEffortId(persistentOption.id);
      pinOptions({ effortId: persistentOption.id });
      void commitUpdate({ effortId: persistentOption.id }, () => {
        unpinOption("effortId");
        setCurrentEffortId(prev);
      });
    }
  };
  const agentSupplement = getAcpSupplement(agent.id);
  const alwaysApproveSpec = agentSupplement?.alwaysApprove ?? null;
  // Only show effort when the live agent registered the option. Claude omits
  // `effort` entirely for models without supportsEffort (e.g. Haiku after
  // model switch) — inventing it yields:
  //   Unknown config option: effort
  // and a stale Effort menu would crash on thinkingEffort!.default.
  // Exception: Grok carries effort on session/set_model `_meta` (no config id).
  // A model the agent rejected effort writes for (grok ≥1.0.5x per-model gate)
  // loses the knob the same way — advertised tiers or not, no write sticks.
  const effortRejected = effortWriteRejectedFor(
    caps,
    currentModel ?? caps?.currentModel ?? null,
  );
  const hasStringEffort =
    !effortRejected &&
    effortOptions.length > 0 &&
    (Boolean(caps?.effortConfigId) || agentSupplement?.effortViaLegacyModel === true);
  const hasNumericEffort =
    caps != null &&
    !effortRejected &&
    caps.thinkingEffort != null &&
    Boolean(caps.effortConfigId);
  const hasEffort = hasStringEffort || hasNumericEffort;
  // The key dialog writes OpenCode's auth.json, so only offer it for the agent
  // that reads that file. Codex / Claude Code / Grok each own their credentials;
  // showing them "add API key" would write a key none of them ever looks at.
  const usesOpencodeAuth = OPENCODE_AUTH_AGENTS.has(agent.id);
  // An empty model list means "no key yet" only for OpenCode. Note this is
  // rendered *alongside* the effort block, never instead of it — see the menu.
  const showKeyPrompt = usesOpencodeAuth && caps != null && caps.models.length === 0;
  const numericEffortPresets =
    hasNumericEffort && caps?.thinkingEffort
      ? [
          { label: "Auto", value: caps.thinkingEffort.default },
          { label: "Low", value: caps.thinkingEffort.min },
          { label: "High", value: caps.thinkingEffort.max },
        ]
      : [];

  // Model switch can drop effort (Haiku). Never leave menu stuck on "effort".
  useEffect(() => {
    if (menu === "effort" && !hasEffort) {
      setMenu(null);
    }
  }, [menu, hasEffort]);

  const displayModel =
    currentModel ?? (caps && caps.models.length > 0 ? caps.models[0]!.id : null);
  const displayMode =
    currentMode ?? (caps && caps.modes.length > 0 ? caps.modes[0]!.id : null);

  useEffect(() => {
    onActiveModelChange?.(displayModel);
  }, [displayModel, onActiveModelChange]);
  const displayEffort = hasStringEffort
    ? (currentEffortId ?? "").trim().toLowerCase() === "persistent"
      ? t("v2composer.persistentShort")
      : prettyEffortLabel(
          effortOptions.find((o) => o.id === currentEffortId)?.label,
          currentEffortId,
        ) || null
    : hasEffort && currentEffort != null
      ? effortLabel(currentEffort)
      : null;
  // A process-pinned bridge (Antigravity gateway above all) restarts the agent
  // listing only the bound engine model; keep its own models reachable.
  const pinnedBridge = bridgeSelection != null && bridgeSwitchNeedsRestart(agent.id);
  useEffect(() => {
    if (capsLive && !bridgeSelection && caps?.models.length) rememberNativeModels(agent.id, caps.models);
  }, [agent.id, capsLive, bridgeSelection, caps?.models]);
  const rememberedNative = useMemo(
    () => (pinnedBridge ? recallNativeModels(agent.id) : []),
    [pinnedBridge, agent.id],
  );
  const menuModels = useMemo(
    () => withRememberedNativeModels(caps?.models ?? [], rememberedNative),
    [caps?.models, rememberedNative],
  );
  /** Nothing remembered yet: drop the binding and let the agent spawn on its own default. */
  const dropPinnedBridge = useCallback(() => {
    setMenu(null);
    if (!sessionId || sessionId.startsWith("session-empty-")) return;
    setBridgeSelection(null);
    persistPrefs({ preferredModel: null });
    void bridgeBind(sessionId, null).catch(() => undefined);
    const status = sessionStatusRef.current;
    if (onRestartAgentSession && (status === "running" || status === "waiting" || status === "starting" || status === "error")) {
      onRestartAgentSession(sessionId, t("composer.nativeSwitchedBanner"));
    }
  }, [sessionId, persistPrefs, onRestartAgentSession]);
  const allLibraryGroups = useMemo(() => libraryGroups(agent.id, menuModels, bridgeCatalog, modelSources, modelAliases, engineAccounts), [agent.id, menuModels, bridgeCatalog, modelSources, modelAliases, engineAccounts]);
  // Settings saved before a source merge still name the old provider/row keys;
  // migrate them against this catalog so hiding and order survive the merge.
  const effectiveModelPreferences = useMemo(() => expandHiddenProviders(modelPreferences, allLibraryGroups), [modelPreferences, allLibraryGroups]);
  const displayLibraryModel = allLibraryGroups.flatMap(group => group.rows.map(row => ({ group, row }))).find(({ row }) =>
    bridgeActive && bridgeSelection && !bridgeStale ? row.bridge?.entryId === bridgeSelection.entryId && row.bridge.modelId === bridgeSelection.modelId
      : row.native?.id === displayModel || (row.bridge != null && displayModel === nativeBridgeModelId(agent.id, row.bridge.modelId)));
  const displayModelDef =
    displayModel && caps?.models
      ? caps.models.find((m) => m.id === displayModel)
      : undefined;
  const displayModelFull = displayModelDef?.label || displayModel;
  const displayModelLabel = displayLibraryModel ? `${displayLibraryModel.group.label} · ${displayLibraryModel.row.label}` : displayModelDef
    ? prettyModelChip(displayModelDef)
    : displayModelFull
      ? shortTriggerLabel(displayModelFull, displayModel)
      : null;
  const displayModelTitle = displayModelDef
    ? [modelProviderGroup(displayModelDef), displayModelDef.label || displayModelDef.id, displayModelDef.id]
        .filter((value, index, list) => value && list.indexOf(value) === index)
        .join("\n")
    : (displayModelFull ?? t("v2composer.chooseModel"));
  /** Cross-use chip display — local state, independent of agent advertisement.
   *  Stale bindings (agent reports a different shared id) hide the chip so the
   *  generic model chip shows what is actually running. */
  const bridgeChipLabel =
    bridgeActive && bridgeSelection && !bridgeStale ? (displayLibraryModel ? `${displayLibraryModel.group.label} · ${displayLibraryModel.row.label}` : bridgeSelection.label) : null;
  const bridgeChipTitle =
    bridgeActive && bridgeSelection && !bridgeStale
      ? [t("composer.bridgeChipTitle", { label: bridgeSelection.label }), bridgeSelection.preset, bridgeSelection.modelId].join("\n")
      : null;
  const displayModeLabel =
    (displayMode && caps?.modes.find((m) => m.id === displayMode)?.label) || displayMode;

  // ── File permission / sandbox chip ─────────────────────────────────────────
  // Only agents that advertise a permission knob of their own get this control
  // (DeepSeek Harness `sandbox`). Codex carries permission in its *modes* and Grok
  // in a slash command, so neither grows a second, competing switch here.
  //
  // No fallback to `permissionOptions[0]`: unlike a model, guessing "read-only"
  // or "full access" and painting it as the current state would be a claim about
  // what the agent may touch. Until the agent says, the chip is not rendered.
  const permissionOptions = caps?.permissionOptions ?? [];
  const hasPermission =
    Boolean(caps?.permissionConfigId) && permissionOptions.length > 1 && currentPermission != null;
  const displayPermissionLabel = hasPermission
    ? (permissionOptions.find((o) => o.id === currentPermission)?.label ?? currentPermission)
    : null;
  const permissionTitle = caps?.permissionLabel?.trim() || "File permissions";
  /** Full access / bypass levels read as a warning, the rest stay muted. */
  const permissionIsLoose = (id: string | null | undefined) => {
    const v = (id ?? "").toLowerCase();
    return (
      v.includes("danger") ||
      v.includes("full-access") ||
      v.includes("full_access") ||
      v.includes("bypass") ||
      v.includes("yolo")
    );
  };
  const permissionIsReadOnly = (id: string | null | undefined) => {
    const v = (id ?? "").toLowerCase();
    return v.includes("read-only") || v.includes("read_only") || v === "read";
  };

  const modelGroups = useMemo(() => visibleLibraryGroups(allLibraryGroups, effectiveModelPreferences, modelQuery), [allLibraryGroups, effectiveModelPreferences, modelQuery]);
  const menuGroups = useMemo(() => foldLocalSingleGroups(modelGroups), [modelGroups]);
  const recentModels = useMemo(() => {
    const shown = visibleLibraryGroups(allLibraryGroups, effectiveModelPreferences);
    const ids = new Set(shown.flatMap(group => group.rows.flatMap(row => row.native ? [row.native.id] : [])));
    return getRecentModels(ids);
  }, [allLibraryGroups, effectiveModelPreferences]);
  const crossSections = useMemo(() => ({ customSources: bridgeCatalog ? resolveBridgeSources(bridgeCatalog)
    .filter(source => {
      const key = modelAliases[`entry:${source.entryId}`] ?? `entry:${source.entryId}`;
      return source.entryId !== "engine" && !effectiveModelPreferences.hiddenProviders.includes(key) && !allLibraryGroups.find(group => group.key === key)?.rows.length;
    })
    .map(source => ({ entryId: source.entryId, sampleModelId: "provider-model-id", hasPresetModels: false, label: source.label })) : [] }), [bridgeCatalog, effectiveModelPreferences, modelAliases, allLibraryGroups]);

  // Reopening the menu also picks up sources changed in another window.
  // deps 故意不含 `modelSources`（2026-11-06）：scan 完成换新对象会把本 effect
  // 再拉一轮 bridge（一次开菜单双拉、异步换装闪变的根因之一）。scan 有变化
  // 时 reloadBridgeCatalog 的订阅（invalidateBridgeModels 通知）已经覆盖。
  useEffect(() => {
    if (menu !== "model") return;
    let cancelled = false;
    void ensureModelSources().then(() => getBridgeModels(agent.id)).then(catalog => { if (!cancelled) setBridgeCatalog(catalog); }).catch(error => { if (!cancelled) flash(String(error)); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, agent.id]);

  /** Backend explanation when cross-use is not available for this agent (e.g. codex M2). */
  const bridgeNote = bridgeCatalog?.note?.trim() || null;

  // Reset + focus search when opening model menu
  useEffect(() => {
    if (menu === "model") {
      setModelQuery("");
      setBridgeCustomEntryId(null);
      setBridgeCustomDraft("");
      requestAnimationFrame(() => modelSearchRef.current?.focus());
    }
  }, [menu]);

  // Focus the inline custom-model input when it opens inside a cross-use group.
  useEffect(() => {
    if (bridgeCustomEntryId) {
      requestAnimationFrame(() => bridgeCustomInputRef.current?.focus());
    }
  }, [bridgeCustomEntryId]);

  // Size the model menu to the space *above* the trigger, inside its real clip
  // box. Sessions now live in `.session-pane__body { overflow: hidden }` (split
  // workspace), so the box is the nearest ancestor that clips — measuring to
  // `.center-workspace` overflowed the pane and cropped off the search box.
  useLayoutEffect(() => {
    if (menu !== "model") return;
    const menuEl = modelMenuRef.current;
    const anchor = modelMenuAnchorRef.current;
    if (!menuEl || !anchor) return;

    const apply = () => {
      let clip: HTMLElement | null = null;
      for (let el = anchor.parentElement; el && !clip; el = el.parentElement) {
        const s = window.getComputedStyle(el);
        if (s.overflowY !== "visible" || s.overflowX !== "visible") clip = el;
      }
      const clipTop = Math.max(clip?.getBoundingClientRect().top ?? 0, 0);
      const available = Math.floor(anchor.getBoundingClientRect().top - clipTop - 8);
      // No floor: a floor above `available` would re-clip the search box in
      // short panes. A tiny menu that still shows its search beats a cropped one.
      // Cap at the design height too: this inline value overrides the stylesheet's
      // max-height, so without the cap a tall pane got a menu to the top bar.
      menuEl.style.maxHeight = `${Math.min(Math.max(available, 0), MODEL_MENU_MAX_HEIGHT)}px`;
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(anchor);
    if (composerRef.current) ro.observe(composerRef.current);
    let clipEl: HTMLElement | null = null;
    for (let el = anchor.parentElement; el && !clipEl; el = el.parentElement) {
      const s = window.getComputedStyle(el);
      if (s.overflowY !== "visible" || s.overflowX !== "visible") clipEl = el;
    }
    if (clipEl) ro.observe(clipEl);
    window.addEventListener("resize", apply);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", apply);
    };
  }, [menu]);

  /** Keep every composer popover inside the window with an 8px viewport gutter. */
  useLayoutEffect(() => {
    if (!menu) return;
    const root = composerRef.current;
    if (!root) return;
    const clamp = () => {
      const vw = window.innerWidth;
      const margin = 8;
      for (const el of root.querySelectorAll<HTMLElement>(".composer-menu")) {
        el.style.left = "";
        el.style.right = "";
        const rect = el.getBoundingClientRect();
        let dx = 0;
        if (rect.left < margin) dx = margin - rect.left;
        else if (rect.right > vw - margin) dx = vw - margin - rect.right;
        if (dx === 0) continue;
        const parent = el.offsetParent as HTMLElement | null;
        const base = parent?.getBoundingClientRect().left ?? 0;
        el.style.left = `${rect.left + dx - base}px`;
        el.style.right = "auto";
      }
    };
    clamp();
    const frames = [
      window.requestAnimationFrame(clamp),
      window.requestAnimationFrame(() => window.requestAnimationFrame(clamp)),
    ];
    const ro = new ResizeObserver(clamp);
    ro.observe(root);
    for (const el of root.querySelectorAll<HTMLElement>(".composer-menu")) ro.observe(el);
    window.addEventListener("resize", clamp);
    return () => {
      for (const frame of frames) window.cancelAnimationFrame(frame);
      ro.disconnect();
      window.removeEventListener("resize", clamp);
      for (const el of root.querySelectorAll<HTMLElement>(".composer-menu")) {
        el.style.left = "";
        el.style.right = "";
      }
    };
  }, [menu]);

  // Which agents can actually run — probed when the switcher opens, so the list
  // never offers a harness that would fail with "command not found" on send.
  const refreshAgentStatuses = useCallback(async () => {
    const list = await listAgentCommands();
    if (list.length === 0) return;
    setAgentStatuses(Object.fromEntries(list.map((status) => [status.id, status])));
  }, []);

  useEffect(() => {
    if (menu !== "agent") return;
    void refreshAgentStatuses();
    // Versions are already cached; a quiet refresh picks up anything that
    // changed since the last background pass without blanking the UI.
    void refreshAgentVersions();
    // Light preflight for visible agents (PATH / Node / uv).
    void (async () => {
      const enabled = agents.filter((a) => a.enabled);
      const results = await Promise.all(
        enabled.map(async (a) => {
          const r = await agentPreflight(a.id);
          return r ? ([a.id, r] as const) : null;
        }),
      );
      const map: Record<string, PreflightResult> = {};
      for (const row of results) {
        if (row) map[row[0]] = row[1];
      }
      setPreflightById(map);
    })();
  }, [menu, refreshAgentStatuses, agents]);

  const refreshCustomIds = useCallback(async () => {
    const list = await listCustomAgents();
    setCustomAgentIds(new Set(list.map((d) => d.id)));
  }, []);

  useEffect(() => {
    if (menu !== "agent") return;
    void refreshCustomIds();
  }, [menu, refreshCustomIds]);

  const runInstall = useCallback(
    async (agentId: string, options?: { upgrade?: boolean }) => {
      if (installingAgentId) return;
      const upgrade = options?.upgrade === true;
      const touchesCurrent = agentId === agent.id;
      setInstallingAgentId(agentId);
      setInstallNote(
        upgrade
          ? `Updating ${agentId}… (npm global, this can take a minute)`
          : `Installing ${agentId}… (npm global, this can take a minute)`,
      );
      try {
        // Windows locks the running binary — release it before `npm install -g`.
        if (upgrade && touchesCurrent && onAgentBinaryUpdated) {
          setInstallNote(t("v2composer.stoppingForUpdate", { agent: agent.label }));
          await onAgentBinaryUpdated(agentId, "stop");
        }
        setInstallNote(
          upgrade
            ? `Updating ${agentId}… (npm global, this can take a minute)`
            : `Installing ${agentId}… (npm global, this can take a minute)`,
        );
        // `force: true` is what actually upgrades an already-present CLI.
        const result = await installAgent(agentId, true, upgrade);
        setAgentStatuses((current) => ({ ...current, [agentId]: result.status }));
        setInstallNote(result.message);
        // New binary → forget stale model/mode/effort catalog.
        clearAgentCapabilities(agentId);
        // Re-read `--version` so the badge and update flag match the disk.
        const versions = await refreshAgentVersions({ forceRegistry: true });
        const info = versions[agentId];
        if (info?.installed) {
          patchAgentVersion(agentId, {
            installed: info.installed,
            latest: info.latest,
            updateAvailable: info.updateAvailable,
          });
        } else if (upgrade) {
          patchAgentVersion(agentId, { updateAvailable: false });
        }
        void refreshAgentStatuses();
        // Reload the dialog's agent so the next prompt uses the new binary —
        // no app restart required.
        if (touchesCurrent && onAgentBinaryUpdated) {
          setInstallNote(`${result.message} — restarting agent…`);
          await onAgentBinaryUpdated(agentId, "restart");
          setInstallNote(`${result.message} — agent restarted.`);
        }
      } catch (error) {
        setInstallNote(error instanceof Error ? error.message : String(error));
      } finally {
        setInstallingAgentId(null);
      }
    },
    [installingAgentId, refreshAgentStatuses, agent.id, agent.label, onAgentBinaryUpdated],
  );

  const currentAgentVersion = agentVersionInfo[agent.id];
  const currentHasUpdate = currentAgentVersion?.updateAvailable === true;

  // ── Slash command autocomplete ────────────────────────────────────────────
  const slashCatalog = useMemo(
    () => resolveSlashCommands(agent.id, availableCommands),
    [agent.id, availableCommands],
  );
  const slashToken = useMemo(
    () => slashQueryAtCursor(draft, caret),
    [draft, caret],
  );
  const slashMatches = useMemo(() => {
    if (!slashToken) return [] as AvailableCommand[];
    return filterSlashCommands(slashCatalog, slashToken.query);
  }, [slashCatalog, slashToken]);
  const showSlashMenu = !staffMode && slashMatches.length > 0 && slashToken != null;

  // ── @ subagent mention autocomplete (anywhere in draft, fuzzy across presets/models/harnesses) ──
  const [delegateIndex, setDelegateIndex] = useState(0);
  const [routingSnapshot, setRoutingSnapshot] = useState<RoutingSnapshot | null>(
    () => getCachedDelegationSnapshot(),
  );
  const [recentSubagents, setRecentSubagents] = useState<RecentSubagentPick[]>(
    () => loadRecentSubagents(),
  );


  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || composingRef.current) return;
    if (lastDomTextRef.current === draft) {
      lastDomTextRef.current = null;
      return;
    }
    lastDomTextRef.current = null;
    renderEditorContent(el, draft, mentionBindings, {
      pillTag: t("delegationRouting.subagentPillTag"),
      defaultModel: t("delegationRouting.presetModelDefault"),
      removeLabel: (name) => t("delegationRouting.mentionChipRemove", { alias: name }),
    });
    const pending = pendingCaretRef.current;
    if (pending) {
      pendingCaretRef.current = null;
      setEditorCaret(el, pending.start, pending.end);
    }
  }, [draft, mentionBindings, t]);

  const syncFromEditorDom = useCallback(
    (el: HTMLDivElement, updateSuggest: boolean) => {
      const domState = getEditorState(el);
      const next = domState.text;
      const nextPills = domState.pillUids
        .map((uid) => pillRegistryRef.current.get(uid))
        .filter((p): p is InlineSubagentPill => p != null);
      lastDomTextRef.current = next;
      if (historyIndexRef.current >= 0) setHistoryIndex(-1);
      if (historyPickerOpen) setHistoryPickerOpen(false);
      setMentionBindings(nextPills);
      mentionBindingsRef.current = nextPills;
      setDraft(next);
      setCaret(domState.caretStart);
      if (updateSuggest) {
        if (draftAfterDrop == null || next !== draftAfterDrop) {
          if (next.trim()) {
            setDismissedSuggestKey(suggestRound);
            if (draftAfterDrop != null && next !== draftAfterDrop) {
              clearDropSuggest();
            }
          }
        }
      }
    },
    [clearDropSuggest, draftAfterDrop, suggestRound, historyPickerOpen],
  );

  const delegateToken = useMemo(
    () => delegateQueryAtCursor(draft, caret),
    [draft, caret],
  );
  const delegateMatches = useMemo(() => {
    if (!delegateToken) return [] as SubagentCandidate[];
    return filterSubagentCandidates(
      routingSnapshot,
      agents,
      recentSubagents,
      delegateToken.raw,
    );
  }, [routingSnapshot, agents, recentSubagents, delegateToken]);
  const conversationMatches = useMemo(() => {
    if (!delegateToken) return NO_CONVERSATIONS;
    const query = delegateToken.raw.replace(/^@/, "").trim().toLowerCase();
    return conversations
      .filter((c) => !query || `${c.label} ${c.agentLabel}`.toLowerCase().includes(query))
      .slice(0, query ? 6 : 3);
  }, [conversations, delegateToken]);
  const mentionCount = delegateMatches.length + conversationMatches.length;
  // Dialogs sit on top, where they get seen, at negative indexes: 0 stays the
  // first agent, so `@` + Enter still does what it always did.
  const mentionIndex =
    delegateMatches.length === 0 && delegateIndex >= 0
      ? -conversationMatches.length
      : Math.max(-conversationMatches.length, delegateIndex);
  const showDelegateMenu =
    !staffMode && delegateToken != null && !showSlashMenu && mentionCount > 0;

  // ── 1C prompt history picker (Shift+ArrowUp) ─────────────────────────────
  const historyMatches = useMemo(
    () => filterPromptHistory(promptHistory, historyQuery).slice(0, 60),
    [promptHistory, historyQuery],
  );
  useEffect(() => {
    if (historyPickerOpen) {
      setHistoryPickerIndex((i) => Math.max(0, Math.min(i, historyMatches.length - 1)));
      const frame = requestAnimationFrame(() => historyPickerInputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [historyPickerOpen]);
  useEffect(() => {
    if (!historyPickerOpen) return;
    setHistoryPickerIndex(0);
  }, [historyQuery, historyPickerOpen]);
  useEffect(() => {
    if (!historyPickerOpen) return;
    const pick = historyMatches[historyPickerIndex];
    if (!pick) return;
    lastDomTextRef.current = null;
    setDraft(pick.text);
    pendingCaretRef.current = { start: pick.text.length, end: pick.text.length };
    setCaret(pick.text.length);
  }, [historyPickerOpen, historyMatches, historyPickerIndex]);
  const closeHistoryPicker = useCallback(
    (restore: boolean) => {
      setHistoryPickerOpen(false);
      setHistoryQuery("");
      if (restore) {
        const original = historyPickerOriginalRef.current;
        lastDomTextRef.current = null;
        setDraft(original);
        pendingCaretRef.current = { start: original.length, end: original.length };
        setCaret(original.length);
      }
      requestAnimationFrame(() => editorRef.current?.focus());
    },
    [],
  );
  const commitHistoryEntry = useCallback(
    (text: string) => {
      setHistoryPickerOpen(false);
      setHistoryQuery("");
      setHistoryIndex(-1);
      historySavedDraftRef.current = "";
      lastDomTextRef.current = null;
      setDraft(text);
      pendingCaretRef.current = { start: text.length, end: text.length };
      setCaret(text.length);
      requestAnimationFrame(() => editorRef.current?.focus());
    },
    [],
  );
  useEffect(() => {
    if (!historyPickerOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".composer-history")) return;
      closeHistoryPicker(true);
    };
    const id = window.setTimeout(() => window.addEventListener("mousedown", onDown, true), 0);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [historyPickerOpen, closeHistoryPicker]);

  useEffect(() => {
    if (!delegateToken) return;
    let alive = true;
    void fetchDelegationSnapshot()
      .then((snap) => {
        if (alive) setRoutingSnapshot(snap);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [delegateToken != null]);

  useEffect(() => {
    const onPresetsChanged = () => {
      setRoutingSnapshot(getCachedDelegationSnapshot());
      void fetchDelegationSnapshot(true)
        .then((snap) => setRoutingSnapshot(snap))
        .catch(() => {});
    };
    window.addEventListener(DELEGATION_PRESETS_CHANGED_EVENT, onPresetsChanged);
    return () => {
      window.removeEventListener(DELEGATION_PRESETS_CHANGED_EVENT, onPresetsChanged);
    };
  }, []);

  useEffect(() => {
    setDelegateIndex(0);
  }, [delegateToken?.raw, showDelegateMenu]);

  const pickDelegate = useCallback(
    (candidate: SubagentCandidate) => {
      if (!delegateToken) return;
      const { nextDraft, nextCaret, binding } = applySubagentMention(
        draft,
        delegateToken.start,
        delegateToken.end,
        candidate,
      );
      const inlinePill: InlineSubagentPill = { ...binding, uid: nextPillUid() };
      pillRegistryRef.current.set(inlinePill.uid, inlinePill);
      const beforeToken = draft.slice(0, delegateToken.start);
      let insertIdx = 0;
      for (let i = 0; i < beforeToken.length; i += 1) {
        if (beforeToken[i] === PILL_CHAR) insertIdx += 1;
      }
      const nextPills = [...mentionBindingsRef.current];
      nextPills.splice(insertIdx, 0, inlinePill);
      lastDomTextRef.current = null;
      pendingCaretRef.current = { start: nextCaret, end: nextCaret };
      mentionBindingsRef.current = nextPills;
      setMentionBindings(nextPills);
      setDraft(nextDraft);
      setCaret(nextCaret);
      recordRecentSubagent({
        agentId: candidate.agentId,
        modelId: candidate.modelId,
        alias: candidate.alias,
      });
      setRecentSubagents(loadRecentSubagents());
      requestAnimationFrame(() => {
        editorRef.current?.focus();
      });
    },
    [delegateToken, draft],
  );

  /** The @ token becomes a reference chip; the words around it stay. */
  const pickConversation = (target: ComposerConversation) => {
    if (!delegateToken) return;
    lastDomTextRef.current = null;
    pendingCaretRef.current = { start: delegateToken.start, end: delegateToken.start };
    setDraft(draft.slice(0, delegateToken.start) + draft.slice(delegateToken.end));
    setCaret(delegateToken.start);
    addSessionReference(target);
    requestAnimationFrame(() => editorRef.current?.focus());
  };

  const pinCandidateAsDefault = useCallback(
    async (candidate: SubagentCandidate) => {
      try {
        const snap = routingSnapshot ?? (await fetchDelegationSnapshot(true));
        const presets = [...(snap.settings.presets ?? [])];
        let presetId = candidate.presetId;
        if (!presetId || !presets.some((p) => p.id === presetId)) {
          const existing = presets.find(
            (p) => p.agentId === candidate.agentId && (p.modelId ?? null) === candidate.modelId,
          );
          if (existing) {
            presetId = existing.id;
          } else {
            presetId = newPresetId();
            presets.push({
              id: presetId,
              alias: candidate.alias,
              agentId: candidate.agentId,
              modelId: candidate.modelId,
            });
          }
        }
        const nextSettings = {
          ...snap.settings,
          presets,
          defaultPresetId: presetId,
        };
        await saveDelegationRoutingSettings(nextSettings);
        setRoutingSnapshot({ ...snap, settings: nextSettings });
      } catch {
        // ignore pin errors in popover
      }
    },
    [routingSnapshot],
  );

  const removeMentionChip = useCallback(
    (uid: string) => {
      const idx = mentionBindingsRef.current.findIndex((p) => p.uid === uid);
      if (idx < 0) return;
      const nextPills = mentionBindingsRef.current.filter((p) => p.uid !== uid);
      const nextDraft = removePillCharAt(draft, idx);
      lastDomTextRef.current = null;
      const nextCaret = Math.min(caret, nextDraft.length);
      pendingCaretRef.current = { start: nextCaret, end: nextCaret };
      mentionBindingsRef.current = nextPills;
      setMentionBindings(nextPills);
      setDraft(nextDraft);
      setCaret(nextCaret);
      requestAnimationFrame(() => editorRef.current?.focus());
    },
    [caret, draft],
  );

  useEffect(() => {
    setSlashIndex(0);
  }, [slashToken?.query, showSlashMenu]);

  const pickSlash = useCallback(
    (cmd: AvailableCommand) => {
      if (!slashToken) return;
      const next = applySlashCommand(draft, slashToken.start, slashToken.end, cmd);
      const pos = slashToken.start + cmd.name.length + 2; // `/name `
      lastDomTextRef.current = null;
      pendingCaretRef.current = { start: pos, end: pos };
      setDraft(next);
      setCaret(pos);
      requestAnimationFrame(() => {
        editorRef.current?.focus();
      });
    },
    [draft, slashToken],
  );

  // A note about a finished install should not outlive the menu.
  useEffect(() => {
    if (menu !== "agent" && installNote && !installingAgentId) setInstallNote("");
  }, [menu, installNote, installingAgentId]);

  const tone = modeTone(displayMode);
  const isTall = composerHeight > COMPOSER_HEIGHT_DEFAULT + 40;

  // 「增强提示词」 button: always visible while the feature is on so users
  // discover it immediately; disabled until the draft has text.
  const enhanceUndoActive =
    enhanceState.phase === "done" && draft === enhanceState.enhanced;
  const enhanceRunning = enhanceState.phase === "running";
  const enhanceHasDraft = draft.trim().length > 0;
  const enhanceBlockedByMentions = mentionBindings.length > 0;
  const enhanceBlockedBySlash = /^\s*\//.test(draft);
  const enhanceVisible = enhanceStatus?.enabled === true && !staffMode;
  const enhanceDisabled = enhanceRunning || (!enhanceUndoActive && !enhanceHasDraft);
  const enhanceTitle = enhanceUndoActive
    ? t("composer.enhanceUndo")
    : enhanceRunning
      ? t("composer.enhancing")
      : enhanceBlockedByMentions
        ? t("composer.enhanceNeedsNoMentions")
        : enhanceBlockedBySlash
          ? t("composer.enhanceNotForCommand")
          : enhanceStatus?.ready
            ? t("composer.enhance")
            : t("composer.enhanceNotConfigured");

  const handleEnhanceAction = useCallback(() => {
    if (enhanceUndoActive) {
      undoEnhance();
      return;
    }
    if (enhanceBlockedByMentions) {
      flash(t("composer.enhanceNeedsNoMentions"));
      return;
    }
    if (enhanceBlockedBySlash) {
      flash(t("composer.enhanceNotForCommand"));
      return;
    }
    if (!enhanceStatus?.ready) {
      requestOpenSettings("text");
      return;
    }
    void runEnhance();
  }, [
    enhanceBlockedByMentions,
    enhanceBlockedBySlash,
    enhanceStatus?.ready,
    enhanceUndoActive,
    flash,
    runEnhance,
    t,
    undoEnhance,
  ]);

  /** Shared by the wide chip and compact hub: cold dialogs persist without spawning. */
  const toggleAlwaysApprove = () => {
    const next = !alwaysApprove;
    const prev = alwaysApprove;
    const status = sessionStatusRef.current;
    if (status === "exited" || status === "error") {
      setAlwaysApprove(next);
      persistPrefs({ preferredAlwaysApprove: next });
      recordLastUsedDefaults(agent.id, { alwaysApprove: next });
      return;
    }
    setAlwaysApprove(next);
    void commitUpdate({ alwaysApprove: next }, () => {
      setAlwaysApprove(prev);
    });
  };

  const compactToolbar = compactByWidth;

  useEffect(() => {
    if (!compactToolbar && menu === "hub") setMenu(null);
    if (compactToolbar && menu === "tools") setMenu(null);
  }, [compactToolbar, menu]);

  return (
    <footer
      ref={composerRef}
      className={[
        "composer",
        isBusy ? "is-busy" : "",
        isWarming ? "is-warming" : "",
        resizingComposer ? "is-resizing" : "",
        hasModes ? "has-mode" : "",
        compactToolbar ? "is-compact" : "",
        staffMode ? "is-staff-chat" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-mode-tone={tone}
      style={{
        height: composerHeight + attachmentsExtra,
        // Soft: the rail is the agent's ink (canvas), not the mode tone.
        ...(softStyle ? agentInkStyle(agent.id) : null),
      }}
      aria-label="Composer"
      onPointerDown={activateEmpty}
    >
      {/* Drag handle: top edge between the height bounds, remembered globally. */}
      <button
        type="button"
        className="composer__resize"
        aria-label="Resize composer height"
        title={t("v2composer.resize")}
        onMouseDown={(event) => {
          event.preventDefault();
          setResizingComposer(true);
        }}
      />
      {/* Left rail — always-on mode cue, colored by tone. */}
      {hasModes && <div className="composer__mode-rail" aria-hidden />}
      {flashError && <div className="composer__error-toast">{flashError}</div>}
      {/* Connect/warm phase. Floats above the composer like the error toast:
          reconnecting is background work and must never resize the transcript
          or the composer under the user's cursor. */}
      {isWarming && (
        <div className="composer__warming" role="status" aria-live="polite">
          <span className="composer__warming-pulse" aria-hidden />
          <span>{t("v2composer.warmingToast")}</span>
        </div>
      )}
      {/* Fixed-height chip tray — opacity only, never resizes the composer. */}
      <div
        className={
          suggestions.length > 0
            ? "composer__suggestions is-visible"
            : "composer__suggestions"
        }
        aria-hidden={suggestions.length === 0}
      >
        {suggestions.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className="composer__suggestion-chip"
            title={chip.text}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendSuggestion(chip)}
          >
            {chip.label}
          </button>
        ))}
      </div>
      <div
        className={
          dropActive
            ? "composer__field is-drop-target"
            : imageAttachments.length > 0 || sessionReferences.length > 0
              ? "composer__field has-attachments"
              : "composer__field"
        }
        onDragEnter={onComposerDragEnter}
        onDragOver={onComposerDragOver}
        onDragLeave={onComposerDragLeave}
        onDrop={onComposerDrop}
      >
        {dropActive && <div className="composer__drop-hint">{t("v2composer.dropHint")}</div>}
        {/* Pills live inside the field (Codex-style), not above it next to suggestions. */}
        {(imageAttachments.length > 0 || sessionReferences.length > 0) && (
          <div ref={attachmentsRef} className="composer__attachments" aria-label="Attachments">
            <SessionReferenceChips
              chips={sessionReferences}
              onRemove={removeSessionReference}
            />
            {imageAttachments.map((att) => (
              <span key={att.id} className="composer__attachment-pill">
                <ComposerAttachmentThumb path={att.path} name={att.name} />
                <button
                  type="button"
                  className="composer__attachment-main"
                  title={`${att.path}${att.marks.length ? ` · ${t("annotator.marksCount", { count: att.marks.length })}` : ` · ${t("annotator.clickToMark")}`}`}
                  onClick={() => setAnnotatingId(att.id)}
                >
                  <span className="composer__attachment-name">{att.name}</span>
                  {att.marks.length > 0 && (
                    <span className="composer__attachment-badge">{att.marks.length}</span>
                  )}
                </button>
                <button
                  type="button"
                  className="composer__attachment-x"
                  title={t("common.remove")}
                  aria-label={t("annotator.removeAttachment", { name: att.name })}
                  onClick={() => {
                    setImageAttachments((cur) => cur.filter((a) => a.id !== att.id));
                    if (annotatingId === att.id) setAnnotatingId(null);
                  }}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
        {historyPickerOpen && (
          <div
            id="composer-history-picker"
            className="composer-slash composer-history"
            role="dialog"
            aria-label={t("composer.historyTitle")}
          >
            <div className="composer-history__search">
              <Search size={12} aria-hidden />
              <input
                ref={historyPickerInputRef}
                type="text"
                value={historyQuery}
                onChange={(event) => setHistoryQuery(event.target.value)}
                placeholder={t("composer.historySearchPlaceholder")}
                aria-label={t("composer.historySearchPlaceholder")}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    event.stopPropagation();
                    setHistoryPickerIndex((i) =>
                      Math.min(Math.max(0, historyMatches.length - 1), i + 1),
                    );
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    event.stopPropagation();
                    setHistoryPickerIndex((i) => Math.max(0, i - 1));
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    event.stopPropagation();
                    const pick = historyMatches[historyPickerIndex];
                    if (pick) commitHistoryEntry(pick.text);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeHistoryPicker(true);
                  }
                }}
              />
            </div>
            <div className="composer-slash__hint">{t("composer.historyHint")}</div>
            {historyMatches.length === 0 ? (
              <div className="composer-history__empty">{t("composer.historyEmpty")}</div>
            ) : (
              historyMatches.map((entry, i) => (
                <button
                  key={`${entry.index}-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === historyPickerIndex}
                  className={
                    i === historyPickerIndex
                      ? "composer-slash__item composer-history__item is-active"
                      : "composer-slash__item composer-history__item"
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHistoryPickerIndex(i)}
                  onClick={() => commitHistoryEntry(entry.text)}
                >
                  <span className="composer-history__text">
                    {entry.text.length > 160 ? `${entry.text.slice(0, 160)}…` : entry.text}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
        {showSlashMenu && (
          <div className="composer-slash" role="listbox" aria-label="Slash commands">
            <div className="composer-slash__hint">Commands</div>
            {slashMatches.map((cmd, i) => (
              <button
                key={cmd.name}
                type="button"
                role="option"
                aria-selected={i === slashIndex}
                className={i === slashIndex ? "composer-slash__item is-active" : "composer-slash__item"}
                onMouseDown={(e) => {
                  // Prevent textarea blur before click applies.
                  e.preventDefault();
                }}
                onClick={() => pickSlash(cmd)}
              >
                <span className="composer-slash__name">/{cmd.name}</span>
                <span className="composer-slash__desc">
                  {cmd.description}
                  {cmd.input?.hint ? ` · ${cmd.input.hint}` : ""}
                </span>
              </button>
            ))}
          </div>
        )}
        {showDelegateMenu && (
          <div className="composer-slash composer-mention" role="listbox" aria-label={t("palette.delegationRouting")}>
            {conversationMatches.length > 0 && (
              <div className="composer-slash__hint">{t("links.mentionSection")}</div>
            )}
            {conversationMatches.map((c, i) => {
              const at = i - conversationMatches.length;
              return (
                <button
                  key={c.sessionId}
                  type="button"
                  role="option"
                  aria-selected={at === mentionIndex}
                  className={at === mentionIndex ? "composer-slash__item is-active" : "composer-slash__item"}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setDelegateIndex(at)}
                  onClick={() => pickConversation(c)}
                >
                  <span className="composer-slash__name">{c.label}</span>
                  <span className="composer-slash__desc">{c.agentLabel}</span>
                </button>
              );
            })}
            {delegateMatches.map((c, i) => {
              const prevSection = i > 0 ? delegateMatches[i - 1]?.section : null;
              const showSectionHead = c.section !== prevSection;
              const detailParts = [
                c.agentLabel,
                c.modelLabel ?? t("delegationRouting.presetModelDefault"),
                c.sourceLabel,
              ].filter(Boolean);
              return (
                <Fragment key={c.key}>
                  {showSectionHead && (
                    <div className="composer-slash__hint">
                      {c.section === "presets"
                        ? t("delegationRouting.mentionSectionPresets")
                        : t("delegationRouting.mentionSectionAll")}
                    </div>
                  )}
                  <div
                    role="option"
                    aria-selected={i === mentionIndex}
                    className={
                      i === mentionIndex
                        ? "composer-slash__item composer-mention__item is-active"
                        : "composer-slash__item composer-mention__item"
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setDelegateIndex(i)}
                    onClick={() => pickDelegate(c)}
                  >
                    <span className="composer-slash__name composer-mention__alias">
                      @{c.alias}
                    </span>
                    <span className="composer-slash__desc composer-mention__detail">
                      {detailParts.join(" · ")}
                    </span>
                    <button
                      type="button"
                      className={
                        c.isDefault
                          ? "composer-mention__pin is-default"
                          : "composer-mention__pin"
                      }
                      title={t("delegationRouting.mentionPinDefault")}
                      aria-label={t("delegationRouting.mentionPinDefault")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void pinCandidateAsDefault(c);
                      }}
                    >
                      <Star
                        size={12}
                        strokeWidth={1.7}
                        fill={c.isDefault ? "currentColor" : "none"}
                      />
                    </button>
                  </div>
                </Fragment>
              );
            })}
          </div>
        )}
        <div className="composer__input-row">
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Prompt composer"
          tabIndex={0}
          spellCheck
          data-placeholder={
            isWarming && !composingRef.current
              ? t("v2composer.warming")
              : staffMode
                ? t("staff.chatPlaceholder", { name: staffName || agent.label })
                : t("v2composer.placeholder", { agent: agent.label })
          }
          className={
            "composer__editor custom-scrollbar scrollbar-autohide" +
            (!draft && mentionBindings.length === 0 && !isComposing ? " is-empty" : "") +
            (isTall ? " is-tall" : "")
          }
          onFocus={() => {
            activateEmpty();
            warmedThisFocusRef.current = false;
            warmIfNeeded();
          }}
          onBlur={() => {
            warmedThisFocusRef.current = false;
          }}
          onMouseDown={(event) => {
            const btn = (event.target as HTMLElement).closest("[data-pill-remove]");
            if (btn) event.preventDefault();
          }}
          onClick={(event) => {
            const btn = (event.target as HTMLElement).closest<HTMLElement>("[data-pill-remove]");
            const uid = btn?.dataset.pillUid;
            if (uid) {
              event.preventDefault();
              event.stopPropagation();
              removeMentionChip(uid);
              return;
            }
            const el = editorRef.current;
            if (el) setCaret(getEditorState(el).caretStart);
          }}
          onCompositionStart={(event) => {
            composingRef.current = true;
            setIsComposing(true);
            // Drop the hint before the IME paints its preedit; a React re-render
            // alone can land a frame late on continuous composition events.
            event.currentTarget.classList.remove("is-empty");
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            setIsComposing(false);
            syncFromEditorDom(event.currentTarget, true);
            warmIfNeeded();
          }}
          onInput={(event) => {
            if (composingRef.current) return;
            syncFromEditorDom(event.currentTarget, true);
          }}
          onKeyUp={(event) => {
            if (composingRef.current) return;
            if (
              event.key.startsWith("Arrow") ||
              event.key === "Home" ||
              event.key === "End"
            ) {
              setCaret(getEditorState(event.currentTarget).caretStart);
            }
          }}
          onPaste={onComposerPaste}
          onKeyDown={(event) => {
            if (
              event.key.toLowerCase() === "v" &&
              isInlinePasteBypass(event)
            ) {
              inlinePasteRef.current = true;
            } else if (
              event.key !== "Shift" &&
              event.key !== "Control" &&
              event.key !== "Meta"
            ) {
              inlinePasteRef.current = false;
            }
            if (
              event.key === "Backspace" &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              !event.shiftKey &&
              !composingRef.current
            ) {
              const el = event.currentTarget;
              const domState = getEditorState(el);
              if (
                domState.caretStart === domState.caretEnd &&
                domState.caretStart > 0 &&
                domState.text[domState.caretStart - 1] === PILL_CHAR
              ) {
                event.preventDefault();
                const pos = domState.caretStart - 1;
                let pillIdx = 0;
                for (let i = 0; i < pos; i += 1) {
                  if (domState.text[i] === PILL_CHAR) pillIdx += 1;
                }
                const nextPills = mentionBindingsRef.current.filter((_, i) => i !== pillIdx);
                const nextDraft = domState.text.slice(0, pos) + domState.text.slice(pos + 1);
                lastDomTextRef.current = null;
                pendingCaretRef.current = { start: pos, end: pos };
                mentionBindingsRef.current = nextPills;
                setMentionBindings(nextPills);
                setDraft(nextDraft);
                setCaret(pos);
                return;
              }
            }
            if (showDelegateMenu && !composingRef.current) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setDelegateIndex(Math.min(delegateMatches.length - 1, mentionIndex + 1));
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setDelegateIndex(Math.max(-conversationMatches.length, mentionIndex - 1));
                return;
              }
              if (
                (event.key === "Enter" || event.key === "Tab") &&
                !event.altKey &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey
              ) {
                event.preventDefault();
                const c = delegateMatches[mentionIndex];
                const other = conversationMatches[mentionIndex + conversationMatches.length];
                if (c) pickDelegate(c);
                else if (other) pickConversation(other);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setCaret(-1);
                return;
              }
            }
            if (showSlashMenu && !composingRef.current) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSlashIndex((i) => Math.min(slashMatches.length - 1, i + 1));
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSlashIndex((i) => Math.max(0, i - 1));
                return;
              }
              if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                event.preventDefault();
                const cmd = slashMatches[slashIndex];
                if (cmd) pickSlash(cmd);
                return;
              }
              if (event.key === "Tab" && !event.altKey && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                const cmd = slashMatches[slashIndex];
                if (cmd) pickSlash(cmd);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setCaret(-1);
                return;
              }
            }
            const keepScrollEnter =
              event.key === "Enter" &&
              event.altKey &&
              event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey;
            // 1C prompt history: empty input ArrowUp recalls the newest prompt,
            // ArrowDown walks newer / back to the saved draft; Shift+ArrowUp
            // opens the searchable picker. Menus and IME composition win.
            const historyReady =
              !composingRef.current &&
              !showSlashMenu &&
              !showDelegateMenu &&
              menu == null &&
              promptHistory.length > 0;
            const composerEmpty =
              draft.length === 0 &&
              mentionBindings.length === 0 &&
              imageAttachments.length === 0 &&
              sessionReferences.length === 0;
            if (
              historyReady &&
              event.key === "ArrowUp" &&
              event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              composerEmpty
            ) {
              event.preventDefault();
              historyPickerOriginalRef.current = draft;
              setHistoryQuery("");
              setHistoryPickerIndex(0);
              setHistoryPickerOpen(true);
              return;
            }
            if (
              historyReady &&
              (event.key === "ArrowUp" || event.key === "ArrowDown") &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey
            ) {
              if (event.key === "ArrowUp" && (composerEmpty || historyIndex >= 0)) {
                event.preventDefault();
                if (historyIndex < 0) historySavedDraftRef.current = draft;
                const step = stepPromptHistory(
                  promptHistory,
                  historyIndex,
                  -1,
                  historySavedDraftRef.current,
                );
                if (step.index >= 0) {
                  setHistoryIndex(step.index);
                  setDraft(step.text);
                  lastDomTextRef.current = null;
                  pendingCaretRef.current = { start: step.text.length, end: step.text.length };
                  setCaret(step.text.length);
                }
                return;
              }
              if (event.key === "ArrowDown" && historyIndex >= 0) {
                event.preventDefault();
                const step = stepPromptHistory(
                  promptHistory,
                  historyIndex,
                  1,
                  historySavedDraftRef.current,
                );
                setHistoryIndex(step.index);
                setDraft(step.text);
                lastDomTextRef.current = null;
                pendingCaretRef.current = { start: step.text.length, end: step.text.length };
                setCaret(step.text.length);
                return;
              }
            }
            if (keepScrollEnter) {
              if (composingRef.current) return;
              event.preventDefault();
              submitText(draft, undefined, undefined, true);
              return;
            }
            const enterSends =
              sendOnEnter &&
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey;
            const ctrlEnterSends =
              !sendOnEnter &&
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey);
            if (event.key === "Enter" && (enterSends || ctrlEnterSends)) {
              if (composingRef.current) return;
              event.preventDefault();
              submit();
              return;
            }
            if (event.key === "Enter") {
              // Insert clean `\n` instead of browser `<div>`/`<p>` wrappers in contenteditable.
              if (composingRef.current) return;
              event.preventDefault();
              const domState = getEditorState(event.currentTarget);
              const next =
                domState.text.slice(0, domState.caretStart) +
                "\n" +
                domState.text.slice(domState.caretEnd);
              const nextCaret = domState.caretStart + 1;
              lastDomTextRef.current = null;
              pendingCaretRef.current = { start: nextCaret, end: nextCaret };
              setDraft(next);
              setCaret(nextCaret);
              return;
            }
            if (event.key === "Tab" && !event.altKey && !event.metaKey && !event.ctrlKey) {
              if (composingRef.current) return;
              if (!hasModes || staffMode) return;
              event.preventDefault();
              cycleMode(event.shiftKey ? -1 : 1);
              return;
            }
            if (event.key === "Escape") {
              if (menu) {
                event.preventDefault();
                event.stopPropagation();
                setMenu(null);
                return;
              }
              if (isTall) {
                event.preventDefault();
                event.stopPropagation();
                setComposerHeight(COMPOSER_HEIGHT_DEFAULT);
              }
            }
          }}
        />
          <button
            className="composer-expand"
            type="button"
            title={isTall ? t("v2composer.collapse") : t("v2composer.expand")}
            aria-label={isTall ? t("v2composer.collapse") : t("v2composer.expand")}
            aria-pressed={isTall}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setComposerHeight((h) =>
                h > COMPOSER_HEIGHT_DEFAULT + 40
                  ? COMPOSER_HEIGHT_DEFAULT
                  : Math.min(COMPOSER_HEIGHT_MAX, Math.round(window.innerHeight * 0.36))
              );
              requestAnimationFrame(() => editorRef.current?.focus());
            }}
          >
            {isTall ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
        </div>
        <div className="composer__toolbar">
          <div className="composer__controls">
            {/* Browser fallback only — desktop uses native pick_files (absolute paths). */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const files = e.target.files;
                if (!files || files.length === 0) return;
                const paths: string[] = [];
                for (const file of Array.from(files)) {
                  const path = (file as File & { path?: string }).path;
                  paths.push(path && path.trim() ? path : file.name);
                }
                insertDroppedPaths(paths);
                e.target.value = "";
              }}
            />
            <button
              className="pill-action pill-action--icon composer-tool"
              type="button"
              title={t("v2composer.attach")}
              onClick={() => {
                if (isTauriRuntime()) {
                  void pickFiles().then((paths) => {
                    if (paths.length > 0) insertDroppedPaths(paths);
                  });
                  return;
                }
                fileInputRef.current?.click();
              }}
            >
              <Plus size={14} />
            </button>
            {staffMode && (
              <div className="staff-chat-composer__identity" aria-live="polite">
                <strong>{staffName || agent.label}</strong>
                {staffTitle ? <span>{staffTitle}</span> : null}
                <span className="staff-chat-composer__status">
                  {isBusy ? t("staff.chatWorking") : t("staff.chatOnline")}
                </span>
              </div>
            )}
            {promptHistory.length > 0 && (
              <button
                className="pill-action pill-action--icon composer-tool composer-tool--history"
                type="button"
                title={t("composer.historyButtonTitle")}
                aria-label={t("composer.historyTitle")}
                aria-haspopup="dialog"
                aria-expanded={historyPickerOpen}
                aria-controls="composer-history-picker"
                onClick={() => {
                  if (historyPickerOpen) {
                    closeHistoryPicker(true);
                    return;
                  }
                  setMenu(null);
                  historyPickerOriginalRef.current = draft;
                  setHistoryQuery("");
                  setHistoryPickerIndex(0);
                  setHistoryPickerOpen(true);
                }}
              >
                <History size={14} />
              </button>
            )}
            <div className="composer-menu-anchor composer-menu-anchor--tools">
              <button
                className={
                  "pill-action pill-action--icon composer-tool composer-tool--more" +
                  (enhanceUndoActive ? " is-active" : enhanceRunning ? " is-busy" : "")
                }
                type="button"
                title={t("composer.moreTools")}
                aria-label={t("composer.moreTools")}
                aria-haspopup="menu"
                aria-expanded={menu === "tools"}
                onClick={() => setMenu(menu === "tools" ? null : "tools")}
              >
                <MoreHorizontal size={14} />
              </button>
              {menu === "tools" && (
                <div
                  className="composer-menu composer-menu--tools"
                  role="menu"
                  aria-label={t("composer.moreTools")}
                >
                  <button
                    className="composer-menu__choice-row composer-menu__tool-row"
                    type="button"
                    role="menuitem"
                    title={t("composer.saveToMemoTitle")}
                    disabled={!hasSubstantialPromptText(draft) && imageAttachments.length === 0}
                    onClick={() => {
                      setMenu(null);
                      saveDraftToMemo();
                    }}
                  >
                    <Inbox size={13} aria-hidden />
                    <span className="composer-menu__choice-label">{t("composer.saveToMemo")}</span>
                  </button>
                  {enhanceVisible && (
                    <button
                      className={
                        "composer-menu__choice-row composer-menu__tool-row" +
                        (enhanceUndoActive ? " is-active" : "")
                      }
                      type="button"
                      role="menuitem"
                      title={enhanceTitle}
                      disabled={enhanceDisabled}
                      onClick={() => {
                        setMenu(null);
                        handleEnhanceAction();
                      }}
                    >
                      {enhanceUndoActive ? (
                        <RotateCcw size={13} aria-hidden />
                      ) : (
                        <Sparkles size={13} aria-hidden />
                      )}
                      <span className="composer-menu__choice-label">
                        {enhanceUndoActive
                          ? t("composer.enhanceUndo")
                          : enhanceRunning
                            ? t("composer.enhancing")
                            : t("composer.enhance")}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
            {/* Compact toolbar hub. Always in the tree so a container query
                can reveal it on the first paint of a narrow pane (JS hysteresis
                lags one frame). Hidden by CSS when the composer is wide. */}
            <div className="composer-menu-anchor composer-menu-anchor--hub">
                <button
                  className="composer-compact-hub"
                  type="button"
                  title={t("composer.hubTitle")}
                  aria-expanded={menu === "hub"}
                  onClick={() => setMenu(menu === "hub" ? null : "hub")}
                >
                  <SlidersHorizontal size={13} />
                  <span className="composer-compact-hub__label">
                    {bridgeChipLabel ?? displayModelLabel ?? t("composer.modeAndModel")}
                  </span>
                  <ChevronRight size={12} aria-hidden />
                </button>
                {menu === "hub" && (
                  <div className="composer-menu composer-menu--hub" role="menu" aria-label={t("composer.modeAndModel")}>
                    {hasModes && displayMode && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        onClick={() => setMenu("mode")}
                      >
                        <span className="composer-menu__hub-name">{t("composer.mode")}</span>
                        <span className="composer-menu__hub-value">{displayModeLabel}</span>
                        <ChevronRight size={13} aria-hidden />
                      </button>
                    )}
                    {hasPermission && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        onClick={() => setMenu("permission")}
                      >
                        <span className="composer-menu__hub-name">{permissionTitle}</span>
                        <span className="composer-menu__hub-value">{displayPermissionLabel}</span>
                        <ChevronRight size={13} aria-hidden />
                      </button>
                    )}
                    {alwaysApproveSpec && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        aria-pressed={alwaysApprove}
                        onClick={toggleAlwaysApprove}
                      >
                        <span className="composer-menu__hub-name">
                          {alwaysApproveSpec.onLabel ?? "Always approve"}
                        </span>
                        <span className="composer-menu__hub-value">{alwaysApprove ? t("common.on") : t("common.off")}</span>
                        {alwaysApprove ? <Check size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                      </button>
                    )}
                    {(hasModels || hasEffort || showKeyPrompt) && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        onClick={() => setMenu("model")}
                      >
                        <span className="composer-menu__hub-name">{t("composer.model")}</span>
                        <span className="composer-menu__hub-value">
                          {bridgeChipLabel ?? displayModelLabel ?? t("composer.chooseModel")}
                        </span>
                        <ChevronRight size={13} aria-hidden />
                      </button>
                    )}
                    {hasSpeed && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        onClick={() => setMenu("speed")}
                      >
                        <span className="composer-menu__hub-name">{t("v2composer.speed")}</span>
                        <span className="composer-menu__hub-value">
                          {currentSpeed ? speedLabel ?? currentSpeed : t("v2composer.speedStandard")}
                        </span>
                        <ChevronRight size={13} aria-hidden />
                      </button>
                    )}
                    {persistentOption && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        aria-pressed={persistentOn}
                        onClick={togglePersistent}
                      >
                        <span className="composer-menu__hub-name">
                          {t("v2composer.persistentShort")}
                        </span>
                        <span className="composer-menu__hub-value">
                          {persistentOn ? t("common.on") : t("common.off")}
                        </span>
                        {persistentOn ? <Check size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-menu__hub-row"
                      onClick={() => setMenu("agent")}
                    >
                      <span className="composer-menu__hub-name">{t("v2composer.agentHub")}</span>
                      <span className="composer-menu__hub-value">{agent.label}</span>
                      <ChevronRight size={13} aria-hidden />
                    </button>
                    {promptHistory.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        onClick={() => {
                          setMenu(null);
                          if (historyPickerOpen) {
                            closeHistoryPicker(true);
                            return;
                          }
                          historyPickerOriginalRef.current = draft;
                          setHistoryQuery("");
                          setHistoryPickerIndex(0);
                          setHistoryPickerOpen(true);
                        }}
                      >
                        <span className="composer-menu__hub-name">
                          {t("composer.historyTitle")}
                        </span>
                        <span className="composer-menu__hub-value" />
                        <History size={13} aria-hidden />
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-menu__hub-row"
                      disabled={!hasSubstantialPromptText(draft) && imageAttachments.length === 0}
                      onClick={() => {
                        setMenu(null);
                        saveDraftToMemo();
                      }}
                    >
                      <span className="composer-menu__hub-name">{t("composer.saveToMemo")}</span>
                      <span className="composer-menu__hub-value" />
                      <Inbox size={13} aria-hidden />
                    </button>
                    {enhanceVisible && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__hub-row"
                        title={enhanceTitle}
                        disabled={enhanceDisabled}
                        onClick={() => {
                          setMenu(null);
                          handleEnhanceAction();
                        }}
                      >
                        <span className="composer-menu__hub-name">
                          {enhanceUndoActive
                            ? t("composer.enhanceUndo")
                            : enhanceRunning
                              ? t("composer.enhancing")
                              : t("composer.enhance")}
                        </span>
                        <span className="composer-menu__hub-value" />
                        {enhanceUndoActive ? (
                          <RotateCcw size={13} aria-hidden />
                        ) : (
                          <Sparkles size={13} aria-hidden />
                        )}
                      </button>
                    )}
                  </div>
                )}
            </div>
            {/* Execution mode — flat control beside the tools, matching model/agent. */}
            {hasModes && displayMode && (
              <div className="composer-menu-anchor composer-menu-anchor--mode">
                <button
                  className="composer-mode-chip"
                  type="button"
                  title={t("v2composer.modeTitle")}
                  aria-expanded={menu === "mode"}
                  onClick={() => setMenu(menu === "mode" ? null : "mode")}
                >
                  <span className="composer-mode-chip__label">{displayModeLabel}</span>
                </button>
                {menu === "mode" && (
                  <div className="composer-menu composer-menu--mode" role="menu" aria-label={t("v2composer.modeMenu")}>
                    {caps!.modes.map((m) => (
                      <button
                        key={m.id}
                        className={displayMode === m.id ? "is-selected" : ""}
                        type="button"
                        role="menuitem"
                        data-mode-tone={modeTone(m.id)}
                        onClick={() => {
                          const prev = displayMode;
                          pinOptions({ mode: m.id });
                          setCurrentMode(m.id);
                          setMenu(null);
                          void commitUpdate({ mode: m.id }, () => {
                            unpinOption("mode");
                            setCurrentMode(prev);
                          });
                        }}
                      >
                        <span className="composer-menu__mode-dot" aria-hidden />
                        {m.label}
                        <span className="composer-menu__row-check" aria-hidden>
                          {displayMode === m.id ? <Check size={12} strokeWidth={2.5} /> : null}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* File permission / sandbox (DeepSeek Harness `sandbox`). Its own
                knob beside the mode chip: 计划 mode still writes files if the
                level allows it, so the two must not be merged. */}
            {hasPermission && (
              <div className="composer-menu-anchor composer-menu-anchor--permission">
                <button
                  className={
                    permissionIsLoose(currentPermission)
                      ? "composer-mode-chip composer-mode-chip--perm composer-mode-chip--perm-loose"
                      : permissionIsReadOnly(currentPermission)
                        ? "composer-mode-chip composer-mode-chip--perm composer-mode-chip--perm-readonly"
                        : "composer-mode-chip composer-mode-chip--perm"
                  }
                  type="button"
                  title={`${permissionTitle}: ${displayPermissionLabel}`}
                  aria-expanded={menu === "permission"}
                  onClick={() => setMenu(menu === "permission" ? null : "permission")}
                >
                  <span className="composer-mode-chip__label">{displayPermissionLabel}</span>
                </button>
                {menu === "permission" && (
                  <div
                    className="composer-menu composer-menu--permission"
                    role="menu"
                    aria-label={permissionTitle}
                  >
                    {permissionOptions.map((option) => (
                      <button
                        key={option.id}
                        className={currentPermission === option.id ? "is-selected" : ""}
                        type="button"
                        role="menuitem"
                        data-mode-tone={
                          permissionIsLoose(option.id)
                            ? "loose"
                            : permissionIsReadOnly(option.id)
                              ? "ask"
                              : "build"
                        }
                        title={option.description ?? undefined}
                        onClick={() => {
                          const prev = currentPermission;
                          pinOptions({ permission: option.id });
                          setCurrentPermission(option.id);
                          setMenu(null);
                          void commitUpdate({ permission: option.id }, () => {
                            unpinOption("permission");
                            setCurrentPermission(prev);
                          });
                        }}
                      >
                        <span className="composer-menu__mode-dot" aria-hidden />
                        {option.label}
                        <span className="composer-menu__row-check" aria-hidden>
                          {currentPermission === option.id ? <Check size={12} strokeWidth={2.5} /> : null}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* Grok always-approve: the important permission axis (not plan/build). */}
            {alwaysApproveSpec && (
              <button
                className={
                  alwaysApprove
                    ? "composer-mode-chip composer-mode-chip--always-on"
                    : "composer-mode-chip composer-mode-chip--always-off"
                }
                type="button"
                title={
                  alwaysApprove
                    ? "Always approve is ON — agent skips permission prompts (click to ask first)"
                    : "Ask permissions — agent will prompt before edits (click for always-approve)"
                }
                aria-pressed={alwaysApprove}
                onClick={toggleAlwaysApprove}
              >
                <span className="composer-mode-chip__label">
                  {alwaysApprove
                    ? (alwaysApproveSpec.onLabel ?? "Always approve")
                    : (alwaysApproveSpec.offLabel ?? "Ask permissions")}
                </span>
              </button>
            )}
          </div>
          <div className="composer__actions">
            {/* ── Model + Effort selector ─────────────────────────────── */}
            {/* Always show when caps exist (even empty for add-key prompt), or has effort */}
            {(hasModels || hasEffort || showKeyPrompt) && (
              <div className="composer-menu-anchor composer-menu-anchor--model" ref={modelMenuAnchorRef}>
                <button
                  className="composer-select composer-select--model"
                  type="button"
                  title={bridgeChipTitle ?? displayModelTitle}
                  aria-expanded={menu === "model"}
                  onClick={() => setMenu(menu === "model" ? null : "model")}
                >
                    <ModelChipLabel
                      hideSource={softStyle && !bridgeChipLabel}
                      text={bridgeChipLabel ?? displayModelLabel ?? t("v2composer.chooseModel")}
                      effort={null}
                    />
                </button>
                {hasEffort && displayEffort != null && (
                  <button
                    className="composer-select composer-select--effort"
                    type="button"
                    title={t("v2composer.effort")}
                    aria-expanded={menu === "effort"}
                    onClick={() => setMenu(menu === "effort" ? null : "effort")}
                  >
                    <span className="composer-select__effort">{displayEffort}</span>
                  </button>
                )}

                {menu === "model" && (
                  <div
                    ref={modelMenuRef}
                    className="composer-menu composer-menu--models"
                    role="listbox"
                    aria-label={`${agent.label} models`}
                  >
                    {/* The key prompt renders *above* the rest instead of replacing
                        it. As a ternary it also swallowed the effort block below,
                        and since nothing ever sets `menu = "effort"`, an agent with
                        effort options but no model list lost every way to change
                        effort. */}
                    {!hasModels && showKeyPrompt && (
                      <div className="composer-menu__empty-state">
                        <div className="composer-menu__empty-icon"><KeyRound size={14} strokeWidth={1.5} aria-hidden /></div>
                        <div className="composer-menu__empty-title">{t("composer.noApiKeyTitle")}</div>
                        <div className="composer-menu__empty-desc">
                          {t("composer.noApiKeyDesc")}
                        </div>
                        <button
                          className="composer-menu__add-key-btn"
                          type="button"
                          onClick={() => { setMenu(null); setShowProviderDialog(true); }}
                        >
                          {t("composer.addApiKey")}
                        </button>
                      </div>
                    )}
                    {!hasModels && !showKeyPrompt && !hasEffort && (
                      <div className="composer-menu__empty">{t("composer.noSwitchableModels")}</div>
                    )}
                        {hasModels && (
                          <>
                            {/* ── Search ── */}
                            <div className="composer-menu__search">
                              <Search size={13} aria-hidden />
                              <input
                                ref={modelSearchRef}
                                type="search"
                                value={modelQuery}
                                placeholder={t("v2composer.searchModels")}
                                aria-label="Search models"
                                onChange={(e) => setModelQuery(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.stopPropagation();
                                    setMenu(null);
                                  }
                                }}
                              />
                            </div>
                            <div className="composer-menu__scroll">
                              {!modelQuery.trim() && recentModels.length > 0 && (
                                <div className="composer-menu__recent">
                                  <span className="composer-menu__label">{t("composer.recentlyUsed")}</span>
                                  {recentModels.map((entry) => {
                                    const model = menuModels.find((m) => m.id === entry.modelId);
                                    if (!model) return null;
                                    const provider = modelProviderGroup(model);
                                    const selected =
                                      !bridgeActive && displayModel === entry.modelId;
                                    return (
                                      <button
                                        key={entry.modelId}
                                        className={selected ? "is-selected" : ""}
                                        type="button"
                                        role="option"
                                        aria-selected={selected}
                                        title={modelTooltip(model)}
                                        onClick={() => pickNativeModel(entry.modelId, displayModel)}
                                      >
                                        <span className="composer-menu__model-name">{modelRowLabel(model)}</span>
                                        <span className="composer-menu__model-recent-hint">
                                          <span className="composer-menu__model-source">{provider}</span>
                                          <span className="composer-menu__model-recent-time">{formatRecentTime(entry.lastUsedAt)}</span>
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                              {!modelQuery.trim() && recentModels.length > 0 && (
                                <span className="composer-menu__divider" />
                              )}
                              {modelGroups.length === 0 && crossSections.customSources.length === 0 && (
                                <div className="composer-menu__empty">{modelQuery ? t("composer.noModelMatches", { query: modelQuery }) : t("composer.noVisibleModels")}</div>
                              )}
                              {pinnedBridge && rememberedNative.length === 0 && !modelQuery.trim() && (
                                <div className="composer-menu__group">
                                  <span className="composer-menu__label">{agent.label}</span>
                                  <button type="button" role="option" aria-selected={false} onClick={dropPinnedBridge}>
                                    <ModelMenuName label={t("composer.useAgentOwnModels", { agent: agent.label })} selected={false} />
                                  </button>
                                </div>
                              )}
                              {menuGroups.map(group => (
                                <div className="composer-menu__group" key={group.key}>
                                  <span className="composer-menu__label">{group.label}</span>
                                  {group.rows.map(row => {
                                    const m = row.native;
                                    const shared = row.bridge;
                                    const selected = m ? !bridgeActive && displayModel === m.id : shared != null && !bridgeStale && ((bridgeSelection?.entryId === shared.entryId && bridgeSelection.modelId === shared.modelId) || currentModel === nativeBridgeModelId(agent.id, shared.modelId));
                                    return <button key={row.key} className={selected ? "is-selected" : ""} type="button" role="option" aria-selected={selected}
                                      title={[row.label, row.modelId, row.origin].filter(Boolean).join("\n")}
                                      onClick={() => {
                                        if (m) pickNativeModel(m.id, displayModel);
                                        else if (shared) void pickBridgeModel(shared);
                                      }}>
                                      <ModelMenuName label={m ? modelRowLabel(m) : row.label} hint={row.hint} selected={selected} />
                                    </button>;
                                  })}
                                </div>
                              ))}
                              {/* Per-source custom-id rows (binding targets
                                  an entry) — a compact footer, not headers. */}
                              {crossSections.customSources.map((source) => (
                                <div key={source.entryId}>
                                  {/* Source whose model list is not enumerable
                                      (e.g. openrouter) — custom ids only. */}
                                  {!source.hasPresetModels && (
                                    <div className="composer-menu__bridge-empty">
                                      {t("composer.sourceNoPresetList", { label: source.label })}
                                    </div>
                                  )}
                                  {bridgeCustomEntryId === source.entryId ? (
                                    <div className="composer-menu__bridge-custom">
                                      <input
                                        ref={bridgeCustomInputRef}
                                        type="text"
                                        value={bridgeCustomDraft}
                                        placeholder={t("composer.customModelPlaceholder", { sample: source.sampleModelId })}
                                        aria-label={t("composer.customModelAria")}
                                        onChange={(e) => setBridgeCustomDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            confirmBridgeCustomModel(source.entryId);
                                          } else if (e.key === "Escape") {
                                            // Cancel the input, keep the menu open.
                                            e.stopPropagation();
                                            setBridgeCustomEntryId(null);
                                          }
                                        }}
                                      />
                                    </div>
                                  ) : (
                                    <button
                                      className="composer-menu__bridge-custom-trigger"
                                      type="button"
                                      title={t("composer.customModelTitle")}
                                      onClick={() => {
                                        setBridgeCustomEntryId(source.entryId);
                                        setBridgeCustomDraft("");
                                      }}
                                    >
                                      {t("composer.addCustomModel")}
                                      {crossSections.customSources.length > 1
                                        ? ` · ${source.label}`
                                        : ""}
                                      …
                                    </button>
                                  )}
                                </div>
                              ))}
                              {bridgeNote && (
                                <div className="composer-menu__bridge-note">{bridgeNote}</div>
                              )}
                            </div>

                          </>
                        )}
                        {(hasEffort || hasSpeed) && (hasModels || showKeyPrompt) && (
                          <span className="composer-menu__divider" />
                        )}
                        {hasEffort && (
                          <div className="composer-menu__effort-inline">
                            <span className="composer-menu__label">
                              {hasStringEffort ? t("v2composer.effort") : t("v2composer.strength")}
                            </span>
                            {hasStringEffort
                              ? effortOptions.map((opt) => (
                                  <button
                                    key={opt.id}
                                    className={currentEffortId === opt.id ? "is-selected" : ""}
                                    type="button"
                                    onClick={() => {
                                      const prev = currentEffortId;
                                      pinOptions({ effortId: opt.id });
                                      setCurrentEffortId(opt.id);
                                      setMenu(null);
                                      void commitUpdate({ effortId: opt.id }, () => {
                                        unpinOption("effortId");
                                        setCurrentEffortId(prev);
                                      });
                                    }}
                                  >
                                    {prettyEffortLabel(opt.label, opt.id)}
                                    <span className="composer-menu__row-check" aria-hidden>
                                      {currentEffortId === opt.id ? <Check size={12} strokeWidth={2.5} /> : null}
                                    </span>
                                  </button>
                                ))
                              : numericEffortPresets.map((preset) => (
                                  <button
                                    key={preset.label}
                                    className={
                                      currentEffort != null &&
                                      Math.abs(currentEffort - preset.value) < 0.01
                                        ? "is-selected"
                                        : ""
                                    }
                                    type="button"
                                    onClick={() => {
                                      const prev = currentEffort;
                                      pinOptions({ effort: preset.value });
                                      setCurrentEffort(preset.value);
                                      setMenu(null);
                                      void commitUpdate({ thinkingEffort: preset.value }, () => {
                                        unpinOption("effort");
                                        setCurrentEffort(prev);
                                      });
                                    }}
                                  >
                                    {preset.label}
                                  </button>
                                ))}
                          </div>
                        )}
                        {hasEffort && hasSpeed && (
                          <span className="composer-menu__divider" />
                        )}
                        {hasSpeed && (
                          <div className="composer-menu__effort-inline composer-menu__speed-inline">
                            <span className="composer-menu__label">{t("v2composer.speed")}</span>
                            <button
                              className={!currentSpeed ? "is-selected" : ""}
                              type="button"
                              onClick={() => {
                                const prev = currentSpeed;
                                pinOptions({ speed: null });
                                setCurrentSpeed(null);
                                setMenu(null);
                                void commitUpdate({ speed: null }, () => {
                                  unpinOption("speed");
                                  setCurrentSpeed(prev);
                                });
                              }}
                            >
                              {t("v2composer.speedStandard")}
                              <span className="composer-menu__row-check" aria-hidden>
                                {!currentSpeed ? <Check size={12} strokeWidth={2.5} /> : null}
                              </span>
                            </button>
                            {speedOptions.map((option) => (
                              <button
                                key={option.id}
                                className={currentSpeed === option.id ? "is-selected" : ""}
                                type="button"
                                title={option.description ?? undefined}
                                onClick={() => {
                                  const prev = currentSpeed;
                                  pinOptions({ speed: option.id });
                                  setCurrentSpeed(option.id);
                                  setMenu(null);
                                  void commitUpdate({ speed: option.id }, () => {
                                    unpinOption("speed");
                                    setCurrentSpeed(prev);
                                  });
                                }}
                              >
                                {option.label}
                                <span className="composer-menu__row-check" aria-hidden>
                                  {currentSpeed === option.id ? (
                                    <Check size={12} strokeWidth={2.5} />
                                  ) : null}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                        {effortRejected && hasModels && (
                          <div className="composer-menu__empty">
                            {t("composer.effortNotAdjustable")}
                          </div>
                        )}
                        {hasModels && (
                          <>
                            {/* ── Configure sources / display at the bottom ── */}
                            <span className="composer-menu__divider" />
                            <button
                              className="composer-menu__add-key-item"
                              type="button"
                              title={t("composer.configureModelsTitle")}
                              onClick={() => { setMenu(null); setShowModelLibrary(true); }}
                            >
                              <Settings2 size={13} aria-hidden /> {t("composer.configureModels")}
                            </button>
                            {usesOpencodeAuth && (
                              <button
                                className="composer-menu__add-key-item"
                                type="button"
                                title={t("composer.addApiKeyTitle")}
                                onClick={() => { setMenu(null); setShowProviderDialog(true); }}
                              >
                                {t("composer.addApiKeyMenu")}
                              </button>
                            )}
                          </>
                        )}
                  </div>
                )}

                {menu === "effort" && hasEffort && (
                  <div className="composer-menu" role="menu" aria-label={t("v2composer.effort")}>
                    <span className="composer-menu__label">
                      {hasStringEffort ? t("v2composer.effort") : t("v2composer.strength")}
                    </span>
                    {hasStringEffort
                      ? effortOptions.map((opt) => (
                          <button
                            key={opt.id}
                            className={currentEffortId === opt.id ? "is-selected" : ""}
                            type="button"
                            role="menuitem"
                            title={opt.description ?? undefined}
                            onClick={() => {
                              const prev = currentEffortId;
                              pinOptions({ effortId: opt.id });
                              setCurrentEffortId(opt.id);
                              setMenu(null);
                              void commitUpdate({ effortId: opt.id }, () => {
                                unpinOption("effortId");
                                setCurrentEffortId(prev);
                              });
                            }}
                          >
                            {opt.id.trim().toLowerCase() === "persistent"
                              ? t("v2composer.persistentShort")
                              : prettyEffortLabel(opt.label, opt.id)}
                            {opt.id.trim().toLowerCase() === "persistent" && opt.description ? (
                              <span className="composer-menu__hint">{opt.description}</span>
                            ) : null}
                          </button>
                        ))
                      : numericEffortPresets.map((preset) => (
                          <button
                            key={preset.label}
                            className={
                              currentEffort != null &&
                              Math.abs(currentEffort - preset.value) < 0.01
                                ? "is-selected"
                                : ""
                            }
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              const prev = currentEffort;
                              pinOptions({ effort: preset.value });
                              setCurrentEffort(preset.value);
                              setMenu(null);
                              void commitUpdate({ thinkingEffort: preset.value }, () => {
                                unpinOption("effort");
                                setCurrentEffort(prev);
                              });
                            }}
                          >
                            {preset.label} ({preset.value.toFixed(1)})
                          </button>
                        ))}
                  </div>
                )}
              </div>
            )}

            {/* ── Speed tier (Codex Fast / Ultrafast) ─────────────────── */}
            {/* Only shown when the *current model* advertises a tier. Codex's
                fast mode is a per-turn service tier: it changes speed and usage,
                never reasoning. */}
            {hasSpeed && currentSpeed && (
              <div className="composer-menu-anchor composer-menu-anchor--speed">
                <button
                  className="composer-select composer-select--speed is-on"
                  type="button"
                  title={`${t("v2composer.speed")}: ${speedLabel ?? currentSpeed}`}
                  aria-expanded={menu === "speed"}
                  onClick={() => setMenu(menu === "speed" ? null : "speed")}
                >
                  <span className="composer-select__effort">
                    {speedLabel ?? currentSpeed}
                  </span>
                </button>
                {menu === "speed" && (
                  <div className="composer-menu" role="menu" aria-label={t("v2composer.speed")}>
                    <span className="composer-menu__label">{t("v2composer.speed")}</span>
                    <button
                      className={!currentSpeed ? "is-selected" : ""}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const prev = currentSpeed;
                        pinOptions({ speed: null });
                        setCurrentSpeed(null);
                        setMenu(null);
                        void commitUpdate({ speed: null }, () => {
                          unpinOption("speed");
                          setCurrentSpeed(prev);
                        });
                      }}
                    >
                      {t("v2composer.speedStandard")}
                    </button>
                    {speedOptions.map((option) => (
                      <button
                        key={option.id}
                        className={currentSpeed === option.id ? "is-selected" : ""}
                        type="button"
                        role="menuitem"
                        title={option.description ?? undefined}
                        onClick={() => {
                          const prev = currentSpeed;
                          pinOptions({ speed: option.id });
                          setCurrentSpeed(option.id);
                          setMenu(null);
                          void commitUpdate({ speed: option.id }, () => {
                            unpinOption("speed");
                            setCurrentSpeed(prev);
                          });
                        }}
                      >
                        {option.label}
                        {option.description ? (
                          <span className="composer-menu__hint">{option.description}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── Agent switcher ──────────────────────────────────────── */}
            <div className="composer-menu-anchor composer-menu-anchor--agent">
              <button
                className={
                  currentHasUpdate
                    ? "composer-select composer-select--agent has-update"
                    : "composer-select composer-select--agent"
                }
                type="button"
                title={
                  currentAgentVersion?.installed
                    ? currentHasUpdate
                      ? `${agent.label} v${currentAgentVersion.installed} · update ${currentAgentVersion.latest} available`
                      : `${agent.label} v${currentAgentVersion.installed}`
                    : t("v2composer.agentTitle", { id: agent.id })
                }
                aria-expanded={menu === "agent"}
                onClick={() => setMenu(menu === "agent" ? null : "agent")}
              >
                  <span className="composer-select__agent-label">{agent.label}</span>
                  {currentHasUpdate && (
                    <span className="composer-select__agent-update" aria-label={t("v2composer.updateAvailable")}>
                      <ArrowUp size={12} strokeWidth={1.5} aria-hidden />
                    </span>
                  )}
              </button>
              {menu === "agent" && (
                <div className="composer-menu composer-menu--agent" role="listbox" aria-label={t("v2composer.switchAgent")}>
                  {(() => {
                    const enabledAgents = agents.filter((candidate) => candidate.enabled);
                    const agentGroups = (
                      [
                        ["composer.agentGroupCli", enabledAgents.filter((candidate) => !candidate.id.startsWith("web-"))],
                        ["composer.agentGroupWeb", enabledAgents.filter((candidate) => candidate.id.startsWith("web-"))],
                      ] as const
                    ).filter(([, list]) => list.length > 0);
                    return agentGroups.map(([groupLabel, list]) => (
                      <Fragment key={groupLabel}>
                        {agentGroups.length > 1 ? (
                          <span className="composer-menu__label composer-agent-group">{t(groupLabel)}</span>
                        ) : null}
                        {list.map((candidate) => {
                      const status = agentStatuses[candidate.id];
                      const ready = !status || status.status === "installed";
                      const busyInstall = installingAgentId === candidate.id;
                      // ZCode without a local runtime (desktop install /
                      // PATH zcode / ZCODE_BIN): installing the npm adapter is
                      // a dead end — the engine cannot come from npm.
                      const runtimeGate = status?.runtimeGate ?? null;
                      const canInstall =
                        !ready && (status?.installable ?? false) && !busyInstall;
                      // Grok / Cursor: no in-app installer — show setup help instead of a blank gap.
                      const needsManualSetup =
                        !ready &&
                        !canInstall &&
                        !busyInstall &&
                        (candidate.install.manager === "manual" || Boolean(runtimeGate));
                      const manualHint =
                        runtimeGate?.trim() ||
                        candidate.install.note?.trim() ||
                        status?.message?.trim() ||
                        `Install \`${candidate.command}\` and put it on PATH, then restart Marionette.`;
                      const version = agentVersionInfo[candidate.id];
                      // Offer the upgrade from cached registry state — no need
                      // to re-open the menu to re-test.
                      const canUpdate =
                        ready && (version?.updateAvailable ?? false) && !busyInstall;
                      return (
                        <div className="composer-agent-row" key={candidate.id}>
                          <button
                            className={agent.id === candidate.id ? "is-selected" : ""}
                            type="button"
                            role="option"
                            aria-selected={agent.id === candidate.id}
                            title={
                              needsManualSetup
                                ? manualHint
                                : [
                                    status?.message ?? candidate.command,
                                    version?.installed
                                      ? version.latest
                                        ? `installed ${version.installed} · latest ${version.latest}`
                                        : `v${version.installed}`
                                      : version?.note,
                                  ]
                                    .filter(Boolean)
                                    .join("\n")
                            }
                            onClick={() => {
                              setMenu(null);
                              // Always mirror session.agentId (via agent prop), never a floating selection.
                              onAgentChange(candidate.id);
                            }}
                          >
                            <span className="composer-agent-row__logo" aria-hidden="true">
                              <BrandMark id={candidate.id} label={candidate.label} size={15} tone="mono" />
                            </span>
                            <span className="composer-agent-row__name">{candidate.label}</span>
                            {!ready && (
                              <span className="composer-agent-row__tag">
                                {busyInstall
                                  ? t("composer.agentInstalling")
                                  : needsManualSetup
                                    ? t("composer.needsLocalInstall")
                                    : status?.status === "incomplete"
                                      ? t("composer.agentNeedsCli")
                                      : t("composer.agentNotInstalled")}
                              </span>
                            )}
                            <span className="composer-agent-row__check" aria-hidden>
                              {agent.id === candidate.id ? <Check size={12} strokeWidth={2.5} /> : null}
                            </span>
                          </button>
                          {canUpdate && (
                            <button
                              className="composer-agent-row__install"
                              type="button"
                              title={`npm install -g ${version?.package ?? ""} (${version?.installed} → ${version?.latest})`}
                              onClick={(event) => {
                                event.stopPropagation();
                                void runInstall(candidate.id, { upgrade: true });
                              }}
                            >
                              {`→ ${version?.latest}`}
                            </button>
                          )}
                          {canInstall && (
                            <button
                              className="composer-agent-row__install"
                              type="button"
                              title={`npm install -g ${candidate.install.package ?? ""}`.trim()}
                              onClick={(event) => {
                                event.stopPropagation();
                                void runInstall(candidate.id);
                              }}
                            >
                              {t("composer.agentInstall")}
                            </button>
                          )}
                          {needsManualSetup && (
                            <button
                              className="composer-agent-row__install composer-agent-row__install--manual"
                              type="button"
                              title={manualHint}
                              onClick={(event) => {
                                event.stopPropagation();
                                const pf = preflightById[candidate.id];
                                const pfLines = pf
                                  ? pf.checks
                                      .map((c) => `${c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗"} ${c.label}: ${c.message}`)
                                      .join("\n")
                                  : "";
                                setInstallNote(
                                  `${t("composer.manualInstallHead", { label: candidate.label })}\n\n${manualHint}${
                                    pfLines ? `\n\n${t("composer.envCheckTitle")}\n${pfLines}` : ""
                                  }\n\n${t("composer.manualInstallTail")}`,
                                );
                                void navigator.clipboard?.writeText(manualHint).catch(() => undefined);
                              }}
                            >
                              {t("composer.howToInstall")}
                            </button>
                          )}
                          {!ready && !needsManualSetup && preflightById[candidate.id] && !preflightById[candidate.id]!.passed && (
                            <button
                              className="composer-agent-row__install composer-agent-row__install--manual"
                              type="button"
                              title={t("composer.preflightFailedTitle")}
                              onClick={(event) => {
                                event.stopPropagation();
                                const pf = preflightById[candidate.id];
                                if (!pf) return;
                                setInstallNote(
                                  `${t("composer.envCheckFor", { name: pf.agentName })}\n` +
                                    pf.checks
                                      .map(
                                        (c) =>
                                          `${c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗"} ${c.label}: ${c.message}`,
                                      )
                                      .join("\n"),
                                );
                              }}
                            >
                              {t("composer.check")}
                            </button>
                          )}
                          {customAgentIds.has(candidate.id) || candidate.id.startsWith("custom-") || candidate.install.note?.includes("Custom agent") ? (
                            <button
                              className="composer-agent-row__install composer-agent-row__install--manual"
                              type="button"
                              title={t("composer.deleteCustomAgent")}
                              onClick={(event) => {
                                event.stopPropagation();
                                setPendingDeleteAgent({ id: candidate.id, label: candidate.label });
                              }}
                            >
                              {t("common.delete")}
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                      </Fragment>
                    ));
                  })()}
                  <button
                    type="button"
                    className="composer-menu__add-custom"
                    onClick={() => setShowCustomAgentDialog(true)}
                  >
                    {t("composer.addCustomAgent")}
                  </button>
                  {installNote && <div className="composer-menu__note">{installNote}</div>}
                </div>
              )}
            </div>

            {/* ── Session info ring: context occupancy + popover. Stays next to
                send in the compact hub layout too (it is not a hub row). ── */}
            <SessionInfoRing
              agentId={agent.id}
              agentLabel={agent.label}
              modelName={
                bridgeChipLabel ??
                displayLibraryModel?.row.label ??
                displayModelDef?.label ??
                displayModel ??
                null
              }
              contextUsed={contextUsed}
              contextSize={contextSize}
              open={menu === "info"}
              onToggle={() => setMenu(menu === "info" ? null : "info")}
              onClose={closeInfoMenu}
              getInfo={getSessionInfo}
            />

            {/* ── Send / Interrupt (Esc×2 also interrupts) ──
                While the agent is running: non-empty draft → interrupt + send;
                empty draft → interrupt. The split menu keeps queue / schedule;
                right-click also opens it. */}
            <div className="composer-menu-anchor composer-menu-anchor--send">
              {/* Queue stays contextual: it only appears while a turn is live
                  and there is a draft to send after it. */}
              {isBusy && hasComposerContent && (
                <button
                  className="send-button send-button--wait"
                  type="button"
                  title={t("composer.waitTurnTitle")}
                  aria-label={t("composer.waitTurnTitle")}
                  onClick={() => {
                    setMenu(null);
                    submitText(draft, undefined, "wait");
                  }}
                >
                  <Clock size={12} aria-hidden />
                  <span className="send-button__label">{t("composer.waitTurn")}</span>
                </button>
              )}
              <div className="composer-send-split">
                <button
                  className={
                    isBusy && canCancel && !hasComposerContent
                      ? "send-button send-button--send is-interrupting"
                      : hasComposerContent
                        ? "send-button send-button--send is-ready"
                        : "send-button send-button--send"
                  }
                  type="button"
                  title={
                    isBusy && hasComposerContent
                      ? t("composer.interruptAndSendTitle")
                      : isBusy && canCancel
                        ? t("v2composer.interruptEsc")
                        : isBusy && !canCancel
                          ? t("v2composer.busy")
                          : t("composer.sendHint")
                  }
                  aria-label={
                    isBusy && hasComposerContent
                      ? t("v2composer.interruptAndSend")
                      : isBusy && canCancel
                        ? t("v2composer.interrupt")
                        : isBusy && !canCancel
                          ? t("v2composer.busy")
                          : t("v2composer.send")
                  }
                  aria-haspopup="menu"
                  aria-expanded={menu === "send"}
                  disabled={
                    isBusy &&
                    !canCancel &&
                    !hasComposerContent
                  }
                  onClick={(event) => {
                    setMenu(null);
                    if (hasComposerContent) {
                      if (event.shiftKey) submitText(draft, undefined, undefined, true);
                      else submit();
                      return;
                    }
                    if (isBusy && canCancel) onInterrupt();
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    const opening = menu !== "send";
                    if (opening) {
                      setScheduleCustom(toDatetimeLocalValue(Date.now() + 30 * 60_000));
                    }
                    setMenu(opening ? "send" : null);
                  }}
                >
                  {isBusy && canCancel && !hasComposerContent ? (
                    <Square size={12} fill="currentColor" />
                  ) : (
                    <SendHorizontal size={12} />
                  )}
                </button>
                <button
                  className={
                    isBusy && canCancel && !hasComposerContent
                      ? "send-button send-button--options is-interrupting"
                      : hasComposerContent
                        ? "send-button send-button--options is-ready"
                        : "send-button send-button--options"
                  }
                  type="button"
                  title={t("composer.sendOptions")}
                  aria-label={t("composer.sendOptions")}
                  aria-haspopup="menu"
                  aria-expanded={menu === "send"}
                  onClick={() => {
                    const opening = menu !== "send";
                    if (opening) {
                      setScheduleCustom(toDatetimeLocalValue(Date.now() + 30 * 60_000));
                    }
                    setMenu(opening ? "send" : null);
                  }}
                >
                  <ChevronDown size={10} aria-hidden />
                </button>
              </div>
              {menu === "send" && (
                <div
                  className="composer-menu composer-menu--send"
                  role="menu"
                  aria-label={t("composer.sendOptions")}
                >
                  <div className="composer-menu__label">{t("composer.sendShortcut")}</div>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!sendOnEnter}
                    className={`composer-menu__choice-row${!sendOnEnter ? " is-selected" : ""}`}
                    onClick={() => {
                      setSendOnEnter(false);
                      setMenu(null);
                    }}
                  >
                    <span className="composer-menu__choice-label">
                      {t("composer.ctrlEnterSend")}
                    </span>
                    <span className="composer-menu__row-check" aria-hidden>
                      {!sendOnEnter ? <Check size={12} strokeWidth={2.5} /> : null}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sendOnEnter}
                    className={`composer-menu__choice-row${sendOnEnter ? " is-selected" : ""}`}
                    onClick={() => {
                      setSendOnEnter(true);
                      setMenu(null);
                    }}
                  >
                    <span className="composer-menu__choice-label">
                      {t("composer.enterSend")}
                    </span>
                    <span className="composer-menu__row-check" aria-hidden>
                      {sendOnEnter ? <Check size={12} strokeWidth={2.5} /> : null}
                    </span>
                  </button>
                  {isBusy && (
                    <>
                      <div className="composer-menu__divider" />
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-menu__choice-row composer-menu__queue-row"
                        title={t("composer.waitTurnTitle")}
                        disabled={!hasComposerContent}
                        onClick={() => {
                          submitText(draft, undefined, "wait");
                          setMenu(null);
                        }}
                      >
                        <Clock size={12} strokeWidth={1.8} aria-hidden />
                        <span className="composer-menu__choice-label">
                          {t("composer.waitTurnMenu")}
                        </span>
                      </button>
                    </>
                  )}
                  {onScheduleSend && (
                    <>
                      <div className="composer-menu__divider" />
                      <div className="composer-menu__label">{t("composer.scheduleSend")}</div>
                      {(
                        [
                          [5, t("composer.inMinutes", { count: 5 })],
                          [15, t("composer.inMinutes", { count: 15 })],
                          [30, t("composer.inMinutes", { count: 30 })],
                          [60, t("composer.inHours")],
                        ] as const
                      ).map(([minutes, label]) => (
                        <button
                          key={minutes}
                          type="button"
                          role="menuitem"
                          disabled={!hasComposerContent}
                          onClick={() => {
                            submitText(draft, Date.now() + minutes * 60_000);
                            setMenu(null);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                      <div className="composer-menu__schedule">
                        <input
                          type="datetime-local"
                          aria-label={t("composer.customSendTime")}
                          min={toDatetimeLocalValue(Date.now() + 60_000)}
                          value={scheduleCustom}
                          onChange={(event) => setScheduleCustom(event.target.value)}
                          onClick={(event) => event.stopPropagation()}
                        />
                        <button
                          type="button"
                          role="menuitem"
                          disabled={
                            !hasComposerContent ||
                            !scheduleCustom ||
                            Date.parse(scheduleCustom) <= Date.now()
                          }
                          onClick={() => {
                            const at = Date.parse(scheduleCustom);
                            if (!Number.isFinite(at) || at <= Date.now()) return;
                            submitText(draft, at);
                            setMenu(null);
                          }}
                        >
                          {t("composer.sendAtSpecifiedTime")}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {annotatingId &&
        (() => {
          const att = imageAttachments.find((a) => a.id === annotatingId);
          if (!att) return null;
          return (
            <ImageAnnotator
              attachment={att}
              onClose={() => setAnnotatingId(null)}
              onSave={(marks: ImageMark[], cropped) => {
                setImageAttachments((cur) =>
                  cur.map((a) =>
                    a.id === att.id
                      ? { ...(cropped ?? a), id: a.id, marks }
                      : a,
                  ),
                );
              }}
            />
          );
        })()}
      {showCustomAgentDialog && (
        <CustomAgentDialog
          agents={agents}
          customIds={customAgentIds}
          onClose={() => setShowCustomAgentDialog(false)}
          onAdded={(note) => {
            setInstallNote(note);
            setShowCustomAgentDialog(false);
            void refreshCustomIds();
            void onAgentsReload?.();
            void refreshAgentStatuses();
          }}
        />
      )}
      {pendingDeleteAgent && (
        <ConfirmDialog
          title={t("composer.deleteCustomAgent")}
          itemName={pendingDeleteAgent.label}
          description={t("composer.deleteCustomAgentDesc")}
          onCancel={() => setPendingDeleteAgent(null)}
          onConfirm={() => {
            const target = pendingDeleteAgent;
            setPendingDeleteAgent(null);
            void removeCustomAgent(target.id)
              .then(async () => {
                setInstallNote(t("composer.agentDeletedNote", { label: target.label }));
                await onAgentsReload?.();
                void refreshAgentStatuses();
              })
              .catch((e) =>
                setInstallNote(e instanceof Error ? e.message : String(e)),
              );
          }}
        />
      )}
      {showProviderDialog && (
        <ProviderConfigDialog
          restartPending={providerKeysDirty}
          onKeysChanged={() => setProviderKeysDirty(true)}
          onClose={() => {
            setShowProviderDialog(false);
            if (!providerKeysDirty) return;
            setProviderKeysDirty(false);
            // Re-reading capabilities off the *live* process is not enough:
            // OpenCode loads auth.json once at startup, so the running agent
            // still reports the old (empty) model list and the selector stays
            // blank — the exact dead end this dialog exists to fix. Only a new
            // process picks the key up. Batched to dialog close so adding three
            // keys restarts once.
            void onProviderKeysChanged?.();
          }}
        />
      )}
      {showModelLibrary && (
        <ModelSettingsDialog
          agents={agents}
          onClose={() => {
            setShowModelLibrary(false);
            // Keys and sources feed the picker; re-read them once the dialog
            // closes so the model menu reflects an added or removed credential.
            void refreshModelSources().catch(() => undefined);
            invalidateBridgeModels();
          }}
        />
      )}
    </footer>
  );
}

function ComposerAttachmentThumb({ path, name }: { path: string; name: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!isTauriRuntime()) return;
    void readImageDataUrl(path)
      .then((res) => {
        if (!cancelled) setDataUrl(res.dataUrl);
      })
      .catch(() => {
        if (!cancelled) setDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);
  if (!dataUrl) {
    const initial = (name.replace(/\.[^.]+$/, "").trim()[0] || "?").toUpperCase();
    return (
      <span className="composer__attachment-thumb-fallback" aria-hidden>
        {initial}
      </span>
    );
  }
  return <img className="composer__attachment-thumb" src={dataUrl} alt="" />;
}
