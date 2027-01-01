#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// groups.rs 的大 json! 测试字面量需要（engine-rust 测试构建）
#![recursion_limit = "256"]

mod acp;
mod acp_catalog;
mod acp_journal;
mod agent_registry;
mod agent_update;
mod antigravity_bridge;
mod antigravity_login;
mod antigravity_support;
mod app_paths;
mod app_update;
mod browser;
mod bundled_skills;
mod cheap_text;
mod chief;
mod commands;
mod computer;
mod context_inventory;
mod workspace_access;
mod council;
mod credentials;
mod custom_agents;
mod data_dir_gate;
mod debug_log;
mod delegation;
mod delegation_routing;
mod attention_popup;
mod desktop_notify;
mod diagnostics;
mod window_support;
#[cfg(target_os = "windows")]
mod window_suspend;
mod doctor;
mod drag_text;
mod dsh_bridge;
mod elicitation;
mod engine;
mod keep_awake;
mod web_chat_bridge;
// 引擎 Rust 化（T6，feature `engine-rust`）：进程内网关模块——engine.rs 在
// feature 开启时起 httpd 线程 + 直调 cli 动词。默认构建不编译（magpie 子进程
// 形态零变化）；开发/合同套件二进制 marionette-engine 经 #[path] 独立挂载，
// 不受这行影响。
#[cfg(engine_rust_active)]
mod engine_gateway;
mod git_service;
mod grok_dialect;
mod handoff;
mod http_client;
mod links;
mod loc;
mod memory;
mod memos;
mod model_bridge;
mod model_sources;
mod models;
mod open_target;
mod parsers;
mod plugin_host;
mod plugins;
mod preflight;
mod process_util;
mod provider_usage;
mod proxy;
mod shell_integration;
mod spaces;
mod storage;
mod subagent_observe;
mod telegram_remote;
mod terminal_runtime;
mod tools_mcp;
mod transcript_search;
mod usage_backfill;
mod usage_store;
mod webview2_gate;
mod webview_recovery;
// xAI 自有 API 出站整形 + Grok schema pattern 转写（Go gateway/xai_body.go、
// gateway/grok_schema.go）：crate 根模块，默认与 --no-default-features 两个
// SKU 都编译（grok_dialect 与 engine_gateway 共用）。
mod xai_body;
mod zcode_mcp_bridge;

use acp::AcpService;
use std::sync::Mutex;
use storage::StorageService;

pub struct AppState {
    pub storage: Mutex<StorageService>,
    pub acp: AcpService,
    pub(crate) reviews: storage::removal::Reviews,
}

/// Longest to wait for agent kills on close before exiting anyway.
const SHUTDOWN_KILL_TIMEOUT_SECS: u64 = 5;

/// Shut down our own state, then leave — deliberately without unwinding.
///
/// Closing the window makes tao tear down the WebView2 host, which pumps a
/// paint while a redraw is already in flight and trips
/// `assert!(flush_paint_messages(..))` in tao 0.35.3
/// (`platform_impl/windows/event_loop.rs:2344`, tao#1180 / tauri#14088).
/// A panic hook cannot save us there: tao stashes the payload and re-raises it
/// with `panic::resume_unwind` on the message loop, so the process dies with
/// 101 no matter what the hook prints — and our agent processes get orphaned
/// with it. So we do the cleanup ourselves and exit before that path runs.
///
/// Callers must `api.prevent_close()` first so default WebView teardown never
/// starts while we are still on the event-handler stack.
//
// 2026-10-31 起 × 直接退出（后台驻留模式整体下线——曾经 background mode 把
// 关闭交给前端 hide/retract，还配过 2s 看门狗兜底前端冻死；现在贴边走标题
// 栏专属按钮，关闭 = shutdown_and_exit，看门狗与 ack 随交接路径一并移除）。

pub(crate) fn shutdown_and_exit(app: &tauri::AppHandle) -> ! {
    use tauri::Manager;

    // Kill our embedded translation engine first (fast TerminateProcess; the
    // reused user instance is not ours and stays). magpie's JSON writes are
    // all tmp+rename atomic, so a hard kill is safe (S1).
    crate::engine::kill_engine();

    // Kill agents best-effort, then leave. Do not touch the window
    // (hide/destroy/emit) — any Win32 re-entry here can hit the tao paint assert.
    //
    // stop_all runs on a helper thread with a bounded wait: every kill is a
    // lock-then-block pair, so a hang in that chain must cost the close a few
    // seconds, never freeze the window (an orphaned agent beats a dead UI).
    if let Some(state) = app.try_state::<AppState>() {
        let acp = state.acp.clone();
        let (tx, rx) = std::sync::mpsc::channel::<usize>();
        std::thread::spawn(move || {
            let _ = tx.send(acp.stop_all());
        });
        match rx.recv_timeout(std::time::Duration::from_secs(SHUTDOWN_KILL_TIMEOUT_SECS)) {
            Ok(count) => debug_log::append(
                "shutdown",
                "info",
                "",
                &format!("stopped {count} acp"),
                Some("exiting before tao window teardown (tao#1180)"),
            ),
            Err(_) => debug_log::append(
                "shutdown",
                "warn",
                "",
                &format!(
                    "agent cleanup timed out after {SHUTDOWN_KILL_TIMEOUT_SECS}s — exiting anyway"
                ),
                Some("exiting before tao window teardown (tao#1180)"),
            ),
        }
    }
    std::process::exit(0);
}

