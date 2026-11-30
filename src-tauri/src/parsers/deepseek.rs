//! DeepSeek Harness (DSH): `$DSH_SESSION_ROOT` / `$DSH_HOME/sessions`.
//!
//! Modern DSH stores append-only zstd frames named `session.vN.jsonl.zstd`.
//! The project cache beside the log carries the reliable cwd (the bucket name
//! itself is lossy). The log carries the transcript and provider-generated
//! title.

use super::path_norm::{cwd_matches_project, normalize_path};
use super::util::{
    assistant_event, clean_user_text, env_dir, extract_text, home_join, pointer_str,
    read_json_file, read_subdirs, thought_event, title_from_user_text, title_text, tool_event,
    user_event,
};
use super::{AgentParser, ExternalConversation};
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub struct DeepSeekParser;

fn dsh_home() -> Option<PathBuf> {
    env_dir("DSH_HOME").or_else(|| home_join(".dsh"))
}

fn sessions_root() -> Option<PathBuf> {
    env_dir("DEEPSEEK_ACP_SESSIONS_ROOT")
        .or_else(|| env_dir("DSH_SESSION_ROOT"))
        .or_else(|| dsh_home().map(|home| home.join("sessions")))
}

fn projcache_root() -> Option<PathBuf> {
    dsh_home().map(|home| {
        home.join("storages")
            .join("session_projcache")
            .join("sessions")
    })
}

fn session_log_path(dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let Some(version) = name
            .strip_prefix("session.v")
            .and_then(|rest| rest.strip_suffix(".jsonl.zstd"))
            .and_then(|raw| raw.parse::<u64>().ok())
        else {
            continue;
        };
        if best
            .as_ref()
            .map_or(true, |(current, _)| version > *current)
        {
            best = Some((version, entry.path()));
        }
    }
    best.map(|(_, path)| path)
}

#[derive(Default)]
struct CacheMeta {
    cwd: Option<String>,
    title: Option<String>,
    title_input: Option<String>,
    started_at: Option<String>,
}

fn read_cache(cache_root: Option<&Path>, session_id: &str) -> CacheMeta {
    let Some(root) = cache_root else {
        return CacheMeta::default();
    };
    let Some(v) = read_json_file(&root.join(format!("{session_id}.json"))) else {
        return CacheMeta::default();
    };
    let record = v.get("record").unwrap_or(&Value::Null);
    CacheMeta {
        cwd: pointer_str(record, "/identity/cwd").map(str::to_string),
        title: pointer_str(record, "/rows/title/val").map(str::to_string),
        title_input: pointer_str(record, "/rows/titleInput/val/first/text").map(str::to_string),
        started_at: record
            .pointer("/identity/createdAt")
            .and_then(Value::as_i64)
            .filter(|t| *t > 0)
            .map(|t| t.to_string()),
    }
}

fn encode_bucket(raw: &str) -> String {
    let path = normalize_path(raw);
    let body = if path.len() >= 2 && path.as_bytes()[1] == b':' {
        let drive = path.chars().next().unwrap_or('?');
        let rest = path[2..].trim_start_matches(['\\', '/']);
        format!("{drive}-{}", rest.replace(['\\', '/'], "-"))
    } else {
        path.replace(['\\', '/'], "-")
    };
    format!("--{body}--")
}

fn cwd_for_session(cache: &CacheMeta, bucket: &str, project_root: &str) -> Option<String> {
    cache
        .cwd
        .clone()
        .filter(|cwd| !cwd.trim().is_empty())
        .or_else(|| (bucket == encode_bucket(project_root)).then(|| project_root.to_string()))
}

fn decode_log(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("read DSH session: {e}"))?;
    let text = if path.to_string_lossy().ends_with(".zstd") {
        super::util::decode_zstd_frames(&bytes)
            .ok_or_else(|| "decode DSH zstd session".to_string())?
    } else {
        bytes
    };
    String::from_utf8(text).map_err(|e| format!("decode DSH UTF-8: {e}"))
}

