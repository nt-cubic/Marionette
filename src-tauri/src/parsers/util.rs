//! Shared helpers for read-only external session parsers.

use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Sortable activity time in epoch milliseconds. Accepts ISO-8601, epoch ms,
/// or epoch seconds (OpenCode stores millis as a decimal string).
pub fn recency_ms(raw: &str) -> u64 {
    let t = raw.trim();
    if t.is_empty() {
        return 0;
    }
    if let Ok(n) = t.parse::<u64>() {
        if n > 1_000_000_000_000 {
            return n;
        }
        if n > 1_000_000_000 {
            return n * 1000;
        }
        return n;
    }
    parse_iso_ms(t).unwrap_or(0)
}

fn parse_iso_ms(s: &str) -> Option<u64> {
    let s = s.trim().trim_end_matches('Z');
    if s.len() < 19 {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: i64 = s.get(5..7)?.parse().ok()?;
    let day: i64 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut days = 0i64;
    for y in 1970..year {
        days += if is_leap(y) { 366 } else { 365 };
    }
    const CUM: [i64; 12] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    days += CUM[(month as usize).saturating_sub(1)];
    if month > 2 && is_leap(year) {
        days += 1;
    }
    days += day - 1;
    let secs = days * 86400 + hour * 3600 + min * 60 + sec;
    if secs < 0 {
        return None;
    }
    Some((secs as u64).saturating_mul(1000))
}

fn is_leap(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

#[cfg(test)]
mod tests {
    use super::{clean_user_text, recency_ms, title_text};

    #[test]
    fn recency_parses_iso_and_epoch_millis() {
        let iso = recency_ms("2026-08-24T16:10:48Z");
        assert!(iso > 1_000_000_000_000);
        assert_eq!(recency_ms("1724500000000"), 1724500000000);
        assert!(recency_ms("2026-08-24T16:10:48Z") > recency_ms("2026-08-24T15:52:48Z"));
        assert_eq!(recency_ms(""), 0);
    }

    #[test]
    fn strips_marionette_and_grok_context_but_keeps_the_prompt_tail() {
        assert_eq!(
            clean_user_text(
                "<marionette-memory>\nremember\n</marionette-memory>\nFix the refresh button"
            )
            .as_deref(),
            Some("Fix the refresh button")
        );
        assert_eq!(
            clean_user_text(
                "<user_query>\n<marionette-memory>remember</marionette-memory>Actual request\n</user_query>"
            )
            .as_deref(),
            Some("Actual request")
        );
        assert_eq!(
            clean_user_text("<user_info>machine</user_info>\n<rules>rules</rules>\nActual request")
                .as_deref(),
            Some("Actual request")
        );
    }

    #[test]
    fn rejects_injected_or_generic_titles() {
        assert!(title_text("<marionette-memory> truncated").is_none());
        assert!(title_text("New session - 2026-10-09T01:58:05.516Z").is_none());
        assert_eq!(
            title_text("<marionette-memory>memory</marionette-memory>Real title").as_deref(),
            Some("Real title")
        );
    }
}

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

/// Non-empty env var as a path. Whitespace-only counts as unset.
pub fn env_dir(var: &str) -> Option<PathBuf> {
    let raw = std::env::var_os(var)?;
    if raw.is_empty() {
        return None;
    }
    let text = raw.to_string_lossy().into_owned();
    if text.trim().is_empty() {
        return None;
    }
    let mut p = PathBuf::from(raw);
    if let Some(stripped) = text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\")) {
        if let Some(home) = home_dir() {
            p = home.join(stripped);
        }
    }
    Some(p)
}

pub fn home_join(rel: &str) -> Option<PathBuf> {
    Some(home_dir()?.join(rel))
}

pub fn first_existing_file(paths: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    paths.into_iter().find(|p| p.is_file())
}

pub fn read_json_file(path: &Path) -> Option<Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn clip_chars(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max {
        t.to_string()
    } else {
        let mut out: String = t.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

/// Decode one or more concatenated zstd frames. DSH appends new frames to its
/// session archive, while `ruzstd::StreamingDecoder` decodes only one frame per
/// instance, so keep walking while another frame magic is present.
pub fn decode_zstd_frames(compressed: &[u8]) -> Option<Vec<u8>> {
    const MAGIC: [u8; 4] = [0x28, 0xb5, 0x2f, 0xfd];
    let mut out = Vec::new();
    let mut rest = compressed;
    loop {
        while matches!(rest.first(), Some(b'\n') | Some(b'\r') | Some(b' ')) {
            rest = &rest[1..];
        }
        if rest.len() < 4 || rest[..4] != MAGIC {
            break;
        }
        let mut cursor = std::io::Cursor::new(rest);
        let consumed = {
            let mut decoder = ruzstd::StreamingDecoder::new(&mut cursor).ok()?;
            decoder.read_to_end(&mut out).ok()?;
            cursor.position() as usize
        };
        if consumed == 0 {
            break;
        }
        rest = &rest[consumed.min(rest.len())..];
    }
    (!out.is_empty()).then_some(out)
}

/// Remove Marionette/agent scaffolding that agents prepend to the first real
/// user turn. Some stores keep the scaffolding in its own message; others put
/// the actual prompt in the same block, after a closing marker.
pub fn clean_user_text(raw: &str) -> Option<String> {
    let mut text = raw.trim_start_matches('\u{feff}').trim().to_string();
    loop {
        text = text
            .trim_start_matches('\u{feff}')
            .trim()
            .trim_end_matches("</user_query>")
            .trim_end_matches("</user_info>")
            .trim_end_matches("</rules>")
            .trim_end_matches("</system-reminder>")
            .trim()
            .to_string();
        if text.is_empty() {
            return None;
        }

        // A wrapper may contain the real prompt; remove its opening tag and
        // continue through the inner injected blocks. This also handles the
        // user_query + marionette-memory + actual tail shape.
        if let Some(rest) = strip_open_tag(&text, "<user_query>") {
            text = rest.to_string();
            continue;
        }

        if text.starts_with("[Marionette \u{2014}")
            || text.starts_with("[Marionette \u{2013}")
            || text.starts_with("[Marionette -")
        {
            let Some((_, suffix)) = text.split_once("[End of skills list]") else {
                // The history card has no reliable closing marker. Treat the
                // whole block as scaffolding instead of inventing a prompt.
                return None;
            };
            text = suffix.trim().to_string();
            continue;
        }

        let closing = [
            ("# AGENTS.md instructions for ", "</INSTRUCTIONS>"),
            ("<environment_context>", "</environment_context>"),
            ("<marionette-memory>", "</marionette-memory>"),
            ("<recommended_plugins>", "</recommended_plugins>"),
            ("<user_info>", "</user_info>"),
            ("<rules>", "</rules>"),
            ("<system-reminder>", "</system-reminder>"),
        ]
        .into_iter()
        .find(|(prefix, _)| text.starts_with(prefix));

        if let Some((_, marker)) = closing {
            let Some((_, suffix)) = text.split_once(marker) else {
                return None;
            };
            text = suffix.trim().to_string();
            continue;
        }

        return (!text.is_empty()).then_some(text);
    }
}

fn strip_open_tag<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    text.strip_prefix(tag).map(str::trim_start)
}

pub fn is_injected_user_text(raw: &str) -> bool {
    let text = raw.trim_start_matches('\u{feff}').trim();
    text.starts_with("[Marionette \u{2014}")
        || text.starts_with("[Marionette \u{2013}")
        || text.starts_with("[Marionette -")
        || text.starts_with("# AGENTS.md instructions for ")
        || text.starts_with("<environment_context>")
        || text.starts_with("<marionette-memory>")
        || text.starts_with("<recommended_plugins>")
        || text.starts_with("<user_info>")
        || text.starts_with("<rules>")
        || text.starts_with("<system-reminder>")
        || text.starts_with("<user_query>")
}

pub fn is_generic_title(raw: &str) -> bool {
    let key = raw.trim().to_ascii_lowercase();
    key.is_empty()
        || key == "session"
        || key == "new session"
        || key.starts_with("new session - ")
        || key == "imported session"
        || key == "grok session"
        || key == "claude session"
        || key == "claude code session"
        || key == "gemini session"
        || key == "cursor session"
        || key == "cline session"
        || key == "untitled"
        || key == "untitled session"
        || key == "delegate"
        || key == "\u{65b0}\u{5bf9}\u{8bdd}"
        || key == "\u{65b0}\u{4f1a}\u{8bdd}"
}

/// Clean a title-like string and reject placeholders. Injected titles are
/// rejected even when an agent truncated them before the closing marker.
pub fn title_text(raw: &str) -> Option<String> {
    let clean = clean_user_text(raw)?;
    if is_generic_title(&clean) || is_injected_user_text(&clean) {
        None
    } else {
        Some(clean)
    }
}

pub fn title_from_user_text(raw: &str, max: usize) -> Option<String> {
    let clean = clean_user_text(raw)?;
    if is_generic_title(&clean) {
        return None;
    }
    Some(clip_chars(&clean.replace('\n', " "), max))
}

pub fn read_subdirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect()
}

pub fn walk_files(root: &Path, max_depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_dir() {
                if depth < max_depth {
                    stack.push((p, depth + 1));
                }
            } else {
                out.push(p);
            }
        }
    }
    out
}

