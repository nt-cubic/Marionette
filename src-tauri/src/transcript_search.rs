//! Cross-session transcript body search (plan-t3code-adoption 4A / audit A3).
//!
//! Index shape: one JSONL sidecar per session under `<global>/search/<id>.idx2`,
//! one row per searchable event:
//!
//! ```json
//! {"i":12,"k":"user_message","c":"2026-11-28T…","m":"…","t":"原文","l":"原文小写"}
//! ```
//!
//! `t` keeps visible text with original casing. A raw encoded-line match
//! cheaply narrows the scan. Parsed matches must also contain the query in
//! `l`, excluding hits in timestamps, kinds and other index metadata.
//!
//! Searchable text is You/Reply/thought bodies and tool titles. Raw tool
//! output bodies stay out on purpose (audit D3: raw tool bodies never enter
//! snapshot/preview surfaces). Thought bodies ARE indexed — they are agent
//! output the user saw, unlike tool payloads.
//!
//! Freshness: the sidecar's mtime is compared against the transcript's; stale
//! files rebuild on demand under a per-call budget so one 24 MB transcript
//! cannot stall a keystroke. Each batch returns a cursor so the live query can
//! continue in order, without repeatedly scanning previously visited sessions.
//!
//! Red line: tests use temp roots; nothing here touches the real
//! `~/.marionette` (storage/test red line).

mod legacy;

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::time::UNIX_EPOCH;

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
    /// 1-based nonblank line number, matching the transcript window reader.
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
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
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
    search_dir_for(global_dir).join(format!("{}.idx2", sanitize_session_id(session_id)))
}

