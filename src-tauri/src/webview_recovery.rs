//! WebView2 自愈：渲染进程死/卡住、或 GPU 进程不再出帧时，只重启坏掉的那一环，
//! 不重启 Rust 进程（agent 会话继续跑）。
//!
//! 两种事故形态，两套信号、两套手段——**别混用**（2026-12-06 实锤：用错的那套救不回来）：
//!
//! A. **JS 死了**（2026-12-05：系统提交内存被泄漏的 headless Edge 耗尽，主窗 renderer
//!    阻塞、0% CPU、画面定格，`ui alive` 心跳停更）。手段：重载网页 → 杀渲染进程。
//! B. **JS 活着但不出帧**（2026-12-06：GPU 进程一侧的合成/上屏停摆。心跳准点、ACP 照常
//!    收发，转录照常落盘，但合成帧一个像素都不变；挪窗口/改尺寸/最小化还原/**重载网页**/
//!    **换渲染进程**全部无效——重载后新页面照常跑，屏幕上还是旧渲染进程那张旧画面）。
//!    手段：**只重启 GPU 进程**（页面状态原样保留）。前端在重载/换渲染进程上白白丢掉
//!    的草稿与滚动位置，这次一点没少。
//!
//! 触发线：
//! 1. `ProcessFailed` 事件（所有 tauri webview，经插件 `on_webview_ready` 挂）：
//!    render-process-exited / unresponsive → Reload；其余只记日志。
//! 2. UI 心跳看门狗（只看主窗）：前端每 60s 的 `ui-heartbeat` 经 `append_debug_log`
//!    走到 [`note_heartbeat`]；窗口「真的该有心跳」却静默超过 [`STALE_AFTER`] → 形态 A 阶梯：
//!    Reload → [`FOLLOWUP_AFTER`] 内心跳仍不回 → 终止主窗环境的 renderer → 再等
//!    [`GIVE_UP_AFTER`] 才 GiveUp。
//! 3. 帧活性看门狗：前端每 20s 发一次 rAF ping（[`crate::commands::report_ui_frames`]），
//!    10s 没回来就上报「帧停摆」→ [`note_frames`]。任何一次上报都是「JS 此刻在跑」的
//!    证据，所以它同时喂心跳；`alive=false` 只置停摆标志，**在闸门全开之后还要有新的
//!    上报**并再持续 [`FRAME_STALL_KILL_AFTER`] 才算确认 → 形态 B：重启 GPU 进程
//!    （[`GPU_KILL_BACKOFF`] 退避、同一轮最多 [`FRAME_GPU_KILL_MAX`] 次，用尽即停手直到
//!    下一帧回来）。形态 B **不重载**：重载救不了它，只会丢界面状态。
//!
//! 帧停摆的闸门（rAF 停下来是正常行为的场合，一律不判故障）：
//! - 窗口合资格（可见、未最小化、未 MINIMIZE_SUSPENDED、controller 可见）——同心跳；
//! - **人不在就不判**：超过 [`FRAME_USER_PRESENT_IDLE`] 没有键鼠输入，屏幕多半已熄。
//!   熄屏期间 rAF 本来就停（而页面的 `visibilityState` 仍是 visible，指不上）；
//! - **输入桌面不是本进程的桌面就不判**：锁屏的安全桌面打不开，屏保是另一张桌面；
//! - **窗口被完全盖住就不判**：`WindowFromPoint` 按 8×6 网格采样，没有一点落回本窗就
//!   不判（Chromium 对被完全遮挡的窗口可以合法停帧）。
//!
//! 红线：
//! - 看门狗线程只睡觉 + `run_on_main_thread`，窗口/webview 的读取与 Reload/kill
//!   全在主线程；状态锁内零 IO、零等待（日志在锁外写）。
//! - 「该有心跳」= 窗口可见 ∧ 未最小化 ∧ 未 MINIMIZE_SUSPENDED ∧ WebView2
//!   controller `IsVisible`。隐藏到托盘 / 最小化 / TrySuspend 期间 JS 被冻结，
//!   心跳停是正常的，**绝不能因此重载或 kill**。重新具备资格后从
//!   `eligible_since` 重新计时（还原后立刻重载 = 事故反例）。系统睡眠醒来
//!   （tick 间隔异常大）同样重置资格起点。
//! - **不要用 `DwmGetCompositionTimingInfo` / `CallNtPowerInformation(SystemExecutionState)`
//!   判断「屏幕亮没亮」**：2026-12-06 在屏幕明显亮着时前者回 `DWM_E_COMPOSITIONDISABLED`、
//!   后者 `ES_DISPLAY_REQUIRED` 位为 0。拿它们当闸门，看门狗永远不触发。
//! - 退避：心跳触发的重载 10 分钟内最多 1 次；kill 阶段也失败 → `GiveUp`，
//!   大声记日志并停手，直到下一次心跳到达才重新武装。ProcessFailed 触发的
//!   重载 10 分钟内最多 3 次（防崩溃循环）；**kill 引发的 ProcessFailed 重载
//!   不受这个上限与 stale 退避拦截，也不重复计数**（`kill_window_until`）。
//!   帧停摆的 GiveUp（`frames_gave_up`）只由「帧回来了」解除——普通心跳证明不了
//!   画面在动。
//! - kill 只枚举**主窗环境**（`PlatformWebview::environment()`）：浏览器面板的
//!   child webview 用 `WebContext::new(browser-profiles/default)`（surface.rs），
//!   user data folder 不同 = 另一个 WebView2 环境/进程组，GetProcessInfos 看不到、
//!   杀不到。撕出的 memo/doc 小窗与主窗同环境（同 data dir），renderer 很可能
//!   共用、GPU 进程一定共用——它们也会收到 ProcessFailed 并重载 / 闪一下，可接受。
//! - 判定逻辑是纯函数（[`decide`] / [`failure_reload_allowed`]），测试不碰
//!   真实 `~/.marionette`（debug_log 在 cfg(test) 下拒绝写真实文件）。
//!
//! 日志（dev.log 已有 `[level] [window]` 前缀，摘要里不再带；可 grep 的串）：
//! `renderer <kind>: reloading`、`ui heartbeat stale`、`terminated renderer pids`、
//! `terminating GPU process pids`、`did NOT restore`、`heartbeat resumed after reload`、
//! `frames resumed`。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 看门狗 tick 间隔。
pub const TICK: Duration = Duration::from_secs(15);
/// 窗口具备资格后，超过它仍无心跳（前端间隔 60s → 超过 3 个间隔）才算死。
pub const STALE_AFTER: Duration = Duration::from_secs(200);
/// Reload 之后多久心跳仍未回来 → 升级到 kill renderer。前端首个心跳在页面
/// 挂载后 60s 才发（setInterval，无立即触发），所以必须 > 60s；取 90s =
/// 一个心跳间隔 + 30s 冷载入余量。
pub const FOLLOWUP_AFTER: Duration = Duration::from_secs(90);
/// kill（及其引发的重载）之后多久心跳仍未回来 → GiveUp。renderer 在内存紧张
/// 时重建更慢，给 120s。
pub const GIVE_UP_AFTER: Duration = Duration::from_secs(120);
/// kill 之后这段时间内到达的 ProcessFailed 视为 kill 引发的，直接放行重载。
const KILL_WINDOW: Duration = Duration::from_secs(20);
/// 心跳触发重载的最小间隔。
pub const RELOAD_BACKOFF: Duration = Duration::from_secs(600);
/// ProcessFailed 重载的计数窗口与上限。
pub const FAILURE_WINDOW: Duration = Duration::from_secs(600);
pub const FAILURE_MAX_IN_WINDOW: usize = 3;
/// 两次 tick 间隔超过它视为系统睡眠/主线程长停，重置资格起点。
const SLEEP_GAP: Duration = Duration::from_secs(60);
/// 帧停摆的闸门全开、并且之后收到过新的停摆上报，再持续这么久才确认是故障。
/// 健康的页面最迟一个 ping 周期（20s）就会报「帧回来了」，留了一倍余量。
pub const FRAME_STALL_KILL_AFTER: Duration = Duration::from_secs(40);
/// 超过这么久没有键鼠输入 = 人不在（屏幕多半已熄，rAF 停是正常的）。
pub const FRAME_USER_PRESENT_IDLE: Duration = Duration::from_secs(120);
/// 两次 GPU 重启的最小间隔。
pub const GPU_KILL_BACKOFF: Duration = Duration::from_secs(600);
/// 同一轮停摆里最多重启几次 GPU；用尽就停手，直到下一帧回来。
pub const FRAME_GPU_KILL_MAX: u32 = 3;