fn title_from_log(path: &Path, session_id: &str) -> Option<String> {
    let text = decode_log(path).ok()?;
    let mut provider_title = None;
    let mut fallback_title = None;
    let mut first_user = None;
    for line in BufReader::new(text.as_bytes()).lines() {
        let Ok(line) = line else { continue };
        let Ok(event) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        match event.get("type").and_then(Value::as_str) {
            Some("session/title") => {
                let Some(title) = event.pointer("/data/title").and_then(Value::as_str) else {
                    continue;
                };
                let Some(clean) = title_text(title) else {
                    continue;
                };
                let source = event
                    .pointer("/data/source/kind")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if source == "provider" {
                    provider_title = Some(clean);
                } else {
                    fallback_title = Some(clean);
                }
            }
            Some("user/message") if first_user.is_none() => {
                let data = event.get("data").unwrap_or(&Value::Null);
                let kind = data
                    .pointer("/source/kind")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !kind.is_empty() && kind != "user" {
                    continue;
                }
                let raw = extract_text(data.get("content"));
                first_user = title_from_user_text(&raw, 80);
            }
            _ => {}
        }
    }
    provider_title
        .or(fallback_title)
        .or(first_user)
        .or_else(|| (!session_id.is_empty()).then(|| format!("DeepSeek {session_id}")))
}

fn file_time_ms(path: &Path) -> Option<String> {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis().to_string())
}

fn list_from(
    root: &Path,
    cache_root: Option<&Path>,
    project_root: &str,
) -> Vec<ExternalConversation> {
    let mut out = Vec::new();
    for bucket_dir in read_subdirs(root) {
        let bucket = bucket_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        for session_dir in read_subdirs(&bucket_dir) {
            let Some(session_id) = session_dir.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let Some(log) = session_log_path(&session_dir) else {
                continue;
            };
            let cache = read_cache(cache_root, session_id);
            let Some(cwd) = cwd_for_session(&cache, bucket, project_root) else {
                continue;
            };
            if !cwd_matches_project(&cwd, project_root) {
                continue;
            }
            let title = cache
                .title
                .as_deref()
                .and_then(title_text)
                .or_else(|| {
                    cache
                        .title_input
                        .as_deref()
                        .and_then(|text| title_from_user_text(text, 80))
                })
                .or_else(|| title_from_log(&log, session_id))
                .unwrap_or_else(|| format!("DeepSeek {session_id}"));
            out.push(ExternalConversation {
                id: format!("deepseek:{session_id}"),
                source: "deepseek".into(),
                agent_id: "deepseek".into(),
                title,
                cwd,
                started_at: cache.started_at,
                last_active_at: file_time_ms(&log),
                native_id: session_id.to_string(),
                locator: log.to_string_lossy().into_owned(),
            });
        }
    }
    out
}

pub(crate) fn discover_hits() -> Vec<super::discovery::DiscoveryHit> {
    let Some(root) = sessions_root().filter(|p| p.is_dir()) else {
        return Vec::new();
    };
    let cache_root = projcache_root();
    let mut out = Vec::new();
    for bucket_dir in read_subdirs(&root) {
        for session_dir in read_subdirs(&bucket_dir) {
            let Some(session_id) = session_dir.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let Some(log) = session_log_path(&session_dir) else {
                continue;
            };
            let cache = read_cache(cache_root.as_deref(), session_id);
            let Some(cwd) = cache.cwd.filter(|cwd| !cwd.trim().is_empty()) else {
                continue;
            };
            out.push(super::discovery::DiscoveryHit {
                cwd,
                agent_id: "deepseek",
                count: 1,
                last_active_at: file_time_ms(&log),
            });
            if out.len() >= super::discovery::MAX_HITS_PER_SOURCE {
                return out;
            }
        }
    }
    out
}

