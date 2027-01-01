//! Native desktop attention that survives a suspended WebView2.
//!
//! The UI's HTMLAudio path is fine while a window is awake, but Marionette
//! deliberately suspends the main WebView when it is minimized or hidden to
//! the tray. ACP keeps running on Rust threads, so reply/permission/question
//! notifications must be raised here instead of waiting for the frontend to
//! resume. The WAV files are the same assets the web UI ships.

use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Manager, UserAttentionType};

const BASE_TITLE: &str = "Marionette";
const DEDUPE: Duration = Duration::from_secs(1);
/// A focus change re-enters the Win32 paint loop. Never touch native window
/// chrome until the focus frame has fully settled (tao#1180 / tauri#14088).
const CLEAR_AFTER_FOCUS: Duration = Duration::from_millis(400);

static ENABLED: AtomicBool = AtomicBool::new(true);
// The 设置 → 通知 page (frontend `NotifyPrefs`); defaults reproduce the old
// single toggle until the frontend pushes its copy.
static SOUND: AtomicBool = AtomicBool::new(true);
static VOLUME: AtomicU8 = AtomicU8::new(100);
static TASKBAR: AtomicBool = AtomicBool::new(true);
static WHEN_FOCUSED: AtomicBool = AtomicBool::new(true);
static GROUP_DONE: AtomicBool = AtomicBool::new(true);
static GROUP_ACTION: AtomicBool = AtomicBool::new(true);
static GROUP_FAILURE: AtomicBool = AtomicBool::new(true);

fn default_volume() -> u8 {
    100
}

#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyPrefs {
    sound: bool,
    /// 0 = silent, 100 = full. Older frontends omit it; default full.
    #[serde(default = "default_volume")]
    volume: u8,
    taskbar: bool,
    when_focused: bool,
    done: bool,
    action: bool,
    failure: bool,
}

fn group_enabled(kind: Kind) -> bool {
    let flag = match kind {
        Kind::Reply => &GROUP_DONE,
        Kind::Permission | Kind::Question | Kind::Plan => &GROUP_ACTION,
        Kind::Error => &GROUP_FAILURE,
    };
    flag.load(Ordering::Acquire)
}
static CLEAR_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum Kind {
    Reply,
    Permission,
    Question,
    Plan,
    Error,
}

struct PendingAttention {
    window_label: String,
    previous_title: Option<String>,
    alert_title: String,
}

fn last_raised() -> &'static Mutex<HashMap<Kind, Instant>> {
    static VALUE: OnceLock<Mutex<HashMap<Kind, Instant>>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn pending_attention() -> &'static Mutex<Option<PendingAttention>> {
    static VALUE: OnceLock<Mutex<Option<PendingAttention>>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(None))
}

fn probe_turns() -> &'static Mutex<HashSet<String>> {
    static VALUE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 本轮是否出现过助手正文（agent_message_chunk）。没有 = 「agent 静默停了」：
/// 空回合或只跑工具就收尾，屏幕上没有任何可读内容，所以聚焦时也要响。
fn replied_turns() -> &'static Mutex<HashSet<String>> {
    static VALUE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 会话标题（通知正文里的会话名，旧前端实现就带）。`try_lock`：本函数跑在
/// ACP 派发线程上，storage 锁被占就放弃标题，绝不为一个通知等锁。
fn session_label(app: &AppHandle, session_id: &str) -> Option<String> {
    let state = app.try_state::<crate::AppState>()?;
    let storage = state.storage.try_lock().ok()?;
    let session = storage.find_session(session_id).ok().flatten()?;
    let label = compact_detail(&session.label);
    (!label.is_empty()).then_some(label)
}

/// Worker session origin, queried without waiting for the storage mutex.
/// This runs on the ACP dispatch path; a busy storage lock means "unknown"
/// and must not delay notifications or ACP delivery.
fn session_origin(app: &AppHandle, session_id: &str) -> Option<String> {
    let state = app.try_state::<crate::AppState>()?;
    let storage = state.storage.try_lock().ok()?;
    let session = storage.find_session(session_id).ok().flatten()?;
    session.origin
}