/// 看门狗只盯主窗；其它窗口（撕出的小窗）只挂 ProcessFailed。
pub const WATCHED_LABEL: &str = "main";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Wait,
    Reload(&'static str),
    /// Reload 后心跳仍没回来：终止主窗环境的 renderer 进程。
    KillRenderers,
    /// JS 活着但网页不出帧：终止主窗环境的 GPU 进程（WebView2 随即重启它）。
    KillGpu,
    /// 心跳没救回来：记日志并停手，直到下一次心跳。
    GiveUp,
    /// GPU 重启用尽了帧也没回来：停手，直到下一帧。
    FramesGiveUp,
}

/// 升级阶段（心跳路径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Stage {
    #[default]
    Idle,
    /// 已 Reload，等心跳。
    Reloaded,
    /// 已 kill renderer（及其引发的重载），等心跳。
    Killed,
}

/// 纯输入：把时钟换算成时长，便于表驱动测试。
#[derive(Debug, Clone)]
pub struct Snapshot {
    /// 窗口此刻是否「应该有心跳」。
    pub eligible: bool,
    /// 距 max(最后心跳, 资格起点) 的时长；每次 Reload/kill 都会把锚点重置。
    pub quiet_for: Duration,
    /// 距上次重载的时长（None = 本进程没重载过）。
    pub since_last_reload: Option<Duration>,
    pub stage: Stage,
    pub gave_up: bool,
    /// 帧停摆在「应该出帧」的闸门全开、且之后有新上报的状态下已持续多久；
    /// None = 没停摆，或还没有新上报。
    pub frames_stalled_for: Option<Duration>,
    pub since_last_gpu_kill: Option<Duration>,
    pub gpu_kills: u32,
    pub frames_gave_up: bool,
}

pub fn decide(s: &Snapshot) -> Decision {
    if !s.eligible || s.gave_up {
        return Decision::Wait;
    }
    match s.stage {
        Stage::Idle => {
            if s.quiet_for >= STALE_AFTER {
                // 形态 A：JS 死了。帧停摆只是它的下游症状，先按心跳阶梯走。
                return match s.since_last_reload {
                    Some(since) if since < RELOAD_BACKOFF => Decision::Wait,
                    _ => Decision::Reload("ui heartbeat stale"),
                };
            }
            if s.frames_gave_up {
                return Decision::Wait;
            }
            // 形态 B：JS 活着（上报本身就是心跳）但网页不出帧。
            if s.frames_stalled_for.is_some_and(|stalled| stalled >= FRAME_STALL_KILL_AFTER) {
                if s.gpu_kills >= FRAME_GPU_KILL_MAX {
                    return Decision::FramesGiveUp;
                }
                if s
                    .since_last_gpu_kill
                    .map_or(true, |since| since >= GPU_KILL_BACKOFF)
                {
                    return Decision::KillGpu;
                }
            }
            Decision::Wait
        }
        Stage::Reloaded => {
            if s.quiet_for >= FOLLOWUP_AFTER {
                Decision::KillRenderers
            } else {
                Decision::Wait
            }
        }
        Stage::Killed => {
            if s.quiet_for >= GIVE_UP_AFTER {
                Decision::GiveUp
            } else {
                Decision::Wait
            }
        }
    }
}

/// ProcessFailed 重载是否放行：kill 引发的无条件放行（不计数），否则窗口期内
/// 次数 < 上限。
pub fn failure_reload_allowed(reloads_in_window: usize, kill_induced: bool) -> bool {
    kill_induced || reloads_in_window < FAILURE_MAX_IN_WINDOW
}

/// 只有这两类需要重载（renderer 退出 / 无响应）；浏览器进程退出 WebView2
/// 自己已不可用，重载无意义，只记日志。
pub fn kind_needs_reload(kind: i32) -> bool {
    // COREWEBVIEW2_PROCESS_FAILED_KIND: 1 = RENDER_PROCESS_EXITED,
    // 2 = RENDER_PROCESS_UNRESPONSIVE
    kind == 1 || kind == 2
}

pub fn kind_name(kind: i32) -> &'static str {
    match kind {
        0 => "browser-process-exited",
        1 => "render-process-exited",
        2 => "render-process-unresponsive",
        3 => "frame-render-process-exited",
        4 => "utility-process-exited",
        5 => "sandbox-helper-process-exited",
        6 => "gpu-process-exited",
        7 => "ppapi-plugin-process-exited",
        8 => "ppapi-broker-process-exited",
        _ => "unknown-process-exited",
    }
}

// ---------------------------------------------------------------------------
// 状态
// ---------------------------------------------------------------------------