fn parse_events(text: &str, session_id: &str) -> Vec<Value> {
    let mut out = Vec::new();
    for line in BufReader::new(text.as_bytes()).lines() {
        let Ok(line) = line else { continue };
        let Ok(event) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        let data = event.get("data").unwrap_or(&Value::Null);
        let created = event
            .get("time")
            .and_then(Value::as_i64)
            .filter(|t| *t > 0)
            .map(|t| t.to_string())
            .unwrap_or_default();
        match event.get("type").and_then(Value::as_str) {
            Some("user/message") => {
                let kind = data
                    .pointer("/source/kind")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !kind.is_empty() && kind != "user" {
                    continue;
                }
                let raw = extract_text(data.get("content"));
                if super::dedup::is_resume_injection_text(&raw) {
                    out.push(user_event(session_id, &raw, &created));
                } else if let Some(clean) = clean_user_text(&raw) {
                    out.push(user_event(session_id, &clean, &created));
                }
            }
            Some("assistant/message") => {
                let message = data.get("message").unwrap_or(&Value::Null);
                let Some(blocks) = message.get("content").and_then(Value::as_array) else {
                    let text = extract_text(message.get("content"));
                    if !text.trim().is_empty() {
                        out.push(assistant_event(session_id, &text, &created, "deepseek"));
                    }
                    continue;
                };
                for (index, block) in blocks.iter().enumerate() {
                    match block.get("type").and_then(Value::as_str).unwrap_or("") {
                        "reasoning" => {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                if !text.trim().is_empty() {
                                    out.push(thought_event(
                                        session_id,
                                        text,
                                        &format!("{created}-t{index}"),
                                    ));
                                }
                            }
                        }
                        "text" => {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                if !text.trim().is_empty() {
                                    out.push(assistant_event(
                                        session_id,
                                        text,
                                        &format!("{created}-a{index}"),
                                        "deepseek",
                                    ));
                                }
                            }
                        }
                        "tool-call" => {
                            let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let id = block.get("id").and_then(Value::as_str).unwrap_or("tool");
                            let detail = block.get("arguments").and_then(Value::as_str);
                            out.push(tool_event(
                                session_id,
                                id,
                                name,
                                &format!("{created}-tc{index}"),
                                detail,
                            ));
                        }
                        _ => {}
                    }
                }
            }
            Some("tool/result") => {
                let message = data.get("message").unwrap_or(&Value::Null);
                let id = message
                    .get("toolCallId")
                    .or_else(|| message.get("tool_call_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let detail = extract_text(message.get("content"));
                out.push(tool_event(
                    session_id,
                    id,
                    "tool_result",
                    &created,
                    Some(&detail),
                ));
            }
            _ => {}
        }
    }
    out
}

impl AgentParser for DeepSeekParser {
    fn source(&self) -> &'static str {
        "deepseek"
    }

    fn agent_id(&self) -> &'static str {
        "deepseek"
    }

    fn list(&self, project_root: &str) -> Result<Vec<ExternalConversation>, String> {
        let Some(root) = sessions_root().filter(|p| p.is_dir()) else {
            return Ok(Vec::new());
        };
        let cache_root = projcache_root();
        Ok(list_from(&root, cache_root.as_deref(), project_root))
    }

    fn load(&self, locator: &str) -> Result<Vec<Value>, String> {
        let path = Path::new(locator);
        let session_id = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|s| s.to_str())
            .unwrap_or("deepseek");
        let text = decode_log(path)?;
        Ok(parse_events(&text, session_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tempdir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "marionette-dsh-parser-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_user_and_assistant_without_injected_context() {
        let lines = [
            json!({
                "type": "user/message", "time": 1000,
                "data": {
                    "source": {"kind": "user"},
                    "content": [{"type": "text", "text": "<marionette-memory>memory</marionette-memory>Real request"}]
                }
            }),
            json!({
                "type": "user/message", "time": 1001,
                "data": {
                    "source": {"kind": "runtime-context"},
                    "content": [{"type": "text", "text": "machine context"}]
                }
            }),
            json!({
                "type": "assistant/message", "time": 1002,
                "data": {"message": {"content": [{"type": "text", "text": "Done"}]}}
            }),
        ]
        .into_iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("\n");
        let events = parse_events(&lines, "s1");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["text"], "Real request");
        assert_eq!(events[1]["text"], "Done");
    }

    #[test]
    fn lists_project_from_cache_and_highest_log_generation() {
        let root = tempdir("list");
        let sessions = root.join("sessions");
        let bucket = sessions.join(encode_bucket(r"D:\Projects\App"));
        let session = bucket.join("session-1");
        fs::create_dir_all(&session).unwrap();
        fs::write(session.join("session.v3.jsonl.zstd"), b"old").unwrap();
        fs::write(session.join("session.v4.jsonl.zstd"), b"new").unwrap();
        let cache = root
            .join("storages")
            .join("session_projcache")
            .join("sessions");
        fs::create_dir_all(&cache).unwrap();
        fs::write(
            cache.join("session-1.json"),
            json!({
                "record": {
                    "identity": {"cwd": r"D:\Projects\App", "createdAt": 1234},
                    "rows": {"title": {"val": "Fix the importer"}}
                }
            })
            .to_string(),
        )
        .unwrap();

        let rows = list_from(&sessions, Some(&cache), r"D:\Projects\App");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "Fix the importer");
        assert_eq!(rows[0].started_at.as_deref(), Some("1234"));
        assert!(rows[0].locator.ends_with("session.v4.jsonl.zstd"));
        let _ = fs::remove_dir_all(root);
    }
}
