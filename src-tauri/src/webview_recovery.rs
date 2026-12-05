//! WebView2 自愈：渲染进程死/卡住时只重载网页，不重启 Rust 进程（agent 会话
//! 继续跑）。2026-12-05 事故：系统提交内存被泄漏的 headless Edge 耗尽，主窗
//! renderer 阻塞（0% CPU、画面定格），后端 watchdog 与 ACP 全程健康，
//! `ui alive` 心跳日志停更；最小化/还原救不回来。
//!
//! 两条触发线：
//! 1. `ProcessFailed` 事件（所有 tauri webview，经插件 `on_webview_ready` 挂）：
//!    render-process-exited / unresponsive → Reload；其余只记日志。
//! 2. UI 心跳看门狗（只看主窗）：前端每 60s 的 `ui-heartbeat` 经
//!    `append_debug_log` 走到 [`note_heartbeat`]；窗口「真的该有心跳」却静默
//!    超过 [`STALE_AFTER`] → 进入升级阶梯。
//!
//! 升级阶梯（stale 路径）：Reload 本身是导航，要被「同一个卡死的 renderer」
//! 处理，事故形态下多半救不回来。所以：
//!   stale → Reload；[`FOLLOWUP_AFTER`] 内心跳仍不回 → 终止主窗 WebView2
//!   环境里的 renderer 进程（随即触发 ProcessFailed(render-process-exited)，
//!   既有 handler 重载）；再等 [`GIVE_UP_AFTER`] 仍无心跳才 GiveUp。
//!
//! 红线：
//! - 看门狗线程只睡觉 + `run_on_main_thread`，窗口/webview 的读取与 Reload/kill
//!   全在主线程；状态锁内零 IO、零等待（日志在锁外写）。
//! - 「该有心跳」= 窗口可见 ∧ 未最小化 ∧ 未 MINIMIZE_SUSPENDED ∧ WebView2
//!   controller `IsVisible`。隐藏到托盘 / 最小化 / TrySuspend 期间 JS 被冻结，
//!   心跳停是正常的，**绝不能因此重载或 kill**。重新具备资格后从
//!   `eligible_since` 重新计时（还原后立刻重载 = 事故反例）。系统睡眠醒来
//!   （tick 间隔异常大）同样重置资格起点。
//! - 退避：心跳触发的重载 10 分钟内最多 1 次；kill 阶段也失败 → `GiveUp`，
//!   大声记日志并停手，直到下一次心跳到达才重新武装。ProcessFailed 触发的
//!   重载 10 分钟内最多 3 次（防崩溃循环）；**kill 引发的 ProcessFailed 重载
//!   不受这个上限与 stale 退避拦截，也不重复计数**（`kill_window_until`）。
//! - kill 只枚举**主窗环境**（`PlatformWebview::environment()`）：浏览器面板的
//!   child webview 用 `WebContext::new(browser-profiles/default)`（surface.rs），
//!   user data folder 不同 = 另一个 WebView2 环境/进程组，GetProcessInfos 看不到、
//!   杀不到。撕出的 memo/doc 小窗与主窗同环境（同 data dir），renderer 很可能
//!   共用——它们也会收到 ProcessFailed 并重载，可接受。
//! - 判定逻辑是纯函数（[`decide`] / [`failure_reload_allowed`]），测试不碰
//!   真实 `~/.marionette`（debug_log 在 cfg(test) 下拒绝写真实文件）。
//!
//! 日志（dev.log 已有 `[level] [window]` 前缀，摘要里不再带；可 grep 的串）：
//! `renderer <kind>: reloading`、`ui heartbeat stale`、
//! `terminated renderer pids`、`did NOT restore`、`heartbeat resumed after reload`。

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

/// 看门狗只盯主窗；其它窗口（撕出的小窗）只挂 ProcessFailed。
pub const WATCHED_LABEL: &str = "main";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Wait,
    Reload(&'static str),
    /// Reload 后心跳仍没回来：终止主窗环境的 renderer 进程。
    KillRenderers,
    /// kill 之后仍没心跳：记日志并停手。
    GiveUp,
}

/// 升级阶段（stale 路径）。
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
}

