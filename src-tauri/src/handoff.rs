use crate::models::HandoffResult;
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// A copied index can contain a still-valid absolute path in another
/// project. Require the per-dialog path in the owner's own metadata tree.
pub(crate) fn check_owner(storage_root: &Path, session_id: &str, recorded: &Path) -> Result<(), String> {
    let mismatch = || crate::ts!(
        "无法确认交接记录所属的对话，请检查项目路径。",
        "Could not confirm which conversation owns these notes. Check the project path."
    );
    let expected = storage_root.join("transcripts").join(format!("{}.jsonl", sanitize_session_id(session_id)));
    let plain = |p: &Path| crate::app_paths::plain_path(&p.to_string_lossy());
    let matches = |a: &Path, b: &Path| {
        let (a, b) = (plain(a), plain(b));
        a == b || (cfg!(windows) && a.to_lowercase() == b.to_lowercase())
    };
    if !matches(&expected, recorded) { return Err(mismatch()); }
    // Reject a redirected transcripts or handoff subdirectory. The owner
    // itself can be a mounted or junction-backed project.
    let parent = storage_root.parent().ok_or_else(mismatch)?;
    let base = fs::canonicalize(parent).map_err(|_| mismatch())?;
    for candidate in [storage_root, &storage_root.join("transcripts"), &expected, &storage_root.join("handoff")] {
        let suffix = candidate.strip_prefix(parent).map_err(|_| mismatch())?;
        match fs::symlink_metadata(candidate) {
            Ok(_) => {
                let real = fs::canonicalize(candidate).map_err(|_| mismatch())?;
                if !matches(&base.join(suffix), &real) { return Err(mismatch()); }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && candidate != storage_root => {}
            Err(_) => return Err(mismatch()),
        }
    }
    Ok(())
}

/// Build per-dialog handoff + composer prefill from recent transcript.
/// Writes the per-dialog handoff and the latest shortcut under the supplied
/// metadata directory. Projects pass their `.marionette` directory; Chat
/// passes the global Chat directory.
/// Returns `Ok(None)` — writing nothing — when the dialog has no messages yet,
/// so switching agents on a fresh dialog does not create an empty handoff.
/// Does not auto-send; does not read arbitrary repo files.
pub fn generate_handoff(
    project_id: &str,
    project_root: &Path,
    project_name: &str,
    session_id: &str,
    session_label: &str,
    source_agent_id: &str,
    source_agent_label: &str,
    target_agent_id: &str,
    target_agent_label: &str,
    transcript_path: &Path,
) -> Result<Option<HandoffResult>, String> {
    generate_handoff_with_storage(
        project_id,
        project_root,
        project_name,
        session_id,
        session_label,
        source_agent_id,
        source_agent_label,
        target_agent_id,
        target_agent_label,
        transcript_path,
        &crate::app_paths::project_dir(project_root),
    )
}

/// Same handoff generation with an explicit metadata directory. Chat sessions
/// use this to keep handoff files global instead of creating `.marionette` in
/// the Chat session's working folder.
pub fn generate_handoff_with_storage(
    project_id: &str,
    project_root: &Path,
    project_name: &str,
    session_id: &str,
    session_label: &str,
    source_agent_id: &str,
    source_agent_label: &str,
    target_agent_id: &str,
    target_agent_label: &str,
    transcript_path: &Path,
    storage_root: &Path,
) -> Result<Option<HandoffResult>, String> {
    let events = load_transcript_events(transcript_path)?;
    if !has_transcript_content(&events) {
        return Ok(None);
    }
    let user_msgs = recent_texts(&events, "user_message", 8);
    let assistant_msgs = recent_texts(&events, "assistant_message", 4);
    let tool_titles = recent_tool_titles(&events, 6);
    let plans = recent_plans(&events, 3);
    let asks = recent_asks(&events, 4);

    let created_at = iso_now();
    let safe_id = sanitize_session_id(session_id);
    let handoff_dir = storage_root.join("handoff");
    fs::create_dir_all(&handoff_dir).map_err(|e| format!("Create handoff dir failed: {e}"))?;

    let handoff_path = handoff_dir.join(format!("{safe_id}.md"));
    let latest_path = storage_root.join("handoff.md");

    let body = render_markdown(
        &created_at,
        project_name,
        project_root,
        session_id,
        session_label,
        source_agent_id,
        source_agent_label,
        target_agent_id,
        target_agent_label,
        &user_msgs,
        &assistant_msgs,
        &tool_titles,
        &plans,
        &asks,
    );
    crate::storage::write_private_atomic(&handoff_path, &body)?;
    // Latest pointer for humans / CLI (overwritten each switch).
    let _ = crate::storage::write_private_atomic(
        &latest_path,
        &format!(
            "<!-- latest handoff for session `{session_id}` — also at handoff/{safe_id}.md -->\n\n{body}"
        ),
    );

    let prompt = render_prefill(
        project_name,
        project_root,
        session_label,
        source_agent_label,
        target_agent_label,
        &user_msgs,
        &assistant_msgs,
        &handoff_path,
    );

    Ok(Some(HandoffResult {
        project_id: project_id.to_string(),
        target_agent_id: target_agent_id.to_string(),
        handoff_path: handoff_path.to_string_lossy().to_string(),
        prompt,
        created_at,
        summary: first_line_summary(&user_msgs, session_label),
    }))
}

/// True when the dialog has anything worth handing off: a user message, an
/// assistant reply, a thought, or a tool call. A `handoff_prepared` event from
/// a previous switch does not count — switching agents twice on a fresh dialog
/// must not start producing notes.
fn has_transcript_content(events: &[Value]) -> bool {
    events
        .iter()
        .any(|e| match e.get("type").and_then(Value::as_str) {
            Some("user_message" | "assistant_message" | "thought") => e
                .get("text")
                .and_then(Value::as_str)
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false),
            Some("tool_call" | "plan_prompt" | "ask_prompt") => true,
            _ => false,
        })
}