/// Whether the user muted this dialog (the session row's ⋯ menu, 2026-12-21).
/// Runs on the ACP dispatch path like `session_origin`: a busy storage lock
/// means "not muted" and must never delay a notification or ACP delivery.
fn session_muted(app: &AppHandle, session_id: &str) -> bool {
    let Some(state) = app.try_state::<crate::AppState>() else {
        return false;
    };
    let Ok(storage) = state.storage.try_lock() else {
        return false;
    };
    storage
        .find_session(session_id)
        .ok()
        .flatten()
        .and_then(|session| session.muted)
        .unwrap_or(false)
}

/// A muted dialog raises nothing for an alert-worthy event; bookkeeping
/// events (`session/update`, `process/ended`) keep their marks either way.
fn muted_suppresses(muted: bool, gate_kind: Option<&str>) -> bool {
    muted && gate_kind.is_some()
}

/// A turn completion belongs to the user-facing conversation only when it
/// is not a delegate child, a worker-origin session, or a cancelled turn.
fn should_notify_acp_turn(origin: Option<&str>, delegate_child: bool, stop_reason: &str) -> bool {
    !delegate_child && stop_reason != "cancelled" && !crate::delegation::is_worker_origin(origin)
}

fn with_label(label: Option<&str>, detail: &str) -> String {
    match label {
        Some(l) if detail.is_empty() => l.to_string(),
        Some(l) => format!("{l} · {detail}"),
        None => detail.to_string(),
    }
}

fn silent_turns() -> &'static Mutex<HashSet<String>> {
    static VALUE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn set_enabled(app: &AppHandle, enabled: bool) {
    ENABLED.store(enabled, Ordering::Release);
    if !enabled {
        clear_attention(app);
    }
}

pub fn mark_probe_turn(session_id: &str) {
    if let Ok(mut turns) = probe_turns().lock() {
        turns.insert(session_id.to_string());
    }
}

pub fn mark_silent_turn(session_id: &str) {
    if let Ok(mut turns) = silent_turns().lock() {
        turns.insert(session_id.to_string());
    }
}

pub fn clear_turn_marks(session_id: &str) {
    if let Ok(mut turns) = probe_turns().lock() {
        turns.remove(session_id);
    }
    if let Ok(mut turns) = silent_turns().lock() {
        turns.remove(session_id);
    }
    if let Ok(mut turns) = replied_turns().lock() {
        turns.remove(session_id);
    }
}

fn consume_suppressed_turn(session_id: &str) -> bool {
    let probe = probe_turns()
        .lock()
        .map(|mut turns| turns.remove(session_id))
        .unwrap_or(false);
    let silent = silent_turns()
        .lock()
        .map(|mut turns| turns.remove(session_id))
        .unwrap_or(false);
    probe || silent
}

