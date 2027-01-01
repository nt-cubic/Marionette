export type Project = {
  id: string;
  name: string;
  rootPath: string;
  createdAt: string;
  lastOpenedAt: string;
  /** `loaded` = shown in the left shelf, `library` = only in the project library. */
  shelf?: "loaded" | "library";
};

/**
 * Candidate project root found in an existing local agent session store
 * (T3 P1-6). Read-only hint: nothing is added until the user picks it.
 */
export type DiscoveredProject = {
  rootPath: string;
  name: string;
  sessionCount: number;
  agents: string[];
  lastActiveAt?: string;
};

export type ProjectDiscoveryReport = {
  projects: DiscoveredProject[];
  scannedSources: string[];
  failedSources: string[];
  truncated: boolean;
};

/** A CLI the ACP bridge shells out to (installed separately from the bridge). */
export type AgentDependency = {
  command: string;
  label: string;
  package: string | null;
};

/** How Marionette can put an agent's ACP command on the machine. */
export type AgentInstallSpec = {
  manager: "npm" | "manual" | "binary";
  package: string | null;
  requires: AgentDependency[];
  note: string | null;
};

export type AgentConfig = {
  id: string;
  label: string;
  command: string;
  args: string[];
  cwdMode: "project-root" | "custom";
  customCwd?: string;
  launchMode: "pty" | "server" | "hybrid";
  sendStrategy: "stdin" | "bracketed-paste" | "http";
  parser: "ansi-raw" | "opencode-sse" | "none";
  transport: "acp";
  enabled: boolean;
  install: AgentInstallSpec;
};

/** What version of an agent CLI is on disk, and what npm has published. */
export type AgentVersionInfo = {
  id: string;
  package: string | null;
  installed: string | null;
  latest: string | null;
  updateAvailable: boolean;
  /** Why a field is empty (offline, no `--version`, manual install, …). */
  note: string | null;
};

export type AgentCommandStatus = {
  id: string;
  /** `incomplete` = bridge present but a CLI it drives is missing. */
  status: "installed" | "incomplete" | "missing" | "failed";
  path: string | null;
  message: string;
  /** Marionette knows an npm package for whatever is missing. */
  installable?: boolean;
  /** Human labels of the missing pieces. */
  missing?: string[];
  /** Install is hidden: a missing local runtime cannot be npm-installed
   *  (ZCode's engine ships with the desktop app). Carries setup guidance. */
  runtimeGate?: string | null;
};

export type AgentInstallResult = {
  agentId: string;
  installed: string[];
  message: string;
  status: AgentCommandStatus;
};

export type AcpEvent = {
  sessionId: string;
  kind: "notification" | "request" | "response" | "stderr" | "system" | "error";
  method: string | null;
  data: unknown;
  /** Per-session delivery counter (0 = pre-replay backend). A gap means the
   * UI missed deliveries (frozen main thread / suspended webview); the gap is
   * refilled via the `acp_replay_events` command. */
  seq?: number;
};

export type SessionStatus = "starting" | "running" | "waiting" | "exited" | "error";

export type SessionViewMode = "clean" | "diff" | "logs";

/** Where the current conversation label came from. */
export type SessionLabelSource = "default" | "user" | "agent" | "manual";

/**
 * Persisted shelf presentation (P1-11). This is *not* process lifecycle:
 * settling, snoozing or archiving a dialog never stops or parks its agent.
 * `working` is derived at runtime and therefore never stored.
 */
export type SessionPresentationOverride = "settled" | "snoozed" | "archived";

export type SessionPresentation = {
  state: SessionPresentationOverride;
  /** When the shelf state was last written (ISO or epoch-millis string). */
  updatedAt: string;
  /** Snooze wake time; only meaningful when `state === "snoozed"`. */
  snoozedUntil?: string | null;
};

