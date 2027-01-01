use crate::models::{AgentCommandStatus, AgentConfig, Project, Session};
use crate::AppState;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

#[path = "commands_agents.rs"]
mod agents;
pub use agents::*;
#[path = "commands_sessions.rs"]
mod sessions;
pub use sessions::*;
#[path = "commands_acp.rs"]
mod acp_cmds;
pub use acp_cmds::*;
#[path = "commands_workspace.rs"]
mod workspace;
pub use workspace::*;
#[path = "commands_models.rs"]
mod models_cmds;
pub use models_cmds::*;
#[path = "commands_council.rs"]
mod council_cmds;
pub use council_cmds::*;

/// Navigate a labeled webview (used to blank / restore detached shells without destroy).
#[tauri::command]
pub fn navigate_webview(label: String, url: String, app: AppHandle) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("navigate_webview");
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("No webview window `{label}`"))?;
    // Relative asset paths (index.html?…) and about:blank both work via JS replace
    // after hide; Url::parse is awkward for relative production assets.
    let js = format!(
        "try{{window.location.replace({})}}catch(e){{}}",
        serde_json::to_string(&url).unwrap_or_else(|_| "\"about:blank\"".into())
    );
    win.eval(&js)
        .map_err(|e| format!("eval navigate failed: {e}"))
}

#[tauri::command(async)]
pub fn list_projects(state: State<'_, AppState>) -> Result<Vec<Project>, String> {
    let _trace = crate::debug_log::CmdTrace::new("list_projects");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.list_projects()
}

#[tauri::command(async)]
pub fn add_project(path: String, state: State<'_, AppState>) -> Result<Project, String> {
    let _trace = crate::debug_log::CmdTrace::new("add_project");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.add_project(path)
}

/// Consume the folder path from `--open-path` / Explorer "在此处打开 Marionette" (once).
#[tauri::command]
pub fn take_launch_open_path() -> Option<String> {
    let _trace = crate::debug_log::CmdTrace::new("take_launch_open_path");
    crate::shell_integration::take_launch_open_path()
}

/// Get the default folder for Chat — the launch path when it is still pending,
/// otherwise the Marionette process working directory.
#[tauri::command]
pub fn get_default_folder() -> Result<String, String> {
    let _trace = crate::debug_log::CmdTrace::new("get_default_folder");
    crate::shell_integration::peek_launch_open_path()
        .or_else(|| crate::app_paths::current_dir().ok())
        .ok_or_else(|| "Unable to determine default folder".to_string())
}