/// Observe the single ACP event fan-out. This runs on the backend dispatcher,
/// independent of whether the target WebView is currently suspended.
pub fn observe_acp_event(
    app: &AppHandle,
    session_id: &str,
    target_window: &str,
    kind: &str,
    method: Option<&str>,
    data: &Value,
    delegate_child: bool,
) {
    let gate_kind = match method {
        Some("turn/complete") if kind == "error" => Some("task.failed"),
        Some("turn/complete") => Some("completed"),
        Some("permission/prompt") => Some("permission"),
        Some("question/prompt") => Some("question"),
        Some("plan/approval") => Some("plan"),
        _ => None,
    };
    if gate_kind.is_some_and(|gate| {
        !crate::chief::staff_commands::notification_would_allow(session_id, gate)
    }) {
        crate::debug_log::append("notify", "debug", session_id, "notification skipped by staff policy", gate_kind);
        clear_turn_marks(session_id);
        return;
    }
    // 用户静音了这个对话：不响、不闪任务栏（未读点由前端照旧显示）。
    if muted_suppresses(session_muted(app, session_id), gate_kind.as_deref()) {
        clear_turn_marks(session_id);
        return;
    }
    // Any surface answering / timing out a prompt dismisses the actionable
    // desktop popup for that request (UI card, Telegram button, or popup).
    if matches!(
        method,
        Some("permission/resolved")
            | Some("permission/timeout")
            | Some("question/resolved")
            | Some("question/timeout")
    ) {
        if let Some(request_id) = data.get("requestId").and_then(Value::as_str) {
            if crate::attention_popup::dismiss_for(app, request_id) {
                clear_attention(app);
            }
        }
    }
    let label = if matches!(
        method,
        Some("turn/complete")
            | Some("permission/prompt")
            | Some("question/prompt")
            | Some("plan/approval")
    ) {
        session_label(app, session_id)
    } else {
        None
    };
    let label = label.as_deref();
    match method {
        Some("session/update") => {
            if data
                .pointer("/params/update/sessionUpdate")
                .and_then(Value::as_str)
                == Some("agent_message_chunk")
            {
                if let Ok(mut turns) = replied_turns().lock() {
                    if !turns.contains(session_id) {
                        turns.insert(session_id.to_string());
                    }
                }
            }
        }
        Some("turn/complete") => {
            let replied = replied_turns()
                .lock()
                .map(|mut turns| turns.remove(session_id))
                .unwrap_or(false);
            let suppressed = consume_suppressed_turn(session_id);
            let stop_reason = data
                .get("stopReason")
                .and_then(Value::as_str)
                .unwrap_or("end_turn");
            let origin = session_origin(app, session_id);
            if suppressed || !should_notify_acp_turn(origin.as_deref(), delegate_child, stop_reason)
            {
                clear_turn_marks(session_id);
                return;
            }
            let failed = kind == "error" || matches!(stop_reason, "error" | "refusal");
            if failed {
                let detail = error_detail(data).unwrap_or_else(|| "Agent error".to_string());
                raise(
                    app,
                    target_window,
                    Kind::Error,
                    &with_label(label, &detail),
                    false,
                );
            } else if !replied {
                raise(
                    app,
                    target_window,
                    Kind::Reply,
                    &with_label(label, "agent stopped"),
                    true,
                );
            } else {
                raise(
                    app,
                    target_window,
                    Kind::Reply,
                    &with_label(label, "Reply ready"),
                    true,
                );
            }
        }
        Some("permission/prompt") => {
            let is_plan = data
                .get("planMarkdown")
                .map(|value| !value.is_null())
                .unwrap_or(false);
            if is_plan {
                raise(
                    app,
                    target_window,
                    Kind::Plan,
                    &with_label(label, "Plan ready for review"),
                    false,
                );
            } else {
                let detail = string_field(data, "detail")
                    .or_else(|| string_field(data, "title"))
                    .unwrap_or_else(|| "Permission required".to_string());
                raise(
                    app,
                    target_window,
                    Kind::Permission,
                    &with_label(label, &detail),
                    false,
                );
                if can_show_prompt(app, session_id, Kind::Permission) {
                    if let Some(request_id) = data.get("requestId").and_then(Value::as_str) {
                        let options = data.get("options").cloned().unwrap_or(Value::Null);
                        crate::attention_popup::show_permission(
                            app,
                            session_id,
                            request_id,
                            label,
                            &detail,
                            &options,
                        );
                    }
                }
            }
        }
        Some("question/prompt") => {
            let detail = data
                .pointer("/questions/0/question")
                .and_then(Value::as_str)
                .map(compact_detail)
                .or_else(|| string_field(data, "title"))
                .unwrap_or_else(|| "Agent has a question".to_string());
            raise(
                app,
                target_window,
                Kind::Question,
                &with_label(label, &detail),
                false,
            );
            if can_show_prompt(app, session_id, Kind::Question) {
                if let Some(request_id) = data.get("requestId").and_then(Value::as_str) {
                    crate::attention_popup::show_question(app, session_id, request_id, label, data);
                }
            }
        }
        Some("plan/approval") => {
            raise(
                app,
                target_window,
                Kind::Plan,
                &with_label(label, "Plan ready for review"),
                false,
            );
        }
        // A mid-turn process failure already emits `turn/complete(error)`, so
        // this is only bookkeeping. Idle CLI exits must not produce an alert.
        Some("process/ended") | Some("process/stopped") => clear_turn_marks(session_id),
        _ => {}
    }
}