export type Session = {
  id: string;
  projectId: string;
  /** Local-only projection. The project does not own group membership. */
  spaceId?: string | null;
  agentId: string;
  label: string;
  /** Persisted so an ACP title can replace an automatic first-prompt title,
   * while a manual rename remains authoritative across restarts. */
  labelSource?: SessionLabelSource | string | null;
  cwd: string;
  status: SessionStatus;
  processId: number | null;
  startedAt: string;
  lastActiveAt: string;
  exitedAt?: string;
  exitCode?: number;
  transcriptPath: string;
  handoffPath: string;
  viewMode: SessionViewMode;
  /** Last model id for this dialog — restored when agent still advertises it. */
  preferredModel?: string | null;
  /** Last mode id (build / plan / …). */
  preferredMode?: string | null;
  /** Numeric effort 0–1 when agent uses a slider. */
  preferredEffort?: number | null;
  /** Discrete effort id (e.g. low / high) when agent uses select options. */
  preferredEffortId?: string | null;
  /** Codex speed tier (`fast` / `ultrafast`); absent/null = standard speed. */
  preferredSpeed?: string | null;
  /**
   * Grok `/always-approve` (and similar permission auto-approve). Separate from
   * plan/build mode — restored by replaying the slash command on warm-up.
   */
  preferredAlwaysApprove?: boolean | null;
  /** Present on @-delegate child sessions; omitted from list_sessions. */
  parentSessionId?: string | null;
  /** Persistent delegated-agent ancestry; unlike parentSessionId this stays on top-level workers. */
  lineage?: {
    parentSessionId: string;
    rootSessionId: string;
    relationship: "subagent" | string;
  } | null;
  /** `"user"` | `"delegate"` | `"import"` — optional for legacy rows. */
  origin?: string | null;
  /** ACP session ids this dialog has used; refresh uses them to skip clones. */
  nativeSessionIds?: string[];
  /**
   * Pinned dialogs sort above the rest of their project's list. Holds the pin
   * timestamp so the pinned group keeps a stable order of its own; null/absent
   * = not pinned.
   */
  pinnedAt?: string | null;
  /**
   * Presentation-only shelf state (settled / snoozed / archived). Kept
   * separate from `status` on purpose. See SessionPresentation above.
   */
  presentation?: SessionPresentation | null;
  /**
   * Muted (2026-12-21): no completion / error chime and no taskbar flash for
   * this dialog, in the frontend and in the Rust-owned ACP alerts alike. The
   * unread dot still shows. Absent / null / false = not muted.
   */
  muted?: boolean | null;
  /** The agent was still marked running when its previous process disappeared. */
  recoveredRunning?: boolean | null;
};

/** Snapshot of Composer model/mode/effort bound to a dialog. */
export type SessionComposerPrefs = {
  preferredModel?: string | null;
  preferredMode?: string | null;
  preferredEffort?: number | null;
  preferredEffortId?: string | null;
  /** Codex speed tier (`fast` / `ultrafast`); absent/null = standard speed. */
  preferredSpeed?: string | null;
  preferredAlwaysApprove?: boolean | null;
};

/**
 * One completed turn's telemetry. Token counts are reported by the agent in
 * the `session/prompt` response; the timings are measured locally by
 * Marionette (send → first chunk → turn end), so speeds are derived here.
 */
export type TurnStats = {
  input?: number | null;
  output?: number | null;
  cached?: number | null;
  /** Cache-creation (cache write) input tokens, where the agent reports it. */
  cacheCreation?: number | null;
  reasoning?: number | null;
  total?: number | null;
  /** Send → first streamed chunk (perceived TTFT), ms. */
  ttftMs?: number | null;
  /** First chunk → turn end, ms (wall clock; includes tool waits). */
  durationMs?: number | null;
  /** Output tokens / generation window (tok/s; tool waits excluded when known). */
  outputTps?: number | null;
  /** Billed prompt tokens / TTFT — apparent prompt-processing speed (tok/s). */
  ppTps?: number | null;
};