#[derive(Default)]
struct WinState {
    last_heartbeat: Option<Instant>,
    eligible_since: Option<Instant>,
    last_tick: Option<Instant>,
    /// 近期失败/stale 重载时刻（kill 引发的不记）。
    reloads: Vec<Instant>,
    last_reload: Option<Instant>,
    stage: Stage,
    kill_window_until: Option<Instant>,
    gave_up: bool,
    // ── 帧活性 ──
    /// 最近一次帧上报说「停摆」。
    frame_stalled: bool,
    /// 最近一次帧上报的时刻；闸门重开之后的上报才算新证据。
    last_frame_report: Option<Instant>,
    /// 帧停摆的闸门从何时起全开。
    frames_eligible_since: Option<Instant>,
    /// 这一轮停摆从哪次上报开始算：闸门打开（或上一次 GPU 重启）之后的第一次
    /// 停摆上报。页面刚从最小化/熄屏回来时头几秒出不了帧是正常的，给页面留出
    /// 一个 ping 周期去报「帧回来了」。
    frames_stall_anchor: Option<Instant>,
    last_gpu_kill: Option<Instant>,
    gpu_kills: u32,
    frames_gave_up: bool,
}

static STATES: Mutex<Option<HashMap<String, WinState>>> = Mutex::new(None);

fn with_state<T>(label: &str, f: impl FnOnce(&mut WinState) -> T) -> T {
    let mut guard = match STATES.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    let map = guard.get_or_insert_with(HashMap::new);
    f(map.entry(label.to_string()).or_default())
}

/// 「JS 此刻在跑」的记账：刷新心跳锚点、解除心跳阶梯与 GiveUp。
/// 返回 (这次是一次「升级后恢复」, 之前是否处于 GiveUp)。
fn note_js_alive(s: &mut WinState, now: Instant) -> (bool, bool) {
    let recovered = s.stage != Stage::Idle;
    let re_armed = s.gave_up;
    s.last_heartbeat = Some(now);
    if recovered {
        s.stage = Stage::Idle;
        s.kill_window_until = None;
    }
    s.gave_up = false;
    (recovered, re_armed)
}

/// 前端 `ui-heartbeat` 抵达（`append_debug_log` 命令里调用）。返回 true 表示
/// 这是一次「升级后恢复」。
pub fn note_heartbeat(label: &str) -> bool {
    note_heartbeat_at(label, Instant::now())
}

fn note_heartbeat_at(label: &str, now: Instant) -> bool {
    let (recovered, re_armed) = with_state(label, |s| note_js_alive(s, now));
    if recovered || re_armed {
        crate::debug_log::append(
            "window",
            "info",
            "",
            &format!("webview `{label}` heartbeat resumed after reload"),
            None,
        );
    }
    recovered
}

/// 前端帧探测结果抵达（`report_ui_frames` 命令）。任何一次上报都是 JS 活着的
/// 证据，所以与心跳同记；`alive=false` 只置停摆标志——是否动 GPU 由看门狗在
/// 闸门全开之后自己计时决定。
pub fn note_frames(label: &str, alive: bool) {
    note_frames_at(label, alive, Instant::now());
}

fn note_frames_at(label: &str, alive: bool, now: Instant) {
    let (js_recovered, re_armed, frames_recovered) = with_state(label, |s| {
        let (js_recovered, re_armed) = note_js_alive(s, now);
        s.frame_stalled = !alive;
        s.last_frame_report = Some(now);
        let frames_recovered = alive && s.gpu_kills > 0;
        if alive {
            s.frames_gave_up = false;
            s.gpu_kills = 0;
            s.frames_stall_anchor = None;
        }
        (js_recovered, re_armed, frames_recovered)
    });
    if frames_recovered {
        crate::debug_log::append(
            "window",
            "info",
            "",
            &format!(
                "webview `{label}` frames resumed (rAF ping answered again after a GPU restart)"
            ),
            None,
        );
    } else if js_recovered || re_armed {
        crate::debug_log::append(
            "window",
            "info",
            "",
            &format!("webview `{label}` heartbeat resumed after reload"),
            None,
        );
    }
}

/// 一次 tick 的状态推进。返回决策。`now` 注入便于测试。
fn step(label: &str, eligible: bool, frames_allowed: bool, now: Instant) -> Decision {
    with_state(label, |s| {
        let gap_wake = s
            .last_tick
            .map(|t| now.saturating_duration_since(t) > SLEEP_GAP)
            .unwrap_or(false);
        s.last_tick = Some(now);
        if !eligible {
            s.eligible_since = None;
            s.frames_eligible_since = None;
            return Decision::Wait;
        }
        if s.eligible_since.is_none() || gap_wake {
            s.eligible_since = Some(now);
        }
        let anchor = match (s.last_heartbeat, s.eligible_since) {
            (Some(h), Some(e)) => h.max(e),
            (Some(h), None) => h,
            (None, Some(e)) => e,
            (None, None) => now,
        };
        // 闸门关着就什么都不算、也不计时：熄屏/被盖住期间积下的停摆与上报，
        // 在闸门重新打开之后必须从头来过。
        let frames_stalled_for = if frames_allowed && !gap_wake {
            let since = *s.frames_eligible_since.get_or_insert(now);
            // 只认闸门打开之后到达的停摆上报；这一轮从第一次这样的上报起算。
            if s.frame_stalled && s.frames_stall_anchor.is_none() {
                if let Some(report) = s.last_frame_report {
                    if report >= since {
                        s.frames_stall_anchor = Some(report);
                    }
                }
            }
            s.frames_stall_anchor
                .map(|anchor| now.saturating_duration_since(anchor))
        } else {
            s.frames_eligible_since = None;
            s.frames_stall_anchor = None;
            None
        };
        s.reloads
            .retain(|t| now.saturating_duration_since(*t) < RELOAD_BACKOFF);
        let snapshot = Snapshot {
            eligible,
            quiet_for: now.saturating_duration_since(anchor),
            since_last_reload: s.last_reload.map(|t| now.saturating_duration_since(t)),
            stage: s.stage,
            gave_up: s.gave_up,
            frames_stalled_for,
            since_last_gpu_kill: s.last_gpu_kill.map(|t| now.saturating_duration_since(t)),
            gpu_kills: s.gpu_kills,
            frames_gave_up: s.frames_gave_up,
        };
        let decision = decide(&snapshot);
        match &decision {
            Decision::Reload(_) => record_reload(s, now),
            Decision::KillRenderers => {
                // 重置计时：给 kill → ProcessFailed → 重载 → 首个心跳一整段时间。
                s.stage = Stage::Killed;
                s.last_heartbeat = None;
                s.eligible_since = Some(now);
                s.kill_window_until = Some(now + KILL_WINDOW);
            }
            Decision::KillGpu => {
                s.last_gpu_kill = Some(now);
                s.gpu_kills += 1;
                // 重新计时：给「杀 → WebView2 重启 GPU → 下一帧」一整段时间，
                // 旧的停摆上报不再当成这一轮的证据。
                s.frames_eligible_since = Some(now);
                s.frames_stall_anchor = None;
            }
            Decision::GiveUp => s.gave_up = true,
            Decision::FramesGiveUp => s.frames_gave_up = true,
            Decision::Wait => {}
        }
        decision
    })
}