/// Is any Marionette window the OS foreground window?
///
/// `window.is_focused()` alone is not trustworthy on Windows: after the
/// webview is suspended and resumed (minimize → TrySuspend → restore),
/// tao's host-focus flag can stay `false` for minutes while the user sits in
/// the window (2026-11-20). A notification raised on that stale signal paints
/// a yellow taskbar bar and the focus clear never runs, so the bar sticks.
/// The Win32 foreground window is the same truth the page's `document.hasFocus()`
/// sees, minus tao's bookkeeping.
fn app_in_foreground(app: &AppHandle) -> bool {
    app.webview_windows()
        .values()
        .filter(|window| window.label() != crate::attention_popup::WINDOW_LABEL)
        .any(|window| {
            let focused = window.is_focused().unwrap_or(false) || window_is_foreground(window);
            if !focused {
                return false;
            }
            // tao can retain its focused flag after minimize or hide-to-tray.
            // A suspended owner cannot accept an answer on behalf of its popup.
            foreground_candidate(focused, window.is_minimized().unwrap_or(false), window.is_visible().unwrap_or(true))
        })
}

fn foreground_candidate(focused: bool, minimized: bool, visible: bool) -> bool {
    focused && visible && !minimized
}

fn can_show_prompt(app: &AppHandle, session_id: &str, kind: Kind) -> bool {
    let enabled = ENABLED.load(Ordering::Acquire);
    let group = group_enabled(kind);
    let foreground = app_in_foreground(app);
    crate::debug_log::append(
        "notify", "debug", session_id, "popup decision",
        Some(&format!("enabled={enabled} group={group} foreground={foreground}")),
    );
    enabled && group && !foreground
}

#[cfg(windows)]
fn window_is_foreground(window: &tauri::WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let foreground = unsafe { GetForegroundWindow() };
    !foreground.is_null() && foreground as isize == hwnd.0 as isize
}

#[cfg(not(windows))]
fn window_is_foreground(_window: &tauri::WebviewWindow) -> bool {
    false
}

fn raise(
    app: &AppHandle,
    preferred_window: &str,
    kind: Kind,
    detail: &str,
    audible_when_focused: bool,
) {
    if !ENABLED.load(Ordering::Acquire) || !group_enabled(kind) || duplicate(kind) {
        return;
    }
    let sound = SOUND.load(Ordering::Acquire);

    if app_in_foreground(app) {
        if audible_when_focused && sound && WHEN_FOCUSED.load(Ordering::Acquire) {
            play_sound(kind);
        }
        return;
    }

    if sound {
        play_sound(kind);
    }
    if !TASKBAR.load(Ordering::Acquire) {
        return;
    }
    // Invalidate any delayed clear started by an earlier focus transition.
    CLEAR_GENERATION.fetch_add(1, Ordering::AcqRel);

    let Some(window) = attention_window(app, preferred_window) else {
        return;
    };
    let window_label = window.label().to_string();
    let title = format!("{} {detail} · {BASE_TITLE}", title_prefix(kind));
    let pending_previous = pending_attention().lock().ok().and_then(|pending| {
        pending
            .as_ref()
            .filter(|current| current.window_label == window_label)
            .map(|current| current.previous_title.clone())
    });
    let previous_title = pending_previous.unwrap_or_else(|| window.title().ok());
    let _ = window.set_title(&title);
    let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    let _ = window.set_progress_bar(ProgressBarState {
        status: Some(if kind == Kind::Error {
            ProgressBarStatus::Error
        } else {
            ProgressBarStatus::Paused
        }),
        progress: Some(100),
    });

    if let Ok(mut pending) = pending_attention().lock() {
        *pending = Some(PendingAttention {
            window_label: window_label.clone(),
            previous_title,
            alert_title: title,
        });
    }
    crate::debug_log::append(
        "notify",
        "info",
        "",
        "attention raised",
        Some(&format!("kind={kind:?} window={window_label}")),
    );
    ensure_chrome_watch(app);
}

