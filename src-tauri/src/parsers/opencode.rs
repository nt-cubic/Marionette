//! OpenCode SQLite: `~/.local/share/opencode/opencode.db` (read-only, cwd-filtered).

use super::path_norm::{cwd_matches_project, normalize_path};
use super::util::{
    assistant_event, clean_user_text, env_dir, first_existing_file, home_join, thought_event,
    title_from_user_text, title_text, tool_event, user_event,
};
use super::{AgentParser, ExternalConversation};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;

pub struct OpenCodeParser;

fn opencode_db_path() -> Option<PathBuf> {
    let home = super::util::home_dir()?;
    first_existing_file([
        env_dir("OPENCODE_DATA_DIR")
            .unwrap_or_else(|| home.join(".local").join("share").join("opencode"))
            .join("opencode.db"),
        home.join(".local")
            .join("share")
            .join("opencode")
            .join("opencode.db"),
        home.join(".config").join("opencode").join("opencode.db"),
        home.join("AppData")
            .join("Local")
            .join("opencode")
            .join("opencode.db"),
        home_join(".opencode")
            .unwrap_or_default()
            .join("opencode.db"),
    ])
}

fn open_ro(path: &PathBuf) -> Result<Connection, String> {
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("open opencode.db: {e}"))
}

fn millis_to_iso(ms: i64) -> String {
    ms.to_string()
}

/// Discovery (P1-6): one row per distinct session directory, counted in SQL.
pub(crate) fn discover_hits() -> Vec<super::discovery::DiscoveryHit> {
    use super::discovery::DiscoveryHit;
    let Some(db_path) = opencode_db_path() else {
        return Vec::new();
    };
    let Ok(conn) = open_ro(&db_path) else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT directory, COUNT(*), MAX(time_updated)
         FROM session
         WHERE directory IS NOT NULL AND TRIM(directory) <> ''
           AND (parent_id IS NULL OR parent_id = '')
         GROUP BY directory
         ORDER BY MAX(time_updated) DESC
         LIMIT 500",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, Option<i64>>(2)?,
        ))
    }) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (directory, count, updated) = row;
        out.push(DiscoveryHit {
            cwd: directory,
            agent_id: "opencode",
            count: count.max(1) as u32,
            last_active_at: updated.filter(|t| *t > 0).map(millis_to_iso),
        });
        if out.len() >= super::discovery::MAX_HITS_PER_SOURCE {
            break;
        }
    }
    out
}