/// Text worth searching, per transcript event. `None` = skip the event.
fn searchable_text(event: &Value) -> Option<(String, String)> {
    let kind = event.get("type").and_then(Value::as_str)?.to_string();
    let text = match kind.as_str() {
        // Rich prompts persist the text shown in the conversation separately
        // from the instructions, citation snapshots and model IDs sent to ACP.
        // Plain / older messages keep their original text.
        "user_message" => event
            .get("searchText")
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| legacy::visible(event)),
        "assistant_message" | "thought" | "notice" => event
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
    let mut out = fs::File::create(&tmp).map_err(|error| format!("create idx failed: {error}"))?;
    let mut written: u64 = 0;
    let mut index = 0_usize;
    for line in BufReader::new(file).lines() {
        let line = line.map_err(|error| format!("read transcript failed: {error}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // The window loader also counts only nonblank rows, including damaged ones.
        index += 1;
        let Ok(event) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some((text, lowered)) = searchable_text(&event) else {
            continue;
        };
        let row = json!({
            "i": index,
            "k": event.get("type").and_then(Value::as_str).unwrap_or(""),
            "c": event.get("createdAt").and_then(Value::as_str).unwrap_or(""),
            "m": event.get("messageId").or_else(|| event.get("toolCallId")).and_then(Value::as_str),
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
    // Lowercasing can change both the UTF-8 length and the number of
    // characters (İ → i + combining dot, K → k). Translate the hit back to
    // a source character index. Never slice the source at a folded byte offset,
    // even for an old or truncated sidecar with inconsistent text.
    let mut folded_offset = 0;
    let mut position = 0;
    for ch in text.chars() {
        folded_offset += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
        if folded_offset > byte_pos {
            break;
        }
        position += 1_usize;
    }
    let start = position.saturating_sub(MAX_SNIPPET_CONTEXT);
    let mut chars = text.chars().skip(start);
    let mut snippet = String::new();
    if start != 0 {
        snippet.push('…');
    }
    snippet.extend(chars.by_ref().take(MAX_SNIPPET_CONTEXT * 2));
    if chars.next().is_some() {
        snippet.push('…');
    }
    snippet
}

/// Parse one matching idx row into a hit. `lowered` search guarantees the `l`
/// field matched; the snippet comes from the original `t`.
fn row_to_hit(session_id: &str, row: &Value, query: &str) -> Option<TranscriptSearchHit> {
    let text = row.get("t").and_then(Value::as_str)?;
    let lowered = row.get("l").and_then(Value::as_str).unwrap_or(text);
    // A fast match on the encoded line might be the event kind, timestamp
    // or message id. Only visible text counts toward the result budget.
    if !lowered.contains(query) {
        return None;
    }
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
    // Match serialized paths, quotes, newlines and tabs in the same encoding
    // as the JSON sidecar, then verify the original query in row_to_hit.
    let encoded = serde_json::to_string(query).map_err(|e| e.to_string())?;
    let needle = encoded
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(query);
    for line in BufReader::new(file).lines() {
        if hits.len() >= max_hits {
            break;
        }
        let Ok(line) = line else { continue };
        if !line.contains(needle) {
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

#[derive(serde::Serialize, Default, Debug)]
pub struct SearchBatch {
    pub hits: Vec<TranscriptSearchHit>,
    /// Number of candidate sessions fully considered, including empty ones.
    pub consumed: usize,
    pub failed: usize,
}

// Rebuilders share the temporary name for a session. Never hold the app's
// storage lock here. Fast scans of already-built indexes remain concurrent.
static REBUILD: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn stale(idx: &Path, transcript_time: std::time::SystemTime) -> bool {
    fs::metadata(idx)
        .and_then(|meta| meta.modified())
        .map_or(true, |modified| modified < transcript_time)
}

fn refresh(transcript: &Path, idx: &Path) -> Result<(), String> {
    let _guard = REBUILD.lock().unwrap_or_else(|poison| poison.into_inner());
    let before = fs::metadata(transcript).map_err(|error| error.to_string())?;
    let modified = before.modified().map_err(|error| error.to_string())?;
    if !stale(idx, modified) {
        return Ok(());
    }
    rebuild_idx(transcript, idx)?;
    let after = fs::metadata(transcript);
    if !after.is_ok_and(|m| m.len() == before.len() && m.modified().ok() == Some(modified)) {
        // A growing or rewritten transcript must not receive an apparently
        // fresh sidecar based on its old contents.
        let _ = fs::remove_file(idx);
        return Err("conversation changed during indexing".to_owned());
    }
    let _ = fs::remove_file(idx.with_extension("idx"));
    Ok(())
}

/// The client supplies sessions in recency order. Process a contiguous prefix
/// so the next request can resume from a stable cursor, and new hits always
/// append after the ones the user already sees.
pub fn search_batch(
    global_dir: &Path,
    sessions: &[SearchSessionInput],
    transcript_path_of: &dyn Fn(&str) -> Option<PathBuf>,
    query: &str,
    limit: usize,
) -> Result<SearchBatch, String> {
    let query = query.trim().to_lowercase();
    let mut batch = SearchBatch::default();
    if query.is_empty() {
        return Ok(batch);
    }
    fs::create_dir_all(search_dir_for(global_dir))
        .map_err(|error| format!("create search dir failed: {error}"))?;
    let limit = limit.clamp(1, 50);
    let mut rebuilt_bytes: u64 = 0;
    let mut rebuilt_files: usize = 0;
    for session in sessions.iter().take(MAX_SESSIONS_PER_QUERY) {
        if batch.hits.len() >= limit {
            break;
        }
        let Some(path) = transcript_path_of(&session.id) else {
            batch.consumed += 1;
            continue;
        };
        let meta = match fs::metadata(&path) {
            Ok(meta) => meta,
            Err(error) => {
                batch.consumed += 1;
                if error.kind() != std::io::ErrorKind::NotFound {
                    batch.failed += 1;
                }
                continue;
            }
        };
        let idx = idx_path_for(global_dir, &session.id);
        if meta.modified().map_or(true, |time| stale(&idx, time)) {
            if rebuilt_files >= MAX_REBUILD_FILES || rebuilt_bytes >= MAX_REBUILD_BYTES {
                break;
            }
            rebuilt_bytes = rebuilt_bytes.saturating_add(meta.len());
            rebuilt_files += 1;
            if let Err(error) = refresh(&path, &idx) {
                batch.failed += 1;
                batch.consumed += 1;
                crate::debug_log::append(
                    "search",
                    "warn",
                    &session.id,
                    &format!("rebuild idx failed: {error}"),
                    None,
                );
                continue;
            }
        }
        batch.consumed += 1;
        let remaining = limit - batch.hits.len();
        match scan_idx(&idx, &session.id, &query, remaining) {
            Ok(Some(mut found)) => batch.hits.append(&mut found),
            Ok(None) => {}
            Err(error) => {
                batch.failed += 1;
                crate::debug_log::append("search", "warn", &session.id, &error, None);
            }
        }
    }
    Ok(batch)
}

#[cfg(test)]
fn search_transcripts(
    global_dir: &Path,
    sessions: &[SearchSessionInput],
    transcript_path_of: &dyn Fn(&str) -> Option<PathBuf>,
    query: &str,
    limit: usize,
) -> Result<Vec<TranscriptSearchHit>, String> {
    Ok(search_batch(global_dir, sessions, transcript_path_of, query, limit)?.hits)
}

/// Remove a session's sidecar (session delete / transcript rewrite teardown).
pub fn forget_idx(global_dir: &Path, session_id: &str) {
    let idx = idx_path_for(global_dir, session_id);
    let _ = fs::remove_file(&idx);
    let _ = fs::remove_file(idx.with_extension("idx"));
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
                event(
                    "user_message",
                    "帮我改一下 Nginx 的缓存配置",
                    "2026-11-28T09:00:00Z",
                ),
                event(
                    "assistant_message",
                    "Cache Rules 已更新，缓存命中环见下图",
                    "2026-11-28T09:00:05Z",
                ),
            ],
        );
        let sessions = vec![input("s1")];
        let hits =
            search_transcripts(&root, &sessions, &|id| paths_of(&root, id), "缓存", 10).unwrap();
        assert_eq!(hits.len(), 2, "both events mention 缓存: {hits:?}");
        assert!(
            hits[0].snippet.contains("Nginx"),
            "original casing kept: {}",
            hits[0].snippet
        );

        let hits = search_transcripts(
            &root,
            &sessions,
            &|id| paths_of(&root, id),
            "cache rules",
            10,
        )
        .unwrap();
        assert_eq!(hits.len(), 1, "only the reply matches: {hits:?}");
        assert!(
            hits[0].snippet.contains("Cache Rules"),
            "{}",
            hits[0].snippet
        );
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
            &[json!({
                "type": "tool_call",
                "title": "Read config.toml",
                "text": "HUGE-BODY secret-token-value",
                "createdAt": "2026-11-28T09:01:00Z",
            })],
        );
        let sessions = vec![input("s2")];
        let body = search_transcripts(
            &root,
            &sessions,
            &|id| paths_of(&root, id),
            "secret-token",
            10,
        )
        .unwrap();
        assert!(
            body.is_empty(),
            "raw tool body must not be indexed: {body:?}"
        );
        let title = search_transcripts(
            &root,
            &sessions,
            &|id| paths_of(&root, id),
            "read config",
            10,
        )
        .unwrap();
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
            write_transcript(
                &path,
                &[event(
                    "user_message",
                    &format!("alpha seed {id}"),
                    "2026-11-28T09:02:00Z",
                )],
            );
        }
        let sessions: Vec<SearchSessionInput> =
            ["a", "b", "c"].iter().map(|id| input(id)).collect();
        let resolve = |id: &str| paths_of(&root, id);

        // Prime all three, then age the transcripts past their sidecars.
        search_transcripts(&root, &sessions, &resolve, "alpha", 10).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        for id in ["a", "b", "c"] {
            let path = root.join("transcripts").join(format!("{id}.jsonl"));
            write_transcript(
                &path,
                &[event(
                    "user_message",
                    &format!("alpha seed {id}"),
                    "2026-11-28T09:02:00Z",
                )],
            );
            let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
            writeln!(
                out,
                "{}",
                event(
                    "user_message",
                    &format!("fresh word {id}"),
                    "2026-11-28T09:03:00Z"
                )
            )
            .unwrap();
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
        write_transcript(
            &transcript,
            &[event(
                "user_message",
                "hello searchable",
                "2026-11-28T09:04:00Z",
            )],
        );
        let sessions = vec![input("gone")];
        search_transcripts(
            &root,
            &sessions,
            &|id| paths_of(&root, id),
            "searchable",
            10,
        )
        .unwrap();
        let idx = idx_path_for(&root, "gone");
        assert!(idx.exists());
        forget_idx(&root, "gone");
        assert!(!idx.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cursor_reaches_cold_older_sessions_and_upgrades_a_legacy_index() {
        let root = temp_root("cursor");
        fs::create_dir_all(root.join("transcripts")).unwrap();
        fs::create_dir_all(search_dir_for(&root)).unwrap();
        let mut sessions = vec![input("empty")];
        for id in ["one", "two", "three", "four", "five"] {
            sessions.push(input(id));
            let text = if id == "five" { "target" } else { "other" };
            write_transcript(
                &paths_of(&root, id).unwrap(),
                &[event("user_message", text, "ts")],
            );
        }
        let old = idx_path_for(&root, "five").with_extension("idx");
        fs::write(&old, "old index").unwrap();
        let mut seen = 0;
        for expected in [3, 2, 1] {
            let page = search_batch(
                &root,
                &sessions[seen..],
                &|id| paths_of(&root, id),
                "target",
                12,
            )
            .unwrap();
            assert_eq!(page.consumed, expected);
            assert_eq!(page.failed, 0);
            seen += page.consumed;
            if seen == sessions.len() {
                assert_eq!(page.hits[0].session_id, "five");
            } else {
                assert!(page.hits.is_empty());
            }
        }
        assert!(!old.exists());
        let warm = search_batch(&root, &sessions, &|id| paths_of(&root, id), "target", 12).unwrap();
        assert_eq!(warm.consumed, 6);
        assert_eq!(warm.hits.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn searches_rich_prompts_as_seen_in_the_conversation() {
        let root = temp_root("rich");
        fs::create_dir_all(root.join("transcripts")).unwrap();
        let mut rich = event(
            "user_message",
            "看图 @custom-local-22\n\n[private hint]",
            "ts",
        );
        rich["searchText"] = json!("看图 @校对员 · 注意这里");
        write_transcript(&paths_of(&root, "s1").unwrap(), &[rich]);
        for (needle, expected) in [
            ("校对员", 1),
            ("注意这里", 1),
            ("custom-local", 0),
            ("private hint", 0),
        ] {
            let hits =
                search_transcripts(&root, &[input("s1")], &|id| paths_of(&root, id), needle, 10)
                    .unwrap();
            assert_eq!(hits.len(), expected, "{needle}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn snippets_map_expanded_lowercase_back_to_the_original_text() {
        let text = format!("{}这是 Needle 的位置", "İ".repeat(500));
        let snippet = snippet_for(&text, &text.to_lowercase(), "needle");
        assert!(snippet.contains("这是 Needle 的位置"));
        assert!(snippet.chars().count() <= MAX_SNIPPET_CONTEXT * 2 + 2);
        let shrinking = format!("{}小写后更短 mark {}", "K".repeat(180), "。".repeat(140));
        assert!(
            snippet_for(&shrinking, &shrinking.to_lowercase(), "mark").contains("小写后更短 mark")
        );
    }

    #[test]
    fn find_windows_paths_and_quoted_literals_in_json_lines() {
        let root = temp_root("path");
        fs::create_dir_all(root.join("transcripts")).unwrap();
        let text = "打开 D:\\Project\\Lighthouse\\src\\\"hello\"\n下一行";
        write_transcript(
            &paths_of(&root, "win").unwrap(),
            &[event("user_message", text, "ts")],
        );
        for needle in ["d:\\project\\lighthouse", "\"hello\"", "hello\"\n下一行"] {
            let hits = search_transcripts(
                &root,
                &[input("win")],
                &|id| paths_of(&root, id),
                needle,
                10,
            )
            .unwrap();
            assert_eq!(hits.len(), 1, "needle {needle:?}");
            assert_eq!(hits[0].snippet, text);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn index_metadata_is_not_a_message_match() {
        let root = temp_root("metadata");
        fs::create_dir_all(root.join("transcripts")).unwrap();
        write_transcript(
            &paths_of(&root, "s1").unwrap(),
            &[event("assistant_message", "visible", "2026-12-31")],
        );
        for needle in ["assistant_message", "2026-12-31", "msg-", "s1"] {
            let hits =
                search_transcripts(&root, &[input("s1")], &|id| paths_of(&root, id), needle, 10)
                    .unwrap();
            assert!(hits.is_empty(), "metadata matched {needle:?}: {hits:?}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cjk_snippet_never_panics_on_char_boundaries() {
        let root = temp_root("snippet");
        let transcript = root.join("transcripts").join("s3.jsonl");
        fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        let long = format!("{}针{}", "这".repeat(400), "对".repeat(400));
        write_transcript(
            &transcript,
            &[event("user_message", &long, "2026-11-28T09:05:00Z")],
        );
        let sessions = vec![input("s3")];
        let hits =
            search_transcripts(&root, &sessions, &|id| paths_of(&root, id), "针对", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("针对"));
        assert!(hits[0].snippet.chars().count() <= MAX_SNIPPET_CONTEXT * 2 + 8);
        let _ = fs::remove_dir_all(&root);
    }
}