fn duplicate(kind: Kind) -> bool {
    let now = Instant::now();
    let Ok(mut raised) = last_raised().lock() else {
        return false;
    };
    if raised
        .get(&kind)
        .is_some_and(|previous| now.duration_since(*previous) < DEDUPE)
    {
        return true;
    }
    raised.insert(kind, now);
    false
}

fn attention_window(app: &AppHandle, preferred_window: &str) -> Option<tauri::WebviewWindow> {
    if preferred_window != crate::attention_popup::WINDOW_LABEL {
        if let Some(window) = app.get_webview_window(preferred_window) {
            if window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
                return Some(window);
            }
        }
    }
    if let Some(main) = app.get_webview_window("main") {
        if main.is_visible().unwrap_or(false) || app.webview_windows().len() == 1 {
            return Some(main);
        }
    }
    app.webview_windows()
        .into_values()
        .find(|window| {
            window.label() != crate::attention_popup::WINDOW_LABEL
                && window.is_visible().unwrap_or(false)
        })
        .or_else(|| app.get_webview_window("main"))
}

/// Called from the native focus event. The delay is the crash guard noted in
/// `desktopNotify.ts`; the generation check makes a newer alert win the race.
pub fn schedule_clear_on_focus(app: &AppHandle) {
    if pending_attention()
        .lock()
        .map(|pending| pending.is_none())
        .unwrap_or(true)
    {
        return;
    }
    let generation = CLEAR_GENERATION.fetch_add(1, Ordering::AcqRel) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLEAR_AFTER_FOCUS);
        if generation != CLEAR_GENERATION.load(Ordering::Acquire) {
            return;
        }
        if app_in_foreground(&app) {
            clear_attention(&app);
            crate::attention_popup::dismiss_all(&app);
        }
    });
}

/// Backstop for the same reason the web UI polls: a raise can land after the
/// only focus event already fired, and tao can miss focus transitions across
/// minimize/restore. While Rust owns chrome, re-check the real foreground
/// window every few seconds and drop the bar once the user is back.
static CHROME_WATCHING: AtomicBool = AtomicBool::new(false);
const CHROME_POLL: Duration = Duration::from_secs(2);

fn ensure_chrome_watch(app: &AppHandle) {
    if CHROME_WATCHING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(CHROME_POLL);
        let pending = pending_attention()
            .lock()
            .map(|pending| pending.is_some())
            .unwrap_or(false);
        if !pending {
            CHROME_WATCHING.store(false, Ordering::Release);
            // A raise may have slipped in between the check and the store; if
            // so it already saw `true` and did not spawn, so take the watch on.
            let still_pending = pending_attention()
                .lock()
                .map(|pending| pending.is_some())
                .unwrap_or(false);
            if !still_pending || CHROME_WATCHING.swap(true, Ordering::AcqRel) {
                return;
            }
            continue;
        }
        if !app_in_foreground(&app) {
            continue;
        }
        // Same paint-settle guard as the focus handler: never touch native
        // chrome inside the focus transition.
        std::thread::sleep(CLEAR_AFTER_FOCUS);
        if app_in_foreground(&app) {
            clear_attention(&app);
            crate::attention_popup::dismiss_all(&app);
        }
    });
}