export type SessionEvent =
  | {
      type: "user_message";
      sessionId: string;
      text: string;
      /** Stable anchor for outline / edit&resend. */
      messageId?: string;
      createdAt: string;
      /** Synthetic context card; it was not typed in this session's composer. */
      synthetic?: "delegate_goal";
      /** Came from another dialog (`lib/links.ts`), not from this composer. */
      relay?: import("./links").RelayMeta;
      /**
       * When this prompt actually went over the wire. A queued follow-up waits
       * for the live turn's slot, so this is later than `createdAt` — it is the
       * honest anchor for the turn's first-token latency.
       */
      sentAt?: string;
      /** Snapshot of Composer config at send time. */
      agentId?: string;
      agentLabel?: string;
      modelId?: string;
      modelLabel?: string;
      providerLabel?: string;
      modeLabel?: string;
      effortLabel?: string;
      /** Preserve the declared targets alongside the exact wire hints for editing. */
      promptTargets?: import("./delegate").SubagentMentionBinding[];
      /** Preserve paths with whitespace for a later edit, subject to the same grant. */
      filePaths?: string[];
      /** Image attachments with optional marks (persisted for You-card overlay). */
      attachments?: import("./imageAttachments").ImageAttachment[];
      /**
       * Composer「联网」toggle was on for this send. Wire prompt still gets the
       * force-search prefix; You card shows only a globe badge (not the full text).
       */
      forceWebSearch?: boolean;
      /**
       * Waiting for the live turn to be cancelled before this prompt is sent
       * over ACP (one in-flight `session/prompt` at a time). Cleared when the
       * wire send starts.
       */
      queued?: boolean;
    }
  | {
      type: "assistant_message";
      sessionId: string;
      text: string;
      /** Optional original HTML layout from the ChatGPT web bridge. */
      webReply?: import("./webReply").WebReply;
      messageId?: string;
      createdAt: string;
      /** Metadata inherited from preceding user_message snapshot. */
      agentId?: string;
      agentLabel?: string;
      modelId?: string;
      modelLabel?: string;
      providerLabel?: string;
      modeLabel?: string;
      effortLabel?: string;
      /** Generation duration in ms, computed at turn completion. */
      durationMs?: number;
      /**
       * Absolute end of this card's stream (turn completion). `durationMs`
       * measures a turn, not this card, so the session-stats fold needs the
       * wall-clock end to bound the step it closes.
       */
      endedAt?: string;
      /** End-of-turn token split + locally measured speeds, stamped at turn completion. */
      turnStats?: TurnStats | null;
    }
  | {
      /** Agent/protocol advisory shown as a first-class conversation card. */
      type: "notice";
      compaction?: import("./compaction").CompactionState;
      localAction?: "stop";
      sessionId: string;
      text: string;
      severity: "info" | "warning" | "error";
      title: string;
      description: string;
      createdAt: string;
    }
  | {
      type: "thought";
      sessionId: string;
      text: string;
      messageId?: string;
      createdAt: string;
      /** Absolute end of this card's stream — see `assistant_message.endedAt`. */
      endedAt?: string;
    }
  | {
      type: "tool_call";
      sessionId: string;
      /** Rendered card body (header + path + output) — composed from the fields below. */
      text: string;
      toolCallId?: string;
      status?: string;
      title?: string;
      /**
       * Tool name from the first `tool_call` (`task`, `read`, `bash`…).
       * Updates rename `title` to a human summary, so this is the only stable
       * way to tell *what kind* of tool is running.
       */
      toolName?: string;
      /** File the tool is working on (ACP `locations[0]`). */
      path?: string;
      /**
       * Image srcs from ACP image content blocks (file path or http(s)).
       * Never data-URLs — those would bloat the JSONL transcript.
       */
      images?: string[];
      /** What the tool produced (ACP `content[]` / `rawOutput`), clipped. */
      detail?: string;
      /** Clipped `rawInput`, shown only until real output arrives. */
      input?: string;
      createdAt: string;
      /** When a terminal status landed; absent while the tool is still open. */
      completedAt?: string;
    }
  | {
      type: "handoff_prepared";
      sessionId: string;
      /** Snapshot display names so old switches survive a rename or removal. */
      sourceAgentId?: string;
      sourceAgentLabel?: string;
      targetAgentId: string;
      targetAgentLabel?: string;
      handoffPath: string;
      prompt: string;
      createdAt: string;
    }
  | {
      type: "file_change";
      sessionId: string;
      path: string;
      changeType: "added" | "modified" | "deleted" | "untracked";
      createdAt: string;
      /** Increments when the same file is changed again during one turn. */
      revision?: number;
      /** Rename source, when the turn's git delta detected one. */
      oldPath?: string;
      /**
       * Real line counts from the turn-end `diff-tree --numstat` (git truth).
       * Absent on events published before 2026-10-23 and outside git.
       */
      add?: number;
      del?: number;
      /** Binary files carry no line counts. */
      binary?: boolean;
    }
  | {
      type: "subtask_started";
      sessionId: string;
      childSessionId: string;
      agentId: string;
      agentLabel: string;
      modelId?: string;
      /** 跨用引擎的真实模型 id（显示用；modelId 保留该 agent 的原生写法）。 */
      displayModel?: string;
      providerLabel?: string;
      modelLabel?: string;
      effortLabel?: string;
      prompt: string;
      createdAt: string;
      /** agent 自主派活（marionette_delegate_task）时为 "agent"；
       * 用户在 composer 手动 @ 委托的历史事件没有该字段。 */
      initiatedBy?: "agent";
      /** agent 派活对应的任务账本 taskId（Rust 后端驱动；@ 委托没有）。 */
      taskId?: string;
      /** Task title; `prompt` carries the full goal sent to the worker. */
      taskTitle?: string;
    }
  | {
      type: "subtask_result";
      sessionId: string;
      childSessionId: string;
      agentId: string;
      status: "done" | "failed" | "cancelled" | "timeout";
      /** Last assistant_message from child, clipped to 2000 chars. */
      summary: string;
      /** 跨用引擎的真实模型 id（显示用）。 */
      displayModel?: string;
      providerLabel?: string;
      modelLabel?: string;
      effortLabel?: string;
      durationMs?: number;
      error?: string;
      createdAt: string;
      initiatedBy?: "agent";
      taskId?: string;
      /** （第五期）任务开始时的存档点 commit；有它才有「回滚此任务」。 */
      checkpointBase?: string;
    }
  | {
      /**
       * Plan waiting for (or already given) user approval.
       * Grok uses `_x.ai/exit_plan_mode`; Claude Code / Codex stuff the
       * markdown into `session/request_permission`.
       */
      type: "plan_prompt";
      sessionId: string;
      requestId: string;
      source: "plan_approval" | "permission";
      title?: string;
      planMarkdown: string;
      options?: Array<{ optionId: string; name: string; kind: string }>;
      status: "pending" | "answered" | "declined" | "timeout";
      endReason?: "process_exit";
      /** optionId (permission) or approve / request_changes / abandon (Grok). */
      decision?: string;
      decisionLabel?: string;
      feedback?: string;
      createdAt: string;
      answeredAt?: string;
    }
  | {
      /** Agent question card (`question/prompt` / `_x.ai/ask_user_question`). */
      type: "ask_prompt";
      sessionId: string;
      requestId: string;
      mode?: string | null;
      questions: Array<{
        question: string;
        header?: string;
        multiSelect?: boolean;
        options: Array<{ label: string; description?: string }>;
        /** Free-text replacement answer slot (「其他」). */
        other?: boolean;
        /** Separate note slot (「补充」). */
        note?: boolean;
      }>;
      status: "pending" | "answered" | "declined" | "timeout";
      endReason?: "process_exit";
      answers?: Array<{
        question: string;
        selected: string[];
        typed?: string;
        note?: string;
      }>;
      createdAt: string;
      answeredAt?: string;
    };

