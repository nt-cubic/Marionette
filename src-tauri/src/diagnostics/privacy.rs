//! Report schema v1. Treat UI state as untrusted input even from an older
//! webview. Unknown fields and containers in scalar slots stay out of exports.
use super::{replace_ascii_case_insensitive, sanitize_text, RuntimeEnvironment};
use regex::Regex;
use serde_json::{Map, Value};
use std::sync::OnceLock;

impl RuntimeEnvironment {
    pub(super) fn clean(&self, input: &str) -> (String, usize) {
        let (mut text, mut count) = sanitize_text(input, self.home.as_deref());
        if let Some(host) = self.machine.as_deref().filter(|h| h.len() >= 3) {
            let (replaced, hits) = replace_ascii_case_insensitive(&text, host, "<machine>");
            text = replaced;
            count += hits;
        }
        // An absolute workspace path may live outside the home directory,
        // contain spaces or have escaped backslashes in a JSON log line.
        static PATH: OnceLock<Regex> = OnceLock::new();
        let paths = PATH.get_or_init(|| {
            Regex::new(r#"(?i)(?:\b[a-z]:[\\/]|%USERPROFILE%[\\/]|\\\\[^\\\s]+\\)[^"\r\n|<>]*"#)
                .expect("diagnostic path regex")
        });
        let cleaned = paths.replace_all(&text, |_: &regex::Captures<'_>| {
            count += 1;
            "<local-path>"
        });
        if let std::borrow::Cow::Owned(value) = cleaned {
            text = value;
        }
        (text, count)
    }
}

fn scalar(section: &str, key: &str) -> bool {
    match section {
        "" => matches!(
            key,
            "schemaVersion"
                | "capturedAt"
                | "surfaceKind"
                | "page"
                | "splitPanes"
                | "openTabs"
                | "leftCollapsed"
                | "rightCollapsed"
        ),
        "client" => matches!(
            key,
            "locale"
                | "theme"
                | "timezone"
                | "timezoneOffsetMinutes"
                | "language"
                | "userAgent"
                | "viewportWidth"
                | "viewportHeight"
                | "devicePixelRatio"
                | "visibilityState"
        ),
        "activeSession" => matches!(
            key,
            "id" | "status"
                | "processId"
                | "startedAt"
                | "lastActiveAt"
                | "exitedAt"
                | "exitCode"
                | "origin"
                | "projectKind"
                | "parentSession"
                | "nativeSessionCount"
                | "modelId"
                | "modeId"
                | "effortId"
                | "alwaysApprove"
        ),
        "agent" => key == "id",
        "sessions" => matches!(
            key,
            "total" | "starting" | "running" | "waiting" | "error" | "exited"
        ),
        "agentVersions" => matches!(
            key,
            "id" | "package" | "installed" | "latest" | "updateAvailable" | "note"
        ),
        "lastVisibleError" | "lastClientError" => {
            matches!(key, "source" | "message" | "capturedAt")
        }
        _ => false,
    }
}

pub(super) fn snapshot(
    runtime: &RuntimeEnvironment,
    value: &Value,
    section: &str,
) -> (Value, usize) {
    let Some(fields) = value.as_object() else {
        return (Value::Null, usize::from(!value.is_null()));
    };
    let mut count = 0;
    let mut result = Map::new();
    for (key, item) in fields {
        let key = key.as_str();
        let (clean, removed) = match (section, key, item) {
            ("", "agentVersions", Value::Array(items)) => {
                let versions = items
                    .iter()
                    .map(|item| {
                        let (version, hits) = snapshot(runtime, item, "agentVersions");
                        count += hits;
                        version
                    })
                    .collect();
                (Value::Array(versions), 0)
            }
            (
                "",
                "client" | "activeSession" | "sessions" | "lastVisibleError" | "lastClientError",
                _,
            )
            | ("activeSession", "agent", _) => snapshot(runtime, item, key),
            (_, _, Value::String(s)) if scalar(section, key) => {
                let (text, hits) = runtime.clean(s);
                (Value::String(text), hits)
            }
            (_, _, Value::Number(_) | Value::Null | Value::Bool(_)) if scalar(section, key) => {
                (item.clone(), 0)
            }
            _ => {
                count += 1;
                continue;
            }
        };
        result.insert(key.into(), clean);
        count += removed;
    }
    (Value::Object(result), count)
}