/// 重载记账：计时从重载起重新数（旧心跳与资格起点作废），并进入 Reloaded。
fn record_reload(s: &mut WinState, now: Instant) {
    s.reloads.push(now);
    s.last_reload = Some(now);
    s.last_heartbeat = None;
    s.eligible_since = Some(now);
    s.stage = Stage::Reloaded;
}

/// ProcessFailed 路径：返回是否放行重载（放行时已记账）。
fn failure_step(label: &str, now: Instant) -> bool {
    with_state(label, |s| {
        let kill_induced = s.kill_window_until.is_some_and(|until| now <= until);
        if kill_induced {
            // 不计入失败重载上限、不动 last_reload / stage（仍是 Killed），
            // 只重置锚点：GiveUp 从这次重载之后重新数。
            s.kill_window_until = None;
            s.last_heartbeat = None;
            s.eligible_since = Some(now);
            return true;
        }
        s.reloads
            .retain(|t| now.saturating_duration_since(*t) < FAILURE_WINDOW);
        if !failure_reload_allowed(s.reloads.len(), false) {
            return false;
        }
        record_reload(s, now);
        true
    })
}

// ---------------------------------------------------------------------------
// Windows 实现
// ---------------------------------------------------------------------------

static TICK_PENDING: AtomicBool = AtomicBool::new(false);

/// tauri 插件：给每个 tauri 创建的 webview（主窗 + 撕出小窗）挂 ProcessFailed。
/// 浏览器标签的 child webview 由 vendored wry 直接建，不经此处。
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("marionette-webview-recovery")
        .on_webview_ready(|webview| {
            #[cfg(target_os = "windows")]
            windows_impl::install_process_failed(&webview);
            #[cfg(not(target_os = "windows"))]
            let _ = webview;
        })
        .build()
}