/// Notice when the window stops pumping messages, and say what it was doing.
///
/// A frozen Tauri window reports `Responding: False` and nothing else — no
/// stack, no culprit, and a `--release` build has nothing useful to attach to.
/// This pings the main thread on an interval; a ping that does not come back
/// means the UI is frozen right now, so we write that fact plus the set of
/// commands still executing. The stall is timestamped in the same dev.log as
/// the ACP traffic, which is what makes the two correlatable after the fact.
fn spawn_main_thread_watchdog(app: tauri::AppHandle) {
    use std::sync::mpsc::channel;
    use std::time::{Duration, Instant};

    const PING_EVERY: Duration = Duration::from_secs(2);
    const STALL_AFTER: Duration = Duration::from_secs(3);

    std::thread::spawn(move || loop {
        std::thread::sleep(PING_EVERY);

        let (tx, rx) = channel::<()>();
        // Queued behind whatever the main thread is doing — that is the point.
        if app
            .run_on_main_thread(move || {
                let _ = tx.send(());
            })
            .is_err()
        {
            return; // app is shutting down
        }

        let started = Instant::now();
        if rx.recv_timeout(STALL_AFTER).is_ok() {
            continue;
        }

        debug_log::append(
            "watchdog",
            "error",
            "",
            "MAIN THREAD STALLED — window is frozen",
            Some(&format!(
                "in-flight: {} | acp: {}",
                debug_log::inflight_summary(),
                acp::pipeline_summary()
            )),
        );

        // Keep holding the ping so we can report the real duration rather than
        // just "at least 3s", and so one stall logs twice, not every 2s.
        let recovered = rx.recv_timeout(Duration::from_secs(600)).is_ok();
        debug_log::append(
            "watchdog",
            if recovered { "warn" } else { "error" },
            "",
            &format!(
                "main thread {} after {}s",
                if recovered {
                    "recovered"
                } else {
                    "STILL frozen"
                },
                started.elapsed().as_secs()
            ),
            Some(&format!("in-flight: {}", debug_log::inflight_summary())),
        );
    });
}

/// Recognizes the tao 0.35.x paint-flush assert (tao#1140 / tauri#14088).
///
/// Matches the message text recorded in the dev diary for the crash:
/// "assertion failed: flush_paint_messages(None, &subclass_input.event_loop_runner)"
/// at `tao-0.35.3/src/platform_impl/windows/event_loop.rs:2344`.
fn is_tao_paint_assert(panic_message: &str) -> bool {
    panic_message.contains("flush_paint_messages")
}

/// X6（2026-11-06 内存压制批）：主窗最小化期间 webview 是否处于挂起态。
/// 最小化本身不会让 WebView2 省内存（controller 仍 visible，vendor/wry
/// TrySuspend 补丁只在 set_visible(false) 时触发）——所以最小化 → webview 级
/// hide（实测省 150–250MB），还原 → show。show/hide 必须严格成对（白屏
/// 红线），这个标志就是那条对的账本。贴边停靠窗口不会最小化（屏外但
/// visible），天然不进这条。
static MINIMIZE_SUSPENDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tao_paint_assert_is_recognized() {
        let real = concat!(
            "panicked at D:\\Dev\\Cargo\\registry\\src\\index.crates.io-1949cf8c6b5b557f\\",
            "tao-0.35.3\\src\\platform_impl\\windows\\event_loop.rs:2344:11: ",
            "assertion failed: flush_paint_messages(None, &subclass_input.event_loop_runner)"
        );
        assert!(is_tao_paint_assert(real));
    }

    #[test]
    fn ordinary_panics_pass_through() {
        assert!(!is_tao_paint_assert(
            "panicked at src/main.rs:99: index out of bounds: the len is 1 but the index is 5"
        ));
        assert!(!is_tao_paint_assert(
            "panicked at src/storage.rs:41: failed to initialize storage"
        ));
        assert!(!is_tao_paint_assert(""));
    }
}

