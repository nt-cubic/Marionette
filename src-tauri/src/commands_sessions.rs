use super::*;

/// Scan CLI stores for this project, write matching conversations as normal
/// Marionette sessions (idempotent), and return the project's session list.
#[tauri::command]
pub async fn refresh_external_sessions(
    project_id: String,
    protected_ids: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<ExternalRefreshResult, String> {
    let _trace = crate::debug_log::CmdTrace::new("refresh_external_sessions");
    let root_path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage
            .list_projects()?
            .into_iter()
            .find(|p| p.id == project_id)
            .ok_or_else(|| format!("Unknown project: {project_id}"))?
            .root_path
    };
    if !std::path::Path::new(&root_path).is_dir() {
        return Err("Project directory is not available".to_string());
    }
    let protected: std::collections::HashSet<_> = protected_ids.unwrap_or_default().into_iter().collect();
    let convs = tauri::async_runtime::spawn_blocking({
        let root_path = root_path.clone();
        move || crate::parsers::list_all(&root_path)
    })
    .await
    .map_err(|e| format!("external scan join: {e}"))?;

    let mut added = 0u32;
    let mut updated = 0u32;
    let mut skipped = 0u32;
    let mut failed = 0u32;
    let mut updated_ids = Vec::new();
    let mut preserved = 0;

    // This is an import operation, never a purge. Existing dialogs may
    // have a local continuation, children, drafts and pending approvals.
    let listed = {
        let storage = state.storage.lock().map_err(|_| "Storage lock poisoned".to_string())?;
        storage.list_sessions_all(&project_id)?
    };
    let live: std::collections::HashSet<String> = listed.iter()
        .filter(|s| state.acp.is_live(&s.id))
        .map(|s| s.id.clone())
        .collect();
    let latest: std::collections::HashMap<_, _> = listed.iter()
        .map(|s| (s.id.clone(), crate::parsers::util::recency_ms(&s.last_active_at)))
        .collect();
    // Peeking at existing history can take time. Other projects should
    // still be able to open and save while this scan runs.
    let mut index = tauri::async_runtime::spawn_blocking(move || {
        listed.iter()
            .map(|s| crate::parsers::dedup::row_from_session(s, live.contains(&s.id)))
            .collect::<Vec<_>>()
    }).await.map_err(|e| format!("external index join: {e}"))?;

    for conv in convs {
        let session_id = crate::parsers::imported_session_id(&conv.source, &conv.native_id);
        let title_twin = crate::parsers::dedup::find_match(&index, &conv, &session_id, None)
            .and_then(|(row, kind)| (row.id != session_id).then(|| (row.id.clone(), kind)));
        if let Some((twin_id, kind)) = title_twin {
            skipped += 1;
            crate::debug_log::append(
                "external",
                "info",
                &twin_id,
                &format!("skip CLI clone ({kind:?}) {}", conv.native_id),
                None,
            );
            continue;
        }
        if let Some(existing) = index.iter().find(|row| row.id == session_id) {
            let incoming = crate::parsers::util::recency_ms(
                conv.last_active_at.as_deref().or(conv.started_at.as_deref()).unwrap_or(""),
            );
            if latest.get(&session_id).is_some_and(|&at| at > 0 && at >= incoming) {
                skipped += 1;
                continue;
            }
            if existing.live || protected.contains(&session_id) {
                preserved += 1;
                continue;
            }
        }
        let events = {
            let source = conv.source.clone();
            let locator = conv.locator.clone();
            match tauri::async_runtime::spawn_blocking(move || {
                crate::parsers::load_one(&source, &locator)
            })
            .await
            {
                Ok(Ok(mut events)) => {
                    for event in &mut events {
                        if let Some(obj) = event.as_object_mut() {
                            obj.insert("sessionId".into(), serde_json::json!(session_id.clone()));
                        }
                    }
                    events
                }
                Ok(Err(e)) => {
                    crate::debug_log::append(
                        "external",
                        "warn",
                        "",
                        &format!("{} load failed", conv.source),
                        Some(&e),
                    );
                    failed += 1;
                    continue;
                }
                Err(e) => {
                    crate::debug_log::append(
                        "external",
                        "warn",
                        "",
                        "external load join failed",
                        Some(&e.to_string()),
                    );
                    failed += 1;
                    continue;
                }
            }
        };

        if events.is_empty() || crate::parsers::dedup::events_are_resume_injection(&events) {
            skipped += 1;
            continue;
        }
        let first_user = crate::parsers::dedup::first_user_from_events(&events);
        if !first_user.is_empty() {
            let text_twin =
                crate::parsers::dedup::find_match(&index, &conv, &session_id, Some(&first_user))
                    .and_then(|(row, kind)| (row.id != session_id).then(|| (row.id.clone(), kind)));
            if let Some((twin_id, kind)) = text_twin {
                // A similar title is a hint, not a durable CLI identity.
                skipped += 1;
                crate::debug_log::append(
                    "external",
                    "info",
                    &twin_id,
                    &format!("skip CLI clone ({kind:?}) {}", conv.native_id),
                    None,
                );
                continue;
            }
        }

        if state.acp.is_live(&session_id) {
            preserved += 1;
            continue;
        }
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let outcome = storage.import_cli_session(
            &project_id,
            &session_id,
            &conv.agent_id,
            &conv.title,
            conv.started_at.as_deref(),
            conv.last_active_at.as_deref(),
            Some(conv.native_id.as_str()),
            events,
        );
        drop(storage);
        match outcome {
            Ok(("added", session)) => {
                added += 1;
                index.push(crate::parsers::dedup::row_from_session(&session, false));
            }
            Ok(("updated", _)) => {
                updated += 1;
                updated_ids.push(session_id);
            }
            Ok(("preserved", _)) => preserved += 1,
            Ok(_) => skipped += 1,
            Err(e) => {
                crate::debug_log::append("external", "warn", "", "import failed", Some(&e));
                failed += 1;
            }
        }
    }

    let sessions = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let mut rows = storage.list_sessions_healed(&project_id, |session_id| state.acp.is_live(session_id))?;
        crate::spaces::attach_memberships(storage.global_dir(), &project_id, &mut rows);
        rows
    };

    crate::debug_log::append(
        "external",
        "info",
        "",
        &format!(
            "refresh {project_id}: added={added} updated={updated} skipped={skipped} failed={failed} preserved={preserved}"
        ),
        None,
    );

    Ok(ExternalRefreshResult {
        added,
        updated,
        skipped,
        failed,
        updated_ids,
        preserved,
        removed: 0,
        redirected: Vec::new(),
        sessions,
    })
}

