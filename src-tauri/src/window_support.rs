//! Window residence and explicit quit support.
//!
//! The Ctrl K close setting chooses whether the main window exits or hides
//! to the tray. Rust owns the CloseRequested branch so a frozen frontend cannot
//! block hiding; every webview-level hide/show stays paired for TrySuspend.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

// Only confirmed transcript write failures prompt on exit. Nothing on the
// normal close path waits for a renderer or tries to destroy a WebView.
#[derive(Default)]
struct SaveFailures {
    sessions: std::collections::BTreeSet<String>,
    revision: u64,
}

#[derive(Clone, serde::Serialize)]
struct UnsavedExit {
    revision: u64,
    sessions: Vec<String>,
}

impl SaveFailures {
    fn note(&mut self, session: &str, saved: bool) {
        let changed = if saved {
            self.sessions.remove(session)
        } else {
            self.sessions.insert(session.to_owned())
        };
        if changed {
            self.revision = self.revision.saturating_add(1);
        }
    }

    fn prompt(&self, confirmed: Option<u64>) -> Option<UnsavedExit> {
        if self.sessions.is_empty() || confirmed == Some(self.revision) {
            return None;
        }
        Some(UnsavedExit {
            revision: self.revision,
            sessions: self.sessions.iter().cloned().collect(),
        })
    }
}

static SAVE_FAILURES: std::sync::LazyLock<Mutex<SaveFailures>> =
    std::sync::LazyLock::new(|| Mutex::new(SaveFailures::default()));

pub(crate) fn note_transcript_save(session: &str, saved: bool) {
    if let Ok(mut failures) = SAVE_FAILURES.lock() {
        failures.note(session, saved);
    }
}

/// Loading a missing prefix can prevent even starting a transcript write.
/// Only the failing path needs this notification. A successful write clears it.
#[tauri::command]
pub fn mark_transcript_unsaved(session_id: String) {
    note_transcript_save(&session_id, false);
}

pub(crate) fn request_quit(app: &AppHandle, confirmed: Option<u64>) {
    use tauri::Emitter;
    let prompt = SAVE_FAILURES
        .lock()
        .ok()
        .and_then(|failures| failures.prompt(confirmed));
    if let Some(prompt) = prompt {
        show_main_window(app);
        let _ = app.emit_to("main", "marionette-unsaved-exit", prompt);
        return;
    }
    crate::shutdown_and_exit(app);
}

// A hidden detached renderer can be retired. Give it a chance to save its
// unsaved conversation before handing its ownership back to the main window.
pub(crate) fn retry_before_hiding(app: &AppHandle, label: &str) -> bool {
    use tauri::Emitter;
    let Some(id) = label.strip_prefix("detached-") else {
        return false;
    };
    let failed = SAVE_FAILURES
        .lock()
        .is_ok_and(|failures| failures.sessions.contains(id));
    if failed {
        // Even if the listener is currently being reattached, a failed
        // notification is not permission to discard the only live copy.
        let _ = app.emit_to(label, "marionette-retry-before-hide", id);
    }
    failed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_confirmation_is_scoped_to_the_set_of_failed_conversations() {
        let mut failures = SaveFailures::default();
        assert!(failures.prompt(None).is_none());
        failures.note("a", false);
        let first = failures.prompt(None).unwrap();
        assert_eq!(first.sessions, ["a"]);
        failures.note("a", false);
        failures.note("b", true);
        assert!(failures.prompt(Some(first.revision)).is_none());
        failures.note("b", false);
        let next = failures.prompt(Some(first.revision)).unwrap();
        assert_eq!(next.sessions, ["a", "b"]);
        failures.note("a", true);
        assert_eq!(failures.prompt(Some(next.revision)).unwrap().sessions, ["b"]);
        failures.note("b", true);
        assert!(failures.prompt(None).is_none());
        failures.note("a", false);
        assert!(failures.prompt(Some(first.revision)).is_some());
    }
}

static BACKGROUND_MODE: AtomicBool = AtomicBool::new(false);

