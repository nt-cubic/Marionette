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
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindowBuilder};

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
    pub request_id: String,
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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupSnapshot {
    revision: u64,
    view: Option<PopupView>,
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

#[derive(Default)]
struct PopupStore {
    revision: u64,
    pending: Option<PopupState>,
}

impl PopupStore {
    fn replace(&mut self, state: PopupState) {
        self.revision = self.revision.wrapping_add(1);
        self.pending = Some(state);
    }

    fn dismiss(&mut self) -> bool {
        self.revision = self.revision.wrapping_add(1);
        self.pending.take().is_some()
    }

    fn dismiss_request(&mut self, request_id: &str) -> bool {
        if !self.current_request_is(request_id) {
            return false;
        }
        self.dismiss()
    }

    fn current_request_is(&self, request_id: &str) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|state| state.request_id == request_id)
    }

    fn owner_for(&self, request_id: &str) -> Option<&str> {
        self.pending.as_ref()
            .filter(|state| state.request_id == request_id)
            .map(|state| state.session_id.as_str())
    }

    fn snapshot(&self) -> PopupSnapshot {
        PopupSnapshot {
            revision: self.revision,
            view: self.pending.as_ref().map(|state| state.view.clone()),
        }
    }
}

static POPUP: Mutex<PopupStore> = Mutex::new(PopupStore {
    revision: 0,
    pending: None,
});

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

/// The compact window can only offer a complete, unambiguous choice set.
/// Keep the displayed and accepted options in sync, including the empty case.
#[derive(Default)]
struct PopupChoices {
    values: Vec<(String, String)>,
    options: Vec<PopupOption>,
}