pub fn decide(s: &Snapshot) -> Decision {
    if !s.eligible || s.gave_up {
        return Decision::Wait;
    }
    match s.stage {
        Stage::Idle => {
            if s.quiet_for < STALE_AFTER {
                return Decision::Wait;
            }
            match s.since_last_reload {
                Some(since) if since < RELOAD_BACKOFF => Decision::Wait,
                _ => Decision::Reload("ui heartbeat stale"),
            }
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

/// 前端 `ui-heartbeat` 抵达（`append_debug_log` 命令里调用）。返回 true 表示
/// 这是一次「升级后恢复」。
pub fn note_heartbeat(label: &str) -> bool {
    let (recovered, was_gave_up) = with_state(label, |s| {
        let recovered = s.stage != Stage::Idle;
        let gave_up = s.gave_up;
        s.last_heartbeat = Some(Instant::now());
        s.stage = Stage::Idle;
        s.kill_window_until = None;
        s.gave_up = false;
        (recovered, gave_up)
    });
    if recovered || was_gave_up {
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

/// 一次 tick 的状态推进。返回决策。`now` 注入便于测试。
fn step(label: &str, eligible: bool, now: Instant) -> Decision {
    with_state(label, |s| {
        let gap_wake = s
            .last_tick
            .map(|t| now.saturating_duration_since(t) > SLEEP_GAP)
            .unwrap_or(false);
        s.last_tick = Some(now);
        if !eligible {
            s.eligible_since = None;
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
        s.reloads
            .retain(|t| now.saturating_duration_since(*t) < RELOAD_BACKOFF);
        let snapshot = Snapshot {
            eligible,
            quiet_for: now.saturating_duration_since(anchor),
            since_last_reload: s.last_reload.map(|t| now.saturating_duration_since(t)),
            stage: s.stage,
            gave_up: s.gave_up,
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
            Decision::GiveUp => s.gave_up = true,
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
        COREWEBVIEW2_PROCESS_KIND_RENDERER,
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

    /// 终止**这个环境**里全部 renderer 进程，返回被杀的 pid。环境来自主窗的
    /// `PlatformWebview::environment()`——浏览器面板用另一个 user data folder，
    /// 是另一个环境，这里枚举不到。被杀的 renderer 会让 WebView2 触发
    /// ProcessFailed(render-process-exited)，既有 handler 负责重载。
    fn kill_renderers(env: &ICoreWebView2Environment) -> Vec<u32> {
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
                    "renderer kill: environment lacks GetProcessInfos (WebView2 runtime too old?)",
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
                        "renderer kill: GetProcessInfos failed",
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
                if kind != COREWEBVIEW2_PROCESS_KIND_RENDERER || pid <= 0 {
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

    /// 主线程上的一次看门狗 tick（只对主窗）。
    pub fn tick(app: &tauri::AppHandle) {
        let Some(main) = app.get_webview_window(WATCHED_LABEL) else {
            return;
        };
        // 窗口层资格：可见、未最小化、未处于最小化挂起。
        let window_ok = main.is_visible().unwrap_or(false)
            && !main.is_minimized().unwrap_or(false)
            && !crate::MINIMIZE_SUSPENDED.load(Ordering::Acquire);
        let _ = main.with_webview(move |platform| {
            let controller: ICoreWebView2Controller = platform.controller();
            let mut visible = windows::core::BOOL(0);
            // SAFETY: main thread; controller is live.
            let ctrl_visible =
                unsafe { controller.IsVisible(&mut visible) }.is_ok() && visible.as_bool();
            let eligible = window_ok && ctrl_visible;
            match step(WATCHED_LABEL, eligible, Instant::now()) {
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
                    let pids = kill_renderers(&platform.environment());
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
        }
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
        assert!(!kind_needs_reload(6));
        assert_eq!(kind_name(1), "render-process-exited");
    }

    /// 以 15s tick 推进到出现非 Wait 决策；返回 (决策, 当前时刻)。
    fn run_until_action(label: &str, mut now: Instant, max_ticks: u32) -> (Decision, Instant) {
        for _ in 0..max_ticks {
            now += Duration::from_secs(15);
            let d = step(label, true, now);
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
            assert_eq!(step(label, false, t0 + Duration::from_secs(i * 15)), Decision::Wait);
        }
        let restore = t0 + Duration::from_secs(40 * 15);
        assert_eq!(step(label, true, restore), Decision::Wait);
        assert_eq!(step(label, true, restore + Duration::from_secs(150)), Decision::Wait);
    }

    #[test]
    fn step_reload_then_kill_then_kill_induced_reload_then_recovery() {
        let label = "t-escalate";
        let t0 = Instant::now();
        assert_eq!(step(label, true, t0), Decision::Wait);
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
        assert_eq!(step(label, true, t0), Decision::Wait);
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
        assert_eq!(step(label, true, t0), Decision::Wait);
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
        assert_eq!(step(label, true, t0), Decision::Wait);
        let wake = t0 + Duration::from_secs(3600);
        assert_eq!(step(label, true, wake), Decision::Wait);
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
}