// ─── Project context (MCP servers + skills lent between agents) ─────────────

export type McpServerSpec = {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string | null;
  args: string[];
  /** Key names only — values stay in the owning agent's config. */
  envKeys: string[];
  /** HTTP header names only (e.g. Authorization) — values re-read at inject time. */
  headerKeys?: string[];
  url: string | null;
  sources: string[];
  sourcePaths: string[];
  /** Agents that already load it themselves (never injected into these). */
  agents: string[];
};

export type SkillSpec = {
  id: string;
  name: string;
  description: string;
  dir: string;
  file: string;
  sources: string[];
  agents: string[];
};

export type ContextInventory = {
  mcpServers: McpServerSpec[];
  skills: SkillSpec[];
  notes: string[];
  scannedAt: string;
};

export type ContextSelection = {
  version: number;
  mcpServers: Record<string, boolean>;
  skills: Record<string, boolean>;
  updatedAt: string;
};

export type ProjectContext = {
  projectId: string;
  inventory: ContextInventory;
  selection: ContextSelection;
};

// ─── Universal plugins (install once, every agent) ──────────────────────────

export type PluginProbe = {
  ok: boolean;
  toolCount?: number;
  note: string;
  at: string;
};

export type UniversalPlugin = {
  id: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  addedAt?: string;
  lastProbe?: PluginProbe | null;
};

