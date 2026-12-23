//! Actionable desktop attention popup.
//!
//! When a permission or single-select question lands while every Marionette
//! window is in the background, the taskbar flash + sound alone cannot be
//! answered. This module shows a small always-on-top popup window (no focus
//! steal, skip taskbar) rendered by `attention.html`, with buttons that answer
//! the same ACP waiters as the in-app cards and Telegram inline buttons.
//!
//! Backend state is a single pending prompt; a newer prompt replaces the old
//! one. It is dismissed when the prompt is answered anywhere (UI, Telegram,
//! popup) or times out, and when Marionette regains foreground focus.

use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindowBuilder};

pub(crate) const WINDOW_LABEL: &str = "attention-popup";
const WINDOW_WIDTH: f64 = 400.0;
const WINDOW_HEIGHT: f64 = 236.0;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupOption {
    pub index: usize,
    pub label: String,
    pub kind: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupView {
    /// `"permission"` or `"question"`.
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub options: Vec<PopupOption>,
    pub can_skip: bool,
    pub skip_label: String,
    pub hint: String,
    pub open_label: String,
}

struct PopupState {
    session_id: String,
    request_id: String,
    /// UI event method to broadcast after a successful answer.
    resolved_method: &'static str,
    view: PopupView,
    /// Permission: `(optionId, label)`; questions: `(label, label)`.
    choices: Vec<(String, String)>,
    question_text: Option<String>,
}

static POPUP: Mutex<Option<PopupState>> = Mutex::new(None);

fn clipped(value: &str, limit: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= limit {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(limit).collect();
    out.push('…');
    out
}

fn title_with(kind_label: &str, label: Option<&str>) -> String {
    let session = label.map(str::trim).filter(|s| !s.is_empty());
    match session {
        Some(name) => format!("{name} · {kind_label}"),
        None => format!("Marionette · {kind_label}"),
    }
}

pub fn show_permission(
    app: &AppHandle,
    session_id: &str,
    request_id: &str,
    label: Option<&str>,
    detail: &str,
    options: &Value,
) -> bool {
    let mut choices = Vec::new();
    let mut view_options = Vec::new();
    if let Some(arr) = options.as_array() {
        for opt in arr {
            let option_id = opt
                .get("optionId")
                .or_else(|| opt.get("option_id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if option_id.is_empty() {
                continue;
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
            let index = choices.len();
            choices.push((option_id, name.clone()));
            view_options.push(PopupOption {
                index,
                label: clipped(&name, 48),
                kind,
            });
            if view_options.len() >= 4 {
                break;
            }
        }
    }
    if view_options.is_empty() {
        return false;
    }
    let state = PopupState {
        session_id: session_id.to_string(),
        request_id: request_id.to_string(),
        resolved_method: "permission/resolved",
        view: PopupView {
            kind: "permission".to_string(),
            title: title_with(
                &crate::ts!("需要权限", "Permission needed"),
                label,
            ),
            detail: clipped(detail, 240),
            options: view_options,
            can_skip: false,
            skip_label: crate::ts!("跳过", "Skip"),
            hint: crate::ts!(
                "直接在通知上批准或拒绝，不会抢走输入焦点",
                "Approve or deny right from this notice without stealing focus"
            ),
            open_label: crate::ts!("打开主窗口", "Open Marionette"),
        },
        choices,
        question_text: None,
    };
    present(app, state);
    true
}

pub fn show_question(
    app: &AppHandle,
    session_id: &str,
    request_id: &str,
    label: Option<&str>,
    data: &Value,
) -> bool {
    let questions = data.get("questions").and_then(Value::as_array);
    let mut question_text = String::new();
    let mut choices: Vec<(String, String)> = Vec::new();
    let mut view_options: Vec<PopupOption> = Vec::new();
    let mut actionable = false;
    if let Some(qs) = questions {
        if qs.len() == 1 {
            let q = &qs[0];
            let multi = q.get("multiSelect").and_then(Value::as_bool) == Some(true)
                || q.get("multi_select").and_then(Value::as_bool) == Some(true);
            question_text = q
                .get("question")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if !multi {
                if let Some(opts) = q.get("options").and_then(Value::as_array) {
                    for opt in opts {
                        let option_label = opt
                            .get("label")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        if option_label.trim().is_empty() {
                            continue;
                        }
                        let index = choices.len();
                        choices.push((option_label.clone(), option_label.clone()));
                        view_options.push(PopupOption {
                            index,
                            label: clipped(&option_label, 48),
                            kind: "option".to_string(),
                        });
                        if view_options.len() >= 6 {
                            break;
                        }
                    }
                }
                actionable = !view_options.is_empty();
            }
        }
    }
    let detail = if question_text.trim().is_empty() {
        questions
            .and_then(|qs| qs.first())
            .and_then(|q| q.get("question"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    } else {
        question_text.clone()
    };
    let detail = clipped(&detail, 240);
    let title = title_with(
        &crate::ts!("在等你回答", "Waiting for your answer"),
        label,
    );
    let state = PopupState {
        session_id: session_id.to_string(),
        request_id: request_id.to_string(),
        resolved_method: "question/resolved",
        view: PopupView {
            kind: "question".to_string(),
            title,
            detail,
            options: view_options,
            can_skip: actionable,
            skip_label: crate::ts!("跳过", "Skip"),
            hint: if actionable {
                crate::ts!(
                    "点选项直接回答，不会抢走输入焦点",
                    "Click an option to answer without stealing focus"
                )
            } else {
                crate::ts!(
                    "多问题/开放式提问请打开主窗口回答",
                    "Open Marionette to answer multi-part or open questions"
                )
            },
            open_label: crate::ts!("打开主窗口", "Open Marionette"),
        },
        choices,
        question_text: if question_text.trim().is_empty() {
            None
        } else {
            Some(question_text)
        },
    };
    present(app, state);
    true
}

fn present(app: &AppHandle, state: PopupState) {
    if let Ok(mut guard) = POPUP.lock() {
        *guard = Some(state);
    }
    let app_for_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        show_window(&app_for_main);
    });
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.set_position(popup_position(app));
        show_without_focus(&window);
        return;
    }
    let built = WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        WebviewUrl::App("attention.html".into()),
    )
    .title("Marionette")
    .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build();
    match built {
        Ok(window) => {
            let _ = window.set_position(popup_position(app));
            show_without_focus(&window);
        }
        Err(error) => {
            crate::debug_log::append(
                "notify",
                "warn",
                "",
                "attention popup window failed",
                Some(&error.to_string()),
            );
        }
    }
}

fn popup_position(app: &AppHandle) -> PhysicalPosition<i32> {
    let monitor = app
        .primary_monitor()
        .ok()
        .flatten();
    let Some(monitor) = monitor else {
        return PhysicalPosition::new(40, 40);
    };
    let scale = monitor.scale_factor();
    let origin = monitor.position();
    let size = monitor.size();
    let w = (WINDOW_WIDTH * scale).round() as i32;
    let h = (WINDOW_HEIGHT * scale).round() as i32;
    // Sit above the taskbar at the bottom-right corner of the work area.
    let x = origin.x + size.width as i32 - w - (16.0 * scale).round() as i32;
    let y = origin.y + size.height as i32 - h - (56.0 * scale).round() as i32;
    PhysicalPosition::new(x.max(origin.x), y.max(origin.y))
}

fn show_without_focus(window: &tauri::WebviewWindow) {
    // Keep the WebView and window lifecycles paired: hidden webviews suspend,
    // so the WebView must resume before the window is shown again. `.focused(false)`
    // sets tao's MARKER_DONT_FOCUS, so window.show() uses SW_SHOWNOACTIVATE while
    // still updating tao's stored VISIBLE flag. Calling raw ShowWindow here used to
    // bypass that flag, making the later window.hide() a no-op and leaving a blank
    // white popup on screen after the prompt was answered.
    let _ = window.as_ref().show();
    let _ = window.show();
}

pub fn dismiss_for(app: &AppHandle, request_id: &str) -> bool {
    let should_close = {
        match POPUP.lock() {
            Ok(mut guard) => match guard.as_ref() {
                Some(state) if state.request_id == request_id => {
                    *guard = None;
                    true
                }
                _ => false,
            },
            Err(_) => false,
        }
    };
    if should_close {
        hide_window(app);
    }
    should_close
}

pub fn dismiss_all(app: &AppHandle) {
    let had = match POPUP.lock() {
        Ok(mut guard) => guard.take().is_some(),
        Err(_) => false,
    };
    if had {
        hide_window(app);
    }
}

fn hide_window(app: &AppHandle) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            // Reuse this single hidden window for the next prompt. Hiding the
            // webview first arms WebView2 TrySuspend, matching every other
            // hide/show path in the shell.
            let _ = window.as_ref().hide();
            let _ = window.hide();
        }
    });
}