/// Open a folder — as a project if it has `.marionette`, otherwise as a chat session.
#[tauri::command(async)]
pub fn open_here(
    path: String,
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _trace = crate::debug_log::CmdTrace::new("open_here");
    let path = crate::shell_integration::normalize_open_path(&path).ok_or_else(|| {
        crate::ts!(
            "指定的文件或目录不存在，或当前无法访问。",
            "The specified file or folder is missing or inaccessible."
        )
    })?;
    if crate::storage::StorageService::has_marionette_dir(&path) {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let project = storage.add_project(path)?;
        return Ok(serde_json::json!({
            "kind": "project",
            "project": project,
        }));
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let resolved_agent = if agent_id.trim().is_empty() {
        "opencode".to_string()
    } else {
        agent_id
    };
    let session = storage.create_chat_session(
        resolved_agent,
        format!("Chat · {}", folder_name(&path)),
        &path,
        None,
    )?;
    Ok(serde_json::json!({
        "kind": "chat",
        "session": session,
    }))
}

fn folder_name(path: &str) -> String {
    path.trim_end_matches(['\\', '/'])
        .rsplit(['\\', '/'])
        .find(|name| !name.is_empty())
        .unwrap_or("Folder")
        .to_string()
}

/// Create a Chat session in the global Chat store. `origin` only accepts
/// `"memo"` (收纳盒-derived dialogs, listed in the shelf's own group) or
/// `"diagnostic"` (a triage chat started from the diagnostic bundle);
/// anything else falls back to `"user"`.
#[tauri::command(async)]
pub fn create_chat_session(
    agent_id: String,
    label: String,
    cwd: Option<String>,
    origin: Option<String>,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("create_chat_session");
    let default_folder = cwd
        .filter(|path| !path.trim().is_empty())
        .or_else(crate::shell_integration::peek_launch_open_path)
        .or_else(|| crate::app_paths::current_dir().ok())
        .ok_or_else(|| "Unable to determine Chat folder".to_string())?;
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let origin = match origin.as_deref() {
        Some("memo") => Some("memo"),
        Some("diagnostic") => Some("diagnostic"),
        _ => None,
    };
    storage.create_chat_session(agent_id, label, &default_folder, origin)
}

/// Native folder picker for the Add Project dialog. `None` = user cancelled.
#[tauri::command]
pub fn pick_folder() -> Result<Option<String>, String> {
    let _trace = crate::debug_log::CmdTrace::new("pick_folder");
    let picked = rfd::FileDialog::new()
        .set_title("Select project folder")
        .pick_folder()
        .map(|path| path.to_string_lossy().to_string());
    Ok(picked)
}

/// Native "Save as" for exported Markdown (and any other text dump).
/// `Ok(None)` = the user cancelled. Failures are write errors after a path was chosen.
#[tauri::command]
pub fn save_text_file(default_name: String, contents: String) -> Result<Option<String>, String> {
    let _trace = crate::debug_log::CmdTrace::new("save_text_file");
    let picked = rfd::FileDialog::new()
        .set_title(&crate::ts!("导出对话", "Export conversation"))
        .set_file_name(&default_name)
        .add_filter("Markdown", &["md"])
        .save_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    fs::write(&path, contents.as_bytes()).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Native multi-file picker for Composer「+」. Empty vec = user cancelled.
///
/// HTML `<input type="file">` in the webview often only yields `file.name`
/// (no absolute path). Native dialog returns real filesystem paths so
/// outside-project grant + agent open-by-path both work.
#[tauri::command]
pub fn pick_files() -> Result<Vec<String>, String> {
    let _trace = crate::debug_log::CmdTrace::new("pick_files");
    let picked = rfd::FileDialog::new()
        .set_title("Add files")
        .pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect();
    Ok(picked)
}

/// Reorder the global project list (`projects.json` array order = shelf order).
#[tauri::command(async)]
pub fn reorder_projects(
    ordered_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<Project>, String> {
    let _trace = crate::debug_log::CmdTrace::new("reorder_projects");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.reorder_projects(&ordered_ids)
}

/// Move a project to the left shelf (`loaded`) or the project library
/// (`library`). Only the project index is written; sessions stay on disk.
#[tauri::command(async)]
pub fn set_project_shelf(
    project_id: String,
    shelf: String,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_project_shelf");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_project_shelf(&project_id, &shelf)
}

// ── Telegram 远程桥（docs/plans/telegram-bridge.md）──────────────────────────────

#[tauri::command(async)]
pub fn telegram_remote_status() -> Result<crate::telegram_remote::TelegramStatus, String> {
    Ok(crate::telegram_remote::status())
}

#[tauri::command(async)]
pub fn telegram_remote_save(
    config: crate::telegram_remote::TelegramSave,
) -> Result<crate::telegram_remote::TelegramStatus, String> {
    crate::telegram_remote::save(config)
}

#[tauri::command(async)]
pub fn telegram_remote_accept_pairing() -> Result<crate::telegram_remote::TelegramStatus, String> {
    crate::telegram_remote::accept_pairing()
}

#[tauri::command(async)]
pub fn telegram_remote_dismiss_pairing() -> Result<crate::telegram_remote::TelegramStatus, String> {
    Ok(crate::telegram_remote::dismiss_pairing())
}

#[tauri::command(async)]
pub fn telegram_remote_reset_pairing() -> Result<crate::telegram_remote::TelegramStatus, String> {
    crate::telegram_remote::reset_pairing()
}

/// 前端 performSend 的回执：ok=false 时带错误摘要回给手机。
#[tauri::command(async)]
pub fn telegram_remote_ack(
    ok: bool,
    error: Option<String>,
    message_id: Option<i64>,
    session_id: Option<String>,
) -> Result<(), String> {
    crate::telegram_remote::ack(ok, error, message_id, session_id);
    Ok(())
}

/// 前端执行远程命令（/new、/model）后的回执；bind_session_id 同时切换裸文本绑定。
#[tauri::command(async)]
pub fn telegram_remote_result(text: String, bind_session_id: Option<String>) -> Result<(), String> {
    crate::telegram_remote::result(text, bind_session_id);
    Ok(())
}

/// Check GitHub Releases for a newer Marionette portable build.
#[tauri::command(async)]
pub fn check_app_update() -> Result<crate::app_update::AppUpdateInfo, String> {
    Ok(crate::app_update::check_for_update())
}

/// Download the latest release exe into the updates staging folder.
#[tauri::command(async)]
pub fn download_app_update() -> Result<serde_json::Value, String> {
    let (path, version) = crate::app_update::download_latest()?;
    Ok(serde_json::json!({
        "path": path.to_string_lossy(),
        "version": version,
    }))
}

/// Replace the running exe with the staged download and relaunch.
/// Does not return on success (process exits).
#[tauri::command(async)]
pub fn apply_app_update_and_relaunch() -> Result<(), String> {
    crate::app_update::apply_and_relaunch()
}

pub(crate) fn resolve_command(command: &str) -> Result<Option<String>, String> {
    crate::process_util::resolve_command_display_path(command)
}

// ─── Project context: MCP servers + skills lent to agents that lack them ────

pub(crate) fn project_root_of(project_id: &str, state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let project = storage
        .list_projects()?
        .into_iter()
        .find(|project| project.id == project_id)
        .ok_or_else(|| format!("Unknown project: {project_id}"))?;
    Ok(PathBuf::from(project.root_path))
}

// ─── Project todos (`.marionette/todos.json`) ───────────────────────────────

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItemDto {
    pub id: String,
    pub text: String,
    pub status: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_session_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TodoFileDto {
    version: u32,
    items: Vec<TodoItemDto>,
    updated_at: String,
}

fn todos_path(project_root: &Path) -> PathBuf {
    crate::app_paths::project_dir(project_root).join("todos.json")
}

fn write_todos_atomic(path: &Path, body: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create .marionette failed: {e}"))?;
    }
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&temp, body).map_err(|e| format!("Write todos temp failed: {e}"))?;
    // rename 前落盘：掉电可能得到「rename 已完成、数据还在缓存」的空文件。
    // Windows 的 FlushFileBuffers 要求句柄带写权限，所以不能只读 File::open。
    std::fs::OpenOptions::new()
        .write(true)
        .open(&temp)
        .and_then(|file| file.sync_all())
        .map_err(|error| {
            let _ = fs::remove_file(&temp);
            format!("Flush todos temp failed: {error}")
        })?;
    if let Err(error) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("Rename todos failed: {error}"));
    }
    Ok(())
}

