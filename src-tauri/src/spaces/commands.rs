//! Project identities and memberships come from the local profile. Only explicit
//! user actions change them. Never persist a bridge or an ACL to the project.
use super::{change, load, runtime::same_runtime, stale, Book, Space};
use crate::{context_inventory, model_bridge, models::Session, AppState};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

fn storage(
    state: &AppState,
) -> Result<std::sync::MutexGuard<'_, crate::storage::StorageService>, String> {
    state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())
}

fn snapshot(state: &AppState, project: &str) -> Result<(PathBuf, PathBuf, Vec<Session>), String> {
    let store = storage(state)?;
    let root = store.project_by_id(project)?.root_path;
    let sessions = store.list_sessions_all(project)?;
    Ok((store.global_dir().to_owned(), PathBuf::from(root), sessions))
}

fn editable<'a>(rows: &'a [Session], project: &str, sid: &str) -> Result<&'a Session, String> {
    rows.iter()
        .find(|row| {
            row.id == sid
                && row.project_id == project
                && row.parent_session_id.is_none()
                && row.lineage.is_none()
                && !matches!(
                    row.origin.as_deref(),
                    Some(
                        "chief"
                            | "chief-worker"
                            | "agent-worker"
                            | "delegate"
                            | "worker"
                            | "staff"
                            | "subagent"
                    )
                )
        })
        .ok_or_else(stale)
}

fn notify(app: &AppHandle, project: &str) {
    let _ = app.emit("marionette-spaces-changed", project);
}