fn main() {
    // Computer Use helper mode (batch 3): this process is only a driver host —
    // no window, no lock, no event loop. Must run before the single-instance
    // check: the main process spawns us while holding the lock itself.
    #[cfg(target_os = "windows")]
    if std::env::args().any(|arg| arg == "--marionette-computer-helper") {
        std::process::exit(computer::helper::run_helper());
    }

    // Headless health check (--doctor / --doctor --json), driven by
    // tools\doctor.bat. No window, no instance lock, no engine: it has to run
    // before the single-instance / WebView2 / writable-dir gates, because those
    // are exactly what it reports on.
    if std::env::args().any(|arg| arg == "--doctor") {
        std::process::exit(doctor::run_cli());
    }

    // UI language for Rust-side user-visible strings (native dialogs,
    // Telegram bot texts, command errors) before anything can show one.
    loc::init_from_disk();

    // Before any WebView host is created — native dialog if runtime missing.
    webview2_gate::ensure_or_exit();

    // The global data dir holds the instance lock, the dev diary and every
    // session. When it is not writable the single-instance check below cannot
    // open the lock, the app concludes another instance owns it and exits 0
    // with no window, no log line and no dialog — indistinguishable from "the
    // exe does nothing". That is what Windows file permissions produce when the
    // process runs with restricted rights (a sandbox token, or an image whose
    // mandatory integrity label is Low): writes to %USERPROFILE%\.marionette are
    // denied while reads still succeed, so only a write probe can see it.
    if let Err(err) = app_paths::ensure_global_dir_writable() {
        data_dir_gate::prompt_and_exit(&err);
    }

    // Explorer "Open Marionette here" / CLI: resolve folder before UI starts.
    let open_path = shell_integration::parse_open_path_from_args().unwrap_or_else(|message| {
        debug_log::append("shell", "error", "", "invalid launch path", Some(&message));
        eprintln!("{message}");
        std::process::exit(2);
    });
    if let Some(ref p) = open_path {
        debug_log::append("shell", "info", "", "launch with --open-path", Some(p));
    }

    // Single instance: a second start hands the path to the running UI and exits.
    match shell_integration::acquire_single_instance_or_handoff(open_path.as_deref()) {
        Ok(true) => {}
        Ok(false) => std::process::exit(0),
        Err(err) => {
            debug_log::append("shell", "error", "", "open-path handoff failed", Some(&err));
            eprintln!("{err}");
            std::process::exit(1);
        }
    }
    shell_integration::set_launch_open_path(open_path);

    // A panic anywhere else should still leave a trace in the dev diary.
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Non-blocking: the panicking thread may already hold the log lock.
        debug_log::append_from_panic_hook(&info.to_string());

        // tao#1140 / tauri#14088: WebView2 redraw races the thread-event-target
        // window's WM_PAINT flush and trips
        // `assert!(flush_paint_messages(..))` in tao 0.35.x
        // (`platform_impl/windows/event_loop.rs`, "assertion failed:
        // flush_paint_messages"). The upstream fix landed in tao 0.36.0
        // (window subclassing removed, #1231) but tauri 2.11.5 still pins
        // tao 0.35, so this can still fire on release builds — where
        // `panic = "abort"` would otherwise turn it into a hard crash
        // (0xc0000409 in the Application event log) instead of an exit.
        //
        // If we are at that assert, the WebView2 host is already tearing
        // down and tao re-raises the payload via `panic::resume_unwind` on
        // the message loop, after which unwinding crosses the `extern
        // "system"` callback boundary and aborts the process regardless of
        // this hook. Exiting here, before that second raise, is the only
        // chance to go out clean: same visible outcome (window closes),
        // no crash dialog, no WER bucket, no "stopped responding" report.
        // Deliberately nothing else in here — no state to flush, no locks
        // to take: the panicking thread may hold them, and any Win32 or
        // process work can re-enter the very paint race that just tripped.
        let message = info.to_string();
        if is_tao_paint_assert(&message) {
            std::process::exit(0);
        }

        previous_hook(info);
    }));

    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // WebView2 ProcessFailed → Reload（主窗 + 撕出小窗）；心跳看门狗在 setup。
        .plugin(webview_recovery::plugin())
        .setup(|app| {
            use tauri::Manager;
            // Bundled global skills (e.g. ```spec card authoring): seed once,
            // never overwrite a user skill, never resurrect a deleted one.
            if let Err(err) = bundled_skills::seed_all() {
                debug_log::append(
                    "plugins",
                    "warn",
                    "",
                    "seed bundled skills failed",
                    Some(&err),
                );
            }
            spawn_main_thread_watchdog(app.handle().clone());
            webview_recovery::spawn_watchdog(app.handle().clone());
            // Antigravity（agy_acp_server）的 per-launch scratch：清掉上次
            // 崩溃留下的 %TEMP% 重定向目录（>24h 视为孤儿；新鲜的不碰，
            // 可能还属于交接过来的会话）。
            antigravity_support::sweep_stale_scratch();
            // Chief（远程首席助理）：启动恢复（失联任务标 interrupted）+
            // 心跳线程。mode=off 时心跳第一行即返回，零开销。
            chief::commands::bootstrap_chief(app.handle());
            links::start(app.handle());
            // M0 真机探针：MARIONETTE_CHIEF_PROBE="agentId|cwd|prompt" 时
            // 自动跑一轮后端驱动探针（报告写 dev.log）；未设 = 零行为。
            chief::probe::maybe_run_env_probe(app.handle().clone());
            // M1 管线端到端：MARIONETTE_CHIEF_E2E_TASK / E2E_INBOUND（同上，
            // 未设 = 零行为）。
            chief::probe::maybe_run_env_e2e(app.handle().clone());
            // Computer Use 的全局停止键：Ctrl+Alt+Shift+S 撤销全部共享并杀
            // driver。注册失败（被占用）只警告——共享仍可从面板停止。
            {
                use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
                if let Err(error) = app.global_shortcut().on_shortcut(
                    "Ctrl+Alt+Shift+S",
                    |app, _shortcut, event| {
                        if event.state() == ShortcutState::Pressed {
                            computer::stop_shortcut_pressed(app);
                        }
                    },
                ) {
                    debug_log::append(
                        "computer",
                        "warn",
                        "",
                        "global stop shortcut not registered (key taken?)",
                        Some(&format!("{error}")),
                    );
                }
            }
            // 文字/链接拖放：vendor wry 补丁的钩子 → marionette-drag-text 事件。
            drag_text::init(app.handle());
            // Browser tab surfaces are created lazily on first `browser_open_tab`
            // (run_on_main_thread → create_surface → build_surface, the same path
            // 2nd+ tabs already take). We deliberately do NOT prewarm at startup:
            // an eager about:blank child webview keeps a whole second WebView2
            // process group (browser-profiles) resident for the entire process
            // lifetime even if no tab is ever opened (2026-11-06). First-tab
            // creation is "fresh WebContext + in-event-loop build" — a shape §9
            // of docs/plans/plan-browser-computer-use.md flagged as slightly riskier
            // than reusing one; if that ever freezes, the documented fallback
            // is restoring a startup prewarm pool.
            // Test hook (no UI): MARIONETTE_AUTO_BROWSER_TAB=1 opens a browser
            // tab a moment after boot so E2E tooling can exercise the child
            // webview without clicking (tools/browser-tab-repro.py).
            if std::env::var_os("MARIONETTE_AUTO_CU_CHECK").is_some() {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(6));
                    use tauri::Emitter;
                    let _ = app_handle.emit("marionette-dev-cu-check", ());
                });
            }
            if std::env::var_os("MARIONETTE_AUTO_BROWSER_TAB").is_some() {
                let app_handle = app.handle().clone();
                let no_activate = std::env::var_os("MARIONETTE_BROWSER_NO_ACTIVATE").is_some();
                let url = std::env::var("MARIONETTE_AUTO_BROWSER_URL")
                    .ok()
                    .filter(|value| !value.trim().is_empty());
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    use tauri::Emitter;
                    let _ = app_handle.emit(
                        "marionette-dev-open-browser",
                        serde_json::json!({ "noActivate": no_activate, "url": url }),
                    );
                });
            }
            acp::spawn_pipeline_watchdog();
            // Engine progress/state events are emitted from its background
            // threads — they need an app handle kept for the process lifetime.
            engine::set_app_handle(app.handle().clone());
            // Council:崩溃/退出残留的运行态 run 置 Paused(用户可 resume)。
            council::orchestrator::recover_orphaned_runs(
                &council::orchestrator::CouncilEventEmitter::new(Some(app.handle().clone())),
            );
            // Telegram 远程桥：只读配置 + 起 worker 线程（无 token 时全空转）。
            // try_state：状态缺失时跳过（不 panic——release 是 panic=abort）。
            if let Some(state) = app.try_state::<AppState>() {
                telegram_remote::start(app.handle().clone(), state.acp.clone());
            } else {
                crate::debug_log::append(
                    "telegram",
                    "warn",
                    "",
                    "AppState missing at setup — telegram remote not started",
                    None,
                );
            }
            // Keep Explorer menu pointing at this portable exe (moves / rebuilds).
            if let Err(err) = shell_integration::register_context_menu() {
                debug_log::append(
                    "shell",
                    "warn",
                    "",
                    "register Explorer context menu failed",
                    Some(&err),
                );
            }
            shell_integration::spawn_pending_open_watcher(app.handle().clone());
            // DSH 跨用桥已改成 per-spawn bundle（--bundle），不再写
            // ~/.dsh/cordis.patch.yml。旧版本留下的 llm-pi-ai 托管块必须一次性
            // 清掉：它在 home 层，会整条盖住用户在 dsh Web 里配的 provider，并
            // 让 Web 的保存校验一直报 "overridden by a home patch"。删前备份。
            match dsh_bridge::migrate_legacy_home_patch() {
                Ok(true) => debug_log::append(
                    "bridge",
                    "info",
                    "",
                    "removed legacy llm-pi-ai block from dsh home patch",
                    None,
                ),
                Ok(false) => {}
                Err(err) => debug_log::append(
                    "bridge",
                    "warn",
                    "",
                    "legacy dsh home-patch cleanup failed",
                    Some(&err),
                ),
            }
            // Retired auto routes are still removed. A project off the shelf
            // retains its routes without keeping the engine awake.
            model_bridge::drop_auto_bindings();
            model_bridge::reconcile_binding_visibility();
            // Delivery journal (2026-12-06): files from the previous app run
            // belong to a seq space that no longer exists. Startup is the only
            // moment no session is journaled yet. Escape hatch:
            // MARIONETTE_DISABLE_ACP_JOURNAL=1 turns the journal off entirely.
            if std::env::var_os("MARIONETTE_DISABLE_ACP_JOURNAL").is_some() {
                acp_journal::set_enabled(false);
            }
            acp_journal::clear_previous_run();
            // Startup is the only safe moment: no session exists yet, so an
            // upgrade cannot replace a binary an agent is mid-turn on.
            commands::auto_update_agents_in_background();
            // 懒启动（2026-11-06 用户定案：不用模型共享就不启动引擎）：
            // 便携版内嵌种子照旧离线落位（磁盘操作，不起进程）；仅当存在
            // 引擎模型绑定（与 30 分钟空闲回收同一个信号）才拉起 serve——
            // 纯 GPT/codex 用户引擎零进程。显式入口（网关按钮 / 绑定引擎
            // 模型 / 跨用 agent spawn / council）照旧能拉起，失败只落日志。
            if let Err(error) = engine::startup_lazy() {
                debug_log::append(
                    "engine",
                    "warn",
                    "",
                    "engine lazy startup at launch failed",
                    Some(&error),
                );
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::{Emitter, Manager};
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    // NEVER let WebView2 tear down through the normal close path
                    // on Windows — tao 0.35.3 asserts in flush_paint_messages
                    // (tao#1180 / tauri#14088) and the process dies with 101.
                    //
                    // Main / last window → stop agents and process::exit.
                    // Detached dialog windows → hide only (reuse on next pop-out).
                    // Destroy is deferred until process exit, which skips orderly
                    // WebView teardown and avoids the paint assert.
                    api.prevent_close();
                    let label = window.label().to_string();
                    // The actionable attention popup is a reusable helper,
                    // not a detached session shell. Keep it hidden (and never
                    // let it trigger process exit or detached-window events).
                    if label == crate::attention_popup::WINDOW_LABEL {
                        for webview in window.webviews() {
                            let _ = webview.hide();
                        }
                        let _ = window.hide();
                        return;
                    }
                    let is_main = label == "main";
                    // Count windows that are still visible — hidden detached
                    // shells should not keep the app "alive" alone.
                    let visible = window
                        .app_handle()
                        .webview_windows()
                        .values()
                        .filter(|w| w.label() != crate::attention_popup::WINDOW_LABEL)
                        .filter(|w| w.is_visible().unwrap_or(true))
                        .count();
                    // 2026-10-31 定稿：× 行为由 Ctrl K 面板选择（默认直接退出；
                    // 「后台常驻」= × 隐藏主窗，引擎/会话继续跑）。后台分支由
                    // Rust 直接 hide（webview 级先行，配对 TrySuspend 补丁；二次
                    // 启动交接负责唤回）——不再经前端交接，前端冻死也拦不住关窗，
                    // 也就不需要交接看门狗。贴边与关闭解耦（专属按钮 + 拖拽吸附）。
                    let background = window_support::background_mode_enabled();
                    if (is_main || visible <= 1) && !background {
                        window_support::request_quit(window.app_handle(), None);
                    } else if is_main {
                        use tauri::Manager as _;
                        if let Some(main) = window.app_handle().get_webview_window("main") {
                            #[cfg(not(target_os = "windows"))]
                            let _ = main.as_ref().hide();
                            let _ = main.hide();
                            #[cfg(target_os = "windows")]
                            window_suspend::defer(window.app_handle());
                        }
                        crate::debug_log::append(
                            "window",
                            "info",
                            "",
                            "hid main window (background residency)",
                            Some("relaunch or tray handoff brings it back; quit via the palette"),
                        );
                    } else {
                        if window_support::retry_before_hiding(window.app_handle(), &label) {
                            return;
                        }
                        // Webview-level hide first: arms WebView2
                        // suspension for the hidden stay (vendor/wry
                        // patch). The frontend re-show paths
                        // (openDetachedSessionWindow) lift it again.
                        for webview in window.webviews() {
                            let _ = webview.hide();
                        }
                        let _ = window.hide();
                        // Frontend reaper blanks excess hidden shells (memory).
                        // Detached SPA flushes transcript then releases ACP
                        // ownership — do not steal the stream here or main
                        // would rewrite JSONL from an empty in-memory rail.
                        let _ = window
                            .app_handle()
                            .emit("marionette-detached-hidden", &label);
                        crate::debug_log::append(
                            "window",
                            "info",
                            "",
                            &format!("hid detached window `{label}` (no WebView destroy)"),
                            Some("avoids tao#1180 paint assert on secondary close"),
                        );
                    }
                }
                // Safety net if something still destroys a window without
                // CloseRequested. Never try to paint/teardown here — hand the
                // exit to the shared shutdown path so agents don't orphan
                // (a bare exit(0) here used to skip stop_all entirely).
                tauri::WindowEvent::Destroyed => {
                    // A transient popup must never decide whether the app
                    // exits; the main window owns that lifecycle.
                    if window.label() == crate::attention_popup::WINDOW_LABEL {
                        return;
                    }
                    if let Some(id) = crate::acp::session_id_from_detached_label(window.label()) {
                        crate::acp::set_detached_visible(id, false);
                    }
                    let app = window.app_handle();
                    let any_visible = app
                        .webview_windows()
                        .values()
                        .any(|w| w.is_visible().unwrap_or(false));
                    if window.label() == "main" || !any_visible {
                        shutdown_and_exit(&app);
                    }
                }
                // X6：主窗最小化 → webview 级 hide（TrySuspend）；还原 → show。
                // 只碰 webview 层，不动窗口本身（最小化的窗口 hide 会有奇怪的
                // 任务栏行为）。严格成对：MINIMIZE_SUSPENDED 记账。
                #[cfg(target_os = "windows")]
                tauri::WindowEvent::Resized(_) => {
                    if window.label() == "main" {
                        use std::sync::atomic::Ordering;
                        let minimized = window.is_minimized().unwrap_or(false);
                        let suspended = MINIMIZE_SUSPENDED.load(Ordering::Acquire);
                        if minimized {
                            if !suspended {
                                window_suspend::defer(window.app_handle());
                            }
                        } else {
                            window_suspend::cancel();
                            if suspended {
                                if let Some(main) = window.app_handle().get_webview_window("main") {
                                    let _ = main.as_ref().show();
                                    // Resume alone does not restore WebView2 keyboard focus.
                                    let _ = main.as_ref().set_focus();
                                }
                                MINIMIZE_SUSPENDED.store(false, Ordering::Release);
                                crate::debug_log::append(
                                    "window", "info", "", "main window restored: webview resumed", None,
                                );
                            }
                        }
                    }
                }
                // Belt and braces for a missed Resized: focus implies restored.
                // Check-then-clear (never swap first): clearing while still
                // minimized would orphan the suspended state → white screen.
                #[cfg(target_os = "windows")]
                tauri::WindowEvent::Focused(focused) => {
                    use std::sync::atomic::Ordering;
                    if *focused {
                        desktop_notify::schedule_clear_on_focus(window.app_handle());
                    }
                    if *focused
                        && window.label() == "main"
                        && MINIMIZE_SUSPENDED.load(Ordering::Acquire)
                        && !window.is_minimized().unwrap_or(false)
                    {
                        MINIMIZE_SUSPENDED.store(false, Ordering::Release);
                        if let Some(main) = window.app_handle().get_webview_window("main") {
                            let _ = main.as_ref().show();
                            // 同 Resized 还原分支：MoveFocus 修 WebView2 键盘焦点
                            // 错位（2026-11-13 实锤的「点得着打不了字」）。
                            let _ = main.as_ref().set_focus();
                        }
                        crate::debug_log::append(
                            "window",
                            "info",
                            "",
                            "main window focused: webview resumed (fallback path)",
                            None,
                        );
                    }
                }
                // Belt and braces wildcard: on Windows the remaining
                // WindowEvent variants (Moved / ThemeChanged / DragDrop / …)
                // land here; exhaustive matching is not worth the cfg games.
                _ => {}
            }
        })
        .manage(storage::live_shelf::Subscriptions::default())
        .manage(AppState {
            storage: Mutex::new(StorageService::new().unwrap_or_else(|error| {
                // panic=abort 下 expect 是「无对话框静默退出」；与 data_dir_gate
                // 同款哲学：写 dev.log 再弹原生对话框，用户看得见失败。
                crate::debug_log::append(
                    "bootstrap",
                    "error",
                    "",
                    "failed to initialize Marionette storage",
                    Some(&error),
                );
                crate::data_dir_gate::prompt_and_exit(&crate::ts!(
                    "Marionette 无法初始化存储：{error}",
                    "Marionette could not initialize storage: {error}"
                ));
            })),
            acp: AcpService::new(),
            reviews: storage::removal::Reviews::default(),
        })
        .invoke_handler(tauri::generate_handler![
            loc::set_ui_locale,
            usage_store::usage_ledger_load,
            usage_store::usage_ledger_save,
            usage_store::usage_session_append,
            usage_store::usage_session_read,
            desktop_notify::desktop_notify_set_enabled, desktop_notify::desktop_notify_set_prefs,
            desktop_notify::desktop_notify_clear,
            attention_popup::attention_popup_state,
            attention_popup::attention_popup_respond,
            attention_popup::attention_popup_focus,
            usage_backfill::usage_backfill_scan,
            usage_backfill::usage_grok_composition,
            commands::list_projects,
            commands::list_providers,
            commands::navigate_webview,
            commands::add_project,
            commands::take_launch_open_path,
            shell_integration::take_pending_open_path,
            commands::get_default_folder,
            commands::open_here,
            commands::create_chat_session,
            commands::pick_folder,
            commands::save_text_file,
            commands::pick_files,
            storage::removal::preview_project_removal,
            storage::removal::cancel_project_removal,
            storage::removal::delete_project,
            commands::reorder_projects,
            commands::set_project_shelf,
            commands::list_agents,
            commands::list_custom_agents,
            commands::add_custom_agent,
            commands::remove_custom_agent,
            commands::fetch_acp_registry,
            commands::list_agent_commands,
            commands::agent_preflight,
            commands::install_agent,
            commands::agent_versions,
            commands::list_sessions,
            storage::live_shelf::watch_session_indexes,
            storage::live_shelf::inspect_session_index,
            commands::refresh_external_sessions,
            commands::create_session,
            spaces::commands::project_spaces,
            spaces::commands::space_change,
            spaces::commands::space_from_session,
            spaces::commands::space_draft,
            spaces::instructions::space_read_instructions,
            spaces::commands::create_space_session,
            commands::create_child_session,
            commands::update_session_agent,
            commands::update_session_prefs,
            commands::update_session_label,
            commands::set_session_pinned,
            commands::set_session_muted,
            commands::update_session_status,
            commands::set_session_presentation,
            commands::transcript_search,
            commands::keep_awake_set,
            commands::keep_awake_status,
            commands::set_detached_session_owner,
            commands::delete_session,
            commands::write_transcript,
            commands::load_transcript,
            commands::probe_agent_auth,
            commands::memory_get,
            commands::memory_add,
            commands::memory_update,
            commands::memory_restore,
            commands::memory_pin,
            commands::memory_delete,
            commands::memory_set_entry_enabled,
            commands::memory_import_preview,
            commands::memory_distill_preview,
            commands::memory_distill_routes,
            commands::memory_distill,
            commands::start_agent_login,
            commands::agent_switch_account,
            commands::start_grok_update,
            commands::start_acp_session,
            commands::acp_replay_events,
            commands::settle_stale_sessions,
            commands::send_acp_prompt,
            commands::set_stream_interests,
            commands::read_image_data_url,
            commands::seen_image_thumbnail,
            commands::image_preview,
            commands::save_pasted_image,
            commands::save_pasted_text,
            commands::clipboard_files,
            commands::cancel_acp_session,
            commands::stop_acp_session,
            commands::trim_session_working_set,
            commands::list_acp_terminals,
            commands::list_acp_terminal_outputs,
            commands::kill_acp_terminal,
            commands::get_session_capabilities,
            commands::codex_goal_control,
            commands::update_acp_session,
            commands::append_debug_log,
            commands::report_ui_frames,
            commands::debug_log_path,
            diagnostics::save_diagnostic_report,
            diagnostics::build_diagnostic_bundle,
            commands::probe_provider_usage,
            commands::probe_acp_billing,
            commands::generate_handoff,
            commands::get_changed_files,
            commands::get_current_branch,
            commands::get_file_diff,
            commands::restore_turn_files,
            commands::begin_workspace_snapshot,
            commands::end_workspace_snapshot,
            commands::discard_workspace_snapshot,
            commands::respond_acp_permission,
            commands::respond_acp_question,
            commands::respond_acp_plan_approval,
            commands::check_app_update,
            commands::download_app_update,
            commands::apply_app_update_and_relaunch,
            commands::scan_project_context,
            commands::scan_global_context,
            commands::mcp_server_set_enabled,
            commands::set_project_context_enabled,
            commands::project_context_prompt,
            commands::list_todos,
            commands::save_todos,
            commands::check_outside_project_paths,
            commands::grant_workspace_root,
            commands::list_workspace_roots,
            commands::revoke_workspace_root,
            commands::save_provider_key,
            commands::delete_provider_key,
            commands::upsert_provider_meta,
            commands::bridge_scan,
            commands::bridge_list_entries,
            commands::bridge_add_key,
            commands::bridge_delete_entry,
            commands::bridge_list_models,
            commands::engine_model_images,
            commands::bridge_add_custom_provider,
            commands::bridge_update_custom_provider,
            commands::model_library_scan,
            commands::model_library_family_models,
            commands::model_library_check_source,
            commands::model_library_probe_custom,
            commands::model_library_set_environment,
            commands::model_library_preferences,
            commands::model_library_save_preferences,
            commands::model_library_set_subscription_share,
            commands::bridge_bind,
            commands::bridge_get_binding,
            commands::engine_status,
            commands::engine_enable,
            commands::engine_quota,
            commands::engine_stop,
            commands::engine_check_update,
            commands::engine_update,
            commands::engine_preference_get,
            commands::engine_preference_set,
            commands::engine_restore_factory,
            commands::get_proxy_config,
            commands::set_proxy_config,
            commands::test_proxy,
            commands::telegram_remote_status,
            commands::telegram_remote_save,
            commands::telegram_remote_accept_pairing,
            commands::telegram_remote_dismiss_pairing,
            commands::telegram_remote_reset_pairing,
            commands::telegram_remote_ack,
            commands::telegram_remote_result,
            chief::probe::chief_probe_drive,
            chief::probe::chief_probe_stop,
            chief::probe::chief_probe_replay,
            chief::commands::chief_tasks_list_all,
            chief::commands::chief_stop_all,
            chief::commands::chief_task_events,
            chief::commands::chief_task_cancel,
            chief::commands::chief_task_resume,
            chief::commands::chief_task_send,
            chief::commands::chief_tee_replay,
            chief::commands::chief_tee_consume,
            chief::commands::chief_tee_cursor,
            chief::commands::chief_tee_health,
            chief::commands::chief_tee_replay_segment,
            chief::staff_commands::chief_staff_project_limits,
            chief::staff_commands::chief_staff_list,
            chief::staff_commands::chief_staff_save,
            chief::staff_commands::chief_staff_delete,
            chief::staff_commands::chief_staff_ensure_session,
            chief::staff_commands::chief_staff_set_paused,
            chief::staff_commands::chief_staff_memory,
            chief::staff_commands::chief_staff_memory_write,
            chief::staff_commands::chief_staff_memory_resolve_proposal,
            chief::staff_commands::chief_staff_memory_forget,
            chief::staff_commands::chief_commitments_list,
            chief::staff_commands::chief_commitment_add,
            chief::staff_commands::chief_commitment_complete,
            open_target::resolve_link_target,
            open_target::open_external,
            open_target::reveal_in_file_manager,
            open_target::read_doc_file,
            open_target::save_doc_file,
            browser::browser_open_tab,
            browser::browser_close_tabs_for_session,
            browser::browser_set_tab_pinned,
            browser::browser_claim_tab,
            browser::browser_touch_tab,
            browser::browser_cleanup_idle_tabs,
            browser::browser_probe_loopback_url,
            browser::browser_close_tab,
            browser::browser_navigate_tab,
            browser::browser_set_tab_bounds,
            browser::browser_set_tab_visible,
            browser::browser_list_tabs,
            browser::browser_debug_state,
            browser::browser_debug_snapshot,
            browser::browser_debug_probe,
            browser::browser_share_tab,
            browser::browser_pick_set,
            browser::browser_pick_clear,
            browser::browser_pick_finalize,
            browser::browser_pick_resolve,
            browser::browser_find,
            browser::browser_viewport_set,
            browser::browser_viewport_reset,
            browser::browser_permission_respond,
            browser::browser_handoff_respond,
            links::links_list,
            links::link_create,
            links::link_update,
            links::link_remove,
            links::link_take_pending,
            links::link_prepare_send,
            links::link_note_ask,
            delegation::delegation_enabled,
            delegation::set_delegation_enabled,
            delegation_routing::delegation_routing_settings,
            delegation_routing::save_delegation_routing_settings,
            delegation::delegation_rollback_task,
            delegation::delegation_cancel_task,
            delegation::delegation_interrupt_task,
            delegation::delegation_budget_action,
            delegation::delegation_send_task,
            browser::set_session_approval,
            computer::computer_install_driver,
            computer::computer_list_shareable,
            computer::computer_capture_window,
            computer::computer_snapshot_window,
            computer::computer_share,
            computer::computer_revoke_all,
            window_support::set_background_mode,
            window_support::quit_app,
            window_support::mark_transcript_unsaved,
            commands::load_transcript_window,
            commands::append_transcript_events,
            memos::memo_list,
            memos::memo_save_paths,
            memos::memo_save_text,
            memos::memo_update,
            memos::memo_delete,
            plugins::plugins_list,
            plugins::plugins_add,
            plugins::plugins_remove,
            plugins::plugins_set_enabled,
            plugins::plugins_probe,
            plugins::skills_list,
            plugins::skill_install,
            plugins::skill_remove,
            plugins::skill_set_enabled,
            commands::council_create,
            commands::council_list_runs,
            commands::council_get_run,
            commands::council_cancel_run,
            commands::council_pause_run,
            commands::council_resume_run,
            commands::council_approve_plan,
            commands::council_resolve_approval,
            commands::council_delete_run,
            commands::council_list_models,
            commands::council_probe_models,
            commands::council_auto_formation,
            cheap_text::cheap_text_settings_get,
            cheap_text::cheap_text_settings_set,
            cheap_text::cheap_text_catalog,
            cheap_text::cheap_text_generate,
            cheap_text::cheap_text_generate_title,
            cheap_text::enhance::cheap_text_enhance
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|error| {
            crate::debug_log::append(
                "bootstrap",
                "error",
                "",
                "tauri run failed",
                Some(&error.to_string()),
            );
            crate::data_dir_gate::prompt_and_exit(&crate::ts!(
                "Marionette 启动失败：{error}",
                "Marionette failed to start: {error}"
            ));
        });
}