fn clear_attention(app: &AppHandle) {
    let pending = pending_attention()
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    let Some(pending) = pending else {
        return;
    };
    let Some(window) = app.get_webview_window(&pending.window_label) else {
        return;
    };
    if window.title().ok().as_deref() == Some(pending.alert_title.as_str()) {
        let _ = window.set_title(pending.previous_title.as_deref().unwrap_or(BASE_TITLE));
    }
    // Never call `request_user_attention(None)` here: on Windows/tao it can
    // re-enter the paint pump during focus and abort the process.
    let _ = window.set_progress_bar(ProgressBarState {
        status: None,
        progress: None,
    });
    crate::debug_log::append(
        "notify",
        "info",
        "",
        "attention cleared",
        Some(&format!("window={}", pending.window_label)),
    );
}

/// Clear native taskbar chrome immediately after a prompt is answered from the
/// actionable popup (or another surface that dismisses it). Unlike the focus
/// path, this is not running inside a native focus transition, so the delayed
/// paint-settle guard is unnecessary.
pub(crate) fn clear_attention_now(app: &AppHandle) {
    clear_attention(app);
}

fn title_prefix(kind: Kind) -> &'static str {
    match kind {
        Kind::Error => "⚠",
        Kind::Permission | Kind::Question | Kind::Plan => "!",
        Kind::Reply => "●",
    }
}

fn string_field(data: &Value, field: &str) -> Option<String> {
    data.get(field)
        .and_then(Value::as_str)
        .map(compact_detail)
        .filter(|value| !value.is_empty())
}

fn error_detail(data: &Value) -> Option<String> {
    string_field(data, "message")
        .or_else(|| {
            data.pointer("/error/message")
                .and_then(Value::as_str)
                .map(compact_detail)
        })
        .filter(|value| !value.is_empty())
}

fn compact_detail(value: &str) -> String {
    let normalized = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = normalized.chars();
    let mut short: String = chars.by_ref().take(96).collect();
    if chars.next().is_some() {
        short.push('…');
    }
    short
}

/// Scaled cue buffers that PlaySoundW is still allowed to read. Playback is
/// asynchronous, so a shortened copy must outlive the call. New sounds stop
/// the previous playback and every cue is under a second, so a short retention
/// window is enough; the queue never holds more than a few copies.
fn scaled_sounds() -> &'static Mutex<VecDeque<(Instant, Vec<u8>)>> {
    static VALUE: OnceLock<Mutex<VecDeque<(Instant, Vec<u8>)>>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// Scale a 16-bit PCM WAV in place (header chunks untouched). Returns `None`
/// for WAVs this cannot safely rewrite; callers then play the original at full
/// level rather than going silent.
fn pcm16_scaled(wav: &[u8], volume: u8) -> Option<Vec<u8>> {
    if wav.len() < 12 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return None;
    }
    let mut fmt_ok = false;
    let mut data: Option<(usize, usize)> = None;
    let mut i = 12usize;
    while i + 8 <= wav.len() {
        let id = &wav[i..i + 4];
        let size = u32::from_le_bytes([wav[i + 4], wav[i + 5], wav[i + 6], wav[i + 7]]) as usize;
        let body = i + 8;
        let end = body.checked_add(size)?;
        if end > wav.len() {
            return None;
        }
        if id == b"fmt " {
            if size < 16 {
                return None;
            }
            let format = u16::from_le_bytes([wav[body], wav[body + 1]]);
            let bits = u16::from_le_bytes([wav[body + 14], wav[body + 15]]);
            fmt_ok = format == 1 && bits == 16;
        } else if id == b"data" {
            data = Some((body, end));
        }
        // Chunks are word-aligned: an odd payload is followed by a pad byte.
        i = end + (size & 1);
    }
    if !fmt_ok {
        return None;
    }
    let (start, end) = data?;
    let mut out = wav.to_vec();
    let gain = f32::from(volume.min(100)) / 100.0;
    for sample in out[start..end].chunks_exact_mut(2) {
        let value = f32::from(i16::from_le_bytes([sample[0], sample[1]])) * gain;
        let scaled = value.clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16;
        sample.copy_from_slice(&scaled.to_le_bytes());
    }
    Some(out)
}

