//! WebView2 freezes pending promises on TrySuspend. A cold agent handshake
//! can finish in Rust while the UI still needs to send the actual prompt.
//! Only check when the main window would be suspended, never on a normal send.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

use crate::MINIMIZE_SUSPENDED;
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn cancel() {
    GENERATION.fetch_add(1, Ordering::Relaxed);
}

pub fn defer(app: &AppHandle) {
    let ticket = GENERATION.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    let app = app.clone();
    // Never wait for a renderer callback on the UI thread. An unresponsive
    // renderer is left alone so that the existing recovery path can run.
    tauri::async_runtime::spawn_blocking(move || {
        let Some(main) = app.get_webview_window("main") else {
            return;
        };
        let start = Instant::now();
        while ticket == GENERATION.load(Ordering::Relaxed) {
            let (tx, rx) = mpsc::channel();
            if main
                .eval_with_callback(
                    "globalThis.__marionettePreparingPrompt === true",
                    move |result| {
                        let _ = tx.send(result);
                    },
                )
                .is_err()
            {
                return;
            }
            match rx.recv_timeout(Duration::from_secs(2)).as_deref() {
                Ok("false") => break,
                // A permission dialog may legitimately need the user to come
                // back. Bound the polling lifetime without freezing a send.
                Ok("true") if start.elapsed() < Duration::from_secs(240) => {
                    std::thread::sleep(Duration::from_millis(400));
                }
                _ => return,
            }
        }
        let _ = app.run_on_main_thread(move || {
            if ticket != GENERATION.load(Ordering::Relaxed)
                || MINIMIZE_SUSPENDED.load(Ordering::Acquire)
            {
                return;
            }
            let minimized = main.is_minimized().unwrap_or(false);
            if !minimized && main.is_visible().unwrap_or(true) {
                return;
            }
            if main.as_ref().hide().is_ok() {
                // The tray handoff has its own paired webview show.
                MINIMIZE_SUSPENDED.store(minimized, Ordering::Release);
                crate::debug_log::append(
                    "window",
                    "info",
                    "",
                    if minimized {
                        "main window minimized: webview suspended (TrySuspend)"
                    } else {
                        "hidden main window: webview suspended (TrySuspend)"
                    },
                    None,
                );
            }
        });
    });
}
