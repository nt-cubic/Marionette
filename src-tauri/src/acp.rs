#[cfg(test)]
use acp_capabilities::acp_schema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[path = "acp_capabilities.rs"]
mod acp_capabilities;
use acp_capabilities::*;
#[path = "acp_transport.rs"]
pub(crate) mod acp_transport;
use acp_transport::*;

const ACP_EVENT: &str = "acp-event";

// ── Pending UI timeouts (Codeg-aligned: cancel/decline, never auto-approve) ──
/// Permission card: auto-deny if user never answers.
const TIMEOUT_PERMISSION_SECS: u64 = 120;
/// Ask / elicitation questions.
const TIMEOUT_QUESTION_SECS: u64 = 300;
/// Plan approval (human-paced review).
const TIMEOUT_PLAN_APPROVAL_SECS: u64 = 600;

// ── 到期任务表 ───────────────────────────────────────────────────────────
// 所有「睡全时长再自动拒绝/取消」的卡（permission / question / elicitation /
// plan approval）以前各自起一个睡 TTL 的线程——一个挂起高峰就是几十个闲置
// 线程。现在合流到一个常驻 worker + 按到期时刻排队的 BTreeMap。

type TimerTask = Box<dyn FnOnce() + Send + 'static>;

static TIMER_QUEUE: OnceLock<(Mutex<BTreeMap<Instant, Vec<TimerTask>>>, Condvar)> = OnceLock::new();

/// 到期后执行 task。worker 在首个任务到来时才 spawn。
fn schedule_timeout(timeout: Duration, task: TimerTask) {
    let (queue, cond) = TIMER_QUEUE.get_or_init(|| {
        let pair: (Mutex<BTreeMap<Instant, Vec<TimerTask>>>, Condvar) =
            (Mutex::new(BTreeMap::new()), Condvar::new());
        thread::Builder::new()
            .name("acp-timer".into())
            .spawn(timer_worker)
            .expect("spawn acp timer worker");
        pair
    });
    let at = Instant::now() + timeout;
    queue
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .entry(at)
        .or_default()
        .push(task);
    // notify_all：新任务可能比 worker 正在等的期限更早，必须打断重排。
    cond.notify_all();
}

fn timer_worker() {
    let Some((queue, cond)) = TIMER_QUEUE.get() else {
        return;
    };
    loop {
        let task = {
            let mut guard = queue
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            loop {
                let Some((&at, _)) = guard.iter().next() else {
                    guard = cond
                        .wait(guard)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    continue;
                };
                let now = Instant::now();
                if now < at {
                    let (g, _timed_out) = cond
                        .wait_timeout(guard, at.saturating_duration_since(now))
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    guard = g;
                    // 可能有更早的期限插了队，重新取队首。
                    continue;
                }
                let Some(tasks) = guard.get_mut(&at) else {
                    continue;
                };
                let Some(task) = tasks.pop() else {
                    continue;
                };
                if tasks.is_empty() {
                    guard.remove(&at);
                }
                break task;
            }
        };
        task();
    }
}

// ─── Capability Types ──────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeDef {
    pub id: String,
    pub label: String,
    /// From the ACP select option's own description. For file-permission levels
    /// this is the agent's consequence text ("不施加任何文件限制。仅在你清楚后果
    /// 时选择") — the reason the menu can warn without inventing wording.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDef {
    pub id: String,
    pub label: String,
    /// From ACP select option description (e.g. "Opus 4.8 with 1M context · …").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// Build a human label from ACP model option name + description.
/// Claude surfaces family aliases (`opus`, `sonnet`) with the concrete generation
/// in the description — prefer that so the UI is not just bare "Opus".
fn model_display_label(name: &str, description: Option<&str>) -> String {
    fn strip_noise(s: &str) -> String {
        let head = s
            .split(['·', '•', '●', '|'])
            .next()
            .unwrap_or(s)
            .split(" $")
            .next()
            .unwrap_or(s)
            .trim();
        // Drop trailing context / price marketing so Codex/Grok names stay short.
        let mut out = head.to_string();
        for pat in [
            " with ", // "with 1M context"
        ] {
            if let Some(i) = out.to_ascii_lowercase().find(pat) {
                // Only cut when it looks like a context/spec tail
                let tail = out[i..].to_ascii_lowercase();
                if tail.contains("context") || tail.contains("token") {
                    out.truncate(i);
                    break;
                }
            }
        }
        out.trim().to_string()
    }

    let name_clean = strip_noise(name);
    let Some(desc) = description.map(str::trim).filter(|s| !s.is_empty()) else {
        return name_clean;
    };
    let head = strip_noise(desc);
    if head.is_empty() {
        return name_clean;
    }
    let name_l = name_clean.to_ascii_lowercase();
    let head_l = head.to_ascii_lowercase();
    if head_l == name_l || head_l.starts_with(&format!("{name_l} ")) {
        return head;
    }
    if name_l.contains("default") || name_l.contains("recommend") {
        if let Some(inner) = head
            .find("currently ")
            .map(|i| &head[i + "currently ".len()..])
        {
            let ver = inner.trim_end_matches(')').trim();
            if !ver.is_empty() {
                return format!("Default · {ver}");
            }
        }
        return format!("{name_clean} · {head}");
    }
    // Short family name + richer head (Claude opus/sonnet)
    if name_clean.len() <= 16 && head.len() > name_clean.len() {
        return format!("{name_clean} · {head}");
    }
    name_clean
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThinkingEffort {
    pub min: f64,
    pub max: f64,
    pub default: f64,
}

/// One speed tier an agent advertises for the current model (Codex: Fast /
/// Ultrafast). A tier is a boolean config option on the wire; the Composer only
/// ever shows what the agent published for *this* model.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedOption {
    /// Tier id the Composer selects: `fast` / `ultrafast`.
    pub id: String,
    /// Wire config id (`fast-mode`, `ultrafast-mode`) for session/set_config_option.
    pub config_id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilitySnapshot {
    pub modes: Vec<ModeDef>,
    pub models: Vec<ModelDef>,
    pub thinking_effort: Option<ThinkingEffort>,
    /// Discrete effort levels (Claude: default/low/high/max). Prefer over numeric slider.
    pub effort_options: Vec<ModeDef>,
    pub supports_cancel: bool,
    pub current_mode: Option<String>,
    pub current_model: Option<String>,
    pub current_effort: Option<f64>,
    /// String effort id when the agent uses select options.
    pub current_effort_id: Option<String>,
    /// ACP config option ids used by session/set_config_option
    pub model_config_id: Option<String>,
    pub mode_config_id: Option<String>,
    pub effort_config_id: Option<String>,
    /// Speed tiers the agent advertises for the current model (Codex `fast-mode`
    /// / `ultrafast-mode` booleans). Empty = no speed control (every other agent).
    pub speed_options: Vec<SpeedOption>,
    /// The tier currently on (`fast` / `ultrafast`); `None` = standard speed.
    pub current_speed: Option<String>,
    /// The agent's file-permission select (DeepSeek Harness `sandbox`:
    /// 只读 / 可写工作区 / 完全访问).
    ///
    /// Its own knob, never a session mode — DSH labels it `category: "mode"`,
    /// which is a UX hint the protocol says must not be trusted for correctness.
    /// The values are the sandbox levels a *turn's tools* run under, whereas
    /// `modes` is the collaboration state (plan / build).
    pub permission_options: Vec<ModeDef>,
    pub permission_config_id: Option<String>,
    pub current_permission: Option<String>,
    /// The agent's own label for that select ("文件权限"), so the Composer chip
    /// is not hard-coded to one vendor's wording.
    pub permission_label: Option<String>,
    /// Agent accepts `ContentBlock::Image` in session/prompt (from initialize).
    /// Defaults true so vision-capable CLIs work before we re-parse caps.
    pub prompt_image: bool,
    /// What the agent *said* in initialize (`agentCapabilities.promptCapabilities.image`):
    /// `Some(false)` = it takes no images, `None` = it did not say. Unlike
    /// `prompt_image` (which stays permissive so sending is unchanged) this is the raw
    /// report, so the UI can tell "no" from "unknown".
    pub agent_prompt_image: Option<bool>,
    /// Per-model "accepts images" read from the agent's own `availableModels[]` entries
    /// (best effort — ACP has no standard field). Only models whose entry says so appear.
    pub model_images: HashMap<String, bool>,
    /// Per-model context ceiling from the session/new catalog
    /// (`availableModels[]._meta.totalContextTokens`), keyed by model id.
    ///
    /// Grok never sends `usage_update`, so this map is the only ceiling the UI
    /// can show — and it has to follow the model the session is on, because the
    /// catalog mixes 32K, 256K, 500K and 1M windows.
    pub model_context_sizes: HashMap<String, u64>,
    /// Per-model reasoning menus from `availableModels[]._meta.reasoningEfforts`.
    /// Grok 1.x `session/set_config_option` for model does not carry effort, so
    /// a DeepSeek `max` would otherwise stick onto `grok-4.6` (xAI 400).
    /// Internal — the Composer still reads the session-level `effort_options`.
    #[serde(skip)]
    pub model_effort_menus: HashMap<String, Vec<ModeDef>>,
    /// Per-model default effort (`default: true`, else `_meta.reasoningEffort`).
    #[serde(skip)]
    pub model_default_efforts: HashMap<String, String>,
    /// Models whose reasoning-effort *writes* the agent itself rejected.
    ///
    /// Grok ≥1.0.5x answers
    /// `-32602 "the session's current model does not support reasoning effort"`
    /// for GLM-family catalog entries even though `reasoning_efforts` is
    /// declared in `~/.grok/config.toml` (measured 2026-10-16: `zai-glm-5.3` /
    /// `teamo-glm-5.3` deny low/high/max; `teamo-deepseek-v4-flash` accepts).
    /// Latched from the live error so the Composer can drop the Effort control
    /// and `update_session` can answer locally instead of re-asking on every
    /// prompt. Session-local by design: a fresh `session/new` starts clean,
    /// which self-heals the knob after a grok update fixes the gate.
    pub effort_reject_models: Vec<String>,
    /// Codex ACP 2.x encodes effort in the model id (`gpt-5.6-luna[xhigh]`).
    /// When true, effort writes recombine into `model[effort]` for
    /// `session/set_model` instead of Grok's `_meta.reasoningEffort`.
    /// Internal — the Composer still sees a peeled base model + Effort chip.
    #[serde(skip)]
    pub effort_in_model_id: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpEvent {
    pub session_id: String,
    pub kind: String,
    pub method: Option<String>,
    pub data: Value,
    /// Per-session monotonic delivery counter, stamped in `emit_acp_event`.
    /// The UI uses it to detect dropped deliveries (frozen main thread,
    /// suspended webview) and to ask `acp_replay_events` for the gap.
    pub seq: u64,
}

struct AcpProcess {
    /// Outbound JSON-RPC queue. A dedicated writer thread owns the pipe, so a
    /// wedged agent that stops draining its stdin can never block a caller —
    /// `session/cancel` in particular has to get through while a turn is stuck.
    stdin_tx: Mutex<Sender<Value>>,
    child: Mutex<Child>,
    next_id: AtomicU64,
    pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>,
    agent_session_id: Mutex<Option<String>>,
    /// Set when Marionette intentionally stops the process (agent switch / delete).
    /// Suppresses false "process/ended" crash UX on the UI.
    intentional_stop: AtomicBool,
    /// Request ids whose *failure* is an expected answer, not a fault.
    ///
    /// Capability probes live here: a -32601 for `session/set_config_option` is
    /// how a pre-v2 agent says "use the older RPC", and the UI must not render
    /// that as "Agent error: Method not found" when we went on to succeed.
    quiet_ids: Arc<Mutex<HashSet<u64>>>,
    /// Latched once an agent answers -32601 to `session/set_config_option`, so
    /// later changes skip the doomed probe entirely.
    config_option_unsupported: AtomicBool,
    /// JSON-RPC id of the outstanding `session/prompt` (`0` = none).
    ///
    /// Turn busy/idle is bound **only** to this id (Codeg-style). Responses to
    /// `set_config_option` / model / mode / effort / probes must never clear
    /// the UI "Working" state — that was the false "turn complete" bug.
    in_flight_prompt_id: Arc<AtomicU64>,
    /// Prompt already closed locally for the UI, but not yet acknowledged by
    /// the agent. The wire gate stays closed until its JSON-RPC response lands.
    cancelling_prompt_id: Arc<AtomicU64>,
    /// 跨 agent 记忆卡只在该进程的首条 prompt 注入一次（见 memory.rs）。
    memory_card_sent: AtomicBool,
    /// Explicit local file picks may be passed only to an opt-in local adapter.
    local_file_upload: AtomicBool,
    /// Codex engine binding: did `providers/set` actually re-point this
    /// process's openai slot at the engine? false on a session that *has* an
    /// engine binding means the process is running **native** (requests go to
    /// the ChatGPT backend and burn the user's subscription).
    /// `send_prompt`'s gate repairs the bridge or refuses to send.
    codex_bridge_routed: AtomicBool,
    /// Did codex-acp advertise `agentCapabilities.providers` (the precondition
    /// for providers/set)? Without it the bridge can never be repaired, so the
    /// gate fails closed instead of retrying forever.
    codex_providers_available: AtomicBool,
    /// The codex built-in model name reported at session/new. After
    /// providers/set the model catalog goes empty, so the alias repair cannot
    /// rely on live caps; keep the spawn-time name.
    codex_builtin_model: Mutex<Option<String>>,
    /// ACP agent id this process was spawned for (`claude-code`, `codex`, …).
    /// Needed where the elicitation schema alone cannot say what a companion
    /// field means: Claude's `_custom` doubles as a note, OpenCode's does not.
    agent_id: Option<String>,
    /// 每会话 kill-on-close Job Object（2026-11-06 内存压制批）：句柄一关
    /// （terminate/Drop）内核带走整棵进程树——含 codex.exe / MCP 这些
    /// `child.kill()` 够不到的孙进程；Marionette 自己被强杀也一样收摊。
    /// None = 沙箱收编等场景 Assign 失败，降级为旧行为（warn 已记）。
    /// 红线：只许 RAII 持有 / terminate()，禁止手动 CloseHandle。
    #[cfg(target_os = "windows")]
    job: Option<crate::process_util::KillJobGuard>,
    /// 最近几行 stderr（已剥 ANSI）。initialize 在进程秒退时把它们拼进
    /// 失败原因，避免 UI 只看到「stdout closed」、真因留在 dev.log。
    stderr_tail: Arc<Mutex<Vec<String>>>,
    /// Antigravity 专属：本会话的 %TEMP% 重定向目录（agy_acp_server 的
    /// Windows 构建是 PyInstaller onefile，每次启动解压 ~150MB 进系统
    /// 临时目录且杀进程后永不清理）。进程树回收后删除。
    scratch_dir: Option<std::path::PathBuf>,
    /// P0-1 observability: parsed `session/update` counters for this logical
    /// session (stage 2 of the worker pipeline). Relaxed atomics on the read
    /// thread; the summary is emitted once per turn end / stdout EOF.
    observe: Arc<crate::subagent_observe::AcpCounters>,
}

struct PendingPermission {
    process: Arc<AcpProcess>,
    rpc_id: Value,
    options: Value,
}

/// Grok (`_x.ai/ask_user_question`) / future multi-choice prompts parked for UI.
struct PendingQuestion {
    process: Arc<AcpProcess>,
    rpc_id: Value,
    /// Antigravity `ask_question` bridged from `session/request_permission`:
    /// maps each option label to its native optionId so `respond_question` can
    /// answer in the permission shape agy expects. `None` for Grok asks.
    antigravity_options: Option<Vec<(String, String)>>,
}

/// Antigravity native interaction (agy `ask_question`) seen on
/// `session/request_permission` with an `interaction_<hex>` tool call id.
struct AntigravityAsk {
    tool_call_id: String,
    question: String,
    /// (label, option_id) pairs in wire order.
    options: Vec<(String, String)>,
}

/// Codex `elicitation/create` parked for UI (approval → permission card, questions → ask card).
struct PendingElicitation {
    process: Arc<AcpProcess>,
    rpc_id: Value,
    /// `"approval"` | `"questions"`
    kind: String,
    /// Serialized plan for response rebuild (`approval_to_stored` / `questions_to_stored`).
    stored: Value,
}

/// Grok `_x.ai/exit_plan_mode` approval parked until the user picks an action.
/// Wire format confirmed in Codeg against Grok 0.2.111 — see
/// `build_exit_plan_mode_response`.
struct PendingPlanApproval {
    process: Arc<AcpProcess>,
    rpc_id: Value,
}

#[derive(Clone, Default)]
pub struct AcpService {
    sessions: Arc<Mutex<HashMap<String, Arc<AcpProcess>>>>,
    capabilities: Arc<Mutex<HashMap<String, CapabilitySnapshot>>>,
    /// session_id → agent_id：config 更新时按 agent 分流副作用（codex 的
    /// 引擎别名同步）。start_session 记、stop 清；session/new 之前为空。
    session_agents: Arc<Mutex<HashMap<String, String>>>,
    /// UI-gated `session/request_permission` waiters, keyed by request_id.
    permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
    permission_seq: Arc<AtomicU64>,
    /// UI-gated ask-user-question waiters, keyed by request_id.
    questions: Arc<Mutex<HashMap<String, PendingQuestion>>>,
    question_seq: Arc<AtomicU64>,
    /// UI-gated Grok exit-plan-mode approvals, keyed by request_id.
    plan_approvals: Arc<Mutex<HashMap<String, PendingPlanApproval>>>,
    plan_approval_seq: Arc<AtomicU64>,
    /// Codex form elicitation waiters, keyed by request_id (shared UI cards).
    elicitations: Arc<Mutex<HashMap<String, PendingElicitation>>>,
    elicitation_seq: Arc<AtomicU64>,
    /// ACP client `terminal/*` host (shared across sessions).
    terminals: Arc<crate::terminal_runtime::TerminalRuntime>,
}

impl AcpService {
    pub fn new() -> Self {
        let service = Self::default();
        // Request ids embed a per-service counter (`<session>:ask:<seq>`), and
        // the UI keys Ask/Plan cards in the transcript by that id. A counter
        // that starts at 0 in every process re-issues ids the *previous*
        // process already persisted: the new card merges into the old row far
        // up the history while the composer stays hidden for the live prompt,
        // so the question is answerable nowhere on screen. Seeding from the
        // clock keeps the numbering increasing across restarts.
        let base = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or(0);
        for seq in [
            &service.permission_seq,
            &service.question_seq,
            &service.plan_approval_seq,
            &service.elicitation_seq,
        ] {
            seq.store(base, Ordering::Relaxed);
        }
        service
    }

    pub fn start(
        &self,
        app: AppHandle,
        session_id: String,
        command: String,
        args: Vec<String>,
        cwd: String,
        // Which agent this dialog is bound to — decides what gets lent to it.
        agent_id: Option<String>,
    ) -> Result<CapabilitySnapshot, String> {
        // Agents are third-party programs; hand them the plain spelling of the
        // project path. The verbatim (`\\?\`) form that `fs::canonicalize` gives
        // the storage layer makes several of them mis-parse the drive root
        // (`\\?\D:\x` → `D:`) and fail before the first turn. Every path below —
        // process cwd, session/new, terminal fallback, folder trust — derives
        // from this one value, so normalize once here.
        let requested_cwd = cwd;
        let cwd = crate::app_paths::plain_path(&requested_cwd);
        if cwd != requested_cwd {
            // The caller logs what it asked for; this is what the agent gets.
            crate::debug_log::append(
                "acp",
                "info",
                &session_id,
                "normalized the project path for the agent",
                Some(&format!("{requested_cwd} -> {cwd}")),
            );
        }
        if !std::path::Path::new(&cwd).is_dir() {
            return Err(format!("ACP cwd is not a directory: {cwd}"));
        }

        {
            let sessions = self
                .sessions
                .lock()
                .map_err(|_| "ACP session lock poisoned".to_string())?;
            if let Some(caps) = self.alive_session_caps(&sessions, &session_id) {
                return Ok(caps);
            }
        }
        // Dead process, missing caps, or partial warm — kill and restart
        let _ = self.stop(&session_id);

        // Fallback cwd when agent omits `cwd` on `terminal/create`.
        self.terminals
            .set_session_cwd(&session_id, PathBuf::from(&cwd));

        // Prefer global ACP bins over `npx -y …` (npx cold start can hang UI for minutes).
        // Resolve by stable id so restored sessions also stop using old repo paths.
        // Antigravity: prefer Marionette's installed tree over a PATH copy —
        // the installer verified the required sibling; a hand-dropped PATH
        // entry may be a "fake success" single-file extract.
        let (command, args) = if agent_id.as_deref() == Some(crate::antigravity_support::AGENT_ID) {
            match crate::antigravity_support::installed_entry() {
                Some(entry) => (entry.to_string_lossy().to_string(), args),
                None => (command, args),
            }
        } else {
            (command, args)
        };
        let (command, args) =
            if let Some(site) = agent_id.as_deref().and_then(crate::web_chat_bridge::site) {
                let bridge = crate::web_chat_bridge::ensure_extracted()?;
                (
                    "node".to_string(),
                    vec![bridge.to_string_lossy().into_owned(), site.into()],
                )
            } else {
                (command, args)
            };
        let (command, mut args) = crate::process_util::prefer_fast_acp_launch(&command, &args);
        // Grok: project-scoped MCP is gated by folder trust. Marionette opens
        // the project on the user's behalf — grant trust for this cwd and make
        // sure `--trust` is on the argv even if an older agent row lacked it.
        if command_looks_like_grok(&command) {
            crate::context_inventory::ensure_grok_folder_trust(std::path::Path::new(&cwd));
            args = with_grok_trust_flag(args);
            crate::debug_log::append(
                "context",
                "info",
                &session_id,
                "grok folder trust ensured for project MCP",
                Some(&cwd),
            );
            // Coding Plan 钥匙打到 ~/.grok 里 zhipu-* 表的按量 /api/paas/v4
            // 会 1113「余额不足」；ZCode 走的是 coding 端点所以看起来「有额度」。
            match crate::model_bridge::rewrite_grok_zhipu_coding_plan_bases() {
                Ok(true) => crate::debug_log::append(
                    "bridge",
                    "info",
                    &session_id,
                    "rewrote grok zhipu tables from pay-as-you-go to Coding Plan endpoint",
                    None,
                ),
                Ok(false) => {}
                Err(error) => crate::debug_log::append(
                    "bridge",
                    "warn",
                    &session_id,
                    "grok zhipu Coding Plan endpoint rewrite failed",
                    Some(&error),
                ),
            }
        }

        emit_acp_event(
            &app,
            AcpEvent {
                session_id: session_id.clone(),
                kind: "system".to_string(),
                method: Some("session/starting".to_string()),
                data: json!({
                    "phase": "spawn",
                    "command": command,
                    "args": args,
                    "hint": if command.eq_ignore_ascii_case("npx") {
                        "First launch via npx can take 1–3 minutes while packages download."
                    } else {
                        "Starting agent process…"
                    }
                }),
                seq: 0,
            },
        );

        // Windows npm shims (`opencode` without .exe) fail with "program not found"
        // under CreateProcess. Resolve to a real executable (or cmd.exe /C .cmd).
        let resolved = crate::process_util::resolve_spawn_command(&command).map_err(|error| {
            format!(
                "Start ACP agent failed: {error}. \
                 Tip: install the adapter globally once: npm i -g @agentclientprotocol/codex-acp \
                 (or @agentclientprotocol/claude-agent-acp) so Marionette can skip slow npx."
            )
        })?;
        let mut child_command = Command::new(&resolved.program);
        resolved.apply_to(&mut child_command);
        child_command
            .args(&args)
            .current_dir(&cwd)
            // Stable across ACP process restarts; bridges can bind external
            // conversations to the Marionette dialog rather than the process.
            .env("MARIONETTE_SESSION_ID", &session_id)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Ensure npm global bin stays on PATH for nested tools
        #[cfg(target_os = "windows")]
        {
            if let Some(appdata) = std::env::var_os("APPDATA") {
                let npm_bin = std::path::PathBuf::from(appdata).join("npm");
                if npm_bin.is_dir() {
                    let mut path = std::env::var_os("PATH").unwrap_or_default();
                    let npm_str = npm_bin.to_string_lossy();
                    if !path
                        .to_string_lossy()
                        .to_ascii_lowercase()
                        .contains(&npm_str.to_ascii_lowercase())
                    {
                        let mut new_path = npm_bin.into_os_string();
                        new_path.push(";");
                        new_path.push(&path);
                        path = new_path;
                    }
                    child_command.env("PATH", path);
                }
            }
        }
        // Folders the user granted outside the project. opencode gates these
        // behind its `external_directory` permission and reads the grant from
        // this env var — the only lever that works for a *subagent*, whose
        // permission prompt never reaches us (ACP `additionalDirectories` is
        // accepted but does not widen the scope; measured both ways).
        if agent_id.as_deref() == Some("opencode") {
            // OpenCode drops auth entries without `type: "api"`. Heal legacy
            // Marionette key-only writes before the process reads auth.json.
            match crate::provider_usage::repair_opencode_auth_file() {
                Ok(true) => {
                    crate::debug_log::append(
                        "acp",
                        "info",
                        &session_id,
                        "repaired OpenCode auth.json (injected type: api)",
                        None,
                    );
                }
                Ok(false) => {}
                Err(err) => {
                    crate::debug_log::append(
                        "acp",
                        "warn",
                        &session_id,
                        "OpenCode auth.json repair failed",
                        Some(&err),
                    );
                }
            }
            let existing = std::env::var("OPENCODE_PERMISSION").ok();
            if let Some(value) = crate::context_inventory::opencode_permission_env(
                std::path::Path::new(&cwd),
                existing.as_deref(),
            ) {
                crate::debug_log::append(
                    "context",
                    "info",
                    &session_id,
                    "OPENCODE_PERMISSION set for granted folders",
                    Some(&value),
                );
                child_command.env("OPENCODE_PERMISSION", value);
            }
        }
        // Registry launch_env (e.g. Pi embedded context) — does not override OpenCode/Grok specials.
        let mut codex_cli_path: Option<String> = None;
        if let Some(id) = agent_id.as_deref() {
            for (k, v) in crate::agent_registry::launch_env_for(id) {
                child_command.env(*k, *v);
            }
            // DeepSeek Harness (`dsh-acp`): compose the ambient `@deepseek-ai/dsh`
            // engine instead of the adapter's bundled runtime. The bundled path
            // unpacks a tar with symlinks into %LOCALAPPDATA%\dsh-acp and dies
            // with EPERM on Windows without Developer Mode (probed 2026-10-19,
            // dsh-acp 0.4.39); the ambient engine also loads $DSH_HOME profiles
            // and plugins natively, which retired the old settings.yaml bridge.
            if matches!(id, "deepseek" | "deepseek-acp")
                && std::env::var_os("DSH_ACP_HOST")
                    .or_else(|| std::env::var_os("DSH_PATH"))
                    .is_none()
            {
                match dsh_runtime_dir() {
                    Some(dir) => {
                        child_command.env("DSH_ACP_HOST", &dir);
                        crate::debug_log::append(
                            "acp",
                            "info",
                            &session_id,
                            "dsh-acp uses the ambient engine install",
                            Some(&dir.display().to_string()),
                        );
                    }
                    None => crate::debug_log::append(
                        "acp",
                        "warn",
                        &session_id,
                        "ambient @deepseek-ai/dsh not found; dsh-acp falls back to its bundled runtime",
                        None,
                    ),
                }
                // One session store for everyone: dsh web, Marionette's importer
                // (parsers/deepseek.rs) and the adapter. The adapter's standalone
                // default (~/.dsh-acp/sessions) would fork the history.
                if let Some(root) = dsh_home().map(|home| home.join("sessions")) {
                    child_command.env("DSH_SESSION_ROOT", root);
                }
            }
            // DeepSeek Harness reads DEEPSEEK_API_KEY (or ~/.dsh/.credentials.yaml).
            // If the process env is empty, reuse a key already in OpenCode auth.json.
            if matches!(id, "deepseek" | "deepseek-acp")
                && std::env::var("DEEPSEEK_API_KEY")
                    .map(|v| v.trim().is_empty())
                    .unwrap_or(true)
            {
                if let Some(key) = crate::provider_usage::peek_provider_key("deepseek") {
                    child_command.env("DEEPSEEK_API_KEY", key);
                    crate::debug_log::append(
                        "acp",
                        "info",
                        &session_id,
                        "DEEPSEEK_API_KEY taken from OpenCode auth.json",
                        None,
                    );
                }
            }
            // Pin the bridge's own runtime to node: zcode-acp-server
            // self-migrates to Bun when it finds Bun >= 1.4 on the machine
            // (codeg `docs/agents/zcode.md`, research-codeg.md §三.1) — a
            // runtime we never probed. ZCODE_NODE only covers the .cjs
            // backend, not the adapter itself. A user-set value always wins.
            if matches!(id, "zcode" | "zcode-acp")
                && std::env::var_os("ZCODE_ACP_RUNTIME").is_none()
            {
                child_command.env("ZCODE_ACP_RUNTIME", "node");
            }
            // ZCode (`zcode-acp-server`): the bridge spawns `zcode app-server`
            // itself and resolves the runtime ZCODE_BIN → `zcode` on PATH →
            // %LOCALAPPDATA%\Programs\ZCode. Desktop installs in custom dirs
            // (D:\Program Files\ZCode) are invisible to all three, so hand it
            // the zcode.cjs we discovered. A user-set ZCODE_BIN or a PATH
            // zcode always wins — never override a deliberate choice.
            if matches!(id, "zcode" | "zcode-acp")
                && std::env::var_os("ZCODE_BIN").is_none()
                && crate::process_util::resolve_spawn_command("zcode").is_err()
            {
                match zcode_bin_path() {
                    Some(cjs) => {
                        child_command.env("ZCODE_BIN", &cjs);
                        // A .cjs ZCODE_BIN is launched by prefixing a
                        // sqlite-capable node, but the bridge's own candidate
                        // chain (ZCODE_NODE → unix paths → `which node` → Zed
                        // bundle) comes up empty under a Windows GUI PATH and
                        // it falls back to exec'ing the .cjs → spawn EFTYPE
                        // (probed 2026-10-23). Hand it the very node this
                        // adapter is running on.
                        let program = resolved.program.clone();
                        let is_node = Path::new(&program)
                            .file_name()
                            .map(|name| {
                                name.to_string_lossy()
                                    .to_ascii_lowercase()
                                    .starts_with("node")
                            })
                            .unwrap_or(false);
                        if std::env::var_os("ZCODE_NODE").is_none() && is_node {
                            child_command.env("ZCODE_NODE", &program);
                        }
                        crate::debug_log::append(
                            "acp",
                            "info",
                            &session_id,
                            "zcode-acp-server pointed at the desktop CLI via ZCODE_BIN",
                            Some(&cjs.display().to_string()),
                        );
                    }
                    None => crate::debug_log::append(
                        "acp",
                        "warn",
                        &session_id,
                        "ZCode runtime not found (no zcode on PATH, no desktop install); \
                         the bridge will try its own fallbacks",
                        None,
                    ),
                }
            }
            // Codex: `codex-acp` drives its own bundled `@openai/codex` unless
            // CODEX_PATH says otherwise, and that bundle is pinned below the
            // version ChatGPT needs to list gpt-6.3-astra (see
            // CODEX_ACP_MIN_CLIENT). Point it at a new-enough ambient CLI so the
            // session's own model menu picks up the newer models; an older one
            // stays ignored so the menu never shrinks.
            if matches!(id, "codex" | "codex-acp") {
                match codex_cli_for_acp() {
                    Some((path, version)) => {
                        codex_cli_path = Some(path.clone());
                        child_command.env("CODEX_PATH", &path);
                        crate::debug_log::append(
                            "acp",
                            "info",
                            &session_id,
                            "Codex session runs the ambient CLI (model menu follows it)",
                            Some(&format!("{path} {version}")),
                        );
                    }
                    None => crate::debug_log::append(
                        "acp",
                        "info",
                        &session_id,
                        "Codex session uses the adapter's bundled CLI \
                         (ambient codex missing, older, or CODEX_PATH already set)",
                        None,
                    ),
                }
            }
            // ── DSH 原生跨用（2026-10-22 改版，docs/research/research-dsh-cross-use.md §8.7）：
            //    与 opencode 的 OPENCODE_CONFIG_CONTENT 同款姿势——不看绑定，
            //    引擎在跑就把 provider「marionette」（openai-completions → 引擎
            //    /v1）写进一个**本次进程专用**的 bundle（~/.marionette/dsh-acp-bundle），
            //    用 `dsh-acp --bundle <dir>` 注入；不再碰 ~/.dsh/cordis.patch.yml。
            //    原因：home patch 的条目 config 是整条替换，会盖掉用户在 dsh Web
            //    里配的 pi-ai provider，并让 Web 的保存校验拒绝落盘。bundle 层只
            //    作用于这次 dsh-acp，Web 的 llm-pi-ai 保持可编辑。
            //    模型经 dsh-acp 原生目录广告（id 形如 marionette::provider/model，
            //    首个 :: 切分，斜杠安全——实测），前端把该 id 钉成原生偏好。引擎
            //    停用则删 bundle（不留连不上的死条目）；过渡态不动文件。
            if matches!(id, "deepseek" | "deepseek-acp") {
                crate::engine::wake_if_installed();
                match crate::dsh_bridge::refresh_marionette_route() {
                    Ok(Some(bundle)) => {
                        child_command
                            .arg("--bundle")
                            .arg(&bundle)
                            .env(crate::dsh_bridge::MARIONETTE_TOKEN_ENV, &crate::engine::gateway_token());
                        crate::debug_log::append(
                            "bridge",
                            "info",
                            &session_id,
                            "dsh session bridged via --bundle llm-pi-ai route",
                            Some(&format!(
                                "provider=marionette bundle={}",
                                bundle.display()
                            )),
                        );
                    }
                    Ok(None) => crate::debug_log::append(
                        "bridge",
                        "info",
                        &session_id,
                        "dsh marionette route skipped (engine starting or catalog empty); session runs without marionette models",
                        None,
                    ),
                    Err(error) => crate::debug_log::append(
                        "bridge",
                        "warn",
                        &session_id,
                        "dsh marionette route refresh failed; bridge skipped",
                        Some(&error),
                    ),
                }
            }
            // ── pi 原生跨用（2026-10-20）：与 dsh 同款姿势——引擎在跑就把
            //    provider「marionette」（openai-completions → 引擎 /v1）合并进
            //    ~/.pi/agent/models.json（pi 官方兼容端点机制；apiKey 用
            //    $MARIONETTE_API_KEY env 插值，凭据不落盘），spawn 注入
            //    同名 env。模型经 pi-acp 原生目录广告，id 形如
            //    marionette/<engineId>（首个 / 切分，与 grok/opencode 前缀同形）。
            //    引擎停用则移除托管段（菜单不留死条目）；过渡态不动文件。
            if matches!(id, "pi" | "pi-acp") {
                crate::engine::wake_if_installed();
                match crate::model_bridge::refresh_pi_marionette_route() {
                    Ok(true) => {
                        if let Some(agent_dir) = crate::model_bridge::pi_agent_dir() {
                            child_command.env("PI_CODING_AGENT_DIR", &agent_dir);
                        }
                        child_command
                            .env(crate::dsh_bridge::MARIONETTE_TOKEN_ENV, &crate::engine::gateway_token());
                        crate::debug_log::append(
                            "bridge",
                            "info",
                            &session_id,
                            "pi session bridged via models.json provider",
                            Some("provider=marionette"),
                        );
                    }
                    Ok(false) => crate::debug_log::append(
                        "bridge",
                        "info",
                        &session_id,
                        "pi marionette route skipped (engine starting or catalog empty); session runs without marionette models",
                        None,
                    ),
                    Err(error) => crate::debug_log::append(
                        "bridge",
                        "warn",
                        &session_id,
                        "pi marionette route refresh failed; bridge skipped",
                        Some(&error),
                    ),
                }
            }
            // ── zcode 原生跨用（2026-10-23）：与 dsh/pi 同款姿势——引擎在跑就
            //    把 provider「marionette」（openai-chat-completions → 引擎
            //    /v1，apiKey 用引擎常量令牌直接写文件）合并进
            //    ~/.zcode/v2/provider_config.json（个人 provider 层；追加到
            //    providerOrder 尾部，不动用户的默认模型）。模型经 zcode 原生
            //    目录广告，id 形如 marionette\<engineId>（适配器 configOptions
            //    的 provider\model 拼法）。引擎停用则移除托管段。
            if matches!(id, "zcode" | "zcode-acp") {
                crate::engine::wake_if_installed();
                match crate::model_bridge::refresh_zcode_marionette_route() {
                    Ok(true) => {
                        crate::debug_log::append(
                            "bridge",
                            "info",
                            &session_id,
                            "zcode session bridged via provider_config.json",
                            Some("provider=marionette"),
                        );
                    }
                    Ok(false) => crate::debug_log::append(
                        "bridge",
                        "info",
                        &session_id,
                        "zcode marionette route skipped (engine starting or catalog empty); session runs without marionette models",
                        None,
                    ),
                    Err(error) => crate::debug_log::append(
                        "bridge",
                        "warn",
                        &session_id,
                        "zcode marionette route refresh failed; bridge skipped",
                        Some(&error),
                    ),
                }
                // ── zcode stdio MCP 桥（2026-10-25）：session/new 只收 url 型
                //    MCP，stdio 借贷改写进 zcode 自己的
                //    ~/.zcode/cli/config.json（后端原生加载，见
                //    zcode_mcp_bridge.rs）。每次 zcode spawn 前幂等同步一次：
                //    勾选/取消即时生效，外部改动也自愈。
                let project_roots = app
                    .state::<crate::AppState>()
                    .storage
                    .lock()
                    .ok()
                    .and_then(|storage| storage.list_projects().ok())
                    .map(|projects| {
                        projects
                            .iter()
                            .map(|project| PathBuf::from(&project.root_path))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                match crate::zcode_mcp_bridge::sync(&project_roots) {
                    // skipped（同名冲突）此前被整个丢弃——勾了借贷工具却不出
                    // 现时无从归因（2026-11-13 全量审计批）。
                    Ok(report) if !report.skipped.is_empty() => {
                        crate::debug_log::append(
                            "bridge",
                            "info",
                            &session_id,
                            "zcode stdio mcp bridge skipped same-name servers",
                            Some(&report.skipped.join(", ")),
                        );
                    }
                    Ok(_) => {}
                    Err(error) => {
                        crate::debug_log::append(
                            "bridge",
                            "warn",
                            &session_id,
                            "zcode stdio mcp bridge sync failed",
                            Some(&error),
                        );
                    }
                }
            }
        }
        // ── opencode 原生跨用（2026-10-17 定稿）：不经绑定——引擎在跑就把
        //    整个引擎目录作为 provider「marionette」写进子进程的
        //    OPENCODE_CONFIG_CONTENT（内联配置、合并语义、仅本进程可见），
        //    模型直接出现在 opencode 自己的模型菜单里。引擎睡着就不注入
        //    （唤醒后的下一次 spawn 自然带上）；顺手踢一脚幂等唤醒。
        if crate::model_bridge::classify_agent(agent_id.as_deref().unwrap_or(""))
            == crate::model_bridge::BridgeAgent::Opencode
        {
            crate::engine::wake_if_installed();
            if let Some(content) = crate::model_bridge::opencode_engine_config(
                std::env::var("OPENCODE_CONFIG_CONTENT").ok().as_deref(),
            ) {
                child_command.env("OPENCODE_CONFIG_CONTENT", &content);
                crate::debug_log::append(
                    "bridge",
                    "info",
                    &session_id,
                    "opencode session bridged via OPENCODE_CONFIG_CONTENT",
                    Some("provider=marionette"),
                );
            } else {
                // 引擎睡眠/目录空：静默不注入会让「模型菜单里 marionette 组消失」
                // 无从归因（2026-11-13 全量审计批）。
                crate::debug_log::append(
                    "bridge",
                    "info",
                    &session_id,
                    "opencode marionette injection skipped (engine starting or catalog empty); session runs without marionette models",
                    None,
                );
            }
        }
        // codex-acp 只从 spawn env 的 CODEX_CONFIG 读一次 session config。
        // Codex 会把引擎路由组仍当内建模型算窗口（1M DeepSeek 被按 258400
        // 触发压缩，2026-11-15 实锤）；引擎绑定时用目录真值覆盖，且保留用户
        // 原有 JSON 字段。离线目录也走缓存，避免懒启动窗口丢掉窗口声明。
        if crate::model_bridge::classify_agent(agent_id.as_deref().unwrap_or(""))
            == crate::model_bridge::BridgeAgent::Codex
        {
            if let Some(selection) = crate::model_bridge::binding_for(&session_id) {
                if selection.entry_id == crate::engine::ENGINE_ENTRY_ID {
                    crate::engine::wake_if_installed();
                    let (rows, offline) = crate::engine::catalog_direct_or_cached_entries();
                    if let Some(capability) = crate::model_bridge::codex_engine_model_row(
                        agent_id.as_deref().unwrap_or(""),
                        &selection,
                        &rows,
                    ) {
                        let existing = std::env::var("CODEX_CONFIG").ok();
                        let mode = if codex_user_config_has_model_catalog(
                            existing.as_deref(),
                            &cwd,
                        ) {
                            crate::model_bridge::merge_codex_context_window(
                                existing.as_deref(),
                                capability.context_window,
                            )
                            .map(|config| (config, "user_catalog", String::new()))
                        } else {
                            match prepare_codex_model_catalog_file(
                                &resolved,
                                &cwd,
                                codex_cli_path.as_deref(),
                                &capability,
                            ) {
                                Ok(path) => {
                                    let detail = format!(
                                        "model_catalog_json={}",
                                        path.display()
                                    );
                                    crate::model_bridge::merge_codex_model_catalog_config(
                                        existing.as_deref(),
                                        capability.context_window,
                                        &path,
                                    )
                                    .map(|config| (config, "generated_catalog", detail))
                                }
                                Err(error) => {
                                    crate::debug_log::append(
                                        "bridge",
                                        "warn",
                                        &session_id,
                                        "codex model catalog generation failed; falling back to model_context_window",
                                        Some(&error),
                                    );
                                    crate::model_bridge::merge_codex_context_window(
                                        existing.as_deref(),
                                        capability.context_window,
                                    )
                                    .map(|config| {
                                        (config, "context_window_fallback", error)
                                    })
                                }
                            }
                        };
                        match mode {
                            Ok((config, mode, detail)) => {
                                child_command.env("CODEX_CONFIG", &config);
                                crate::debug_log::append(
                                    "bridge",
                                    "info",
                                    &session_id,
                                    "codex model metadata injected via CODEX_CONFIG",
                                    Some(&format!(
                                        "model={} context_window={} images={} mode={} catalog={} {}",
                                        selection.model_id,
                                        capability.context_window,
                                        capability.images,
                                        mode,
                                        if offline { "offline" } else { "live" },
                                        detail
                                    )),
                                );
                            }
                            Err(error) => crate::debug_log::append(
                                "bridge",
                                "warn",
                                &session_id,
                                "codex context window injection skipped; existing CODEX_CONFIG left unchanged",
                                Some(&error),
                            ),
                        }
                    } else {
                        crate::debug_log::append(
                            "bridge",
                            "info",
                            &session_id,
                            "codex model metadata injection skipped (bound model has no positive window in live/offline catalog)",
                            Some(&format!(
                                "model={} catalog={}",
                                selection.model_id,
                                if offline { "offline" } else { "live" }
                            )),
                        );
                    }
                }
            }
        }
        // ── Cross-agent model bridge (docs/cross-agent-bridge.md §4.4): a
        //    binding exists only after the user picked a cross-use model for
        //    this dialog; nothing is lent otherwise. The key goes straight into
        //    the child's env / the env reference inside an owned grok table —
        //    never into logs, never into plaintext agent config. Key source is
        //    unified: key-plan = DPAPI store, reference (opencode auth.json) =
        //    read live from the original file at spawn time.
        if let Some(selection) = crate::model_bridge::binding_for(&session_id) {
            // 引擎绑定 + 引擎睡着（崩溃后的窗口）：先唤醒再算注入。dsh/pi/
            // zcode/opencode 的 spawn 分支各有同款 wake，claude/grok 这条
            // 通用注入链没有——引擎不在时 Err「绑定已失效」只落 dev.log，
            // 会话静默降级 native = 悄悄烧自家订阅（2026-11-12 codex 事故
            // 同族，2026-11-13 全量审计批补）。
            if selection.entry_id == crate::engine::ENGINE_ENTRY_ID {
                crate::engine::wake_if_installed();
            }
            let key = crate::model_bridge::peek_spawn_key(&selection.entry_id)
                .filter(|key| !key.is_empty());
            match (
                crate::model_bridge::injection_for_agent(
                    agent_id.as_deref().unwrap_or(""),
                    &selection.entry_id,
                    &selection.model_id,
                ),
                key,
            ) {
                (Ok(Some(injection)), Some(key)) => match injection {
                    crate::model_bridge::SpawnInjection::ClaudeEnv { base_url, model } => {
                        // §4.8: bridged claude sessions never send set_model —
                        // the env pins the model instead.
                        child_command
                            .env("ANTHROPIC_BASE_URL", &base_url)
                            .env("ANTHROPIC_AUTH_TOKEN", &key)
                            .env("ANTHROPIC_MODEL", &model)
                            // 后台小模型调用（标题生成等）默认打 claude 内置
                            // 的 haiku id——base_url 已指向引擎/规整器时那是
                            // 目录外 id，引擎回 404 unknown model，功能静默
                            // 失效（2026-11-13 全量审计批）。把小模型也钉到
                            // 桥模型：多花一点主模型调用，换功能可用。两个
                            // 历史变量名都设（新版认 DEFAULT_HAIKU，旧版认
                            // SMALL_FAST，未认的忽略未知 env，无害）。本机未
                            // 装 claude，live 未实测——升级 claude 后留意。
                            .env("ANTHROPIC_DEFAULT_HAIKU_MODEL", &model)
                            .env("ANTHROPIC_SMALL_FAST_MODEL", &model);
                        crate::debug_log::append(
                            "bridge",
                            "info",
                            &session_id,
                            "claude session bridged via env",
                            Some(&format!("model={model} base={base_url}")),
                        );
                    }
                    crate::model_bridge::SpawnInjection::GrokTable { model_id, preset_id } => {
                        // Owned `[model."marionette/<id>"]` table + `$MARIONETTE_
                        // PROVIDER_KEY` expansion (S3-verified). §4.8: grok is
                        // the opposite of claude — the frontend must send
                        // set_model to pick `marionette/<model>`.
                        match crate::model_bridge::ensure_grok_model_table(&model_id, &preset_id) {
                            Ok(_) => {
                                child_command
                                    .env(crate::model_bridge::GROK_KEY_ENV, &key);
                                crate::debug_log::append(
                                    "bridge",
                                    "info",
                                    &session_id,
                                    "grok session bridged via owned table + env",
                                    Some(&format!(
                                        "model=marionette/{model_id} preset={preset_id}"
                                    )),
                                );
                            }
                            Err(error) => crate::debug_log::append(
                                "bridge",
                                "warn",
                                &session_id,
                                "grok owned model table write failed; bridge skipped",
                                Some(&error),
                            ),
                        }
                    }
                },
                (Ok(Some(_)), None) => crate::debug_log::append(
                    "bridge",
                    "warn",
                    &session_id,
                    "bridge key unavailable (deleted, undecryptable, or reference source gone); injection skipped",
                    None,
                ),
                // Agent without an M1 injection channel (dsh, …) — nothing to do.
                (Ok(None), _) => {}
                // Stale binding (credential deleted / preset gone): degrade to a
                // plain session rather than blocking the start — leftover
                // bindings are documented as harmless residue.
                (Err(error), _) => crate::debug_log::append(
                    "bridge",
                    "warn",
                    &session_id,
                    "stale model bridge binding ignored",
                    Some(&error),
                ),
            }
        }
        // Google Antigravity (agy_acp_server) host-side setup — M0 verified
        // 2026-11-19 (docs/research/research-antigravity.md):
        // ① session/new dies with -32000 unless settings.json carries an
        //   auth.type → sync the free-tier default before spawn (fail-closed
        //   on unparseable files, never blocks the launch);
        // ② the Windows build unpacks ~150 MB into %TEMP% per launch and
        //   never cleans up after a kill-tree → redirect TMP/TEMP/TMPDIR into
        //   a per-session scratch dir (this agent ONLY — lending TMP to MSYS2
        //   shells hijacks the user's Git Bash /tmp, codeg #1025).
        let mut antigravity_scratch: Option<std::path::PathBuf> = None;
        if agent_id.as_deref() == Some(crate::antigravity_support::AGENT_ID) {
            // 跨用引擎绑定 → 走 Antigravity 官方 gateway auth：本地 Gemini
            // 协议面把请求转给引擎。没有绑定 → 回原生 Google 登录。
            let gateway_selection = crate::model_bridge::binding_for(&session_id)
                .filter(|selection| selection.entry_id == crate::engine::ENGINE_ENTRY_ID);
            let gateway_base = if gateway_selection.is_some() {
                match crate::antigravity_bridge::ensure_serving() {
                    Ok(base) => Some(base),
                    Err(error) => {
                        crate::debug_log::append(
                            "bridge",
                            "warn",
                            &session_id,
                            "antigravity gateway bridge unavailable; falling back to native sign-in",
                            Some(&error),
                        );
                        None
                    }
                }
            } else {
                None
            };
            let auth_type = if gateway_base.is_some() {
                "gateway"
            } else {
                "oauth-personal"
            };
            match crate::antigravity_support::ensure_settings_auth_type_value(auth_type) {
                crate::antigravity_support::SettingsSync::WriteFailed(ref error) => {
                    crate::debug_log::append(
                        "acp",
                        "warn",
                        &session_id,
                        "antigravity settings sync failed — server will surface auth error",
                        Some(error),
                    );
                }
                report => {
                    crate::debug_log::append(
                        "acp",
                        "info",
                        &session_id,
                        "antigravity settings sync",
                        Some(match report {
                            crate::antigravity_support::SettingsSync::Written => {
                                "auth.type written to settings.json"
                            }
                            crate::antigravity_support::SettingsSync::AlreadyCurrent => {
                                "settings.json auth.type already current"
                            }
                            _ => "settings.json not strict JSON — left alone",
                        }),
                    );
                }
            }
            if let Some(base) = gateway_base {
                child_command
                    .env("AGY_LLM_GATEWAY_URL", &base)
                    .env("AGY_LLM_GATEWAY_API_KEY", &crate::engine::gateway_token())
                    .env("AGY_LLM_GATEWAY_WIRE_PROTOCOL", "genai");
                if let Some(selection) = gateway_selection.as_ref() {
                    // Antigravity refuses a gateway catalog above 32 models. A
                    // full engine catalog currently has hundreds, so advertise
                    // only the selected worker model. Its internal titling path
                    // also requires at least one Flash-family model.
                    let (catalog, _) = crate::engine::catalog_direct_or_cached();
                    child_command.env(
                        "AGY_LLM_GATEWAY_MODELS",
                        crate::antigravity_support::gateway_model_allowlist(
                            &selection.model_id,
                            &catalog,
                        ),
                    );
                }
                crate::debug_log::append(
                    "bridge",
                    "info",
                    &session_id,
                    "antigravity session bridged via gateway auth",
                    Some(&base),
                );
            }
            if let Some(scratch) = crate::antigravity_support::create_scratch(&session_id) {
                let value = scratch.to_string_lossy().to_string();
                child_command.env("TMP", &value);
                child_command.env("TEMP", &value);
                child_command.env("TMPDIR", &value);
                antigravity_scratch = Some(scratch);
            }
        }
        // Route agent traffic through the user-configured proxy when enabled.
        // The proxy client (Clash, v2ray, ...) decides rule-vs-global routing;
        // we only hand it the exit address. Loopback stays direct so local MCP
        // servers spawned by the agent never round-trip through the proxy.
        if let Some((proxy_url, no_proxy)) = crate::proxy::proxy_env() {
            child_command
                .env("HTTPS_PROXY", &proxy_url)
                .env("HTTP_PROXY", &proxy_url)
                .env("NO_PROXY", &no_proxy)
                .env("no_proxy", &no_proxy);
            crate::debug_log::append(
                "acp",
                "info",
                &session_id,
                "proxy env injected",
                Some(&proxy_url),
            );
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            child_command.creation_flags(CREATE_NO_WINDOW);
        }
        // Take the sessions lock only for the final dedup + spawn + insert.
        // Everything above (PATH scans, engine wake, bridge file surgery,
        // DPAPI key reads, proxy config) can take seconds and must not queue
        // other sessions' start/stop/cancel behind it. Re-check under the
        // lock: a concurrent start may have landed a live process for this
        // session while this one was preparing env.
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "ACP session lock poisoned".to_string())?;
        if let Some(caps) = self.alive_session_caps(&sessions, &session_id) {
            return Ok(caps);
        }
        let mut child = child_command.spawn().map_err(|error| {
            format!(
                "Start ACP agent failed: {error} (resolved `{}` → `{}`)",
                command, resolved.resolved_path
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "ACP agent stdin is unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "ACP agent stdout is unavailable".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "ACP agent stderr is unavailable".to_string())?;
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let in_flight_prompt_id = Arc::new(AtomicU64::new(0));
        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        // Assign inside the lock is fine: a microsecond-level kernel call, no
        // waiting on the child (「锁内不等子进程」红线针对的是 git/管道那种
        // 秒级阻塞)。失败（沙箱收编）= None，stop()/EOF 退回旧行为。
        #[cfg(target_os = "windows")]
        let job = crate::process_util::KillJobGuard::create(&child, &session_id);
        let stdin_tx = {
            // A failed write happens after its caller already got `Ok`, so the
            // only way it reaches anyone is from in here.
            let fail_app = app.clone();
            let fail_session = session_id.clone();
            let fail_pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>> =
                Arc::clone(&pending);
            let fail_inflight = Arc::clone(&in_flight_prompt_id);
            spawn_stdin_writer(stdin, session_id.clone(), move |error| {
                if let Ok(mut waiters) = fail_pending.lock() {
                    for (_, sender) in waiters.drain() {
                        let _ = sender.send(Err(format!("ACP agent stdin closed: {error}")));
                    }
                }
                // Drop any in-flight turn before process/ended so the UI does
                // not stay "Working" if it only listens for turn/complete.
                if take_in_flight_prompt_id(&fail_inflight).is_some() {
                    emit_turn_complete(
                        &fail_app,
                        &fail_session,
                        "error",
                        "error",
                        json!({
                            "message": format!("Agent stopped reading input ({error}). The turn was not delivered."),
                            "reason": "stdin-closed",
                        }),
                    );
                }
                // Same event the reader emits on stdout EOF — the UI already
                // knows how to unstick a session from it. Needed as its own
                // signal because stdin can break while stdout stays open (a
                // grandchild still holds the handle), and then no EOF arrives.
                emit_event(
                    &fail_app,
                    &fail_session,
                    "error",
                    Some("process/ended"),
                    json!({
                        "message": format!("Agent stopped reading input ({error}). The turn was not delivered."),
                        "reason": "stdin-closed"
                    }),
                );
            })
        };
        let observe = crate::subagent_observe::acp_counters(&session_id);
        let process = Arc::new(AcpProcess {
            stdin_tx: Mutex::new(stdin_tx),
            child: Mutex::new(child),
            next_id: AtomicU64::new(1),
            pending: Arc::clone(&pending),
            agent_session_id: Mutex::new(None),
            intentional_stop: AtomicBool::new(false),
            quiet_ids: Arc::new(Mutex::new(HashSet::new())),
            config_option_unsupported: AtomicBool::new(false),
            in_flight_prompt_id,
            cancelling_prompt_id: Arc::new(AtomicU64::new(0)),
            memory_card_sent: AtomicBool::new(false),
            local_file_upload: AtomicBool::new(false),
            codex_bridge_routed: AtomicBool::new(false),
            codex_providers_available: AtomicBool::new(false),
            codex_builtin_model: Mutex::new(None),
            agent_id: agent_id.clone(),
            #[cfg(target_os = "windows")]
            job,
            stderr_tail: Arc::clone(&stderr_tail),
            // Antigravity per-launch scratch (TMP/TEMP redirect target);
            // deleted at both teardown points once the process tree is gone.
            scratch_dir: antigravity_scratch.take(),
            observe,
        });
        sessions.insert(session_id.clone(), Arc::clone(&process));
        drop(sessions);
        if let Ok(mut agents) = self.session_agents.lock() {
            if let Some(agent) = agent_id.as_deref() {
                agents.insert(session_id.clone(), agent.to_string());
            }
        }

        // Must exist before the readers start, or their first lines would be
        // dispatched inline on the reader thread — the exact thing to avoid.
        register_emitter(&session_id, &app);
        crate::acp_journal::register(&session_id);

        let reader_app = app.clone();
        let reader_session = session_id.clone();
        let reader_process = Arc::clone(&process);
        let permissions = Arc::clone(&self.permissions);
        let permission_seq = Arc::clone(&self.permission_seq);
        let questions = Arc::clone(&self.questions);
        let question_seq = Arc::clone(&self.question_seq);
        let plan_approvals = Arc::clone(&self.plan_approvals);
        let plan_approval_seq = Arc::clone(&self.plan_approval_seq);
        let elicitations = Arc::clone(&self.elicitations);
        let elicitation_seq = Arc::clone(&self.elicitation_seq);
        let terminals = Arc::clone(&self.terminals);
        thread::spawn(move || {
            read_stdout(
                reader_app,
                reader_session,
                stdout,
                reader_process,
                pending,
                permissions,
                permission_seq,
                questions,
                question_seq,
                plan_approvals,
                plan_approval_seq,
                elicitations,
                elicitation_seq,
                terminals,
            )
        });
        let stderr_app = app.clone();
        let stderr_session = session_id.clone();
        let stderr_tail_reader = Arc::clone(&stderr_tail);
        let stderr_watch_auth_url =
            agent_id.as_deref() == Some(crate::antigravity_support::AGENT_ID);
        thread::spawn(move || {
            read_stderr(
                stderr_app,
                stderr_session,
                stderr,
                stderr_tail_reader,
                stderr_watch_auth_url,
            )
        });

        emit_acp_event(
            &app,
            AcpEvent {
                session_id: session_id.clone(),
                kind: "system".to_string(),
                method: Some("session/starting".to_string()),
                data: json!({
                    "phase": "initialize",
                    "hint": "Handshake with agent (initialize)…"
                }),
                seq: 0,
            },
        );

        // ── Phase 1: initialize (client capabilities we actually implement) ──
        let client_capabilities =
            crate::agent_registry::build_client_capabilities_json(agent_id.as_deref());
        // Cold npx/npm spawns can handshake for minutes (the spawn hint says
        // 1–3 min); the default 60s request timeout killed codex twice on
        // 2026-11-18 with the answer arriving ~0.1s past the line. The answer
        // arriving late is indistinguishable from hung — wait the full window.
        let initialized = request_with_timeout(
            &process,
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": client_capabilities,
                "clientInfo": { "name": "Marionette", "version": "0.1.0" }
            }),
            Duration::from_secs(180),
            false,
        );
        let initialized = match initialized {
            Ok(value) => value,
            Err(error) => {
                // 进程秒退时 stderr 往往比 stdout EOF 晚几毫秒写完
                // （OpenCode 拒配置就是这种）：稍等再拼进失败原因。
                thread::sleep(Duration::from_millis(150));
                let detail = stderr_tail_text(&process.stderr_tail);
                let _ = self.stop(&session_id);
                return Err(if detail.is_empty() {
                    format!("ACP initialize failed: {error}")
                } else {
                    format!("ACP initialize failed: {error}\n{detail}")
                });
            }
        };

        process.local_file_upload.store(
            initialized
                .pointer("/agentCapabilities/_meta/marionette.localFileUpload")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            Ordering::Relaxed,
        );

        // ── Cross-agent bridge: codex `providers/set` (§4.4 S2) ──
        // codex-acp advertises `agentCapabilities.providers` and only accepts
        // `apiType:"openai"` (Responses protocol) — chat-completions-only
        // presets cannot ride it directly, so key-plan/reference bindings resolve
        // no route. The engine binding does (M2): the openai slot is re-pointed
        // at the engine's `/v1` root — codex appends `/responses` itself — with
        // the token in headers only; nothing secret hits disk or logs.
        if crate::model_bridge::classify_agent(agent_id.as_deref().unwrap_or(""))
            == crate::model_bridge::BridgeAgent::Codex
        {
            if let Some(selection) = crate::model_bridge::binding_for(&session_id) {
                // 与 spawn 链同款 wake：引擎睡着的窗口里不唤醒，路由解析
                // None → 会话静默 native = 烧自家 codex 订阅（2026-11-12
                // 事故同族）。
                if selection.entry_id == crate::engine::ENGINE_ENTRY_ID {
                    crate::engine::wake_if_installed();
                    // Wait for it instead of fire-and-forget: a spawn while the
                    // engine is still starting leaves the route unresolved and
                    // the session then silently runs native against the user's
                    // ChatGPT plan (2026-11-27: a whole session on provider=openai,
                    // 40 billed requests). `send_prompt` re-checks and fails closed.
                    if !crate::engine::ensure_bridge_ready_if_installed(Duration::from_secs(30)) {
                        crate::debug_log::append(
                            "bridge",
                            "warn",
                            &session_id,
                            "codex spawn bridge: engine still not ready after 30s; prompts will retry and refuse to run native",
                            None,
                        );
                    }
                }
                if let Some((base_url, api_key)) =
                    crate::model_bridge::codex_bridge_route(&selection)
                {
                    if crate::model_bridge::advertises_providers(&initialized) {
                        process
                            .codex_providers_available
                            .store(true, Ordering::SeqCst);
                        let params =
                            crate::model_bridge::codex_providers_set_params(&base_url, &api_key);
                        match request_quiet(&process, "providers/set", params) {
                            Ok(_) => {
                                process.codex_bridge_routed.store(true, Ordering::SeqCst);
                                crate::debug_log::append(
                                    "bridge",
                                    "info",
                                    &session_id,
                                    "codex openai slot routed via providers/set",
                                    Some(&base_url),
                                );
                            }
                            Err(error) => crate::debug_log::append(
                                "bridge",
                                "warn",
                                &session_id,
                                "codex providers/set failed; prompts will retry and refuse to run native",
                                Some(&error),
                            ),
                        }
                    } else {
                        crate::debug_log::append(
                            "bridge",
                            "warn",
                            &session_id,
                            "codex did not advertise agentCapabilities.providers; routing skipped",
                            None,
                        );
                    }
                } else {
                    // A binding exists but no route resolves: non-engine binding (chat-only,
                    // cannot ride codex) or the engine is unreachable. The prompt gate
                    // refuses the send instead of quietly going native.
                    crate::debug_log::append(
                        "bridge",
                        "warn",
                        &session_id,
                        "codex binding present but no route resolved; the prompt gate will refuse to run native",
                        Some(&format!("entry={}", selection.entry_id)),
                    );
                }
            }
        }

        // Project context (needs 1: what this agent is missing). Remote transports
        // are only offered when the agent said it can take them.
        let mcp_caps = initialized
            .get("agentCapabilities")
            .and_then(|caps| caps.get("mcpCapabilities"));
        let supports_http = mcp_caps
            .and_then(|caps| caps.get("http"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let supports_sse = mcp_caps
            .and_then(|caps| caps.get("sse"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        // Project-level Skill/MCP lend (P0). Policy may skip inject (OpenClaw/Pi)
        // without clearing the shared selection UI.
        let (mcp_servers, mcp_skipped) =
            if crate::agent_registry::should_inject_mcp(agent_id.as_deref()) {
                match agent_id.as_deref() {
                    Some(agent) => crate::context_inventory::mcp_payload_for_agent(
                        std::path::Path::new(&cwd),
                        agent,
                        supports_http,
                        supports_sse,
                        crate::agent_registry::accepts_stdio_mcp(agent_id.as_deref()),
                    ),
                    None => (Vec::new(), Vec::new()),
                }
            } else {
                let reason = agent_id.as_deref().unwrap_or("(none)").to_string();
                (
                    Vec::new(),
                    vec![format!("{reason} (mcp wire policy: skip/never)")],
                )
            };
        if !mcp_servers.is_empty() || !mcp_skipped.is_empty() {
            // Names + header *counts* only — values are secrets (Bearer tokens).
            let injected: Vec<String> = mcp_servers
                .iter()
                .filter_map(|server| {
                    let name = server.get("name").and_then(Value::as_str)?;
                    let n = server
                        .get("headers")
                        .and_then(Value::as_array)
                        .map(|a| a.len())
                        .unwrap_or(0);
                    Some(if n > 0 {
                        format!("{name}(headers={n})")
                    } else {
                        name.to_string()
                    })
                })
                .collect();
            let skipped_note = if mcp_skipped.is_empty() {
                String::new()
            } else {
                format!("skipped: {}", mcp_skipped.join(", "))
            };
            crate::debug_log::append(
                "context",
                "info",
                &session_id,
                &format!(
                    "mcp inject: {}",
                    if injected.is_empty() {
                        "(none)".to_string()
                    } else {
                        injected.join(", ")
                    }
                ),
                if skipped_note.is_empty() {
                    None
                } else {
                    Some(&skipped_note)
                },
            );
        }

        emit_acp_event(
            &app,
            AcpEvent {
                session_id: session_id.clone(),
                kind: "system".to_string(),
                method: Some("session/starting".to_string()),
                data: json!({
                    "phase": "session_new",
                    "hint": "Creating agent session…"
                }),
                seq: 0,
            },
        );

        // ── Phase 2: session/new ────────────────────────────────────────
        // Folders the user granted outside the project. Must be set here: a
        // subagent's permission prompt never reaches us, so scope has to be
        // agreed before the turn starts. Only agents that advertised the
        // capability get the field — DSH 0.9.0 rejects a non-empty list
        // (`additionalDirectories is not supported`).
        let extra_roots = crate::context_inventory::workspace_roots(std::path::Path::new(&cwd));
        let send_extra = advertises_additional_directories(&initialized);
        if !extra_roots.is_empty() {
            let extra_note = if send_extra {
                format!("additionalDirectories: {}", extra_roots.join(" · "))
            } else {
                format!(
                    "omitted additionalDirectories (agent did not advertise support): {}",
                    extra_roots.join(" · ")
                )
            };
            crate::debug_log::append("context", "info", &session_id, &extra_note, None);
        }

        // Marionette's own tool surface (browser tab tools): a localhost HTTP
        // MCP entry with a per-session token. url-type only, so every agent
        // that advertised http can take it — zcode's session/new accepts
        // nothing else. Gated by the same wire policy as lent MCP servers.
        let mut mcp_servers = mcp_servers;
        let mut mcp_skipped = mcp_skipped;
        // Universal plugins (docs/plans/plan-plugin-layer.md) ride the same loopback
        // server. A lent server colliding with an installed plugin name would
        // register twice inside the agent — the plugin wins, the lent twin is
        // dropped (Zed's dual-source confusion is the cautionary tale).
        let plugin_ids = crate::plugins::enabled_ids();
        if !plugin_ids.is_empty() {
            mcp_servers.retain(|server| {
                let name = server.get("name").and_then(Value::as_str).unwrap_or("");
                !plugin_ids.iter().any(|id| id == name)
            });
        }
        if crate::agent_registry::should_inject_mcp(agent_id.as_deref()) {
            let (plugin_entries, plugin_notes) = if supports_http {
                // url-type entries — the one shape every adapter accepts.
                let mut injected = Vec::new();
                if let Some(entry) = crate::tools_mcp::session_entry(&app, &session_id) {
                    injected.push(entry);
                }
                let (entries, notes) = crate::plugins::proxy_session_entries(&app, &session_id);
                injected.extend(entries);
                (injected, notes)
            } else if crate::agent_registry::accepts_stdio_mcp(agent_id.as_deref()) {
                // Agent without http MCP: hand stdio plugins over natively.
                crate::plugins::stdio_fallback_entries()
            } else {
                // http/stdio 都不收的 agent：marionette 自有工具面（权限卡、
                // 浏览器等）在此整组消失——留一条痕，别让「工具没了」无从
                // 归因（2026-11-13 全量审计批）。
                if !plugin_ids.is_empty() {
                    crate::debug_log::append(
                        "bridge",
                        "info",
                        &session_id,
                        "mcp injection skipped: agent accepts neither http nor stdio; marionette tools unavailable this session",
                        None,
                    );
                }
                (Vec::new(), Vec::new())
            };
            if !plugin_entries.is_empty() || !plugin_notes.is_empty() {
                // Names only — the loopback token is a credential.
                let names: Vec<&str> = plugin_entries
                    .iter()
                    .filter_map(|entry| entry.get("name").and_then(Value::as_str))
                    .collect();
                let joined = if names.is_empty() {
                    "(none)".to_string()
                } else {
                    names.join(", ")
                };
                let skipped_note = if plugin_notes.is_empty() {
                    None
                } else {
                    Some(plugin_notes.join(", "))
                };
                crate::debug_log::append(
                    "plugins",
                    "info",
                    &session_id,
                    &format!("plugin inject: {joined}"),
                    skipped_note.as_deref(),
                );
            }
            mcp_servers.extend(plugin_entries);
            mcp_skipped.extend(plugin_notes);
        }

        // Self-healing MCP fallback: some adapters advertise mcpCapabilities.http
        // but their session/new schema only accepts sse-shaped remote entries
        // (OpenCode 1.19.5: literal type:"sse", headers as array). A rejected
        // params response with injected servers costs one roundtrip to retry
        // without them — far better than leaving the whole agent unusable.
        let new_session = match request(
            &process,
            "session/new",
            session_new_params(&cwd, &mcp_servers, &extra_roots, send_extra),
        ) {
            Ok(value) => value,
            Err(error)
                if !mcp_servers.is_empty() && format!("{error}").contains("Invalid params") =>
            {
                crate::debug_log::append(
                    "context",
                    "warn",
                    &session_id,
                    "session/new rejected params with injected mcpServers; retrying without them",
                    Some(&format!("{error}")),
                );
                match request(
                    &process,
                    "session/new",
                    session_new_params(&cwd, &[], &extra_roots, send_extra),
                ) {
                    Ok(value) => value,
                    Err(retry_error) => {
                        let _ = self.stop(&session_id);
                        return Err(format!("ACP session/new failed: {retry_error}"));
                    }
                }
            }
            Err(error) => {
                let _ = self.stop(&session_id);
                return Err(format!("ACP session/new failed: {error}"));
            }
        };
        let agent_session_id = new_session
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| "ACP session/new response did not contain sessionId".to_string())?
            .to_string();
        *process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())? =
            Some(agent_session_id.clone());

        let mut caps = parse_session_capabilities(&new_session);
        caps.agent_prompt_image = initialized
            .pointer("/agentCapabilities/promptCapabilities/image")
            .and_then(Value::as_bool);
        // ACP does not currently require a title in `session/new`, but a few
        // agents return one (or expose it under their response metadata). Pass
        // it through the ready event so the UI can use it when available.
        let initial_title = new_session
            .get("title")
            .cloned()
            .or_else(|| new_session.get("sessionTitle").cloned())
            .or_else(|| new_session.pointer("/sessionInfo/title").cloned())
            .or_else(|| new_session.pointer("/_meta/title").cloned())
            .unwrap_or(Value::Null);
        if let Ok(mut caps_map) = self.capabilities.lock() {
            caps_map.insert(session_id.clone(), caps.clone());
        }
        // Remember the codex built-in model name: after providers/set the model
        // catalog goes empty, so the prompt gate's alias repair cannot read it
        // back from live caps.
        if let Some(model) = caps.current_model.clone() {
            if let Ok(mut slot) = process.codex_builtin_model.lock() {
                *slot = Some(model);
            }
        }

        // codex × 引擎绑定：把会话当前内建名别名成引擎路由组（模型 id 保持
        // codex 内建名，组把裸名路由到所选引擎模型）。同步执行 —— CLI 只需
        // 百来毫秒，但必须赶在 session/ready 之前，首条消息才不会踩未别名
        // 的模型名。非 codex / 未绑引擎时是纯 no-op（读一次绑定文件）。
        crate::model_bridge::sync_codex_engine_alias(
            &session_id,
            agent_id.as_deref(),
            caps.current_model.as_deref(),
            caps.current_effort_id.as_deref(),
        );

        emit_acp_event(
            &app,
            AcpEvent {
                session_id: session_id.clone(),
                kind: "system".to_string(),
                method: Some("session/ready".to_string()),
                data: json!({
                    "sessionId": agent_session_id,
                    "configOptions": new_session.get("configOptions").cloned().unwrap_or(Value::Null),
                    "modes": new_session.get("modes").cloned().unwrap_or(Value::Null),
                    "capabilities": caps,
                    "title": initial_title,
                    // Seeds the Usage panel before the first usage_update lands
                    // (and is the only size Grok ever reports).
                    "contextSize": advertised_context_size(&new_session),
                }),
                seq: 0,
            },
        );
        Ok(caps)
    }

    /// Kill every agent process we own — nothing should outlive the window.
    /// Returns how many stops actually succeeded (a poisoned lock mid-shutdown
    /// must not inflate the count).
    pub fn stop_all(&self) -> usize {
        let ids: Vec<String> = self
            .sessions
            .lock()
            .map(|sessions| sessions.keys().cloned().collect())
            .unwrap_or_default();
        let mut stopped = 0;
        for id in ids {
            if self.stop(&id).is_ok() {
                stopped += 1;
            }
        }
        stopped
    }

    /// Is an agent process for this dialog alive in *this* app run?
    pub fn is_live(&self, session_id: &str) -> bool {
        self.sessions
            .lock()
            .map(|map| map.contains_key(session_id))
            .unwrap_or(false)
    }

    /// Is a `session/prompt` for this dialog still awaiting its response?
    /// `None` = no live process for it in this app run. This — not what any
    /// page remembers — is whether a turn is in flight.
    pub fn prompt_in_flight(&self, session_id: &str) -> Option<bool> {
        let sessions = self.sessions.lock().ok()?;
        let process = sessions.get(session_id)?;
        Some(process.in_flight_prompt_id.load(Ordering::SeqCst) != 0)
    }

    pub fn agent_session_id(&self, session_id: &str) -> Option<String> {
        let sessions = self.sessions.lock().ok()?;
        let process = sessions.get(session_id)?;
        process
            .agent_session_id
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
    }

    /// X3（2026-11-06 内存压制批）：把一个会话进程树的物理工作集压出去
    /// （EmptyWorkingSet：页面转 standby 列表，进程、逻辑内存、提交大小都
    /// 不动，下次访问软缺页自动回热）。调用方（前端 60s 巡逻 tick）负责
    /// 保证该会话 waiting、安静≥2min、不在 busy 豁免集合——这里只做机械
    /// 执行。返回 (trimmed, total)；None = 会话不在表 / job 降级路径。
    #[cfg(target_os = "windows")]
    pub fn trim_session_tree(&self, session_id: &str) -> Option<(usize, usize)> {
        let process = self.sessions.lock().ok()?.get(session_id).cloned()?;
        let job = process.job.as_ref()?;
        let ids = job.process_ids();
        if ids.is_empty() {
            return None;
        }
        let trimmed = ids
            .iter()
            .filter(|pid| crate::process_util::trim_working_set(**pid))
            .count();
        Some((trimmed, ids.len()))
    }

    /// Caps of a live process for this session, if any. The caller must hold
    /// the sessions lock — `start()` uses this before and after env prep to
    /// avoid double-spawning the same session.
    fn alive_session_caps(
        &self,
        sessions: &HashMap<String, Arc<AcpProcess>>,
        session_id: &str,
    ) -> Option<CapabilitySnapshot> {
        let process = sessions.get(session_id)?;
        let alive = process
            .child
            .lock()
            .ok()
            .and_then(|mut child| child.try_wait().ok())
            .map(|status| status.is_none())
            .unwrap_or(false);
        if alive {
            self.get_capabilities(session_id)
        } else {
            None
        }
    }

    pub fn get_capabilities(&self, session_id: &str) -> Option<CapabilitySnapshot> {
        self.capabilities
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
    }

    fn session_codex_engine_bound(&self, session_id: &str) -> bool {
        let agent = self
            .session_agents
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
            .unwrap_or_default();
        crate::model_bridge::classify_agent(&agent) == crate::model_bridge::BridgeAgent::Codex
            && crate::model_bridge::session_has_engine_binding(session_id)
    }

    /// Codex engine binding: the pre-prompt bridge gate.
    ///
    /// A working bridge is three things: the engine is up, `providers/set`
    /// re-pointed this process's openai slot at the engine, and a routing group
    /// maps the codex built-in model name onto the bound engine model. Missing
    /// any piece means codex talks straight to the ChatGPT backend (native slot)
    /// or the engine serves the bare built-in name from the codex subscription
    /// source. Both spend the user's plan while the UI claims a DeepSeek model
    /// (2026-11-27: a spawn that raced the engine's start billed 40 native
    /// requests). Repair first; refuse the send if it cannot be repaired.
    fn ensure_codex_bridge_ready(
        &self,
        session_id: &str,
        process: &Arc<AcpProcess>,
    ) -> Result<(), String> {
        if !self.session_codex_engine_bound(session_id) {
            return Ok(());
        }
        let Some(selection) = crate::model_bridge::binding_for(session_id) else {
            return Ok(());
        };
        let caps = self.get_capabilities(session_id);
        let effort = caps
            .as_ref()
            .and_then(|caps| caps.current_effort_id.clone());
        let builtin = caps
            .as_ref()
            .and_then(|caps| caps.current_model.clone())
            .or_else(|| {
                process
                    .codex_builtin_model
                    .lock()
                    .ok()
                    .and_then(|slot| slot.clone())
            });
        let engine_model =
            crate::engine::with_member_effort(&selection.model_id, effort.as_deref());
        let alias_ok = builtin.as_deref().is_some_and(|builtin| {
            crate::engine::codex_alias_in_place(session_id, builtin, &engine_model)
        });
        if process.codex_bridge_routed.load(Ordering::SeqCst) && alias_ok {
            return Ok(());
        }

        // Repair. The usual reason this is needed is a spawn that raced the
        // engine's start (the spawn path now waits, but a session can also be
        // restored long after the engine went to sleep).
        let mut problems: Vec<String> = Vec::new();
        crate::engine::wake_if_installed();
        if !crate::engine::ensure_bridge_ready_if_installed(Duration::from_secs(20)) {
            problems.push("engine is not ready".to_string());
        }
        if !process.codex_bridge_routed.load(Ordering::SeqCst) {
            if !process.codex_providers_available.load(Ordering::SeqCst) {
                problems.push("this codex agent does not accept providers/set".to_string());
            } else {
                match crate::model_bridge::codex_bridge_route(&selection) {
                    Some((base_url, api_key)) => {
                        let params =
                            crate::model_bridge::codex_providers_set_params(&base_url, &api_key);
                        match request_with_timeout(
                            process,
                            "providers/set",
                            params,
                            Duration::from_secs(15),
                            true,
                        ) {
                            Ok(_) => {
                                process.codex_bridge_routed.store(true, Ordering::SeqCst);
                                crate::debug_log::append(
                                    "bridge",
                                    "info",
                                    session_id,
                                    "codex openai slot routed via providers/set (repaired before prompt)",
                                    Some(&base_url),
                                );
                            }
                            Err(error) => problems.push(format!("providers/set failed: {error}")),
                        }
                    }
                    None => problems.push("no engine route for this binding".to_string()),
                }
            }
        }
        if process.codex_bridge_routed.load(Ordering::SeqCst) && !alias_ok {
            match builtin.as_deref() {
                Some(builtin) => {
                    crate::model_bridge::sync_codex_engine_alias(
                        session_id,
                        process.agent_id.as_deref(),
                        Some(builtin),
                        effort.as_deref(),
                    );
                    if !crate::engine::codex_alias_in_place(session_id, builtin, &engine_model) {
                        problems.push(format!("routing group for {builtin} is not in the engine"));
                    }
                }
                None => problems.push("codex did not report its current model".to_string()),
            }
        }
        if problems.is_empty() {
            return Ok(());
        }
        let detail = problems.join("; ");
        crate::debug_log::append(
            "bridge",
            "warn",
            session_id,
            "codex prompt refused (fail-closed): without the bridge it would run native",
            Some(&detail),
        );
        Err(format!(
            "This Codex session is bound to a shared engine model, but its engine bridge is not ready ({detail}). The message was not sent: sending it now would quietly spend your Codex subscription instead of using that model. Make sure the engine is running (Model settings), then send again."
        ))
    }

    /// 桥接模型在该会话的 effort 门控（见 [`BridgeEffortGate`]）。读 grok
    /// config 是低频路径（档位点击 / 切模型 / 每会话首块补发），不缓存——
    /// 表本身是 ensure_grok_model_table 每次现读现写的真相源。
    fn bridge_effort_gate(&self, session_id: &str, model_id: &str) -> BridgeEffortGate {
        if !is_bridge_native_model_id(model_id) {
            return BridgeEffortGate::NotBridge;
        }
        let agent = self
            .session_agents
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
            .unwrap_or_default();
        if crate::model_bridge::classify_agent(&agent)
            != crate::model_bridge::BridgeAgent::GrokBuild
        {
            return BridgeEffortGate::NotBridge;
        }
        match crate::model_bridge::grok_bridge_effort_menu(model_id) {
            Some(menu) => BridgeEffortGate::Menu(menu),
            None => BridgeEffortGate::NoMenu,
        }
    }

    /// Codex goal control over the adapter's `_session/goal` extension.
    ///
    /// The adapter publishes the goal snapshot as a `session_info_update`
    /// (`_meta.jetbrains.air.goal`), which the UI renders; this call only
    /// changes it. `set` / `resume` start a Codex turn, `pause` / `clear` do not.
    pub fn codex_goal_control(
        &self,
        session_id: &str,
        action: &str,
        objective: Option<&str>,
    ) -> Result<Value, String> {
        let process = self.process(session_id)?;
        let agent_session_id = process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())?
            .clone()
            .ok_or_else(|| "ACP session is not initialized".to_string())?;
        let agent_is_codex = matches!(
            process.agent_id.as_deref(),
            Some("codex") | Some("codex-acp")
        );
        if !agent_is_codex {
            return Err("Goal control is only available for Codex sessions".to_string());
        }
        let action = action.trim().to_ascii_lowercase();
        let mut params = json!({
            "sessionId": agent_session_id,
            "action": action,
        });
        if action == "set" {
            let objective = objective.unwrap_or("").trim();
            if objective.is_empty() {
                return Err("A goal needs an objective".to_string());
            }
            if objective.chars().count() > 4000 {
                return Err("Goal text is limited to 4000 characters".to_string());
            }
            params["objective"] = json!(objective);
        } else if !matches!(action.as_str(), "pause" | "resume" | "clear") {
            return Err(format!("Unknown goal action: {action}"));
        }
        request_quiet(&process, "_session/goal", params)
    }

    /// Caps of a process that is still alive. Stale caps after a crash or park
    /// must not look like a live session — the UI's `ensureAcpReady` would skip
    /// spawn and the next prompt would fail with "ACP session is not running".
    pub fn live_capabilities(&self, session_id: &str) -> Option<CapabilitySnapshot> {
        let sessions = self.sessions.lock().ok()?;
        self.alive_session_caps(&sessions, session_id)
    }

    /// 该 agent 任一活跃会话的能力快照（模型/模式目录随 agent，不随会话）。
    /// Telegram 远程命令用它在不新建会话的前提下枚举某个 agent 的模型清单。
    pub fn agent_capability_snapshot(&self, agent_id: &str) -> Option<CapabilitySnapshot> {
        let agents = self.session_agents.lock().ok()?;
        let caps = self.capabilities.lock().ok()?;
        agents
            .iter()
            .filter(|(_, id)| id.as_str() == agent_id)
            .find_map(|(session_id, _)| caps.get(session_id).cloned())
    }

    /// Apply a session config change via ACP `session/set_config_option`.
    ///
    /// Accepted shapes:
    /// - `{ "configId": "model", "value": "provider/model" }`
    /// - `{ "model": "provider/model" }`
    /// - `{ "mode": "build" }`
    /// - `{ "thinkingEffort": 0.5 }` (maps to effort config id if present)
    pub fn update_session(&self, session_id: &str, config: Value) -> Result<Value, String> {
        let process = self.process(session_id)?;
        let agent_session_id = process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())?
            .clone()
            .ok_or_else(|| "ACP session is not initialized".to_string())?;

        let caps = self.get_capabilities(session_id);
        let updates = expand_config_updates(&config, caps.as_ref())?;
        if updates.is_empty() {
            return Err("No config options to update".to_string());
        }

        let mut last_result = Value::Null;
        for mut update in updates {
            // A model the agent already rejected effort writes for (grok's
            // per-model gate latched below): answer locally instead of firing
            // another doomed RPC on every prompt / restore.
            if update.target == ConfigTarget::Effort
                && self
                    .get_capabilities(session_id)
                    .is_some_and(|caps| effort_write_rejected(&caps, caps.current_model.as_deref()))
            {
                continue;
            }
            // Bridged grok models without a written menu: the agent never
            // advertised an effort menu for them and grok answers any value
            // with -32602 "unknown reasoning_effort value". Swallow locally —
            // the UI keeps the level as a session preference, and every prompt
            // would otherwise fire one doomed RPC first (2026-11-12 dev.log).
            // With a written menu (engine bridge, 2026-11-13) the write goes
            // through, snapped onto the menu so grok's per-value gate passes.
            let effort_gate = if update.target == ConfigTarget::Effort {
                let model = self
                    .get_capabilities(session_id)
                    .and_then(|caps| caps.current_model.clone());
                match model {
                    Some(model) => Some(self.bridge_effort_gate(session_id, &model)),
                    None => None,
                }
            } else {
                None
            };
            if let Some(BridgeEffortGate::NoMenu) = effort_gate {
                continue;
            }
            if let Some(gate @ BridgeEffortGate::Menu(_)) = &effort_gate {
                if let Some(level) = update.value.as_str() {
                    update.value = Value::String(gate.clamp(level));
                }
            }
            // Bridged Codex: providers/set empties availableModels, so any
            // session/set_model (gpt-5.6-luna[xhigh] or codex/gpt-6.1-terra[xhigh])
            // 404s. Keep Codex on its builtin name; the magpie group pick is
            // what actually receives traffic. Engine ids must not become
            // current_model (that is how the terra[xhigh] 404 was born).
            let bridged_codex = self.session_codex_engine_bound(session_id);
            if bridged_codex
                && update.target == ConfigTarget::Model
                && update.value.as_str().is_some_and(|id| id.contains('/'))
            {
                last_result = json!({});
                continue;
            }
            let skip_config_option = process.config_option_unsupported.load(Ordering::Relaxed);
            let attempted = if bridged_codex
                && matches!(update.target, ConfigTarget::Model | ConfigTarget::Effort)
            {
                Ok(json!({}))
            } else {
                match &update.config_id {
                    // Already know this agent has no set_config_option — don't probe again.
                    Some(_) if skip_config_option => {
                        self.legacy_set_config(&process, &agent_session_id, session_id, &update)
                    }
                    Some(config_id) => {
                        let advertised =
                            config_id_is_advertised(caps.as_ref(), update.target, config_id);
                        let params =
                            config_option_params(&agent_session_id, config_id, &update.value);
                        // Quiet: a -32601 here is an expected capability answer, not a
                        // fault. Without this the UI renders "Agent error: Method not
                        // found" even when the legacy fallback succeeds.
                        match request_quiet(&process, "session/set_config_option", params) {
                            Ok(value) => Ok(value),
                            // Pre-v2 agents (Grok) have no set_config_option at all;
                            // the per-knob RPCs are the only way in. A value rejection
                            // is a different thing and must still surface.
                            Err(error) if is_method_not_found(&error) => {
                                process
                                    .config_option_unsupported
                                    .store(true, Ordering::Relaxed);
                                self.legacy_set_config(
                                    &process,
                                    &agent_session_id,
                                    session_id,
                                    &update,
                                )
                            }
                            // Grok ≥ 1.0 *does* implement set_config_option, but it
                            // advertises no `mode` option (plan/build is session/set_mode)
                            // and answers -32602 for that invented id. Without this the
                            // mode chip fails on an agent that simply uses another RPC.
                            Err(error) if !advertised && is_invalid_params(&error) => self
                                .legacy_set_config(
                                    &process,
                                    &agent_session_id,
                                    session_id,
                                    &update,
                                ),
                            // The agent speaks set_config_option but rejects effort
                            // writes for this model outright (grok's per-model gate).
                            // Latch the model so the Composer drops the Effort chip
                            // and the write above is answered locally next time; the
                            // error still surfaces once for the user.
                            Err(error)
                                if update.target == ConfigTarget::Effort
                                    && is_invalid_params(&error)
                                    && is_effort_reject_error(&error) =>
                            {
                                self.latch_effort_reject_model(session_id);
                                Err(error)
                            }
                            Err(error) => Err(error),
                        }
                    }
                    // No advertised config id: legacy RPC is the only transport.
                    None => {
                        self.legacy_set_config(&process, &agent_session_id, session_id, &update)
                    }
                }
            };
            last_result = attempted?;

            // Prefer refreshed options from the response when present
            if let Some(refreshed) = last_result.get("configOptions") {
                let mut refreshed_session = json!({
                    "sessionId": agent_session_id,
                    "configOptions": refreshed,
                });
                if let Some(modes) = last_result.get("modes") {
                    refreshed_session["modes"] = modes.clone();
                }
                let prev = self.get_capabilities(session_id);
                let mut next_caps =
                    parse_session_capabilities_after(&refreshed_session, prev.as_ref());
                if let Some(prev) = prev.as_ref() {
                    carry_forward_unsaid(&mut next_caps, prev);
                }
                if let Ok(mut caps_map) = self.capabilities.lock() {
                    caps_map.insert(session_id.to_string(), next_caps);
                }
            } else if let Ok(mut caps_map) = self.capabilities.lock() {
                if let Some(caps) = caps_map.get_mut(session_id) {
                    let id = update.config_id.clone().unwrap_or_else(|| {
                        match update.target {
                            ConfigTarget::Model => "model",
                            ConfigTarget::Mode => "mode",
                            ConfigTarget::Effort => "effort",
                            ConfigTarget::Permission => "permission",
                            ConfigTarget::Speed => "speed",
                            ConfigTarget::Other => "",
                        }
                        .to_string()
                    });
                    apply_local_config_change(caps, &id, &update.value);
                }
            }

            // Grok 1.x answers set_config_option for model and keeps the
            // previous reasoning level. Clamp before the next prompt, or
            // grok-4.6 inherits DeepSeek's `max` and xAI returns 400.
            if update.target == ConfigTarget::Model {
                self.clamp_effort_to_model(session_id, &process, &agent_session_id);
                // codex × 引擎：模型切换换的是 codex 内建名 —— 引擎侧路由组
                // 要跟着重别名（旧名无人引用即删）。同步执行，下一条消息
                // 必走新名。
                let agent_of_session = self
                    .session_agents
                    .lock()
                    .ok()
                    .and_then(|map| map.get(session_id).cloned());
                let caps = self.get_capabilities(session_id);
                crate::model_bridge::sync_codex_engine_alias(
                    session_id,
                    agent_of_session.as_deref(),
                    caps.as_ref().and_then(|c| c.current_model.as_deref()),
                    caps.as_ref().and_then(|c| c.current_effort_id.as_deref()),
                );
            }
            if update.target == ConfigTarget::Effort && self.session_codex_engine_bound(session_id)
            {
                let agent_of_session = self
                    .session_agents
                    .lock()
                    .ok()
                    .and_then(|map| map.get(session_id).cloned());
                let caps = self.get_capabilities(session_id);
                crate::model_bridge::sync_codex_engine_alias(
                    session_id,
                    agent_of_session.as_deref(),
                    caps.as_ref().and_then(|c| c.current_model.as_deref()),
                    caps.as_ref().and_then(|c| c.current_effort_id.as_deref()),
                );
            }
        }
        Ok(last_result)
    }

    /// Record that the agent rejects effort writes for the session's model.
    ///
    /// Idempotent and logged once per model: the dev.log trail is how a "why is
    /// the Effort chip gone" question gets answered a week later.
    fn latch_effort_reject_model(&self, session_id: &str) {
        let Some(mut caps) = self.get_capabilities(session_id) else {
            return;
        };
        let Some(model) = caps.current_model.clone() else {
            return;
        };
        if caps.effort_reject_models.iter().any(|m| *m == model) {
            return;
        }
        crate::debug_log::append(
            "acp",
            "info",
            session_id,
            "agent rejects effort writes for model; disabling Effort knob",
            Some(&model),
        );
        caps.effort_reject_models.push(model);
        if let Ok(mut map) = self.capabilities.lock() {
            map.insert(session_id.to_string(), caps);
        }
    }

    /// After a model switch, snap effort onto a level the new model advertises.
    ///
    /// `session/set_config_option` for model does not carry `_meta.reasoningEffort`,
    /// so this is the follow-up. The legacy `session/set_model` path already
    /// attached the clamped level — skip a second RPC when that flag is latched.
    fn clamp_effort_to_model(
        &self,
        session_id: &str,
        process: &Arc<AcpProcess>,
        agent_session_id: &str,
    ) {
        let Some(mut caps) = self.get_capabilities(session_id) else {
            return;
        };
        let Some(model_id) = caps.current_model.clone() else {
            return;
        };

        // The agent already rejected effort writes for this model (grok's
        // per-model gate): a clamp write would be another doomed RPC, and the
        // model's own default — which grok re-applies on the switch — stands.
        if effort_write_rejected(&caps, Some(&model_id)) {
            return;
        }

        if let Some(menu) = caps.model_effort_menus.get(&model_id).cloned() {
            if !menu.is_empty() {
                caps.effort_options = menu;
            }
        }

        let gate = self.bridge_effort_gate(session_id, &model_id);
        // grok 桥 + 表菜单：菜单就是该模型的档位域，reassert/夹值都按它来
        // （grok 对 config 表模型不广告 `_meta` 菜单，effort_options 不会
        // 自己长出来）。
        if let BridgeEffortGate::Menu(menu) = &gate {
            caps.effort_options = menu
                .iter()
                .map(|id| ModeDef {
                    id: id.clone(),
                    label: id.clone(),
                    description: None,
                })
                .collect();
        }

        let desired = effort_for_model(&caps, &model_id, &gate);
        if self.session_codex_engine_bound(session_id) {
            // Shared Codex cannot session/set_model; pin the level on the alias.
            if let Some(effort) = desired.as_deref() {
                let agent_of_session = self
                    .session_agents
                    .lock()
                    .ok()
                    .and_then(|map| map.get(session_id).cloned());
                crate::model_bridge::sync_codex_engine_alias(
                    session_id,
                    agent_of_session.as_deref(),
                    Some(model_id.as_str()),
                    Some(effort),
                );
                caps.current_effort_id = Some(effort.to_string());
                caps.current_effort = effort.parse().ok();
                if let Ok(mut map) = self.capabilities.lock() {
                    map.insert(session_id.to_string(), caps);
                }
            }
            return;
        }
        let current = caps.current_effort_id.clone();
        let already_sent_with_model = process.config_option_unsupported.load(Ordering::Relaxed);

        if let Some(effort) = desired {
            if current.as_deref() != Some(effort.as_str()) && !already_sent_with_model {
                let sent =
                    send_effort_for_model(process, agent_session_id, &caps, &model_id, &effort);
                if let Err(error) = sent {
                    crate::debug_log::append(
                        "acp",
                        "warn",
                        session_id,
                        "clamp effort after model switch failed",
                        Some(&error),
                    );
                } else {
                    caps.current_effort_id = Some(effort.clone());
                    caps.current_effort = effort.parse().ok();
                }
            } else if current.as_deref() != Some(effort.as_str()) && already_sent_with_model {
                // Legacy set_model already carried the clamped level.
                caps.current_effort_id = Some(effort.clone());
                caps.current_effort = effort.parse().ok();
            }
        }

        if let Ok(mut map) = self.capabilities.lock() {
            map.insert(session_id.to_string(), caps);
        }
    }

    /// Pre-v2 ACP per-knob RPCs, used when `session/set_config_option` is absent.
    ///
    /// Grok exposes exactly these: `session/set_mode` for plan/execute, and
    /// `session/set_model` for both the model and (via `_meta.reasoningEffort`)
    /// the reasoning level.
    fn legacy_set_config(
        &self,
        process: &Arc<AcpProcess>,
        agent_session_id: &str,
        session_id: &str,
        update: &ConfigUpdate,
    ) -> Result<Value, String> {
        match update.target {
            ConfigTarget::Mode => {
                let mode_id = update
                    .value
                    .as_str()
                    .ok_or_else(|| "Mode id must be a string".to_string())?;
                let agent = self
                    .session_agents
                    .lock()
                    .ok()
                    .and_then(|map| map.get(session_id).cloned())
                    .unwrap_or_default();
                let ids = if agent == "grok-build" || agent == "grok" {
                    grok_mode_ids_to_try(mode_id)
                } else {
                    vec![mode_id.to_string()]
                };
                let last = ids.len().saturating_sub(1);
                let mut last_error = None;
                for (i, id) in ids.iter().enumerate() {
                    let params = json!({ "sessionId": agent_session_id, "modeId": id });
                    let result = if i == last {
                        request(process, "session/set_mode", params)
                    } else {
                        request_quiet(process, "session/set_mode", params)
                    };
                    match result {
                        Ok(value) => return Ok(value),
                        Err(error) if i < last && is_unknown_mode_id(&error) => {
                            last_error = Some(error);
                        }
                        Err(error) => return Err(error),
                    }
                }
                Err(last_error.unwrap_or_else(|| format!("unknown mode id: {mode_id}")))
            }
            ConfigTarget::Model => {
                let model_id = update
                    .value
                    .as_str()
                    .ok_or_else(|| "Model id must be a string".to_string())?;
                let caps = self.get_capabilities(session_id);
                let gate = self.bridge_effort_gate(session_id, model_id);
                let effort = caps
                    .as_ref()
                    .and_then(|c| effort_for_model(c, model_id, &gate));
                let wire_id = caps
                    .as_ref()
                    .map(|c| wire_model_id(c, model_id, effort.as_deref()))
                    .unwrap_or_else(|| model_id.to_string());
                let mut params = json!({
                    "sessionId": agent_session_id,
                    "modelId": wire_id,
                });
                // A bare set_model snaps effort back to the model default, which
                // would leave the Effort chip claiming a level the agent dropped.
                // Re-assert whatever the session is on — gated on what it advertised.
                // Codex encodes that level in `model[effort]` already (`wire_model_id`);
                // Grok still needs `_meta.reasoningEffort` on the bare id.
                if caps.as_ref().map_or(true, |c| !c.effort_in_model_id) {
                    if let Some(effort) = effort {
                        params["_meta"] = json!({ "reasoningEffort": effort });
                    }
                }
                request(process, "session/set_model", params)
            }
            ConfigTarget::Effort => {
                // Effort rides along with the model on this transport, so we need
                // whatever model the session is on right now.
                let caps = self.get_capabilities(session_id);
                let model_id = caps
                    .as_ref()
                    .and_then(|c| c.current_model.clone())
                    .or_else(|| {
                        caps.as_ref()
                            .and_then(|c| c.models.first().map(|m| m.id.clone()))
                    })
                    .ok_or_else(|| {
                        "Cannot set effort: no current model known for this session".to_string()
                    })?;
                let mut effort = update
                    .value
                    .as_str()
                    .map(str::to_string)
                    .or_else(|| update.value.as_f64().map(numeric_effort_to_level))
                    .ok_or_else(|| "Effort must be a string level or number".to_string())?;
                if let Some(caps) = self.get_capabilities(session_id) {
                    effort = clamp_effort_id(&caps, &model_id, &effort);
                }
                // 桥接模型按门控：grok 无菜单表不带 effort（bare set_model，
                // 模型切换照常生效——grok 对这类模型任何值都拒）；写了菜单的
                // 引擎桥带，且值先夹进菜单（grok 按表校验）。
                let gate = self.bridge_effort_gate(session_id, &model_id);
                if let BridgeEffortGate::Menu(_) = gate {
                    effort = gate.clamp(&effort);
                }
                let wire_id = caps
                    .as_ref()
                    .map(|c| wire_model_id(c, &model_id, Some(&effort)))
                    .unwrap_or_else(|| model_id.clone());
                let mut params = json!({
                    "sessionId": agent_session_id,
                    "modelId": wire_id,
                });
                // A bare set_model snaps effort back to the model default, which
                // would leave the Effort chip claiming a level the agent dropped.
                // Re-assert whatever the session is on — gated on what it advertised.
                // Codex encodes that level in `model[effort]` already (`wire_model_id`);
                // Grok still needs `_meta.reasoningEffort` on the bare id.
                let gate_allows_effort = !matches!(gate, BridgeEffortGate::NoMenu);
                if caps.as_ref().map_or(true, |c| {
                    !c.effort_in_model_id && gate_allows_effort
                }) {
                    params["_meta"] = json!({ "reasoningEffort": effort });
                }
                request(process, "session/set_model", params)
            }
            ConfigTarget::Other | ConfigTarget::Permission | ConfigTarget::Speed => Err(format!(
                "Agent does not support session/set_config_option, and \"{}\" has no legacy equivalent",
                update.config_id.as_deref().unwrap_or("(unknown)")
            )),
        }
    }

    /// Resolve a UI-gated `session/request_permission` **or** elicitation approval.
    pub fn respond_permission(&self, request_id: &str, option_id: &str) -> Result<(), String> {
        // Prefer classic ACP permission waiters.
        let classic = {
            let mut map = self
                .permissions
                .lock()
                .map_err(|_| "Permission lock poisoned".to_string())?;
            map.remove(request_id)
        };
        if let Some(pending) = classic {
            // 回传 optionLabel：agent 端可据此校验用户选的确实是菜单里的选项。
            let option_label = pending
                .options
                .as_array()
                .and_then(|options| {
                    options.iter().find(|o| {
                        o.get("optionId")
                            .or_else(|| o.get("option_id"))
                            .and_then(Value::as_str)
                            == Some(option_id)
                    })
                })
                .and_then(|o| o.get("name").and_then(Value::as_str));
            let mut outcome = serde_json::json!({
                "outcome": "selected",
                "optionId": option_id
            });
            if let Some(label) = option_label {
                outcome["optionLabel"] = serde_json::json!(label);
            }
            write_response(
                &pending.process,
                pending.rpc_id,
                json!({ "outcome": outcome }),
            );
            return Ok(());
        }

        // Codex elicitation approval-style (same permission card UI).
        let elic = {
            let mut map = self
                .elicitations
                .lock()
                .map_err(|_| "Elicitation lock poisoned".to_string())?;
            map.remove(request_id)
        };
        let Some(pending) = elic else {
            return Err(format!(
                "Unknown or expired permission request: {request_id}"
            ));
        };
        if pending.kind != "approval" {
            // Put back if user hit wrong responder — re-insert
            if let Ok(mut map) = self.elicitations.lock() {
                map.insert(request_id.to_string(), pending);
            }
            return Err(format!(
                "Elicitation {request_id} is not approval-style; use respond_question"
            ));
        }
        let approval = crate::elicitation::approval_from_stored(&pending.stored)
            .ok_or_else(|| "Corrupt elicitation approval state".to_string())?;
        write_response(
            &pending.process,
            pending.rpc_id,
            crate::elicitation::build_approval_response(&approval, option_id),
        );
        Ok(())
    }

    /// Resolve `_x.ai/ask_user_question` **or** elicitation questions form.
    ///
    /// Grok: internally-tagged `outcome`. Elicitation: `{ action, content }`.
    /// UI sends `answers` as `[{ question, selected: string[] }]`.
    pub fn respond_question(
        &self,
        request_id: &str,
        answers: Value,
        declined: bool,
    ) -> Result<(), String> {
        let classic = {
            let mut map = self
                .questions
                .lock()
                .map_err(|_| "Question lock poisoned".to_string())?;
            map.remove(request_id)
        };
        if let Some(pending) = classic {
            write_response(
                &pending.process,
                pending.rpc_id,
                question_answer_response(&pending.antigravity_options, &answers, declined),
            );
            return Ok(());
        }

        let elic = {
            let mut map = self
                .elicitations
                .lock()
                .map_err(|_| "Elicitation lock poisoned".to_string())?;
            map.remove(request_id)
        };
        let Some(pending) = elic else {
            return Err(format!("Unknown or expired question request: {request_id}"));
        };
        if pending.kind != "questions" {
            if let Ok(mut map) = self.elicitations.lock() {
                map.insert(request_id.to_string(), pending);
            }
            return Err(format!(
                "Elicitation {request_id} is not questions-style; use respond_permission"
            ));
        }
        let questions = crate::elicitation::questions_from_stored(&pending.stored)
            .ok_or_else(|| "Corrupt elicitation questions state".to_string())?;
        write_response(
            &pending.process,
            pending.rpc_id,
            crate::elicitation::build_questions_response(&questions, &answers, declined),
        );
        Ok(())
    }

    /// Resolve Grok `_x.ai/exit_plan_mode` (plan approval card).
    ///
    /// `decision`: `"approve"` | `"request_changes"` | `"abandon"`.
    /// Response wire (Codeg / Grok 0.2.111):
    /// `{ "outcome": "approved"|"keep_planning"|"abandoned", "feedback": "…" }`.
    /// Field is `outcome` (NOT `decision`). Unknown outcomes keep plan mode.
    pub fn respond_plan_approval(
        &self,
        request_id: &str,
        decision: &str,
        feedback: Option<String>,
    ) -> Result<(), String> {
        let pending = {
            let mut map = self
                .plan_approvals
                .lock()
                .map_err(|_| "Plan approval lock poisoned".to_string())?;
            map.remove(request_id)
                .ok_or_else(|| format!("Unknown or expired plan approval request: {request_id}"))?
        };
        write_response(
            &pending.process,
            pending.rpc_id,
            build_exit_plan_mode_response(decision, feedback.as_deref()),
        );
        Ok(())
    }

    /// Grok account billing / weekly credit usage (`_x.ai/billing`).
    ///
    /// This is what the TUI `/usage` panel shows (creditUsagePercent + period end).
    /// It is a pager/shell extension, not `session/set_config_option`, and is
    /// only available while a live ACP process is up.
    pub fn probe_billing(&self, session_id: &str) -> Result<Value, String> {
        let process = self.process(session_id)?;
        // Quiet: missing method on non-Grok agents must not flash "Agent error".
        request_quiet(&process, "_x.ai/billing", json!({}))
    }

    /// Fire `session/prompt` and return immediately so the UI can stream
    /// `session/update` events (thinking / tool_call / message chunks) live.
    /// Turn completion arrives later as a dedicated `turn/complete` acp-event
    /// (only for this prompt's JSON-RPC id — never for set_config echoes).
    ///
    /// `image_paths` are absolute filesystem paths; each is read, base64-encoded,
    /// and sent as an ACP `ContentBlock::Image` before the text block (when the
    /// agent advertised image prompt capability; otherwise images are skipped
    /// with a log line and the text still goes through).
    pub fn send_prompt(
        &self,
        session_id: &str,
        text: String,
        image_paths: Vec<String>,
        file_paths: Vec<String>,
    ) -> Result<Value, String> {
        self.send_prompt_from(session_id, text, image_paths, file_paths, None)
    }

    /// A prompt Marionette itself sends (a finished worker waking its parent,
    /// staff work). No composer click precedes it, so the page is told with
    /// `turn/start`; without it the dialog kept looking idle until the agent
    /// happened to write text.
    pub fn send_host_prompt(&self, session_id: &str, text: String) -> Result<Value, String> {
        self.send_relayed_prompt(session_id, text, json!({}))
    }

    /// A host prompt whose `turn/start` also carries the card the page shows
    /// for it (`links.rs`: `{ text, relay }`). Same event, same queue, so the
    /// card is journaled and lands before the answer.
    pub fn send_relayed_prompt(
        &self,
        session_id: &str,
        text: String,
        mut start: Value,
    ) -> Result<Value, String> {
        start["source"] = json!("host");
        self.send_prompt_from(session_id, text, Vec::new(), Vec::new(), Some(start))
    }

    /// Alive, and already given a prompt in this process. Before that the page
    /// still owes the agent this dialog's history.
    pub fn is_primed(&self, session_id: &str) -> bool {
        self.process(session_id)
            .map(|p| p.memory_card_sent.load(Ordering::Relaxed))
            .unwrap_or(false)
    }

    fn send_prompt_from(
        &self,
        session_id: &str,
        text: String,
        image_paths: Vec<String>,
        file_paths: Vec<String>,
        host_start: Option<Value>,
    ) -> Result<Value, String> {
        let host = host_start.is_some();
        let process = self.process(session_id)?;
        // Fail closed before anything else: a codex session bound to an engine
        // model must never reach the agent on its native provider.
        self.ensure_codex_bridge_ready(session_id, &process)?;
        let agent_session_id = process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())?
            .clone()
            .ok_or_else(|| "ACP session is not initialized".to_string())?;

        // Codeg concurrency gate: one prompt turn per connection. A second
        // send while the first is still open would race responses and make
        // "running" untrustworthy again.
        if process.cancelling_prompt_id.load(Ordering::SeqCst) != 0 {
            return Err(
                "A turn is already in flight on this session (the cancelled turn is still winding down)"
                    .into(),
            );
        }
        if process.in_flight_prompt_id.load(Ordering::SeqCst) != 0 {
            return Err("A turn is already in flight on this session — interrupt it first".into());
        }

        let caps = self.get_capabilities(session_id);
        let images_ok = caps.as_ref().map(|c| c.prompt_image).unwrap_or(false);
        let local_file_upload = process.local_file_upload.load(Ordering::Relaxed);

        let mut prompt_blocks: Vec<Value> = Vec::new();
        let mut image_count = 0usize;
        // 跨 agent 共享记忆：每个会话进程的首条 prompt 前注入一次记忆卡。
        // 放在最前，阅读顺序是「记忆 → 图片 → 用户的话」。
        // 斜杠 prompt（Grok /always-approve 静默回放等 agent 本体命令）不注入、
        // 也不消耗首条标记：记忆卡拼在前面后整条消息不以 / 开头，Grok 不再按
        // 内置命令拦截，会为它真跑一轮模型（点一下 Always approve 就自己开跑）。
        let prompt_is_slash = text.trim_start().starts_with('/');
        if !prompt_is_slash && !process.memory_card_sent.swap(true, Ordering::Relaxed) {
            if let Some(card) = crate::memory::compose_card() {
                prompt_blocks.push(json!({ "type": "text", "text": card }));
            }
        }
        if !image_paths.is_empty() {
            if images_ok {
                for path in &image_paths {
                    match load_image_content_block(path) {
                        Ok(block) => {
                            prompt_blocks.push(block);
                            image_count += 1;
                        }
                        Err(err) => {
                            // Web uploads must be all-or-nothing: never send the
                            // text after silently dropping an unreadable image.
                            if local_file_upload {
                                return Err(crate::ts!(
                                    "图片附件读取失败，消息未发送：{err}",
                                    "Failed to read an image attachment; message not sent: {err}"
                                ));
                            }
                            crate::debug_log::append(
                                "acp",
                                "warn",
                                session_id,
                                "skip image in prompt",
                                Some(&format!("{path}: {err}")),
                            );
                        }
                    }
                }
            } else {
                crate::debug_log::append(
                    "acp",
                    "warn",
                    session_id,
                    "agent has no image prompt capability — sending text only",
                    Some(&format!("droppedImages={}", image_paths.len())),
                );
            }
        }
        if !text.is_empty() {
            prompt_blocks.push(json!({ "type": "text", "text": text }));
        }
        if prompt_blocks.is_empty() && !(local_file_upload && !file_paths.is_empty()) {
            return Err("Empty prompt (no text and no images)".into());
        }

        let id = process.next_id.fetch_add(1, Ordering::Relaxed);
        // Latch before write so a fast agent response cannot race past an
        // empty in_flight and be misclassified as a non-turn RPC. CAS so a
        // concurrent send loses cleanly instead of overwriting.
        if process
            .in_flight_prompt_id
            .compare_exchange(0, id, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("A turn is already in flight on this session — interrupt it first".into());
        }
        let mut prompt_params = json!({
            "sessionId": agent_session_id,
            "prompt": prompt_blocks,
        });
        if local_file_upload && !file_paths.is_empty() {
            prompt_params["_meta"] = json!({ "marionette.attachments": file_paths });
        }
        // Queued before the write: the answer's events must come after it.
        if let Some(start) = host_start {
            let _ = queue_event(
                session_id,
                UiEvent {
                    kind: "status".to_string(),
                    method: Some("turn/start".to_string()),
                    data: start,
                },
            );
        }
        // No pending waiter: response is still emitted on the event bus in read_stdout.
        if let Err(err) = write_message(
            &process,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "session/prompt",
                "params": prompt_params
            }),
        ) {
            // Only clear if we still own this turn (cancel may have taken it).
            let _ = process.in_flight_prompt_id.compare_exchange(
                id,
                0,
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
            if host {
                emit_turn_complete_for_session(
                    session_id,
                    "error",
                    "error",
                    json!({ "source": "host", "message": err.clone() }),
                );
            }
            return Err(err);
        }
        // Cancel raced after CAS but before/during write: UI already has
        // turn/complete(cancelled); re-issue cancel so the agent does not keep
        // a zombie turn we no longer track.
        if process.in_flight_prompt_id.load(Ordering::SeqCst) != id {
            let _ = notify(
                &process,
                "session/cancel",
                json!({ "sessionId": agent_session_id }),
            );
            crate::debug_log::append(
                "acp",
                "warn",
                session_id,
                "session/prompt wrote after cancel — re-issued session/cancel",
                Some(&format!("rpcId={id}")),
            );
            return Ok(json!({
                "accepted": true,
                "id": id,
                "images": image_count,
                "cancelledDuringSend": true
            }));
        }
        crate::debug_log::append(
            "acp",
            "info",
            session_id,
            "session/prompt sent (async stream)",
            Some(&format!(
                "rpcId={id} chars={} images={image_count}",
                text.len()
            )),
        );
        Ok(json!({ "accepted": true, "id": id, "images": image_count }))
    }

    /// Create a terminal owned by Marionette itself rather than an agent
    /// session (P1-14 user-owned project actions).
    ///
    /// `owner` must be a synthetic id such as `project-action:<projectId>`.
    /// Even when that id is passed as the ACP session id, no agent session,
    /// permission mode, or always-approve setting is consulted: this is a
    /// direct user-requested process in the shared terminal host.
    pub fn create_user_terminal(
        &self,
        owner: &str,
        cwd: &str,
        command: &str,
        args: &[String],
    ) -> Result<String, String> {
        let params = json!({
            "command": command,
            "args": args,
            "cwd": cwd,
        });
        let value = self
            .terminals
            .handle("terminal/create", &params, owner, None)
            .map_err(|err| err.message().to_string())?;
        value
            .get("terminalId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| "terminal/create returned no terminalId".to_string())
    }

    /// Snapshot of one terminal created by [`AcpService::create_user_terminal`].
    /// Used by the project-action run command to poll exit status and output.
    pub fn user_terminal_snapshot(&self, terminal_id: &str) -> Result<Value, String> {
        self.terminals
            .handle(
                "terminal/output",
                &json!({ "terminalId": terminal_id }),
                "",
                None,
            )
            .map_err(|err| err.message().to_string())
    }

    /// 后台任务面板：terminal 宿主快照（create 过的全部条目，含已结束未清理的）。
    pub fn list_terminals(&self) -> Vec<serde_json::Value> {
        self.terminals.list_running()
    }

    pub fn terminal_outputs(&self) -> Vec<serde_json::Value> {
        self.terminals.output_snapshots()
    }

    /// 后台任务面板：按 UI 侧 terminalId 终止（保留条目与退出码，等同 terminal/kill）。
    pub fn kill_terminal(
        &self,
        terminal_id: &str,
    ) -> Result<(), crate::terminal_runtime::TerminalError> {
        self.terminals.kill_by_id(terminal_id)
    }

    pub fn cancel(&self, session_id: &str) -> Result<(), String> {
        let process = self.process(session_id)?;
        let agent_session_id = process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())?
            .clone()
            .ok_or_else(|| "ACP session is not initialized".to_string())?;
        // Codeg: free the client immediately — do not wait for the agent to
        // honour session/cancel (it may hang inside a tool). Clear in-flight
        // but remember the cancelled prompt until its response arrives, and
        // emit turn/complete so the UI leaves Working immediately.
        let cancelled_prompt_id = take_in_flight_prompt_id(&process.in_flight_prompt_id);
        if let Some(id) = cancelled_prompt_id {
            process.cancelling_prompt_id.store(id, Ordering::SeqCst);
        }
        if let Err(error) = notify(
            &process,
            "session/cancel",
            json!({ "sessionId": agent_session_id }),
        ) {
            if let Some(id) = cancelled_prompt_id {
                let _ = process.cancelling_prompt_id.compare_exchange(
                    id,
                    0,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                );
            }
            return Err(error);
        }
        if let Some(id) = cancelled_prompt_id {
            // Best-effort: we need the AppHandle to emit. cancel is invoked
            // from commands without app in AcpService — use a deferred path
            // via the registered emitter if present.
            emit_turn_complete_for_session(
                session_id,
                "response",
                "cancelled",
                json!({ "source": "session/cancel", "promptId": id }),
            );
        }
        Ok(())
    }

    pub fn stop(&self, session_id: &str) -> Result<(), String> {
        // Unpark exit_plan_mode / questions / permissions BEFORE killing the
        // process so keep_planning can still flush on stdin (Codeg: disconnect
        // mid-approval must not look like approve).
        self.drop_pending_for_session(session_id);

        let process = self
            .sessions
            .lock()
            .map_err(|_| "ACP session lock poisoned".to_string())?
            .remove(session_id);
        let _ = self
            .capabilities
            .lock()
            .map(|mut map| map.remove(session_id));
        let _ = self
            .session_agents
            .lock()
            .map(|mut map| map.remove(session_id));
        if let Some(process) = process {
            process.intentional_stop.store(true, Ordering::SeqCst);
            // End any open turn before kill so listeners do not wait forever.
            if take_in_flight_prompt_id(&process.in_flight_prompt_id).is_some() {
                emit_turn_complete_for_session(
                    session_id,
                    "response",
                    "cancelled",
                    json!({ "source": "process/stop" }),
                );
            }
            // Kill any agent-owned shells before the agent process itself.
            if let Ok(guard) = process.agent_session_id.lock() {
                if let Some(agent_sid) = guard.as_deref() {
                    self.terminals.release_all_for_agent(agent_sid);
                }
            }
            let mut child = process
                .child
                .lock()
                .map_err(|_| "ACP child lock poisoned".to_string())?;
            let _ = child.kill();
            let _ = child.wait();
            drop(child);
            // Close the session job → KILL_ON_JOB_CLOSE takes down the whole
            // tree (grandchildren included). Belt and braces with the kill
            // above; idempotent when Drop runs later.
            #[cfg(target_os = "windows")]
            if let Some(job) = process.job.as_ref() {
                job.terminate();
            }
            // Antigravity: the tree is gone — its %TEMP% redirect dir can go
            // too (doing this before the kill would race the bootloader's
            // own unpacking into a deleted directory).
            if let Some(scratch) = process.scratch_dir.as_ref() {
                crate::antigravity_support::cleanup_scratch(scratch);
            }
        }
        self.terminals.clear_session(session_id);
        // Universal-plugin children belong to the session, not the agent
        // process — stop() is one of the two teardown points (the other is
        // the stdout-EOF path in read_stdout).
        crate::plugin_host::release_session(session_id);
        // Dropping the sender lets the dispatch thread flush its backlog and
        // exit. Done here rather than in the reader's teardown so a restart
        // cannot race and unregister the *new* session's queue.
        unregister_emitter(session_id);
        Ok(())
    }

    /// Drop UI-gated waiters for this session (see `drop_ui_pending_for_session`).
    fn drop_pending_for_session(&self, session_id: &str) {
        drop_ui_pending_for_session(
            session_id,
            &self.plan_approvals,
            &self.questions,
            &self.permissions,
            &self.elicitations,
        );
    }

    /// Council executor 用:该会话是否无进行中的 prompt turn(进程
    /// 缺席视为空闲——已死无需再等)。
    pub fn turn_idle(&self, session_id: &str) -> bool {
        self.process(session_id)
            .map(|p| p.in_flight_prompt_id.load(Ordering::SeqCst) == 0)
            .unwrap_or(true)
    }

    /// 阻塞等待当前 turn 完成(200ms 轮询;超时返回 false)。Council
    /// 执行器按步等待 agent 回合;复用 in-flight 计数而不是事件订阅,
    /// 保持 executor 与前端事件管线解耦。
    pub fn wait_turn_idle(&self, session_id: &str, timeout: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        while std::time::Instant::now() < deadline {
            if self.turn_idle(session_id) {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        self.turn_idle(session_id)
    }

    fn process(&self, session_id: &str) -> Result<Arc<AcpProcess>, String> {
        self.sessions
            .lock()
            .map_err(|_| "ACP session lock poisoned".to_string())?
            .get(session_id)
            .cloned()
            .ok_or_else(|| "ACP session is not running".to_string())
    }
}

/// Which session knob an update is aiming at.
///
/// Needed because the pre-v2 ACP methods (`session/set_mode`, `session/set_model`)
/// are *per-knob* RPCs, so a `session/set_config_option` rejection can only be
/// retried if we still know what the config id meant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConfigTarget {
    Model,
    Mode,
    Effort,
    Permission,
    /// Speed tier (Codex Fast / Ultrafast). Boolean config option.
    Speed,
    Other,
}

/// Which knob a wire config id names, using the same classifier as the parser.
///
/// One classifier for both directions on purpose: an id this app accepts as
/// "the model select" while setting must be the same id it parsed as the model
/// select, or a patch lands on a knob nobody parsed.
fn config_target_for_id(id: &str) -> ConfigTarget {
    match knob_by_id(id) {
        Some(ConfigKnob::Model) => ConfigTarget::Model,
        Some(ConfigKnob::Mode) => ConfigTarget::Mode,
        Some(ConfigKnob::Effort) => ConfigTarget::Effort,
        Some(ConfigKnob::Permission) => ConfigTarget::Permission,
        Some(ConfigKnob::Speed) => ConfigTarget::Speed,
        None => ConfigTarget::Other,
    }
}

#[derive(Debug, Clone)]
struct ConfigUpdate {
    target: ConfigTarget,
    /// `None` = the agent advertised no config option for this knob, so only the
    /// legacy per-knob RPC can carry it. Never invent an id here: sending a
    /// fabricated `effort` makes Claude answer "Unknown config option: effort".
    config_id: Option<String>,
    value: Value,
}

fn expand_config_updates(
    config: &Value,
    caps: Option<&CapabilitySnapshot>,
) -> Result<Vec<ConfigUpdate>, String> {
    let obj = config
        .as_object()
        .ok_or_else(|| "Config update must be a JSON object".to_string())?;

    if let (Some(config_id), Some(value)) = (obj.get("configId"), obj.get("value")) {
        let id = config_id
            .as_str()
            .ok_or_else(|| "configId must be a string".to_string())?
            .to_string();
        let target = config_target_for_id(&id);
        return Ok(vec![ConfigUpdate {
            target,
            config_id: Some(id),
            value: value.clone(),
        }]);
    }

    let mut updates = Vec::new();
    if let Some(model) = obj.get("model") {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Model,
            config_id: Some(
                caps.and_then(|c| c.model_config_id.clone())
                    .unwrap_or_else(|| "model".to_string()),
            ),
            value: model.clone(),
        });
    }
    if let Some(mode) = obj.get("mode") {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Mode,
            config_id: Some(
                caps.and_then(|c| c.mode_config_id.clone())
                    .unwrap_or_else(|| "mode".to_string()),
            ),
            value: mode.clone(),
        });
    }
    // `effortId` (string level) and `thinkingEffort` (0..1) are the same knob.
    if let Some(effort) = obj.get("effortId").or_else(|| obj.get("thinkingEffort")) {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Effort,
            // Absent id is legal: Grok carries effort on session/set_model instead.
            config_id: caps.and_then(|c| c.effort_config_id.clone()),
            value: effort.clone(),
        });
    }
    // File permission / sandbox level. No legacy equivalent exists, so an agent
    // that advertises no such option gets a clear error rather than a silent
    // no-op — this is the one knob where pretending would be unsafe.
    if let Some(permission) = obj.get("permission") {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Permission,
            config_id: caps.and_then(|c| c.permission_config_id.clone()),
            value: permission.clone(),
        });
    }
    // Speed tier (Codex Fast / Ultrafast). Only ids the agent advertised for
    // this model are ever sent: a fabricated `fast-mode` would come back -32602
    // with a chip that flipped for nothing. `null` / empty = back to standard,
    // which means turning off every tier that is currently advertised.
    if let Some(speed) = obj.get("speed") {
        let tier = speed.as_str().map(str::trim).filter(|s| !s.is_empty());
        match tier {
            Some(tier) => {
                let option = caps.and_then(|c| {
                    c.speed_options
                        .iter()
                        .find(|o| o.id.eq_ignore_ascii_case(tier))
                });
                let Some(option) = option else {
                    return Err(format!(
                        "This model does not advertise a \"{tier}\" speed"
                    ));
                };
                updates.push(ConfigUpdate {
                    target: ConfigTarget::Speed,
                    config_id: Some(option.config_id.clone()),
                    value: Value::Bool(true),
                });
            }
            None => {
                if let Some(caps) = caps {
                    for option in &caps.speed_options {
                        updates.push(ConfigUpdate {
                            target: ConfigTarget::Speed,
                            config_id: Some(option.config_id.clone()),
                            value: Value::Bool(false),
                        });
                    }
                }
            }
        }
    }
    Ok(updates)
}

/// True when the agent does not implement the method at all (JSON-RPC -32601),
/// as opposed to rejecting the value we sent.
fn is_method_not_found(error: &str) -> bool {
    error.contains("-32601") || error.to_lowercase().contains("method not found")
}

/// JSON-RPC -32602 Invalid params: the agent knows the method but not this
/// option (or not this value). Grok ≥ 1.0 implements `session/set_config_option`
/// and answers this for a config id it never advertised.
fn is_invalid_params(error: &str) -> bool {
    error.contains("-32602") || error.to_lowercase().contains("invalid params")
}

/// Grok 1.0.89 renamed execute from `build` to `default`. Try both.
fn grok_mode_ids_to_try(requested: &str) -> Vec<String> {
    match requested.trim().to_ascii_lowercase().as_str() {
        "build" | "default" => vec!["default".into(), "build".into()],
        _ => vec![requested.to_string()],
    }
}

fn is_unknown_mode_id(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("unknown mode id") || lower.contains("unknown mode")
}

/// Grok's per-model effort gate: the write came back
/// `-32602 … "does not support reasoning effort"`. Distinct from a bad value,
/// which grok words `unknown reasoning_effort value`.
fn is_effort_reject_error(error: &str) -> bool {
    error.contains("does not support reasoning effort")
}

/// Did the agent already reject effort writes for this model?
fn effort_write_rejected(caps: &CapabilitySnapshot, model: Option<&str>) -> bool {
    model.is_some_and(|m| caps.effort_reject_models.iter().any(|x| x == m))
}

/// Wire params for one `session/set_config_option`.
///
/// ACP v1 has two value forms: the string-id form (`{value: "high"}`) and the
/// boolean form, which additionally requires `type: "boolean"`. Sending a bool
/// without the discriminator answers -32602 ("expected string") — probed
/// 2026-12-14 against codex-acp 2.14.1 for `fast-mode`.
fn config_option_params(agent_session_id: &str, config_id: &str, value: &Value) -> Value {
    let mut params = json!({
        "sessionId": agent_session_id,
        "configId": config_id,
        "value": value,
    });
    if value.is_boolean() {
        params["type"] = json!("boolean");
    }
    params
}

/// Did the agent advertise this config id for the knob?
///
/// Only an *invented* id may fall back to the legacy per-knob RPC on Invalid
/// params: an advertised id failing that way is a bad value, which must surface.
fn config_id_is_advertised(
    caps: Option<&CapabilitySnapshot>,
    target: ConfigTarget,
    config_id: &str,
) -> bool {
    let advertised = match target {
        ConfigTarget::Model => caps.and_then(|c| c.model_config_id.as_deref()),
        ConfigTarget::Mode => caps.and_then(|c| c.mode_config_id.as_deref()),
        ConfigTarget::Effort => caps.and_then(|c| c.effort_config_id.as_deref()),
        ConfigTarget::Permission => caps.and_then(|c| c.permission_config_id.as_deref()),
        ConfigTarget::Speed => return caps
            .is_some_and(|c| c.speed_options.iter().any(|o| o.config_id == config_id)),
        ConfigTarget::Other => None,
    };
    advertised == Some(config_id)
}

/// Collapse a 0..1 UI strength onto the discrete levels legacy agents accept.
fn numeric_effort_to_level(n: f64) -> String {
    if n <= 0.25 {
        "low".to_string()
    } else if n >= 0.75 {
        "high".to_string()
    } else {
        "medium".to_string()
    }
}

/// The level to re-assert when a bare `session/set_model` would otherwise snap
/// effort back to the model's default.
///
/// The menu is per model and wider than the old low/medium/high trio (a custom
/// Grok catalog entry publishes `none` … `max`), so the session's own advertised
/// list is the gate. An empty list means the harness published no menu at all,
/// where the historical trio is all we ever sent.
fn reassertable_effort(caps: &CapabilitySnapshot) -> Option<String> {
    caps.current_effort_id.clone().filter(|id| {
        if id.is_empty() {
            return false;
        }
        // Codex encoded this level in `model[effort]`; keep it across a switch
        // even when the catalog did not publish a menu (xhigh is not in the
        // historical low/medium/high trio).
        if caps.effort_in_model_id {
            return true;
        }
        if caps.effort_options.is_empty() {
            matches!(id.as_str(), "low" | "medium" | "high")
        } else {
            caps.effort_options.iter().any(|o| &o.id == id)
        }
    })
}

/// 跨用桥原生模型 id（引擎目录经各 agent 的托管 provider 广告的形态）：
/// grok / opencode `marionette/<id>`、dsh `marionette::<provider/model>`、
/// zcode `marionette\<engineId>`。与前端 `errors.ts::isBridgeNativeModelId`
/// 同口径——改动两边要一起。
fn is_bridge_native_model_id(model_id: &str) -> bool {
    let id = model_id.trim();
    id.starts_with("marionette/")
        || id.starts_with("marionette::")
        || id.starts_with("marionette\\")
}

/// 桥接模型的 effort 门控（2026-11-13，grok 桥打通批）：
/// - [`BridgeEffortGate::NotBridge`]——非桥接 id，或桥接但**不是 grok** 会话
///   （dsh/zcode/opencode 的档位旋钮是会话级的，从不因模型拒收，走原逻辑；
///   5f796506 按前缀一刀切把它们的桥接档位也吞了，这里顺手还原）。
/// - [`BridgeEffortGate::NoMenu`]——grok 桥接但 owned 表没写菜单（preset
///   直连、旧版表）：维持 5f796506 的不发（grok 对无菜单模型任何值都回
///   -32602 "unknown reasoning_effort value"）。
/// - [`BridgeEffortGate::Menu`]——grok 引擎桥，owned 表带我们写的
///   `reasoning_efforts`（model_bridge 的 `GROK_BRIDGE_EFFORT_MENU`）：
///   grok 按表菜单校验放行，chat 请求体真带 `reasoning_effort`
///   （2026-11-13 echo 探针实测，grok 1.0.77）。
#[derive(Clone, Debug, PartialEq, Eq)]
enum BridgeEffortGate {
    NotBridge,
    NoMenu,
    Menu(Vec<String>),
}

impl BridgeEffortGate {
    /// The written menu's default level ("high"), or its first entry.
    fn default_effort(&self) -> Option<&str> {
        match self {
            BridgeEffortGate::Menu(menu) => menu
                .iter()
                .find(|id| id.as_str() == "high")
                .or_else(|| menu.first())
                .map(String::as_str),
            _ => None,
        }
    }

    /// Snap `effort` onto the written menu: a level outside it would draw
    /// grok's -32602 ("unknown reasoning_effort value").
    fn clamp(&self, effort: &str) -> String {
        match self {
            BridgeEffortGate::Menu(menu) if !menu.is_empty() => {
                if menu.iter().any(|id| id == effort) {
                    effort.to_string()
                } else {
                    self.default_effort().unwrap_or(effort).to_string()
                }
            }
            _ => effort.to_string(),
        }
    }
}

/// Effort to send when switching onto `model_id`.
///
/// Keep the session's current level when the target model advertises it;
/// otherwise the model's default. No per-model catalog (older harness, or a
/// session-wide effort select like DeepSeek Harness) falls back to
/// `reassertable_effort`.
///
/// 桥接模型按 [`BridgeEffortGate`] 分流（2026-11-13 起）：grok 桥 + owned
/// 表菜单 → 按菜单选档（grok 对 config 表模型不广告 `_meta` 菜单，我们写
/// 进表里的就是唯一真相）；grok 桥无菜单 → None（5f796506 行为：grok 对
/// 这类模型任何值都回 -32602）；非 grok 桥 / 非桥 → 原逻辑。
fn effort_for_model(
    caps: &CapabilitySnapshot,
    model_id: &str,
    gate: &BridgeEffortGate,
) -> Option<String> {
    if is_bridge_native_model_id(model_id) {
        return match gate {
            BridgeEffortGate::Menu(menu) if !menu.is_empty() => {
                if let Some(id) = caps.current_effort_id.as_deref() {
                    if menu.iter().any(|m| m == id) {
                        return Some(id.to_string());
                    }
                }
                gate.default_effort().map(str::to_string)
            }
            BridgeEffortGate::NoMenu => None,
            BridgeEffortGate::NotBridge | BridgeEffortGate::Menu(_) => {
                // 非 grok 桥（dsh/zcode/opencode）：会话级旋钮按广告走。
                if let Some(menu) = caps.model_effort_menus.get(model_id) {
                    if !menu.is_empty() {
                        if let Some(id) = caps.current_effort_id.as_deref() {
                            if menu.iter().any(|o| o.id == id) {
                                return Some(id.to_string());
                            }
                        }
                        return caps
                            .model_default_efforts
                            .get(model_id)
                            .cloned()
                            .or_else(|| menu.first().map(|o| o.id.clone()));
                    }
                }
                reassertable_effort(caps)
            }
        };
    }
    if let Some(menu) = caps.model_effort_menus.get(model_id) {
        if !menu.is_empty() {
            if let Some(id) = caps.current_effort_id.as_deref() {
                if menu.iter().any(|o| o.id == id) {
                    return Some(id.to_string());
                }
            }
            return caps
                .model_default_efforts
                .get(model_id)
                .cloned()
                .or_else(|| menu.first().map(|o| o.id.clone()));
        }
    }
    reassertable_effort(caps)
}

/// Snap `effort` onto a level `model_id` actually advertises.
///
/// Unknown ids become the model's default (then the first menu item). A
/// session with no per-model catalog returns `effort` unchanged — we never
/// invent a level the agent did not publish.
fn clamp_effort_id(caps: &CapabilitySnapshot, model_id: &str, effort: &str) -> String {
    let Some(menu) = caps.model_effort_menus.get(model_id) else {
        return effort.to_string();
    };
    if menu.is_empty() || menu.iter().any(|o| o.id == effort) {
        return effort.to_string();
    }
    caps.model_default_efforts
        .get(model_id)
        .cloned()
        .or_else(|| menu.first().map(|o| o.id.clone()))
        .unwrap_or_else(|| effort.to_string())
}

/// Push an effort level after a model switch that could not carry it.
fn send_effort_for_model(
    process: &Arc<AcpProcess>,
    agent_session_id: &str,
    caps: &CapabilitySnapshot,
    model_id: &str,
    effort: &str,
) -> Result<Value, String> {
    if let Some(config_id) = caps.effort_config_id.as_deref() {
        request_quiet(
            process,
            "session/set_config_option",
            json!({
                "sessionId": agent_session_id,
                "configId": config_id,
                "value": effort,
            }),
        )
    } else if caps.effort_in_model_id {
        request_quiet(
            process,
            "session/set_model",
            json!({
                "sessionId": agent_session_id,
                "modelId": wire_model_id(caps, model_id, Some(effort)),
            }),
        )
    } else {
        request_quiet(
            process,
            "session/set_model",
            json!({
                "sessionId": agent_session_id,
                "modelId": model_id,
                "_meta": { "reasoningEffort": effort },
            }),
        )
    }
}

/// Wire model id for `session/set_model`. Codex 2.x wants `base[effort]`;
/// Grok (and everyone else) wants the bare catalog id.
/// Engine share ids (`codex/gpt-6.1-terra`) must stay bare — Codex's catalog
/// after `providers/set` does not list them, and magpie members pin effort
/// with `:xhigh`, not `[xhigh]`.
fn wire_model_id(caps: &CapabilitySnapshot, model_id: &str, effort: Option<&str>) -> String {
    if caps.effort_in_model_id && !model_id.contains('/') {
        combine_model_effort_id(model_id, effort)
    } else {
        split_combined_model_id(model_id).0
    }
}

/// Model id of one `availableModels[]` entry (Grok uses `modelId`).
fn model_entry_id(entry: &Value) -> Option<&str> {
    entry
        .get("modelId")
        .or_else(|| entry.get("model_id"))
        .or_else(|| entry.get("id"))
        .and_then(Value::as_str)
}

/// Context ceiling one `availableModels[]` entry advertises, if any.
fn model_entry_context_size(entry: &Value) -> Option<u64> {
    for key in ["totalContextTokens", "contextWindow", "contextWindowTokens"] {
        if let Some(n) = entry
            .get("_meta")
            .and_then(|meta| meta.get(key))
            .and_then(Value::as_u64)
        {
            return Some(n);
        }
        if let Some(n) = entry.get(key).and_then(Value::as_u64) {
            return Some(n);
        }
    }
    None
}

/// Whether one `availableModels[]` entry says the model takes images, if it says anything.
///
/// ACP has no standard model-modality field, so this reads the shapes agents and model
/// catalogs actually use, on the entry and on its `_meta`: a boolean
/// (`supportsImage(s)` / `vision`), a modality list (`inputModalities`, `modalities`
/// as a list or `{ input: [...] }`), or `capabilities` (`image` / `vision` flag or an
/// `input` list). An empty list is "not said". There is no model-name table here.
pub(crate) fn model_entry_images(entry: &Value) -> Option<bool> {
    fn from_list(list: &[Value]) -> Option<bool> {
        let words: Vec<String> = list
            .iter()
            .filter_map(Value::as_str)
            .map(|s| s.to_ascii_lowercase())
            .collect();
        if words.is_empty() {
            None
        } else {
            Some(words.iter().any(|w| w == "image" || w == "images"))
        }
    }
    fn from_node(node: &Value) -> Option<bool> {
        for key in [
            "supportsImage",
            "supportsImages",
            "supports_image",
            "vision",
            "supportsVision",
        ] {
            if let Some(b) = node.get(key).and_then(Value::as_bool) {
                return Some(b);
            }
        }
        for key in ["inputModalities", "input_modalities"] {
            if let Some(found) = node
                .get(key)
                .and_then(Value::as_array)
                .and_then(|l| from_list(l))
            {
                return Some(found);
            }
        }
        if let Some(m) = node.get("modalities") {
            let list = m
                .as_array()
                .or_else(|| m.get("input").and_then(Value::as_array));
            if let Some(found) = list.and_then(|l| from_list(l)) {
                return Some(found);
            }
        }
        if let Some(caps) = node.get("capabilities") {
            for key in ["image", "images", "vision"] {
                if let Some(b) = caps.get(key).and_then(Value::as_bool) {
                    return Some(b);
                }
            }
            if let Some(found) = caps
                .get("input")
                .and_then(Value::as_array)
                .and_then(|l| from_list(l))
            {
                return Some(found);
            }
        }
        None
    }
    from_node(entry).or_else(|| entry.get("_meta").and_then(from_node))
}

/// Per-model "accepts images" flags from the `session/new` catalog, keyed by model id.
fn advertised_model_images(session_response: &Value) -> HashMap<String, bool> {
    let mut flags = HashMap::new();
    let Some(list) = session_response
        .get("models")
        .and_then(|models| {
            models
                .get("availableModels")
                .or_else(|| models.get("available_models"))
        })
        .and_then(Value::as_array)
    else {
        return flags;
    };
    for entry in list {
        if let (Some(id), Some(flag)) = (model_entry_id(entry), model_entry_images(entry)) {
            flags.insert(id.to_string(), flag);
        }
    }
    flags
}

/// Per-model context ceilings from the `session/new` catalog, keyed by model id.
fn advertised_model_context_sizes(session_response: &Value) -> HashMap<String, u64> {
    let mut sizes = HashMap::new();
    let Some(list) = session_response
        .get("models")
        .and_then(|models| {
            models
                .get("availableModels")
                .or_else(|| models.get("available_models"))
        })
        .and_then(Value::as_array)
    else {
        return sizes;
    };
    for entry in list {
        if let (Some(id), Some(size)) = (model_entry_id(entry), model_entry_context_size(entry)) {
            sizes.insert(id.to_string(), size);
        }
    }
    sizes
}

/// Reasoning menu of one `availableModels[]` entry (`_meta.reasoningEfforts`).
fn model_entry_effort_menu(entry: &Value) -> Vec<ModeDef> {
    let Some(levels) = entry
        .get("_meta")
        .and_then(|meta| {
            meta.get("reasoningEfforts")
                .or_else(|| meta.get("reasoning_efforts"))
        })
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut menu = Vec::new();
    for level in levels {
        let id = level
            .get("id")
            .or_else(|| level.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if id.is_empty() {
            continue;
        }
        let label = level
            .get("label")
            .or_else(|| level.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(id.as_str())
            .to_string();
        menu.push(ModeDef {
            id,
            label,
            description: level
                .get("description")
                .and_then(Value::as_str)
                .map(str::to_string),
        });
    }
    menu
}

/// Default effort of one catalog entry: `default: true` on a menu item, else
/// `_meta.reasoningEffort`.
fn model_entry_default_effort(entry: &Value) -> Option<String> {
    let meta = entry.get("_meta")?;
    if let Some(levels) = meta
        .get("reasoningEfforts")
        .or_else(|| meta.get("reasoning_efforts"))
        .and_then(Value::as_array)
    {
        for level in levels {
            if level.get("default").and_then(Value::as_bool) != Some(true) {
                continue;
            }
            if let Some(id) = level
                .get("id")
                .or_else(|| level.get("value"))
                .and_then(Value::as_str)
            {
                if !id.is_empty() {
                    return Some(id.to_string());
                }
            }
        }
    }
    meta.get("reasoningEffort")
        .or_else(|| meta.get("reasoning_effort"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

/// Per-model reasoning menus and defaults from the `session/new` catalog.
fn advertised_model_effort_catalog(
    session_response: &Value,
) -> (HashMap<String, Vec<ModeDef>>, HashMap<String, String>) {
    let mut menus = HashMap::new();
    let mut defaults = HashMap::new();
    let Some(list) = session_response
        .get("models")
        .and_then(|models| {
            models
                .get("availableModels")
                .or_else(|| models.get("available_models"))
        })
        .and_then(Value::as_array)
    else {
        return (menus, defaults);
    };
    for entry in list {
        let Some(id) = model_entry_id(entry) else {
            continue;
        };
        let menu = model_entry_effort_menu(entry);
        if !menu.is_empty() {
            menus.insert(id.to_string(), menu);
        }
        if let Some(default) = model_entry_default_effort(entry) {
            defaults.insert(id.to_string(), default);
        }
    }
    (menus, defaults)
}

/// Context window size the agent advertised for the model the session is on.
///
/// Standard ACP only reports context size inside `usage_update`, which some
/// agents (Grok) never send — but they do publish the ceiling per model at
/// session setup, so the UI can show `used / size` from turn one.
fn advertised_context_size(session_response: &Value) -> Option<u64> {
    let models = session_response.get("models")?;
    let available = models
        .get("availableModels")
        .or_else(|| models.get("available_models"))?
        .as_array()?;
    let current = models
        .get("currentModelId")
        .or_else(|| models.get("current_model_id"))
        .and_then(Value::as_str);
    let pick = available
        .iter()
        .find(|m| current.is_some() && model_entry_id(m) == current)
        .or_else(|| available.first())?;
    model_entry_context_size(pick)
}

fn apply_local_config_change(caps: &mut CapabilitySnapshot, config_id: &str, value: &Value) {
    let text = value
        .as_str()
        .map(str::to_string)
        .or_else(|| value.as_f64().map(|n| n.to_string()));
    if Some(config_id) == caps.model_config_id.as_deref() || config_id == "model" {
        if let Some(text) = text.clone() {
            caps.current_model = Some(text);
        }
    }
    // Mode aliases: older clients used approval-policy as the mode knob id.
    if Some(config_id) == caps.mode_config_id.as_deref()
        || config_id == "mode"
        || config_id == "approval-policy"
        || config_id == "approvalPolicy"
    {
        if let Some(text) = text.clone() {
            caps.current_mode = Some(text);
        }
    }
    if Some(config_id) == caps.effort_config_id.as_deref()
        || config_id == "effort"
        || config_id == "thought_level"
    {
        if let Some(n) = value.as_f64() {
            caps.current_effort = Some(n);
            caps.current_effort_id = Some(n.to_string());
        } else if let Some(text) = text.clone() {
            caps.current_effort_id = Some(text.clone());
            caps.current_effort = text.parse().ok();
        }
    }
    // File permission / sandbox: an echo-less agent (no `configOptions` in its
    // response) still changed the level, and the chip has to follow it. Same
    // classifier as everywhere else, so an alias cannot drift apart.
    if Some(config_id) == caps.permission_config_id.as_deref()
        || knob_by_id(config_id) == Some(ConfigKnob::Permission)
    {
        if let Some(text) = text.clone() {
            caps.current_permission = Some(text);
        }
    }
    // Speed tier: boolean option (Codex Fast). `false` clears only the tier it
    // belongs to, so turning Fast off cannot stomp a simultaneously-on Ultrafast.
    if let Some(option) = caps
        .speed_options
        .iter()
        .find(|o| o.config_id == config_id)
        .map(|o| o.id.clone())
    {
        let enabled = value.as_bool().unwrap_or_else(|| {
            matches!(
                value.as_str().map(|s| s.trim().to_ascii_lowercase()).as_deref(),
                Some("on") | Some("true")
            )
        });
        if enabled {
            caps.current_speed = Some(option);
        } else if caps.current_speed.as_deref() == Some(option.as_str()) {
            caps.current_speed = None;
        }
    }
    normalize_combined_model_ids(caps);
}

/// ACP: omitted or `null` both mean the agent does not support extra
/// workspace roots. Supplying `{}` (or `true`) means it does.
fn advertises_additional_directories(initialize: &Value) -> bool {
    let extra = initialize
        .pointer("/agentCapabilities/sessionCapabilities/additionalDirectories")
        .or_else(|| initialize.pointer("/agentCapabilities/session/additionalDirectories"));
    match extra {
        Some(Value::Object(_)) => true,
        Some(Value::Bool(true)) => true,
        _ => false,
    }
}

fn session_new_params(
    cwd: &str,
    mcp_servers: &[Value],
    extra_roots: &[String],
    advertise: bool,
) -> Value {
    let mut params = json!({
        "cwd": cwd,
        "mcpServers": mcp_servers,
    });
    if advertise && !extra_roots.is_empty() {
        params["additionalDirectories"] = json!(extra_roots);
    }
    params
}

fn load_image_content_block(path: &str) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::fs;
    use std::path::Path;

    let p = Path::new(path);
    if !p.is_file() {
        return Err(format!("not a file: {path}"));
    }
    let meta = fs::metadata(p).map_err(|e| format!("stat failed: {e}"))?;
    // ~12MB raw → ~16MB base64; keep IPC and agent stdin sane.
    const MAX_BYTES: u64 = 12 * 1024 * 1024;
    if meta.len() > MAX_BYTES {
        return Err(format!(
            "image too large ({} MB > 12 MB): {path}",
            meta.len() / (1024 * 1024)
        ));
    }
    let bytes = fs::read(p).map_err(|e| format!("read failed: {e}"))?;
    let mime = mime_for_image_path(path);
    let data = B64.encode(&bytes);
    Ok(json!({
        "type": "image",
        "data": data,
        "mimeType": mime,
        "uri": format!("file://{}", path.replace('\\', "/")),
    }))
}

fn mime_for_image_path(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else {
        "application/octet-stream"
    }
}

fn command_looks_like_grok(command: &str) -> bool {
    let base = std::path::Path::new(command)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(command)
        .to_ascii_lowercase();
    base == "grok" || base.starts_with("grok-")
}

/// `grok --trust agent stdio` — `--trust` is a top-level flag, before `agent`.
fn with_grok_trust_flag(args: Vec<String>) -> Vec<String> {
    if args.iter().any(|a| a == "--trust") {
        return args;
    }
    let mut out = Vec::with_capacity(args.len() + 1);
    out.push("--trust".to_string());
    out.extend(args);
    out
}

fn read_stdout(
    app: AppHandle,
    session_id: String,
    stdout: impl std::io::Read,
    process: Arc<AcpProcess>,
    pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>,
    permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
    permission_seq: Arc<AtomicU64>,
    questions: Arc<Mutex<HashMap<String, PendingQuestion>>>,
    question_seq: Arc<AtomicU64>,
    plan_approvals: Arc<Mutex<HashMap<String, PendingPlanApproval>>>,
    plan_approval_seq: Arc<AtomicU64>,
    elicitations: Arc<Mutex<HashMap<String, PendingElicitation>>>,
    elicitation_seq: Arc<AtomicU64>,
    terminals: Arc<crate::terminal_runtime::TerminalRuntime>,
) {
    // Ground truth for "did the bytes arrive at all". Everything downstream of
    // here is our own processing, so a line present in this file but missing
    // from dev.log localises the bug precisely. Off by default; the write goes
    // through a channel so it can never stall the read loop.
    let raw_tap = raw_stdout_tap(&session_id);

    for line in BufReader::new(stdout).lines() {
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                // Was a silent `break`: a decode/IO error looked exactly like a
                // clean EOF, so a reader that died mid-stream was untraceable.
                crate::debug_log::append(
                    "acp",
                    "error",
                    &session_id,
                    "stdout reader aborted — stream will go silent",
                    Some(&error.to_string()),
                );
                break;
            }
        };
        READER_LINES.fetch_add(1, Ordering::Relaxed);
        if let Some(tap) = raw_tap.as_ref() {
            let _ = tap.send(line.clone());
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            emit_event(
                &app,
                &session_id,
                "notification",
                None,
                json!({ "raw": line }),
            );
            continue;
        };

        // JSON-RPC response to one of our requests
        if message.get("method").is_none() {
            if let Some(id) = message.get("id").and_then(json_rpc_id_as_u64) {
                let result = if let Some(error) = message.get("error") {
                    Err(error.to_string())
                } else {
                    Ok(message.get("result").cloned().unwrap_or(Value::Null))
                };
                // Capability probes register here before the write. Their -32601
                // is how a pre-v2 agent declines set_config_option; the caller
                // recovers via legacy RPCs. Emitting that as kind="error" made
                // the UI scream "Agent error: Method not found" on every model
                // / mode / effort change against Grok.
                let quiet_failure = result.is_err()
                    && process
                        .quiet_ids
                        .lock()
                        .map(|mut set| set.remove(&id))
                        .unwrap_or(false);
                // Only the outstanding session/prompt response ends a turn.
                // set_config / set_mode / probes share the same JSON-RPC channel
                // and must not flip the UI out of "Working" (Codeg: TurnComplete
                // is prompt-path exclusive).
                let is_prompt_turn = {
                    let current = process.in_flight_prompt_id.load(Ordering::SeqCst);
                    current != 0 && current == id
                };
                let is_cancel_ack = {
                    let cancelling = process.cancelling_prompt_id.load(Ordering::SeqCst);
                    cancelling != 0 && cancelling == id
                };
                if is_prompt_turn {
                    let _ = take_in_flight_prompt_id(&process.in_flight_prompt_id);
                    let stop_reason = if result.is_ok() {
                        extract_stop_reason(message.get("result")).unwrap_or("end_turn")
                    } else {
                        "error"
                    };
                    let kind = if result.is_ok() { "response" } else { "error" };
                    emit_turn_complete(&app, &session_id, kind, stop_reason, message.clone());
                    // P0-1 stage 2 snapshot: cumulative, so the last turn end
                    // is the run's total (process restarts share the counters).
                    process.observe.flush(&session_id, "turn_complete");
                } else if is_cancel_ack {
                    let _ = process.cancelling_prompt_id.compare_exchange(
                        id,
                        0,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                    // The synthetic turn/complete already freed the UI. This
                    // second signal is the wire-level acknowledgement: only
                    // now may a queued follow-up enter session/prompt.
                    emit_event(
                        &app,
                        &session_id,
                        "response",
                        Some("session/cancel/ack"),
                        message.clone(),
                    );
                } else if !quiet_failure {
                    // Non-turn RPCs (config/model/mode): debug-visible only.
                    emit_event(
                        &app,
                        &session_id,
                        if result.is_ok() { "response" } else { "error" },
                        Some("rpc/response"),
                        message.clone(),
                    );
                } else {
                    // Keep a low-noise trail for debug without tripping App.tsx
                    // error → "Agent error" rendering.
                    emit_event(
                        &app,
                        &session_id,
                        "response",
                        Some("rpc/probe"),
                        message.clone(),
                    );
                }
                if let Ok(mut pending) = pending.lock() {
                    if let Some(sender) = pending.remove(&id) {
                        let _ = sender.send(result);
                    } else if !is_cancel_ack {
                        // 超时被移出 pending 后的迟到应答：留一条痕迹，
                        // 别让「请求石沉大海」只能靠猜。
                        crate::debug_log::append(
                            "acp",
                            "warn",
                            &session_id,
                            "late JSON-RPC response dropped (no waiter)",
                            Some(&format!("id={id}")),
                        );
                    }
                }
                continue;
            }
        }

        // Agent → client request that needs a response
        if let Some(id) = message.get("id").cloned() {
            if let Some(method) = message.get("method").and_then(Value::as_str) {
                let params = message.get("params").cloned().unwrap_or(Value::Null);
                emit_event(&app, &session_id, "request", Some(method), message.clone());
                handle_agent_request(
                    &process,
                    &app,
                    &session_id,
                    id,
                    method,
                    params,
                    &permissions,
                    &permission_seq,
                    &questions,
                    &question_seq,
                    &plan_approvals,
                    &plan_approval_seq,
                    &elicitations,
                    &elicitation_seq,
                    &terminals,
                );
                continue;
            }
        }

        // Notification
        let method = message
            .get("method")
            .and_then(Value::as_str)
            .map(str::to_string);
        // P0-1 stage 2: count what the ACP parser actually saw, by
        // `sessionUpdate` kind. This is the parse boundary, before the
        // dispatcher's chunk coalescing and before the tee.
        if method.as_deref() == Some("session/update") {
            if let Some(kind) = message
                .pointer("/params/update/sessionUpdate")
                .and_then(Value::as_str)
            {
                process.observe.note(kind);
            }
        }
        emit_event(
            &app,
            &session_id,
            "notification",
            method.as_deref(),
            message,
        );
    }

    // Stdout closed (agent crash/exit/EOF). Fail any pending RPC waiters and tell the UI
    // so status does not stay "Working" forever with no stream updates.
    if let Ok(mut pending_map) = pending.lock() {
        for (_, sender) in pending_map.drain() {
            let _ = sender.send(Err(
                "Agent process ended (stdout closed) before a response arrived".to_string(),
            ));
        }
    }
    // Close any open prompt turn before process/* so status cannot stay running.
    if take_in_flight_prompt_id(&process.in_flight_prompt_id).is_some() {
        let reason = if process.intentional_stop.load(Ordering::SeqCst) {
            "cancelled"
        } else {
            "error"
        };
        emit_turn_complete(
            &app,
            &session_id,
            if reason == "cancelled" {
                "response"
            } else {
                "error"
            },
            reason,
            json!({
                "message": "Agent process stream ended before the prompt response arrived.",
                "source": "stdout-eof",
            }),
        );
    }
    // Also drop Ask / Plan / Permission waiters so the UI is not stuck on a
    // dead process (write_response is best-effort if the pipe is already gone).
    // P0-1 stage 2 final snapshot: the reader is gone, so this is the last
    // chance to record what it parsed for this run.
    process.observe.flush(&session_id, "stdout_eof");
    drop_ui_pending_for_session(
        &session_id,
        &plan_approvals,
        &questions,
        &permissions,
        &elicitations,
    );
    // Agent died on its own (stop() never ran): its plugin children must not
    // outlive the session. Second of the two teardown points.
    crate::plugin_host::release_session(&session_id);
    let _ = process.child.lock().map(|mut child| {
        let _ = child.try_wait();
    });
    // The adapter is gone — its grandchildren (codex.exe / MCP servers that
    // never noticed stdin EOF) must not linger until the session is parked or
    // the app exits. Closing the job handle takes the tree down now.
    #[cfg(target_os = "windows")]
    if let Some(job) = process.job.as_ref() {
        job.terminate();
    }
    // Antigravity: agent died on its own (stop() never ran) — same teardown
    // for the scratch dir.
    if let Some(scratch) = process.scratch_dir.as_ref() {
        crate::antigravity_support::cleanup_scratch(scratch);
    }
    if process.intentional_stop.load(Ordering::SeqCst) {
        emit_event(
            &app,
            &session_id,
            "system",
            Some("process/stopped"),
            json!({
                "message": "Agent process stopped by Marionette.",
                "sessionId": session_id,
            }),
        );
        return;
    }
    emit_event(
        &app,
        &session_id,
        "error",
        Some("process/ended"),
        json!({
            "message": "Agent process stream ended (process exited or stdout closed).",
            "sessionId": session_id,
        }),
    );
}

/// Clear UI-gated waiters for one session (shared by `stop` and stdout EOF).
fn drop_ui_pending_for_session(
    session_id: &str,
    plan_approvals: &Mutex<HashMap<String, PendingPlanApproval>>,
    questions: &Mutex<HashMap<String, PendingQuestion>>,
    permissions: &Mutex<HashMap<String, PendingPermission>>,
    elicitations: &Mutex<HashMap<String, PendingElicitation>>,
) {
    let prefix = format!("{session_id}:");
    if let Ok(mut map) = plan_approvals.lock() {
        let keys: Vec<String> = map
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in keys {
            if let Some(pending) = map.remove(&key) {
                write_response(
                    &pending.process,
                    pending.rpc_id,
                    exit_plan_mode_disconnect_response(),
                );
            }
        }
    }
    if let Ok(mut map) = questions.lock() {
        let keys: Vec<String> = map
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in keys {
            if let Some(pending) = map.remove(&key) {
                write_response(
                    &pending.process,
                    pending.rpc_id,
                    question_answer_response(&pending.antigravity_options, &json!([]), true),
                );
            }
        }
    }
    if let Ok(mut map) = permissions.lock() {
        let keys: Vec<String> = map
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in keys {
            if let Some(pending) = map.remove(&key) {
                let option_id =
                    pick_reject_option(&pending.options).unwrap_or_else(|| "cancel".to_string());
                write_response(
                    &pending.process,
                    pending.rpc_id,
                    json!({
                        "outcome": {
                            "outcome": "selected",
                            "optionId": option_id,
                        }
                    }),
                );
            }
        }
    }
    if let Ok(mut map) = elicitations.lock() {
        let keys: Vec<String> = map
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in keys {
            if let Some(pending) = map.remove(&key) {
                write_response(
                    &pending.process,
                    pending.rpc_id,
                    crate::elicitation::elicitation_cancel(),
                );
            }
        }
    }
}

/// Client methods the agent may call. Permission / questions / plan exit are
/// gated by the UI; terminal + fs run off-thread.
fn handle_agent_request(
    process: &Arc<AcpProcess>,
    app: &AppHandle,
    session_id: &str,
    id: Value,
    method: &str,
    params: Value,
    permissions: &Arc<Mutex<HashMap<String, PendingPermission>>>,
    permission_seq: &Arc<AtomicU64>,
    questions: &Arc<Mutex<HashMap<String, PendingQuestion>>>,
    question_seq: &Arc<AtomicU64>,
    plan_approvals: &Arc<Mutex<HashMap<String, PendingPlanApproval>>>,
    plan_approval_seq: &Arc<AtomicU64>,
    elicitations: &Arc<Mutex<HashMap<String, PendingElicitation>>>,
    elicitation_seq: &Arc<AtomicU64>,
    terminals: &Arc<crate::terminal_runtime::TerminalRuntime>,
) {
    match method {
        "session/request_permission" => {
            // Antigravity `ask_question` arrives as a private request_permission
            // whose tool call id is `interaction_<hex>` (research-antigravity.md
            // §七 #13). Park it as a question card instead of a permission card
            // so the existing ask UI renders it (never raw JSON).
            if process.agent_id.as_deref() == Some(crate::antigravity_support::AGENT_ID) {
                if let Some(ask) = parse_antigravity_ask(&params) {
                    let seq = question_seq.fetch_add(1, Ordering::Relaxed) + 1;
                    let request_id = format!("{session_id}:ask:{seq}");
                    let qs = json!([{
                        "question": ask.question,
                        "options": ask.options.iter().map(|(label, _)| {
                            json!({ "label": label })
                        }).collect::<Vec<_>>(),
                        "multiSelect": false,
                        // agy only takes one of its own optionIds back: a typed
                        // answer, a note or a file has nowhere to go, so the
                        // card must not offer them.
                        "other": false,
                        "note": false,
                        "attachmentsAllowed": false,
                    }]);
                    if let Ok(mut map) = questions.lock() {
                        map.insert(
                            request_id.clone(),
                            PendingQuestion {
                                process: Arc::clone(process),
                                rpc_id: id.clone(),
                                antigravity_options: Some(ask.options),
                            },
                        );
                    }
                    emit_event(
                        app,
                        session_id,
                        "request",
                        Some("question/prompt"),
                        json!({
                            "requestId": request_id.clone(),
                            "sessionId": session_id,
                            "toolCallId": ask.tool_call_id,
                            "mode": null,
                            "questions": qs,
                        }),
                    );
                    // Auto-decline like other questions so the agent never hangs.
                    let timeout_app = app.clone();
                    let timeout_session = session_id.to_string();
                    let timeout_req = request_id;
                    let timeout_qs = Arc::clone(questions);
                    schedule_timeout(
                        Duration::from_secs(TIMEOUT_QUESTION_SECS),
                        Box::new(move || {
                            let pending = {
                                let Ok(mut map) = timeout_qs.lock() else {
                                    return;
                                };
                                map.remove(&timeout_req)
                            };
                            if let Some(pending) = pending {
                                write_response(
                                    &pending.process,
                                    pending.rpc_id,
                                    question_answer_response(&pending.antigravity_options, &json!([]), true),
                                );
                                emit_event(
                                    &timeout_app,
                                    &timeout_session,
                                    "system",
                                    Some("question/timeout"),
                                    json!({ "requestId": timeout_req }),
                                );
                            }
                        }),
                    );
                    return;
                }
            }
            let seq = permission_seq.fetch_add(1, Ordering::Relaxed) + 1;
            let request_id = format!("{session_id}:perm:{seq}");
            let options = extract_permission_options(&params);
            let (title, detail) = permission_summary(&params);
            let plan_markdown = extract_plan_markdown_from_permission(&params);
            // Prefer the unwrapped plan as `detail` so Telegram / notify get
            // readable markdown instead of a JSON dump of `{plan: "..."}`.
            let detail = plan_markdown.clone().or(detail);
            if let Ok(mut map) = permissions.lock() {
                map.insert(
                    request_id.clone(),
                    PendingPermission {
                        process: Arc::clone(process),
                        rpc_id: id.clone(),
                        options: Value::Array(options.clone()),
                    },
                );
            }
            emit_event(
                app,
                session_id,
                "request",
                Some("permission/prompt"),
                json!({
                    "requestId": request_id.clone(),
                    "sessionId": session_id,
                    "title": title,
                    "detail": detail,
                    "planMarkdown": plan_markdown,
                    "options": options,
                    "params": params,
                }),
            );
            // Auto-deny if UI never answers (avoids hung agents).
            let timeout_app = app.clone();
            let timeout_session = session_id.to_string();
            let timeout_req = request_id;
            let timeout_perms = Arc::clone(permissions);
            schedule_timeout(
                Duration::from_secs(TIMEOUT_PERMISSION_SECS),
                Box::new(move || {
                    let pending = {
                        let Ok(mut map) = timeout_perms.lock() else {
                            return;
                        };
                        map.remove(&timeout_req)
                    };
                    if let Some(pending) = pending {
                        let option_id = pick_reject_option(&pending.options)
                            .unwrap_or_else(|| "cancel".to_string());
                        write_response(
                            &pending.process,
                            pending.rpc_id,
                            json!({
                                "outcome": {
                                    "outcome": "selected",
                                    "optionId": option_id
                                }
                            }),
                        );
                        emit_event(
                            &timeout_app,
                            &timeout_session,
                            "system",
                            Some("permission/timeout"),
                            json!({ "requestId": timeout_req, "optionId": option_id }),
                        );
                    }
                }),
            );
        }
        // Grok Build mid-turn multi-choice (also used heavily in Plan mode).
        // Wire shape: method `x.ai/ask_user_question` (also `_x.ai/` prefix),
        // params.questions[] with { question, options[{label,description}], multiSelect }.
        // Response must be an internally-tagged enum on `outcome` (see
        // `build_ask_user_question_result`) — bare `{}` fails with
        // "missing field `outcome`".
        "x.ai/ask_user_question" | "_x.ai/ask_user_question" | "ask_user_question" => {
            let seq = question_seq.fetch_add(1, Ordering::Relaxed) + 1;
            let request_id = format!("{session_id}:ask:{seq}");
            let tool_call_id = params
                .get("toolCallId")
                .or_else(|| params.get("tool_call_id"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let mode = params
                .get("mode")
                .and_then(Value::as_str)
                .map(str::to_string);
            // Grok's `answers` takes a free string (`typed`) and
            // `annotations[q].notes` is a real note channel (2026-11-22 probe),
            // so both free-text slots are available on every question.
            let mut qs = params
                .get("questions")
                .cloned()
                .unwrap_or_else(|| Value::Array(vec![]));
            if let Some(arr) = qs.as_array_mut() {
                for q in arr {
                    if let Some(obj) = q.as_object_mut() {
                        obj.insert("other".into(), Value::Bool(true));
                        obj.insert("note".into(), Value::Bool(true));
                        // Grok accepts a free string on every question, so the
                        // attachment affordance is available everywhere here.
                        // (No native attachment field - files go in a follow-up.)
                        obj.insert("attachmentsAllowed".into(), Value::Bool(true));
                    }
                }
            }
            if let Ok(mut map) = questions.lock() {
                map.insert(
                    request_id.clone(),
                    PendingQuestion {
                        process: Arc::clone(process),
                        rpc_id: id.clone(),
                        antigravity_options: None,
                    },
                );
            }
            emit_event(
                app,
                session_id,
                "request",
                Some("question/prompt"),
                json!({
                    "requestId": request_id.clone(),
                    "sessionId": session_id,
                    "toolCallId": tool_call_id,
                    "mode": mode,
                    "questions": qs,
                }),
            );
            // Auto-decline if the user never answers (agent must not hang forever).
            let timeout_app = app.clone();
            let timeout_session = session_id.to_string();
            let timeout_req = request_id;
            let timeout_qs = Arc::clone(questions);
            schedule_timeout(
                Duration::from_secs(TIMEOUT_QUESTION_SECS),
                Box::new(move || {
                    let pending = {
                        let Ok(mut map) = timeout_qs.lock() else {
                            return;
                        };
                        map.remove(&timeout_req)
                    };
                    if let Some(pending) = pending {
                        // Same shape as user Skip — Grok requires `outcome`.
                        write_response(
                            &pending.process,
                            pending.rpc_id,
                            question_answer_response(&pending.antigravity_options, &json!([]), true),
                        );
                        emit_event(
                            &timeout_app,
                            &timeout_session,
                            "system",
                            Some("question/timeout"),
                            json!({ "requestId": timeout_req }),
                        );
                    }
                }),
            );
        }
        // Form elicitation (Plan request_user_input, MCP approvals, OpenCode
        // multiple-choice / web-search, …). Advertised for every agent.
        // Approval-style → permission/prompt; questions → question/prompt.
        "elicitation/create" => {
            // Claude's `_custom` companion is a note when an option is also
            // picked; every other adapter treats it as a plain replacement.
            let claude_like = matches!(
                process.agent_id.as_deref(),
                Some("claude-code") | Some("claude-acp")
            );
            let plan = match crate::elicitation::classify_elicitation(&params, claude_like) {
                Ok(p) => p,
                Err(e) => {
                    write_response(process, id, crate::elicitation::elicitation_decline());
                    emit_event(
                        app,
                        session_id,
                        "system",
                        Some("elicitation/declined"),
                        json!({ "reason": e }),
                    );
                    return;
                }
            };
            let seq = elicitation_seq.fetch_add(1, Ordering::Relaxed) + 1;
            let request_id = format!("{session_id}:elic:{seq}");
            match plan {
                crate::elicitation::ElicitationPlan::Approval(approval) => {
                    let options = crate::elicitation::approval_options_for_ui(&approval);
                    if let Ok(mut map) = elicitations.lock() {
                        map.insert(
                            request_id.clone(),
                            PendingElicitation {
                                process: Arc::clone(process),
                                rpc_id: id.clone(),
                                kind: "approval".into(),
                                stored: crate::elicitation::approval_to_stored(&approval),
                            },
                        );
                    }
                    emit_event(
                        app,
                        session_id,
                        "request",
                        Some("permission/prompt"),
                        json!({
                            "requestId": request_id.clone(),
                            "sessionId": session_id,
                            "title": if approval.message.is_empty() {
                                "Approval required".to_string()
                            } else {
                                approval.message.clone()
                            },
                            "detail": approval.tool_call_id.clone(),
                            "options": options,
                            "source": "elicitation",
                        }),
                    );
                    let timeout_app = app.clone();
                    let timeout_session = session_id.to_string();
                    let timeout_req = request_id;
                    let timeout_el = Arc::clone(elicitations);
                    schedule_timeout(
                        Duration::from_secs(TIMEOUT_QUESTION_SECS),
                        Box::new(move || {
                            let pending = {
                                let Ok(mut map) = timeout_el.lock() else {
                                    return;
                                };
                                map.remove(&timeout_req)
                            };
                            if let Some(pending) = pending {
                                write_response(
                                    &pending.process,
                                    pending.rpc_id,
                                    crate::elicitation::elicitation_decline(),
                                );
                                emit_event(
                                    &timeout_app,
                                    &timeout_session,
                                    "system",
                                    Some("permission/timeout"),
                                    json!({ "requestId": timeout_req }),
                                );
                            }
                        }),
                    );
                }
                crate::elicitation::ElicitationPlan::Questions(questions) => {
                    let qs = crate::elicitation::questions_for_ui(&questions);
                    if let Ok(mut map) = elicitations.lock() {
                        map.insert(
                            request_id.clone(),
                            PendingElicitation {
                                process: Arc::clone(process),
                                rpc_id: id.clone(),
                                kind: "questions".into(),
                                stored: crate::elicitation::questions_to_stored(&questions),
                            },
                        );
                    }
                    emit_event(
                        app,
                        session_id,
                        "request",
                        Some("question/prompt"),
                        json!({
                            "requestId": request_id.clone(),
                            "sessionId": session_id,
                            "toolCallId": questions.tool_call_id,
                            "mode": "elicitation",
                            "questions": qs,
                        }),
                    );
                    let timeout_app = app.clone();
                    let timeout_session = session_id.to_string();
                    let timeout_req = request_id;
                    let timeout_el = Arc::clone(elicitations);
                    schedule_timeout(
                        Duration::from_secs(TIMEOUT_QUESTION_SECS),
                        Box::new(move || {
                            let pending = {
                                let Ok(mut map) = timeout_el.lock() else {
                                    return;
                                };
                                map.remove(&timeout_req)
                            };
                            if let Some(pending) = pending {
                                write_response(
                                    &pending.process,
                                    pending.rpc_id,
                                    crate::elicitation::elicitation_decline(),
                                );
                                emit_event(
                                    &timeout_app,
                                    &timeout_session,
                                    "system",
                                    Some("question/timeout"),
                                    json!({ "requestId": timeout_req }),
                                );
                            }
                        }),
                    );
                }
            }
        }
        // Grok plan mode: agent finished planning and BLOCKS on user approval.
        // Wire (Codeg, confirmed Grok 0.2.111):
        //   method: `_x.ai/exit_plan_mode` (also `x.ai/` / bare)
        //   params: { sessionId, toolCallId, planContent }
        //   reply:  { outcome: "approved"|"keep_planning"|"abandoned", feedback }
        // `planContent` is often null — Grok reads plan.md itself after approve.
        "x.ai/exit_plan_mode" | "_x.ai/exit_plan_mode" | "exit_plan_mode" => {
            let seq = plan_approval_seq.fetch_add(1, Ordering::Relaxed) + 1;
            let request_id = format!("{session_id}:plan:{seq}");
            let (plan_markdown, tool_call_id) = parse_exit_plan_mode_request(&params);
            if let Ok(mut map) = plan_approvals.lock() {
                map.insert(
                    request_id.clone(),
                    PendingPlanApproval {
                        process: Arc::clone(process),
                        rpc_id: id.clone(),
                    },
                );
            }
            emit_event(
                app,
                session_id,
                "request",
                Some("plan/approval"),
                json!({
                    "requestId": request_id.clone(),
                    "sessionId": session_id,
                    "toolCallId": tool_call_id,
                    "planMarkdown": plan_markdown,
                }),
            );
            // Long timeout: planning review is human-paced. Keep plan mode
            // active (do NOT auto-approve) so reconnect can re-surface.
            let timeout_app = app.clone();
            let timeout_session = session_id.to_string();
            let timeout_req = request_id;
            let timeout_plans = Arc::clone(plan_approvals);
            schedule_timeout(
                Duration::from_secs(TIMEOUT_PLAN_APPROVAL_SECS),
                Box::new(move || {
                    let pending = {
                        let Ok(mut map) = timeout_plans.lock() else {
                            return;
                        };
                        map.remove(&timeout_req)
                    };
                    if let Some(pending) = pending {
                        write_response(
                            &pending.process,
                            pending.rpc_id,
                            exit_plan_mode_disconnect_response(),
                        );
                        emit_event(
                            &timeout_app,
                            &timeout_session,
                            "system",
                            Some("plan/timeout"),
                            json!({ "requestId": timeout_req }),
                        );
                    }
                }),
            );
        }
        // Off-thread for the same reason dispatch is: this is disk I/O, and the
        // reader it would run on is the only thing draining the agent's stdout.
        // Responses are matched by id, so answering out of order is fine.
        "fs/read_text_file" | "fs/write_text_file" => {
            let process = Arc::clone(process);
            let method = method.to_string();
            thread::spawn(move || {
                let outcome = if method == "fs/read_text_file" {
                    read_text_file_for_agent(&params).map(|content| json!({ "content": content }))
                } else {
                    write_text_file_for_agent(&params).map(|()| json!({}))
                };
                match outcome {
                    Ok(result) => write_response(&process, id, result),
                    Err(error) => write_error_response(&process, id, -32000, &error),
                }
            });
        }
        // ACP terminal host (create / output / wait / kill / release).
        // `wait_for_exit` blocks until the child exits — never run on the
        // stdout reader thread or the agent pipeline stalls.
        "terminal/create"
        | "terminal/output"
        | "terminal/wait_for_exit"
        | "terminal/kill"
        | "terminal/release" => {
            let process = Arc::clone(process);
            let terminals = Arc::clone(terminals);
            let marionette_session = session_id.to_string();
            let method = method.to_string();
            let agent_sid = process.agent_session_id.lock().ok().and_then(|g| g.clone());
            thread::spawn(move || {
                match terminals.handle(&method, &params, &marionette_session, agent_sid.as_deref())
                {
                    Ok(result) => write_response(&process, id, result),
                    Err(err) => {
                        write_error_response(&process, id, err.code() as i64, err.message())
                    }
                }
            });
        }
        other => {
            // Unknown client methods: reject so the agent can recover instead of hang
            write_error_response(
                process,
                id,
                -32601,
                &format!("Method not implemented by Marionette: {other}"),
            );
            emit_event(
                app,
                session_id,
                "system",
                Some("request/unimplemented"),
                json!({ "method": other }),
            );
        }
    }
}

const MAX_PLAN_MARKDOWN_CHARS: usize = 262_144;
const MAX_PLAN_FEEDBACK_CHARS: usize = 16_384;

/// Parse Grok `_x.ai/exit_plan_mode` params → (plan_markdown, tool_call_id).
/// Shape: `{ sessionId, toolCallId, planContent }`. Empty/missing plan is valid.
fn parse_exit_plan_mode_request(params: &Value) -> (String, Option<String>) {
    let plan_markdown: String = params
        .get("planContent")
        .or_else(|| params.get("plan_content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(MAX_PLAN_MARKDOWN_CHARS)
        .collect();
    let tool_call_id = params
        .get("toolCallId")
        .or_else(|| params.get("tool_call_id"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.is_empty());
    (plan_markdown, tool_call_id)
}

/// Serialize the user's plan decision into Grok's `ExitPlanModeExtResponse`.
///
/// Confirmed against Grok 0.2.111 (via Codeg): field is `outcome`, NOT
/// `decision`. Only `"approved"` and `"abandoned"` leave plan mode; everything
/// else (we send `"keep_planning"`) keeps plan mode. Grok discards `feedback`
/// on the keep-planning path — the UI must also send revision notes as a
/// follow-up prompt.
fn build_exit_plan_mode_response(decision: &str, feedback: Option<&str>) -> Value {
    let outcome = match decision.trim().to_ascii_lowercase().as_str() {
        "approve" | "approved" => "approved",
        "abandon" | "abandoned" => "abandoned",
        // request_changes / keep_planning / anything else
        _ => "keep_planning",
    };
    let feedback: String = feedback
        .unwrap_or("")
        .trim()
        .chars()
        .take(MAX_PLAN_FEEDBACK_CHARS)
        .collect();
    json!({
        "outcome": outcome,
        "feedback": feedback,
    })
}

/// Reply when the client disconnects mid-approval: stay in plan mode.
fn exit_plan_mode_disconnect_response() -> Value {
    json!({ "outcome": "keep_planning", "feedback": "" })
}

/// Build the JSON-RPC result for `_x.ai/ask_user_question`.
///
/// Grok deserializes this as an **internally tagged** enum on field `outcome`:
/// ```json
/// { "outcome": "accepted", "answers": { "<question>": "<label or [labels]>" },
///   "annotations": { "<question>": { "notes": "…" } } }
/// { "outcome": "cancelled" }
/// ```
/// `answers` values are `StringOrVec` and any string is accepted (it becomes
/// the tool's `typed` answer), so 「其他」 is just a string that is not one of
/// the labels. `annotations[q].notes` is Grok's real note channel — verified on
/// 2026-11-22 against grok.exe 1.0.77: the model sees the note verbatim.
///
/// Multi-select is sent as an **array** (not a `", "` join): a label that
/// itself contains `", "` would become ambiguous, and Grok accepts
/// `StringOrVec` either way.
fn build_ask_user_question_result(answers: Value, declined: bool) -> Value {
    if declined {
        return json!({ "outcome": "cancelled" });
    }

    let mut map = serde_json::Map::new();
    let mut annotations = serde_json::Map::new();
    if let Some(arr) = answers.as_array() {
        for item in arr {
            let question = item
                .get("question")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if question.is_empty() {
                continue;
            }
            let typed = item
                .get("typed")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let note = item
                .get("note")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let selected: Vec<&str> = item
                .get("selected")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();

            let value = if let Some(t) = typed {
                Value::String(t.to_string())
            } else if selected.len() == 1 {
                Value::String(selected[0].to_string())
            } else if !selected.is_empty() {
                Value::Array(
                    selected
                        .iter()
                        .map(|s| Value::String(s.to_string()))
                        .collect(),
                )
            } else {
                continue;
            };
            map.insert(question.to_string(), value);
            if let Some(n) = note {
                // `preview` is optional; sending an empty one only makes the
                // model read a bare "selected preview:" line.
                annotations.insert(question.to_string(), json!({ "notes": n }));
            }
        }
    }

    json!({
        "outcome": "accepted",
        "answers": Value::Object(map),
        "annotations": Value::Object(annotations),
    })
}

/// Answer an Antigravity ask (bridged from `session/request_permission`) in the
/// permission response shape agy expects: selected → `optionId`, else cancel.
fn build_antigravity_ask_response(
    options: &[(String, String)],
    answers: &Value,
    declined: bool,
) -> Value {
    if declined {
        return json!({ "outcome": { "outcome": "cancelled" } });
    }
    let selected = answers
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("selected"))
        .and_then(Value::as_array)
        .and_then(|sel| {
            if sel.len() == 1 {
                sel.first().and_then(Value::as_str)
            } else {
                None
            }
        });
    match selected.and_then(|label| options.iter().find(|(l, _)| l.as_str() == label)) {
        Some((_, id)) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

/// Resolve a parked question to its wire result: Grok's internally-tagged
/// `outcome` enum, or the permission shape for a bridged Antigravity ask.
fn question_answer_response(
    antigravity_options: &Option<Vec<(String, String)>>,
    answers: &Value,
    declined: bool,
) -> Value {
    match antigravity_options {
        Some(options) => build_antigravity_ask_response(options, answers, declined),
        None => build_ask_user_question_result(answers.clone(), declined),
    }
}

fn extract_permission_options(params: &Value) -> Vec<Value> {
    params
        .get("options")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|opt| {
                    let option_id = opt
                        .get("optionId")
                        .or_else(|| opt.get("option_id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if option_id.is_empty() {
                        return None;
                    }
                    let name = opt
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or(option_id.as_str())
                        .to_string();
                    let kind = opt
                        .get("kind")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    Some(json!({
                        "optionId": option_id,
                        "name": name,
                        "kind": kind,
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Detect an Antigravity `ask_question` carried on `session/request_permission`
/// (tool call id `interaction_<hex>`, title = question, options on the request).
/// Mirrors codeg's `parse_antigravity_ask` (question.rs:730). Returns `None` when
/// the request is a real permission prompt, so it falls through to the card.
fn parse_antigravity_ask(params: &Value) -> Option<AntigravityAsk> {
    let tool = params.get("toolCall").or_else(|| params.get("tool_call"))?;
    let tool_call_id = tool
        .get("toolCallId")
        .or_else(|| tool.get("tool_call_id"))
        .and_then(Value::as_str)?;
    if !tool_call_id
        .strip_prefix("interaction_")
        .is_some_and(|rest| !rest.is_empty())
    {
        return None;
    }
    if let Some(kind) = tool.get("kind").and_then(Value::as_str) {
        if kind != "other" {
            return None;
        }
    }
    if let Some(status) = tool.get("status").and_then(Value::as_str) {
        if status != "pending" {
            return None;
        }
    }
    if let Some(raw) = tool.get("rawInput").or_else(|| tool.get("raw_input")) {
        let empty = raw.is_null() || raw.as_object().is_some_and(|m| m.is_empty());
        if !empty {
            return None;
        }
    }
    let question = tool.get("title")?.as_str()?.trim();
    if question.is_empty() || question.chars().count() > 4096 {
        return None;
    }
    let raw_options = params.get("options")?.as_array()?;
    if !(2..=4).contains(&raw_options.len()) {
        return None;
    }
    let mut options = Vec::with_capacity(raw_options.len());
    let mut labels = HashSet::new();
    let mut ids = HashSet::new();
    for opt in raw_options {
        let option_id = opt
            .get("optionId")
            .or_else(|| opt.get("option_id"))
            .and_then(Value::as_str)?;
        let label = opt.get("name").and_then(Value::as_str)?.trim();
        if option_id.trim().is_empty()
            || label.is_empty()
            || label.chars().count() > 4096
            || !labels.insert(label.to_string())
            || !ids.insert(option_id.to_string())
        {
            return None;
        }
        options.push((label.to_string(), option_id.to_string()));
    }
    Some(AntigravityAsk {
        tool_call_id: tool_call_id.to_string(),
        question: question.to_string(),
        options,
    })
}

fn permission_summary(params: &Value) -> (String, Option<String>) {
    // Prefer tool call title / path from common ACP shapes.
    if let Some(tool) = params.get("toolCall").or_else(|| params.get("tool_call")) {
        let title = tool
            .get("title")
            .and_then(Value::as_str)
            .or_else(|| tool.get("kind").and_then(Value::as_str))
            .unwrap_or("Tool permission required")
            .to_string();
        let detail = extract_plan_markdown_from_permission(params).or_else(|| {
            tool.get("rawInput")
                .or_else(|| tool.get("raw_input"))
                .map(|v| {
                    if let Some(s) = v.as_str() {
                        s.to_string()
                    } else {
                        v.to_string()
                    }
                })
                .or_else(|| {
                    tool.get("locations")
                        .and_then(Value::as_array)
                        .map(|locs| {
                            locs.iter()
                                .filter_map(|l| l.get("path").and_then(Value::as_str))
                                .collect::<Vec<_>>()
                                .join(", ")
                        })
                        .filter(|s| !s.is_empty())
                })
        });
        return (title, detail);
    }
    if let Some(title) = params.get("title").and_then(Value::as_str) {
        return (
            title.to_string(),
            extract_plan_markdown_from_permission(params),
        );
    }
    (
        "Permission required".to_string(),
        Some("The agent wants to run a tool or access a resource.".to_string()),
    )
}

/// Claude Code ExitPlanMode arrives as `session/request_permission` with
/// `toolCall.rawInput = { "plan": "<markdown>" }` (title typically "Approve Plan").
/// Pull the markdown out so the UI / Telegram can show a readable plan page.
fn extract_plan_markdown_from_permission(params: &Value) -> Option<String> {
    plan_string_from_value(params, 0)
}

fn plan_string_from_value(v: &Value, depth: u8) -> Option<String> {
    if depth > 4 {
        return None;
    }
    const KEYS: [&str; 5] = [
        "plan",
        "planMarkdown",
        "planContent",
        "plan_markdown",
        "plan_content",
    ];
    if let Some(obj) = v.as_object() {
        for key in KEYS {
            if let Some(s) = obj.get(key).and_then(Value::as_str) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return Some(s.chars().take(MAX_PLAN_MARKDOWN_CHARS).collect());
                }
            }
        }
        for nested_key in [
            "rawInput",
            "raw_input",
            "input",
            "toolCall",
            "tool_call",
            "params",
        ] {
            if let Some(nested) = obj.get(nested_key) {
                if let Some(found) = plan_string_from_value(nested, depth + 1) {
                    return Some(found);
                }
            }
        }
        return None;
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if trimmed.starts_with('{') {
            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                return plan_string_from_value(&parsed, depth + 1);
            }
        }
    }
    None
}

fn pick_reject_option(options: &Value) -> Option<String> {
    let arr = options.as_array()?;
    let mut reject_once = None;
    let mut reject_named = None;
    for opt in arr {
        let kind = opt.get("kind").and_then(Value::as_str).unwrap_or("");
        let option_id = opt
            .get("optionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if option_id.is_empty() {
            continue;
        }
        let name = opt.get("name").and_then(Value::as_str).unwrap_or("");
        match kind {
            "reject_once" | "reject_always" | "cancel" => {
                return Some(option_id);
            }
            _ => {}
        }
        let lower = format!("{option_id} {name}").to_ascii_lowercase();
        if reject_named.is_none()
            && (lower.contains("reject") || lower.contains("deny") || lower.contains("cancel"))
        {
            reject_named = Some(option_id.clone());
        }
        if reject_once.is_none() && kind.contains("reject") {
            reject_once = Some(option_id);
        }
    }
    reject_once.or(reject_named)
}

fn read_text_file_for_agent(params: &Value) -> Result<String, String> {
    let path = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| "fs/read_text_file missing path".to_string())?;
    let path = PathBuf::from(path);
    let content =
        fs::read_to_string(&path).map_err(|error| format!("Read {path:?} failed: {error}"))?;
    let line = params
        .get("line")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .map(|n| n as usize);
    if line <= 1 && limit.is_none() {
        return Ok(content);
    }
    let lines: Vec<&str> = content.lines().collect();
    let start = line.saturating_sub(1).min(lines.len());
    let end = match limit {
        Some(n) => (start + n).min(lines.len()),
        None => lines.len(),
    };
    Ok(lines[start..end].join("\n"))
}

fn write_text_file_for_agent(params: &Value) -> Result<(), String> {
    let path = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| "fs/write_text_file missing path".to_string())?;
    let content = params
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| "fs/write_text_file missing content".to_string())?;
    let path = PathBuf::from(path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Create parent for {path:?} failed: {error}"))?;
        }
    }
    fs::write(&path, content).map_err(|error| format!("Write {path:?} failed: {error}"))
}

const STDERR_TAIL_MAX: usize = 8;

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn push_stderr_tail(tail: &Arc<Mutex<Vec<String>>>, line: &str) {
    let cleaned = strip_ansi(line);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(mut lines) = tail.lock() {
        if lines.len() >= STDERR_TAIL_MAX {
            lines.remove(0);
        }
        lines.push(trimmed.to_string());
    }
}

fn stderr_tail_text(tail: &Arc<Mutex<Vec<String>>>) -> String {
    tail.lock()
        .map(|lines| lines.join("\n"))
        .unwrap_or_default()
}

fn read_stderr(
    app: AppHandle,
    session_id: String,
    stderr: impl std::io::Read,
    tail: Arc<Mutex<Vec<String>>>,
    watch_auth_url: bool,
) {
    // Antigravity prints the Google consent URL once per pending sign-in
    // (pipe moved between stdout/stderr across versions, hence stderr here +
    // PYTHONUNBUFFERED for the stdout era). The server opens the default
    // browser itself; the surfaced event is the fallback for when that did
    // not happen (remote desktop, no default browser). First URL per process
    // only — a retry would just re-print a fresh one.
    let mut auth_url_emitted = false;
    for line in BufReader::new(stderr).lines().flatten() {
        if watch_auth_url && !auth_url_emitted {
            if let Some(url) = crate::antigravity_support::extract_auth_url(&line) {
                auth_url_emitted = true;
                crate::debug_log::append(
                    "acp",
                    "info",
                    &session_id,
                    "antigravity auth url surfaced",
                    Some(url),
                );
                emit_event(
                    &app,
                    &session_id,
                    "system",
                    Some("antigravity/auth-url"),
                    json!({ "url": url }),
                );
            }
        }
        push_stderr_tail(&tail, &line);
        emit_event(&app, &session_id, "stderr", None, json!({ "text": line }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;

    #[test]
    fn replay_ring_keeps_per_session_order_and_filters_target() {
        // Unique ids keep this test independent of other tests sharing the
        // process-global ring/seq maps. `emit_acp_event` stamps the seq then
        // files; the test reproduces those two steps directly.
        let sid = format!("session-replay-test-{}", std::process::id());
        for i in 1..=3u64 {
            let event = AcpEvent {
                session_id: sid.clone(),
                kind: "notification".into(),
                method: Some("session/update".into()),
                data: json!({ "i": i }),
                seq: bump_session_seq(&sid),
            };
            file_for_replay(&event);
        }
        let replayed = replay_events(&sid, 0, "main", 16);
        let seqs: Vec<u64> = replayed.iter().map(|event| event.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3], "replay must be oldest-first, gap-free");
        // since_seq is exclusive; limit is respected.
        let replayed = replay_events(&sid, 1, "main", 1);
        assert_eq!(replayed.len(), 1);
        assert_eq!(replayed[0].seq, 2);
    }

    #[test]
    fn strip_ansi_drops_csi_and_keeps_text() {
        assert_eq!(
            strip_ansi("\u{1b}[91m\u{1b}[1mError: \u{1b}[0mConfiguration is invalid"),
            "Error: Configuration is invalid"
        );
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn stderr_tail_keeps_last_lines_without_ansi() {
        let tail = Arc::new(Mutex::new(Vec::new()));
        push_stderr_tail(
            &tail,
            "\u{1b}[91mError: \u{1b}[0mConfiguration is invalid at OPENCODE_CONFIG_CONTENT",
        );
        push_stderr_tail(
            &tail,
            "↳ Missing key provider.marionette.models.grok/grok-4.7@500k.limit.output",
        );
        push_stderr_tail(&tail, "   ");
        let text = stderr_tail_text(&tail);
        assert!(text.contains("Error: Configuration is invalid at OPENCODE_CONFIG_CONTENT"));
        assert!(text.contains("Missing key"));
        assert!(!text.contains('\u{1b}'));
    }

    #[test]
    fn dsh_package_found_from_unwrapped_npm_launcher() {
        let root =
            std::env::temp_dir().join(format!("marionette-dsh-lookup-{}", std::process::id()));
        let package = root.join("node_modules").join("@deepseek-ai").join("dsh");
        fs::create_dir_all(package.join("lib")).unwrap();
        fs::write(package.join("package.json"), "{}").unwrap();
        assert_eq!(
            dsh_package_from_resolved(&package.join("lib").join("bin.js")),
            Some(package.clone())
        );
        assert_eq!(dsh_package_from_resolved(&root.join("dsh.cmd")), None);
        fs::remove_dir_all(root).unwrap();
    }

    /// ZCode desktop installs hide in custom dirs; the install dir has to come
    /// out of the Start-Menu shortcut's UTF-16 LocalBasePath run, with or
    /// without the trailing executable name.
    #[test]
    fn lnk_utf16_dir_finds_the_install_dir() {
        let dir = std::env::temp_dir().join(format!("marionette-zcode-lnk-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let write_lnk = |name: &str, text: &str| {
            let mut bytes: Vec<u8> = Vec::new();
            for ch in text.chars() {
                bytes.extend_from_slice(&(ch as u16).to_le_bytes());
            }
            let lnk = dir.join(name);
            fs::write(&lnk, bytes).unwrap();
            lnk
        };
        // Full target path …\ZCode.exe → parent dir.
        let lnk = write_lnk(
            "with-exe.lnk",
            "\0\0D:\\Program Files\\ZCode\\ZCode.exe\0\0",
        );
        assert_eq!(
            lnk_candidate_dirs(&lnk).first().map(PathBuf::as_path),
            Some(Path::new("D:\\Program Files\\ZCode"))
        );
        // Bare install-dir run works as-is.
        let lnk = write_lnk("bare-dir.lnk", "\0\0D:\\Apps\\ZCode\0\0");
        assert_eq!(
            lnk_candidate_dirs(&lnk).first().map(PathBuf::as_path),
            Some(Path::new("D:\\Apps\\ZCode"))
        );
        // Runs without a drive colon (app ids like dev.zcode.app) are ignored.
        let lnk = write_lnk("noise.lnk", "\0\0dev.zcode.app\0\0");
        assert_eq!(lnk_candidate_dirs(&lnk), Vec::<PathBuf>::new());
        fs::remove_dir_all(&dir).ok();
    }

    /// Real ZCode.lnk (probed 2026-10-23) stores LocalBasePath as ANSI
    /// (`D:\Program Files\ZCode\ZCode.exe`) and a UTF-16 even-aligned scan
    /// hits a junk run first (`D:\Program Files\ZCode``). Returning that
    /// first match and then giving up on the whole shortcut is how we
    /// missed a present desktop install.
    #[test]
    fn lnk_ansi_localbasepath_survives_utf16_junk_prefix() {
        let root =
            std::env::temp_dir().join(format!("marionette-zcode-ansi-{}", std::process::id()));
        let install = root.join("ZCode");
        let glm = install.join("resources").join("glm");
        fs::create_dir_all(&glm).unwrap();
        let cjs = glm.join("zcode.cjs");
        fs::write(&cjs, b"// stub\n").unwrap();

        let mut bytes = Vec::new();
        for ch in "D:\\Program Files\\ZCode`".chars() {
            bytes.extend_from_slice(&(ch as u16).to_le_bytes());
        }
        bytes.extend_from_slice(&[0, 0]);
        let ansi = format!("{}\\ZCode.exe", install.display());
        bytes.extend_from_slice(ansi.as_bytes());
        bytes.push(0);

        let lnk = root.join("ZCode.lnk");
        fs::write(&lnk, &bytes).unwrap();

        let found = lnk_candidate_dirs(&lnk)
            .into_iter()
            .map(|dir| dir.join("resources").join("glm").join("zcode.cjs"))
            .find(|p| p.is_file());
        assert_eq!(found.as_deref(), Some(cjs.as_path()));
        fs::remove_dir_all(&root).ok();
    }

    /// If this machine has the desktop CLI where the 2026-10-23 session
    /// looked, `zcode_bin_path` must find it — the UTF-16-only parser did not.
    #[test]
    fn zcode_bin_path_finds_desktop_cjs_when_installed() {
        let known = PathBuf::from(r"D:\Program Files\ZCode\resources\glm\zcode.cjs");
        if !known.is_file() {
            return;
        }
        assert_eq!(zcode_bin_path().as_deref(), Some(known.as_path()));
    }

    /// Effort must survive an agent that advertises no effort config option —
    /// that is exactly Grok, whose only transport is session/set_model `_meta`.
    #[test]
    fn effort_expands_without_a_config_id() {
        let updates = expand_config_updates(&json!({ "effortId": "low" }), None).unwrap();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].target, ConfigTarget::Effort);
        assert_eq!(updates[0].config_id, None);
        assert_eq!(updates[0].value, json!("low"));
    }

    /// End to end on the real wire shape: what session/new advertises for a
    /// custom catalog entry has to reach the re-assert gate unchanged.
    #[test]
    fn a_custom_catalog_menu_survives_parsing_into_the_reassert_gate() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "deepseek-flash",
                "availableModels": [{
                    "modelId": "deepseek-flash",
                    "name": "DeepSeek Flash (Official)",
                    "_meta": {
                        "reasoningEffort": "max",
                        "reasoningEfforts": [
                            { "id": "none", "label": "No Reasoning" },
                            { "id": "minimal", "label": "Minimal Effort" },
                            { "id": "low", "label": "Low Effort" },
                            { "id": "medium", "label": "Medium Effort" },
                            { "id": "high", "label": "High Effort" },
                            { "id": "xhigh", "label": "Extra High Effort" },
                            { "id": "max", "label": "Max Effort" }
                        ]
                    }
                }]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.effort_options.len(), 7);
        assert_eq!(reassertable_effort(&caps).as_deref(), Some("max"));
        assert_eq!(
            caps.model_effort_menus
                .get("deepseek-flash")
                .map(|m| m.len()),
            Some(7)
        );
        assert_eq!(
            caps.model_default_efforts
                .get("deepseek-flash")
                .map(String::as_str),
            Some("max")
        );
    }

    fn caps_with_effort(current: Option<&str>, menu: &[&str]) -> CapabilitySnapshot {
        CapabilitySnapshot {
            modes: Vec::new(),
            models: Vec::new(),
            thinking_effort: None,
            effort_options: menu
                .iter()
                .map(|id| ModeDef {
                    id: id.to_string(),
                    label: id.to_string(),
                    description: None,
                })
                .collect(),
            supports_cancel: true,
            current_mode: None,
            current_model: None,
            current_effort: None,
            current_effort_id: current.map(str::to_string),
            model_config_id: None,
            mode_config_id: None,
            effort_config_id: None,
            speed_options: Vec::new(),
            current_speed: None,
            permission_options: Vec::new(),
            permission_config_id: None,
            current_permission: None,
            permission_label: None,
            prompt_image: true,
            agent_prompt_image: None,
            model_images: HashMap::new(),
            model_context_sizes: HashMap::new(),
            model_effort_menus: HashMap::new(),
            model_default_efforts: HashMap::new(),
            effort_reject_models: Vec::new(),
            effort_in_model_id: false,
        }
    }

    /// A model switch re-asserts the session's level, and a custom Grok catalog
    /// entry goes past the old trio — dropping `max` there silently resets a
    /// DeepSeek/teamo session to the model default.
    #[test]
    fn a_model_switch_reasserts_levels_past_the_old_trio() {
        let deepseek = caps_with_effort(
            Some("max"),
            &["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        );
        assert_eq!(reassertable_effort(&deepseek).as_deref(), Some("max"));

        let grok47 = caps_with_effort(Some("xhigh"), &["xhigh", "high", "medium", "low"]);
        assert_eq!(reassertable_effort(&grok47).as_deref(), Some("xhigh"));

        let low = caps_with_effort(Some("low"), &["xhigh", "high", "medium", "low"]);
        assert_eq!(reassertable_effort(&low).as_deref(), Some("low"));
    }

    /// Never re-assert a level the session did not advertise: an older harness
    /// build publishes no menu at all, where only the historical trio was sent.
    #[test]
    fn a_model_switch_never_invents_a_level() {
        let no_menu = caps_with_effort(Some("high"), &[]);
        assert_eq!(reassertable_effort(&no_menu).as_deref(), Some("high"));
        let no_menu_max = caps_with_effort(Some("max"), &[]);
        assert_eq!(reassertable_effort(&no_menu_max), None);

        let outside_menu = caps_with_effort(Some("max"), &["high", "medium", "low"]);
        assert_eq!(reassertable_effort(&outside_menu), None);

        let unknown = caps_with_effort(None, &["high", "medium", "low"]);
        assert_eq!(reassertable_effort(&unknown), None);
    }

    fn grok_mixed_catalog() -> Value {
        json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "deepseek-flash",
                "availableModels": [
                    {
                        "modelId": "deepseek-flash",
                        "name": "DeepSeek Flash (Official)",
                        "_meta": {
                            "reasoningEffort": "max",
                            "reasoningEfforts": [
                                { "id": "none", "label": "No Reasoning" },
                                { "id": "minimal", "label": "Minimal" },
                                { "id": "low", "label": "Low" },
                                { "id": "medium", "label": "Medium" },
                                { "id": "high", "label": "High" },
                                { "id": "xhigh", "label": "Extra High" },
                                { "id": "max", "label": "Max", "default": true }
                            ]
                        }
                    },
                    {
                        "modelId": "grok-4.6",
                        "name": "Grok 4.6",
                        "_meta": {
                            "reasoningEffort": "high",
                            "reasoningEfforts": [
                                { "id": "xhigh", "label": "Extra High" },
                                { "id": "high", "label": "High", "default": true },
                                { "id": "medium", "label": "Medium" },
                                { "id": "low", "label": "Low" }
                            ]
                        }
                    }
                ]
            }
        })
    }

    /// A Grok catalog mixes DeepSeek `max` with grok-4.6's four-level menu.
    /// Switching onto grok-4.6 must drop `max` (xAI 400) and take that model's
    /// default; a shared level like `high` must survive.
    #[test]
    fn a_model_switch_clamps_effort_to_the_target_menu() {
        let caps = parse_session_capabilities(&grok_mixed_catalog());
        assert_eq!(caps.current_effort_id.as_deref(), Some("max"));
        assert_eq!(caps.effort_options.len(), 7);
        assert_eq!(
            caps.model_default_efforts
                .get("grok-4.6")
                .map(String::as_str),
            Some("high")
        );

        assert_eq!(
            effort_for_model(&caps, "grok-4.6", &BridgeEffortGate::NotBridge).as_deref(),
            Some("high")
        );
        assert_eq!(
            effort_for_model(&caps, "deepseek-flash", &BridgeEffortGate::NotBridge).as_deref(),
            Some("max")
        );
        assert_eq!(clamp_effort_id(&caps, "grok-4.6", "max"), "high");
        assert_eq!(clamp_effort_id(&caps, "grok-4.6", "low"), "low");
        assert_eq!(clamp_effort_id(&caps, "deepseek-flash", "max"), "max");

        let mut on_high = caps.clone();
        on_high.current_effort_id = Some("high".to_string());
        assert_eq!(
            effort_for_model(&on_high, "grok-4.6", &BridgeEffortGate::NotBridge).as_deref(),
            Some("high")
        );
    }

    /// Bridged models (marionette prefix) split three ways on
    /// [`BridgeEffortGate`] (2026-11-13):
    /// - grok bridge without a written menu — 5f796506 stands: no effort
    ///   (grok answers any value with -32602 "unknown reasoning_effort
    ///   value", 2026-11-12 dev.log);
    /// - grok bridge with the menu we write into the owned table — pick from
    ///   that menu (current level when it fits, else its default);
    /// - non-grok bridges (dsh/zcode/opencode) — session-level knobs, the
    ///   advertised catalog/reassert path as before 5f796506.
    /// Menu-less non-bridged ids keep the transparent pass-through.
    #[test]
    fn bridged_effort_gates_by_menu() {
        let caps = parse_session_capabilities(&grok_mixed_catalog());
        assert!(is_bridge_native_model_id("marionette/grok/grok-4.6"));
        assert!(is_bridge_native_model_id("marionette::provider/model"));
        assert!(is_bridge_native_model_id("marionette\\engine\\model"));
        assert!(!is_bridge_native_model_id("grok-4.6"));
        assert!(!is_bridge_native_model_id("deepseek-flash"));

        // grok bridge, no written menu → None (5f796506 behavior).
        assert_eq!(
            effort_for_model(&caps, "marionette/grok/grok-4.6", &BridgeEffortGate::NoMenu),
            None
        );

        // grok bridge with the written menu: current "max" rides (it is in the
        // menu), an off-menu current falls to the menu's default "high".
        let menu = BridgeEffortGate::Menu(vec![
            "low".into(),
            "medium".into(),
            "high".into(),
            "max".into(),
        ]);
        assert_eq!(
            effort_for_model(&caps, "marionette/grok/grok-4.6", &menu).as_deref(),
            Some("max")
        );
        let mut off_menu = caps.clone();
        off_menu.current_effort_id = Some("xhigh".to_string());
        assert_eq!(
            effort_for_model(&off_menu, "marionette/grok/grok-4.6", &menu).as_deref(),
            Some("high")
        );
        // Menu gate snaps off-menu values onto the default.
        assert_eq!(menu.clamp("warp9"), "high");
        assert_eq!(menu.clamp("low"), "low");

        // Non-grok bridges: session-level knob path (reassertable "max").
        assert_eq!(
            effort_for_model(
                &caps,
                "marionette::provider/model",
                &BridgeEffortGate::NotBridge
            )
            .as_deref(),
            Some("max")
        );
        assert_eq!(
            effort_for_model(
                &caps,
                "marionette\\engine\\model",
                &BridgeEffortGate::NotBridge
            )
            .as_deref(),
            Some("max")
        );
        // 2026-10-30 批次的透传设计不动：无前缀的无菜单模型带当前档位。
        assert_eq!(
            effort_for_model(&caps, "deepseek-flash", &BridgeEffortGate::NotBridge).as_deref(),
            Some("max")
        );
    }

    /// A set_config_option echo has no `models` field. The per-model menus
    /// from session/new have to survive, or the clamp after a model switch
    /// has nothing to read.
    #[test]
    fn a_config_echo_keeps_per_model_effort_menus() {
        let prev = parse_session_capabilities(&grok_mixed_catalog());
        let mut echo = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model", "name": "Model", "category": "model", "type": "select",
                "currentValue": "grok-4.6",
                "options": [
                    { "value": "deepseek-flash", "name": "DeepSeek Flash" },
                    { "value": "grok-4.6", "name": "Grok 4.6" }
                ]
            }]
        }));
        assert!(echo.model_effort_menus.is_empty());
        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(
            echo.model_effort_menus.get("grok-4.6").map(|m| m.len()),
            Some(4)
        );
        assert_eq!(echo.current_effort_id.as_deref(), Some("max"));
        assert_eq!(
            effort_for_model(&echo, "grok-4.6", &BridgeEffortGate::NotBridge).as_deref(),
            Some("high")
        );
    }

    /// The effort-reject latch is learned from a failed write, never from a
    /// response, so a config echo must not drop it — otherwise every model
    /// switch would re-arm the doomed writes grok ≥1.0.5x rejects for GLM
    /// entries (`-32602 "does not support reasoning effort"`).
    #[test]
    fn a_config_echo_keeps_the_effort_reject_latch() {
        let mut prev = parse_session_capabilities(&grok_mixed_catalog());
        prev.effort_reject_models.push("zai-glm-5.3".to_string());
        let mut echo = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model", "name": "Model", "category": "model", "type": "select",
                "currentValue": "zai-glm-5.3",
                "options": [
                    { "value": "deepseek-flash", "name": "DeepSeek Flash" },
                    { "value": "zai-glm-5.3", "name": "GLM 5.3" }
                ]
            }]
        }));
        assert!(echo.effort_reject_models.is_empty());
        carry_forward_unsaid(&mut echo, &prev);
        assert!(effort_write_rejected(&echo, Some("zai-glm-5.3")));
        assert!(!effort_write_rejected(&echo, Some("deepseek-flash")));
    }

    /// grok words a per-model rejection and a bad value differently; only the
    /// former may latch the knob off.
    #[test]
    fn effort_reject_matches_groks_gate_error_only() {
        let gate = r#"{"code":-32602,"message":"Invalid params","data":"the session's current model does not support reasoning effort"}"#;
        assert!(is_invalid_params(gate));
        assert!(is_effort_reject_error(gate));

        let unknown =
            r#"{"code":-32602,"message":"Invalid params","data":"unknown reasoning_effort value"}"#;
        assert!(is_invalid_params(unknown));
        assert!(!is_effort_reject_error(unknown));
    }

    /// Without a per-model catalog the new helpers equal the old session-wide
    /// gate, so DeepSeek Harness / Claude keep their existing behaviour.
    #[test]
    fn effort_for_model_falls_back_without_a_catalog() {
        let deepseek = caps_with_effort(
            Some("max"),
            &["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        );
        assert_eq!(
            effort_for_model(&deepseek, "whatever", &BridgeEffortGate::NotBridge).as_deref(),
            reassertable_effort(&deepseek).as_deref()
        );
        assert_eq!(clamp_effort_id(&deepseek, "whatever", "max"), "max");
        assert_eq!(clamp_effort_id(&deepseek, "whatever", "nope"), "nope");
    }

    #[test]
    fn grok_execute_mode_tries_default_before_legacy_build() {
        assert_eq!(
            grok_mode_ids_to_try("build"),
            vec!["default".to_string(), "build".to_string()]
        );
        assert_eq!(
            grok_mode_ids_to_try("default"),
            vec!["default".to_string(), "build".to_string()]
        );
        assert_eq!(grok_mode_ids_to_try("plan"), vec!["plan".to_string()]);
        assert!(is_unknown_mode_id(
            r#"{"code":-32602,"message":"Invalid params","data":"unknown mode id: build"}"#
        ));
        assert!(!is_unknown_mode_id(
            r#"{"code":-32602,"message":"Invalid params","data":"unknown config option: mode"}"#
        ));
    }

    /// A mode change must stay recognisable as a *mode* after expansion, or the
    /// -32601 retry has no way to pick session/set_mode.
    #[test]
    fn mode_keeps_its_target_through_expansion() {
        let updates = expand_config_updates(&json!({ "mode": "plan" }), None).unwrap();
        assert_eq!(updates[0].target, ConfigTarget::Mode);
        assert_eq!(updates[0].config_id.as_deref(), Some("mode"));

        // Passthrough form must classify too (Composer sends this shape).
        let passthrough =
            expand_config_updates(&json!({ "configId": "mode", "value": "build" }), None).unwrap();
        assert_eq!(passthrough[0].target, ConfigTarget::Mode);
    }

    #[test]
    fn method_not_found_is_distinguished_from_a_rejected_value() {
        assert!(is_method_not_found(
            r#"{"code":-32601,"message":"Method not found"}"#
        ));
        // A rejected *value* must not trigger the legacy retry.
        assert!(!is_method_not_found(
            r#"{"code":-32602,"message":"Unknown config option: effort"}"#
        ));
    }

    /// Grok ≥ 1.0 answers -32602 for a config id it never advertised, and only
    /// that case may fall back to the per-knob RPC.
    #[test]
    fn only_unadvertised_config_ids_fall_back_on_invalid_params() {
        assert!(is_invalid_params(
            r#"{"code":-32602,"message":"Invalid params"}"#
        ));
        assert!(!is_invalid_params(
            r#"{"code":-32601,"message":"Method not found"}"#
        ));

        // Grok advertises `model` but no `mode`/`effort` option.
        let mut caps = parse_session_capabilities(&json!({ "sessionId": "s1" }));
        caps.model_config_id = Some("model".to_string());
        assert!(config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Model,
            "model"
        ));
        assert!(!config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Mode,
            "mode"
        ));
        assert!(!config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Effort,
            "effort"
        ));
        // Claude's advertised effort id must never take the legacy path.
        caps.effort_config_id = Some("effort".to_string());
        assert!(config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Effort,
            "effort"
        ));
        // No snapshot at all: nothing is advertised, so nothing is trusted.
        assert!(!config_id_is_advertised(None, ConfigTarget::Model, "model"));
    }

    /// Grok reports its ceiling only here, so this is the whole reason the
    /// Usage panel can show `used / size` for it at all.
    #[test]
    fn context_size_comes_from_the_current_model_entry() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "grok-4.5",
                "availableModels": [
                    { "modelId": "other", "_meta": { "totalContextTokens": 111 } },
                    { "modelId": "grok-4.5", "_meta": { "totalContextTokens": 500000 } }
                ]
            }
        });
        assert_eq!(advertised_context_size(&response), Some(500000));

        // Agents that never advertise a ceiling must yield None, not a guess.
        assert_eq!(advertised_context_size(&json!({ "sessionId": "s1" })), None);
    }

    /// The ceiling map covers the whole catalog, so a later model switch can
    /// move the Usage meter off whatever model was current at session/new.
    #[test]
    fn model_context_sizes_cover_the_whole_catalog() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "qwen-small",
                "availableModels": [
                    { "modelId": "qwen-small", "_meta": { "totalContextTokens": 262144 } },
                    { "modelId": "grok-4.6", "_meta": { "totalContextTokens": 500000 } },
                    { "modelId": "big", "contextWindow": 1048576 },
                    { "modelId": "no-ceiling", "_meta": { "agentType": "x" } }
                ]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.model_context_sizes.get("qwen-small"), Some(&262144));
        assert_eq!(caps.model_context_sizes.get("grok-4.6"), Some(&500000));
        assert_eq!(caps.model_context_sizes.get("big"), Some(&1048576));
        assert!(!caps.model_context_sizes.contains_key("no-ceiling"));

        // No catalog (Claude/Codex/OpenCode) → empty map, never a guess.
        assert!(parse_session_capabilities(&json!({ "sessionId": "s1" }))
            .model_context_sizes
            .is_empty());
    }

    /// Grok puts model + effort on `models.*`, not configOptions — typed ACP
    /// parse alone must not leave current_model empty.
    #[test]
    fn grok_models_field_fills_current_model_and_effort() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "grok-4.5",
                "availableModels": [{
                    "modelId": "grok-4.5",
                    "name": "Grok 4.5",
                    "_meta": {
                        "reasoningEffort": "high",
                        "reasoningEfforts": [
                            { "id": "high", "label": "High Effort" },
                            { "id": "medium", "label": "Medium Effort" },
                            { "id": "low", "label": "Low Effort" }
                        ]
                    }
                }]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.current_model.as_deref(), Some("grok-4.5"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("high"));
        assert_eq!(caps.models.len(), 1);
        assert_eq!(caps.effort_options.len(), 3);
        assert!(caps.effort_options.iter().any(|o| o.id == "low"));
        assert!(!caps.effort_in_model_id);
        assert_eq!(wire_model_id(&caps, "grok-4.5", Some("low")), "grok-4.5");
    }

    /// `@openma/deepseek-harness-acp` 0.4.x session/new: sandbox levels live in
    /// both `modes` and configOption `mode` (Permissions); agent presets live
    /// under configOption `agent` (Standard / PTC / Minimal / Creator).
    fn openma_dsh_session_new() -> Value {
        json!({
            "sessionId": "s-dsh",
            "modes": {
                "currentModeId": "workspace-write",
                "availableModes": [
                    { "id": "read-only", "name": "Read-only",
                      "description": "Bash and file mutations are denied by the sandbox" },
                    { "id": "workspace-write", "name": "Workspace write",
                      "description": "Writes are confined to the session workspace" },
                    { "id": "danger-full-access", "name": "Full access",
                      "description": "No sandbox confinement" }
                ]
            },
            "configOptions": [
                {
                    "type": "select", "id": "mode", "name": "Permissions",
                    "category": "mode", "currentValue": "workspace-write",
                    "options": [
                        { "value": "read-only", "name": "Read-only" },
                        { "value": "workspace-write", "name": "Workspace write" },
                        { "value": "danger-full-access", "name": "Full access" }
                    ]
                },
                {
                    "type": "select", "id": "collaboration_mode",
                    "name": "Collaboration mode", "currentValue": "default",
                    "options": [
                        { "value": "default", "name": "Default" },
                        { "value": "plan", "name": "Plan" }
                    ]
                },
                {
                    "type": "select", "id": "model", "name": "Model",
                    "category": "model",
                    "currentValue": "deepseek-official::deepseek-flash",
                    "options": [
                        { "value": "deepseek-official::deepseek-flash",
                          "name": "DeepSeek-V41-Flash (DeepSeek)" },
                        { "value": "deepseek-official::deepseek-v4-pro",
                          "name": "DeepSeek-V4-Pro (DeepSeek)" }
                    ]
                },
                {
                    "type": "select", "id": "effort", "name": "Reasoning",
                    "category": "thought_level", "currentValue": "high",
                    "options": [
                        { "value": "off", "name": "Off" },
                        { "value": "low", "name": "Low" },
                        { "value": "high", "name": "High" },
                        { "value": "max", "name": "Max" }
                    ]
                },
                {
                    "type": "select", "id": "agent", "name": "Agent",
                    "currentValue": "standard",
                    "options": [
                        { "value": "standard", "name": "Standard",
                          "description": "Agent preset \"standard\"" },
                        { "value": "ptc", "name": "ptc",
                          "description": "Agent preset \"ptc\"" },
                        { "value": "minimal", "name": "Minimal",
                          "description": "Agent preset \"minimal\"" },
                        { "value": "cordis", "name": "Creator",
                          "description": "Agent preset \"cordis\"" }
                    ]
                }
            ]
        })
    }

    #[test]
    fn openma_dsh_agent_presets_are_the_mode_chip() {
        let caps = parse_session_capabilities(&openma_dsh_session_new());
        assert_eq!(
            caps.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            vec!["standard", "ptc", "minimal", "cordis"]
        );
        assert_eq!(
            caps.modes
                .iter()
                .map(|m| m.label.clone())
                .collect::<Vec<_>>(),
            vec!["Standard", "PTC", "Minimal", "Creator"]
        );
        assert_eq!(caps.current_mode.as_deref(), Some("standard"));
        assert_eq!(caps.mode_config_id.as_deref(), Some("agent"));

        assert_eq!(caps.permission_config_id.as_deref(), Some("mode"));
        assert_eq!(caps.permission_label.as_deref(), Some("Permissions"));
        assert_eq!(
            caps.permission_options
                .iter()
                .map(|m| m.id.clone())
                .collect::<Vec<_>>(),
            vec!["read-only", "workspace-write", "danger-full-access"]
        );
        assert_eq!(caps.current_permission.as_deref(), Some("workspace-write"));

        assert_eq!(caps.model_config_id.as_deref(), Some("model"));
        assert_eq!(caps.models.len(), 2);
        assert_eq!(caps.effort_config_id.as_deref(), Some("effort"));
        assert_eq!(
            caps.effort_options
                .iter()
                .map(|o| o.id.clone())
                .collect::<Vec<_>>(),
            vec!["off", "low", "high", "max"]
        );

        let updates = expand_config_updates(&json!({ "mode": "minimal" }), Some(&caps)).unwrap();
        assert_eq!(updates[0].config_id.as_deref(), Some("agent"));
        assert_eq!(updates[0].value, json!("minimal"));
    }

    /// The three `configOptions` DeepSeek Harness returns, with `current` on the
    /// model select. `reasoning` is the effort knob (as 推理档位) and `sandbox`
    /// (文件权限) is not a Composer knob at all.
    fn deepseek_config_options(current: &str) -> Value {
        json!([
            {
                "type": "select",
                "id": "model",
                "name": "模型",
                "category": "model",
                "currentValue": current,
                "options": [
                    { "group": "deepseek-official", "name": "DeepSeek", "options": [
                        { "value": "deepseek-official::deepseek-flash", "name": "DeepSeek-V4.1-Flash" },
                        { "value": "deepseek-official::deepseek-v4-pro", "name": "DeepSeek-V4-Pro" }
                    ] },
                    { "group": "xai", "name": "xai", "options": [
                        { "value": "xai::grok-4.6", "name": "Grok 4.6" }
                    ] }
                ]
            },
            {
                "type": "select",
                "id": "reasoning",
                "name": "推理档位",
                "category": "model",
                "currentValue": "high",
                "options": [
                    { "value": "off", "name": "关闭" },
                    { "value": "low", "name": "低" },
                    { "value": "high", "name": "高" },
                    { "value": "max", "name": "最高" }
                ]
            },
            {
                "type": "select",
                "id": "sandbox",
                "name": "文件权限",
                "category": "mode",
                "currentValue": "workspace-write",
                "options": [
                    { "value": "read-only", "name": "只读" },
                    { "value": "workspace-write", "name": "可写工作区" },
                    { "value": "danger-full-access", "name": "完全访问" }
                ]
            }
        ])
    }

    /// `session/new` as deepseek-acp 0.9.0 answers it (grouped model catalog;
    /// the app's own run reports the same models with the provider prefix
    /// dropped when DeepSeek is the only reachable provider).
    fn deepseek_session_new() -> Value {
        json!({
            "sessionId": "s1",
            "configOptions": deepseek_config_options("deepseek-official::deepseek-flash"),
            "modes": {
                "availableModes": [
                    { "id": "default", "name": "常规" },
                    { "id": "plan", "name": "计划" }
                ],
                "currentModeId": "default"
            }
        })
    }

    /// DeepSeek Harness ships its 推理档位 select as `category: "model"` and its
    /// 文件权限 select as `category: "mode"` (probed 2026-09-25, deepseek-acp
    /// 0.9.0). Trusting the category handed the Composer 关闭/低/高/最高 as the
    /// model list and the sandbox levels as the modes, so no real model could be
    /// picked. The id decides now — and both parse paths have to agree.
    #[test]
    fn mislabelled_config_options_do_not_steal_a_knob() {
        let response = deepseek_session_new();

        let typed: acp_schema::NewSessionResponse =
            serde_json::from_value(response.clone()).expect("typed ACP parse");
        let legacy = legacy_modes_from_json(&response);
        let held = KnobClaims {
            mode: legacy.is_some(),
            ..KnobClaims::default()
        };
        for caps in [
            parse_capabilities_from_typed(typed, legacy.clone(), held),
            parse_capabilities_fallback(&response, legacy, held),
            parse_session_capabilities(&response),
        ] {
            assert_eq!(
                caps.models.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
                vec![
                    "deepseek-official::deepseek-flash",
                    "deepseek-official::deepseek-v4-pro",
                    "xai::grok-4.6"
                ]
            );
            assert_eq!(
                caps.current_model.as_deref(),
                Some("deepseek-official::deepseek-flash")
            );
            assert_eq!(caps.model_config_id.as_deref(), Some("model"));

            // The reasoning select is the effort knob, not a model catalog.
            assert_eq!(caps.effort_config_id.as_deref(), Some("reasoning"));
            assert_eq!(
                caps.effort_options
                    .iter()
                    .map(|o| o.id.clone())
                    .collect::<Vec<_>>(),
                vec!["off", "low", "high", "max"]
            );
            assert_eq!(caps.current_effort_id.as_deref(), Some("high"));

            // The pre-v2 `modes` field owns the mode knob; the sandbox select is
            // a knob of its own. Nothing names a mode config option, so mode
            // changes route through session/set_mode (the RPC that takes exactly
            // these ids).
            assert_eq!(
                caps.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
                vec!["default", "plan"]
            );
            assert_eq!(caps.current_mode.as_deref(), Some("default"));
            assert_eq!(caps.mode_config_id, None);

            // 文件权限 takes the permission knob — not the mode one, despite its
            // `category: "mode"`. Its own label rides along so the chip is not
            // hard-coded to DSH's wording.
            assert_eq!(caps.permission_config_id.as_deref(), Some("sandbox"));
            assert_eq!(caps.permission_label.as_deref(), Some("文件权限"));
            assert_eq!(
                caps.permission_options
                    .iter()
                    .map(|o| o.id.clone())
                    .collect::<Vec<_>>(),
                vec!["read-only", "workspace-write", "danger-full-access"]
            );
            assert_eq!(caps.current_permission.as_deref(), Some("workspace-write"));
        }
    }

    /// Codex model rows are gated by the CLI version, and `codex-acp` ships its
    /// own pinned copy — so the ambient CLI is only worth handing over when it
    /// reaches the floor. An older one must stay ignored (its menu is shorter,
    /// never longer). See `CODEX_ACP_MIN_CLIENT`.
    #[test]
    fn codex_cli_floor_keeps_short_menus_off_the_adapter() {
        // The version this machine actually has: below the floor.
        assert!(!codex_cli_passes_floor("0.171.0"));
        // The adapter's own bundle: also below.
        assert!(!codex_cli_passes_floor("0.176.1"));
        // One patch short of gpt-6.3-astra (probed: the row is missing).
        assert!(!codex_cli_passes_floor("0.177.0"));
        // The floor itself and anything newer.
        assert!(codex_cli_passes_floor("0.177.1"));
        assert!(codex_cli_passes_floor("0.177.3"));
        assert!(codex_cli_passes_floor("1.0.0"));
        // Prereleases order by their numeric core: a newer core passes, an
        // older minor does not. A prerelease of the floor itself is treated as
        // older than the floor — `is_newer` ranks a stable release above the
        // prerelease of the same number, and only stable builds were probed.
        assert!(!codex_cli_passes_floor("0.177.1-beta.2"));
        assert!(codex_cli_passes_floor("0.177.2-alpha.1"));
        assert!(!codex_cli_passes_floor("0.176.9-alpha.4"));
        // No usable version → keep the bundle.
        assert!(!codex_cli_passes_floor(""));
        assert!(!codex_cli_passes_floor("garbage"));

        // Escape hatch: any of these spellings pins the adapter's own copy.
        assert!(force_bundled_codex(Some("bundle")));
        assert!(force_bundled_codex(Some(" BUNDLE ")));
        assert!(force_bundled_codex(Some("builtin")));
        assert!(force_bundled_codex(Some("off")));
        assert!(!force_bundled_codex(Some("ambient")));
        assert!(!force_bundled_codex(None));
    }

    /// The stale copy in the active npm prefix must not veto a newer one further
    /// down PATH (2026-12-12: `D:\npm-global` 0.171.0 outranked a 0.177.3 that
    /// was genuinely usable, and a first-match gate rejected the machine).
    #[test]
    fn newest_codex_candidate_skips_the_ranked_but_stale_copy() {
        let versions = |path: &str| -> Option<String> {
            match path {
                "stale" => Some("0.171.0".to_string()),
                "bundle-ish" => Some("0.176.1".to_string()),
                "good" => Some("0.177.3".to_string()),
                "better" => Some("0.178.0".to_string()),
                "unreadable" => None,
                _ => Some("garbage".to_string()),
            }
        };
        let all = [
            "stale",
            "bundle-ish",
            "unreadable",
            "good",
            "better",
            "garbage",
        ];
        let picked = newest_codex_candidate(&all.iter().map(|s| s.to_string()).collect::<Vec<_>>(), versions);
        assert_eq!(
            picked,
            Some(("better".to_string(), "0.178.0".to_string()))
        );

        // Only the stale ones present → nothing to hand over.
        let stale_only = ["stale", "bundle-ish"];
        assert_eq!(
            newest_codex_candidate(
                &stale_only.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                versions
            ),
            None
        );

        // Ties keep the earlier (higher-ranked) candidate.
        let tie = ["good", "good"];
        assert_eq!(
            newest_codex_candidate(&tie.iter().map(|s| s.to_string()).collect::<Vec<_>>(), versions),
            Some(("good".to_string(), "0.177.3".to_string()))
        );
    }

    /// Codex advertises its own read-only/agent/full-access switch as `mode`,
    /// a `collaboration_mode` plan switch and a `model_config` fast-mode toggle
    /// (probed 2026-09-25, codex-acp 1.10.0). Only `mode` may fill the mode knob.
    #[test]
    fn model_config_and_collaboration_mode_stay_off_the_mode_knob() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                  "currentValue": "agent",
                  "options": [
                      { "value": "read-only", "name": "Ask for approval" },
                      { "value": "agent", "name": "Approve for me" },
                      { "value": "agent-full-access", "name": "Full access" }
                  ] },
                { "id": "collaboration_mode", "name": "Collaboration mode",
                  "category": "collaboration_mode", "type": "select", "currentValue": "default",
                  "options": [
                      { "value": "default", "name": "Default" },
                      { "value": "plan", "name": "Plan" }
                  ] },
                { "id": "model", "name": "Model", "category": "model", "type": "select",
                  "currentValue": "gpt-5.6-terra",
                  "options": [ { "value": "gpt-5.6-terra", "name": "GPT-5.6-Terra" } ] },
                { "id": "reasoning_effort", "name": "Reasoning effort",
                  "category": "thought_level", "type": "select", "currentValue": "medium",
                  "options": [
                      { "value": "low", "name": "Low" },
                      { "value": "medium", "name": "Medium" }
                  ] },
                { "id": "fast-mode", "name": "Fast mode", "category": "model_config",
                  "type": "select", "currentValue": "off",
                  "options": [
                      { "value": "off", "name": "Off" },
                      { "value": "on", "name": "On" }
                  ] }
            ],
            "modes": {
                "availableModes": [
                    { "id": "read-only", "name": "Ask for approval" },
                    { "id": "agent", "name": "Approve for me" },
                    { "id": "agent-full-access", "name": "Full access" }
                ],
                "currentModeId": "agent"
            }
        });

        let caps = parse_session_capabilities(&response);
        assert_eq!(
            caps.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            vec!["read-only", "agent", "agent-full-access"]
        );
        assert_eq!(caps.mode_config_id.as_deref(), Some("mode"));
        assert_eq!(caps.current_mode.as_deref(), Some("agent"));
        assert_eq!(caps.model_config_id.as_deref(), Some("model"));
        assert_eq!(caps.models.len(), 1);
        assert_eq!(caps.effort_config_id.as_deref(), Some("reasoning_effort"));
        assert_eq!(
            caps.effort_options
                .iter()
                .map(|o| o.id.clone())
                .collect::<Vec<_>>(),
            vec!["low", "medium"]
        );
        assert!(!caps.effort_in_model_id);
        // Codex has no separate permission select — its `mode` *is* the
        // permission axis — so nothing may invent a second control for it.
        assert_eq!(caps.permission_config_id, None);
        assert!(caps.permission_options.is_empty());
    }

    /// Codex Fast / Ultrafast are boolean config options. They must parse into
    /// their own knob (never steal mode/effort), and the current tier must come
    /// from the boolean currentValue.
    #[test]
    fn speed_boolean_options_land_on_their_own_knob() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "model", "name": "Model", "category": "model", "type": "select",
                  "currentValue": "gpt-6.3-astra",
                  "options": [ { "value": "gpt-6.3-astra", "name": "GPT-6.3 Astra" } ] },
                { "id": "reasoning_effort", "name": "Reasoning effort", "category": "thought_level",
                  "type": "select", "currentValue": "medium",
                  "options": [
                      { "value": "low", "name": "Low" },
                      { "value": "medium", "name": "Medium" },
                      { "value": "persistent", "name": "Persistent",
                        "description": "Keep working on long-running tasks" }
                  ] },
                { "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                  "currentValue": "agent",
                  "options": [ { "value": "agent", "name": "Agent" } ] },
                { "id": "fast-mode", "name": "Fast mode", "description": "2x speed, increased usage",
                  "category": "speed", "type": "boolean", "currentValue": true }
            ]
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(
            caps.speed_options
                .iter()
                .map(|o| (o.id.as_str(), o.config_id.as_str(), o.label.as_str()))
                .collect::<Vec<_>>(),
            vec![("fast", "fast-mode", "Fast mode")]
        );
        assert_eq!(
            caps.speed_options[0].description.as_deref(),
            Some("2x speed, increased usage")
        );
        assert_eq!(caps.current_speed.as_deref(), Some("fast"));
        // The speed toggle did not steal another knob.
        assert_eq!(caps.effort_config_id.as_deref(), Some("reasoning_effort"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("medium"));
        assert_eq!(caps.mode_config_id.as_deref(), Some("mode"));
        assert_eq!(caps.current_mode.as_deref(), Some("agent"));
        // Persistent is a normal effort level, carried as the agent wrote it.
        assert!(caps
            .effort_options
            .iter()
            .any(|o| o.id == "persistent"
                && o.description.as_deref() == Some("Keep working on long-running tasks")));
    }

    /// A client that does not advertise boolean config options gets the same
    /// tier as an on/off select. The tier still parses.
    #[test]
    fn speed_select_fallback_picks_the_on_description() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "fast-mode", "name": "Fast mode", "category": "speed", "type": "select",
                "currentValue": "off",
                "options": [
                    { "value": "off", "name": "Off", "description": "Default speed, normal usage" },
                    { "value": "on", "name": "On", "description": "1.5x speed, increased usage" }
                ]
            }]
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.speed_options.len(), 1);
        assert_eq!(caps.speed_options[0].id, "fast");
        assert_eq!(
            caps.speed_options[0].description.as_deref(),
            Some("1.5x speed, increased usage")
        );
        assert_eq!(caps.current_speed, None);
    }

    /// A speed patch only ever names tiers the agent advertised: a named tier
    /// maps to its own config id with `true`, and "standard" turns every
    /// advertised tier off. An unadvertised tier fails closed.
    #[test]
    fn speed_patch_uses_advertised_ids_and_fails_closed() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "fast-mode", "name": "Fast mode", "category": "speed", "type": "boolean",
                  "currentValue": false },
                { "id": "ultrafast-mode", "name": "Ultrafast mode", "category": "speed",
                  "type": "boolean", "currentValue": false }
            ]
        });
        let caps = parse_session_capabilities(&response);

        let on = expand_config_updates(&json!({ "speed": "fast" }), Some(&caps)).unwrap();
        assert_eq!(on.len(), 1);
        assert_eq!(on[0].target, ConfigTarget::Speed);
        assert_eq!(on[0].config_id.as_deref(), Some("fast-mode"));
        assert_eq!(on[0].value, Value::Bool(true));

        let ultra = expand_config_updates(&json!({ "speed": "ultrafast" }), Some(&caps)).unwrap();
        assert_eq!(ultra[0].config_id.as_deref(), Some("ultrafast-mode"));

        let off = expand_config_updates(&json!({ "speed": null }), Some(&caps)).unwrap();
        assert_eq!(off.len(), 2);
        assert!(off.iter().all(|u| u.value == Value::Bool(false)));
        assert_eq!(
            off.iter()
                .map(|u| u.config_id.clone().unwrap())
                .collect::<Vec<_>>(),
            vec!["fast-mode", "ultrafast-mode"]
        );

        let err = expand_config_updates(&json!({ "speed": "warp" }), Some(&caps)).unwrap_err();
        assert!(err.contains("does not advertise"));
    }

    /// ACP v1 boolean options need the `type: "boolean"` discriminator; without
    /// it codex-acp answers -32602 ("expected string, received boolean").
    #[test]
    fn boolean_config_option_carries_its_type_discriminator() {
        let on = config_option_params("s1", "fast-mode", &Value::Bool(true));
        assert_eq!(on["type"], "boolean");
        assert_eq!(on["value"], true);
        assert_eq!(on["configId"], "fast-mode");
        let id = config_option_params("s1", "model", &json!("gpt-6.3-astra"));
        assert!(id.get("type").is_none());
        assert_eq!(id["value"], "gpt-6.3-astra");
    }

    /// Codex ACP 2.x with an empty catalog (gateway listed none of the ChatGPT
    /// models) still reports the live model as `gpt-5.6-luna[xhigh]` and omits
    /// `reasoning_effort`. Peel that into a base model + current effort so the
    /// Composer can show the chip; the menu itself comes from the supplement.
    #[test]
    fn codex_empty_catalog_peels_combined_current_model() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "availableModels": [],
                "currentModelId": "gpt-5.6-luna[xhigh]"
            },
            "configOptions": [{
                "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                "currentValue": "agent",
                "options": [
                    { "value": "read-only", "name": "Read-only" },
                    { "value": "agent", "name": "Agent" }
                ]
            }]
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.current_model.as_deref(), Some("gpt-5.6-luna"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("xhigh"));
        assert_eq!(caps.effort_config_id, None);
        assert!(caps.effort_options.is_empty());
        assert!(caps.effort_in_model_id);
        assert_eq!(
            caps.models
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            vec!["gpt-5.6-luna"]
        );
        assert_eq!(
            wire_model_id(&caps, "gpt-5.6-luna", Some("high")),
            "gpt-5.6-luna[high]"
        );
        assert_eq!(reassertable_effort(&caps).as_deref(), Some("xhigh"));
        assert_eq!(
            wire_model_id(&caps, "gpt-5.4", reassertable_effort(&caps).as_deref()),
            "gpt-5.4[xhigh]"
        );
        assert_eq!(
            wire_model_id(&caps, "codex/gpt-6.1-terra", Some("xhigh")),
            "codex/gpt-6.1-terra",
            "engine share ids must not grow a [effort] suffix"
        );
        assert_eq!(
            split_combined_model_id("gpt-5.6-luna[xhigh]"),
            ("gpt-5.6-luna".into(), Some("xhigh".into()))
        );
        assert_eq!(
            split_combined_model_id("grok-4.7"),
            ("grok-4.7".into(), None)
        );
    }

    /// Pre-v2 `models.availableModels` lists each `model[effort]` as its own
    /// row. Dedup to unique bases and recover the effort menu from the suffixes.
    #[test]
    fn codex_legacy_catalog_dedupes_combined_ids_into_effort_menu() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "gpt-5.6-luna[high]",
                "availableModels": [
                    { "modelId": "gpt-5.6-luna[low]", "name": "GPT-5.6 Luna (low)" },
                    { "modelId": "gpt-5.6-luna[high]", "name": "GPT-5.6 Luna (high)" },
                    { "modelId": "gpt-5.6-luna[xhigh]", "name": "GPT-5.6 Luna (xhigh)" },
                    { "modelId": "gpt-5.4[high]", "name": "GPT-5.4 (high)" }
                ]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.current_model.as_deref(), Some("gpt-5.6-luna"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("high"));
        assert_eq!(
            caps.models
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            vec!["gpt-5.6-luna", "gpt-5.4"]
        );
        assert_eq!(
            caps.effort_options
                .iter()
                .map(|o| o.id.as_str())
                .collect::<Vec<_>>(),
            vec!["low", "high", "xhigh"]
        );
        assert_eq!(
            caps.models
                .iter()
                .map(|m| m.label.as_str())
                .collect::<Vec<_>>(),
            vec!["GPT-5.6 Luna", "GPT-5.4"]
        );
        assert!(caps.effort_in_model_id);
    }

    #[test]
    fn apply_local_model_write_peels_combined_id() {
        let mut caps = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "models": {
                "availableModels": [],
                "currentModelId": "gpt-5.6-luna[xhigh]"
            }
        }));
        apply_local_config_change(&mut caps, "model", &json!("gpt-5.4[low]"));
        assert_eq!(caps.current_model.as_deref(), Some("gpt-5.4"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("low"));
        assert!(caps.effort_in_model_id);
    }

    /// A `session/set_config_option` echo speaks only about the option it
    /// changed. DeepSeek Harness echoes `configOptions` alone, so without this a
    /// model or effort switch would drop the plan/build mode chip.
    #[test]
    fn a_config_option_echo_keeps_what_it_did_not_mention() {
        let prev = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "modes": {
                "availableModes": [
                    { "id": "default", "name": "常规" },
                    { "id": "plan", "name": "计划" }
                ],
                "currentModeId": "plan"
            },
            "configOptions": [{
                "id": "model", "name": "模型", "category": "model", "type": "select",
                "currentValue": "m1",
                "options": [
                    { "value": "m1", "name": "M1" },
                    { "value": "m2", "name": "M2" }
                ]
            }]
        }));
        let mut echo = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model", "name": "模型", "category": "model", "type": "select",
                "currentValue": "m2",
                "options": [
                    { "value": "m1", "name": "M1" },
                    { "value": "m2", "name": "M2" }
                ]
            }]
        }));
        assert!(echo.modes.is_empty() && echo.current_mode.is_none());

        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(
            echo.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            vec!["default", "plan"]
        );
        assert_eq!(echo.current_mode.as_deref(), Some("plan"));
        // The echo is still the authority on what it did mention.
        assert_eq!(echo.current_model.as_deref(), Some("m2"));
    }

    /// The Composer's permission chip sends the logical knob (`permission`); the
    /// wire id has to be the one the agent advertised. Sending an invented
    /// `permission` id instead gets -32602 from DeepSeek Harness.
    #[test]
    fn a_permission_change_routes_to_the_advertised_option_id() {
        let caps = parse_session_capabilities(&deepseek_session_new());
        let updates =
            expand_config_updates(&json!({ "permission": "read-only" }), Some(&caps)).unwrap();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].target, ConfigTarget::Permission);
        assert_eq!(updates[0].config_id.as_deref(), Some("sandbox"));
        assert_eq!(updates[0].value, json!("read-only"));
        assert!(config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Permission,
            "sandbox"
        ));

        // An agent with no such option must not be sent a fabricated id; the
        // value rejection that follows is the honest answer.
        let none = expand_config_updates(&json!({ "permission": "read-only" }), None).unwrap();
        assert_eq!(none[0].target, ConfigTarget::Permission);
        assert_eq!(none[0].config_id, None);
    }

    /// DeepSeek Harness answers `session/set_config_option` with `configOptions`
    /// alone — the pre-v2 `modes` field is not in the echo. Re-classifying from
    /// scratch let the sandbox select (category "mode") claim the plan/build
    /// knob, which showed up live as the mode chip flipping 常规 → 可写工作区 on
    /// the first model change.
    #[test]
    fn a_config_option_echo_cannot_reassign_a_knob() {
        let prev = parse_session_capabilities(&deepseek_session_new());
        let echo = json!({
            "sessionId": "s1",
            "configOptions": deepseek_config_options("deepseek-official::deepseek-v4-pro"),
        });

        let next = parse_session_capabilities_after(&echo, Some(&prev));
        assert_eq!(
            next.current_model.as_deref(),
            Some("deepseek-official::deepseek-v4-pro")
        );
        assert_eq!(next.model_config_id.as_deref(), Some("model"));
        assert_eq!(next.effort_config_id.as_deref(), Some("reasoning"));
        // Nothing in the echo speaks for the mode knob.
        assert!(next.modes.is_empty());
        assert!(next.current_mode.is_none());
        assert_eq!(next.mode_config_id, None);

        let mut merged = next;
        carry_forward_unsaid(&mut merged, &prev);
        assert_eq!(
            merged
                .modes
                .iter()
                .map(|m| m.id.clone())
                .collect::<Vec<_>>(),
            vec!["default", "plan"]
        );
        assert_eq!(merged.current_mode.as_deref(), Some("default"));
    }

    #[test]
    fn exit_plan_mode_response_maps_each_decision() {
        let approve = build_exit_plan_mode_response("approve", None);
        assert_eq!(approve["outcome"], json!("approved"));
        assert_eq!(approve["feedback"], json!(""));
        assert!(approve.get("decision").is_none());

        let changes = build_exit_plan_mode_response("request_changes", Some("  use SSE  "));
        assert_eq!(changes["outcome"], json!("keep_planning"));
        assert_eq!(changes["feedback"], json!("use SSE"));

        let abandon = build_exit_plan_mode_response("abandon", None);
        assert_eq!(abandon["outcome"], json!("abandoned"));

        let disconnect = exit_plan_mode_disconnect_response();
        assert_eq!(disconnect["outcome"], json!("keep_planning"));
    }

    #[test]
    fn exit_plan_mode_parse_accepts_empty_plan() {
        let (plan, tc) = parse_exit_plan_mode_request(&json!({
            "sessionId": "s",
            "toolCallId": "call-1",
            "planContent": "# Plan\n- a"
        }));
        assert_eq!(plan, "# Plan\n- a");
        assert_eq!(tc.as_deref(), Some("call-1"));

        let (plan, tc) = parse_exit_plan_mode_request(&json!({ "sessionId": "s" }));
        assert!(plan.is_empty());
        assert!(tc.is_none());
    }

    /// Grok rejects any result missing the internally-tagged `outcome` field.
    #[test]
    fn ask_user_question_result_has_outcome_tag() {
        let declined = build_ask_user_question_result(json!([]), true);
        assert_eq!(declined, json!({ "outcome": "cancelled" }));

        let accepted = build_ask_user_question_result(
            json!([
                {
                    "question": "Which approach?",
                    "selected": ["Plan first", "Also ship"]
                },
                {
                    "question": "Color?",
                    "selected": ["Blue"]
                },
                {
                    "question": "Anything else?",
                    "selected": [],
                    "typed": "Purple"
                },
                {
                    "question": "Notes?",
                    "selected": ["Red"],
                    "note": "偏亮"
                }
            ]),
            false,
        );
        assert_eq!(accepted["outcome"], json!("accepted"));
        // Multi-select stays an array (labels may contain ", "), 「其他」 is a
        // free string, 「补充」 rides in annotations.
        assert_eq!(
            accepted["answers"],
            json!({
                "Which approach?": ["Plan first", "Also ship"],
                "Color?": "Blue",
                "Anything else?": "Purple",
                "Notes?": "Red",
            })
        );
        assert_eq!(
            accepted["annotations"],
            json!({ "Notes?": { "notes": "偏亮" } })
        );
    }

    #[test]
    fn parse_antigravity_ask_detects_interaction_request() {
        let ask = parse_antigravity_ask(&json!({
            "toolCall": {
                "toolCallId": "interaction_1a2b3c4d",
                "kind": "other",
                "status": "pending",
                "rawInput": {},
                "title": "Which approach?"
            },
            "options": [
                { "optionId": "a", "name": "Plan first" },
                { "optionId": "b", "name": "Just ship" }
            ]
        }));
        let ask = ask.expect("interaction request parses");
        assert_eq!(ask.tool_call_id, "interaction_1a2b3c4d");
        assert_eq!(ask.question, "Which approach?");
        assert_eq!(
            ask.options,
            vec![
                ("Plan first".to_string(), "a".to_string()),
                ("Just ship".to_string(), "b".to_string()),
            ]
        );

        // A normal permission prompt (not interaction_*) stays a permission card.
        assert!(parse_antigravity_ask(&json!({
            "toolCall": { "toolCallId": "call-1", "title": "Approve plan" },
            "options": [
                { "optionId": "allow", "name": "Allow" },
                { "optionId": "deny", "name": "Deny" }
            ]
        })).is_none());

        // kind != "other" is not an ask.
        assert!(parse_antigravity_ask(&json!({
            "toolCall": {
                "toolCallId": "interaction_1a2b3c4d",
                "kind": "bash",
                "status": "pending",
                "rawInput": {},
                "title": "Q?"
            },
            "options": [
                { "optionId": "a", "name": "A" },
                { "optionId": "b", "name": "B" }
            ]
        })).is_none());
    }

    #[test]
    fn antigravity_ask_response_maps_label_to_option_id() {
        let options = vec![
            ("Plan first".to_string(), "a".to_string()),
            ("Just ship".to_string(), "b".to_string()),
        ];
        let answered = build_antigravity_ask_response(
            &options,
            &json!([{ "question": "Which approach?", "selected": ["Just ship"] }]),
            false,
        );
        assert_eq!(
            answered,
            json!({ "outcome": { "outcome": "selected", "optionId": "b" } })
        );

        // Declined → cancelled, and an unmapped/free-text label never fakes an option.
        assert_eq!(
            build_antigravity_ask_response(&options, &json!([]), true),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
        assert_eq!(
            build_antigravity_ask_response(&options, &json!([{ "selected": ["nope"] }]), false),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
    }

    /// Stands in for an agent that stopped draining its stdin: every write parks.
    struct WedgedPipe(Receiver<()>);

    impl Write for WedgedPipe {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            let _ = self.0.recv(); // never signalled — parks like a full pipe
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn enqueue_never_blocks_on_a_wedged_pipe() {
        // Held, not dropped: dropping the sender would let `recv` return.
        let (_hold_gate_open, gate) = channel::<()>();
        let tx = spawn_stdin_writer(WedgedPipe(gate), "test-session".to_string(), |_| {});

        let start = std::time::Instant::now();
        for _ in 0..64 {
            tx.send(json!({ "jsonrpc": "2.0", "method": "session/cancel" }))
                .expect("enqueue must succeed while the writer is stuck");
        }
        // The old code took the stdin mutex across the write, so the second
        // caller — the cancel trying to rescue the turn — parked with it.
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "enqueueing blocked behind the stuck pipe write"
        );
    }

    fn chunk(update_kind: &str, message_id: &str, text: &str) -> UiEvent {
        UiEvent {
            kind: "notification".to_string(),
            method: Some("session/update".to_string()),
            data: json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "ses_test",
                    "update": {
                        "sessionUpdate": update_kind,
                        "messageId": message_id,
                        "content": { "type": "text", "text": text }
                    }
                }
            }),
        }
    }

    /// The invariant that matters: the user must read exactly what the model
    /// wrote. Merging may change how many events carry it, never the text.
    #[test]
    fn coalescing_preserves_the_text_stream_exactly() {
        let batch = vec![
            chunk("agent_thought_chunk", "m1", "Let"),
            chunk("agent_thought_chunk", "m1", " me"),
            chunk("agent_thought_chunk", "m1", " read"),
            chunk("agent_message_chunk", "m1", "Reading"),
            chunk("agent_message_chunk", "m1", " now"),
            chunk("agent_message_chunk", "m2", "next turn"),
        ];
        let before: String = batch.iter().filter_map(chunk_text).collect();

        let out = coalesce_stream_chunks(batch);

        let after: String = out.iter().filter_map(chunk_text).collect();
        assert_eq!(
            before, after,
            "coalescing must not alter a single character"
        );
        assert_eq!(
            out.len(),
            3,
            "one event per (updateKind, messageId) run, got {:?}",
            out.iter().filter_map(chunk_text).collect::<Vec<_>>()
        );
    }

    #[test]
    fn coalescing_never_reorders_or_merges_across_other_events() {
        let tool_call = UiEvent {
            kind: "notification".to_string(),
            method: Some("session/update".to_string()),
            data: json!({
                "params": { "update": { "sessionUpdate": "tool_call", "status": "pending" } }
            }),
        };
        let batch = vec![
            chunk("agent_thought_chunk", "m1", "a"),
            chunk("agent_thought_chunk", "m1", "b"),
            tool_call,
            chunk("agent_thought_chunk", "m1", "c"),
        ];

        let out = coalesce_stream_chunks(batch);

        assert_eq!(out.len(), 3);
        assert_eq!(chunk_text(&out[0]), Some("ab"));
        assert_eq!(
            out[1].data.pointer("/params/update/sessionUpdate").unwrap(),
            "tool_call",
            "a tool call must stay put — merging across it would reorder the transcript"
        );
        assert_eq!(
            chunk_text(&out[2]),
            Some("c"),
            "text after an interruption must not fold back into text before it"
        );
    }

    #[test]
    fn coalescing_leaves_a_keeping_up_stream_untouched() {
        // One event at a time is the normal case; it must pass through as-is.
        let out = coalesce_stream_chunks(vec![chunk("agent_message_chunk", "m1", "solo")]);
        assert_eq!(out.len(), 1);
        assert_eq!(chunk_text(&out[0]), Some("solo"));
    }

    /// Stands in for a killed agent: the pipe is closed under us.
    struct BrokenPipe;

    impl Write for BrokenPipe {
        fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "child gone",
            ))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_broken_pipe_is_reported_through_on_fail() {
        let (failed_tx, failed_rx) = channel::<String>();
        let tx = spawn_stdin_writer(BrokenPipe, "test-session".to_string(), move |error| {
            let _ = failed_tx.send(error);
        });

        // Enqueue succeeds — the write has not been attempted yet. That is
        // exactly why the caller cannot be the one to learn it failed.
        tx.send(json!({ "jsonrpc": "2.0", "method": "session/prompt" }))
            .expect("first enqueue is accepted");

        let reported = failed_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("a dropped prompt must be reported, not silently swallowed");
        assert!(!reported.is_empty(), "failure reason should be populated");
    }

    #[test]
    fn enqueue_reports_a_dead_writer() {
        let tx = spawn_stdin_writer(BrokenPipe, "test-session".to_string(), |_| {});

        // Queueing is decoupled from writing, so the failure shows up on a
        // later send — but it must show up, not swallow outbound traffic.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while tx
            .send(json!({ "jsonrpc": "2.0", "method": "session/cancel" }))
            .is_ok()
        {
            assert!(
                std::time::Instant::now() < deadline,
                "a dead writer thread never surfaced as a send error"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn take_in_flight_prompt_id_is_single_shot() {
        let slot = AtomicU64::new(42);
        assert_eq!(take_in_flight_prompt_id(&slot), Some(42));
        assert_eq!(take_in_flight_prompt_id(&slot), None);
        assert_eq!(slot.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn extract_stop_reason_normalizes_variants() {
        assert_eq!(
            extract_stop_reason(Some(&json!({ "stopReason": "end_turn" }))),
            Some("end_turn")
        );
        assert_eq!(
            extract_stop_reason(Some(&json!({ "stop_reason": "cancelled" }))),
            Some("cancelled")
        );
        assert_eq!(
            extract_stop_reason(Some(&json!({ "stopReason": "maxTokens" }))),
            Some("max_tokens")
        );
        assert_eq!(extract_stop_reason(Some(&json!({}))), None);
    }

    #[test]
    fn acp_ui_target_follows_visible_detached_window() {
        set_detached_visible("s-owner", false);
        assert_eq!(acp_ui_target("s-owner"), "main");
        set_detached_visible("s-owner", true);
        assert_eq!(acp_ui_target("s-owner"), "detached-s-owner");
        set_detached_visible("s-owner", false);
        assert_eq!(acp_ui_target("s-owner"), "main");
    }

    #[test]
    fn chunk_defer_tiers() {
        // Focused streams immediately; hidden defers longest; visible-unfocused
        // sits between. Degradation raises every tier, focused included.
        assert_eq!(chunk_defer_ms_for(2, false), 0);
        assert_eq!(chunk_defer_ms_for(1, false), CHUNK_DEFER_VISIBLE_MS);
        assert_eq!(chunk_defer_ms_for(0, false), CHUNK_DEFER_HIDDEN_MS);
        assert_eq!(chunk_defer_ms_for(2, true), CHUNK_DEFER_DEGRADED_MS);
        assert!(chunk_defer_ms_for(1, true) >= CHUNK_DEFER_DEGRADED_MS);
        assert_eq!(
            chunk_defer_ms_for(0, true),
            CHUNK_DEFER_HIDDEN_MS.max(CHUNK_DEFER_DEGRADED_MS)
        );
    }

    #[test]
    fn stream_interest_roundtrip_and_clamp() {
        let sid_hidden = "interest-test-hidden";
        let sid_focus = "interest-test-focus";
        let sid_over = "interest-test-over";
        set_stream_interests(
            &[
                (sid_hidden.to_string(), 0u8),
                (sid_focus.to_string(), 2u8),
                (sid_over.to_string(), 9u8),
            ]
            .into_iter()
            .collect(),
        );
        assert_eq!(
            stream_interest_of(sid_hidden).load(Ordering::Relaxed),
            0,
            "hidden level must persist"
        );
        assert_eq!(
            stream_interest_of(sid_focus).load(Ordering::Relaxed),
            2,
            "focused level must persist"
        );
        assert_eq!(
            stream_interest_of(sid_over).load(Ordering::Relaxed),
            2,
            "out-of-range levels clamp to focused"
        );
        // Unreported sessions keep today's behaviour: full rate.
        assert_eq!(
            stream_interest_of("interest-test-unknown").load(Ordering::Relaxed),
            2
        );
    }

    #[test]
    fn hiding_detached_window_zeroes_stream_interest() {
        set_detached_visible("interest-test-detach", true);
        assert_eq!(
            stream_interest_of("interest-test-detach").load(Ordering::Relaxed),
            2,
            "unreported defaults to focused"
        );
        set_stream_interests(
            &[("interest-test-detach".to_string(), 2u8)]
                .into_iter()
                .collect(),
        );
        set_detached_visible("interest-test-detach", false);
        assert_eq!(
            stream_interest_of("interest-test-detach").load(Ordering::Relaxed),
            0,
            "hiding the detached window must drop interest to hidden"
        );
    }

    #[test]
    fn acp_ui_target_child_follows_parent_window() {
        register_parent_session("s-child", "s-parent");
        set_detached_visible("s-parent", true);
        assert_eq!(acp_ui_target("s-child"), "detached-s-parent");
        set_detached_visible("s-parent", false);
        assert_eq!(acp_ui_target("s-child"), "main");
        unregister_parent_session("s-child");
    }

    #[test]
    fn session_id_from_detached_label_strips_prefix() {
        assert_eq!(
            session_id_from_detached_label("detached-session-1"),
            Some("session-1")
        );
        assert_eq!(session_id_from_detached_label("main"), None);
        assert_eq!(session_id_from_detached_label("detached-"), None);
    }

    /// Per-model "accepts images" is read from whatever shape the agent / its model
    /// catalog uses — never from the model's name.
    #[test]
    fn model_entry_images_reads_the_shapes_catalogs_use() {
        // booleans, on the entry or in _meta
        assert_eq!(
            model_entry_images(&json!({ "modelId": "a", "supportsImage": true })),
            Some(true)
        );
        assert_eq!(
            model_entry_images(&json!({ "modelId": "a", "_meta": { "vision": false } })),
            Some(false)
        );
        // modality lists
        assert_eq!(
            model_entry_images(&json!({ "inputModalities": ["text", "image"] })),
            Some(true)
        );
        assert_eq!(
            model_entry_images(
                &json!({ "_meta": { "modalities": { "input": ["text"], "output": ["text"] } } })
            ),
            Some(false)
        );
        assert_eq!(
            model_entry_images(&json!({ "modalities": ["Text", "IMAGE"] })),
            Some(true)
        );
        // capabilities block
        assert_eq!(
            model_entry_images(&json!({ "capabilities": { "image": true } })),
            Some(true)
        );
        assert_eq!(
            model_entry_images(&json!({ "capabilities": { "input": ["text"] } })),
            Some(false)
        );
        // not said: empty list, unrelated keys, a vision-sounding name
        assert_eq!(model_entry_images(&json!({ "inputModalities": [] })), None);
        assert_eq!(
            model_entry_images(&json!({ "modelId": "deepseek-v4-vision", "name": "Vision" })),
            None
        );
        assert_eq!(model_entry_images(&json!({})), None);
    }

    #[test]
    fn model_images_come_from_the_session_catalog_and_survive_an_echo() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "grok-4.6",
                "availableModels": [
                    { "modelId": "grok-4.6", "name": "Grok 4.6", "_meta": { "inputModalities": ["text", "image"] } },
                    { "modelId": "text-only", "name": "Text only", "_meta": { "modalities": { "input": ["text"] } } },
                    { "modelId": "silent", "name": "Silent" }
                ]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.model_images.get("grok-4.6"), Some(&true));
        assert_eq!(caps.model_images.get("text-only"), Some(&false));
        assert!(
            !caps.model_images.contains_key("silent"),
            "an unstated model stays unknown"
        );
        // a set_config_option echo that says nothing about models keeps the flags
        let mut echo = parse_session_capabilities(&json!({ "sessionId": "s1" }));
        let mut prev = caps.clone();
        prev.agent_prompt_image = Some(false);
        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(echo.model_images.get("grok-4.6"), Some(&true));
        assert_eq!(echo.agent_prompt_image, Some(false));
        // initialize said nothing → None, not false
        assert_eq!(
            parse_session_capabilities(&json!({ "sessionId": "s1" })).agent_prompt_image,
            None
        );
    }

    /// deepseek-acp 0.9.0 initialize: close/fork only. No additionalDirectories.
    fn deepseek_initialize() -> Value {
        json!({
            "protocolVersion": 1,
            "agentInfo": { "name": "deepseek-acp", "version": "0.9.0" },
            "agentCapabilities": {
                "promptCapabilities": { "image": true, "audio": false, "embeddedContext": true },
                "mcpCapabilities": { "http": true, "sse": false, "acp": false },
                "sessionCapabilities": { "close": {}, "fork": {} }
            }
        })
    }

    /// DSH rejects a non-empty additionalDirectories list on session/new
    /// (`Invalid params: additionalDirectories is not supported`). Sending an
    /// image from outside the project used to grant that folder and reconnect
    /// with the list filled in — the agent never advertised the capability.
    #[test]
    fn session_new_omits_extra_roots_when_agent_did_not_advertise_them() {
        assert!(!advertises_additional_directories(&deepseek_initialize()));
        let params = session_new_params(
            r"D:\Projects\惊蛰",
            &[],
            &[r"C:\Users\me\Pictures".into()],
            advertises_additional_directories(&deepseek_initialize()),
        );
        assert_eq!(
            params.get("cwd").and_then(Value::as_str),
            Some(r"D:\Projects\惊蛰")
        );
        assert!(
            params.get("additionalDirectories").is_none(),
            "DSH session/new must not carry additionalDirectories: {params}"
        );
        assert_eq!(
            params
                .get("mcpServers")
                .and_then(Value::as_array)
                .map(|a| a.len()),
            Some(0)
        );
    }

    #[test]
    fn session_new_includes_extra_roots_only_when_advertised_and_nonempty() {
        let advertised = json!({
            "agentCapabilities": {
                "sessionCapabilities": { "additionalDirectories": {} }
            }
        });
        assert!(advertises_additional_directories(&advertised));
        let with_roots = session_new_params(
            r"D:\proj",
            &[json!({"name": "demo"})],
            &[r"D:\extra".into()],
            true,
        );
        assert_eq!(
            with_roots.get("additionalDirectories"),
            Some(&json!([r"D:\extra"]))
        );
        let empty = session_new_params(r"D:\proj", &[], &[], true);
        assert!(empty.get("additionalDirectories").is_none());
        assert!(!advertises_additional_directories(&json!({
            "agentCapabilities": {
                "sessionCapabilities": { "additionalDirectories": null }
            }
        })));
    }

    /// Claude Code ExitPlanMode is a permission request whose rawInput is
    /// `{plan: "<markdown>"}`. The UI must receive the markdown, not the JSON dump.
    #[test]
    fn claude_code_approve_plan_unwraps_markdown() {
        let params = json!({
            "sessionId": "s1",
            "toolCall": {
                "toolCallId": "call-1",
                "title": "Approve Plan",
                "kind": "other",
                "rawInput": {
                    "plan": "# Chrome/Edge 式标签页\n\n## Context\n\n用户想要连着关。"
                }
            },
            "options": [
                { "optionId": "yes", "name": "Yes, manually approve edits", "kind": "allow_once" },
                { "optionId": "no", "name": "No, keep planning", "kind": "reject_once" }
            ]
        });
        let (title, detail) = permission_summary(&params);
        assert_eq!(title, "Approve Plan");
        let plan = extract_plan_markdown_from_permission(&params).expect("plan markdown");
        assert!(plan.starts_with("# Chrome/Edge"));
        assert!(plan.contains("## Context"));
        assert!(!plan.starts_with('{'), "must not be a JSON dump: {plan}");
        assert_eq!(detail.as_deref(), Some(plan.as_str()));

        // Ordinary file-write permissions must not be treated as a plan.
        let edit = json!({
            "toolCall": {
                "title": "Edit App.tsx",
                "rawInput": { "path": "src/app/App.tsx", "content": "hello" }
            }
        });
        assert!(extract_plan_markdown_from_permission(&edit).is_none());
        let (edit_title, edit_detail) = permission_summary(&edit);
        assert_eq!(edit_title, "Edit App.tsx");
        assert!(
            edit_detail.as_deref().unwrap_or("").contains("App.tsx"),
            "edit detail should still mention the path/input: {edit_detail:?}"
        );
    }

    /// Codex PlanReviewReporter (codex-acp 2.2.2) maps `input: {plan}` to
    /// `toolCall.rawInput` and titles the permission "Implement this plan?".
    #[test]
    fn codex_implement_plan_unwraps_markdown() {
        let params = json!({
            "sessionId": "s1",
            "toolCall": {
                "toolCallId": "plan-review:item-1",
                "title": "Implement this plan?",
                "kind": "switch_mode",
                "status": "pending",
                "rawInput": { "plan": "# Ship it\n\n- step" }
            },
            "options": [
                { "optionId": "implement_plan", "name": "Yes, implement this plan", "kind": "allow_once" },
                { "optionId": "revise_plan", "name": "No, and tell Codex what to do differently", "kind": "reject_once" }
            ]
        });
        let plan = extract_plan_markdown_from_permission(&params).expect("codex plan");
        assert_eq!(plan, "# Ship it\n\n- step");
        let (title, detail) = permission_summary(&params);
        assert_eq!(title, "Implement this plan?");
        assert_eq!(detail.as_deref(), Some("# Ship it\n\n- step"));
    }

    fn codex_catalog_test_dir(tag: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "marionette-codex-{tag}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create codex catalog test dir");
        dir
    }

    #[test]
    fn codex_catalog_output_tolerates_bom_and_wrapper_logs() {
        let plain = r#"{"models":[{"slug":"gpt-6.3-astra"}]}"#;
        assert_eq!(
            parse_codex_catalog_output(plain).unwrap()["models"][0]["slug"],
            "gpt-6.3-astra"
        );

        let with_bom = format!("\u{feff}{plain}");
        assert!(parse_codex_catalog_output(&with_bom).is_ok());

        let wrapped = format!("loading catalog...\n{plain}\ncatalog ready\n");
        assert!(parse_codex_catalog_output(&wrapped).is_ok());

        for invalid in ["", "not json", "{}", "{\"models\":[]}", "{\"models\":[{"] {
            assert!(
                parse_codex_catalog_output(invalid).is_err(),
                "invalid output must be rejected: {invalid:?}"
            );
        }
    }

    #[test]
    fn codex_catalog_file_is_content_addressed_and_leaves_no_temp_files() {
        let dir = codex_catalog_test_dir("cache");
        let first = json!({
            "models": [{ "slug": "gpt-6.3-astra", "context_window": 1000000 }]
        });
        let second = json!({
            "models": [{ "slug": "gpt-6.3-astra", "context_window": 2000000 }]
        });

        let first_path = write_codex_model_catalog_at(&dir, &first).unwrap();
        let same_path = write_codex_model_catalog_at(&dir, &first).unwrap();
        let second_path = write_codex_model_catalog_at(&dir, &second).unwrap();

        assert_eq!(first_path, same_path, "identical catalogs reuse one file");
        assert_ne!(first_path, second_path, "changed catalogs get a new file");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&first_path).unwrap()).unwrap(),
            first
        );
        assert!(first_path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("codex-models-") && name.ends_with(".json")));
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().and_then(|ext| ext.to_str()) == Some("tmp"))
            .map(|entry| entry.path())
            .collect();
        assert!(leftovers.is_empty(), "temporary catalog files leaked: {leftovers:?}");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn codex_catalog_detection_honors_global_and_trusted_project_layers() {
        let dir = codex_catalog_test_dir("config-layers");
        let global_home = dir.join("home-global");
        fs::create_dir_all(&global_home).unwrap();
        fs::write(
            global_home.join("config.toml"),
            "model_catalog_json = 'C:/catalogs/global.json'\n",
        )
        .unwrap();
        assert!(codex_config_layers_define_model_catalog_at(
            &global_home,
            &dir.join("anywhere")
        ));

        let project = dir.join("trusted-project");
        let nested = project.join("src").join("nested");
        fs::create_dir_all(project.join(".git")).unwrap();
        fs::create_dir_all(project.join(".codex")).unwrap();
        fs::create_dir_all(&nested).unwrap();
        fs::write(
            project.join(".codex").join("config.toml"),
            "model_catalog_json = 'project.json'\n",
        )
        .unwrap();

        let trusted_home = dir.join("home-trusted");
        fs::create_dir_all(&trusted_home).unwrap();
        let root_for_toml = project.to_string_lossy().replace('\\', "/");
        fs::write(
            trusted_home.join("config.toml"),
            format!("[projects.\"{root_for_toml}\"]\ntrust_level = \"trusted\"\n"),
        )
        .unwrap();
        assert!(codex_config_layers_define_model_catalog_at(
            &trusted_home,
            &nested
        ));

        let untrusted_home = dir.join("home-untrusted");
        fs::create_dir_all(&untrusted_home).unwrap();
        fs::write(untrusted_home.join("config.toml"), "").unwrap();
        assert!(!codex_config_layers_define_model_catalog_at(
            &untrusted_home,
            &nested
        ));

        let non_git = dir.join("not-a-repo");
        fs::create_dir_all(non_git.join(".codex")).unwrap();
        fs::write(
            non_git.join(".codex").join("config.toml"),
            "model_catalog_json = 'ignored.json'\n",
        )
        .unwrap();
        let non_git_home = dir.join("home-non-git");
        fs::create_dir_all(&non_git_home).unwrap();
        let non_git_for_toml = non_git.to_string_lossy().replace('\\', "/");
        fs::write(
            non_git_home.join("config.toml"),
            format!("[projects.'{non_git_for_toml}']\ntrust_level = \"trusted\"\n"),
        )
        .unwrap();
        assert!(!codex_config_layers_define_model_catalog_at(
            &non_git_home,
            &non_git
        ));

        fs::remove_dir_all(&dir).ok();
    }
}

// ── UI event dispatch ──────────────────────────────────────────────────────
//
// Dispatch runs on its own thread, and that is load-bearing rather than tidy.
//
// The stdout reader used to log to disk and `app.emit` inline for every line it
// read. At streaming rates (measured: ~93 events/s, one per token) it spent
// most of its time not reading, the agent's stdout pipe filled up, and the
// agent's writer blocked on a full pipe — while its own internals carried on,
// so it looked "hung" from the UI and healthy from its own logs. That is a
// backpressure deadlock: the agent's flow control was coupled to how fast React
// could render. The reader must never do anything slower than a queue push.

struct UiEvent {
    kind: String,
    method: Option<String>,
    data: Value,
}

/// Per-session dispatch queues, so `emit_event` keeps its existing signature at
/// the ~10 call sites that only hold an `AppHandle`.
static EMITTERS: OnceLock<Mutex<HashMap<String, Sender<UiEvent>>>> = OnceLock::new();

fn emitters() -> &'static Mutex<HashMap<String, Sender<UiEvent>>> {
    EMITTERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_emitter(session_id: &str, app: &AppHandle) {
    let tx = spawn_event_emitter(app.clone(), session_id.to_string());
    if let Ok(mut map) = emitters().lock() {
        // Replacing a previous session's sender drops it, which drains and ends
        // that emitter thread once its backlog is flushed.
        map.insert(session_id.to_string(), tx);
    }
}

fn unregister_emitter(session_id: &str) {
    if let Ok(mut map) = emitters().lock() {
        map.remove(session_id);
    }
    if let Ok(mut interests) = stream_interests().lock() {
        interests.remove(session_id);
    }
    if let Ok(mut detached) = detached_visible().lock() {
        detached.remove(session_id);
    }
    crate::tools_mcp::revoke_session_tokens(session_id);
    crate::acp_journal::unregister(session_id);
}

// ── Stream interest (chunk deferral) ──────────────────────────────────────
//
// 2026-10-18 复发假死的补刀:分屏把多个会话的流全部送进主窗口同一个
// WebView,一个 60–80 事件/秒的长回合就能打满渲染线程,连右上角自绘窗口
// 按钮都点不动。UI 按可见性上报每个会话的兴趣等级,Rust 侧对低兴趣会话
// 的文本块延迟合并派发(内容不丢,只降速率):后台标签 1s 一次、可见非
// 聚焦 250ms 一次、聚焦即时。派发持续落后时(背压)对全部会话升格降频。
static STREAM_INTEREST: OnceLock<Mutex<HashMap<String, Arc<AtomicU8>>>> = OnceLock::new();

fn stream_interests() -> &'static Mutex<HashMap<String, Arc<AtomicU8>>> {
    STREAM_INTEREST.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 0 = hidden, 1 = visible but unfocused, 2 = focused. Unknown sessions
/// default to 2 so a UI that never reports keeps today's behaviour.
fn stream_interest_of(session_id: &str) -> Arc<AtomicU8> {
    let mut map = stream_interests()
        .lock()
        .expect("stream_interests poisoned");
    map.entry(session_id.to_string())
        .or_insert_with(|| Arc::new(AtomicU8::new(2)))
        .clone()
}

/// UI-reported interest levels; values above 2 are clamped to 2.
pub fn set_stream_interests(levels: &HashMap<String, u8>) {
    let Ok(mut map) = stream_interests().lock() else {
        return;
    };
    for (sid, level) in levels {
        if sid.is_empty() {
            continue;
        }
        let level = (*level).min(2);
        match map.get_mut(sid) {
            Some(slot) => slot.store(level, Ordering::Relaxed),
            None => {
                map.insert(sid.clone(), Arc::new(AtomicU8::new(level)));
            }
        }
    }
}

/// Deferral window for text chunks, by interest level + degradation state.
fn chunk_defer_ms_for(level: u8, degraded: bool) -> u64 {
    let base = match level {
        0 => CHUNK_DEFER_HIDDEN_MS,
        1 => CHUNK_DEFER_VISIBLE_MS,
        _ => 0,
    };
    if degraded {
        base.max(CHUNK_DEFER_DEGRADED_MS)
    } else {
        base
    }
}

// ── Which window owns a session's ACP stream ───────────────────────────────
//
// `app.emit` used to fan every token out to every WebView (main + each
// detached SPA). N windows × M concurrent streams froze the UI. Route to the
// visible detached shell for that dialog, otherwise `main`. Child @-delegate
// sessions follow their parent window.

static DETACHED_VISIBLE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static PARENT_OF: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn detached_visible() -> &'static Mutex<HashSet<String>> {
    DETACHED_VISIBLE.get_or_init(|| Mutex::new(HashSet::new()))
}

fn parent_of() -> &'static Mutex<HashMap<String, String>> {
    PARENT_OF.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn set_detached_visible(session_id: &str, visible: bool) {
    {
        let Ok(mut set) = detached_visible().lock() else {
            return;
        };
        if visible {
            set.insert(session_id.to_string());
        } else {
            set.remove(session_id);
        }
    }
    if !visible {
        // A hidden detached webview cannot re-report, so drop it to hidden
        // interest here; the main window's next report re-establishes levels.
        set_stream_interests(&[(session_id.to_string(), 0u8)].into_iter().collect());
    }
}

pub fn register_parent_session(child_id: &str, parent_id: &str) {
    if child_id.is_empty() || parent_id.is_empty() {
        return;
    }
    if let Ok(mut map) = parent_of().lock() {
        map.insert(child_id.to_string(), parent_id.to_string());
    }
}

pub fn unregister_parent_session(child_id: &str) {
    if let Ok(mut map) = parent_of().lock() {
        map.remove(child_id);
    }
}

#[cfg(test)]
pub fn session_id_from_detached_label(label: &str) -> Option<&str> {
    label.strip_prefix("detached-").filter(|id| !id.is_empty())
}

fn ui_root_session_id(session_id: &str) -> String {
    if let Ok(map) = parent_of().lock() {
        if let Some(parent) = map.get(session_id) {
            return parent.clone();
        }
    }
    session_id.to_string()
}

fn acp_ui_target(session_id: &str) -> String {
    let root = ui_root_session_id(session_id);
    let owned = detached_visible()
        .lock()
        .ok()
        .map(|set| set.contains(&root))
        .unwrap_or(false);
    if owned {
        format!("detached-{root}")
    } else {
        "main".to_string()
    }
}

fn emit_acp_event(app: &AppHandle, mut payload: AcpEvent) {
    // Stamp the per-session delivery counter and file the event for replay
    // BEFORE the emit: an emit that stalls (frozen main thread) or lands while
    // the page is reloading / its renderer is being replaced is lost to the UI,
    // and 2026-11-18 that swallowed a whole finished reply — the UI never saw
    // it and the transcript never got it. The ring is the UI's crash cart via
    // `acp_replay_events`. (A *suspended* webview is not one of those cases:
    // WebView2 queues what it is handed and delivers it on resume — measured
    // 2026-12-06, `verify-durability-e2e.mjs` S1/S4.)
    payload.seq = bump_session_seq(&payload.session_id);
    file_for_replay(&payload);
    // Write-ahead copy for a UI that is not there to listen (reloading,
    // renderer killed, frozen for longer than the ring holds). Never blocks
    // and never fails the emit.
    crate::acp_journal::record(
        &payload.session_id,
        payload.seq,
        &payload.kind,
        payload.method.as_deref(),
        &payload.data,
    );
    let target = acp_ui_target(&payload.session_id);
    let delegate_child = parent_of()
        .lock()
        .map(|parents| parents.contains_key(&payload.session_id))
        .unwrap_or(false);
    crate::desktop_notify::observe_acp_event(
        app,
        &payload.session_id,
        &target,
        &payload.kind,
        payload.method.as_deref(),
        &payload.data,
        delegate_child,
    );
    if app.emit_to(&target, ACP_EVENT, &payload).is_err() && target != "main" {
        let _ = app.emit_to("main", ACP_EVENT, &payload);
    }
}

// ── Delivery replay (drop recovery) ────────────────────────────────────────
//
// Per-session seq + a bounded per-session ring of what was emitted. A window
// that sees seq jump (dropped delivery) asks for the gap; events routed to a
// different window (detached) are filtered out so ownership is never
// double-delivered. Per-session rings, not one global queue: a streaming turn
// emits thousands of chunks and a global ring would age out in seconds —
// exactly the window a frozen main thread needs refilled.

/// Events kept per session in memory. Chunk payloads are small; ~2048 covers
/// the tail of a long turn. It is the first place a catch-up reads and the only
/// one that costs no IO; when it no longer reaches back to the caller's cursor,
/// `replay_events` reads the on-disk journal (`acp_journal`) for the older part.
const REPLAY_RING_CAP_PER_SESSION: usize = 2048;
/// Per-session and global byte caps for in-memory replay rings; older events
/// still live on disk in `acp_journal`, so capping RAM never loses durability.
const REPLAY_RING_MAX_BYTES_PER_SESSION: usize = 2 * 1024 * 1024;
const REPLAY_RING_MAX_TOTAL_BYTES: usize = 16 * 1024 * 1024;
/// Sessions whose rings are kept at once. Least-recently-touched session is
/// evicted wholesale past this.
const REPLAY_RING_MAX_SESSIONS: usize = 48;

struct ReplayRing {
    events: VecDeque<(AcpEvent, usize)>,
    bytes: usize,
    last_used: u64,
}

#[derive(Default)]
struct ReplayRingsState {
    map: HashMap<String, ReplayRing>,
    total_bytes: usize,
    tick: u64,
}

static REPLAY_RINGS: OnceLock<Mutex<ReplayRingsState>> = OnceLock::new();
static SESSION_SEQS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();

fn estimate_value_bytes(v: &Value) -> usize {
    match v {
        Value::Null | Value::Bool(_) => 8,
        Value::Number(_) => 16,
        Value::String(s) => s.len() + 24,
        Value::Array(arr) => 24 + arr.iter().map(estimate_value_bytes).sum::<usize>(),
        Value::Object(obj) => {
            32 + obj
                .iter()
                .map(|(k, val)| k.len() + 24 + estimate_value_bytes(val))
                .sum::<usize>()
        }
    }
}

fn estimate_acp_event_bytes(ev: &AcpEvent) -> usize {
    128 + ev.session_id.len()
        + ev.kind.len()
        + ev.method.as_ref().map_or(0, String::len)
        + estimate_value_bytes(&ev.data)
}

/// Identifies this app run in delivery cursors. `seq` restarts at 1 in every
/// run, so a cursor left behind by a previous run must never be read as if it
/// belonged to this one: every event of the new run would look like a
/// duplicate. Written next to each transcript's delivery cursor
/// (`storage::TranscriptCursor`) and checked when it is read back.
pub fn run_id() -> &'static str {
    static RUN_ID: OnceLock<String> = OnceLock::new();
    RUN_ID.get_or_init(|| {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        format!("{nanos:x}-{:x}", std::process::id())
    })
}

fn replay_rings() -> &'static Mutex<ReplayRingsState> {
    REPLAY_RINGS.get_or_init(|| Mutex::new(ReplayRingsState::default()))
}

fn session_seqs() -> &'static Mutex<HashMap<String, u64>> {
    SESSION_SEQS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn bump_session_seq(session_id: &str) -> u64 {
    session_seqs()
        .lock()
        .map(|mut seqs| {
            let next = seqs.get(session_id).copied().unwrap_or(0) + 1;
            seqs.insert(session_id.to_string(), next);
            next
        })
        .unwrap_or(1)
}

fn file_for_replay(payload: &AcpEvent) {
    let ev_bytes = estimate_acp_event_bytes(payload);
    if let Ok(mut state) = replay_rings().lock() {
        state.tick += 1;
        let tick = state.tick;
        let mut removed_bytes = 0usize;
        {
            let ring = state
                .map
                .entry(payload.session_id.clone())
                .or_insert_with(|| ReplayRing {
                    events: VecDeque::new(),
                    bytes: 0,
                    last_used: tick,
                });
            ring.last_used = tick;
            ring.events.push_back((payload.clone(), ev_bytes));
            ring.bytes = ring.bytes.saturating_add(ev_bytes);
            while ring.events.len() > REPLAY_RING_CAP_PER_SESSION
                || (ring.bytes > REPLAY_RING_MAX_BYTES_PER_SESSION && ring.events.len() > 1)
            {
                if let Some((_, dropped)) = ring.events.pop_front() {
                    ring.bytes = ring.bytes.saturating_sub(dropped);
                    removed_bytes = removed_bytes.saturating_add(dropped);
                } else {
                    break;
                }
            }
        }
        state.total_bytes = state
            .total_bytes
            .saturating_add(ev_bytes)
            .saturating_sub(removed_bytes);
        while state.map.len() > REPLAY_RING_MAX_SESSIONS
            || (state.total_bytes > REPLAY_RING_MAX_TOTAL_BYTES && state.map.len() > 1)
        {
            let oldest_key = state
                .map
                .iter()
                .filter(|(k, _)| k.as_str() != payload.session_id.as_str())
                .min_by_key(|(_, r)| r.last_used)
                .map(|(k, _)| k.clone());
            let Some(key) = oldest_key else {
                break;
            };
            if let Some(removed) = state.map.remove(&key) {
                state.total_bytes = state.total_bytes.saturating_sub(removed.bytes);
            }
        }
    }
}

/// `(events past the cursor, ring length, oldest seq the ring still holds,
/// whether the asking window is the one this session is routed to)`. The ring
/// is read only when its events would be routed to the asking window *now*:
/// ownership can move (tear-off, merge-back) after the events landed.
fn ring_events(
    session_id: &str,
    since_seq: u64,
    target: &str,
    limit: usize,
) -> (Vec<AcpEvent>, usize, Option<u64>, bool) {
    let Some(state) = replay_rings().lock().ok() else {
        return (Vec::new(), 0, None, true);
    };
    if acp_ui_target(session_id) != target {
        // Routed to the other window; none of it is this caller's to apply —
        // not from the ring, and not from the journal either.
        return (Vec::new(), 0, None, false);
    }
    let Some(ring) = state.map.get(session_id) else {
        return (Vec::new(), 0, None, true);
    };
    let oldest = ring.events.front().map(|(event, _)| event.seq);
    let events = ring
        .events
        .iter()
        .filter(|(event, _)| event.seq > since_seq)
        .take(limit)
        .map(|(event, _)| event.clone())
        .collect();
    (events, ring.events.len(), oldest, true)
}

/// Events for one session with `seq > since_seq`, oldest first, at most
/// `limit`, for the window that would receive this session's events live
/// (`target`: "main" or "detached-<id>"). Never includes `since_seq` itself.
///
/// Two sources, in seq order: the on-disk journal for the stretch the ring no
/// longer holds, then the ring. When the ring's oldest row is at or before the
/// cursor the ring is the whole answer and nothing touches the disk; the
/// journal is read only when the cursor fell behind it — a page that was
/// reloading, killed or frozen for longer than the ring's 2048 events — or
/// when the ring has nothing for the session at all. (A suspended webview is
/// not that case: it queues what it is handed and takes it on resume.)
/// Whatever neither holds is gone, and the log line says how much.
pub fn replay_events(
    session_id: &str,
    since_seq: u64,
    target: &str,
    limit: usize,
) -> Vec<AcpEvent> {
    let (mut events, ring_len, oldest, routed_here) =
        ring_events(session_id, since_seq, target, limit);
    if !routed_here {
        return Vec::new();
    }
    let limit = limit.max(1);
    let ring_reaches_back = oldest.map_or(true, |oldest| oldest <= since_seq.saturating_add(1));
    let journal_ahead = oldest.is_none()
        && crate::acp_journal::highest_seq(session_id).is_some_and(|last| last > since_seq);
    let mut from_journal = 0usize;
    if !ring_reaches_back || journal_ahead {
        // The ring supplies everything from its oldest row on; the journal is
        // only asked for what lies between the cursor and that row.
        let want = oldest
            .map_or(limit as u64, |oldest| {
                oldest.saturating_sub(since_seq.saturating_add(1))
            })
            .min(limit as u64) as usize;
        let mut head: Vec<AcpEvent> = crate::acp_journal::replay(session_id, since_seq, want)
            .into_iter()
            .map(|row| AcpEvent {
                session_id: session_id.to_string(),
                kind: row.kind,
                method: row.method,
                data: row.data,
                seq: row.seq,
            })
            .collect();
        from_journal = head.len();
        head.extend(events);
        events = head;
    }
    events.sort_by_key(|event| event.seq);
    events.dedup_by_key(|event| event.seq);
    events.truncate(limit);

    if !events.is_empty() {
        // Missing seqs between the cursor and the last row returned. Only
        // meaningful when the answer was not cut short by the limit.
        let last = events.last().map_or(since_seq, |event| event.seq);
        let gap = (events.len() < limit)
            .then(|| last.saturating_sub(since_seq).saturating_sub(events.len() as u64))
            .unwrap_or(0);
        crate::debug_log::append(
            "acp",
            if gap > 0 { "warn" } else { "info" },
            session_id,
            &format!(
                "replay since={since_seq} returned={} journal={from_journal} ring={ring_len} oldest={:?} gap={gap} journalDropped={}",
                events.len(),
                oldest.unwrap_or(0),
                crate::acp_journal::dropped(session_id)
            ),
            None,
        );
    }
    events
}

fn queue_event(session_id: &str, event: UiEvent) -> Result<(), UiEvent> {
    let Ok(map) = emitters().lock() else {
        return Err(event);
    };
    let Some(tx) = map.get(session_id) else {
        return Err(event);
    };
    let result = tx.send(event).map_err(|err| err.0);
    if result.is_ok() {
        QUEUE_DEPTH.fetch_add(1, Ordering::Relaxed);
    }
    result
}

/// Hand an event to the session's dispatch thread. Never blocks.
fn emit_event(app: &AppHandle, session_id: &str, kind: &str, method: Option<&str>, data: Value) {
    let event = UiEvent {
        kind: kind.to_string(),
        method: method.map(str::to_string),
        data,
    };
    // Before the session registers (or after it is gone) there is no queue to
    // use — those are rare and low-volume, so going direct is fine.
    if let Err(event) = queue_event(session_id, event) {
        emit_now(app, session_id, event);
    }
}

/// crate 内旁路出口（telegram 远程解答后的 UI 卡片清理事件）。
/// 走与 UI 完全相同的投递路径（会话队列 → 直发兜底）。
pub(crate) fn emit_ui_event(
    app: &AppHandle,
    session_id: &str,
    kind: &str,
    method: Option<&str>,
    data: Value,
) {
    emit_event(app, session_id, kind, method, data)
}

/// `0` means idle. Atomically take the in-flight prompt id if any.
fn take_in_flight_prompt_id(slot: &AtomicU64) -> Option<u64> {
    let id = slot.swap(0, Ordering::SeqCst);
    if id == 0 {
        None
    } else {
        Some(id)
    }
}

/// Pull ACP `stopReason` from a `session/prompt` result object.
fn extract_stop_reason(result: Option<&Value>) -> Option<&'static str> {
    let obj = result?;
    let raw = obj
        .get("stopReason")
        .or_else(|| obj.get("stop_reason"))
        .and_then(Value::as_str)?;
    Some(match raw {
        "end_turn" | "endTurn" => "end_turn",
        "cancelled" | "canceled" => "cancelled",
        "refusal" => "refusal",
        "max_tokens" | "maxTokens" => "max_tokens",
        "max_turn_requests" | "maxTurnRequests" => "max_turn_requests",
        "error" => "error",
        _ => "end_turn",
    })
}

/// Dedicated turn-end event. Frontend must only leave `running` on this
/// (or process death) — never on generic `rpc/response`.
fn emit_turn_complete(
    app: &AppHandle,
    session_id: &str,
    kind: &str,
    stop_reason: &str,
    data: Value,
) {
    let payload = match data {
        Value::Object(mut map) => {
            map.insert("stopReason".into(), json!(stop_reason));
            Value::Object(map)
        }
        other => json!({
            "stopReason": stop_reason,
            "data": other,
        }),
    };
    crate::debug_log::append(
        "acp",
        "info",
        session_id,
        "turn/complete",
        Some(&format!("kind={kind} stopReason={stop_reason}")),
    );
    emit_event(app, session_id, kind, Some("turn/complete"), payload);
}

/// Queue `turn/complete` when the caller has no `AppHandle` (cancel/stop).
/// Relies on the session still having a registered emitter.
fn emit_turn_complete_for_session(session_id: &str, kind: &str, stop_reason: &str, data: Value) {
    let payload = match data {
        Value::Object(mut map) => {
            map.insert("stopReason".into(), json!(stop_reason));
            Value::Object(map)
        }
        other => json!({
            "stopReason": stop_reason,
            "data": other,
        }),
    };
    crate::debug_log::append(
        "acp",
        "info",
        session_id,
        "turn/complete",
        Some(&format!("kind={kind} stopReason={stop_reason} (no-app)")),
    );
    let event = UiEvent {
        kind: kind.to_string(),
        method: Some("turn/complete".to_string()),
        data: payload,
    };
    // Session gone → drop; stop() already tears the process down.
    let _ = queue_event(session_id, event);
}

// ── Pipeline liveness ──────────────────────────────────────────────────────
//
// Three things in a row can each stop delivering without any error surfacing:
// the stdout reader, the dispatch queue, and the `app.emit` call itself. Timing
// a call *after* it returns cannot catch a call that never returns, which is
// the failure being hunted — so progress is recorded before each step, and a
// watchdog reports what is outstanding.

static READER_LINES: AtomicU64 = AtomicU64::new(0);
static EMITS_DONE: AtomicU64 = AtomicU64::new(0);
static QUEUE_DEPTH: AtomicU64 = AtomicU64::new(0);
static EMIT_INFLIGHT: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();

fn emit_inflight() -> &'static Mutex<Option<(String, Instant)>> {
    EMIT_INFLIGHT.get_or_init(|| Mutex::new(None))
}

pub fn pipeline_summary() -> String {
    let inflight = match emit_inflight().lock() {
        Ok(slot) => match slot.as_ref() {
            Some((label, since)) => format!("{label} for {}ms", since.elapsed().as_millis()),
            None => "idle".to_string(),
        },
        Err(_) => "<poisoned>".to_string(),
    };
    format!(
        "readerLines={} emitsDone={} queueDepth={} emitting={}",
        READER_LINES.load(Ordering::Relaxed),
        EMITS_DONE.load(Ordering::Relaxed),
        QUEUE_DEPTH.load(Ordering::Relaxed),
        inflight
    )
}

/// Reports an `app.emit` that has not returned, or a queue nobody is draining.
///
/// Also emits a periodic heartbeat while a session is live. Without it the
/// counters are only ever printed when something looks stuck — which is useless
/// for the opposite failure, where every component is healthy and idle and the
/// bytes simply never arrive. The heartbeat makes "readerLines stopped moving"
/// visible as a fact instead of an inference.
pub fn spawn_pipeline_watchdog() {
    thread::spawn(|| {
        let mut last_beat = Instant::now();
        let mut last_seen = (0u64, 0u64);
        let mut reported = false;
        loop {
            thread::sleep(Duration::from_secs(3));

            let live = emitters().lock().map(|m| !m.is_empty()).unwrap_or(false);
            let now = (
                READER_LINES.load(Ordering::Relaxed),
                EMITS_DONE.load(Ordering::Relaxed),
            );
            if live && last_beat.elapsed() >= Duration::from_secs(10) {
                last_beat = Instant::now();
                let moved = now != last_seen;
                last_seen = now;
                crate::debug_log::append(
                    "watchdog",
                    if moved { "debug" } else { "info" },
                    "",
                    if moved {
                        "pipeline heartbeat"
                    } else {
                        "pipeline heartbeat (no movement)"
                    },
                    Some(&pipeline_summary()),
                );
            }
            let stuck_emit = emit_inflight()
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().map(|(l, s)| (l.clone(), s.elapsed())))
                .filter(|(_, age)| *age > Duration::from_secs(3));
            let idle_backlog = stuck_emit.is_none() && QUEUE_DEPTH.load(Ordering::Relaxed) > 0;

            if stuck_emit.is_none() && !idle_backlog {
                reported = false;
                continue;
            }
            if reported {
                continue; // one line per episode, not one every 3s
            }
            reported = true;
            let what = match &stuck_emit {
                Some((label, age)) => {
                    format!(
                        "app.emit has not returned for {}s on {label}",
                        age.as_secs()
                    )
                }
                None => "events queued but the dispatch thread is not draining them".to_string(),
            };
            crate::debug_log::append(
                "watchdog",
                "error",
                "",
                "ACP DELIVERY STALLED — UI will stop updating",
                Some(&format!("{what} | {}", pipeline_summary())),
            );
        }
    });
}

/// Locate the globally installed `@deepseek-ai/dsh` package dir: npm layouts
/// keep `<prefix>/dsh.cmd` and `<prefix>/node_modules/@deepseek-ai/dsh` side by
/// side, so walk from the `dsh` launcher on PATH, with the default Windows npm
/// prefix as fallback.
fn dsh_package_from_resolved(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|ancestor| {
            ancestor.file_name().is_some_and(|name| name == "dsh")
                && ancestor.join("package.json").is_file()
                && ancestor
                    .parent()
                    .and_then(|p| p.file_name())
                    .is_some_and(|name| name == "@deepseek-ai")
        })
        .map(Path::to_path_buf)
}

fn dsh_runtime_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resolved) = crate::process_util::resolve_spawn_command("dsh") {
        let resolved_path = PathBuf::from(&resolved.resolved_path);
        // npm shims can resolve inside the package rather than beside node_modules.
        if let Some(package) = dsh_package_from_resolved(&resolved_path) {
            candidates.push(package);
        }
        if let Some(bin_dir) = resolved_path.parent() {
            candidates.push(
                bin_dir
                    .join("node_modules")
                    .join("@deepseek-ai")
                    .join("dsh"),
            );
        }
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        candidates.push(
            PathBuf::from(appdata)
                .join("npm")
                .join("node_modules")
                .join("@deepseek-ai")
                .join("dsh"),
        );
    }
    candidates.into_iter().find(|dir| dir.is_dir())
}

/// DSH's own resolution: a non-blank `$DSH_HOME` wins, then `~/.dsh`.
/// DSH 的 home 目录（$DSH_HOME 或 ~/.dsh）。dsh_bridge 的托管路由也写这里。
pub(crate) fn dsh_home() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("DSH_HOME") {
        if !raw.to_string_lossy().trim().is_empty() {
            return Some(PathBuf::from(raw));
        }
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".dsh"))
}

/// Locate the ZCode desktop CLI (`resources/glm/zcode.cjs`) for the
/// `zcode-acp-server` bridge. Desktop installs pick arbitrary dirs, write no
/// uninstall-registry entry and rarely touch PATH, so after the default
/// roots we read the Start-Menu / Desktop shortcut and pull every
/// path-like run out of the .lnk bytes (ANSI LocalBasePath *and* UTF-16
/// LocalBasePathUnicode — a UTF-16-only scan of the real shortcut on
/// 2026-10-23 returned `D:\Program Files\ZCode`` and missed the install).
pub(crate) fn zcode_bin_path() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("Programs")
                .join("ZCode")
                .join("resources")
                .join("glm")
                .join("zcode.cjs"),
        );
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        candidates.push(
            PathBuf::from(program_files)
                .join("ZCode")
                .join("resources")
                .join("glm")
                .join("zcode.cjs"),
        );
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(
            PathBuf::from(program_files)
                .join("ZCode")
                .join("resources")
                .join("glm")
                .join("zcode.cjs"),
        );
    }
    if let Some(candidate) = candidates.iter().find(|p| p.is_file()) {
        return Some(candidate.clone());
    }
    for shortcut in zcode_shortcuts() {
        for dir in lnk_candidate_dirs(&shortcut) {
            let cjs = dir.join("resources").join("glm").join("zcode.cjs");
            if cjs.is_file() {
                return Some(cjs);
            }
        }
    }
    None
}

/// The shortcuts a ZCode desktop install leaves behind, most specific first.
fn zcode_shortcuts() -> Vec<PathBuf> {
    let mut shortcuts = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        shortcuts.push(
            PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("ZCode.lnk"),
        );
    }
    if let Some(program_data) = std::env::var_os("ProgramData") {
        shortcuts.push(
            PathBuf::from(program_data.clone())
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("ZCode.lnk"),
        );
        shortcuts.push(
            PathBuf::from(program_data)
                .join("Desktop")
                .join("ZCode.lnk"),
        );
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        shortcuts.push(PathBuf::from(home).join("Desktop").join("ZCode.lnk"));
    }
    shortcuts
}

/// Backend floor for the CLI that decides the Codex session model menu.
///
/// `codex-acp` runs its **own bundled** `@openai/codex` unless `CODEX_PATH` says
/// otherwise, and that copy is pinned by the adapter's `^0.176.0` caret — which
/// on 0.x means `>=0.176.0 <0.177.0`. ChatGPT gates model rows by the
/// `client_version` the CLI reports, and `gpt-6.3-astra` starts at 0.177.1
/// (probed 2026-12-12 against this machine's Plus account: 0.177.0 and below
/// omit the row entirely; the same version string is also what `/responses`
/// sends, where 0.176.1 answers 400 `model is not supported`). So a bundle at
/// 0.176.x can never show 6.3 Astra, no matter how new the user's global CLI is.
const CODEX_ACP_MIN_CLIENT: &str = "0.177.1";

/// Escape hatch for the CLI choice below: `MARIONETTE_CODEX_CLI=bundle` (or
/// `builtin` / `off`) pins the adapter's own copy back. The adapter generates
/// its app-server typings from one Codex version, so a much newer ambient CLI
/// is the one thing that could drift — this is the way back without a rebuild.
const CODEX_CLI_ENV: &str = "MARIONETTE_CODEX_CLI";

fn force_bundled_codex(value: Option<&str>) -> bool {
    matches!(
        value.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("bundle") | Some("builtin") | Some("off")
    )
}

/// Is this ambient Codex CLI new enough to be worth overriding the adapter's
/// bundled copy with? Unparsable input loses (keep the bundle).
fn codex_cli_passes_floor(version: &str) -> bool {
    let v = version.trim();
    if v.is_empty() || crate::agent_update::parse_version(v).is_none() {
        return false;
    }
    !crate::agent_update::is_newer(CODEX_ACP_MIN_CLIENT, v)
}

/// Which `codex` binary the ACP adapter should drive, if the ambient one is
/// worth overriding its bundled copy with.
///
/// Handing `CODEX_PATH` to a copy **older** than the bundle makes things worse:
/// the model menu shrinks (probed with 0.171.0 → still 8 rows, no 6.3 Astra) and
/// it drags the app-server JSON-RPC schema backwards. So the gate is "at least
/// [`CODEX_ACP_MIN_CLIENT`]", not "whatever is on PATH". A user-set `CODEX_PATH`
/// always wins — this only fills the gap.
///
/// Enumerates **every** candidate rather than taking the first: on this machine
/// the stale copy in the active npm prefix (`D:\npm-global`, 0.171.0) outranks a
/// newer one further down PATH, so a "first match" gate would reject the whole
/// machine on the strength of the copy that happens to be ranked first
/// (2026-12-12, found while verifying this very change).
///
/// Returns the path to put in `CODEX_PATH` plus its version, for the log line.
static CODEX_MODEL_CATALOG_CACHE: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
static CODEX_MODEL_CATALOG_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn codex_engine_reasoning_levels(model_id: &str) -> Vec<String> {
    #[cfg(engine_rust_active)]
    {
        crate::engine_gateway::presets::lookup(model_id)
            .map(|preset| preset.reasoning_levels)
            .unwrap_or_default()
    }
    #[cfg(not(engine_rust_active))]
    {
        let _ = model_id;
        Vec::new()
    }
}

fn prepare_codex_model_catalog_file(
    resolved: &crate::process_util::ResolvedCommand,
    cwd: &str,
    selected_cli: Option<&str>,
    capability: &crate::model_bridge::CatalogModelRow,
) -> Result<PathBuf, String> {
    let base = codex_bundled_model_catalog(resolved, cwd, selected_cli)?;
    let reasoning_levels = codex_engine_reasoning_levels(&capability.id);
    let catalog = crate::model_bridge::transform_codex_model_catalog(
        &base,
        capability,
        &reasoning_levels,
    )?;
    let dir = crate::app_paths::global_dir()?
        .join("cache")
        .join("codex-model-catalog");
    write_codex_model_catalog_at(&dir, &catalog)
}

fn codex_home_for_config() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("CODEX_HOME") {
        if !raw.to_string_lossy().trim().is_empty() {
            return Some(PathBuf::from(raw));
        }
    }
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|home| PathBuf::from(home).join(".codex"))
}

fn codex_toml_has_model_catalog(text: &str) -> bool {
    let Ok(value) = toml::from_str::<toml::Value>(text) else {
        return false;
    };
    value
        .get("model_catalog_json")
        .and_then(toml::Value::as_str)
        .is_some_and(|path| !path.trim().is_empty())
}

fn normalized_codex_project_path(value: &str) -> String {
    value
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn codex_project_is_trusted(global: &toml::Value, root: &Path) -> bool {
    let Some(projects) = global.get("projects").and_then(toml::Value::as_table) else {
        return false;
    };
    let root = normalized_codex_project_path(&root.to_string_lossy());
    projects.iter().any(|(path, value)| {
        normalized_codex_project_path(path) == root
            && value
                .get("trust_level")
                .and_then(toml::Value::as_str)
                .is_some_and(|level| level.trim().eq_ignore_ascii_case("trusted"))
    })
}

/// Whether Codex itself will load an explicit `model_catalog_json` from its
/// global config or from a trusted Git project. The env-level CODEX_CONFIG is
/// checked by the caller first. Mirroring the project trust rule matters: an
/// ignored `.codex/config.toml` must not prevent Marionette from supplying the
/// bridged model's real context window.
fn codex_config_layers_define_model_catalog_at(codex_home: &Path, cwd: &Path) -> bool {
    let global_path = codex_home.join("config.toml");
    let Ok(global_text) = fs::read_to_string(&global_path) else {
        return false;
    };
    if codex_toml_has_model_catalog(&global_text) {
        return true;
    }
    let Some(root) = cwd.ancestors().find(|dir| dir.join(".git").exists()) else {
        return false;
    };
    let Ok(global) = toml::from_str::<toml::Value>(&global_text) else {
        return false;
    };
    if !codex_project_is_trusted(&global, root) {
        return false;
    }
    fs::read_to_string(root.join(".codex").join("config.toml"))
        .ok()
        .is_some_and(|text| codex_toml_has_model_catalog(&text))
}

fn codex_user_config_has_model_catalog(existing: Option<&str>, cwd: &str) -> bool {
    crate::model_bridge::codex_config_has_model_catalog(existing)
        || codex_home_for_config().is_some_and(|home| {
            codex_config_layers_define_model_catalog_at(&home, Path::new(cwd))
        })
}

fn codex_bundled_model_catalog(
    resolved: &crate::process_util::ResolvedCommand,
    cwd: &str,
    selected_cli: Option<&str>,
) -> Result<Value, String> {
    let inherited_cli = std::env::var("CODEX_PATH")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let effective_cli = selected_cli
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or(inherited_cli);
    let cache_key = format!(
        "{}|{}",
        resolved.resolved_path,
        effective_cli.as_deref().unwrap_or("<bundled>")
    );
    let cache = CODEX_MODEL_CATALOG_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(catalog) = guard.get(&cache_key) {
            return Ok(catalog.clone());
        }
    }

    let mut command = Command::new(&resolved.program);
    resolved.apply_to(&mut command);
    command
        .args(["cli", "debug", "models", "--bundled"])
        .current_dir(cwd);
    if let Some(cli) = effective_cli.as_deref() {
        command.env("CODEX_PATH", cli);
    } else {
        command.env_remove("CODEX_PATH");
    }
    command.env_remove("CODEX_CONFIG");
    let adapter_error = match run_codex_catalog_probe(command) {
        Ok(catalog) => {
            if let Ok(mut guard) = cache.lock() {
                guard.insert(cache_key, catalog.clone());
            }
            return Ok(catalog);
        }
        Err(error) => error,
    };

    if let Some(cli) = effective_cli.as_deref() {
        let resolved_cli = crate::process_util::resolve_spawn_command(cli)
            .map_err(|error| format!("adapter catalog probe failed ({adapter_error}); {error}"))?;
        let mut command = Command::new(&resolved_cli.program);
        resolved_cli.apply_to(&mut command);
        command
            .args(["debug", "models", "--bundled"])
            .current_dir(cwd)
            .env_remove("CODEX_CONFIG");
        let catalog = run_codex_catalog_probe(command).map_err(|direct_error| {
            format!("adapter catalog probe failed ({adapter_error}); direct CLI probe failed ({direct_error})")
        })?;
        if let Ok(mut guard) = cache.lock() {
            guard.insert(cache_key, catalog.clone());
        }
        return Ok(catalog);
    }
    Err(format!("codex adapter catalog probe failed: {adapter_error}"))
}

fn run_codex_catalog_probe(mut command: Command) -> Result<Value, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = crate::process_util::output_with_kill_timeout(
        command,
        Duration::from_secs(15),
    )
    .map_err(|error| format!("run codex catalog probe: {error}"))?;
    if !output.status.success() {
        let stderr = crate::process_util::decode_process_bytes(&output.stderr);
        let detail = stderr.trim();
        return Err(format!(
            "codex catalog probe exited with {}: {}",
            output.status,
            detail.chars().take(500).collect::<String>()
        ));
    }
    if output.stdout.len() > 8 * 1024 * 1024 {
        return Err("codex catalog probe output exceeds 8 MiB".to_string());
    }
    let text = crate::process_util::decode_process_bytes(&output.stdout);
    parse_codex_catalog_output(&text)
}

fn parse_codex_catalog_output(text: &str) -> Result<Value, String> {
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    let value = serde_json::from_str::<Value>(trimmed).or_else(|first_error| {
        let start = trimmed
            .find('{')
            .ok_or_else(|| format!("codex catalog output has no JSON object: {first_error}"))?;
        let end = trimmed
            .rfind('}')
            .filter(|end| *end >= start)
            .ok_or_else(|| format!("codex catalog output has incomplete JSON: {first_error}"))?;
        serde_json::from_str::<Value>(&trimmed[start..=end])
            .map_err(|error| format!("parse codex catalog output: {error}"))
    })?;
    let valid = value
        .get("models")
        .and_then(Value::as_array)
        .is_some_and(|models| !models.is_empty());
    if !valid {
        return Err("codex catalog output has no models array".to_string());
    }
    Ok(value)
}

fn write_codex_model_catalog_at(dir: &Path, catalog: &Value) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};

    fs::create_dir_all(dir).map_err(|error| {
        format!("create codex catalog cache {}: {error}", dir.display())
    })?;
    let bytes = serde_json::to_vec(catalog)
        .map_err(|error| format!("serialize codex model catalog: {error}"))?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let path = dir.join(format!("codex-models-{}.json", &digest[..16]));
    if fs::read(&path)
        .ok()
        .is_some_and(|existing| existing == bytes)
    {
        return Ok(path);
    }
    if path.exists() {
        fs::remove_file(&path).map_err(|error| {
            format!("replace codex catalog cache {}: {error}", path.display())
        })?;
    }
    let sequence = CODEX_MODEL_CATALOG_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = dir.join(format!(
        ".codex-models-{}-{}-{}.tmp",
        &digest[..16],
        std::process::id(),
        sequence
    ));
    fs::write(&temp, &bytes)
        .map_err(|error| format!("write codex catalog {}: {error}", temp.display()))?;
    match fs::rename(&temp, &path) {
        Ok(()) => Ok(path),
        Err(error) => {
            let _ = fs::remove_file(&temp);
            if fs::read(&path)
                .ok()
                .is_some_and(|existing| existing == bytes)
            {
                Ok(path)
            } else {
                Err(format!("store codex catalog {}: {error}", path.display()))
            }
        }
    }
}

fn codex_cli_for_acp() -> Option<(String, String)> {
    if std::env::var_os("CODEX_PATH").is_some() {
        return None;
    }
    if force_bundled_codex(std::env::var(CODEX_CLI_ENV).ok().as_deref()) {
        return None;
    }
    newest_codex_candidate(
        &crate::process_util::launcher_candidates("codex"),
        |path| crate::agent_update::installed_version_at(path),
    )
}

/// Pick the newest candidate that clears [`CODEX_ACP_MIN_CLIENT`].
///
/// Separate from the probing so it can be tested without a filesystem: `probe`
/// supplies each candidate's version (`None` = could not tell).
fn newest_codex_candidate(
    candidates: &[String],
    probe: impl Fn(&str) -> Option<String>,
) -> Option<(String, String)> {
    let mut best: Option<(String, String)> = None;
    for path in candidates {
        let Some(version) = probe(path) else { continue };
        if !codex_cli_passes_floor(&version) {
            continue;
        }
        let better = match &best {
            None => true,
            // Ties keep the earlier candidate: the ranking already decides
            // which install a plain `codex` would run.
            Some((_, current)) => crate::agent_update::is_newer(&version, current),
        };
        if better {
            best = Some((path.clone(), version));
        }
    }
    best
}

/// Every install-dir candidate buried in a .lnk. Windows LinkInfo stores
/// LocalBasePath as ANSI and LocalBasePathUnicode as UTF-16; a UTF-16-only
/// even-aligned scan of a real ZCode.lnk (2026-10-23) hits a junk run
/// (`D:\Program Files\ZCode``) *before* the ANSI `…\ZCode.exe`, and
/// returning that first match made us skip a present desktop install.
fn lnk_candidate_dirs(lnk: &Path) -> Vec<PathBuf> {
    let Ok(bytes) = fs::read(lnk) else {
        return Vec::new();
    };
    let mut runs = Vec::new();
    collect_ascii_runs(&bytes, &mut runs);
    collect_utf16_runs(&bytes, 0, &mut runs);
    collect_utf16_runs(&bytes, 1, &mut runs);
    runs.into_iter()
        .filter_map(|run| zcode_dir_from_run(&run))
        .collect()
}

fn collect_ascii_runs(bytes: &[u8], runs: &mut Vec<String>) {
    let mut current = String::new();
    for &b in bytes {
        if (0x20..0x7f).contains(&b) {
            current.push(b as char);
        } else if current.len() >= 4 {
            runs.push(std::mem::take(&mut current));
        } else {
            current.clear();
        }
    }
    if current.len() >= 4 {
        runs.push(current);
    }
}

fn collect_utf16_runs(bytes: &[u8], offset: usize, runs: &mut Vec<String>) {
    if offset >= bytes.len() {
        return;
    }
    let mut current = String::new();
    for pair in bytes[offset..].chunks_exact(2) {
        let code = u16::from_le_bytes([pair[0], pair[1]]);
        let ch = char::from_u32(code as u32).filter(|c| (*c as u32) >= 0x20 && !c.is_control());
        match ch {
            Some(ch) => current.push(ch),
            None if current.len() >= 4 => runs.push(std::mem::take(&mut current)),
            None => current.clear(),
        }
    }
    if current.len() >= 4 {
        runs.push(current);
    }
}

fn zcode_dir_from_run(run: &str) -> Option<PathBuf> {
    let lower = run.to_ascii_lowercase();
    if !lower.contains("zcode") || !lower.contains(':') {
        return None;
    }
    // "<dir>\ZCode.exe" → parent; a bare dir run works as-is.
    if lower.ends_with(".exe") {
        PathBuf::from(run).parent().map(Path::to_path_buf)
    } else {
        Some(PathBuf::from(run))
    }
}

/// `Marionette_RAW_LOG=1` mirrors every stdout line the reader yields to
/// `~/.marionette/logs/raw-<session>.log`, unabridged. dev.log clips detail to
/// 4000 chars, which is smaller than a `read` tool result — so it cannot answer
/// "did we receive this line" on its own.
fn raw_stdout_tap(session_id: &str) -> Option<Sender<String>> {
    if std::env::var("Marionette_RAW_LOG").ok().as_deref() != Some("1") {
        return None;
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let dir = PathBuf::from(home).join(".marionette").join("logs");
    fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("raw-{session_id}.log"));

    let (tx, rx) = channel::<String>();
    thread::spawn(move || {
        let Ok(mut file) = fs::File::create(&path) else {
            return;
        };
        for line in rx {
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    });
    Some(tx)
}

const SLOW_DISPATCH: Duration = Duration::from_millis(250);
/// Bounded so one merge cannot build an unbounded payload.
const MAX_BATCH: usize = 256;
const MAX_MERGED_TEXT: usize = 64 * 1024;
/// Text-chunk deferral by stream interest (see `STREAM_INTEREST`): hidden
/// session, visible-but-unfocused pane.
const CHUNK_DEFER_HIDDEN_MS: u64 = 1000;
const CHUNK_DEFER_VISIBLE_MS: u64 = 250;
/// Backpressure tier: while dispatch keeps falling behind, defer every
/// session's chunks (focused included) so the webview can catch up.
const CHUNK_DEFER_DEGRADED_MS: u64 = 750;
/// How long degraded mode lasts after the last "behind" signal.
const DEGRADE_RECOVERY: Duration = Duration::from_secs(2);
/// While chunks are deferred, re-check interest at least this often.
const CHUNK_DEFER_RECHECK: Duration = Duration::from_millis(200);

fn spawn_event_emitter(app: AppHandle, session_id: String) -> Sender<UiEvent> {
    let (tx, rx) = channel::<UiEvent>();
    let interest = stream_interest_of(&session_id);
    thread::spawn(move || {
        let mut last_backlog_report: Option<Instant> = None;
        // Text chunks held back for a low-interest session. They are merged
        // (never dropped) at flush, so transcripts stay complete — only the
        // event rate to the webview drops.
        let mut pending: Vec<UiEvent> = Vec::new();
        let mut pending_deadline: Option<Instant> = None;
        // Backpressure: while the webview keeps falling behind, every session
        // (focused included) gets its chunks deferred, trading stream latency
        // for a UI that still answers input.
        let mut degraded_until: Option<Instant> = None;

        // Emits one event, returning how long the webview emit took so the
        // loop can enter backpressure mode; panics are contained and logged.
        let emit_one = |event: UiEvent| -> Duration {
            let label = event.method.clone().unwrap_or_else(|| event.kind.clone());
            let app = &app;
            let session = session_id.as_str();
            // A panic here used to end the session's UI updates for good,
            // with no error anywhere. Drop the offending event instead.
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
                emit_now(app, session, event)
            })) {
                Ok(took) => took,
                Err(_) => {
                    crate::debug_log::append(
                        "acp",
                        "error",
                        &session_id,
                        "dropped an event that panicked during dispatch",
                        Some(&label),
                    );
                    Duration::ZERO
                }
            }
        };

        loop {
            // Wake on the next event, the pending deadline, or a recheck tick
            // (interest may have risen with no traffic to signal it).
            let first = if pending.is_empty() {
                match rx.recv() {
                    Ok(event) => event,
                    Err(_) => break,
                }
            } else {
                let timeout = pending_deadline
                    .map(|d| d.saturating_duration_since(Instant::now()))
                    .unwrap_or(Duration::from_millis(0))
                    .min(CHUNK_DEFER_RECHECK);
                match rx.recv_timeout(timeout) {
                    Ok(event) => event,
                    Err(RecvTimeoutError::Timeout) => {
                        let now = Instant::now();
                        let degraded = degraded_until.map(|t| now < t).unwrap_or(false);
                        let due = pending_deadline.map(|d| now >= d).unwrap_or(true);
                        let refocused = !degraded && interest.load(Ordering::Relaxed) >= 2;
                        if due || refocused {
                            for merged in coalesce_stream_chunks(std::mem::take(&mut pending)) {
                                if emit_one(merged) > SLOW_DISPATCH {
                                    degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
                                }
                            }
                            pending_deadline = None;
                        }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            };

            let mut batch = vec![first];
            // Only ever batches what is *already* waiting. If the UI is keeping
            // up, `try_recv` is empty on the first poll and behaviour is
            // identical to emitting one at a time.
            while batch.len() < MAX_BATCH {
                match rx.try_recv() {
                    Ok(next) => batch.push(next),
                    Err(_) => break,
                }
            }
            // Drained as far as the watchdog is concerned; deferred chunks sit
            // in `pending` and flush within ≤1s, far inside its stall window.
            QUEUE_DEPTH.fetch_sub(batch.len() as u64, Ordering::Relaxed);

            if batch.len() >= 32 {
                let report = last_backlog_report
                    .map(|at| at.elapsed() >= Duration::from_secs(1))
                    .unwrap_or(true);
                if report {
                    last_backlog_report = Some(Instant::now());
                    crate::debug_log::append(
                        "acp",
                        "warn",
                        &session_id,
                        "UI dispatch is behind — coalescing stream chunks",
                        Some(&format!("batch={}", batch.len())),
                    );
                }
                degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
            }

            let now = Instant::now();
            let degraded = degraded_until.map(|t| now < t).unwrap_or(false);
            let defer_ms = chunk_defer_ms_for(interest.load(Ordering::Relaxed), degraded);

            for event in batch {
                let defer = defer_ms > 0 && chunk_key(&event).is_some();
                if defer {
                    pending.push(event);
                    let deadline = Instant::now() + Duration::from_millis(defer_ms);
                    pending_deadline = Some(match pending_deadline {
                        Some(existing) => existing.min(deadline),
                        None => deadline,
                    });
                } else {
                    // Ordering: a non-deferred event flushes everything older.
                    if !pending.is_empty() {
                        for merged in coalesce_stream_chunks(std::mem::take(&mut pending)) {
                            if emit_one(merged) > SLOW_DISPATCH {
                                degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
                            }
                        }
                        pending_deadline = None;
                    }
                    if emit_one(event) > SLOW_DISPATCH {
                        degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
                    }
                }
            }
        }

        // Channel closed (session stop / process end): flush the tail so
        // teardown cannot swallow deferred chunks.
        for merged in coalesce_stream_chunks(std::mem::take(&mut pending)) {
            emit_one(merged);
        }
    });
    tx
}

/// Text chunks arrive one token at a time; when we are behind, adjacent chunks
/// of the same message can be delivered as one without the UI noticing — it
/// appends the text either way.
fn coalesce_stream_chunks(batch: Vec<UiEvent>) -> Vec<UiEvent> {
    let mut out: Vec<UiEvent> = Vec::with_capacity(batch.len());
    for event in batch {
        let key = chunk_key(&event);
        let merged = match (key, out.last_mut()) {
            (Some(key), Some(previous)) if chunk_key(previous).as_ref() == Some(&key) => {
                match (chunk_text(&event), chunk_text(previous)) {
                    (Some(extra), Some(existing))
                        if existing.len() + extra.len() <= MAX_MERGED_TEXT =>
                    {
                        let combined = format!("{existing}{extra}");
                        set_chunk_text(previous, combined)
                    }
                    _ => false,
                }
            }
            _ => false,
        };
        if !merged {
            out.push(event);
        }
    }
    out
}

/// `Some((updateKind, messageId))` for a mergeable text chunk, else `None`.
fn chunk_key(event: &UiEvent) -> Option<(String, String)> {
    if event.method.as_deref() != Some("session/update") {
        return None;
    }
    let update = event.data.pointer("/params/update")?;
    let kind = update.get("sessionUpdate")?.as_str()?;
    if kind != "agent_message_chunk" && kind != "agent_thought_chunk" {
        return None;
    }
    if update.pointer("/content/type")?.as_str()? != "text" {
        return None;
    }
    // Web replies carry cumulative text + HTML. Concatenating snapshots would
    // corrupt text and discard the newer layout metadata under backpressure.
    if update.pointer("/_meta/marionette.webReply").is_some() {
        return None;
    }
    let message_id = update
        .get("messageId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    Some((kind.to_string(), message_id.to_string()))
}

fn chunk_text(event: &UiEvent) -> Option<&str> {
    event.data.pointer("/params/update/content/text")?.as_str()
}

fn set_chunk_text(event: &mut UiEvent, text: String) -> bool {
    match event.data.pointer_mut("/params/update/content/text") {
        Some(slot) => {
            *slot = Value::String(text);
            true
        }
        None => false,
    }
}

/// Takes the event by value: this runs once per streamed chunk, so the payload
/// is moved into the emit rather than cloned. Returns how long the webview
/// emit took so the dispatch loop can enter backpressure mode.
fn emit_now(app: &AppHandle, session_id: &str, event: UiEvent) -> Duration {
    // Telegram 远程桥旁路：所有 UI 事件的唯一收口（含排队与直发两条路）。
    // 未启用时函数前两行即返回；绝不在此做网络 IO（推送走 mpsc 队列）。
    crate::telegram_remote::observe_ui_event(
        session_id,
        &event.kind,
        event.method.as_deref(),
        &event.data,
    );
    // Chief durable event tee（M0）：被 Chief 驱动的会话在这里整流落盘。
    // 未注册的会话一次 map miss 即返回；文件 IO 在 tee 自己的 writer 线程。
    crate::chief::tee::observe(
        session_id,
        &event.kind,
        event.method.as_deref(),
        &event.data,
    );
    // Conversation links: one atomic load when none exist.
    crate::links::observe(
        session_id,
        &event.kind,
        event.method.as_deref(),
        &event.data,
    );
    // Chief 任务状态机（waiting_user / 解除）：只看 worker 会话的等待类
    // 事件；其它会话与事件一次方法名比较即返回。
    crate::chief::broker::observe_chief_event(
        app,
        session_id,
        event.method.as_deref(),
        &event.data,
    );
    // Developer diary on disk — not a product UI surface.
    let summary = event.method.clone().unwrap_or_else(|| event.kind.clone());
    // Token chunks are tiny and frequent; serializing the whole JSON payload
    // for the diary is more expensive than delivering the event to the UI.
    let detail = if chunk_key(&event).is_some()
        || event
            .data
            .pointer("/params/update/_meta/marionette.webReply")
            .is_some()
    {
        None
    } else {
        serde_json::to_string(&event.data).ok()
    };
    let level = if event.kind == "error" {
        "error"
    } else {
        "info"
    };

    let log_started = Instant::now();
    crate::debug_log::append("acp", level, session_id, &summary, detail.as_deref());
    let log_took = log_started.elapsed();

    // Marked *before* the call: an emit that never returns is the failure mode
    // this is here to catch, and it would leave no trace if only timed after.
    let emit_started = Instant::now();
    if let Ok(mut slot) = emit_inflight().lock() {
        *slot = Some((format!("{session_id}:{summary}"), emit_started));
    }
    emit_acp_event(
        app,
        AcpEvent {
            session_id: session_id.to_string(),
            kind: event.kind,
            method: event.method,
            data: event.data,
            seq: 0,
        },
    );
    if let Ok(mut slot) = emit_inflight().lock() {
        *slot = None;
    }
    EMITS_DONE.fetch_add(1, Ordering::Relaxed);
    let emit_took = emit_started.elapsed();

    // Names which half is slow, so the next stall does not need to be guessed at.
    if log_took > SLOW_DISPATCH || emit_took > SLOW_DISPATCH {
        crate::debug_log::append(
            "acp",
            "warn",
            session_id,
            "slow UI event dispatch",
            Some(&format!(
                "log={}ms emit={}ms method={}",
                log_took.as_millis(),
                emit_took.as_millis(),
                summary
            )),
        );
    }
    emit_took
}