#[tauri::command]
pub async fn list_sessions(
    project_id: String,
    app: AppHandle,
) -> Result<Vec<Session>, String> {
    let _trace = crate::debug_log::CmdTrace::new("list_sessions");
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let (global, mut rows) = crate::storage::shelf::list(&state.storage, &project_id, |id| state.acp.is_live(id))?;
        crate::spaces::attach_memberships(&global, &project_id, &mut rows);
        Ok(rows)
    })
    .await
    .map_err(|error| format!("Session shelf read failed: {error}"))?
}

#[tauri::command(async)]
pub fn create_session(
    project_id: String,
    agent_id: String,
    label: String,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("create_session");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.create_session(&project_id, agent_id, label)
}

/// Create a hidden child session for `@agent` delegate (not listed in shelf).
#[tauri::command(async)]
pub fn create_child_session(
    project_id: String,
    parent_session_id: String,
    agent_id: String,
    label: String,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("create_child_session");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let session = storage.create_child_session(&project_id, &parent_session_id, agent_id, label)?;
    crate::acp::register_parent_session(&session.id, &parent_session_id);
    Ok(session)
}

#[tauri::command(async)]
pub fn update_session_agent(
    session_id: String,
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_agent");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_agent(&session_id, &agent_id)
}

/// Persist per-dialog Composer prefs (model / mode / effort / speed / always-approve).
#[tauri::command(async)]
pub fn update_session_prefs(
    session_id: String,
    preferred_model: Option<String>,
    preferred_mode: Option<String>,
    preferred_effort: Option<f64>,
    preferred_effort_id: Option<String>,
    preferred_speed: Option<String>,
    preferred_always_approve: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_prefs");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_prefs(
        &session_id,
        preferred_model,
        preferred_mode,
        preferred_effort,
        preferred_effort_id,
        preferred_speed,
        preferred_always_approve,
    )
}

#[tauri::command(async)]
pub fn delete_session(
    project_id: String,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("delete_session");
    // Belt-and-suspenders: deleting a session must never leave an orphan ACP
    // process behind. The frontend already stops running sessions before this
    // command, but its decision relies on a status snapshot (exited-but-alive
    // sessions would otherwise leak). `acp.stop` is idempotent — an already
    // stopped session simply has no entry in the map and is skipped.
    // Called before taking the storage lock so the lock order stays
    // acp-then-storage everywhere (matches stop_acp_session).
    let _ = state.acp.stop(&session_id);
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let removed = storage.delete_session_rows(&project_id, &session_id)?;
    drop(storage);
    crate::model_bridge::forget_deleted_bindings(&removed);
    let global_dir = crate::app_paths::global_dir().ok();
    for id in removed {
        crate::window_support::note_transcript_save(&id, true);
        crate::links::forget_session(&id);
        crate::acp::unregister_parent_session(&id);
        crate::acp::set_detached_visible(&id, false);
        if let Some(dir) = &global_dir {
            crate::transcript_search::forget_idx(dir, &id);
        }
    }
    Ok(())
}