#[tauri::command(async)]
pub fn project_spaces(project_id: String, state: State<'_, AppState>) -> Result<Book, String> {
    let global = {
        let store = storage(&state)?;
        store.project_by_id(&project_id)?;
        store.global_dir().to_owned()
    };
    load(&global, &project_id)
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Mutation {
    Save {
        space: Box<Space>,
        session_id: Option<String>,
    },
    Move {
        session_id: String,
        space_id: Option<String>,
    },
    Reorder {
        ids: Vec<String>,
    },
}

impl Mutation {
    fn apply(self, book: &mut Book, sessions: &[Session]) -> Result<(), String> {
        match self {
            Self::Save { space, session_id } => {
                let target = book.save(*space)?;
                if let Some(sid) = session_id {
                    editable(sessions, &book.project_id, &sid)?;
                    book.assign(&sid, Some(&target))?;
                }
            }
            Self::Move {
                session_id,
                space_id,
            } => {
                editable(sessions, &book.project_id, &session_id)?;
                book.assign(&session_id, space_id.as_deref())?;
            }
            Self::Reorder { ids } => {
                let mut order = std::collections::BTreeMap::new();
                for (index, id) in ids.iter().enumerate() {
                    book.active(id).ok_or_else(stale)?;
                    if order.insert(id, index as u32 + 1).is_some() {
                        return Err(stale());
                    }
                }
                if order.len() != book.spaces.iter().filter(|s| !s.archived).count() {
                    return Err(stale());
                }
                for group in &mut book.spaces {
                    if let Some(n) = order.get(&group.id) {
                        group.order = *n;
                    }
                }
            }
        }
        book.check(&book.project_id.clone())
    }
}

fn busy() -> String {
    crate::ts!(
        "分组中还有对话正在运行，结束后再调整。",
        "Wait for running conversations to finish before changing this group."
    )
}

#[tauri::command(async)]
pub fn space_change(
    project_id: String,
    expected_revision: u64,
    mutation: Mutation,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Book, String> {
    let (global, _, sessions) = snapshot(&state, &project_id)?;
    let before = load(&global, &project_id)?;
    if before.revision != expected_revision {
        return Err(stale());
    }
    let mut after = before.clone();
    mutation.apply(&mut after, &sessions)?;

    // Never use the old MCP process with the new policy. Check all siblings
    // first, then close idle slots atomically with respect to prompt.submit.
    let reconnect: Vec<_> = sessions
        .iter()
        .filter(|row| !same_runtime(before.for_session(row), after.for_session(row)))
        .collect();
    if reconnect.iter().any(|s| !state.acp.turn_idle(&s.id)) {
        return Err(busy());
    }
    for row in reconnect {
        if state.acp.is_live(&row.id) {
            state.acp.stop_if_idle(&row.id).map_err(|_| busy())?;
            let _ = app.emit("marionette-space-released", &row.id);
        }
    }
    let saved = change(&global, &project_id, Some(expected_revision), |book| {
        *book = after;
        Ok(())
    })?;
    notify(&app, &project_id);
    Ok(saved)
}

#[tauri::command(async)]
pub fn space_from_session(
    project_id: String,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Space, String> {
    let (global, root, sessions) = snapshot(&state, &project_id)?;
    let row = editable(&sessions, &project_id, &session_id)?;
    let book = load(&global, &project_id)?;
    let caps = state.acp.get_capabilities(&session_id);
    let mut draft = Space {
        project_id,
        default_agent_id: Some(row.agent_id.clone()),
        default_model: caps
            .as_ref()
            .and_then(|c| c.current_model.clone())
            .or_else(|| row.preferred_model.clone()),
        default_effort_id: caps
            .as_ref()
            .and_then(|c| c.current_effort_id.clone())
            .or_else(|| row.preferred_effort_id.clone()),
        default_effort: caps
            .as_ref()
            .and_then(|c| c.current_effort)
            .or(row.preferred_effort),
        bridge: model_bridge::binding_for(&session_id)?,
        memory_tokens: super::default_tokens(),
        ..Default::default()
    };
    // The process may report a native placeholder while using a shared route.
    // Never turn the placeholder into a competing group default.
    if draft.bridge.is_some() {
        draft.default_model = None;
    }
    let mut selection = context_inventory::try_load_selection(&root)?;
    if let Some(group) = book.for_session(row) {
        group.apply_to(&mut selection);
        draft.instructions.clone_from(&group.instructions);
        draft.instruction_file.clone_from(&group.instruction_file);
        draft.focus_paths.clone_from(&group.focus_paths);
        draft.reference_files.clone_from(&group.reference_files);
        draft.memory_tokens = group.memory_tokens;
        draft.skip_project_memory = group.skip_project_memory;
    }
    let inventory = context_inventory::scan(&root);
    for item in inventory.skills {
        let enabled = selection.is_enabled("skill", &item.id);
        draft.skill_overrides.insert(item.id, enabled);
    }
    for item in inventory.mcp_servers {
        let enabled = selection.is_enabled("mcp", &item.id);
        draft.mcp_overrides.insert(item.id, enabled);
    }
    Ok(draft)
}

fn rollback_setup(global: &Path, project: &str, sid: String, member: bool, bound: bool) {
    if member {
        if let Err(error) = change(global, project, None, |book| book.assign(&sid, None)) {
            crate::debug_log::append("spaces", "warn", &sid, "group cleanup failed", Some(&error));
        }
    }
    if bound {
        model_bridge::forget_deleted_bindings(&[sid]);
    }
}

#[tauri::command(async)]
pub fn create_space_session(
    project_id: String,
    space_id: String,
    expected_revision: u64,
    agent_id: String,
    label: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Session, String> {
    let store = storage(&state)?;
    let global = store.global_dir();
    let book = load(global, &project_id)?;
    if book.revision != expected_revision {
        return Err(stale());
    }
    let space = book.active(&space_id).ok_or_else(stale)?;
    let mut assigned = false;
    let mut bound = false;
    let mut allocated = None;
    let created =
        store.create_prepared_session(&project_id, agent_id, label, None, None, None, |row| {
            allocated = Some(row.id.clone());
            space.seed_prefs(row)?;
            if let Some(bridge) = &space.bridge {
                model_bridge::bind_session(&row.id, Some(&row.agent_id), Some(bridge.clone()))?;
                bound = true;
            }
            change(global, &project_id, Some(expected_revision), |b| {
                b.assign(&row.id, Some(&space_id))
            })?;
            assigned = true;
            Ok(())
        });
    match created {
        Ok(mut row) => {
            drop(store);
            row.space_id = Some(space_id);
            notify(&app, &project_id);
            Ok(row)
        }
        Err(error) => {
            if let Some(sid) = allocated {
                rollback_setup(global, &project_id, sid, assigned, bound);
            }
            Err(error)
        }
    }
}

/// This is deliberately not Space. A model cannot propose a grant, a
/// billing route, or a change of project through a note extraction.
#[derive(serde::Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    instructions: String,
    focus_paths: Vec<String>,
    reference_files: Vec<String>,
}

pub(super) fn parse_draft(raw: &str) -> Result<Draft, String> {
    let raw = raw.trim();
    let json = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(raw);
    let mut result: Draft = serde_json::from_str(json.trim()).map_err(|_| {
        crate::ts!(
            "模型未返回有效的分组草稿。摘录已保留。",
            "The model returned an invalid group draft. Your excerpt was kept."
        )
    })?;
    result.focus_paths = super::relative_paths(result.focus_paths)?;
    result.reference_files = super::relative_paths(result.reference_files)?;
    if result.instructions.chars().count() > 8000
        || (result.instructions.trim().is_empty()
            && result.focus_paths.is_empty()
            && result.reference_files.is_empty())
    {
        return Err(crate::ts!(
            "没有提取到可用的分组说明，请自行填写。",
            "No usable group instructions were found. Fill in the details manually."
        ));
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn space_draft(excerpt: String, model: String) -> Result<Draft, String> {
    if excerpt.trim().is_empty() || excerpt.chars().count() > 18000 {
        return Err(crate::ts!(
            "请保留 1 到 18000 个字符",
            "Keep between 1 and 18,000 characters"
        ));
    }
    parse_draft(&crate::memory::distill::group_notes(&excerpt, &model)?)
}