pub fn json_str<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub fn pointer_str<'a>(v: &'a Value, pointer: &str) -> Option<&'a str> {
    v.pointer(pointer)
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Pull concatenated text out of a string / `{text}` / content-block array.
pub fn extract_text(content: Option<&Value>) -> String {
    let Some(content) = content else {
        return String::new();
    };
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    if let Some(arr) = content.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            let ty = item.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if ty == "text" || ty == "input_text" || ty == "output_text" || ty.is_empty() {
                if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
                    if !t.is_empty() {
                        parts.push(t.to_string());
                    }
                }
            } else if ty == "thinking" {
                if let Some(t) = item
                    .get("thinking")
                    .or_else(|| item.get("text"))
                    .and_then(|x| x.as_str())
                {
                    if !t.is_empty() {
                        parts.push(t.to_string());
                    }
                }
            }
        }
        return parts.join("\n");
    }
    if let Some(t) = content.get("text").and_then(|x| x.as_str()) {
        return t.to_string();
    }
    String::new()
}

pub fn user_event(session_id: &str, text: &str, created_at: &str) -> Value {
    json!({
        "type": "user_message",
        "sessionId": session_id,
        "text": text,
        "createdAt": created_at,
    })
}

pub fn assistant_event(session_id: &str, text: &str, created_at: &str, agent_id: &str) -> Value {
    json!({
        "type": "assistant_message",
        "sessionId": session_id,
        "text": text,
        "createdAt": created_at,
        "agentId": agent_id,
    })
}

pub fn thought_event(session_id: &str, text: &str, created_at: &str) -> Value {
    json!({
        "type": "thought",
        "sessionId": session_id,
        "text": text,
        "createdAt": created_at,
    })
}

pub fn tool_event(
    session_id: &str,
    tool_id: &str,
    name: &str,
    created_at: &str,
    detail: Option<&str>,
) -> Value {
    let mut v = json!({
        "type": "tool_call",
        "sessionId": session_id,
        "text": name,
        "toolCallId": tool_id,
        "title": name,
        "toolName": name,
        "status": "completed",
        "createdAt": created_at,
    });
    if let Some(d) = detail {
        if !d.is_empty() {
            v["detail"] = json!(clip_chars(d, 4000));
        }
    }
    v
}
