use super::*;

/// Generate handoff metadata and a composer prefill prompt. Project handoffs
/// live under `.marionette`; Chat handoffs live under the global Chat store.
/// Does not send.
/// Returns `Ok(None)` (writes nothing) when the dialog has no messages yet —
/// switching agents on a fresh dialog must not create an empty handoff.
/// Pass `source_agent_id` when the session may already be rebound to the target.
#[tauri::command(async)]
pub fn generate_handoff(
    project_id: String,
    session_id: String,
    target_agent_id: String,
    source_agent_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<crate::models::HandoffResult>, String> {
    // 锁内只取所需数据（会话/项目/聊天根），生成在锁外跑——交接要读整份
    // 转录再写文件，大转录下持锁数秒（与 git 命令同一教训，2026-10-31）。
    let (session, chat_root, project) = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let session = storage
            .find_session(&session_id)?
            .ok_or_else(|| format!("Unknown session: {session_id}"))?;
        if session.project_id != project_id {
            return Err(crate::ts!(
                "对话所属项目已经变化，未写入交接记录。",
                "The conversation’s project has changed. No handoff was written."
            ));
        }
        let chat_root = storage.chat_data_dir();
        let project = if project_id == crate::app_paths::CHAT_PROJECT_ID {
            None
        } else {
            Some(
                storage
                    .list_projects()?
                    .into_iter()
                    .find(|p| p.id == project_id)
                    .ok_or_else(|| format!("Unknown project: {project_id}"))?,
            )
        };
        (session, chat_root, project)
    };

    let data_root = project.as_ref()
        .map(|p| Path::new(&p.root_path).join(crate::app_paths::DIR_NAME))
        .unwrap_or_else(|| chat_root.clone());
    crate::handoff::check_owner(&data_root, &session.id, Path::new(&session.transcript_path))?;

    let agents = crate::models::AgentConfig::defaults();
    let agent_label = |id: &str| {
        agents
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.label.clone())
            .unwrap_or_else(|| id.to_string())
    };

    let source_id = source_agent_id
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| session.agent_id.clone());
    let source_label = agent_label(&source_id);
    let target_label = agent_label(&target_agent_id);

    if let Some(project) = project {
        crate::handoff::generate_handoff(
            &project.id,
            Path::new(&project.root_path),
            &project.name,
            &session.id,
            &session.label,
            &source_id,
            &source_label,
            &target_agent_id,
            &target_label,
            Path::new(&session.transcript_path),
        )
    } else {
        crate::handoff::generate_handoff_with_storage(
            &project_id,
            Path::new(&session.cwd),
            &crate::ts!("聊天", "Chat"),
            &session.id,
            &session.label,
            &source_id,
            &source_label,
            &target_agent_id,
            &target_label,
            Path::new(&session.transcript_path),
            &chat_root,
        )
    }
}

#[tauri::command(async)]
pub fn get_changed_files(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<crate::models::ChangedFile>, String> {
    // 锁内只解析项目根，git 在锁外跑：曾经持 storage 锁等 `git status` 完成
    // ——git 一慢（大仓/慢盘/管道死锁，2026-10-31 实锤 69.7KB 输出卡死 60s
    // 超时全程），新建对话/会话列表这些也要拿锁的命令全部跟着饿死。
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::get_changed_files(&root)
}

#[tauri::command(async)]
pub fn get_current_branch(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    // 同 get_changed_files：git 一律在 storage 锁外执行。
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::get_current_branch(&root)
}

#[tauri::command(async)]
pub fn get_file_diff(
    project_id: String,
    path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    // 同 get_changed_files：git 一律在 storage 锁外执行。
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::get_file_diff(&root, &path)
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreTurnFileDto {
    pub path: String,
}

#[tauri::command(async)]
pub fn restore_turn_files(
    project_id: String,
    files: Vec<RestoreTurnFileDto>,
    state: State<'_, AppState>,
) -> Result<crate::git_service::RestoreTurnResult, String> {
    let _trace = crate::debug_log::CmdTrace::new("restore_turn_files");
    let root = project_root_of(&project_id, &state)?;
    let paths: Vec<String> = files.into_iter().map(|file| file.path).collect();
    crate::git_service::restore_turn_files(&root, &paths)
}

/// Baseline for one turn: a content tree of the whole worktree, taken through
/// a private index/object dir so the repo's own index is never locked or
/// rewritten. `None` = not a git work tree → the turn keeps the tool ledger and
/// publishes no git truth (see `git_service::begin_workspace_snapshot`).
#[tauri::command(async)]
pub fn begin_workspace_snapshot(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Option<crate::git_service::TurnSnapshotStart>, String> {
    let _trace = crate::debug_log::CmdTrace::new("begin_workspace_snapshot");
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::begin_workspace_snapshot(&root)
}

/// Turn delta: the same worktree walked again at turn end, diffed against the
/// baseline tree (`diff-tree --numstat`) — content truth, not `git status`.
#[tauri::command(async)]
pub fn end_workspace_snapshot(
    snapshot_id: String,
) -> Result<crate::git_service::TurnSnapshotEnd, String> {
    let _trace = crate::debug_log::CmdTrace::new("end_workspace_snapshot");
    crate::git_service::end_workspace_snapshot(&snapshot_id)
}

/// Drop a turn baseline whose prompt never reached the agent.
#[tauri::command(async)]
pub fn discard_workspace_snapshot(snapshot_id: String) {
    crate::git_service::discard_workspace_snapshot(&snapshot_id);
}