/// Plan 5B: the 60s frontend tick reports whether agent work is in flight;
/// the hold decision (battery, 4h cap, release grace) lives in keep_awake.rs.
#[tauri::command(async)]
pub fn keep_awake_set(active: bool) {
    crate::keep_awake::set_keep_awake(active);
}

#[tauri::command]
pub fn keep_awake_status() -> crate::keep_awake::KeepAwakeStatus {
    crate::keep_awake::status()
}

/// Cross-session transcript body search (plan 4A / S10). The frontend supplies
/// the candidate sessions in shelf order; the storage lock is held only to
/// resolve transcript paths — the scan itself reads files lock-free.
#[tauri::command(async)]
pub fn transcript_search(
    query: String,
    sessions: Vec<crate::transcript_search::SearchSessionInput>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<crate::transcript_search::SearchBatch, String> {
    let _trace = crate::debug_log::CmdTrace::new("transcript_search");
    let global_dir = crate::app_paths::global_dir()?;
    let path_map: HashMap<String, PathBuf> = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        sessions
            .iter()
            .filter_map(|s| storage.transcript_path_for(&s.id).ok().map(|p| (s.id.clone(), p)))
            .collect()
    };
    crate::transcript_search::search_batch(
        &global_dir,
        &sessions,
        &|id| path_map.get(id).cloned(),
        &query,
        limit.unwrap_or(12),
    )
}

#[tauri::command(async)]
pub fn update_session_label(
    session_id: String,
    label: String,
    label_source: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_label");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_label(&session_id, &label, label_source.as_deref())
}

/// Pin / unpin a dialog in the left shelf. Returns the saved row so the shelf
/// can adopt the authoritative pin timestamp.
#[tauri::command(async)]
pub fn set_session_pinned(
    session_id: String,
    pinned: bool,
    state: State<'_, AppState>,
) -> Result<crate::models::Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_session_pinned");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_session_pinned(&session_id, pinned)
}

/// Mute / unmute a dialog (2026-12-21). Returns the saved row. Muting is a
/// per-dialog mark on the session row; the Rust-owned ACP alerts read it, so
/// it holds while WebView2 is suspended too.
#[tauri::command(async)]
pub fn set_session_muted(
    session_id: String,
    muted: bool,
    state: State<'_, AppState>,
) -> Result<crate::models::Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_session_muted");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_session_muted(&session_id, muted)
}

/// Persist dialog runtime status (`starting` / `running` / `waiting` / …).
/// Detached windows read this via list_sessions so Interrupt vs Send matches
/// the live turn — ACP start alone used to leave the file stuck on `running`.
#[tauri::command(async)]
pub fn update_session_status(
    session_id: String,
    status: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_status");
    let allowed = matches!(
        status.as_str(),
        "starting" | "running" | "waiting" | "exited" | "error"
    );
    if !allowed {
        return Err(format!("invalid session status: {status}"));
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_status(&session_id, &status)
}

/// Persist the presentation-lifecycle override (`settled` / `snoozed` /
/// `archived` / `working`). Presentation state never touches the process —
/// parking/starting stays exactly where it was (P1-11 red line).
#[tauri::command(async)]
pub fn set_session_presentation(
    session_id: String,
    state: String,
    snoozed_until: Option<String>,
    state_ctx: State<'_, AppState>,
) -> Result<crate::models::Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_session_presentation");
    let storage = state_ctx
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_session_presentation(&session_id, &state, snoozed_until.as_deref())
}

/// The frontend's `applied_seq` (highest `acp-event` seq whose effects are in
/// the transcript being written) as a cursor bound to this app run. Absent for
/// callers that do not track one — nothing is stamped then.
fn transcript_cursor(
    applied_seq: Option<u64>,
) -> Option<crate::storage::TranscriptCursor<'static>> {
    // Some(0) is a real checkpoint before the first delivery of this run.
    applied_seq.map(|seq| crate::storage::TranscriptCursor {
        seq,
        run: crate::acp::run_id(),
    })
}

#[tauri::command(async)]
pub fn write_transcript(
    session_id: String,
    events: Vec<serde_json::Value>,
    applied_seq: Option<u64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    let cursor = transcript_cursor(applied_seq);
    let result = crate::storage::StorageService::write_transcript_file(&path, &events, cursor);
    crate::window_support::note_transcript_save(&session_id, result.is_ok());
    if result.is_ok() {
        if let Some(cursor) = &cursor {
            crate::acp_journal::note_applied(&session_id, cursor.seq);
        }
    }
    result
}