impl AgentParser for OpenCodeParser {
    fn source(&self) -> &'static str {
        "opencode"
    }
    fn agent_id(&self) -> &'static str {
        "opencode"
    }

    fn list(&self, project_root: &str) -> Result<Vec<ExternalConversation>, String> {
        let Some(db_path) = opencode_db_path() else {
            return Ok(Vec::new());
        };
        let conn = open_ro(&db_path)?;
        let norm = normalize_path(project_root);
        let slash = norm.replace('\\', "/");
        let mut stmt = conn
            .prepare(
                "SELECT id, title, directory, time_created, time_updated
                 FROM session
                 WHERE (directory = ?1 OR directory = ?2
                    OR directory LIKE ?3 OR directory LIKE ?4)
                   AND (parent_id IS NULL OR parent_id = '')
                 ORDER BY time_updated DESC
                 LIMIT 500",
            )
            .map_err(|e| format!("prepare session query: {e}"))?;
        let like_bs = format!("{norm}\\%");
        let like_sl = format!("{slash}/%");
        let rows = stmt
            .query_map(rusqlite::params![norm, slash, like_bs, like_sl], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                ))
            })
            .map_err(|e| format!("query sessions: {e}"))?;

        let mut out = Vec::new();
        for row in rows.flatten() {
            let (id, title, directory, created, updated) = row;
            let cwd = directory.unwrap_or_default();
            if !cwd.is_empty() && !cwd_matches_project(&cwd, project_root) {
                continue;
            }
            let title = title
                .as_deref()
                .and_then(title_text)
                .or_else(|| first_user_title(&conn, &id))
                .unwrap_or_else(|| format!("OpenCode {id}"));
            out.push(ExternalConversation {
                id: format!("opencode:{id}"),
                source: "opencode".into(),
                agent_id: "opencode".into(),
                title,
                cwd: if cwd.is_empty() {
                    project_root.to_string()
                } else {
                    cwd
                },
                started_at: created.map(millis_to_iso),
                last_active_at: updated.map(millis_to_iso),
                native_id: id.clone(),
                locator: id,
            });
        }
        Ok(out)
    }

    fn load(&self, locator: &str) -> Result<Vec<Value>, String> {
        let session_id = locator.trim();
        if session_id.is_empty() {
            return Err("empty OpenCode session id".into());
        }
        let Some(db_path) = opencode_db_path() else {
            return Err("opencode.db not found".into());
        };
        let conn = open_ro(&db_path)?;
        let mut msg_stmt = conn
            .prepare(
                "SELECT id, time_created, data FROM message
                 WHERE session_id = ?1
                 ORDER BY time_created ASC, id ASC",
            )
            .map_err(|e| format!("prepare message: {e}"))?;
        let messages: Vec<(String, i64, String)> = msg_stmt
            .query_map([session_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("query message: {e}"))?
            .filter_map(|r| r.ok())
            .collect();

        let mut part_stmt = conn
            .prepare(
                "SELECT message_id, time_created, data FROM part
                 WHERE session_id = ?1
                 ORDER BY time_created ASC, id ASC",
            )
            .map_err(|e| format!("prepare part: {e}"))?;
        let mut parts_by_msg: HashMap<String, Vec<(i64, Value)>> = HashMap::new();
        {
            let part_rows = part_stmt
                .query_map([session_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| format!("query part: {e}"))?;
            for row in part_rows.flatten() {
                let (mid, t, data) = row;
                let Ok(v) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                parts_by_msg.entry(mid).or_default().push((t, v));
            }
        }

        let mut events = Vec::new();
        let mut idx: u64 = 0;
        for (msg_id, time_created, data) in messages {
            let Ok(meta) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            let role = meta.get("role").and_then(|x| x.as_str()).unwrap_or("");
            let created = millis_to_iso(time_created);
            let parts = parts_by_msg.remove(&msg_id).unwrap_or_default();
            let mut text_buf = String::new();
            let mut thought_buf = String::new();
            for (_t, part) in &parts {
                let pty = part.get("type").and_then(|x| x.as_str()).unwrap_or("");
                match pty {
                    "text" => {
                        if let Some(t) = part.get("text").and_then(|x| x.as_str()) {
                            if !text_buf.is_empty() {
                                text_buf.push('\n');
                            }
                            text_buf.push_str(t);
                        }
                    }
                    "reasoning" | "thinking" => {
                        if let Some(t) = part
                            .get("text")
                            .or_else(|| part.get("reasoning"))
                            .and_then(|x| x.as_str())
                        {
                            if !thought_buf.is_empty() {
                                thought_buf.push('\n');
                            }
                            thought_buf.push_str(t);
                        }
                    }
                    "tool" | "tool-invocation" | "tool_use" => {
                        let name = part
                            .get("tool")
                            .or_else(|| part.get("name"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("tool");
                        let id = part
                            .get("callID")
                            .or_else(|| part.get("id"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("tool");
                        idx += 1;
                        events.push(tool_event(
                            session_id,
                            id,
                            name,
                            &format!("{created}-tc{idx}"),
                            None,
                        ));
                    }
                    _ => {}
                }
            }
            if !thought_buf.trim().is_empty() {
                events.push(thought_event(
                    session_id,
                    &thought_buf,
                    &format!("{created}-th"),
                ));
            }
            if text_buf.trim().is_empty() {
                continue;
            }
            if role == "user" {
                if super::dedup::is_resume_injection_text(&text_buf) {
                    events.push(user_event(session_id, &text_buf, &created));
                } else if let Some(clean) = clean_user_text(&text_buf) {
                    events.push(user_event(session_id, &clean, &created));
                }
            } else if role == "assistant" || role == "agent" {
                events.push(assistant_event(session_id, &text_buf, &created, "opencode"));
            }
        }
        Ok(events)
    }
}

fn first_user_title(conn: &Connection, session_id: &str) -> Option<String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM message
             WHERE session_id = ?1
             ORDER BY time_created ASC, id ASC",
        )
        .ok()?;
    let ids: Vec<String> = stmt
        .query_map([session_id], |row| row.get::<_, String>(0))
        .ok()?
        .flatten()
        .collect();
    drop(stmt);
    for id in ids {
        let Ok(data) = conn.query_row("SELECT data FROM message WHERE id = ?1", [&id], |row| {
            row.get::<_, String>(0)
        }) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<Value>(&data) else {
            continue;
        };
        if meta.get("role").and_then(Value::as_str) != Some("user") {
            continue;
        }
        let mut text = String::new();
        let Ok(mut parts) = conn.prepare(
            "SELECT data FROM part
             WHERE session_id = ?1 AND message_id = ?2
             ORDER BY time_created ASC, id ASC",
        ) else {
            continue;
        };
        let rows = parts.query_map(rusqlite::params![session_id, id], |row| {
            row.get::<_, String>(0)
        });
        let Ok(rows) = rows else { continue };
        for raw in rows.flatten() {
            let Ok(part) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if part.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(t);
                }
            }
        }
        if let Some(title) = title_from_user_text(&text, 80) {
            return Some(title);
        }
    }
    None
}
