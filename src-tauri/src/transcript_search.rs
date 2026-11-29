//! Cross-session transcript body search (plan-t3code-adoption 4A / audit A3).
//!
//! Index shape: one JSONL sidecar per session under `<global>/search/<id>.idx`,
//! one row per searchable event:
//!
//! ```json
//! {"i":12,"k":"user_message","c":"2026-11-28T…","m":"…","t":"原文","l":"原文小写"}
//! ```
//!
//! `t` keeps the original text (snippets read naturally); `l` is its lowercase
//! copy so the scan can be a raw `line.contains(lowercase_query)` with zero
//! per-row parsing — the lowercase field is the only place a case-insensitive
//! hit can come from, and metadata fields (digits/timestamps) never match a
//! real query. Only matched lines get parsed, to build the snippet.
//!
//! Searchable text is You/Reply/thought bodies and tool titles. Raw tool
//! output bodies stay out on purpose (audit D3: raw tool bodies never enter
//! snapshot/preview surfaces). Thought bodies ARE indexed — they are agent
//! output the user saw, unlike tool payloads.
//!
//! Freshness: the sidecar's mtime is compared against the transcript's; stale
//! files rebuild on demand under a per-call budget so one 24 MB transcript
//! cannot stall a keystroke (un-rebuilt sessions are simply skipped for that
//! query — honest absence, never wrong hits).
//!
//! Red line: tests use temp roots; nothing here touches the real
//! `~/.marionette` (storage/test red line).

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

/// Sessions the frontend offered to this query (it already owns the visible,
/// non-archived shelf list and its recency order).
#[derive(serde::Deserialize)]
pub struct SearchSessionInput {
    #[serde(rename = "id")]
    pub id: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub label: String,
}

#[derive(serde::Serialize, Debug)]
pub struct TranscriptSearchHit {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    /// Event kind, passed through so the frontend can map a locate ref.
    pub kind: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "messageId", skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// Event index inside the transcript (1-based line number of the JSONL).
    pub index: usize,
    pub snippet: String,
}

const MAX_SESSIONS_PER_QUERY: usize = 400;
/// Per-call rebuild budget: two stale sessions (or 64 MB combined). A first
/// query after a long session's growth may leave further sessions stale; they
/// rebuild on the next query instead of stalling this one.
const MAX_REBUILD_FILES: usize = 2;
const MAX_REBUILD_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SNIPPET_CONTEXT: usize = 72;
const MAX_TEXT_PER_EVENT: usize = 8_000;

pub fn sanitize_session_id(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if clean == raw {
        clean
    } else {
        // Collisions are impossible to care about beyond a stable tag.
        format!("{clean}-{}", simple_hash(raw))
    }
}

fn simple_hash(value: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in value.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
    format!("{hash:016x}")
}

fn search_dir_for(global_dir: &Path) -> PathBuf {
    global_dir.join("search")
}

fn idx_path_for(global_dir: &Path, session_id: &str) -> PathBuf {
    search_dir_for(global_dir).join(format!("{}.idx", sanitize_session_id(session_id)))
}

fn mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).ok().and_then(|meta| meta.modified().ok())
}