/// Full project todo list (frontend owns truth; whole-file write on each edit).
#[tauri::command(async)]
pub fn list_todos(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<TodoItemDto>, String> {
    let _trace = crate::debug_log::CmdTrace::new("list_todos");
    let root = project_root_of(&project_id, &state)?;
    let path = todos_path(&root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Ok(Vec::new());
    };
    let file: TodoFileDto =
        serde_json::from_str(&raw).map_err(|e| format!("Parse todos.json failed: {e}"))?;
    Ok(file.items)
}

#[tauri::command(async)]
pub fn save_todos(
    project_id: String,
    items: Vec<TodoItemDto>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("save_todos");
    let root = project_root_of(&project_id, &state)?;
    let path = todos_path(&root);
    let updated_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| "0".into());
    let file = TodoFileDto {
        version: 1,
        items,
        updated_at,
    };
    let body =
        serde_json::to_string_pretty(&file).map_err(|e| format!("Serialize todos failed: {e}"))?;
    write_todos_atomic(&path, &format!("{body}\n"))
}

/// Scan this machine + project for MCP servers and skills, with what the user
/// has already decided to lend. Cheap enough to call whenever the panel opens.
#[tauri::command(async)]
pub fn scan_project_context(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let root = project_root_of(&project_id, &state)?;
    let inventory = crate::context_inventory::scan(&root);
    let selection = crate::context_inventory::try_load_selection(&root)?;
    Ok(serde_json::json!({
        "projectId": project_id,
        "inventory": inventory,
        "selection": selection,
    }))
}