export type UniversalPluginSpec = {
  id: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
};

/** Skills under plugins/skills/（2026-11-06 并入插件层；目录即登记处）。 */
export type UniversalSkill = {
  id: string;
  name: string;
  description?: string;
  dir: string;
  enabled: boolean;
};

export type ChangedFile = {
  path: string;
  changeType: "added" | "modified" | "deleted" | "untracked";
  /** Line counts (git numstat). Optional: the status scan does not supply them yet. */
  additions?: number | null;
  deletions?: number | null;
};

export type HandoffResult = {
  projectId: string;
  targetAgentId: string;
  handoffPath: string;
  prompt: string;
  createdAt: string;
  summary?: string;
};

export type UsageWindow = {
  id: string;
  label: string;
  /** Used percentage 0–100 when known (context fill or rate-limit used). */
  percentage: number | null;
  /** Extra line: token counts, % left, reset hint, formatted cost, etc. */
  detail?: string | null;
  kind?: "context" | "rate_limit" | "cost" | "provider" | "tokens";
  /** Engine rows: other source ids that share this row's key. */
  sourceAliases?: string[];
  /** Engine subscription account (email); keeps same-provider accounts apart. */
  sourceAccount?: string | null;
  /** Global provider-probe rows: provider id that produced the probe (slug form). */
  providerSlug?: string | null;
};

export type EngineQuotaIssue = "offline" | "failed" | "rateLimited";

export type UsageSnapshot = {
  agentId: string;
  agentLabel: string;
  windows: UsageWindow[];
  refreshedAt: string;
  /** Human-readable footnote about data freshness / source. */
  note?: string | null;
  cost?: { amount: number; currency: string } | null;
  /** 引擎订阅配额行的快照时间（懒启动配套：引擎停着时行保留并标注）。 */
  engineQuotaFetchedAt?: number | null;
  /** 引擎当前是否 Running（false + 有引擎行 = 显示离线快照标注）。 */
  engineOnline?: boolean;
  /** 上一次 engine_quota 应答是旧快照（取数失败回退，数字非实时）。 */
  engineQuotaStale?: boolean;
  engineQuotaIssue?: EngineQuotaIssue;
};

// ─── ACP Capability Types ───────────────────────────────────────────────────

export type ModeDef = {
  id: string;
  label: string;
  /**
   * The agent's own option description. For file-permission levels this is its
   * consequence text ("不施加任何文件限制…") — show it, never invent it.
   */
  description?: string | null;
};

export type ModelDef = {
  id: string;
  label: string;
  /** ACP option description (version, pricing, context) — never invent this. */
  description?: string | null;
};

export type ThinkingEffort = {
  min: number;
  max: number;
  default: number;
};

/**
 * One speed tier the agent advertises for the current model (Codex Fast /
 * Ultrafast). Only what the agent published for *this* model is ever shown; a
 * tier that is not advertised has no chip and cannot be selected.
 */