/// 托盘句柄：TrayIcon 被 drop 即移除图标，用 Option 持有做「常驻开/关 ↔
/// 图标有/无」的生命周期（2026-10-31）。菜单文案取创建时刻的语言，切换
/// 语言后下次开常驻时重建生效——托盘是低频入口，不值得追着重译。
static TRAY: Mutex<Option<TrayIcon>> = Mutex::new(None);

/// Close-path branch: true → CloseRequested hides the main window, false → exit.
pub fn background_mode_enabled() -> bool {
    BACKGROUND_MODE.load(Ordering::Relaxed)
}

/// 唤回主窗：webview 级 show 先行（TrySuspend 配对红线——后台驻留的 hide
/// 走了 `as_ref().hide()`，只 show 窗口级会得到一个白屏窗），与
/// shell_integration 二次启动交接同款顺序。
fn show_main_window(app: &AppHandle) {
    use tauri::Manager as _;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.as_ref().show();
        let _ = main.show();
        if main.is_minimized().unwrap_or(false) {
            let _ = main.unminimize();
        }
        let _ = main.set_focus();
    }
}

fn tray_show(app: &AppHandle) {
    let mut guard = match TRAY.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if guard.is_some() {
        return;
    }
    let show_item = match MenuItem::with_id(
        app,
        "tray-show",
        crate::ts!("显示 Marionette", "Show Marionette"),
        true,
        None::<&str>,
    ) {
        Ok(item) => item,
        Err(error) => {
            crate::debug_log::append(
                "window",
                "warn",
                "",
                "tray menu item build failed",
                Some(&error.to_string()),
            );
            return;
        }
    };
    let quit_item = match MenuItem::with_id(
        app,
        "tray-quit",
        crate::ts!("退出", "Quit"),
        true,
        None::<&str>,
    ) {
        Ok(item) => item,
        Err(error) => {
            crate::debug_log::append(
                "window",
                "warn",
                "",
                "tray menu item build failed",
                Some(&error.to_string()),
            );
            return;
        }
    };
    let menu = match Menu::with_items(app, &[&show_item, &quit_item]) {
        Ok(menu) => menu,
        Err(error) => {
            crate::debug_log::append(
                "window",
                "warn",
                "",
                "tray menu build failed",
                Some(&error.to_string()),
            );
            return;
        }
    };
    let icon = app.default_window_icon().cloned();
    let builder = TrayIconBuilder::with_id("marionette-residency")
        .tooltip("Marionette")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|tray, event| {
            let app = tray.app_handle();
            if event.id() == "tray-quit" {
                request_quit(app, None);
            } else if event.id() == "tray-show" {
                show_main_window(app);
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    let builder = match icon {
        Some(icon) => builder.icon(icon),
        None => builder,
    };
    match builder.build(app) {
        Ok(tray) => {
            *guard = Some(tray);
        }
        Err(error) => {
            crate::debug_log::append(
                "window",
                "warn",
                "",
                "tray icon build failed",
                Some(&error.to_string()),
            );
        }
    }
}

fn tray_hide() {
    let mut guard = match TRAY.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    // drop 即移除托盘图标。
    *guard = None;
}

/// Mirror the close-path preference from the frontend.
/// 标志随进程重置，启动时同步一次。开着后台常驻 → 右下角托盘驻留（点击
/// 唤回 / 右键 退出）；关掉常驻 → 托盘移除。
#[tauri::command]
pub fn set_background_mode(app: AppHandle, enabled: bool) {
    BACKGROUND_MODE.store(enabled, Ordering::Relaxed);
    if enabled {
        tray_show(&app);
    } else {
        tray_hide();
    }
    crate::debug_log::append(
        "window",
        "info",
        "",
        "background mode toggled",
        Some(if enabled {
            "closing the main window now hides instead of exiting"
        } else {
            "closing the main window exits"
        }),
    );
}

/// Real exit from the UI: engine kill, stop agents, then exit.
#[tauri::command]
pub fn quit_app(app: AppHandle, confirmed_revision: Option<u64>) {
    request_quit(&app, confirmed_revision);
}