fn sanitize_session_id(session_id: &str) -> String {
    session_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn load_transcript_events(path: &Path) -> Result<Vec<Value>, String> {
    use std::io::{BufRead, BufReader};
    let unreadable = || crate::ts!(
        "对话记录暂时无法完整读取，未覆盖上次的交接记录。",
        "The conversation could not be read in full. The previous handoff was preserved."
    );
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound
            && path.parent().is_some_and(Path::is_dir) => return Ok(Vec::new()),
        Err(_) => return Err(unreadable()),
    };
    let mut events = Vec::new();
    for line in BufReader::new(file).lines() {
        let line = line.map_err(|_| unreadable())?;
        if !line.trim().is_empty() {
            events.push(serde_json::from_str(&line).map_err(|_| unreadable())?);
        }
    }
    Ok(events)
}

fn recent_texts(events: &[Value], event_type: &str, limit: usize) -> Vec<String> {
    events
        .iter()
        .rev()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some(event_type))
        .filter_map(|e| {
            e.get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate(s, 600))
        })
        .take(limit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

struct HandoffPlan {
    title: String,
    status: String,
    decision: String,
    markdown: String,
}

struct HandoffAsk {
    status: String,
    questions: Vec<(String, String)>,
}

fn recent_plans(events: &[Value], limit: usize) -> Vec<HandoffPlan> {
    events
        .iter()
        .rev()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some("plan_prompt"))
        .filter_map(|e| {
            let markdown = e
                .get("planMarkdown")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let title = e
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Plan");
            let status = e.get("status").and_then(Value::as_str).unwrap_or("pending");
            let decision = e
                .get("decisionLabel")
                .and_then(Value::as_str)
                .or_else(|| e.get("decision").and_then(Value::as_str))
                .unwrap_or("")
                .trim();
            Some(HandoffPlan {
                title: title.to_string(),
                status: status.to_string(),
                decision: decision.to_string(),
                markdown: truncate(markdown, 4000),
            })
        })
        .take(limit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn recent_asks(events: &[Value], limit: usize) -> Vec<HandoffAsk> {
    events
        .iter()
        .rev()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some("ask_prompt"))
        .filter_map(|e| {
            let status = e
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("pending")
                .to_string();
            let answers = e.get("answers").and_then(Value::as_array);
            let questions = e
                .get("questions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .enumerate()
                        .filter_map(|(i, q)| {
                            let question = q
                                .get("question")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim();
                            if question.is_empty() {
                                return None;
                            }
                            let picked = answers
                                .and_then(|rows| rows.get(i))
                                .and_then(|row| row.get("selected"))
                                .and_then(Value::as_array)
                                .map(|sel| {
                                    sel.iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join(&crate::ts!("、", ", "))
                                })
                                .unwrap_or_default();
                            Some((truncate(question, 240), truncate(&picked, 240)))
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            if questions.is_empty() && status == "pending" {
                return None;
            }
            Some(HandoffAsk { status, questions })
        })
        .take(limit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn recent_tool_titles(events: &[Value], limit: usize) -> Vec<String> {
    events
        .iter()
        .rev()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some("tool_call"))
        .filter_map(|e| {
            e.get("title")
                .and_then(Value::as_str)
                .or_else(|| e.get("text").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate(s, 120))
        })
        .take(limit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn render_markdown(
    created_at: &str,
    project_name: &str,
    project_root: &Path,
    session_id: &str,
    session_label: &str,
    source_agent_id: &str,
    source_agent_label: &str,
    target_agent_id: &str,
    target_agent_label: &str,
    user_msgs: &[String],
    assistant_msgs: &[String],
    tool_titles: &[String],
    plans: &[HandoffPlan],
    asks: &[HandoffAsk],
) -> String {
    let mut out = String::new();
    out.push_str("# Marionette Handoff\n\n");
    out.push_str(&format!("- Generated: `{created_at}`\n"));
    out.push_str(&format!(
        "- Project: **{project_name}** (`{}`)\n",
        project_root.display()
    ));
    out.push_str(&format!(
        "- Session: **{session_label}** (`{session_id}`)\n"
    ));
    out.push_str(&format!(
        "- From: **{source_agent_label}** (`{source_agent_id}`)\n"
    ));
    out.push_str(&format!(
        "- To: **{target_agent_label}** (`{target_agent_id}`)\n\n"
    ));
    out.push_str("## Recent user messages\n\n");
    if user_msgs.is_empty() {
        out.push_str("_No user messages in transcript yet._\n\n");
    } else {
        for (i, msg) in user_msgs.iter().enumerate() {
            out.push_str(&format!("{}. {}\n\n", i + 1, msg));
        }
    }
    out.push_str("## Recent assistant replies\n\n");
    if assistant_msgs.is_empty() {
        out.push_str("_None yet._\n\n");
    } else {
        for msg in assistant_msgs {
            out.push_str(&format!("- {}\n", first_paragraph(msg, 400)));
        }
        out.push('\n');
    }
    if !tool_titles.is_empty() {
        out.push_str("## Recent tools\n\n");
        for t in tool_titles {
            out.push_str(&format!("- `{t}`\n"));
        }
        out.push('\n');
    }
    if !plans.is_empty() {
        out.push_str("## Recent plans\n\n");
        for plan in plans {
            let decision = if plan.decision.is_empty() {
                plan.status.as_str()
            } else {
                plan.decision.as_str()
            };
            out.push_str(&format!("### {} ({decision})\n\n", plan.title));
            if plan.markdown.is_empty() {
                out.push_str("_Plan body was not attached to the request._\n\n");
            } else {
                out.push_str(&plan.markdown);
                out.push_str("\n\n");
            }
        }
    }
    if !asks.is_empty() {
        out.push_str("## Recent questions\n\n");
        for ask in asks {
            out.push_str(&format!("Status: `{}`\n\n", ask.status));
            for (q, a) in &ask.questions {
                out.push_str(&format!("- Q: {q}\n"));
                if a.is_empty() {
                    out.push_str("  A: _(unanswered)_\n");
                } else {
                    out.push_str(&format!("  A: {a}\n"));
                }
            }
            out.push('\n');
        }
    }
    out.push_str("## Instructions for next agent\n\n");
    out.push_str("Continue from the context above. Prefer reading project files over guessing.\n");
    out.push_str("Do not repeat completed work. Confirm before destructive actions.\n");
    out
}

fn render_prefill(
    project_name: &str,
    project_root: &Path,
    session_label: &str,
    source_agent_label: &str,
    target_agent_label: &str,
    user_msgs: &[String],
    assistant_msgs: &[String],
    handoff_path: &Path,
) -> String {
    let mut out = String::new();
    out.push_str(&format!(
        "Continue from a Marionette handoff (previous agent: {source_agent_label} → you: {target_agent_label}).\n\n"
    ));
    out.push_str(&format!(
        "Project: {project_name} ({})\n",
        project_root.display()
    ));
    out.push_str(&format!("Session: {session_label}\n"));
    // Prefer relative-looking path under project for agent readability.
    let rel = handoff_path
        .strip_prefix(project_root)
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| handoff_path.display().to_string());
    // The human-facing latest shortcut can point at a different
    // conversation by the next turn. Only send the stable session path.
    out.push_str(&format!("Full notes: `{rel}`\n\n"));
    if !user_msgs.is_empty() {
        out.push_str("Recent user asks:\n");
        let start = user_msgs.len().saturating_sub(3);
        for (i, msg) in user_msgs.iter().enumerate().skip(start) {
            out.push_str(&format!("{}. {}\n", i + 1, truncate(msg, 280)));
        }
        out.push('\n');
    }
    if let Some(last) = assistant_msgs.last() {
        out.push_str("Last assistant summary:\n");
        out.push_str(&first_paragraph(last, 360));
        out.push_str("\n\n");
    }
    out.push_str("Please continue the work. Ask only if a critical decision is blocked.\n");
    out
}

fn first_line_summary(user_msgs: &[String], session_label: &str) -> String {
    user_msgs
        .last()
        .map(|s| truncate(s, 100))
        .unwrap_or_else(|| session_label.to_string())
}

fn first_paragraph(text: &str, max: usize) -> String {
    let para = text.split("\n\n").next().unwrap_or(text).trim();
    truncate(para, max)
}

fn truncate(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max {
        return t.to_string();
    }
    let clipped: String = t.chars().take(max.saturating_sub(1)).collect();
    format!("{clipped}…")
}

fn iso_now() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{millis}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    /// Fresh temp project dir; returns (project_root, transcript_path).
    fn temp_project(transcript: Option<&str>) -> (PathBuf, PathBuf) {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let tmp = std::env::temp_dir().join(format!(
            "marionette-handoff-test-{}-{}",
            std::process::id(),
            n
        ));
        let root = tmp.join("proj");
        fs::create_dir_all(&root).unwrap();
        let transcript_path = tmp.join("transcript.jsonl");
        if let Some(body) = transcript {
            fs::write(&transcript_path, body).unwrap();
        }
        (root, transcript_path)
    }

    fn cleanup(root: &Path) {
        let _ = fs::remove_dir_all(root.parent().expect("parent dir"));
    }

    fn gen(root: &Path, transcript: &Path) -> Result<Option<HandoffResult>, String> {
        generate_handoff(
            "p-test",
            root,
            "TestProj",
            "s-test",
            "New session",
            "agent-a",
            "Agent A",
            "agent-b",
            "Agent B",
            transcript,
        )
    }

    #[test]
    fn fresh_dialog_skips_handoff() {
        let (root, transcript) = temp_project(None);
        let res = gen(&root, &transcript).expect("generate");
        assert!(res.is_none(), "empty dialog must not produce a handoff");
        assert!(!root.join(".marionette").join("handoff.md").exists());
        assert!(!root
            .join(".marionette")
            .join("handoff")
            .join("s-test.md")
            .exists());
        cleanup(&root);
    }

    #[test]
    fn dialog_with_only_prior_handoff_still_skips() {
        let body = r#"{"type":"handoff_prepared","sessionId":"s-test","targetAgentId":"agent-b","handoffPath":"x.md","prompt":"p","createdAt":"2026-01-01T00:00:00.000Z"}"#;
        let (root, transcript) = temp_project(Some(body));
        assert!(gen(&root, &transcript).expect("generate").is_none());
        assert!(!root.join(".marionette").join("handoff.md").exists());
        cleanup(&root);
    }

    #[test]
    fn incomplete_or_unreadable_history_cannot_replace_existing_notes() {
        let (root, transcript) = temp_project(Some("{\"type\":\"user_message\",\"text\":\"approved\"}\n"));
        let result = gen(&root, &transcript).unwrap().unwrap();
        let original = fs::read(&result.handoff_path).unwrap();
        assert!(!result.prompt.contains("latest shortcut"));
        fs::write(&transcript, "{\"type\":\"user_message\",\"text\":\"partial\"}\n{").unwrap();
        assert!(gen(&root, &transcript).is_err());
        assert_eq!(fs::read(&result.handoff_path).unwrap(), original);
        assert!(gen(&root, &root).is_err());
        assert_eq!(fs::read(&result.handoff_path).unwrap(), original);
        cleanup(&root);
    }

    #[test]
    fn handoff_rejects_another_transcript_even_if_the_filename_matches() {
        let (root, _) = temp_project(None);
        let data = root.join(".marionette");
        fs::create_dir_all(data.join("transcripts")).unwrap();
        let path = data.join("transcripts").join("s-test.jsonl");
        assert!(check_owner(&data, "s-test", &path).is_ok());
        fs::write(&path, "").unwrap();
        assert!(check_owner(&data, "s-test", &path).is_ok());
        assert!(check_owner(&data, "other", &path).is_err());
        assert!(check_owner(&data, "s-test", &root.join("s-test.jsonl")).is_err());
        cleanup(&root);
    }

    #[test]
    fn dialog_with_user_message_generates_handoff() {
        let body = "{\"type\":\"user_message\",\"sessionId\":\"s-test\",\"text\":\"hello\",\"createdAt\":\"2026-01-01T00:00:00.000Z\"}\n";
        let (root, transcript) = temp_project(Some(body));
        let res = gen(&root, &transcript).expect("generate");
        let handoff = res.expect("dialog with messages must produce a handoff");
        assert!(!handoff.handoff_path.is_empty());
        assert!(root.join(".marionette").join("handoff.md").exists());
        cleanup(&root);
    }

    #[test]
    fn explicit_storage_root_keeps_chat_handoff_out_of_workspace() {
        let body = "{\"type\":\"user_message\",\"sessionId\":\"s-chat\",\"text\":\"hello\",\"createdAt\":\"2026-01-01T00:00:00.000Z\"}\n";
        let (root, transcript) = temp_project(Some(body));
        let storage_root = root.parent().unwrap().join("chat-data");
        let result = generate_handoff_with_storage(
            "project-chat",
            &root,
            "聊天",
            "s-chat",
            "New chat",
            "agent-a",
            "Agent A",
            "agent-b",
            "Agent B",
            &transcript,
            &storage_root,
        )
        .expect("generate")
        .expect("message produces handoff");
        assert!(Path::new(&result.handoff_path).starts_with(&storage_root));
        assert!(storage_root.join("handoff.md").is_file());
        assert!(!root.join(".marionette").exists());
        cleanup(&root);
    }

    #[test]
    fn whitespace_only_messages_skip_handoff() {
        let body = "{\"type\":\"user_message\",\"sessionId\":\"s-test\",\"text\":\"   \",\"createdAt\":\"2026-01-01T00:00:00.000Z\"}\n";
        let (root, transcript) = temp_project(Some(body));
        assert!(gen(&root, &transcript).expect("generate").is_none());
        cleanup(&root);
    }

    #[test]
    fn plan_and_ask_cards_land_in_handoff_markdown() {
        let body = [
            serde_json::json!({
                "type": "user_message",
                "sessionId": "s-test",
                "text": "写个计划",
                "createdAt": "2026-01-01T00:00:00.000Z"
            }),
            serde_json::json!({
                "type": "plan_prompt",
                "sessionId": "s-test",
                "requestId": "p1",
                "source": "permission",
                "title": "Approve Plan",
                "planMarkdown": "# Steps\n\n- one\n- two",
                "status": "answered",
                "decision": "allow",
                "decisionLabel": "Yes, manually approve edits",
                "createdAt": "2026-01-01T00:01:00.000Z"
            }),
            serde_json::json!({
                "type": "ask_prompt",
                "sessionId": "s-test",
                "requestId": "q1",
                "questions": [{"question": "用哪套样式?", "options": [{"label": "A"}]}],
                "status": "answered",
                "answers": [{"question": "用哪套样式?", "selected": ["A"]}],
                "createdAt": "2026-01-01T00:02:00.000Z"
            }),
        ]
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
        let (root, transcript) = temp_project(Some(&body));
        let res = gen(&root, &transcript).expect("generate").expect("handoff");
        let md = fs::read_to_string(&res.handoff_path).expect("read handoff");
        assert!(md.contains("## Recent plans"), "plans section: {md}");
        assert!(md.contains("# Steps"), "plan markdown: {md}");
        assert!(md.contains("Yes, manually approve edits"), "decision: {md}");
        assert!(md.contains("## Recent questions"), "asks section: {md}");
        assert!(md.contains("用哪套样式?"), "question: {md}");
        assert!(md.contains("A"), "answer: {md}");
        cleanup(&root);
    }
}