/// Detached SPA claims (or releases) ownership of a session's ACP event stream.
#[tauri::command(async)]
pub fn set_detached_session_owner(session_id: String, visible: bool) {
    crate::acp::set_detached_visible(&session_id, visible);
}

/// UI reports per-session stream interest (0 hidden / 1 visible-unfocused /
/// 2 focused) so Rust can defer+coalesce text chunks for sessions the user is
/// not looking at. Full map semantics: omitted ids keep their current level.
#[tauri::command(async)]
pub fn set_stream_interests(levels: HashMap<String, u8>) {
    crate::acp::set_stream_interests(&levels);
}

/// 窗口化读取：`tail = Some(n)` → 只取末尾 n 行（首开秒开超长转录）；
/// `tail = None` → 全量（导出 / 编辑重发补头 / 标签修复等全量消费者）。
/// 路径解析在锁内、文件读在锁外（2026-11-06）：24MB 转录的顺序读是秒级
/// IO，持全局 storage 锁跑会饿死所有其它命令（写路径早已同款）。
#[tauri::command(async)]
pub fn load_transcript(
    session_id: String,
    tail: Option<usize>,
    state: State<'_, AppState>,
) -> Result<crate::storage::TranscriptPage, String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    match tail {
        None => {
            let events = crate::storage::StorageService::load_transcript_file(&path, &session_id)?;
            Ok(crate::storage::TranscriptPage {
                total_lines: events.len(),
                first_line: 0,
                // This read reached the end of the file, so its last row can
                // carry the delivery cursor.
                applied_seq: crate::storage::applied_cursor_of(&events),
                events,
            })
        }
        Some(count) => crate::storage::StorageService::load_transcript_window_file(
            &path,
            &session_id,
            None,
            count,
        ),
    }
}

/// 向上翻页：读 `[first_line, first_line + count)`。锁外读，同上。
#[tauri::command(async)]
pub fn load_transcript_window(
    session_id: String,
    first_line: usize,
    count: usize,
    state: State<'_, AppState>,
) -> Result<crate::storage::TranscriptPage, String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    crate::storage::StorageService::load_transcript_window_file(
        &path,
        &session_id,
        Some(first_line),
        count,
    )
}

/// 流式落盘快路径：把**纯新增**事件追加到文件尾（见 storage 的
/// `append_transcript_file`——语义前提由前端「前缀引用全等」判定保证）。
#[tauri::command(async)]
pub fn append_transcript_events(
    session_id: String,
    events: Vec<serde_json::Value>,
    applied_seq: Option<u64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cursor = transcript_cursor(applied_seq);
    // Nothing new to append still means the transcript on disk is complete up
    // to the cursor: the journal may release what it holds for this dialog.
    if events.is_empty() {
        if let Some(cursor) = &cursor {
            crate::acp_journal::note_applied(&session_id, cursor.seq);
        }
        return Ok(());
    }
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    let result = crate::storage::StorageService::append_transcript_file(&path, &events, cursor);
    crate::window_support::note_transcript_save(&session_id, result.is_ok());
    if result.is_ok() {
        if let Some(cursor) = &cursor {
            crate::acp_journal::note_applied(&session_id, cursor.seq);
        }
    }
    result
}

/// Page-load repair (2026-12-06): a dialog stored as `running` whose agent
/// process is alive with no prompt awaiting a response never saw its turn end
/// — the boundary event arrived while no page was listening (reload, renderer
/// kill). Demote it to `waiting`. Called once per page load, before the first
/// `list_sessions`: while the app runs, `running` without a prompt in flight is
/// legitimate for a moment (send clicked, prompt not yet written) and for
/// agents that continue after the prompt response (re-entry).
#[tauri::command(async)]
pub fn settle_stale_sessions(state: State<'_, AppState>) -> Result<usize, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let acp = &state.acp;
    let process_alive = |session_id: &str| Some(acp.is_live(session_id));
    let prompt_in_flight = |session_id: &str| acp.prompt_in_flight(session_id);
    let live_projects = acp.live_projects_for_settle();
    if live_projects.as_ref().is_some_and(|ids| ids.is_empty()) {
        return Ok(0);
    }
    let mut settled = storage.settle_stale_running(
        crate::app_paths::CHAT_PROJECT_ID,
        process_alive,
        prompt_in_flight,
    )?;
    for project in storage.list_projects()? {
        if live_projects.as_ref().is_some_and(|ids| !ids.contains(&project.id)) {
            continue;
        }
        settled += storage.settle_stale_running(&project.id, process_alive, prompt_in_flight)?;
    }
    if settled > 0 {
        crate::debug_log::append(
            "storage",
            "info",
            "",
            &format!("page load settled {settled} dialog(s) left running by a turn that already ended"),
            None,
        );
    }
    Ok(settled)
}