export type SpeedOption = {
  /** Tier id the Composer selects: `fast` / `ultrafast`. */
  id: string;
  /** Wire config id (`fast-mode`, `ultrafast-mode`). */
  configId: string;
  label: string;
  description?: string | null;
};

export type CapabilitySnapshot = {
  modes: ModeDef[];
  models: ModelDef[];
  thinkingEffort: ThinkingEffort | null;
  /**
   * Discrete effort/thought levels from ACP (Claude: default/low/high/max).
   * When non-empty, Composer should use these strings — not the 0–1 slider.
   */
  effortOptions: ModeDef[];
  supportsCancel: boolean;
  currentMode: string | null;
  currentModel: string | null;
  currentEffort: number | null;
  /** String effort id when agent uses select options (e.g. "high"). */
  currentEffortId: string | null;
  modelConfigId: string | null;
  modeConfigId: string | null;
  effortConfigId: string | null;
  /** Speed tiers advertised for the current model; empty = no speed control. */
  speedOptions?: SpeedOption[] | null;
  /** Tier currently on (`fast` / `ultrafast`); null = standard speed. */
  currentSpeed?: string | null;
  /**
   * Models whose reasoning-effort writes the agent itself rejected (grok ≥1.0.5x
   * answers -32602 "the session's current model does not support reasoning
   * effort" for GLM-family catalog entries even when tiers are declared).
   * While the current model is listed, Composer drops the Effort control and
   * skips effort re-syncs; Rust answers these writes locally as no-ops.
   */
  effortRejectModels?: string[] | null;
  /**
   * File-permission / sandbox select (DeepSeek Harness `sandbox`: 只读 /
   * 可写工作区 / 完全访问). A knob of its own — never a session mode, even when
   * the agent labels it `category: "mode"`: mode is the collaboration state,
   * this is what the turn's tools are allowed to touch.
   */
  permissionOptions: ModeDef[];
  permissionConfigId: string | null;
  currentPermission: string | null;
  /** The agent's own label for that select ("文件权限") — never invent one. */
  permissionLabel: string | null;
  /**
   * Context ceiling per model id, from the agent's session/new catalog
   * (`availableModels[]._meta.totalContextTokens`). Grok mixes 32K…1M windows
   * in one catalog and never sends `usage_update`, so the Usage meter reads the
   * ceiling for the model the session is actually on.
   */
  modelContextSizes?: Record<string, number> | null;
  /**
   * What the agent said in initialize about image prompts (ACP `promptCapabilities.image`):
   * false = it takes none, null/absent = it did not say. See lib/imageSupport.ts.
   */
  agentPromptImage?: boolean | null;
  /** Only this live process. Its adapter declined the list passed to session/new. */
  omittedMcpServers?: string[];
  /**
   * Per-model "accepts images" from the agent's own model catalog, only for models whose
   * entry says so (best effort; ACP has no standard field). See lib/imageSupport.ts.
   */
  modelImages?: Record<string, boolean> | null;
};

/**
 * ACP `available_commands_update` entry — slash commands sent as normal prompts.
 * @see https://agentclientprotocol.com/protocol/v1/slash-commands
 */
export type AvailableCommand = {
  name: string;
  description: string;
  input?: { hint: string };
};

export type ProviderInfo = {
  provider: string;
  label: string;
  hasKey: boolean;
  /**
   * `oauth` entries come from `opencode auth login` and hold a refresh token
   * this app cannot re-create — overwriting or deleting one needs confirmation.
   */
  authKind: "api" | "oauth" | "unknown";
  /** auth.json has an entry (or alias) for this provider. */
  configured?: boolean;
  /** Where the row came from. */
  source?: "builtin" | "user" | "auth" | string;
  /** Balance probe strategy — `none` means UI shows "不支持". */
  probeStrategy?: "deepseek" | "openrouter" | "opencode-zen" | "none" | string;
};

export type ProxyConfig = {
  enabled: boolean;
  url: string;
};

export type ProxyTestResult = {
  ok: boolean;
  message: string;
  latencyMs?: number | null;
};
