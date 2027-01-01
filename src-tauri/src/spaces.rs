//! A space is a preset and a private, flat membership list inside one project.
//! Project files are never scanned for templates, grants or membership. A
//! repository-supplied session row cannot opt itself into a private space.
use crate::model_bridge::BridgeSelection;
use crate::models::Session;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub(crate) mod commands;
pub(crate) mod instructions;
mod runtime;
pub(crate) use runtime::{attach_memberships, SessionContext};

static SPACE_LOCK: Mutex<()> = Mutex::new(());

fn default_tokens() -> u32 {
    2000
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Space {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub slug: String,
    pub order: u32,
    pub archived: bool,
    pub instructions: String,
    /// The reviewed local copy is authoritative. File updates require another preview.
    pub instruction_file: Option<String>,
    pub focus_paths: Vec<String>,
    pub reference_files: Vec<String>,
    pub default_agent_id: Option<String>,
    pub default_model: Option<String>,
    pub default_effort_id: Option<String>,
    pub default_effort: Option<f64>,
    // This is a reference to a local binding, never a credential.
    pub bridge: Option<BridgeSelection>,
    pub skill_overrides: BTreeMap<String, bool>,
    pub mcp_overrides: BTreeMap<String, bool>,
    pub skip_project_memory: bool,
    #[serde(default = "default_tokens")]
    pub memory_tokens: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Book {
    version: u32,
    pub project_id: String,
    pub revision: u64,
    #[serde(default)]
    pub spaces: Vec<Space>,
    #[serde(default)]
    pub members: BTreeMap<String, String>,
}

fn problem() -> String {
    crate::ts!(
        "无法读取此项目的本地分组。已保留原文件，请检查用户目录中的 .marionette/spaces。",
        "Cannot read the project's local groups. The original was kept. Check .marionette/spaces in your home folder."
    )
}

fn stale() -> String {
    crate::ts!(
        "分组已在其他窗口更改，请刷新后重试。",
        "Groups changed in another window. Refresh and try again."
    )
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 180
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn private_path(global: &Path, project: &str) -> Result<PathBuf, String> {
    if !valid_id(project) || project == crate::app_paths::CHAT_PROJECT_ID {
        return Err(problem());
    }
    Ok(global.join("spaces").join(format!("groups-{project}.toml")))
}

/// Both separators are special on every platform. A focus path is a hint,
/// never a process cwd or a permission grant. The host never reads file content.
fn relative_paths(rows: Vec<String>) -> Result<Vec<String>, String> {
    let mut result = Vec::new();
    for raw in rows {
        let path = raw.trim().replace('\\', "/");
        if path.is_empty() {
            continue;
        }
        let clean = path.trim_end_matches('/');
        if clean.is_empty()
            || clean.len() > 1024
            || clean.starts_with('~')
            || clean.contains(':')
            || clean.chars().any(char::is_control)
            || clean.split('/').any(|part| {
                part.is_empty()
                    || matches!(part, "." | "..")
                    || part.ends_with([' ', '.'])
                    || part.eq_ignore_ascii_case(".marionette")
            })
        {
            return Err(crate::ts!(
                "请填写项目内的相对路径。不要使用绝对路径、上级目录或 .marionette。",
                "Use paths relative to this project. Absolute paths, parent paths and .marionette are not allowed."
            ));
        }
        if !result.iter().any(|item| item == clean) {
            result.push(clean.to_string());
        }
    }
    if result.len() > 32 {
        return Err(crate::ts!(
            "每类最多填写 32 条路径。",
            "Use at most 32 paths per list."
        ));
    }
    Ok(result)
}

fn normalize_id(value: Option<String>) -> Result<Option<String>, String> {
    let Some(raw) = value else { return Ok(None) };
    let id = raw.trim();
    if id.is_empty() {
        return Ok(None);
    }
    if id.len() > 1024 || id.chars().any(char::is_control) {
        return Err(problem());
    }
    Ok(Some(id.to_string()))
}

impl Space {
    fn normalize(&mut self) -> Result<(), String> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty()
            || self.name.chars().count() > 60
            || self.name.chars().any(char::is_control)
        {
            return Err(crate::ts!(
                "分组名需要 1 到 60 个字符。",
                "Group names must be 1–60 characters."
            ));
        }
        self.instructions = self.instructions.trim().to_owned();
        if self.instructions.chars().count() > 8000 {
            return Err(crate::ts!(
                "分组说明最多 8,000 个字符。",
                "Keep group instructions under 8,000 characters."
            ));
        }
        if let Some(file) = self.instruction_file.take() {
            self.instruction_file = Some(instructions::normalize(&file)?);
        }
        self.focus_paths = relative_paths(std::mem::take(&mut self.focus_paths))?;
        self.reference_files = relative_paths(std::mem::take(&mut self.reference_files))?;
        self.default_agent_id = normalize_id(self.default_agent_id.take())?;
        self.default_model = normalize_id(self.default_model.take())?;
        self.default_effort_id = normalize_id(self.default_effort_id.take())?;
        if self.default_effort.is_some_and(|n| !n.is_finite()) {
            return Err(problem());
        }
        if self.default_agent_id.is_none()
            && (self.default_model.is_some()
                || self.bridge.is_some()
                || self.default_effort_id.is_some()
                || self.default_effort.is_some())
        {
            return Err(crate::ts!(
                "请选择与模型配套的 Agent。",
                "Choose the agent for this model."
            ));
        }
        if self
            .bridge
            .as_ref()
            .is_some_and(|b| b.entry_id.trim().is_empty() || b.model_id.trim().is_empty())
        {
            return Err(problem());
        }
        if !(256..=8000).contains(&self.memory_tokens) {
            return Err(crate::ts!(
                "记忆预算范围为 256 到 8,000 token。",
                "Use a memory budget between 256 and 8,000 tokens."
            ));
        }
        Ok(())
    }
}

impl Book {
    fn new(project: &str) -> Self {
        Self {
            version: 1,
            project_id: project.to_string(),
            revision: 0,
            spaces: vec![],
            members: BTreeMap::new(),
        }
    }

    fn check(&mut self, project: &str) -> Result<(), String> {
        if self.version != 1 || self.project_id != project {
            return Err(problem());
        }
        let mut ids = BTreeSet::new();
        let mut names = BTreeSet::new();
        for space in &mut self.spaces {
            if space.project_id != project || !valid_id(&space.id) || !ids.insert(space.id.clone())
            {
                return Err(problem());
            }
            space.normalize()?;
            if !space.archived && !names.insert(space.name.to_lowercase()) {
                return Err(crate::ts!(
                    "这个项目已有同名分组。",
                    "This project already has a group with that name."
                ));
            }
        }
        if self.members.values().any(|id| !ids.contains(id)) {
            return Err(problem());
        }
        Ok(())
    }

    pub fn active(&self, id: &str) -> Option<&Space> {
        self.spaces
            .iter()
            .find(|space| space.id == id && !space.archived)
    }

    pub fn for_session(&self, row: &Session) -> Option<&Space> {
        if row.project_id != self.project_id {
            return None;
        }
        let member = self
            .members
            .get(&row.id)
            .or_else(|| {
                row.parent_session_id
                    .as_ref()
                    .and_then(|id| self.members.get(id))
            })
            .or_else(|| {
                row.lineage
                    .as_ref()
                    .and_then(|l| self.members.get(&l.parent_session_id))
            })
            .or_else(|| {
                row.lineage
                    .as_ref()
                    .and_then(|l| self.members.get(&l.root_session_id))
            })?;
        self.active(member)
    }

    fn save(&mut self, mut item: Space) -> Result<String, String> {
        item.project_id.clone_from(&self.project_id);
        item.normalize()?;
        if item.id.is_empty() {
            item.id = crate::chief::types::short_id("space");
            item.slug.clone_from(&item.id);
            item.order = self
                .spaces
                .iter()
                .map(|s| s.order)
                .max()
                .unwrap_or(0)
                .saturating_add(1);
            item.archived = false;
            let id = item.id.clone();
            self.spaces.push(item);
            Ok(id)
        } else {
            let old = self
                .spaces
                .iter_mut()
                .find(|s| s.id == item.id)
                .ok_or_else(stale)?;
            item.slug.clone_from(&old.slug);
            item.order = old.order;
            *old = item;
            Ok(old.id.clone())
        }
    }

    fn assign(&mut self, session_id: &str, target: Option<&str>) -> Result<(), String> {
        if let Some(group) = target {
            self.active(group).ok_or_else(stale)?;
            self.members.insert(session_id.to_owned(), group.to_owned());
        } else {
            self.members.remove(session_id);
        }
        Ok(())
    }
}

fn load_at(path: &Path, project: &str) -> Result<Book, String> {
    let book = crate::storage::read_private_record(
        path,
        |bytes| {
            let raw = std::str::from_utf8(bytes).map_err(|_| problem())?;
            let mut book: Book = toml::from_str(raw).map_err(|_| problem())?;
            book.check(project)?;
            Ok(book)
        },
        |_| problem(),
    )?;
    Ok(book.unwrap_or_else(|| Book::new(project)))
}

pub(crate) fn load(global: &Path, project: &str) -> Result<Book, String> {
    let path = private_path(global, project)?;
    load_at(&path, project)
}

fn change(
    global: &Path,
    project: &str,
    expected: Option<u64>,
    update: impl FnOnce(&mut Book) -> Result<(), String>,
) -> Result<Book, String> {
    let path = private_path(global, project)?;
    let _guard = SPACE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut book = load_at(&path, project)?;
    if expected.is_some_and(|n| n != book.revision) {
        return Err(stale());
    }
    update(&mut book)?;
    book.check(project)?;
    book.revision = book.revision.checked_add(1).ok_or_else(problem)?;
    let body = toml::to_string_pretty(&book).map_err(|_| problem())?;
    std::fs::create_dir_all(path.parent().ok_or_else(problem)?).map_err(|e| e.to_string())?;
    crate::storage::write_private_record(&path, &body)?;
    Ok(book)
}

pub(crate) fn worker_group(project: &str, id: &str) -> Result<Space, String> {
    let global = crate::app_paths::global_dir()?;
    load(&global, project)?
        .active(id)
        .cloned()
        .ok_or_else(stale)
}

/// Only an already authorized project can reach this function. Share the
/// display name and stable ID, never prompts, credentials, file paths or notes.
pub(crate) fn worker_groups(project: &str) -> Vec<serde_json::Value> {
    let Ok(global) = crate::app_paths::global_dir() else {
        return Vec::new();
    };
    let Ok(book) = load(&global, project) else {
        return Vec::new();
    };
    book.spaces
        .iter()
        .filter(|s| !s.archived)
        .map(|s| serde_json::json!({ "spaceId": s.id, "name": s.name }))
        .collect()
}

pub(crate) fn create_worker(
    storage: &crate::storage::StorageService,
    task: &crate::chief::types::Task,
    label: String,
    origin: &str,
    lineage: Option<crate::models::SessionLineage>,
    cwd: Option<&str>,
) -> Result<Session, String> {
    let Some(space_id) = task.space_id.as_deref() else {
        return storage.create_session_with_lineage_at(
            &task.project_id,
            task.agent_id.clone(),
            label,
            Some(origin),
            lineage,
            cwd,
        );
    };
    let global = storage.global_dir();
    let mut assigned = None;
    let created = storage.create_prepared_session(
        &task.project_id,
        task.agent_id.clone(),
        label,
        Some(origin),
        lineage,
        cwd,
        |row| {
            // Recheck existence here because a queued worker can outlive a group.
            change(global, &task.project_id, None, |book| {
                book.assign(&row.id, Some(space_id))
            })?;
            assigned = Some(row.id.clone());
            Ok(())
        },
    );
    if created.is_err() {
        if let Some(sid) = assigned {
            let _ = change(global, &task.project_id, None, |b| b.assign(&sid, None));
        }
    }
    created
}

#[cfg(test)]
mod tests;