/// Machine-level MCP/skill inventory for the settings pages (no project files).
/// `disabled` is the global lending switch state (settings › MCP).
#[tauri::command(async)]
pub fn scan_global_context() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "inventory": crate::context_inventory::scan_global(),
        "disabled": crate::context_inventory::disabled_mcp_ids(),
    }))
}

#[tauri::command]
pub fn mcp_server_set_enabled(id: String, enabled: bool) -> Result<(), String> {
    crate::context_inventory::set_mcp_enabled(&id, enabled)
}

#[tauri::command(async)]
pub fn set_project_context_enabled(
    project_id: String,
    kind: String,
    id: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_project_context_enabled");
    let root = project_root_of(&project_id, &state)?;
    let selection = crate::context_inventory::set_enabled(&root, &kind, &id, enabled)?;
    crate::debug_log::append(
        "context",
        "info",
        "",
        &format!("{kind} {id} → {}", if enabled { "lend" } else { "off" }),
        Some(&root.display().to_string()),
    );
    // MCP 勾选变了 → zcode stdio 桥跟着重算（stdio 借给 zcode 走的是
    // ~/.zcode/cli/config.json，不是 ACP session/new）。
    if kind == "mcp" {
        let projects = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?
            .list_projects()?;
        let project_roots: Vec<PathBuf> = projects
            .iter()
            .map(|project| PathBuf::from(&project.root_path))
            .collect();
        if let Err(error) = crate::zcode_mcp_bridge::sync(&project_roots) {
            crate::debug_log::append(
                "bridge",
                "warn",
                "",
                "zcode stdio mcp bridge sync failed",
                Some(&error),
            );
        }
    }
    Ok(serde_json::to_value(selection).unwrap_or_default())
}

fn folder_scope(
    project_id: &str,
    session_id: Option<&str>,
    state: &State<'_, AppState>,
) -> Result<(PathBuf, crate::workspace_access::Scope), String> {
    let storage = state.storage.lock().map_err(|_| "Storage lock poisoned".to_string())?;
    let root = PathBuf::from(storage.project_by_id(project_id)?.root_path);
    if let Some(id) = session_id {
        if !storage.find_session(id)?.is_some_and(|s| s.project_id == project_id) {
            return Err(crate::ts!("对话已不属于这个项目，请重新选择。", "This conversation no longer belongs to this project. Select it again."));
        }
    }
    let scope = crate::workspace_access::Scope::new(storage.global_dir(), project_id, &root)?;
    Ok((root, scope))
}

#[tauri::command(async)]
pub fn check_outside_project_paths(
    project_id: String,
    paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let (root, scope) = folder_scope(&project_id, None, &state)?;
    crate::context_inventory::outside_project_paths(&root, &paths, &scope.list()?)
}

#[tauri::command(async)]
pub fn list_workspace_roots(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    folder_scope(&project_id, None, &state)?.1.list()
}