#[cfg(windows)]
fn play_wav(wav: &[u8]) {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};

    unsafe {
        PlaySoundW(
            wav.as_ptr().cast(),
            std::ptr::null_mut(),
            SND_ASYNC | SND_MEMORY | SND_NODEFAULT,
        );
    }
}

#[cfg(windows)]
fn play_scaled_wav(buffer: Vec<u8>) {
    let ptr = {
        let mut queue = scaled_sounds()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        while let Some((at, _)) = queue.front() {
            if at.elapsed() >= Duration::from_secs(3) {
                queue.pop_front();
            } else {
                break;
            }
        }
        queue.push_back((Instant::now(), buffer));
        queue
            .back()
            .map(|(_, bytes)| bytes.as_ptr())
            .unwrap_or(std::ptr::null())
    };
    if ptr.is_null() {
        return;
    }
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
    unsafe {
        PlaySoundW(
            ptr.cast(),
            std::ptr::null_mut(),
            SND_ASYNC | SND_MEMORY | SND_NODEFAULT,
        );
    }
}

#[cfg(windows)]
fn play_sound(kind: Kind) {
    // OpenCode desktop's own clips, the same picks and files as
    // `src/lib/desktopNotify.ts`: staplebops-01 for a finished turn,
    // staplebops-02 for a permission, staplebops-05 for a question, and
    // nope-03 for a failure. Keep both sides in lockstep — the settings
    // preview plays the frontend assets, this path is the one that actually
    // fires while WebView2 is suspended, so a mismatch is audible.
    let wav: &'static [u8] = match kind {
        Kind::Error => include_bytes!("../../src/assets/notifications/nope-03.wav"),
        Kind::Permission | Kind::Plan => {
            include_bytes!("../../src/assets/notifications/staplebops-02.wav")
        }
        Kind::Question => include_bytes!("../../src/assets/notifications/staplebops-05.wav"),
        Kind::Reply => include_bytes!("../../src/assets/notifications/staplebops-01.wav"),
    };
    let volume = VOLUME.load(Ordering::Acquire).min(100);
    if volume == 0 {
        return;
    }
    if volume >= 100 {
        // The byte slices are static for the process lifetime, which satisfies
        // PlaySoundW's asynchronous SND_MEMORY lifetime requirement.
        play_wav(wav);
        return;
    }
    match pcm16_scaled(wav, volume) {
        Some(buffer) => play_scaled_wav(buffer),
        None => play_wav(wav),
    }
}

#[cfg(not(windows))]
fn play_sound(_kind: Kind) {}

#[tauri::command(async)]
pub fn desktop_notify_set_enabled(app: AppHandle, enabled: bool) {
    set_enabled(&app, enabled);
}

#[tauri::command(async)]
pub fn desktop_notify_set_prefs(app: AppHandle, prefs: NotifyPrefs) {
    SOUND.store(prefs.sound, Ordering::Release);
    VOLUME.store(prefs.volume.min(100), Ordering::Release);
    TASKBAR.store(prefs.taskbar, Ordering::Release);
    WHEN_FOCUSED.store(prefs.when_focused, Ordering::Release);
    GROUP_DONE.store(prefs.done, Ordering::Release);
    GROUP_ACTION.store(prefs.action, Ordering::Release);
    GROUP_FAILURE.store(prefs.failure, Ordering::Release);
    if !prefs.taskbar {
        clear_attention(&app);
    }
}

