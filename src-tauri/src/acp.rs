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

#[path = "acp_route.rs"]
mod acp_route;
#[path = "acp_capabilities.rs"]
mod acp_capabilities;
use acp_capabilities::*;
#[path = "acp_answers.rs"]
mod acp_answers;
#[path = "acp_transport.rs"]
pub(crate) mod acp_transport;
use acp_transport::*;
#[path = "acp_turn.rs"]
mod acp_turn;
use acp_turn::{PromptReply, PromptSlot};
#[path = "acp_emit.rs"]
mod acp_emit;
pub(crate) use acp_emit::*;
#[path = "acp_config.rs"]
mod acp_config;
pub(crate) use acp_config::*;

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
    /// Names omitted by the session/new retry. Scoped to this process, never the agent catalog.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub omitted_mcp_servers: Vec<String>,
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

/// Both pipe threads can notice the same exit. Only the first may announce it.
/// An expected stop belongs to the reader, never the failing stdin writer.
#[derive(Default)]
struct ProcessExit {
    stopping: AtomicBool,
    announced: AtomicBool,
}

impl ProcessExit {
    fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
    }

    fn intentional(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }

    fn claim(&self, writer: bool) -> bool {
        if writer && self.intentional() {
            return false;
        }
        !self.announced.swap(true, Ordering::SeqCst)
    }
}

struct AcpProcess {
    // The session/new id is needed for setup RPCs. Prompts and heartbeat
    // admission must wait for the entire handshake, including staff policy.
    ready: AtomicBool,
    /// Outbound JSON-RPC queue. A dedicated writer thread owns the pipe, so a
    /// wedged agent that stops draining its stdin can never block a caller —
    /// `session/cancel` in particular has to get through while a turn is stuck.
    stdin_tx: Mutex<Sender<Value>>,
    child: Mutex<Child>,
    next_id: AtomicU64,
    pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>,
    agent_session_id: Mutex<Option<String>>,
    exit: Arc<ProcessExit>,
    /// Request ids whose *failure* is an expected answer, not a fault.
    ///
    /// Capability probes live here: a -32601 for `session/set_config_option` is
    /// how a pre-v2 agent says "use the older RPC", and the UI must not render
    /// that as "Agent error: Method not found" when we went on to succeed.
    quiet_ids: Arc<Mutex<HashSet<u64>>>,
    /// Latched once an agent answers -32601 to `session/set_config_option`, so
    /// later changes skip the doomed probe entirely.
    config_option_unsupported: AtomicBool,
    /// One request owns the wire from enqueue through the agent's reply,
    /// including the interval after a local Stop.
    prompt: Arc<PromptSlot>,
    space_context: crate::spaces::SessionContext,
    folder_access: Arc<crate::workspace_access::Access>,
    injected_memory: Mutex<Option<Value>>,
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
    started_with: Option<crate::model_bridge::BridgeSelection>,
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
    // Foreground, heartbeat and detached windows may all attach at once.
    // Weak entries keep a waiter and the current owner on the same gate.
    launches: Arc<Mutex<HashMap<String, std::sync::Weak<Mutex<()>>>>>,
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

    fn launch_gate(&self, session_id: &str) -> Arc<Mutex<()>> {
        let mut gates = self.launches.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(gate) = gates.get(session_id).and_then(std::sync::Weak::upgrade) {
            return gate;
        }
        gates.retain(|_, gate| gate.strong_count() != 0);
        let gate = Arc::new(Mutex::new(()));
        gates.insert(session_id.to_string(), Arc::downgrade(&gate));
        gate
    }

    /// Reserve just these conversations through the final project-list write.
    /// A handshake already under way wins. Never wait behind it or hold the
    /// launch table / storage lock while stopping an idle child.
    pub(crate) fn with_idle_launches<T>(
        &self,
        ids: &[String],
        action: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let gates: Vec<_> = {
            let mut table = self.launches.lock().unwrap_or_else(|e| e.into_inner());
            table.retain(|_, gate| gate.strong_count() != 0);
            ids.iter().map(|id| {
                let slot = table.entry(id.clone()).or_default();
                slot.upgrade().unwrap_or_else(|| {
                    let gate = Arc::new(Mutex::new(()));
                    *slot = Arc::downgrade(&gate);
                    gate
                })
            }).collect()
        };
        let _held: Vec<_> = gates.iter().map(|g| g.try_lock()
            .map_err(|_| "project_session_busy".to_string())).collect::<Result<_, _>>()?;
        let result = action();
        if result.is_ok() {
            // Starters already waiting on a removed registration must not
            // resume as unscoped agents once the old locks are released.
            let mut table = self.launches.lock().unwrap_or_else(|e| e.into_inner());
            for id in ids { table.remove(id); }
        }
        result
    }