fn popup_choices(raw: &Value, permission: bool) -> PopupChoices {
    let mut choices = PopupChoices::default();
    let Some(list) = raw.as_array() else {
        return choices;
    };
    let limit = if permission { 4 } else { 6 };
    if list.len() > limit {
        return choices;
    }
    for opt in list {
        let (value, name, kind) = if permission {
            let id = opt
                .get("optionId")
                .or_else(|| opt.get("option_id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let name = opt.get("name").and_then(Value::as_str).unwrap_or(id);
            (
                id,
                name,
                opt.get("kind").and_then(Value::as_str).unwrap_or(""),
            )
        } else {
            let label = opt.get("label").and_then(Value::as_str).unwrap_or("");
            (label, label, "option")
        };
        let label = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if value.trim().is_empty()
            || label.is_empty()
            || label.chars().count() > 48
            || choices.values.iter().any(|(id, _)| id == value)
            || choices.options.iter().any(|item| item.label == label)
        {
            return PopupChoices::default();
        }
        choices.options.push(PopupOption {
            index: choices.values.len(),
            label,
            kind: kind.to_owned(),
        });
        choices.values.push((value.to_owned(), name.to_owned()));
    }
    choices
}

pub fn show_permission(
    app: &AppHandle,
    session_id: &str,
    request_id: &str,
    label: Option<&str>,
    detail: &str,
    options: &Value,
) -> bool {
    let PopupChoices {
        values: choices,
        options: view_options,
    } = popup_choices(options, true);
    let actionable = !view_options.is_empty();
    let state = PopupState {
        session_id: session_id.to_string(),
        request_id: request_id.to_string(),
        resolved_method: "permission/resolved",
        view: PopupView {
            request_id: request_id.to_string(),
            kind: "permission".to_string(),
            title: title_with(&crate::ts!("需要权限", "Permission needed"), label),
            detail: clipped(detail, 240),
            options: view_options,
            can_skip: false,
            skip_label: crate::ts!("跳过", "Skip"),
            hint: if actionable {
                crate::ts!(
                    "直接在通知上批准或拒绝，不会抢走输入焦点",
                    "Approve or deny right from this notice without stealing focus"
                )
            } else {
                crate::ts!(
                    "请打开对话查看完整请求和选项",
                    "Open Marionette to review the full request and all options"
                )
            },
            open_label: crate::ts!("打开对话", "Open conversation"),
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
    let first = questions.and_then(|qs| qs.first());
    let question = first
        .and_then(|q| q.get("question"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut choices = PopupChoices::default();
    if let Some([q]) = questions.map(Vec::as_slice) {
        let multi = q.get("multiSelect").and_then(Value::as_bool) == Some(true)
            || q.get("multi_select").and_then(Value::as_bool) == Some(true);
        if !multi && !question.trim().is_empty() {
            choices = popup_choices(&q["options"], false);
        }
    }
    let actionable = !choices.options.is_empty();
    let detail = clipped(question, 240);
    let title = title_with(&crate::ts!("在等你回答", "Waiting for your answer"), label);
    let state = PopupState {
        session_id: session_id.to_string(),
        request_id: request_id.to_string(),
        resolved_method: "question/resolved",
        view: PopupView {
            request_id: request_id.to_string(),
            kind: "question".to_string(),
            title,
            detail,
            options: choices.options,
            can_skip: actionable,
            skip_label: crate::ts!("跳过", "Skip"),
            hint: if actionable {
                crate::ts!(
                    "点选项直接回答，不会抢走输入焦点",
                    "Click an option to answer without stealing focus"
                )
            } else {
                crate::ts!(
                    "请打开对话查看完整问题和选项并回答",
                    "Open Marionette to review the full question and all options"
                )
            },
            open_label: crate::ts!("打开对话", "Open conversation"),
        },
        choices: choices.values,
        question_text: actionable.then(|| question.to_owned()),
    };
    present(app, state);
    true
}

fn present(app: &AppHandle, state: PopupState) {
    if let Ok(mut guard) = POPUP.lock() {
        guard.replace(state);
    }
    let app_for_main = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        // The main window may have answered while this callback was queued.
        if popup_pending() {
            show_window(&app_for_main);
        }
    }) {
        crate::debug_log::append(
            "notify",
            "warn",
            "",
            "popup scheduling failed",
            Some(&error.to_string()),
        );
    }
}

fn popup_pending() -> bool {
    POPUP
        .lock()
        .map(|store| store.pending.is_some())
        .unwrap_or(false)
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.set_position(popup_position(app));
        show_without_focus(&window);
        return;
    }
    let built =
        WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App("attention.html".into()))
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
    let monitor = app.primary_monitor().ok().flatten();
    let Some(monitor) = monitor else {
        return PhysicalPosition::new(40, 40);
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let origin = area.position;
    let size = area.size;
    let w = (WINDOW_WIDTH * scale).round() as i32;
    let h = (WINDOW_HEIGHT * scale).round() as i32;
    // Actual work area excludes a taskbar on any edge, also at mixed DPI.
    let inset = (16.0 * scale).round() as i32;
    let x = origin.x + size.width as i32 - w - inset;
    let y = origin.y + size.height as i32 - h - inset;
    PhysicalPosition::new(x.max(origin.x), y.max(origin.y))
}

fn show_without_focus(window: &tauri::WebviewWindow) {
    // Keep the WebView and window lifecycles paired: hidden webviews suspend,
    // so the WebView must resume before the window is shown again. `.focused(false)`
    // sets tao's MARKER_DONT_FOCUS, so window.show() uses SW_SHOWNOACTIVATE while
    // still updating tao's stored VISIBLE flag. Calling raw ShowWindow here used to
    // bypass that flag, making the later window.hide() a no-op and leaving a blank
    // white popup on screen after the prompt was answered.
    if !popup_pending() {
        return;
    }
    let webview = window.as_ref().show();
    let host = window.show();
    if let Err(error) = webview.and(host) {
        crate::debug_log::append(
            "notify",
            "warn",
            "",
            "popup show failed",
            Some(&error.to_string()),
        );
    }
}

pub fn dismiss_for(app: &AppHandle, request_id: &str) -> bool {
    let should_close = {
        match POPUP.lock() {
            Ok(mut guard) => guard.dismiss_request(request_id),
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
        Ok(mut guard) => guard.dismiss(),
        Err(_) => false,
    };
    if had {
        hide_window(app);
    }
}

fn hide_window(app: &AppHandle) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        // A newer request may be reusing the same host before the hide runs.
        if popup_pending() {
            return;
        }
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            // Reuse this single hidden window for the next prompt. Hiding the
            // webview first arms WebView2 TrySuspend, matching every other
            // hide/show path in the shell.
            let _ = window.as_ref().hide();
            let _ = window.hide();
        }
    });
}

/// Read the latest prompt revision for the popup page (polled while visible).
#[tauri::command]
pub fn attention_popup_state() -> PopupSnapshot {
    POPUP
        .lock()
        .ok()
        .map(|guard| guard.snapshot())
        .unwrap_or_else(|| PopupSnapshot {
            revision: 0,
            view: None,
        })
}