/// Frontend focus knowledge clears Rust-owned chrome too.
///
/// The page's `document.hasFocus()` is the most reliable "user is here"
/// signal; the native focus event can be missed across suspend/resume. This
/// command is a no-op when Rust owns nothing.
#[tauri::command(async)]
pub fn desktop_notify_clear(app: AppHandle) {
    clear_attention(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suspended_or_hidden_windows_cannot_claim_foreground() {
        assert!(!foreground_candidate(true, true, true));
        assert!(!foreground_candidate(true, false, false));
        assert!(!foreground_candidate(false, false, true));
        assert!(foreground_candidate(true, false, true));
    }

    #[test]
    fn compact_detail_collapses_and_caps_text() {
        let text = format!("first\n second {}", "x".repeat(120));
        let short = compact_detail(&text);
        assert!(short.starts_with("first second "));
        assert!(short.ends_with('…'));
        assert_eq!(short.chars().count(), 97);
    }

    #[test]
    fn probe_and_silent_marks_are_consumed_once() {
        let session = "desktop-notify-test";
        clear_turn_marks(session);
        mark_probe_turn(session);
        mark_silent_turn(session);
        assert!(consume_suppressed_turn(session));
        assert!(!consume_suppressed_turn(session));
    }

    #[test]
    fn muted_dialog_suppresses_alerts_but_not_bookkeeping() {
        for gate in ["task.failed", "completed", "permission", "question", "plan"] {
            assert!(muted_suppresses(true, Some(gate)));
            assert!(!muted_suppresses(false, Some(gate)));
        }
        assert!(
            !muted_suppresses(true, None),
            "session/update / process ended keep their marks"
        );
    }

    #[test]
    fn worker_and_delegate_turn_completions_do_not_notify() {
        for origin in [Some("chief-worker"), Some("agent-worker"), Some("delegate")] {
            assert!(!should_notify_acp_turn(origin, false, "end_turn"));
        }
        assert!(!should_notify_acp_turn(None, true, "end_turn"));
        assert!(!should_notify_acp_turn(Some("user"), false, "cancelled"));
        assert!(should_notify_acp_turn(Some("user"), false, "end_turn"));
        assert!(should_notify_acp_turn(Some("chief"), false, "end_turn"));
        assert!(should_notify_acp_turn(None, false, "end_turn"));
    }

    /// Minimal 16-bit PCM mono WAV, the shape of every bundled cue.
    fn tiny_wav(samples: &[i16]) -> Vec<u8> {
        let bytes = (samples.len() * 2) as u32;
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + bytes).to_le_bytes());
        out.extend_from_slice(b"WAVE");
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&22050u32.to_le_bytes());
        out.extend_from_slice(&44100u32.to_le_bytes());
        out.extend_from_slice(&2u16.to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&bytes.to_le_bytes());
        for sample in samples {
            out.extend_from_slice(&sample.to_le_bytes());
        }
        out
    }

    fn samples_of(wav: &[u8], data_start: usize, count: usize) -> Vec<i16> {
        (0..count)
            .map(|i| {
                let at = data_start + i * 2;
                i16::from_le_bytes([wav[at], wav[at + 1]])
            })
            .collect()
    }

    #[test]
    fn pcm16_scaling_applies_volume_without_touching_the_header() {
        let wav = tiny_wav(&[1000, -1000, 32767, -32768]);
        let data_start = wav.len() - 8; // four samples
        let quiet = pcm16_scaled(&wav, 50).expect("16-bit PCM must scale");
        assert_eq!(&quiet[..data_start], &wav[..data_start]);
        assert_eq!(samples_of(&quiet, data_start, 4), vec![500, -500, 16383, -16384]);
        let silent = pcm16_scaled(&wav, 0).expect("volume 0 returns silence, not failure");
        assert_eq!(samples_of(&silent, data_start, 4), vec![0, 0, 0, 0]);
        let full = pcm16_scaled(&wav, 100).expect("100 is a valid scale");
        assert_eq!(samples_of(&full, data_start, 4), vec![1000, -1000, 32767, -32768]);
    }

    #[test]
    fn pcm16_scaling_refuses_what_it_cannot_retell() {
        let mut wav = tiny_wav(&[1000, 2000]);
        wav[20] = 3; // format tag 3 = IEEE float, not PCM
        assert!(pcm16_scaled(&wav, 50).is_none());
        assert!(pcm16_scaled(b"not a wav", 50).is_none());
    }
}