/// Read the current prompt for the popup page (polled while visible).
#[tauri::command]
pub fn attention_popup_state() -> Option<PopupView> {
    POPUP
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|state| state.view.clone()))
}

/// Answer the current popup prompt. `action` is the option index as a string,
/// or `"skip"` for single-select question skip.
#[tauri::command(async)]
pub fn attention_popup_respond(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    action: String,
) -> Result<(), String> {
    let snapshot = {
        let guard = POPUP
            .lock()
            .map_err(|_| "Attention popup lock poisoned".to_string())?;
        let Some(popup) = guard.as_ref() else {
            return Err(crate::ts!("没有待处理的通知", "No pending notice").to_string());
        };
        (
            popup.session_id.clone(),
            popup.request_id.clone(),
            popup.resolved_method,
            popup.view.kind.clone(),
            popup.choices.clone(),
            popup.question_text.clone(),
        )
    };
    let (session_id, request_id, resolved_method, kind, choices, question_text) = snapshot;
    if kind == "question" && action == "skip" {
        state
            .acp
            .respond_question(&request_id, json!([]), true)?;
    } else {
        let index: usize = action
            .parse()
            .map_err(|_| crate::ts!("无法识别的选项", "Unrecognized option").to_string())?;
        let (choice_id, _) = choices
            .get(index)
            .ok_or_else(|| crate::ts!("选项已失效", "This option is no longer valid").to_string())?;
        if kind == "permission" {
            state.acp.respond_permission(&request_id, choice_id)?;
        } else {
            let question = question_text.unwrap_or_default();
            let answers = json!([{ "question": question, "selected": [choice_id] }]);
            state.acp.respond_question(&request_id, answers, false)?;
        }
    }
    if dismiss_for(&app, &request_id) {
        crate::desktop_notify::clear_attention_now(&app);
    }
    crate::acp::emit_ui_event(
        &app,
        &session_id,
        "system",
        Some(resolved_method),
        json!({ "requestId": request_id }),
    );
    Ok(())
}

/// Open the main window (steals focus only on an explicit user click).
#[tauri::command]
pub fn attention_popup_focus(app: AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        // Same paired wake path as tray / second-instance handoff: resume the
        // webview before showing the window, otherwise a hidden main window can
        // come back blank.
        let _ = main.as_ref().show();
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    dismiss_all(&app);
}