    pub(crate) fn has_project_commands(&self, ids: &[String]) -> Result<bool, String> {
        self.terminals.any_running(&ids.iter().map(String::as_str).collect())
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
        // Only this id waits. No process table, storage or staff registry lock
        // is held during the wait or across the child handshake.
        let gate = self.launch_gate(&session_id);
        let _launch = gate.lock().unwrap_or_else(|e| e.into_inner());
        if !Arc::ptr_eq(&gate, &self.launch_gate(&session_id)) {
            return Err(crate::ts!(
                "项目已移出列表，请重新添加后再试。",
                "This project was removed from the list. Add it again before starting the agent."
            ));
        }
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
        // Resolve once, before the first side effect. Later spawn stages must
        // not silently switch to a native account after a failed second read.
        let space_context = {
            let state = app.state::<crate::AppState>();
            let storage = state.storage.lock().map_err(|_| "Storage lock poisoned".to_string())?;
            crate::spaces::SessionContext::resolve(&storage, &session_id)?
        };
        space_context.verify_launch(std::path::Path::new(&cwd))?;
        let folder_access = crate::workspace_access::Access::for_session(
            &space_context, std::path::Path::new(&cwd),
        )?;
        let persisted_bridge = if crate::model_bridge::classify_agent(agent_id.as_deref().unwrap_or(""))
            == crate::model_bridge::BridgeAgent::Other
        {
            None
        } else {
            crate::model_bridge::binding_for(&session_id)?
        };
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
        let (command, args) = crate::process_util::prefer_fast_acp_launch(&command, &args);
        if command_looks_like_grok(&command) {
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

        acp_emit::deliver_acp_event(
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
                &folder_access.roots,
                existing.as_deref(),
            ) {
                crate::debug_log::append(
                    "context",
                    "info",
                    &session_id,
                    "OPENCODE_PERMISSION set for granted folders",
                    None,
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
            if let Some(selection) = persisted_bridge.clone() {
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
        if let Some((injection, key)) = acp_route::prepare(
            agent_id.as_deref().unwrap_or(""),
            persisted_bridge.as_ref(),
        )? {
            match injection {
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
                        Err(error) => {
                            crate::debug_log::append(
                                "bridge",
                                "warn",
                                &session_id,
                                "grok owned model table write failed; startup refused",
                                Some(&error),
                            );
                            return Err(acp_route::unavailable());
                        }
                    }
                }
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
        if crate::model_bridge::classify_agent(agent_id.as_deref().unwrap_or(""))
            == crate::model_bridge::BridgeAgent::Antigravity
        {
            // 跨用引擎绑定 → 走 Antigravity 官方 gateway auth：本地 Gemini
            // 协议面把请求转给引擎。没有绑定 → 回原生 Google 登录。
            let gateway_selection = persisted_bridge.clone()
                .filter(|selection| selection.entry_id == crate::engine::ENGINE_ENTRY_ID);
            let gateway_base = if gateway_selection.is_some() {
                match crate::antigravity_bridge::ensure_serving() {
                    Ok(base) => Some(base),
                    Err(error) => {
                        crate::debug_log::append(
                            "bridge",
                            "warn",
                            &session_id,
                            "antigravity gateway bridge unavailable; startup refused",
                            Some(&error),
                        );
                        return Err(acp_route::unavailable());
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
                        "antigravity settings sync failed",
                        Some(error),
                    );
                    if gateway_base.is_some() {
                        return Err(acp_route::unavailable());
                    }
                }
                crate::antigravity_support::SettingsSync::UnreadableLeftAlone
                    if gateway_base.is_some() =>
                {
                    return Err(acp_route::unavailable());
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
        folder_access.verify()?;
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
        let prompt = Arc::new(PromptSlot::default());
        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        // Assign inside the lock is fine: a microsecond-level kernel call, no
        // waiting on the child (「锁内不等子进程」红线针对的是 git/管道那种
        // 秒级阻塞)。失败（沙箱收编）= None，stop()/EOF 退回旧行为。
        #[cfg(target_os = "windows")]
        let job = crate::process_util::KillJobGuard::create(&child, &session_id);
        let exit = Arc::new(ProcessExit::default());
        let stdin_tx = {
            let fail_exit = Arc::clone(&exit);
            let fail_agent = agent_id.clone();
            // A failed write happens after its caller already got `Ok`, so the
            // only way it reaches anyone is from in here.
            let fail_app = app.clone();
            let fail_session = session_id.clone();
            let fail_pending: Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>> =
                Arc::clone(&pending);
            let fail_prompt = Arc::clone(&prompt);
            spawn_stdin_writer(stdin, session_id.clone(), move |error| {
                if let Ok(mut waiters) = fail_pending.lock() {
                    for (_, sender) in waiters.drain() {
                        let _ = sender.send(Err(format!("ACP agent stdin closed: {error}")));
                    }
                }
                // Pending RPCs must always wake up, even on intentional teardown.
                // stop() owns cancellation. A pipe broken by child.kill() does
                // not mean that a user's message failed to reach the Agent.
                if !fail_exit.claim(true) {
                    return;
                }
                let prompt_lost = fail_prompt.close();
                if prompt_lost {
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
                        "message": format!("Agent stopped reading input ({error})."),
                        "agentId": fail_agent,
                        "promptLost": prompt_lost,
                        "reason": "stdin-closed"
                    }),
                );
            })
        };
        let observe = crate::subagent_observe::acp_counters(&session_id);
        let process = Arc::new(AcpProcess {
            ready: AtomicBool::new(false),
            stdin_tx: Mutex::new(stdin_tx),
            child: Mutex::new(child),
            next_id: AtomicU64::new(1),
            pending: Arc::clone(&pending),
            agent_session_id: Mutex::new(None),
            exit,
            quiet_ids: Arc::new(Mutex::new(HashSet::new())),
            config_option_unsupported: AtomicBool::new(false),
            prompt,
            space_context,
            folder_access,
            injected_memory: Mutex::new(None),
            local_file_upload: AtomicBool::new(false),
            codex_bridge_routed: AtomicBool::new(false),
            codex_providers_available: AtomicBool::new(false),
            codex_builtin_model: Mutex::new(None),
            agent_id: agent_id.clone(),
            started_with: persisted_bridge.clone(),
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

        if let Some(notice) = grok_trust_notice(&command, &args) {
            emit_acp_event(
                &app,
                AcpEvent {
                    session_id: session_id.clone(),
                    kind: "notification".to_string(),
                    method: Some("session/update".to_string()),
                    data: json!({ "update": notice }),
                    seq: 0,
                },
            );
        }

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
            if let Some(selection) = persisted_bridge.clone() {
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
                    Some(agent) => crate::context_inventory::mcp_payload_for_space(
                        if process.space_context.space.is_some() { &process.space_context.root }
                        else { std::path::Path::new(&cwd) },
                        agent,
                        supports_http,
                        supports_sse,
                        crate::agent_registry::accepts_stdio_mcp(agent_id.as_deref()),
                        process.space_context.space.as_ref(),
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
        let extra_roots = &process.folder_access.roots;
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
        // An adapter can echo the submitted credentials in its rejection. Keep
        // the intermediate error out of the transcript and report the outcome.
        let mut omitted_mcp_servers = Vec::new();
        let open = if mcp_servers.is_empty() { request } else { request_quiet };
        let check_access = || {
            process.folder_access.verify().map_err(|error| {
                let _ = self.stop(&session_id);
                error
            })
        };
        check_access()?;
        let new_session = match open(
            &process,
            "session/new",
            session_new_params(&cwd, &mcp_servers, extra_roots, send_extra),
        ) {
            Ok(value) => value,
            Err(error) if !mcp_servers.is_empty() && session_params_rejected(&error) => {
                crate::debug_log::append(
                    "context",
                    "warn",
                    &session_id,
                    "session/new rejected params with injected mcpServers; retrying without them",
                    None,
                );
                check_access()?;
                match request(
                    &process,
                    "session/new",
                    session_new_params(&cwd, &[], extra_roots, send_extra),
                ) {
                    Ok(value) => {
                        omitted_mcp_servers = mcp_display_names(&mcp_servers);
                        value
                    }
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
        let Some(agent_session_id) = new_session.get("sessionId").and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty()).map(str::to_owned) else {
            let _ = self.stop(&session_id);
            return Err("ACP session/new response did not contain sessionId".to_string());
        };
        if process.exit.intentional() {
            return Err("ACP session was stopped during initialization".to_string());
        }
        *process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())? =
            Some(agent_session_id.clone());

        let mut caps = parse_session_capabilities(&new_session);
        caps.omitted_mcp_servers = omitted_mcp_servers;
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
        if crate::chief::staff_commands::profile_for_session(&session_id).is_some() {
            if let Err(error) = crate::chief::runner::enforce_read_only(&app, &session_id) {
                let _ = self.stop(&session_id);
                return Err(crate::ts!(
                    "员工会话必须使用只读或计划模式。当前 Agent 无法启用该模式：{error}",
                    "Staff sessions require read-only or plan mode. The current agent could not enable it: {error}"
                ));
            }
            if let Some(applied) = self.get_capabilities(&session_id) {
                caps = applied;
            }
        }
        if process.exit.intentional() || process.exit.announced.load(Ordering::Acquire) {
            let _ = self.stop(&session_id);
            return Err("ACP session ended during initialization".to_string());
        }
        check_access()?;
        process.ready.store(true, Ordering::Release);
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

    /// Close idle processes which still hold an old directory list. A
    /// pending approval or an active turn is never interrupted here.
    pub(crate) fn release_revoked_folders(&self, project: &str) -> usize {
        let stale = || {
            self.sessions.lock().unwrap_or_else(|p| p.into_inner()).iter()
                .filter(|(_, p)| p.space_context.project.as_deref() == Some(project) && p.folder_access.revoked())
                .map(|(id, p)| (id.clone(), Arc::clone(p))).collect::<Vec<_>>()
        };
        for (id, process) in stale() {
            let gate = self.launch_gate(&id);
            let Ok(_guard) = gate.try_lock() else { continue };
            if self.process(&id).is_ok_and(|p| Arc::ptr_eq(&p, &process)) {
                let _ = self.stop_if_idle(&id);
            }
        }
        stale().len()
    }

    /// On a true cold start there cannot be any running -> waiting repairs.
    /// If a live process has no project binding, keep the full scan as a fallback.
    pub(crate) fn live_projects_for_settle(&self) -> Option<HashSet<String>> {
        let sessions = self.sessions.lock().ok()?;
        sessions.values().map(|p| p.space_context.project.clone()).collect()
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
        Some(process.prompt.running())
    }

    pub fn agent_session_id(&self, session_id: &str) -> Option<String> {
        let sessions = self.sessions.lock().ok()?;
        let process = sessions.get(session_id)?;
        if !process.ready.load(Ordering::Acquire) { return None; }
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
        if !process.ready.load(Ordering::Acquire) { return None; }
        // A running turn keeps its connection. As soon as it settles, the
        // normal lazy reconnect must obtain a fresh set of folder permissions.
        if process.folder_access.revoked() && !process.prompt.running() { return None; }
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

    pub(crate) fn memory_summary(&self, session_id: &str) -> Option<Value> {
        self.process(session_id).ok()?.injected_memory.lock().ok()?.clone()
    }

    pub fn get_capabilities(&self, session_id: &str) -> Option<CapabilitySnapshot> {
        self.capabilities
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
    }

    fn codex_engine_selection(
        &self,
        session_id: &str,
    ) -> Result<Option<crate::model_bridge::BridgeSelection>, String> {
        let agent = self
            .session_agents
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
            .unwrap_or_default();
        if crate::model_bridge::classify_agent(&agent) != crate::model_bridge::BridgeAgent::Codex {
            return Ok(None);
        }
        Ok(crate::model_bridge::binding_for(session_id)?
            .filter(|s| s.entry_id == crate::engine::ENGINE_ENTRY_ID))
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
        let Some(selection) = self.codex_engine_selection(session_id)? else {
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
            let bridged_codex = self.codex_engine_selection(session_id)?.is_some();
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
                if let Some(models) = last_result.get("models") {
                    refreshed_session["models"] = models.clone();
                }
                let prev = self.get_capabilities(session_id);
                let next_caps = refreshed_capabilities(&refreshed_session, prev.as_ref());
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
                    apply_local_config_change(caps, update.target, &id, &update.value);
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
            if update.target == ConfigTarget::Effort && self.codex_engine_selection(session_id)?.is_some()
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
        let Ok(binding) = self.codex_engine_selection(session_id) else { return };
        if binding.is_some() {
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
    /// and sent as an ACP `ContentBlock::Image` before the text block. If any
    /// listed attachment is unavailable, no part of the message is enqueued.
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
            .map(|p| p.prompt.primed())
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
        if !process.ready.load(Ordering::Acquire) {
            return Err("ACP session is not initialized".to_string());
        }
        // Fail closed before anything else: a codex session bound to an engine
        // model must never reach the agent on its native provider.
        acp_route::check_before_send(
            session_id,
            process.agent_id.as_deref().unwrap_or(""),
            process.started_with.as_ref(),
            self.get_capabilities(session_id).as_ref().and_then(|caps| caps.current_model.as_deref()),
        )?;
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
        process.prompt.ready()?;

        let caps = self.get_capabilities(session_id);
        let images_ok = caps.as_ref().map(|c| c.prompt_image).unwrap_or(false);
        let local_file_upload = process.local_file_upload.load(Ordering::Relaxed);

        let mut prompt_blocks = prepare_images(&image_paths, images_ok)?;
        let image_count = prompt_blocks.len();
        if !text.is_empty() {
            prompt_blocks.push(json!({ "type": "text", "text": text }));
        }
        if prompt_blocks.is_empty() && !(local_file_upload && !file_paths.is_empty()) {
            return Err("Empty prompt (no text and no images)".into());
        }

        // A missing attachment must never produce a memory-only turn. Slash
        // commands (e.g. Grok /always-approve) need the first byte unchanged.
        let regular = !text.trim_start().starts_with('/');
        process.space_context.verify()?;
        let mut context = if regular && !process.prompt.primed() {
            let mut card = crate::memory::compose_card(&process.space_context, &text);
            if let Some(mut header) = process.space_context.instructions(process.agent_id.as_deref().unwrap_or(""))? {
                if let Some(text) = card.text.take() { header.push_str(&text); }
                card.text = Some(header);
            }
            card
        } else {
            Default::default()
        };
        let id = process.next_id.fetch_add(1, Ordering::Relaxed);
        let mut prompt_params = json!({
            "sessionId": agent_session_id,
            "prompt": prompt_blocks,
        });
        if local_file_upload && !file_paths.is_empty() {
            prompt_params["_meta"] = json!({ "marionette.attachments": file_paths });
        }
        // Prepare any large payload before taking the slot. The callback
        // only queues the UI boundary and the message to the stdin writer.
        let mut message = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/prompt",
            "params": prompt_params
        });
        let first = process.prompt.submit(id, regular, |first| {
            process.folder_access.verify()?;
            if first {
                if let Some(card) = context.text.take() {
                    if let Some(blocks) = message["params"]["prompt"].as_array_mut() {
                        blocks.insert(0, json!({ "type": "text", "text": card }));
                    }
                }
            }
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
            let result = write_message(&process, message);
            if host {
                if let Err(err) = &result {
                    emit_turn_complete_for_session(
                        session_id,
                        "error",
                        "error",
                        json!({ "source": "host", "message": err }),
                    );
                }
            }
            result
        })?;
        if first {
            let mut info = process.injected_memory.lock().unwrap_or_else(|p| p.into_inner());
            *info = Some(json!({
                "eligible": context.eligible,
                "included": context.included,
                "tokens": context.tokens,
                "unreadable": context.unreadable,
            }));
        }
        if first && context.eligible > 0 {
            crate::debug_log::append(
                "acp", "info", session_id, "first prompt memory",
                Some(&format!("included={}/{} estimatedTokens={}",
                    context.included, context.eligible, context.tokens)),
            );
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
            .handle("terminal/create", &params, owner, None, || true)
            .map_err(|err| err.message().to_string())?;
        value
            .get("terminalId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| "terminal/create returned no terminalId".to_string())
    }

    /// Snapshot of one terminal created by [`AcpService::create_user_terminal`].
    /// Used by the project-action run command to poll exit status and output.
    pub fn user_terminal_snapshot(&self, owner: &str, terminal_id: &str) -> Result<Value, String> {
        self.terminals
            .handle(
                "terminal/output",
                &json!({ "terminalId": terminal_id }),
                owner,
                None,
                || true,
            )
            .map_err(|err| err.message().to_string())
    }

    /// 后台任务面板：terminal 宿主快照（create 过的全部条目，含已结束未清理的）。
    pub fn list_terminals(&self) -> Result<Vec<serde_json::Value>, String> {
        self.terminals.list_running()
    }

    pub fn terminal_outputs(&self) -> Result<Vec<serde_json::Value>, String> {
        self.terminals.output_snapshots()
    }

    /// 后台任务面板：按 UI 侧 terminalId 终止（保留条目与退出码，等同 terminal/kill）。
    pub fn kill_terminal(
        &self,
        terminal_id: &str,
        session_id: &str,
    ) -> Result<(), crate::terminal_runtime::TerminalError> {
        self.terminals.handle(
            "terminal/kill",
            &json!({ "terminalId": terminal_id }),
            session_id,
            None,
            || true,
        ).map(|_| ())
    }

    pub fn cancel(&self, session_id: &str) -> Result<(), String> {
        self.cancel_with_status(session_id).map(|_| ())
    }

    pub fn cancel_with_status(&self, session_id: &str) -> Result<bool, String> {
        let process = self.process(session_id)?;
        let agent_session_id = process
            .agent_session_id
            .lock()
            .map_err(|_| "ACP session id lock poisoned".to_string())?
            .clone()
            .ok_or_else(|| "ACP session is not initialized".to_string())?;
        process.prompt.cancel(|id| {
            notify(
                &process,
                "session/cancel",
                json!({ "sessionId": agent_session_id }),
            )?;
            if let Some(id) = id {
                // Queue this before the reader can publish a fast cancel ack.
                emit_turn_complete_for_session(
                    session_id,
                    "response",
                    "cancelled",
                    json!({ "source": "session/cancel", "promptId": id }),
                );
            }
            Ok(())
        })
    }

    pub fn stop(&self, session_id: &str) -> Result<(), String> {
        self.stop_inner(session_id, false)
    }

    /// Removing a folder or maintaining an agent must never cancel a live prompt.
    pub fn stop_if_idle(&self, session_id: &str) -> Result<(), String> {
        self.stop_inner(session_id, true)
    }

    fn stop_inner(&self, session_id: &str, idle_only: bool) -> Result<(), String> {
        // Unpark exit_plan_mode / questions / permissions BEFORE killing the
        // process so keep_planning can still flush on stdin (Codeg: disconnect
        // mid-approval must not look like approve).
        let process = {
            let mut sessions = self.sessions.lock()
                .map_err(|_| "ACP session lock poisoned".to_string())?;
            if idle_only {
                let Some(process) = sessions.get(session_id) else { return Ok(()) };
                if !process.prompt.close_if_idle() {
                    return Err("project_session_busy".to_string());
                }
            }
            let process = sessions.remove(session_id);
            if let Some(p) = &process {
                p.exit.stop();
            }
            process
        };
        self.drop_pending_for_session(session_id);
        let _ = self
            .capabilities
            .lock()
            .map(|mut map| map.remove(session_id));
        let _ = self
            .session_agents
            .lock()
            .map(|mut map| map.remove(session_id));
        // Local Agent ids can repeat across independent conversations.
        // Close only this conversation's commands, before its Agent exits.
        self.terminals.clear_session(session_id);
        if let Some(process) = process {
            // End any open turn before kill so listeners do not wait forever.
            if process.prompt.close() {
                emit_turn_complete_for_session(
                    session_id,
                    "response",
                    "cancelled",
                    json!({ "source": "process/stop" }),
                );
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
            .map(|p| p.prompt.ready().is_ok())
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

/// Look at the RPC code, not arbitrary text in error.data. Some adapters
/// supply only a message and older adapters report -32603 for schema errors.
fn session_params_rejected(error: &str) -> bool {
    let Ok(reply) = serde_json::from_str::<Value>(error) else { return false };
    match reply.get("code").and_then(Value::as_i64) {
        Some(-32602) => true,
        None | Some(-32603) => reply.get("message")
            .and_then(Value::as_str)
            .or_else(|| reply.as_str())
            .is_some_and(|s| s.trim_start().to_ascii_lowercase().starts_with("invalid params")),
        _ => false,
    }
}

fn mcp_display_names(servers: &[Value]) -> Vec<String> {
    servers.iter().enumerate().map(|(i, server)| {
        server.get("name").and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.contains("://") && !s.contains(char::is_control))
            .map(|s| s.chars().take(96).collect::<String>())
            .unwrap_or_else(|| format!("MCP #{}", i + 1))
    }).collect()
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

fn prepare_images(paths: &[String], supported: bool) -> Result<Vec<Value>, String> {
    if !supported && !paths.is_empty() {
        return Err(crate::ts!(
            "当前 Agent 无法接收图片。请更换 Agent 或移除图片后再发送。",
            "This agent cannot accept images. Switch agents or remove the images before sending."
        ));
    }
    // Image ordinals in the prompt and annotations must keep matching their
    // blocks. Never send a prompt with only part of its image list.
    paths.iter().enumerate().map(|(i, path)| load_image_content_block(path, i + 1)).collect()
}

fn load_image_content_block(path: &str, number: usize) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::io::Read;
    let unreadable = || crate::ts!(
        "无法读取图片 #{number}，请重新添加或移除后再发送。",
        "Cannot read image #{number}. Reattach or remove it before sending."
    );
    let too_large = || crate::ts!(
        "图片 #{number} 超过 12 MB，请缩小或移除后再发送。",
        "Image #{number} exceeds 12 MB. Resize or remove it before sending."
    );
    const MAX_BYTES: u64 = 12 * 1024 * 1024;
    if !std::path::Path::new(path).is_file() { return Err(unreadable()); }
    let file = std::fs::File::open(path).map_err(|_| unreadable())?;
    let meta = file.metadata().map_err(|_| unreadable())?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(unreadable());
    }
    if meta.len() > MAX_BYTES { return Err(too_large()); }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| unreadable())?;
    if bytes.len() as u64 > MAX_BYTES { return Err(too_large()); }
    if bytes.len() as u64 != meta.len() { return Err(unreadable()); }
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

fn grok_trust_notice(command: &str, args: &[String]) -> Option<Value> {
    if !command_looks_like_grok(command) || args.iter().any(|arg| arg == "--trust") {
        return None;
    }
    Some(json!({
        "sessionUpdate": "notice",
        "severity": "info",
        "title": crate::ts!("Grok 项目目录信任", "Grok project folder trust"),
        "description": crate::ts!(
            "本次启动没有自动信任项目目录。项目 MCP 可能需要目录信任；如需启用，请在 Grok 中自行决定是否信任该目录。",
            "This launch does not automatically trust the project folder. Project MCP may require folder trust; if needed, choose whether to trust it in Grok."
        ),
    }))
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
                let reply = process.prompt.finish(id);
                if reply == PromptReply::Turn {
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
                } else if reply == PromptReply::CancelAck {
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
                    } else if reply == PromptReply::Other {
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
                // The next card may already be visible while its prompt waits
                // for the old ack. Drop cancelled content before journaling it.
                // Configuration, usage and final tool statuses still pass.
                if matches!(kind, "agent_message_chunk" | "agent_thought_chunk" | "agent_message" | "agent_thought")
                    && process.prompt.suppress_output()
                {
                    continue;
                }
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
    if process.prompt.close() {
        let reason = if process.exit.intentional() {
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
    // stop() already retires these session-wide resources. A late EOF
    // from that process must not clear the replacement Agent's waiters.
    if !process.exit.intentional() {
        drop_ui_pending_for_session(
            &session_id,
            &plan_approvals,
            &questions,
            &permissions,
            &elicitations,
        );
        crate::plugin_host::release_session(&session_id);
    }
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
    if !process.exit.claim(false) {
        return;
    }
    if process.exit.intentional() {
        emit_event(
            &app,
            &session_id,
            "system",
            Some("process/stopped"),
            json!({
                "message": "Agent process stopped by Marionette.",
                "agentId": process.agent_id,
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
            "agentId": process.agent_id,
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
                match terminals.handle(&method, &params, &marionette_session, agent_sid.as_deref(), || {
                    !process.exit.intentional() && !process.exit.announced.load(Ordering::Acquire)
                }) {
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
#[path = "acp_tests.rs"]
mod tests;