fn mtime_millis(path: &Path) -> u128 {
    mtime(path)
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Text worth searching, per transcript event. `None` = skip the event.
fn searchable_text(event: &Value) -> Option<(String, String)> {
    let kind = event.get("type").and_then(Value::as_str)?.to_string();
    let text = match kind.as_str() {
        "user_message" | "assistant_message" | "thought" | "notice" => event
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "tool_call" => event
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        _ => return None,
    };
    if text.trim().is_empty() {
        return None;
    }
    let mut text = text;
    if text.chars().count() > MAX_TEXT_PER_EVENT {
        text = text.chars().take(MAX_TEXT_PER_EVENT).collect();
    }
    let lowered = text.to_lowercase();
    Some((text, lowered))
}

/// Rebuild one session's sidecar from its transcript. Returns bytes written.
fn rebuild_idx(transcript_path: &Path, idx_path: &Path) -> Result<u64, String> {
    let file = fs::File::open(transcript_path)
        .map_err(|error| format!("open transcript failed: {error}"))?;
    let tmp = idx_path.with_extension("idx.tmp");
    let mut out = fs::File::create(&tmp)
        .map_err(|error| format!("create idx failed: {error}"))?;
    let mut written: u64 = 0;
    for (index, line) in BufReader::new(file).lines().enumerate() {
        let line = line.map_err(|error| format!("read transcript failed: {error}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(event) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some((text, lowered)) = searchable_text(&event) else {
            continue;
        };
        let row = json!({
            "i": index + 1,
            "k": event.get("type").and_then(Value::as_str).unwrap_or(""),
            "c": event.get("createdAt").and_then(Value::as_str).unwrap_or(""),
            "m": event.get("messageId").and_then(Value::as_str),
            "t": text,
            "l": lowered,
        });
        writeln!(out, "{row}").map_err(|error| format!("write idx failed: {error}"))?;
        written += 1;
    }
    drop(out);
    // Atomic swap so a crashed rebuild never leaves a half-written index
    // pretending to be fresh (its mtime would be newer than the transcript).
    fs::rename(&tmp, idx_path).map_err(|error| format!("swap idx failed: {error}"))?;
    Ok(written)
}

fn snippet_for(text: &str, lowered: &str, query: &str) -> String {
    let Some(byte_pos) = lowered.find(query) else {
        return text.chars().take(MAX_SNIPPET_CONTEXT * 2).collect();
    };
    // Walk to the char boundary at/after the byte hit, then take context chars.
    let start_byte = lowered[..byte_pos]
        .char_indices()
        .rev()
        .nth(MAX_SNIPPET_CONTEXT)
        .map(|(i, _)| i)
        .unwrap_or(0);
    let end_byte = lowered[byte_pos..]
        .char_indices()
        .nth(MAX_SNIPPET_CONTEXT)
        .map(|(i, _)| byte_pos + i)
        .unwrap_or(lowered.len());
    let mut start = start_byte;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    let mut end = end_byte.min(text.len());
    while end < text.len() && !text.is_char_boundary(end) {
        end += 1;
    }
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < text.len() { "…" } else { "" };
    format!("{prefix}{}{suffix}", &text[start..end])
}

/// Parse one matching idx row into a hit. `lowered` search guarantees the `l`
/// field matched; the snippet comes from the original `t`.
fn row_to_hit(session_id: &str, row: &Value, query: &str) -> Option<TranscriptSearchHit> {
    let text = row.get("t").and_then(Value::as_str)?;
    let lowered = row.get("l").and_then(Value::as_str).unwrap_or(text);
    Some(TranscriptSearchHit {
        session_id: session_id.to_string(),
        kind: row
            .get("k")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        created_at: row
            .get("c")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        message_id: row
            .get("m")
            .and_then(Value::as_str)
            .filter(|m| !m.is_empty())
            .map(|m| m.to_string()),
        index: row.get("i").and_then(Value::as_u64).unwrap_or(0) as usize,
        snippet: snippet_for(text, lowered, query),
    })
}

/// Scan one session's idx for the query. `Ok(None)` = no hit (or unusable idx).
fn scan_idx(
    idx_path: &Path,
    session_id: &str,
    query: &str,
    max_hits: usize,
) -> Result<Option<Vec<TranscriptSearchHit>>, String> {
    let file = fs::File::open(idx_path).map_err(|error| format!("open idx failed: {error}"))?;
    let mut hits = Vec::new();
    for line in BufReader::new(file).lines() {
        if hits.len() >= max_hits {
            break;
        }
        let Ok(line) = line else { continue };
        if !line.contains(query) {
            continue;
        }
        let Ok(row) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(hit) = row_to_hit(session_id, &row, query) {
            hits.push(hit);
        }
    }
    if hits.is_empty() {
        Ok(None)
    } else {
        Ok(Some(hits))
    }
}

struct SessionPaths {
    id: String,
    transcript: PathBuf,
    idx: PathBuf,
}

/// Query across sessions. Caller resolves paths (storage lock held only for
/// path resolution, never for the scan).
pub fn search_transcripts(
    global_dir: &Path,
    sessions: &[SearchSessionInput],
    transcript_path_of: &dyn Fn(&str) -> Option<PathBuf>,
    query: &str,
    limit: usize,
) -> Result<Vec<TranscriptSearchHit>, String> {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let dir = search_dir_for(global_dir);
    fs::create_dir_all(&dir).map_err(|error| format!("create search dir failed: {error}"))?;

    let mut paths: Vec<SessionPaths> = Vec::new();
    for session in sessions.iter().take(MAX_SESSIONS_PER_QUERY) {
        let Some(transcript) = transcript_path_of(&session.id) else {
            continue;
        };
        paths.push(SessionPaths {
            id: session.id.clone(),
            idx: idx_path_for(global_dir, &session.id),
            transcript,
        });
    }

    // Rebuild stale sidecars under the budget (newest-transcript first so the
    // sessions the user actually works in get indexed before the long tail).
    paths.sort_by(|a, b| {
        mtime_millis(&b.transcript).cmp(&mtime_millis(&a.transcript))
    });
    let mut rebuilt_bytes: u64 = 0;
    let mut rebuilt_files: usize = 0;
    for entry in &paths {
        let stale = mtime_millis(&entry.idx) < mtime_millis(&entry.transcript);
        if !stale {
            continue;
        }
        if rebuilt_files >= MAX_REBUILD_FILES || rebuilt_bytes >= MAX_REBUILD_BYTES {
            break;
        }
        let size = fs::metadata(&entry.transcript)
            .map(|meta| meta.len())
            .unwrap_or(0);
        rebuilt_bytes += size;
        rebuilt_files += 1;
        if let Err(error) = rebuild_idx(&entry.transcript, &entry.idx) {
            crate::debug_log::append(
                "search",
                "warn",
                &entry.id,
                &format!("rebuild idx failed: {error}"),
                None,
            );
        }
    }

    let limit = limit.clamp(1, 50);
    let mut hits: Vec<TranscriptSearchHit> = Vec::new();
    for entry in &paths {
        if hits.len() >= limit {
            break;
        }
        if mtime_millis(&entry.idx) < mtime_millis(&entry.transcript) {
            // Still stale after the budget: skip rather than serve old text.
            continue;
        }
        let remaining = limit - hits.len();
        match scan_idx(&entry.idx, &entry.id, &query, remaining) {
            Ok(Some(mut found)) => hits.append(&mut found),
            Ok(None) => {}
            Err(error) => {
                crate::debug_log::append("search", "warn", &entry.id, &error, None);
            }
        }
    }
    Ok(hits)
}

/// Remove a session's sidecar (session delete / transcript rewrite teardown).
pub fn forget_idx(global_dir: &Path, session_id: &str) {
    let _ = fs::remove_file(idx_path_for(global_dir, session_id));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "marionette-search-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_transcript(path: &Path, lines: &[Value]) {
        let mut out = fs::File::create(path).unwrap();
        for event in lines {
            writeln!(out, "{event}").unwrap();
        }
    }

    fn event(kind: &str, text: &str, created: &str) -> Value {
        json!({
            "type": kind,
            "text": text,
            "title": text,
            "createdAt": created,
            "messageId": format!("msg-{}", simple_hash(created)),
        })
    }

    fn input(id: &str) -> SearchSessionInput {
        SearchSessionInput {
            id: id.to_string(),
            label: String::new(),
        }
    }

    fn paths_of(root: &Path, id: &str) -> Option<PathBuf> {
        Some(root.join("transcripts").join(format!("{id}.jsonl")))
    }

    #[test]
    fn finds_cjk_and_case_insensitive_hits_with_original_casing() {
        let root = temp_root("cjk");
        let transcript = root.join("transcripts").join("s1.jsonl");
        fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        write_transcript(
            &transcript,
            &[
                event("user_message", "帮我改一下 Nginx 的缓存配置", "2026-11-28T09:00:00Z"),
                event("assistant_message", "Cache Rules 已更新，缓存命中环见下图", "2026-11-28T09:00:05Z"),
            ],
        );
        let sessions = vec![input("s1")];
        let hits = search_transcripts(
            &root,
            &sessions,
            &|id| paths_of(&root, id),
            "缓存",
            10,
        )
        .unwrap();
        assert_eq!(hits.len(), 2, "both events mention 缓存: {hits:?}");
        assert!(hits[0].snippet.contains("Nginx"), "original casing kept: {}", hits[0].snippet);

        let hits = search_transcripts(
            &root,
            &sessions,
            &|id| paths_of(&root, id),
            "cache rules",
            10,
        )
        .unwrap();
        assert_eq!(hits.len(), 1, "only the reply matches: {hits:?}");
        assert!(hits[0].snippet.contains("Cache Rules"), "{}", hits[0].snippet);
        assert_eq!(hits[0].kind, "assistant_message");
        assert!(hits[0].message_id.is_some());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_bodies_stay_out_titles_are_searched() {
        let root = temp_root("tool");
        let transcript = root.join("transcripts").join("s2.jsonl");
        fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        write_transcript(
            &transcript,
            &[
                json!({
                    "type": "tool_call",
                    "title": "Read config.toml",
                    "text": "HUGE-BODY secret-token-value",
                    "createdAt": "2026-11-28T09:01:00Z",
                }),
            ],
        );
        let sessions = vec![input("s2")];
        let body = search_transcripts(&root, &sessions, &|id| paths_of(&root, id), "secret-token", 10).unwrap();
        assert!(body.is_empty(), "raw tool body must not be indexed: {body:?}");
        let title = search_transcripts(&root, &sessions, &|id| paths_of(&root, id), "read config", 10).unwrap();
        assert_eq!(title.len(), 1);
        assert_eq!(title[0].kind, "tool_call");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_idx_rebuilds_on_demand_up_to_budget() {
        let root = temp_root("stale");
        fs::create_dir_all(root.join("transcripts")).unwrap();
        for id in ["a", "b", "c"] {
            let path = root.join("transcripts").join(format!("{id}.jsonl"));
            write_transcript(&path, &[event("user_message", &format!("alpha seed {id}"), "2026-11-28T09:02:00Z")]);
        }
        let sessions: Vec<SearchSessionInput> = ["a", "b", "c"].iter().map(|id| input(id)).collect();
        let resolve = |id: &str| paths_of(&root, id);

        // Prime all three, then age the transcripts past their sidecars.
        search_transcripts(&root, &sessions, &resolve, "alpha", 10).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        for id in ["a", "b", "c"] {
            let path = root.join("transcripts").join(format!("{id}.jsonl"));
            write_transcript(&path, &[event("user_message", &format!("alpha seed {id}"), "2026-11-28T09:02:00Z")]);
            let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
            writeln!(out, "{}", event("user_message", &format!("fresh word {id}"), "2026-11-28T09:03:00Z")).unwrap();
        }

        // Budget = 2: two sessions see the new content, the honest third skips.
        let first = search_transcripts(&root, &sessions, &resolve, "fresh word", 10).unwrap();
        let rebuilt: Vec<&str> = first.iter().map(|h| h.session_id.as_str()).collect();
        assert_eq!(rebuilt.len(), 2, "budget honoured: {first:?}");

        // The next query rebuilds the remaining one; by then every session
        // carries the appended marker, so all three match.
        let second = search_transcripts(&root, &sessions, &resolve, "fresh word", 10).unwrap();
        assert_eq!(second.len(), 3, "remaining session caught up: {second:?}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn forget_removes_the_sidecar() {
        let root = temp_root("forget");
        let transcript = root.join("transcripts").join("gone.jsonl");
        fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        write_transcript(&transcript, &[event("user_message", "hello searchable", "2026-11-28T09:04:00Z")]);
        let sessions = vec![input("gone")];
        search_transcripts(&root, &sessions, &|id| paths_of(&root, id), "searchable", 10).unwrap();
        let idx = idx_path_for(&root, "gone");
        assert!(idx.exists());
        forget_idx(&root, "gone");
        assert!(!idx.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cjk_snippet_never_panics_on_char_boundaries() {
        let root = temp_root("snippet");
        let transcript = root.join("transcripts").join("s3.jsonl");
        fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        let long = format!("{}针{}", "这".repeat(400), "对".repeat(400));
        write_transcript(&transcript, &[event("user_message", &long, "2026-11-28T09:05:00Z")]);
        let sessions = vec![input("s3")];
        let hits = search_transcripts(&root, &sessions, &|id| paths_of(&root, id), "针对", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("针对"));
        assert!(hits[0].snippet.chars().count() <= MAX_SNIPPET_CONTEXT * 2 + 8);
        let _ = fs::remove_dir_all(&root);
    }
}