/// 启动看门狗线程（setup 里调一次）。线程只睡觉 + 派发到主线程。
pub fn spawn_watchdog(app: tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        let spawned = std::thread::Builder::new()
            .name("webview-recovery".into())
            .spawn(move || loop {
                std::thread::sleep(TICK);
                // 主线程若卡住，别堆积 tick。
                if TICK_PENDING.swap(true, Ordering::AcqRel) {
                    continue;
                }
                let handle = app.clone();
                if app
                    .run_on_main_thread(move || {
                        windows_impl::tick(&handle);
                        TICK_PENDING.store(false, Ordering::Release);
                    })
                    .is_err()
                {
                    TICK_PENDING.store(false, Ordering::Release);
                }
            });
        if let Err(error) = spawned {
            crate::debug_log::append(
                "window",
                "warn",
                "",
                "webview recovery watchdog thread failed to start",
                Some(&error.to_string()),
            );
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::*;
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2Controller, ICoreWebView2Environment,
        ICoreWebView2Environment8, COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_KIND,
        COREWEBVIEW2_PROCESS_KIND_GPU, COREWEBVIEW2_PROCESS_KIND_RENDERER,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows::core::Interface;

    fn reload(webview: &ICoreWebView2) -> Result<(), String> {
        // SAFETY: main thread, live webview.
        unsafe { webview.Reload() }.map_err(|e| e.to_string())
    }

    /// 在主线程调用（`on_webview_ready` 里经 `with_webview` 排到主线程）。
    pub fn install_process_failed<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
        let label = webview.label().to_string();
        let log_label = label.clone();
        let result = webview.with_webview(move |platform| {
            let controller: ICoreWebView2Controller = platform.controller();
            // SAFETY: main thread; controller is live.
            let core = match unsafe { controller.CoreWebView2() } {
                Ok(core) => core,
                Err(error) => {
                    crate::debug_log::append(
                        "window",
                        "warn",
                        "",
                        &format!("ProcessFailed hook: no CoreWebView2 for `{label}`"),
                        Some(&error.to_string()),
                    );
                    return;
                }
            };
            let handler_label = label.clone();
            let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND(-1);
                if let Some(args) = args {
                    // SAFETY: args is valid for the callback.
                    let _ = unsafe { args.ProcessFailedKind(&mut kind) };
                }
                let kind = kind.0;
                let name = kind_name(kind);
                if !kind_needs_reload(kind) {
                    crate::debug_log::append(
                        "window",
                        "warn",
                        "",
                        &format!("webview `{handler_label}` process failed: {name} (no reload)"),
                        None,
                    );
                    return Ok(());
                }
                if !failure_step(&handler_label, Instant::now()) {
                    crate::debug_log::append(
                        "window",
                        "error",
                        "",
                        &format!(
                            "webview `{handler_label}` renderer {name}: reload suppressed (too many reloads in 10 min)"
                        ),
                        None,
                    );
                    return Ok(());
                }
                crate::debug_log::append(
                    "window",
                    "warn",
                    "",
                    &format!("renderer {name}: reloading `{handler_label}`"),
                    None,
                );
                if let Some(sender) = sender {
                    if let Err(error) = reload(&sender) {
                        crate::debug_log::append(
                            "window",
                            "error",
                            "",
                            &format!("webview `{handler_label}` reload failed"),
                            Some(&error),
                        );
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            // SAFETY: main thread; WebView2 owns the handler for the webview's life.
            if let Err(error) = unsafe { core.add_ProcessFailed(&handler, &mut token) } {
                crate::debug_log::append(
                    "window",
                    "warn",
                    "",
                    &format!("ProcessFailed hook not installed for `{label}`"),
                    Some(&error.to_string()),
                );
            }
        });
        if let Err(error) = result {
            crate::debug_log::append(
                "window",
                "warn",
                "",
                &format!("ProcessFailed hook: with_webview failed for `{log_label}`"),
                Some(&error.to_string()),
            );
        }
    }

    /// 终止**这个环境**里某一类进程，返回被杀的 pid。环境来自主窗的
    /// `PlatformWebview::environment()`——浏览器面板用另一个 user data folder，
    /// 是另一个环境，这里枚举不到。
    /// - renderer：被杀的 renderer 让 WebView2 触发
    ///   ProcessFailed(render-process-exited)，既有 handler 负责重载。
    /// - GPU：WebView2 自动重启它，随后触发 ProcessFailed(gpu-process-exited)
    ///   （handler 只记日志）。同环境的全部 webview 闪一下，页面状态不动。
    fn kill_process_kind(env: &ICoreWebView2Environment, want: COREWEBVIEW2_PROCESS_KIND) -> Vec<u32> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, TerminateProcess, PROCESS_TERMINATE,
        };
        let mut killed = Vec::new();
        let env8: ICoreWebView2Environment8 = match env.cast() {
            Ok(env8) => env8,
            Err(error) => {
                crate::debug_log::append(
                    "window",
                    "error",
                    "",
                    "process kill: environment lacks GetProcessInfos (WebView2 runtime too old?)",
                    Some(&error.to_string()),
                );
                return killed;
            }
        };
        // SAFETY: main thread; COM objects are live for this scope.
        unsafe {
            let infos = match env8.GetProcessInfos() {
                Ok(infos) => infos,
                Err(error) => {
                    crate::debug_log::append(
                        "window",
                        "error",
                        "",
                        "process kill: GetProcessInfos failed",
                        Some(&error.to_string()),
                    );
                    return killed;
                }
            };
            let mut count = 0u32;
            if infos.Count(&mut count).is_err() {
                return killed;
            }
            for index in 0..count {
                let Ok(info) = infos.GetValueAtIndex(index) else {
                    continue;
                };
                let mut kind = COREWEBVIEW2_PROCESS_KIND(-1);
                let mut pid = 0i32;
                if info.Kind(&mut kind).is_err() || info.ProcessId(&mut pid).is_err() {
                    continue;
                }
                if kind != want || pid <= 0 {
                    continue;
                }
                let handle = OpenProcess(PROCESS_TERMINATE, 0, pid as u32);
                if handle.is_null() {
                    continue;
                }
                if TerminateProcess(handle, 1) != 0 {
                    killed.push(pid as u32);
                }
                CloseHandle(handle);
            }
        }
        killed
    }

    /// 用户最近有没有键鼠输入（`GetLastInputInfo`，会话级）。`dwTime` 是
    /// TickCount 毫秒：与 Instant 成对采样一次做差，就不必再依赖 GetTickCount。
    /// 读不到（极罕见）就不拦——这道闸门只用来排除误判。
    fn user_present() -> bool {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        static IDLE_EPOCH: Mutex<Option<(Instant, u32)>> = Mutex::new(None);
        let mut info = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        if unsafe { GetLastInputInfo(&mut info) } == 0 {
            return true;
        }
        let idle = match IDLE_EPOCH.lock() {
            Ok(mut epoch) => match *epoch {
                Some((sampled_at, sampled_tick)) => sampled_at
                    .elapsed()
                    .saturating_sub(Duration::from_millis(
                        info.dwTime.wrapping_sub(sampled_tick) as u64,
                    )),
                None => {
                    *epoch = Some((Instant::now(), info.dwTime));
                    Duration::ZERO
                },
            },
            Err(_) => return true,
        };
        idle <= FRAME_USER_PRESENT_IDLE
    }

    fn desktop_name(desktop: windows_sys::Win32::System::StationsAndDesktops::HDESK) -> Option<String> {
        use windows_sys::Win32::System::StationsAndDesktops::{GetUserObjectInformationW, UOI_NAME};
        let mut buffer = [0u16; 64];
        let mut needed = 0u32;
        let ok = unsafe {
            GetUserObjectInformationW(
                desktop,
                UOI_NAME,
                buffer.as_mut_ptr().cast(),
                std::mem::size_of_val(&buffer) as u32,
                &mut needed,
            )
        };
        (ok != 0).then(|| {
            let len = (needed as usize / 2).min(buffer.len());
            String::from_utf16_lossy(&buffer[..len])
                .trim_end_matches('\0')
                .to_string()
        })
    }

    /// 输入桌面（此刻显示给用户的那一张）是不是本进程所在的桌面。
    /// 锁屏 / UAC 的安全桌面打不开（false）；屏保是另一张桌面，名字不同（false）。
    fn input_desktop_is_ours() -> bool {
        use windows_sys::Win32::System::StationsAndDesktops::{
            CloseDesktop, GetThreadDesktop, OpenInputDesktop, DESKTOP_READOBJECTS,
        };
        use windows_sys::Win32::System::Threading::GetCurrentThreadId;
        // SAFETY: plain Win32 queries; the input-desktop handle is closed below.
        unsafe {
            let input = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
            if input.is_null() {
                return false;
            }
            let same = desktop_name(input).is_some_and(|name| {
                desktop_name(GetThreadDesktop(GetCurrentThreadId())).is_some_and(|mine| name == mine)
            });
            CloseDesktop(input);
            same
        }
    }

    /// 窗口有没有至少一点没被别的窗口盖住：按 8×6 网格采样 `WindowFromPoint`。
    /// 列要够密——右栏常被别的窗口盖住大半，只留一条窄边。
    fn window_exposed(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
        use windows_sys::Win32::Foundation::{POINT, RECT};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetAncestor, GetWindowRect, WindowFromPoint, GA_ROOT,
        };
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
            return false;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return false;
        }
        for col in 0..8i32 {
            for row in 0..6i32 {
                let point = POINT {
                    x: rect.left + width * (2 * col + 1) / 16,
                    y: rect.top + height * (2 * row + 1) / 12,
                };
                // SAFETY: hit-test query only.
                let hit = unsafe { WindowFromPoint(point) };
                if !hit.is_null() && unsafe { GetAncestor(hit, GA_ROOT) } == hwnd {
                    return true;
                }
            }
        }
        false
    }

    #[cfg(test)]
    mod gate_probes {
        //! 真机探针（默认 ignored）：三道闸门的 Win32 调用在当前桌面上的真实读数。
        //! 跑法：cargo test --bin marionette gate_probes -- --ignored --nocapture
        //! 断言只钉「此刻能确定的事」：桌面没锁时输入桌面必须是本桌面的；一个
        //! 屏幕外的窗口不可能有采样点落回它。其余读数打印出来给人看。
        use super::*;

        #[test]
        #[ignore]
        fn gate_readings_on_this_desktop() {
            use windows_sys::Win32::System::StationsAndDesktops::GetThreadDesktop;
            use windows_sys::Win32::System::Threading::GetCurrentThreadId;
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, GetForegroundWindow,
            };
            let present = user_present();
            let ours = input_desktop_is_ours();
            // SAFETY: queries of this thread's own desktop and of the foreground window.
            let (mine, foreground) = unsafe {
                (
                    desktop_name(GetThreadDesktop(GetCurrentThreadId())),
                    GetForegroundWindow(),
                )
            };
            println!(
                "gate: user_present={present} input_desktop_is_ours={ours} my_desktop={mine:?}"
            );
            println!(
                "gate: foreground=0x{:x} exposed={}",
                foreground as usize,
                !foreground.is_null() && window_exposed(foreground)
            );
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            // SAFETY: a throwaway overlapping window (never shown) parked far
            // off-screen, destroyed right after the hit test.
            let offscreen = unsafe {
                CreateWindowExW(
                    0,
                    class.as_ptr(),
                    class.as_ptr(),
                    0,
                    -32000,
                    -32000,
                    200,
                    200,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                )
            };
            assert!(!offscreen.is_null(), "probe window creation failed");
            let exposed_offscreen = window_exposed(offscreen);
            // SAFETY: destroying the window this test just created.
            unsafe { DestroyWindow(offscreen) };
            println!("gate: off-screen probe exposed={exposed_offscreen}");
            assert!(
                !exposed_offscreen,
                "a window at -32000,-32000 cannot be the top window at any sample point"
            );
            assert!(
                ours,
                "the session is unlocked while running this test, so the input desktop must be ours"
            );
        }
    }

    /// 主线程上的一次看门狗 tick（只对主窗）。
    pub fn tick(app: &tauri::AppHandle) {
        let Some(main) = app.get_webview_window(WATCHED_LABEL) else {
            return;
        };
        // 窗口层资格：可见、未最小化、未处于最小化挂起。
        let window_ok = main.is_visible().unwrap_or(false)
            && !main.is_minimized().unwrap_or(false)
            && !crate::MINIMIZE_SUSPENDED.load(Ordering::Acquire);
        // 帧停摆的闸门：人在、桌面是用户正看着的那一张、窗口有一角露出来。
        // 任一不满足 = rAF 可以合法地停，不判故障。
        let frames_allowed = window_ok
            && user_present()
            && input_desktop_is_ours()
            && main.hwnd().map(|hwnd| window_exposed(hwnd.0)).unwrap_or(false);
        let _ = main.with_webview(move |platform| {
            let controller: ICoreWebView2Controller = platform.controller();
            let mut visible = windows::core::BOOL(0);
            // SAFETY: main thread; controller is live.
            let ctrl_visible =
                unsafe { controller.IsVisible(&mut visible) }.is_ok() && visible.as_bool();
            let eligible = window_ok && ctrl_visible;
            match step(
                WATCHED_LABEL,
                eligible,
                frames_allowed && ctrl_visible,
                Instant::now(),
            ) {
                Decision::Wait => {}
                Decision::Reload(reason) => {
                    crate::debug_log::append(
                        "window",
                        "warn",
                        "",
                        &format!(
                            "{reason} (no heartbeat for {}s while visible): reloading `{WATCHED_LABEL}` webview",
                            STALE_AFTER.as_secs()
                        ),
                        None,
                    );
                    // SAFETY: main thread; controller is live.
                    match unsafe { controller.CoreWebView2() } {
                        Ok(core) => {
                            if let Err(error) = reload(&core) {
                                crate::debug_log::append(
                                    "window",
                                    "error",
                                    "",
                                    "webview reload failed",
                                    Some(&error),
                                );
                            }
                        }
                        Err(error) => crate::debug_log::append(
                            "window",
                            "error",
                            "",
                            "webview reload: no CoreWebView2",
                            Some(&error.to_string()),
                        ),
                    }
                }
                Decision::KillRenderers => {
                    let pids = kill_process_kind(&platform.environment(), COREWEBVIEW2_PROCESS_KIND_RENDERER);
                    crate::debug_log::append(
                        "window",
                        "error",
                        "",
                        &format!(
                            "reload did not restore the UI heartbeat within {}s: terminated renderer pids {:?} of the `{WATCHED_LABEL}` webview environment",
                            FOLLOWUP_AFTER.as_secs(),
                            pids
                        ),
                        Some("detached windows share this environment and will reload too"),
                    );
                }
                Decision::KillGpu => {
                    let pids = kill_process_kind(&platform.environment(), COREWEBVIEW2_PROCESS_KIND_GPU);
                    crate::debug_log::append(
                        "window",
                        "error",
                        "",
                        &format!(
                            "frames stalled for {}s while the UI is alive: terminated GPU process pids {:?} of the `{WATCHED_LABEL}` webview environment (WebView2 restarts it; the page keeps its state)",
                            FRAME_STALL_KILL_AFTER.as_secs(),
                            pids
                        ),
                        None,
                    );
                }
                Decision::GiveUp => {
                    crate::debug_log::append(
                        "window",
                        "error",
                        "",
                        &format!(
                            "webview reload and renderer kill did NOT restore the UI heartbeat within {}s; giving up until a heartbeat arrives (restart the app to recover)",
                            GIVE_UP_AFTER.as_secs()
                        ),
                        None,
                    );
                }
                Decision::FramesGiveUp => {
                    crate::debug_log::append(
                        "window",
                        "error",
                        "",
                        &format!(
                            "{} GPU restarts did NOT restore webview frames; giving up until a frame arrives (restart the app to recover)",
                            FRAME_GPU_KILL_MAX
                        ),
                        None,
                    );
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(eligible: bool, quiet: u64) -> Snapshot {
        Snapshot {
            eligible,
            quiet_for: Duration::from_secs(quiet),
            since_last_reload: None,
            stage: Stage::Idle,
            gave_up: false,
            frames_stalled_for: None,
            since_last_gpu_kill: None,
            gpu_kills: 0,
            frames_gave_up: false,
        }
    }

    fn stalled(s: &mut Snapshot, for_secs: u64) -> &mut Snapshot {
        s.frames_stalled_for = Some(Duration::from_secs(for_secs));
        s
    }

    #[test]
    fn fresh_heartbeat_waits() {
        assert_eq!(decide(&snap(true, 60)), Decision::Wait);
        assert_eq!(decide(&snap(true, 199)), Decision::Wait);
    }

    #[test]
    fn stale_visible_window_reloads() {
        assert!(matches!(decide(&snap(true, 200)), Decision::Reload(_)));
        assert!(matches!(decide(&snap(true, 4000)), Decision::Reload(_)));
    }

    #[test]
    fn ineligible_window_never_reloads_or_kills() {
        assert_eq!(decide(&snap(false, 100_000)), Decision::Wait);
        for stage in [Stage::Reloaded, Stage::Killed] {
            let mut s = snap(false, 100_000);
            s.stage = stage;
            assert_eq!(decide(&s), Decision::Wait);
        }
        let mut s = snap(false, 100_000);
        stalled(&mut s, 100_000);
        assert_eq!(decide(&s), Decision::Wait);
    }

    #[test]
    fn backoff_blocks_second_reload() {
        let mut s = snap(true, 500);
        s.since_last_reload = Some(Duration::from_secs(599));
        assert_eq!(decide(&s), Decision::Wait);
        s.since_last_reload = Some(Duration::from_secs(600));
        assert!(matches!(decide(&s), Decision::Reload(_)));
    }

    #[test]
    fn reloaded_escalates_to_kill_only_after_followup() {
        let mut s = snap(true, 89);
        s.stage = Stage::Reloaded;
        s.since_last_reload = Some(Duration::from_secs(89));
        assert_eq!(decide(&s), Decision::Wait);
        s.quiet_for = Duration::from_secs(90);
        assert_eq!(decide(&s), Decision::KillRenderers);
        // stale 退避不拦 kill
        s.since_last_reload = Some(Duration::from_secs(90));
        assert_eq!(decide(&s), Decision::KillRenderers);
    }

    #[test]
    fn killed_gives_up_then_stays_quiet() {
        let mut s = snap(true, 119);
        s.stage = Stage::Killed;
        assert_eq!(decide(&s), Decision::Wait);
        s.quiet_for = Duration::from_secs(120);
        assert_eq!(decide(&s), Decision::GiveUp);
        s.gave_up = true;
        s.quiet_for = Duration::from_secs(10_000);
        assert_eq!(decide(&s), Decision::Wait);
    }

    // ── 形态 B：JS 活着但不出帧 ──

    #[test]
    fn frames_stalled_with_live_js_restarts_gpu_not_reload() {
        let mut s = snap(true, 30);
        assert_eq!(decide(stalled(&mut s, 0)), Decision::Wait);
        assert_eq!(decide(stalled(&mut s, 39)), Decision::Wait);
        assert_eq!(decide(stalled(&mut s, 40)), Decision::KillGpu);
        assert_eq!(decide(stalled(&mut s, 9000)), Decision::KillGpu);
        // 没有停摆上报就什么都不做——心跳准点的健康页面
        assert_eq!(decide(&snap(true, 30)), Decision::Wait);
    }

    #[test]
    fn dead_js_still_takes_the_reload_ladder_first() {
        let mut s = snap(true, 200);
        stalled(&mut s, 4000);
        assert!(matches!(decide(&s), Decision::Reload(_)));
    }

    #[test]
    fn gpu_restart_backs_off_and_gives_up_after_max_tries() {
        let mut s = snap(true, 30);
        stalled(&mut s, 4000);
        s.since_last_gpu_kill = Some(Duration::from_secs(599));
        assert_eq!(decide(&s), Decision::Wait);
        s.since_last_gpu_kill = Some(Duration::from_secs(600));
        assert_eq!(decide(&s), Decision::KillGpu);
        s.gpu_kills = FRAME_GPU_KILL_MAX;
        assert_eq!(decide(&s), Decision::FramesGiveUp);
        // 停手之后只有「帧回来了」才重新武装；普通心跳不算
        s.frames_gave_up = true;
        s.quiet_for = Duration::from_secs(1);
        assert_eq!(decide(&s), Decision::Wait);
        // 心跳死了仍然走重载——帧停摆的停手不拦形态 A
        s.quiet_for = Duration::from_secs(200);
        assert!(matches!(decide(&s), Decision::Reload(_)));
    }

    #[test]
    fn failure_reload_cap_and_kill_bypass() {
        assert!(failure_reload_allowed(0, false));
        assert!(failure_reload_allowed(2, false));
        assert!(!failure_reload_allowed(3, false));
        assert!(failure_reload_allowed(99, true));
    }

    #[test]
    fn only_renderer_kinds_reload() {
        assert!(kind_needs_reload(1));
        assert!(kind_needs_reload(2));
        assert!(!kind_needs_reload(0));
        assert!(!kind_needs_reload(3));
        // GPU 退出是看门狗自己动的手：WebView2 自动重启，handler 只记日志
        assert!(!kind_needs_reload(6));
        assert_eq!(kind_name(1), "render-process-exited");
    }

    /// 以 15s tick 推进到出现非 Wait 决策；返回 (决策, 当前时刻)。
    fn run_until_action(label: &str, now: Instant, max_ticks: u32) -> (Decision, Instant) {
        run_until_feeding(label, now, max_ticks, |_| {})
    }

    /// 同上，每拍先跑一次 `feed`——模拟前端在探测期间照常上报帧与心跳。
    fn run_until_feeding(
        label: &str,
        mut now: Instant,
        max_ticks: u32,
        feed: impl Fn(Instant),
    ) -> (Decision, Instant) {
        for _ in 0..max_ticks {
            now += Duration::from_secs(15);
            feed(now);
            let d = step(label, true, true, now);
            if d != Decision::Wait {
                return (d, now);
            }
        }
        (Decision::Wait, now)
    }

    #[test]
    fn step_restore_does_not_reload_immediately() {
        let label = "t-restore";
        let t0 = Instant::now();
        for i in 0..40 {
            assert_eq!(step(label, false, false, t0 + Duration::from_secs(i * 15)), Decision::Wait);
        }
        let restore = t0 + Duration::from_secs(40 * 15);
        assert_eq!(step(label, true, true, restore), Decision::Wait);
        assert_eq!(step(label, true, true, restore + Duration::from_secs(150)), Decision::Wait);
    }

    #[test]
    fn step_reload_then_kill_then_kill_induced_reload_then_recovery() {
        let label = "t-escalate";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        let (d, t_reload) = run_until_action(label, t0, 30);
        assert!(matches!(d, Decision::Reload(_)));
        assert!(t_reload.duration_since(t0) >= STALE_AFTER);
        // 重载后仍无心跳 → 90s 后 kill
        let (d, t_kill) = run_until_action(label, t_reload, 30);
        assert_eq!(d, Decision::KillRenderers);
        assert!(t_kill.duration_since(t_reload) >= FOLLOWUP_AFTER);
        // kill 引发的 ProcessFailed：放行，且不受已有重载次数影响
        with_state(label, |s| {
            s.reloads = vec![t_kill; FAILURE_MAX_IN_WINDOW];
        });
        assert!(failure_step(label, t_kill + Duration::from_secs(1)));
        // 不重复计数：reloads 不增加
        assert_eq!(with_state(label, |s| s.reloads.len()), FAILURE_MAX_IN_WINDOW);
        // 之后心跳回来 → 回到 Idle，不再 kill / give up
        assert!(note_heartbeat(label));
        let (d, _) = run_until_action(label, t_kill + Duration::from_secs(60), 6);
        assert_eq!(d, Decision::Wait);
        assert_eq!(with_state(label, |s| s.stage), Stage::Idle);
    }

    #[test]
    fn step_kill_without_recovery_gives_up_once() {
        let label = "t-giveup";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        let (_, t_reload) = run_until_action(label, t0, 30);
        let (d, t_kill) = run_until_action(label, t_reload, 30);
        assert_eq!(d, Decision::KillRenderers);
        let (d, t_give) = run_until_action(label, t_kill, 30);
        assert_eq!(d, Decision::GiveUp);
        assert!(t_give.duration_since(t_kill) >= GIVE_UP_AFTER);
        // 停手：之后什么都不再发生
        let (d, _) = run_until_action(label, t_give, 400);
        assert_eq!(d, Decision::Wait);
    }

    #[test]
    fn step_heartbeat_after_reload_means_no_kill() {
        let label = "t-nokill";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        let (d, t_reload) = run_until_action(label, t0, 30);
        assert!(matches!(d, Decision::Reload(_)));
        assert!(note_heartbeat(label));
        let (d, _) = run_until_action(label, t_reload, 12);
        assert_eq!(d, Decision::Wait);
    }

    #[test]
    fn step_sleep_gap_resets_eligibility() {
        let label = "t-sleep";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        let wake = t0 + Duration::from_secs(3600);
        assert_eq!(step(label, true, true, wake), Decision::Wait);
    }

    #[test]
    fn step_failure_reload_counts_toward_cap() {
        let label = "t-failure";
        let t0 = Instant::now();
        assert!(failure_step(label, t0));
        assert!(failure_step(label, t0 + Duration::from_secs(10)));
        assert!(failure_step(label, t0 + Duration::from_secs(20)));
        assert!(!failure_step(label, t0 + Duration::from_secs(30)));
        assert!(failure_step(label, t0 + Duration::from_secs(700)));
    }

    // ── 形态 B 的 step 级回归 ──

    #[test]
    fn step_needs_a_fresh_stall_report_after_the_gate_opens() {
        let label = "t-fresh";
        let t0 = Instant::now();
        let mut now = t0;
        // 熄屏期间积下的停摆上报：闸门关着（人不在），什么都不发生
        for i in 0..40 {
            now += Duration::from_secs(15);
            note_frames_at(label, false, now);
            assert_eq!(step(label, true, false, now), Decision::Wait, "tick {i}");
        }
        // 人回来了（闸门开）：旧上报不算证据；页面有一个 ping 周期去报「帧回来了」
        for i in 0..8 {
            now += Duration::from_secs(15);
            assert_eq!(step(label, true, true, now), Decision::Wait, "tick {i}");
        }
        // 闸门打开之后的新停摆上报 → 再确认 40s → 重启 GPU
        let reported = now;
        note_frames_at(label, false, reported);
        let (d, t_kill) = run_until_action(label, reported, 8);
        assert_eq!(d, Decision::KillGpu);
        assert!(t_kill.duration_since(reported) >= FRAME_STALL_KILL_AFTER);
    }

    #[test]
    fn step_frame_back_within_the_window_cancels_the_restart() {
        let label = "t-frame-back";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        note_frames_at(label, false, t0);
        let now = t0 + Duration::from_secs(30);
        assert_eq!(step(label, true, true, now), Decision::Wait);
        note_frames_at(label, true, now);
        let (d, _) = run_until_feeding(label, now, 40, |at| {
            note_heartbeat_at(label, at);
            note_frames_at(label, true, at);
        });
        assert_eq!(d, Decision::Wait);
        assert_eq!(with_state(label, |s| s.gpu_kills), 0);
    }

    #[test]
    fn step_gated_window_never_restarts_gpu() {
        // 被完全盖住 / 人不在 / 锁屏：rAF 停是正常的
        for gate in ["covered", "away", "locked"] {
            let mut now = Instant::now();
            for i in 0..200 {
                now += Duration::from_secs(15);
                note_frames_at(gate, false, now);
                assert_eq!(step(gate, true, false, now), Decision::Wait, "{gate} tick {i}");
            }
        }
    }

    #[test]
    fn step_gpu_restart_recovers_on_next_frame() {
        let label = "t-gpu-ok";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        note_frames_at(label, false, t0);
        let (d, t_kill) = run_until_action(label, t0, 30);
        assert_eq!(d, Decision::KillGpu);
        assert_eq!(with_state(label, |s| s.gpu_kills), 1);
        // 帧回来了：计数清零、不进任何阶梯；之后长时间健康也不再动 GPU
        note_frames_at(label, true, t_kill);
        assert_eq!(with_state(label, |s| s.gpu_kills), 0);
        assert_eq!(with_state(label, |s| s.stage), Stage::Idle);
        let (d, _) = run_until_feeding(label, t_kill, 400, |at| {
            note_heartbeat_at(label, at);
            note_frames_at(label, true, at);
        });
        assert_eq!(d, Decision::Wait);
    }

    #[test]
    fn step_stall_surviving_gpu_restarts_backs_off_then_gives_up() {
        let label = "t-gpu-giveup";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        note_frames_at(label, false, t0);
        let (d, first) = run_until_action(label, t0, 30);
        assert_eq!(d, Decision::KillGpu);
        // 没救回来：10 分钟退避内不再杀；每 20s 一次的停摆上报只是 JS 活着的证据
        let mut now = first;
        for i in 0..36 {
            now += Duration::from_secs(15);
            if i % 2 == 0 {
                note_frames_at(label, false, now);
            }
            assert_eq!(step(label, true, true, now), Decision::Wait);
        }
        // 第 2、3 次：退避满了各自再来一次（停摆上报照常每拍到达）
        let stalled_reports = |at: Instant| note_frames_at(label, false, at);
        let (d, second) = run_until_feeding(label, now, 400, stalled_reports);
        assert_eq!(d, Decision::KillGpu);
        assert!(second.duration_since(first) >= GPU_KILL_BACKOFF);
        let (d, third) = run_until_feeding(label, second, 400, stalled_reports);
        assert_eq!(d, Decision::KillGpu);
        let (d, _) = run_until_feeding(label, third, 400, stalled_reports);
        assert_eq!(d, Decision::FramesGiveUp);
        // 停手：心跳继续、停摆继续，也什么都不做了
        let mut now = third;
        for i in 0..80 {
            now += Duration::from_secs(15);
            if i % 4 == 0 {
                note_heartbeat_at(label, now);
            }
            note_frames_at(label, false, now);
            assert_eq!(step(label, true, true, now), Decision::Wait);
        }
        // 帧回来 → 重新武装；再停摆 → 又可以动 GPU
        note_frames_at(label, true, now);
        note_frames_at(label, false, now);
        let (d, _) = run_until_action(label, now, 8);
        assert_eq!(d, Decision::KillGpu);
    }

    #[test]
    fn frame_report_counts_as_heartbeat_for_the_js_ladder() {
        let label = "t-report-hb";
        let t0 = Instant::now();
        assert_eq!(step(label, true, true, t0), Decision::Wait);
        let (d, t_reload) = run_until_action(label, t0, 30);
        assert!(matches!(d, Decision::Reload(_)));
        assert_eq!(with_state(label, |s| s.stage), Stage::Reloaded);
        // 重载后页面在跑帧 → 等同于心跳恢复（不必等 60s 心跳）
        note_frames_at(label, true, t_reload);
        assert_eq!(with_state(label, |s| s.stage), Stage::Idle);
    }
}
