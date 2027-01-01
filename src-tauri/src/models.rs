use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub created_at: String,
    pub last_opened_at: String,
    /// `"loaded"` (shown in the left shelf) or `"library"` (hidden); `None`
    /// for rows written before the project-library migration.
    #[serde(default)]
    pub shelf: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub project_id: String,
    /// IPC projection only. The private membership index is authoritative.
    #[serde(default, skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub space_id: Option<String>,
    pub agent_id: String,
    pub label: String,
    /// `default` / `user` / `agent` / `manual`; optional for old rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_source: Option<String>,
    pub cwd: String,
    pub status: String,
    pub process_id: Option<u32>,
    pub pty_id: Option<String>,
    pub started_at: String,
    pub last_active_at: String,
    pub exited_at: Option<String>,
    pub exit_code: Option<i32>,
    pub raw_log_path: String,
    pub transcript_path: String,
    pub handoff_path: String,
    pub view_mode: String,
    /// Last Composer model id for this dialog (ACP option value). Restored when caps allow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_model: Option<String>,
    /// Last execution mode id (e.g. build / plan).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_mode: Option<String>,
    /// Numeric effort 0–1 when agent uses a slider.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_effort: Option<f64>,
    /// Discrete effort id (e.g. Claude low/high) when agent uses select options.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_effort_id: Option<String>,
    /// Codex speed tier last picked for this dialog (`fast` / `ultrafast`;
    /// absent = standard). Only applied while the current model advertises it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_speed: Option<String>,
    /// Grok `/always-approve` (permission auto-approve). Not a session mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_always_approve: Option<bool>,
    /// Parent dialog when this session was created via `@` delegate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    /// Persistent delegated-thread lineage. Unlike `parent_session_id`, this
    /// stays on a top-level worker session and survives task-ledger pruning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lineage: Option<SessionLineage>,
    /// `"user"` | `"delegate"` | `"import"` — optional for legacy rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    /// ACP `sessionId` values this dialog has used. Refresh uses them so a
    /// conversation opened here is not cloned back in from the agent CLI store.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub native_session_ids: Vec<String>,
    /// Pinned dialogs sort above the rest of their project's list. Holds the pin
    /// timestamp so the pinned group keeps its own stable order; `None` = not
    /// pinned. Never derived from activity — pinning must not move the row in
    /// the recency list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_at: Option<String>,
    /// Shelf presentation only (settled / snoozed / archived). Never derived
    /// from or written into `status`; presentation must not park a process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presentation: Option<SessionPresentation>,
    /// Muted (2026-12-21): no completion / error chime and no taskbar flash for
    /// this dialog. The Rust-owned ACP alerts read it (`desktop_notify.rs`).
    /// Absent on rows written before it = not muted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    /// Startup found a running index entry without a live process. This is
    /// evidence for the view to check the last reply, never a resume request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovered_running: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionPresentation {
    /// `settled` | `snoozed` | `archived`; `working` is runtime-derived and
    /// is never persisted.
    #[serde(default)]
    pub state: String,
    /// When this shelf state was last written.
    #[serde(default)]
    pub updated_at: String,
    /// Wake time for a snoozed dialog; ignored for other states.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snoozed_until: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionLineage {
    pub parent_session_id: String,
    pub root_session_id: String,
    /// Currently always `subagent`; string keeps old clients forward-compatible.
    pub relationship: String,
}

/// A CLI the ACP bridge shells out to (installed separately from the bridge).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDependency {
    pub command: String,
    pub label: String,
    /// npm package that provides `command`, when there is one.
    pub package: Option<String>,
}

/// How Marionette can put this agent's ACP command on the machine.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallSpec {
    /// `npm` → one-click install; `manual` → vendor installer only.
    pub manager: String,
    pub package: Option<String>,
    pub requires: Vec<AgentDependency>,
    pub note: Option<String>,
}

impl AgentInstallSpec {
    fn npm(package: &str, requires: Vec<AgentDependency>) -> Self {
        Self {
            manager: "npm".to_string(),
            package: Some(package.to_string()),
            requires,
            note: None,
        }
    }

    fn manual(note: &str) -> Self {
        Self {
            manager: "manual".to_string(),
            package: None,
            requires: Vec::new(),
            note: Some(note.to_string()),
        }
    }