/// A multi-folder prompt is one atomic decision. Send only the project id
/// across windows. Each window fetches its own current list when visible.
#[tauri::command(async)]
pub fn grant_workspace_root(
    project_id: String,
    dirs: Vec<String>,
    session_id: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Value, String> {
    use tauri::Emitter;
    let (_, scope) = folder_scope(&project_id, Some(&session_id), &state)?;
    let roots = scope.grant(&dirs)?;
    let _ = app.emit("project-folders-changed", &project_id);
    Ok(serde_json::json!({ "workspaceRoots": roots, "restartNeeded": state.acp.is_live(&session_id) }))
}

#[tauri::command(async)]
pub fn revoke_workspace_root(
    project_id: String,
    dir: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Value, String> {
    use tauri::Emitter;
    let (_, scope) = folder_scope(&project_id, None, &state)?;
    let roots = scope.revoke(&dir)?;
    let pending = state.acp.release_revoked_folders(&project_id);
    let _ = app.emit("project-folders-changed", &project_id);
    Ok(serde_json::json!({ "workspaceRoots": roots, "pending": pending }))
}

/// Skills preamble for an agent that has no skill system of its own.
/// Returns null when the agent already ships everything that is enabled.
#[tauri::command(async)]
pub fn project_context_prompt(
    project_id: String,
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let root = project_root_of(&project_id, &state)?;
    Ok(crate::context_inventory::skills_prompt_for_agent(
        &root, &agent_id,
    ))
}

// ── 跨 agent 共享记忆（memory.rs） ──────────────────────────────────────

#[tauri::command(async)]
pub fn memory_get(
    session_id: Option<String>, state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let (projects, global, context) = {
        let storage = state.storage.lock().map_err(|_| "Storage lock poisoned".to_string())?;
        let context = session_id.as_deref().map(|sid| crate::spaces::SessionContext::resolve(&storage, sid)).transpose()?;
        (storage.list_projects()?, storage.global_dir().to_path_buf(), context)
    };
    let mut store = crate::memory::load_synced()?;
    let mut targets = Vec::new();
    let active_project = context.as_ref().and_then(|c| c.project.as_deref());
    let active_group = context.as_ref().and_then(|c| c.space.as_ref());
    if context.is_some() {
        store.entries.retain(|entry| {
            if entry.project_id.is_none() { return entry.source != "claude-auto" && entry.space_id.is_none(); }
            entry.project_id.as_deref() == active_project &&
                entry.space_id.as_deref().map_or(true, |id| active_group.is_some_and(|s| s.id == id))
        });
    }
    for project in projects {
        if context.is_some() && active_project != Some(&project.id) { continue; }
        if project.id == crate::app_paths::CHAT_PROJECT_ID { continue; }
        let groups = crate::spaces::load(&global, &project.id).ok().map(|book| {
            book.spaces.iter().filter(|s| context.is_none() || active_group.is_some_and(|active| active.id == s.id))
                .map(|s| serde_json::json!({ "id": s.id, "name": s.name, "archived": s.archived })).collect::<Vec<_>>()
        }).unwrap_or_default();
        targets.push(serde_json::json!({
            "id": project.id, "name": project.name, "rootPath": project.root_path, "spaces": groups
        }));
    }
    let mut data = serde_json::to_value(store).map_err(|e| e.to_string())?;
    if let Some(entries) = data["entries"].as_array_mut() {
        for entry in entries {
            if let Some(fields) = entry.as_object_mut() {
                let previous = fields.remove("previous").is_some();
                fields.insert("hasPrevious".to_owned(), previous.into());
            }
        }
    }
    data["targets"] = targets.into();
    data["active"] = serde_json::json!({
        "projectId": active_project, "spaceId": active_group.map(|s| &s.id),
        "skipProjectMemory": active_group.is_some_and(|s| s.skip_project_memory),
        "sessionId": session_id,
    });
    data["injection"] = session_id.as_deref().and_then(|sid| state.acp.memory_summary(sid)).unwrap_or_default();
    Ok(data)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryDestination {
    project_id: Option<String>,
    space_id: Option<String>,
    session_id: Option<String>,
    expected_project: Option<String>,
    expected_space: Option<String>,
}

#[tauri::command(async)]
pub fn memory_add(
    title: String, text: String, source: Option<String>, destination: Option<MemoryDestination>,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    if text.trim().is_empty() { return Err(crate::ts!("请填写记忆内容。", "Enter a memory first.")); }
    let source = if source.as_deref() == Some("session") { "session" } else { "manual" };
    let mut entry = crate::memory::new_entry(source, &title, &text, None, None);
    if let Some(target) = destination {
        let changed = || crate::ts!("记忆范围已更改，请重新选择保存位置。", "Memory scope changed. Choose the destination again.");
        let storage = state.storage.lock().map_err(|_| "Storage lock poisoned".to_string())?;
        if let Some(sid) = target.session_id {
            let context = crate::spaces::SessionContext::resolve(&storage, &sid)?;
            if context.project != target.expected_project || context.space.as_ref().map(|s| &s.id) != target.expected_space.as_ref()
                || (target.project_id.is_some() && target.project_id != context.project)
                || (target.space_id.is_some() && target.space_id != target.expected_space) {
                return Err(changed());
            }
        }
        if let Some(project) = &target.project_id {
            if project == crate::app_paths::CHAT_PROJECT_ID { return Err(changed()); }
            storage.project_by_id(project)?;
            if let Some(space) = target.space_id.as_deref() {
                let book = crate::spaces::load(storage.global_dir(), project)?;
                book.active(space).ok_or_else(changed)?;
            }
        } else if target.space_id.is_some() { return Err(changed()); }
        entry.set_scope(target.project_id, target.space_id);
    }
    crate::memory::change(&entry.id, |store| {
        store.entries.push(entry.clone());
        Ok(())
    })?;
    serde_json::to_value(&entry).map_err(|e| e.to_string())
}

fn memory_position(
    store: &crate::memory::MemoryStore,
    id: &str,
    expected: Option<u64>,
    local_only: bool,
) -> Result<usize, String> {
    let position = store.entries.iter().position(|e| e.id == id)
        .ok_or_else(|| crate::ts!("没有找到这条记忆，请刷新", "Memory no longer available. Refresh the list."))?;
    let entry = &store.entries[position];
    if expected.is_some_and(|v| v != entry.updated_at_ms) {
        return Err(crate::ts!(
            "这条记忆已在其他窗口中更改。请先保留你的修改，再刷新。",
            "Changed in another window. Keep a copy of your edits before refreshing."
        ));
    }
    if local_only && entry.origin_path.is_some() {
        return Err(crate::ts!(
            "这条记忆来自外部文件，可以取消勾选停止共享。",
            "This memory comes from a file. Uncheck it to stop sharing."
        ));
    }
    Ok(position)
}

#[tauri::command(async)]
pub fn memory_update(id: String, title: String, text: String, expected: Option<u64>) -> Result<(), String> {
    crate::memory::change(&id, |store| {
        let position = memory_position(store, &id, expected, true)?;
        let entry = &mut store.entries[position];
        entry.revise(title, text)
    })
}

#[tauri::command(async)]
pub fn memory_restore(id: String, expected: Option<u64>) -> Result<(), String> {
    crate::memory::change(&id, |store| {
        let position = memory_position(store, &id, expected, true)?;
        store.entries[position].restore()
    })
}

#[tauri::command(async)]
pub fn memory_pin(id: String, pinned: bool, expected: Option<u64>) -> Result<(), String> {
    crate::memory::change(&id, |store| {
        let position = memory_position(store, &id, expected, false)?;
        let entry = &mut store.entries[position];
        entry.pinned = pinned;
        crate::memory::mark_updated(entry);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn memory_delete(id: String, expected: Option<u64>) -> Result<(), String> {
    crate::memory::change(&id, |store| {
        let position = memory_position(store, &id, expected, true)?;
        store.entries.remove(position);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn memory_set_entry_enabled(id: String, enabled: bool, expected: Option<u64>) -> Result<(), String> {
    crate::memory::change(&id, |store| {
        let position = memory_position(store, &id, expected, false)?;
        let entry = &mut store.entries[position];
        entry.enabled = enabled;
        crate::memory::mark_updated(entry);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn memory_import_preview() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "sources": crate::memory::import_sources() }))
}

/// Local only. A preview cannot start a network request.
#[tauri::command(async)]
pub fn memory_distill_preview(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    let digest = crate::memory::transcript_digest(&path).ok_or_else(|| {
        crate::ts!(
            "会话记录里没有可提炼的文本",
            "No text in the transcript to distill"
        )
    })?;
    Ok(serde_json::json!({
        "excerpt": digest, "routes": crate::memory::distill::preview_routes(),
    }))
}

/// Explicit refresh only. Previewing an excerpt must not start the gateway.
#[tauri::command(async)]
pub fn memory_distill_routes() -> Result<crate::memory::distill::Routes, String> {
    crate::memory::distill::refresh_routes()
}

/// Send the reviewed text verbatim. Do not reread a live transcript after
/// confirmation: it may now contain newer messages the user did not see.
#[tauri::command(async)]
pub fn memory_distill(excerpt: String, model: String) -> Result<serde_json::Value, String> {
    if excerpt.trim().is_empty() || excerpt.chars().count() > 18000 {
        return Err(crate::ts!("请保留 1 到 18000 个字符", "Keep between 1 and 18,000 characters"));
    }
    let draft = crate::memory::distill::run(&excerpt, &model)?;
    Ok(serde_json::json!({ "draft": draft }))
}

// （DSH 专属插件面板 2026-11-06 随统一插件层收口移除；dsh 跨用桥与 spawn
// 链不受影响——已装进 profile 的 DSH 插件对 dsh 自家照常生效。）

#[cfg(test)]
mod tests {
    use super::resolve_command;
    use crate::process_util::resolve_spawn_command;

    #[test]
    fn zcode_acp_server_installs_without_lifecycle_scripts() {
        let args = super::npm_install_args("zcode-acp-server");
        assert!(
            args.iter().any(|a| a == "--ignore-scripts"),
            "args: {args:?}"
        );
        assert_eq!(args.last().map(String::as_str), Some("zcode-acp-server"));
    }

    #[test]
    fn other_agents_keep_default_install_args() {
        assert_eq!(
            super::npm_install_args("opencode-ai"),
            vec![
                "install".to_string(),
                "-g".to_string(),
                "opencode-ai".to_string()
            ]
        );
    }

    /// ZCode without a local runtime: the install affordance must be hidden
    /// and the message replaced with the desktop-setup guidance — installing
    /// the npm translator alone produces a dead agent ("backend dead",
    /// 2026-10-24). Runtime present, or any other agent: pass through.
    #[test]
    fn zcode_runtime_gate_hides_install() {
        let (installable, message, gate) =
            super::apply_runtime_gate("zcode", false, true, "ZCode needs: ZCode CLI".into());
        assert!(!installable, "install button must not be offered");
        assert!(gate.is_some());
        assert!(
            message.contains("桌面版"),
            "guidance must name the desktop install"
        );

        let (installable, message, gate) =
            super::apply_runtime_gate("zcode", true, true, "ok".into());
        assert!(installable);
        assert!(gate.is_none());
        assert_eq!(message, "ok");

        let (installable, message, gate) =
            super::apply_runtime_gate("opencode", false, true, "keep".into());
        assert!(installable, "other agents are never gated");
        assert!(gate.is_none());
        assert_eq!(message, "keep");
    }

    #[test]
    fn detects_a_command_available_on_path() {
        let command = if cfg!(target_os = "windows") {
            "where.exe"
        } else {
            "sh"
        };
        let path = resolve_command(command).unwrap();
        assert!(path.is_some(), "expected {command} to be available on PATH");
    }

    #[test]
    fn resolves_opencode_when_installed() {
        // Soft check: only assert structure when opencode is present on the machine
        if let Ok(resolved) = resolve_spawn_command("opencode") {
            assert!(
                resolved.program.to_ascii_lowercase().ends_with(".exe")
                    || resolved.program.eq_ignore_ascii_case("cmd.exe")
                    || resolved.program.eq_ignore_ascii_case("powershell.exe"),
                "unexpected program: {}",
                resolved.program
            );
            assert!(
                !resolved.resolved_path.is_empty(),
                "resolved path should not be empty"
            );
        }
    }

    #[test]
    fn grok_auth_json_needs_a_real_token() {
        use super::grok_auth_has_credential;
        assert!(!grok_auth_has_credential(""));
        assert!(!grok_auth_has_credential("{}"));
        assert!(!grok_auth_has_credential(
            r#"{"https://accounts.x.ai/sign-in":{"type":"oauth","key":""}}"#
        ));
        assert!(grok_auth_has_credential(
            r#"{"https://accounts.x.ai/sign-in":{"type":"oauth","key":"sess-1"}}"#
        ));
        assert!(grok_auth_has_credential(r#"{"access_token":"eyJabc"}"#));
        assert!(!grok_auth_has_credential(r#"{"access_token":"  "}"#));
    }

    #[test]
    fn opencode_probe_follows_current_model_provider() {
        use super::{opencode_auth_has_provider, opencode_model_provider};
        assert_eq!(
            opencode_model_provider(Some("opencode-go/deepseek-v4.1-flash")),
            Some("opencode-go")
        );
        assert_eq!(
            opencode_model_provider(Some("opencode/deepseek-v4.1-flash-free")),
            Some("opencode")
        );
        assert_eq!(opencode_model_provider(Some("grok-4.6")), None);
        assert_eq!(opencode_model_provider(Some("")), None);
        assert_eq!(opencode_model_provider(None), None);

        let auth = r#"{"opencode-go":{"type":"api","key":"sk-abc"},"deepseek":{"type":"api","key":"sk-ds"}}"#;
        assert!(opencode_auth_has_provider(auth, "opencode-go"));
        assert!(opencode_auth_has_provider(auth, "deepseek"));
        assert!(!opencode_auth_has_provider(auth, "opencode"));
        assert!(!opencode_auth_has_provider("{}", "opencode-go"));
    }

    #[test]
    fn file_mtime_stamp_reads_existing_file() {
        use super::file_mtime_stamp;
        use std::fs;
        let path =
            std::env::temp_dir().join(format!("marionette-stamp-{}.txt", std::process::id()));
        fs::write(&path, "ok").unwrap();
        let stamp = file_mtime_stamp(&path);
        let _ = fs::remove_file(&path);
        assert!(stamp.is_some() && stamp.unwrap() > 0);
        assert!(file_mtime_stamp(std::path::Path::new(
            "C:\\this-path-should-not-exist-marionette-stamp"
        ))
        .is_none());
    }

    #[test]
    fn classifies_codex_login_status_output() {
        use super::classify_codex_status;
        assert_eq!(
            classify_codex_status(true, "Logged in using ChatGPT"),
            "logged_in"
        );
        assert_eq!(
            classify_codex_status(true, "Logged in using an API key - sk-.."),
            "logged_in"
        );
        assert_eq!(classify_codex_status(false, "Not logged in"), "logged_out");
        assert_eq!(
            classify_codex_status(false, "Error checking login status: boom"),
            "unknown"
        );
    }

    #[test]
    fn kimi_config_credential_scan() {
        use super::kimi_config_has_credential;
        assert!(kimi_config_has_credential("api_key = \"sk-abc\"\n"));
        assert!(kimi_config_has_credential("access_token = \"eyJ...\"\n"));
        assert!(kimi_config_has_credential("[provider]\ntoken=\"xyz\""));
        assert!(!kimi_config_has_credential("[provider]\napi_key = \"\""));
        assert!(!kimi_config_has_credential("[provider]\napi_key = null"));
        assert!(!kimi_config_has_credential("model = \"kimi-k2\""));
    }

    #[test]
    fn json_credential_marker_scan() {
        use super::json_has_credential_markers;
        assert!(json_has_credential_markers(
            r#"{"openai": {"key": "sk-abc"}}"#
        ));
        assert!(json_has_credential_markers(
            r#"{"anthropic": {"type": "oauth", "tokens": {"access": "x"}}}"#
        ));
        assert!(json_has_credential_markers(
            r#"{"cline": {"apiKey": "sk-.."}}"#
        ));
        assert!(!json_has_credential_markers("{}"));
        assert!(!json_has_credential_markers(r#"{"openai": {"key": ""}}"#));
    }

    #[test]
    fn image_path_falls_back_to_a_unique_near_miss() {
        use super::resolve_image_path;
        use std::fs;

        let root =
            std::env::temp_dir().join(format!("marionette-image-path-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // The real name an agent misquoted in its reply, and a decoy that must
        // not be picked when the near miss is ambiguous.
        let real = root.join("LH21-3.1_rest.png");
        fs::write(&real, b"png").unwrap();

        let exact = resolve_image_path(real.to_str().unwrap()).unwrap();
        assert_eq!(exact.file_name().unwrap(), "LH21-3.1_rest.png");

        let near = root.join("21-3.1_rest.png");
        let matched = resolve_image_path(near.to_str().unwrap()).unwrap();
        assert_eq!(matched, real);

        fs::write(root.join("OLD21-3.1_rest.png"), b"png").unwrap();
        assert!(
            resolve_image_path(near.to_str().unwrap()).is_err(),
            "two candidates must not be guessed between"
        );

        assert!(resolve_image_path(root.join("nope.png").to_str().unwrap()).is_err());
        // A two-letter name would match half the folder — never guessed at.
        fs::write(root.join("ab.png"), b"png").unwrap();
        assert!(resolve_image_path(root.join("b.png").to_str().unwrap()).is_err());
        // Near-miss matching only considers image files: a same-suffix text
        // file must never be handed back to the preview reader.
        fs::write(root.join("notes_21-3.1_rest.txt"), b"no").unwrap();
        let near_txt = root.join("21-3.1_rest.txt");
        assert!(resolve_image_path(near_txt.to_str().unwrap()).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}

#[tauri::command(async)]
pub fn model_library_set_environment(
    source_id: String,
    name: String,
    value: String,
) -> Result<(), String> {
    crate::model_sources::set_environment(&source_id, &name, &value)
}