/// Answer a popup only when the page still refers to the request it rendered.
/// `action` is the option index as a string, or `"skip"` for single-select question skip.
#[tauri::command(async)]
pub fn attention_popup_respond(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    request_id: String,
    action: String,
) -> Result<(), String> {
    let snapshot = {
        let guard = POPUP
            .lock()
            .map_err(|_| "Attention popup lock poisoned".to_string())?;
        let Some(popup) = guard.pending.as_ref() else {
            return Err(crate::ts!("没有待处理的通知", "No pending notice").to_string());
        };
        if !guard.current_request_is(&request_id) {
            return Err(crate::ts!(
                "通知已更新，请查看最新提示",
                "This notice was updated; use the latest prompt"
            )
            .to_string());
        }
        if action == "skip" && !popup.view.can_skip {
            return Err(crate::ts!("此请求不能跳过", "This request cannot be skipped").to_string());
        }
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
        state.acp.respond_question(&request_id, json!([]), true)?;
    } else {
        let index: usize = action
            .parse()
            .map_err(|_| crate::ts!("无法识别的选项", "Unrecognized option").to_string())?;
        let (choice_id, _) = choices.get(index).ok_or_else(|| {
            crate::ts!("选项已失效", "This option is no longer valid").to_string()
        })?;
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

/// Focus the window that owns the conversation *at click time*. The user
/// may have torn it off or merged it back since this notice was raised.
#[tauri::command(async)]
pub fn attention_popup_focus(app: AppHandle, request_id: String) -> Result<(), String> {
    let session_id = POPUP.lock().ok()
        .and_then(|store| store.owner_for(&request_id).map(str::to_owned))
        .ok_or_else(|| crate::ts!("通知已更新，请查看最新提示", "This notice was updated; use the latest prompt"))?;
    let owner = crate::acp::acp_ui_target(&session_id);
    let window = app.get_webview_window(&owner)
        .or_else(|| app.get_webview_window("main"))
        .ok_or_else(|| crate::ts!("找不到对话窗口，请重试", "Conversation window unavailable. Please retry."))?;
    let show = || -> tauri::Result<()> {
        window.as_ref().show()?;
        window.show()?;
        window.unminimize()?;
        window.set_focus()?;
        app.emit_to(window.label(), "marionette-open-prompt", json!({
            "sessionId": session_id, "requestId": request_id,
        }))
    };
    show().map_err(|error| {
        crate::debug_log::append("notify", "warn", &session_id, "open prompt failed", Some(&error.to_string()));
        crate::ts!("无法打开对话，请重试", "Couldn't open the conversation. Please retry.")
    })?;
    if dismiss_for(&app, &request_id) {
        crate::desktop_notify::clear_attention_now(&app);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_choices_keep_the_original_value_or_require_the_full_view() {
        let short = popup_choices(
            &json!([{"option_id":"once","name":"仅允许一次"},{"optionId":"no","name":"拒绝"}]),
            true,
        );
        assert_eq!(short.options[1].index, 1);
        assert_eq!(short.values[1].0, "no");
        let single = popup_choices(&json!([{"label":" An  answer "}]), false);
        assert_eq!(single.options[0].label, "An answer");
        assert_eq!(single.values[0].0, " An  answer ");
        for (permission, limit) in [(true, 4), (false, 6)] {
            let mut raw: Vec<_> = (0..limit)
                .map(|i| json!({"label":i.to_string(),"optionId":i.to_string()}))
                .collect();
            assert_eq!(popup_choices(&json!(raw), permission).values.len(), limit);
            raw.push(json!({"label":"last","optionId":"last"}));
            let too_many = popup_choices(&json!(raw), permission);
            assert!(too_many.values.is_empty() && too_many.options.is_empty());
        }
    }

    #[test]
    fn ambiguous_or_malformed_actions_cannot_be_sent_from_a_notice() {
        for raw in [
            json!([{"optionId":"a","name":"Same  name"},{"optionId":"b","name":"Same name"}]),
            json!([{"optionId":"a","name":"Yes"},{"optionId":"a","name":"No"}]),
            json!([{"optionId":"a","name":"Yes"},{"name":"No"}]),
            json!([{"optionId":"a","name":"x".repeat(49)}]),
        ] {
            assert!(popup_choices(&raw, true).values.is_empty());
        }
        assert!(popup_choices(&json!([{"label":"a"},{"label":" "}]), false)
            .options
            .is_empty());
    }

    fn state(request_id: &str) -> PopupState {
        PopupState {
            session_id: "session".to_string(),
            request_id: request_id.to_string(),
            resolved_method: "permission/resolved",
            view: PopupView {
                request_id: request_id.to_string(),
                kind: "permission".to_string(),
                title: "title".to_string(),
                detail: "detail".to_string(),
                options: vec![PopupOption {
                    index: 0,
                    label: "allow".to_string(),
                    kind: "allow_once".to_string(),
                }],
                can_skip: false,
                skip_label: "skip".to_string(),
                hint: "hint".to_string(),
                open_label: "open".to_string(),
            },
            choices: vec![("allow_once".to_string(), "allow".to_string())],
            question_text: None,
        }
    }

    #[test]
    fn newer_request_replaces_popup_and_stale_dismiss_cannot_close_it() {
        let mut store = PopupStore::default();
        store.replace(state("request-a"));
        let first = store.snapshot();
        assert_eq!(first.revision, 1);
        assert_eq!(
            first.view.as_ref().map(|view| view.request_id.as_str()),
            Some("request-a")
        );

        store.replace(state("request-b"));
        assert!(!store.current_request_is("request-a"));
        assert!(store.owner_for("request-a").is_none());
        assert!(store.owner_for("request-b").is_some());
        assert!(store.current_request_is("request-b"));
        assert!(!store.dismiss_request("request-a"));
        let latest = store.snapshot();
        assert_eq!(latest.revision, 2);
        assert_eq!(
            latest.view.as_ref().map(|view| view.request_id.as_str()),
            Some("request-b")
        );

        assert!(store.dismiss_request("request-b"));
        assert_eq!(store.snapshot().revision, 3);
        assert!(store.snapshot().view.is_none());
    }
}