    /// `binary` → in-app downloader fetches the vendor archive (antigravity).
    fn binary(note: &str) -> Self {
        Self {
            manager: "binary".to_string(),
            package: None,
            requires: Vec::new(),
            note: Some(note.to_string()),
        }
    }
}

fn dependency(command: &str, label: &str, package: Option<&str>) -> AgentDependency {
    AgentDependency {
        command: command.to_string(),
        label: label.to_string(),
        package: package.map(str::to_string),
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub id: String,
    pub label: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd_mode: String,
    pub launch_mode: String,
    pub send_strategy: String,
    pub parser: String,
    pub transport: String,
    pub enabled: bool,
    /// Where `command` comes from — drives the in-app installer.
    pub install: AgentInstallSpec,
}

impl AgentConfig {
    pub fn defaults() -> Vec<Self> {
        vec![
            // Clean View product path = ACP for every first-class agent.
            // npm packages are **unpinned names** so `agent_update` / auto-update
            // can always pull registry **latest**. Do not bake @ver here.
            Self::new(
                "opencode",
                "OpenCode",
                "opencode",
                vec!["acp".to_string()],
                "acp",
                "stdin",
                AgentInstallSpec::npm("opencode-ai", Vec::new()),
            ),
            // process_util rewrites .cmd → node dist/index.js for working stdio pipes.
            Self::new(
                "codex",
                "Codex CLI",
                "codex-acp",
                vec![],
                "acp",
                "stdin",
                AgentInstallSpec::npm(
                    "@agentclientprotocol/codex-acp",
                    // The bridge drives the Codex CLI; without it the session dies at prompt time.
                    vec![dependency("codex", "Codex CLI", Some("@openai/codex"))],
                ),
            ),
            Self::new(
                "claude-code",
                "Claude Code",
                "claude-agent-acp",
                vec![],
                "acp",
                "stdin",
                AgentInstallSpec::npm(
                    "@agentclientprotocol/claude-agent-acp",
                    vec![dependency(
                        "claude",
                        "Claude Code CLI",
                        Some("@anthropic-ai/claude-code"),
                    )],
                ),
            ),
            // Native ACP; project trust remains the user's decision.
            Self::new(
                "grok-build",
                "Grok Build",
                "grok",
                vec!["agent".to_string(), "stdio".to_string()],
                "acp",
                "stdin",
                AgentInstallSpec::manual(
                    "Grok ships its own installer (no npm package) — install the Grok CLI, then make sure `grok` is on PATH.",
                ),
            ),
            // ── Expanded harness (PATH cold start + npm install/auto-update) ──
            // 2026-10-20 roster cut (docs/research/research-acp-cross-use-matrix.md):
            // cline / gemini / kimi-code / codebuddy / openclaw / cursor / omp
            // 退出内置名单 —— 无跨用面或用户面小，装不上的条目比没有更伤。
            // 要用随时可经「自定义 agent」加回（custom_agents.rs）；历史会话
            // 导入的 parsers 保留未动。
            // 2026-11-09 hermes 全量移除（用户定案：不再支持）——roster 条目、
            // harness_meta、auth 探针/登录、uvx 预检、会话导入 parser 一并删除。
            Self::new(
                "pi",
                "Pi",
                "pi-acp",
                vec![],
                "acp",
                "stdin",
                AgentInstallSpec::npm(
                    "pi-acp",
                    vec![dependency(
                        "pi",
                        "Pi coding agent",
                        Some("@earendil-works/pi-coding-agent"),
                    )],
                ),
            ),
            // DeepSeek Harness over @openma/deepseek-harness-acp (bin `dsh-acp`).
            // The adapter composes the harness in-process; the ambient
            // `@deepseek-ai/dsh` engine is installed alongside and selected at
            // spawn via DSH_ACP_HOST (acp.rs) — the adapter's bundled runtime
            // unpacks tar symlinks, which fails on Windows without Developer
            // Mode. Auth: `DEEPSEEK_API_KEY` / `~/.dsh/.credentials.yaml` /
            // `dsh-acp login`.
            Self::new(
                "deepseek",
                "DeepSeek Harness",
                "dsh-acp",
                vec![],
                "acp",
                "stdin",
                AgentInstallSpec::npm(
                    "@openma/deepseek-harness-acp",
                    vec![dependency(
                        "dsh",
                        "DeepSeek Harness engine",
                        Some("@deepseek-ai/dsh"),
                    )],
                ),
            ),
            // ZCode (Z.ai / BigModel GLM desktop agent) over the community
            // bridge `zcode-acp-server`: ACP in front of `zcode app-server`
            // (ZCode Protocol v1). The bridge spawns the ZCode runtime itself;
            // Marionette only points it at the installed CLI via ZCODE_BIN
            // (acp.rs) — desktop installs live in arbitrary dirs (D:\Program
            // Files\ZCode here), off PATH and off the bridge's default probe
            // list. Skills/plugins/MCP configured in ~/.zcode ride along
            // natively; auth is the shared desktop login (`zcode login`,
            // credentials in ~/.zcode/v2).
            Self::new(
                "zcode",
                "ZCode",
                "zcode-acp-server",
                vec![],
                "acp",
                "stdin",
                AgentInstallSpec::npm(
                    "zcode-acp-server",
                    vec![dependency("zcode", "ZCode CLI (Desktop install)", None)],
                ),
            ),
            // Google Antigravity's first-party ACP server (`agy_acp_server`) —
            // NOT the old `gemini` (Gemini CLI npm adapter) cut in the
            // 2026-10-20 roster trim. Binary zip from dl.google.com (no npm);
            // `oauth-personal` reaches the free tier with a plain Google
            // account, settings.json/scratch/login handled host-side
            // (antigravity_support.rs, M0 verified 2026-11-19).
            Self::new(
                "antigravity",
                "Google Antigravity",
                "agy_acp_server",
                vec![],
                "acp",
                "stdin",
                AgentInstallSpec::binary(&crate::ts!(
                    "可一键下载安装（dl.google.com 官方 zip，约 105MB）；也可手动下载并把解压出的整个文件夹加入 PATH —— agy_acp_server.exe 与 localharness_external.exe 必须留在同一目录。Google 账号登录即有免费额度。",
                    "One-click install (official dl.google.com zip, ~105 MB); or download manually and put the whole extracted folder on PATH — agy_acp_server.exe and localharness_external.exe must stay in the same directory. Signing in with a Google account includes the free tier."
                )),
            ),
            Self::new(
                "web-chatgpt",
                &crate::ts!("ChatGPT 网页版", "ChatGPT (web)"),
                "node",
                vec!["chatgpt".into()],
                "acp",
                "stdin",
                AgentInstallSpec::manual(&crate::ts!("内置网页聊天桥；需要 Node.js 22+ 和 Edge / Chrome，首次使用在浏览器中登录 ChatGPT。", "Built-in web chat bridge; requires Node.js 22+ and Edge / Chrome; sign in to ChatGPT in the browser on first use.")),
            ),
            Self::new(
                "web-deepseek",
                &crate::ts!("DeepSeek 网页版", "DeepSeek (web)"),
                "node",
                vec!["deepseek".into()],
                "acp",
                "stdin",
                AgentInstallSpec::manual(&crate::ts!("内置网页聊天桥；需要 Node.js 22+ 和 Edge / Chrome，首次使用在浏览器中登录 DeepSeek。", "Built-in web chat bridge; requires Node.js 22+ and Edge / Chrome; sign in to DeepSeek in the browser on first use.")),
            ),
        ]
    }

    fn new(
        id: &str,
        label: &str,
        command: &str,
        args: Vec<String>,
        transport: &str,
        send_strategy: &str,
        install: AgentInstallSpec,
    ) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            command: command.to_string(),
            args,
            cwd_mode: "project-root".to_string(),
            launch_mode: "pty".to_string(),
            send_strategy: send_strategy.to_string(),
            parser: "ansi-raw".to_string(),
            transport: transport.to_string(),
            enabled: true,
            install,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommandStatus {
    pub id: String,
    pub status: String,
    pub path: Option<String>,
    pub message: String,
    /// Marionette knows an npm package for whatever is missing here.
    #[serde(default)]
    pub installable: bool,
    /// Labels of the pieces that are not on PATH (bridge and/or its CLIs).
    #[serde(default)]
    pub missing: Vec<String>,
    /// Install must stay hidden: a missing local runtime cannot be
    /// npm-installed (ZCode's engine ships with the desktop app only).
    /// Carries the setup guidance; None when the agent is not gated.
    #[serde(default)]
    pub runtime_gate: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffResult {
    pub project_id: String,
    pub target_agent_id: String,
    pub handoff_path: String,
    pub prompt: String,
    pub created_at: String,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub change_type: String,
}
