mod atomic;
pub(crate) mod removal;
pub(crate) mod shelf;
pub(crate) mod live_shelf;
use atomic::{read_json_with_recovery, WRITE_ATOMIC_LOCK};
pub(crate) use atomic::{read_private_record, write_atomic, write_new, write_private_atomic, write_private_record};

use crate::models::{Project, Session, SessionLineage, SessionPresentation};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::fs::OpenOptions;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Marker proving the one-time project shelf migration already ran.
const PROJECT_SHELF_MARKER: &str = "project-shelf-v1.marker";
const SHELF_LOADED: &str = "loaded";
const SHELF_LIBRARY: &str = "library";
const SHELF_RECENT_DAYS: u128 = 14;
const MILLIS_PER_DAY: u128 = 24 * 60 * 60 * 1000;

/// 窗口化转录读取结果（跨 IPC 给前端，camelCase）。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub events: Vec<serde_json::Value>,
    /// 文件里的总事件行数（含未加载的头部）。
    pub total_lines: usize,
    /// 本次返回的首行行号（0 基）。> 0 表示头部还有未加载的历史。
    pub first_line: usize,
    /// 末行携带的投递游标（见 [`TranscriptCursor`]），且只在其所属的
    /// 应用运行就是本次运行时给出——否则 `seq` 空间对不上，读出来只会
    /// 把新事件全判成重复。只有读到文件末尾的加载（`load_transcript`）
    /// 才填；向上翻页的窗口恒为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_seq: Option<u64>,
}

/// 写在每次转录写入末行上的投递游标：写入方已经把这个对话的事件流
/// 处理到哪一条（`acp-event` 的 `seq`），以及那个 `seq` 属于哪一次应用
/// 运行（[`crate::acp::run_id`]，`seq` 每次启动从 1 重数）。
///
/// 它和转录数据是**同一次写入**落盘的：游标若另写一份，进程死在两次写
///之间就会出现「转录比游标新」——重载后把漏掉的当成已处理，静默丢；
/// 或者「游标比转录新」——重放已落盘的片段，正文重复。放在末行上，两者
/// 要么一起在，要么一起不在。
///
/// 读取方（`applied_cursor_of`）只认末行；`parseTranscriptEvents` 变回
/// SessionEvent 时会丢掉这两个字段，所以内存里的事件不会带着旧游标
/// 再被写回去。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TranscriptCursor<'a> {
    pub seq: u64,
    pub run: &'a str,
}

const APPLIED_SEQ_KEY: &str = "appliedSeq";
const APPLIED_RUN_KEY: &str = "appliedRun";

/// 末行若带本次运行的游标就返回它。`events` 必须是读到文件末尾的那批行。
pub fn applied_cursor_of(events: &[serde_json::Value]) -> Option<u64> {
    let last = events.last()?.as_object()?;
    if last.get(APPLIED_RUN_KEY).and_then(serde_json::Value::as_str) != Some(crate::acp::run_id()) {
        return None;
    }
    // A locally staged prompt can precede the first ACP event. Only a
    // stamped prompt can start at zero. Never infer it for legacy rows.
    last.get(APPLIED_SEQ_KEY)
        .and_then(serde_json::Value::as_u64)
        .filter(|seq| *seq > 0 || last.get("type").and_then(serde_json::Value::as_str) == Some("user_message"))
}

/// 把一批事件序列化成 JSONL；给了游标就把它盖在末行上。
fn serialize_transcript_rows(
    events: &[serde_json::Value],
    cursor: Option<TranscriptCursor<'_>>,
) -> Result<String, String> {
    let last = events.len().saturating_sub(1);
    let mut body = String::new();
    for (index, event) in events.iter().enumerate() {
        let line = if index == last {
            if let (Some(cursor), Some(object)) = (cursor, event.as_object()) {
                let mut stamped = object.clone();
                stamped.insert(APPLIED_SEQ_KEY.into(), serde_json::json!(cursor.seq));
                stamped.insert(APPLIED_RUN_KEY.into(), serde_json::json!(cursor.run));
                serde_json::to_string(&serde_json::Value::Object(stamped))
            } else {
                serde_json::to_string(event)
            }
        } else {
            serde_json::to_string(event)
        }
        .map_err(|error| format!("Serialize transcript event failed: {error}"))?;
        body.push_str(&line);
        body.push('\n');
    }
    Ok(body)
}

/// 冷载入时的状态裁决（纯函数，供 [`StorageService::settle_stale_running`]）：
/// 存成 `running`、进程活着、却没有 `session/prompt` 在等响应——回合是在
/// 没有页面听的时候结束的。`None` = 不动。
///
/// - 进程已死归 `list_sessions_healed` 管（→ `exited`），这里不抢。
/// - 只有 `running` 才裁：`starting` 可能真在握手中；`waiting` 本就对。
/// - 「在途」拿不到（进程表读失败）时不动：宁可留着一个错的运行中，
///   也不把一个真在跑的回合判成空闲。
pub fn settled_status(
    status: &str,
    process_alive: Option<bool>,
    prompt_in_flight: Option<bool>,
) -> Option<&'static str> {
    if status != "running" {
        return None;
    }
    match (process_alive, prompt_in_flight) {
        (Some(true), Some(false)) => Some("waiting"),
        _ => None,
    }
}

fn claims_live(row: &Session) -> bool {
    matches!(row.status.as_str(), "starting" | "running" | "waiting")
}

fn recover_dead_session(row: &mut Session) {
    row.recovered_running = (row.status == "running").then_some(true);
    row.status = "exited".to_string();
    row.process_id = None;
    row.pty_id = None;
    if row.exited_at.is_none() {
        row.exited_at = Some(row.last_active_at.clone());
    }
}

fn top_level(row: &Session) -> bool {
    row.parent_session_id.as_deref().is_none_or(str::is_empty)
}

pub struct StorageService {
    global_dir: PathBuf,
    projects_file: PathBuf,
    /// session id → transcript JSONL path. Avoids `find_session` (full index
    /// scan) on every stream-tick write, and lets the command drop the storage
    /// lock before `fs::write`.
    transcript_paths: Mutex<HashMap<String, PathBuf>>,
    shelf_reads: shelf::ShelfReads,
}

impl StorageService {
    pub fn new() -> Result<Self, String> {
        Self::from_global_dir(crate::app_paths::global_dir()?)
    }

    fn from_global_dir(global_dir: PathBuf) -> Result<Self, String> {
        let projects_file = global_dir.join("projects.json");
        fs::create_dir_all(&global_dir)
            .map_err(|error| format!("Create storage directory failed: {error}"))?;
        let service = Self {
            global_dir,
            projects_file,
            transcript_paths: Mutex::new(HashMap::new()),
            shelf_reads: shelf::ShelfReads::default(),
        };
        // Older builds incorrectly persisted Chat as a normal project. Move
        // those rows to the global chat store before the project index is read.
        service.migrate_legacy_chat_project()?;
        // One-time upgrade: split existing projects into loaded/library.
        service.migrate_project_shelves()?;
        Ok(service)
    }

    pub fn list_projects(&self) -> Result<Vec<Project>, String> {
        let projects: Vec<Project> = read_json_with_recovery(&self.projects_file, "projects")?;
        if projects.is_empty() && !self.projects_file.try_exists().map_err(|e| e.to_string())? {
            self.write_projects(&[])?;
        }
        // `project-chat` was used by an interrupted implementation. Keep the
        // index clean even if it was written while the app was already running.
        Ok(projects
            .into_iter()
            .filter(|project| project.id != crate::app_paths::CHAT_PROJECT_ID)
            // Rows written before verbatim paths were dropped keep working: the
            // plain spelling is the same directory, and the next write to the
            // index persists it. Leaving them verbatim would also break the
            // duplicate check in `add_project`, which compares the canonicalized
            // pick against the stored root.
            .map(|mut project| {
                project.root_path = crate::app_paths::plain_path(&project.root_path);
                project
            })
            .collect())
    }

    pub fn add_project(&self, raw_path: String) -> Result<Project, String> {
        let path = fs::canonicalize(Path::new(raw_path.trim()))
            .map_err(|error| format!("Project path is not accessible: {error}"))?;
        if !path.is_dir() {
            return Err("Project path must be a directory".to_string());
        }

        let path_string = crate::app_paths::plain_path(&path.to_string_lossy());
        let mut projects = self.list_projects()?;
        // Don't publish an unusable project when writing its local layout fails.
        self.ensure_project_dirs(&path)?;
        if let Some(existing) = projects
            .iter_mut()
            .find(|project| {
                project.root_path == path_string
                    || (cfg!(windows) && project.root_path.to_lowercase() == path_string.to_lowercase())
            })
        {
            existing.last_opened_at = now_string();
            existing.shelf = Some(SHELF_LOADED.to_string());
            let result = existing.clone();
            self.write_projects(&projects)?;
            return Ok(result);
        }

        let project = Project {
            id: project_id(&path_string),
            name: path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("Project")
                .to_string(),
            root_path: path_string,
            created_at: now_string(),
            last_opened_at: now_string(),
            shelf: Some(SHELF_LOADED.to_string()),
        };
        projects.push(project.clone());
        self.write_projects(&projects)?;
        Ok(project)
    }

    /// Create a Chat session in the global Chat store.
    ///
    /// Chat is a logical session group only. It must not create a `.marionette`
    /// directory in the user's working folder and must not appear in
    /// `projects.json`.
    pub fn create_chat_session(
        &self,
        agent_id: String,
        label: String,
        cwd: &str,
        origin: Option<&str>,
    ) -> Result<Session, String> {
        self.create_chat_session_with_lineage(agent_id, label, cwd, origin, None)
    }

    pub fn create_chat_session_with_lineage(
        &self,
        agent_id: String,
        label: String,
        cwd: &str,
        origin: Option<&str>,
        lineage: Option<SessionLineage>,
    ) -> Result<Session, String> {
        let cwd_path = fs::canonicalize(Path::new(cwd.trim()))
            .map_err(|error| format!("Chat folder is not accessible: {error}"))?;
        if !cwd_path.is_dir() {
            return Err("Chat folder must be a directory".to_string());
        }

        self.ensure_chat_dirs()?;
        let mut sessions = self.read_chat_sessions_all()?;
        let id = next_session_id(&sessions);
        let now = now_string();
        let session = Session {
            space_id: None,
            id: id.clone(),
            project_id: crate::app_paths::CHAT_PROJECT_ID.to_string(),
            agent_id,
            label: if label.trim().is_empty() {
                "New session".to_string()
            } else {
                label
            },
            label_source: Some("default".to_string()),
            cwd: crate::app_paths::plain_path(&cwd_path.to_string_lossy()),
            status: "exited".to_string(),
            process_id: None,
            pty_id: None,
            started_at: String::new(),
            last_active_at: now,
            exited_at: None,
            exit_code: None,
            raw_log_path: self
                .chat_session_log_path(&id)
                .to_string_lossy()
                .to_string(),
            transcript_path: self
                .chat_dir()
                .join("transcripts")
                .join(format!("{id}.jsonl"))
                .to_string_lossy()
                .to_string(),
            handoff_path: self
                .chat_dir()
                .join("handoff")
                .join(format!("{id}.md"))
                .to_string_lossy()
                .to_string(),
            view_mode: "clean".to_string(),
            preferred_model: None,
            preferred_mode: None,
            preferred_effort: None,
            preferred_effort_id: None,
            preferred_speed: None,
            preferred_always_approve: None,
            parent_session_id: None,
            lineage,
            origin: Some(origin.unwrap_or("user").to_string()),
            native_session_ids: Vec::new(),
            pinned_at: None,
            presentation: None,
            muted: None,
            recovered_running: None,
        };
        sessions.insert(0, session.clone());
        self.write_chat_sessions(&sessions)?;
        self.remember_transcript_path(&session);
        Ok(session)
    }

    /// List top-level Chat sessions from the global Chat store.
    pub fn list_chat_sessions(&self) -> Result<Vec<Session>, String> {
        Ok(self
            .read_chat_sessions_all()?
            .into_iter()
            .filter(|s| {
                s.parent_session_id
                    .as_ref()
                    .map(|p| p.is_empty())
                    .unwrap_or(true)
            })
            .collect())
    }

    /// Check if a directory contains a real project data directory.
    pub fn has_marionette_dir(path: &str) -> bool {
        fs::canonicalize(Path::new(path))
            .map(|dir| dir.join(crate::app_paths::DIR_NAME).is_dir())
            .unwrap_or(false)
    }

    /// Remove a project from the global list only — never deletes workspace files.
    pub fn delete_project(&self, project_id: &str) -> Result<(), String> {
        let mut projects = self.list_projects()?;
        let before = projects.len();
        projects.retain(|project| project.id != project_id);
        if projects.len() == before {
            return Err(format!("Unknown project: {project_id}"));
        }
        self.write_projects(&projects)
    }

    /// Persist a new project list order. Unknown ids are ignored; any projects
    /// missing from `ordered_ids` are appended in their previous relative order.
    pub fn reorder_projects(&self, ordered_ids: &[String]) -> Result<Vec<Project>, String> {
        let existing = self.list_projects()?;
        if existing.is_empty() {
            return Ok(existing);
        }
        let mut by_id: std::collections::HashMap<String, Project> =
            existing.into_iter().map(|p| (p.id.clone(), p)).collect();
        let mut next = Vec::with_capacity(by_id.len());
        for id in ordered_ids {
            if let Some(project) = by_id.remove(id) {
                next.push(project);
            }
        }
        // Keep leftovers (e.g. concurrent add) after the explicit order.
        let mut rest: Vec<Project> = by_id.into_values().collect();
        rest.sort_by(|a, b| a.name.cmp(&b.name));
        next.extend(rest);
        self.write_projects(&next)?;
        Ok(next)
    }

    /// Move a project between the left shelf and the project library.
    /// Only `projects.json` is touched; deleting nothing and moving no files.
    pub fn set_project_shelf(&self, project_id: &str, shelf: &str) -> Result<Project, String> {
        if shelf != SHELF_LOADED && shelf != SHELF_LIBRARY {
            return Err(format!("Unknown project shelf: {shelf}"));
        }
        let mut projects = self.list_projects()?;
        let mut updated = None;
        for project in projects.iter_mut() {
            if project.id == project_id {
                project.shelf = Some(shelf.to_string());
                updated = Some(project.clone());
                break;
            }
        }
        let project = updated.ok_or_else(|| format!("Unknown project: {project_id}"))?;
        self.write_projects(&projects)?;
        Ok(project)
    }

    /// One-time upgrade: projects active within the last 14 days go on the
    /// shelf, the rest into the library; never leave the shelf empty. A marker
    /// in the global dir makes this run once per install.
    fn migrate_project_shelves(&self) -> Result<(), String> {
        let marker = self.global_dir.join(PROJECT_SHELF_MARKER);
        if marker.exists() {
            return Ok(());
        }
        let mut projects = match self.list_projects() {
            Ok(projects) => projects,
            Err(error) => {
                crate::debug_log::append(
                    "storage",
                    "warn",
                    "",
                    "project shelf migration skipped: projects index unreadable",
                    Some(&error),
                );
                return Ok(());
            }
        };
        if projects.is_empty() {
            return self.write_shelf_marker(&marker);
        }

        let now = now_string().parse::<u128>().unwrap_or_default();
        let cutoff = now.saturating_sub(SHELF_RECENT_DAYS * MILLIS_PER_DAY);
        let mut loaded_any = false;
        let mut most_recent: Option<(usize, u128)> = None;

        for (index, project) in projects.iter_mut().enumerate() {
            let activity = project_last_activity(project);
            project.shelf = Some(if activity > 0 && activity >= cutoff {
                loaded_any = true;
                SHELF_LOADED.to_string()
            } else {
                SHELF_LIBRARY.to_string()
            });
            let recency = activity.max(
                project
                    .last_opened_at
                    .parse::<u128>()
                    .unwrap_or_default(),
            );
            if most_recent
                .map(|(_, best)| recency > best)
                .unwrap_or(true)
            {
                most_recent = Some((index, recency));
            }
        }

        if !loaded_any {
            if let Some((index, _)) = most_recent {
                projects[index].shelf = Some(SHELF_LOADED.to_string());
            }
        }

        self.write_projects(&projects)?;
        self.write_shelf_marker(&marker)
    }

    fn write_shelf_marker(&self, marker: &Path) -> Result<(), String> {
        fs::write(marker, b"1\n")
            .map_err(|error| format!("Write project shelf marker failed: {error}"))
    }

    pub fn list_sessions(&self, project_id: &str) -> Result<Vec<Session>, String> {
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            return self.list_chat_sessions();
        }
        let project = self.project_by_id(project_id)?;
        let all = read_project_sessions(&project)?;
        // Top-level shelf: hide @-delegate children (they live under the parent card).
        Ok(all
            .into_iter()
            .filter(|s| {
                s.parent_session_id
                    .as_ref()
                    .map(|p| p.is_empty())
                    .unwrap_or(true)
            })
            .collect())
    }

    /// All sessions including delegate children (for cascade delete / child listing).
    pub fn list_sessions_all(&self, project_id: &str) -> Result<Vec<Session>, String> {
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            return self.read_chat_sessions_all();
        }
        let project = self.project_by_id(project_id)?;
        read_project_sessions(&project)
    }

    /// 所有项目 + 聊天目录里**存在**的会话 id 集合（含 @-delegate 子会话）。
    /// 僵尸绑定清扫用（model_bridge）：绑定指向已删除的会话时该行作废，
    /// engine_binding_count 因此只被活会话推高——懒启动的门与 30 分钟空闲
    /// 回收的计数都随之变准（2026-11-06）。
    pub fn known_session_ids(&self) -> Result<std::collections::HashSet<String>, String> {
        let projects: Vec<Project> = read_json_with_recovery(&self.projects_file, "projects")?;
        let mut ids = std::collections::HashSet::new();
        for project in &projects {
            let all = read_project_sessions(project)?;
            ids.extend(all.into_iter().map(|session| session.id));
        }
        ids.extend(self.read_chat_sessions_all()?.into_iter().map(|session| session.id));
        Ok(ids)
    }

    /// Cold-load repair (2026-12-06): a dialog stored as `running` whose
    /// process is alive with no prompt awaiting a response never saw its turn
    /// end — the boundary event arrived while no page was listening (page
    /// reload, renderer kill). Demote it to `waiting` and write that back, so
    /// the next page load does not restore a dialog that is "working" forever.
    ///
    /// Meant for startup only: while the app runs, `running` between
    /// "send clicked" and "prompt written" is legitimate for a few
    /// milliseconds. Returns how many rows changed.
    pub fn settle_stale_running(
        &self,
        project_id: &str,
        process_alive: impl Fn(&str) -> Option<bool>,
        prompt_in_flight: impl Fn(&str) -> Option<bool>,
    ) -> Result<usize, String> {
        let settle = |sessions: &mut Vec<Session>| -> usize {
            let mut changed = 0;
            for session in sessions.iter_mut() {
                let alive = match process_alive(&session.id) {
                    Some(alive) => alive,
                    None => continue,
                };
                if settled_status(&session.status, Some(alive), prompt_in_flight(&session.id))
                    == Some("waiting")
                {
                    session.status = "waiting".to_string();
                    changed += 1;
                }
            }
            changed
        };
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            let mut sessions = self.read_chat_sessions_all()?;
            let changed = settle(&mut sessions);
            if changed > 0 {
                self.write_chat_sessions(&sessions)?;
            }
            return Ok(changed);
        }
        let mut sessions = self.list_sessions_all(project_id)?;
        let changed = settle(&mut sessions);
        if changed > 0 {
            let project = self.project_by_id(project_id)?;
            self.write_sessions(Path::new(&project.root_path), &sessions)?;
        }
        Ok(changed)
    }

    /// Sessions with the stored live status repaired.
    ///
    /// `status` is runtime state: a stored `running` only means the previous run
    /// was closed mid-turn. Nothing is live unless this process says so, and a
    /// dialog restored as "Working" would lie to the user (and lock the composer
    /// into interrupt mode). The repair is written back so the file stops lying.
    pub fn list_sessions_healed<F>(
        &self,
        project_id: &str,
        is_live: F,
    ) -> Result<Vec<Session>, String>
    where
        F: Fn(&str) -> bool,
    {
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            let mut sessions = self.read_chat_sessions_all()?;
            let mut healed = false;
            for session in sessions.iter_mut() {
                if !claims_live(session) || is_live(&session.id) {
                    continue;
                }
                recover_dead_session(session);
                healed = true;
            }
            if healed {
                self.write_chat_sessions(&sessions)?;
            }
            return Ok(sessions
                .into_iter()
                .filter(|s| {
                    s.parent_session_id
                        .as_ref()
                        .map(|p| p.is_empty())
                        .unwrap_or(true)
                })
                .collect());
        }

        // Heal against the full file (including children), then return top-level only.
        let mut sessions = self.list_sessions_all(project_id)?;
        let mut healed = false;
        for session in sessions.iter_mut() {
            if !claims_live(session) || is_live(&session.id) {
                continue;
            }
            recover_dead_session(session);
            healed = true;
        }
        if healed {
            let project = self.project_by_id(project_id)?;
            self.write_sessions(Path::new(&project.root_path), &sessions)?;
        }
        Ok(sessions.into_iter().filter(top_level).collect())
    }

    pub fn create_session(
        &self,
        project_id: &str,
        agent_id: String,
        label: String,
    ) -> Result<Session, String> {
        self.create_session_with_origin(project_id, agent_id, label, None)
    }

    /// Chief worker 入口：`origin="chief-worker"` 让侧栏能按来源分组
    /// （关系本身放 chief 任务账本，不写 parent_session_id——顶层可见）。
    pub fn create_session_with_origin(
        &self,
        project_id: &str,
        agent_id: String,
        label: String,
        origin: Option<&str>,
    ) -> Result<Session, String> {
        self.create_session_with_lineage(project_id, agent_id, label, origin, None)
    }

    pub fn create_session_with_lineage(
        &self,
        project_id: &str,
        agent_id: String,
        label: String,
        origin: Option<&str>,
        lineage: Option<SessionLineage>,
    ) -> Result<Session, String> {
        self.create_session_with_lineage_at(project_id, agent_id, label, origin, lineage, None)
    }

    /// Create a project session whose shell/working directory differs from the
    /// project root, such as a git worktree. Transcript and project metadata
    /// still belong to the project row.
    pub fn create_session_with_lineage_at(
        &self,
        project_id: &str,
        agent_id: String,
        label: String,
        origin: Option<&str>,
        lineage: Option<SessionLineage>,
        cwd_override: Option<&str>,
    ) -> Result<Session, String> {
        self.create_prepared_session(project_id, agent_id, label, origin, lineage, cwd_override, |_| Ok(()))
    }

    /// Allocate an ID under the storage lock, apply local defaults before
    /// publishing the row, and never publish a partially configured session.
    pub(crate) fn create_prepared_session(
        &self,
        project_id: &str,
        agent_id: String,
        label: String,
        origin: Option<&str>,
        lineage: Option<SessionLineage>,
        cwd_override: Option<&str>,
        prepare: impl FnOnce(&mut Session) -> Result<(), String>,
    ) -> Result<Session, String> {
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            let cwd = match cwd_override {
                Some(cwd) => cwd.to_string(),
                None => crate::app_paths::current_dir()?,
            };
            // Chat 虚拟项目回落时同样保留 origin（agent-worker 落 Chat 库时
            // 靠它分组/角标；原先硬编码 None 会把来源标记吃掉）。
            return self.create_chat_session_with_lineage(agent_id, label, &cwd, origin, lineage);
        }
        let project = self.project_by_id(project_id)?;
        let project_path = Path::new(&project.root_path);
        self.ensure_project_dirs(project_path)?;
        let cwd = match cwd_override {
            Some(cwd) => {
                let canonical = fs::canonicalize(Path::new(cwd))
                    .map_err(|error| format!("Session cwd is not accessible: {error}"))?;
                if !canonical.is_dir() {
                    return Err("Session cwd must be a directory".to_string());
                }
                crate::app_paths::plain_path(&canonical.to_string_lossy())
            }
            None => project.root_path.clone(),
        };
        let mut sessions = self.list_sessions_all(project_id)?;
        let id = next_session_id(&sessions);
        let now = now_string();
        let raw_log_path = session_log_path(project_path, &id);
        let mut session = Session {
            space_id: None,
            id: id.clone(),
            project_id: project.id,
            agent_id,
            label: if label.trim().is_empty() {
                "New session".to_string()
            } else {
                label
            },
            label_source: Some("default".to_string()),
            cwd,
            status: "exited".to_string(),
            process_id: None,
            pty_id: None,
            started_at: String::new(),
            last_active_at: now,
            exited_at: None,
            exit_code: None,
            raw_log_path: raw_log_path.to_string_lossy().to_string(),
            transcript_path: crate::app_paths::project_dir(project_path)
                .join("transcripts")
                .join(format!("{id}.jsonl"))
                .to_string_lossy()
                .to_string(),
            handoff_path: crate::app_paths::project_dir(project_path)
                .join("handoff")
                .join(format!("{id}.md"))
                .to_string_lossy()
                .to_string(),
            // Product primary surface is Clean View (Raw is always available as toggle).
            view_mode: "clean".to_string(),
            preferred_model: None,
            preferred_mode: None,
            preferred_effort: None,
            preferred_effort_id: None,
            preferred_speed: None,
            preferred_always_approve: None,
            parent_session_id: None,
            lineage,
            origin: Some(origin.unwrap_or("user").to_string()),
            native_session_ids: Vec::new(),
            pinned_at: None,
            presentation: None,
            muted: None,
            recovered_running: None,
        };
        prepare(&mut session)?;
        // Prepend so newest dialogs appear at the top of the project shelf.
        sessions.insert(0, session.clone());
        self.write_sessions(project_path, &sessions)?;
        self.remember_transcript_path(&session);
        Ok(session)
    }

    /// Create a child session for `@` delegate (hidden from list_sessions).
    pub fn create_child_session(
        &self,
        project_id: &str,
        parent_session_id: &str,
        agent_id: String,
        label: String,
    ) -> Result<Session, String> {
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            let mut sessions = self.read_chat_sessions_all()?;
            let parent = sessions
                .iter()
                .find(|session| session.id == parent_session_id)
                .ok_or_else(|| format!("Unknown parent session: {parent_session_id}"))?;
            let id = next_session_id(&sessions);
            let now = now_string();
            let session = Session {
                space_id: None,
                id: id.clone(),
                project_id: crate::app_paths::CHAT_PROJECT_ID.to_string(),
                agent_id,
                label: if label.trim().is_empty() {
                    "Delegate".to_string()
                } else {
                    label
                },
                label_source: Some("default".to_string()),
                cwd: parent.cwd.clone(),
                status: "exited".to_string(),
                process_id: None,
                pty_id: None,
                started_at: String::new(),
                last_active_at: now,
                exited_at: None,
                exit_code: None,
                raw_log_path: self
                    .chat_session_log_path(&id)
                    .to_string_lossy()
                    .to_string(),
                transcript_path: self
                    .chat_dir()
                    .join("transcripts")
                    .join(format!("{id}.jsonl"))
                    .to_string_lossy()
                    .to_string(),
                handoff_path: self
                    .chat_dir()
                    .join("handoff")
                    .join(format!("{id}.md"))
                    .to_string_lossy()
                    .to_string(),
                view_mode: "clean".to_string(),
                preferred_model: None,
                preferred_mode: None,
                preferred_effort: None,
                preferred_effort_id: None,
                preferred_speed: None,
                preferred_always_approve: None,
                parent_session_id: Some(parent_session_id.to_string()),
                lineage: None,
                origin: Some("delegate".to_string()),
                native_session_ids: Vec::new(),
                pinned_at: None,
                presentation: None,
                muted: None,
                recovered_running: None,
            };
            sessions.insert(0, session.clone());
            self.write_chat_sessions(&sessions)?;
            self.remember_transcript_path(&session);
            return Ok(session);
        }
        let project = self.project_by_id(project_id)?;
        let project_path = Path::new(&project.root_path);
        self.ensure_project_dirs(project_path)?;
        // Parent must exist (as top-level or anywhere).
        let all = self.list_sessions_all(project_id)?;
        if !all.iter().any(|s| s.id == parent_session_id) {
            return Err(format!("Unknown parent session: {parent_session_id}"));
        }
        let id = next_session_id(&all);
        let now = now_string();
        let raw_log_path = session_log_path(project_path, &id);
        let session = Session {
            space_id: None,
            id: id.clone(),
            project_id: project.id,
            agent_id,
            label: if label.trim().is_empty() {
                "Delegate".to_string()
            } else {
                label
            },
            label_source: Some("default".to_string()),
            cwd: project.root_path.clone(),
            status: "exited".to_string(),
            process_id: None,
            pty_id: None,
            started_at: String::new(),
            last_active_at: now,
            exited_at: None,
            exit_code: None,
            raw_log_path: raw_log_path.to_string_lossy().to_string(),
            transcript_path: crate::app_paths::project_dir(project_path)
                .join("transcripts")
                .join(format!("{id}.jsonl"))
                .to_string_lossy()
                .to_string(),
            handoff_path: crate::app_paths::project_dir(project_path)
                .join("handoff")
                .join(format!("{id}.md"))
                .to_string_lossy()
                .to_string(),
            view_mode: "clean".to_string(),
            preferred_model: None,
            preferred_mode: None,
            preferred_effort: None,
            preferred_effort_id: None,
            preferred_speed: None,
            preferred_always_approve: None,
            parent_session_id: Some(parent_session_id.to_string()),
            lineage: None,
            origin: Some("delegate".to_string()),
            native_session_ids: Vec::new(),
            pinned_at: None,
            presentation: None,
            muted: None,
            recovered_running: None,
        };
        let mut sessions = all;
        sessions.insert(0, session.clone());
        self.write_sessions(project_path, &sessions)?;
        self.remember_transcript_path(&session);
        Ok(session)
    }

    pub fn list_child_sessions(&self, parent_session_id: &str) -> Result<Vec<Session>, String> {
        // Scan Chat and all projects — parent id is unique.
        let mut children = Vec::new();
        for session in self.read_chat_sessions_all()? {
            if session.parent_session_id.as_deref() == Some(parent_session_id) {
                children.push(session);
            }
        }
        for project in self.list_projects()? {
            if !Path::new(&project.root_path).is_dir() {
                continue;
            }
            for session in read_project_sessions(&project)? {
                if session.parent_session_id.as_deref() == Some(parent_session_id) {
                    children.push(session);
                }
            }
        }
        Ok(children)
    }

    pub fn delete_session(&self, project_id: &str, session_id: &str) -> Result<(), String> {
        self.delete_session_rows(project_id, session_id).map(|_| ())
    }

    /// Commit the new index before dropping the transcript, cache or links.
    /// Legacy delegates in this store belong to their parent. Independent
    /// worker conversations retain their own lifecycle.
    pub fn delete_session_rows(&self, project_id: &str, session_id: &str) -> Result<Vec<String>, String> {
        let sessions = self.list_sessions_all(project_id)?;
        if !sessions.iter().any(|row| row.id == session_id) {
            return Ok(Vec::new());
        }
        let (removed, kept): (Vec<_>, Vec<_>) = sessions.into_iter().partition(|row| {
            row.id == session_id || row.parent_session_id.as_deref() == Some(session_id)
        });
        let chat = project_id == crate::app_paths::CHAT_PROJECT_ID;
        let root = if chat {
            self.write_chat_sessions(&kept)?;
            self.chat_dir()
        } else {
            let project = self.project_by_id(project_id)?;
            let dir = Path::new(&project.root_path);
            self.write_sessions(dir, &kept)?;
            crate::app_paths::project_dir(dir)
        };
        if let Ok(mut map) = self.transcript_paths.lock() {
            for row in &removed {
                map.remove(&row.id);
            }
        }
        // Imported project metadata can contain absolute paths from a different
        // machine. Only unlink files owned by this ID under the current store.
        for row in &removed {
            let id = safe_session_id(&row.id);
            let unlink = |recorded: &str, sub: &str, suffix: &str| {
                let expected = root.join(sub).join(format!("{id}{suffix}"));
                if !id.is_empty() && expected == Path::new(recorded) {
                    let _ = fs::remove_file(expected);
                }
            };
            unlink(&row.transcript_path, "transcripts", ".jsonl");
            if chat {
                unlink(&row.raw_log_path, "sessions", ".raw.log");
                unlink(&row.handoff_path, "handoff", ".md");
            }
        }
        Ok(removed.into_iter().map(|row| row.id).collect())
    }

    /// Insert or refresh a conversation scanned from an agent CLI store.
    ///
    /// Live Marionette dialogs are never overwritten. A row the user already
    /// continued here (last_active newer than the CLI copy) keeps its transcript.
    pub fn import_cli_session(
        &self,
        project_id: &str,
        session_id: &str,
        agent_id: &str,
        label: &str,
        started_at: Option<&str>,
        last_active_at: Option<&str>,
        native_id: Option<&str>,
        events: Vec<serde_json::Value>,
    ) -> Result<(&'static str, Session), String> {
        let project = self.project_by_id(project_id)?;
        let project_path = Path::new(&project.root_path);
        self.ensure_project_dirs(project_path)?;
        if !session_id.starts_with("ext-") || safe_session_id(session_id) != session_id {
            return Err("Invalid imported session id".to_string());
        }
        let transcript = crate::app_paths::project_dir(project_path)
            .join("transcripts")
            .join(format!("{session_id}.jsonl"));
        let cli_active = last_active_at
            .filter(|s| !s.trim().is_empty())
            .or(started_at.filter(|s| !s.trim().is_empty()))
            .unwrap_or("");
        let existing = self
            .list_sessions_all(project_id)?
            .into_iter()
            .find(|s| s.id == session_id);

        if let Some(mut session) = existing {
            if session.agent_id != agent_id || session.origin.as_deref() != Some("import")
                || Path::new(&crate::app_paths::plain_path(&session.transcript_path)) != transcript
            {
                return Ok(("preserved", session));
            }
            let live = matches!(session.status.as_str(), "starting" | "running" | "waiting");
            let ours_newer = crate::parsers::util::recency_ms(&session.last_active_at)
                >= crate::parsers::util::recency_ms(cli_active)
                && crate::parsers::util::recency_ms(&session.last_active_at) > 0;
            if live || ours_newer || events.is_empty() {
                return Ok(("skipped", session));
            }
            if !atomic::import_transcript(&transcript, &events)? {
                return Ok(("preserved", session));
            }
            if let Some(native) = native_id {
                self.merge_native_id(&mut session, native);
            }
            let keep_label = matches!(
                session.label_source.as_deref(),
                Some("user") | Some("manual")
            );
            if !keep_label && !label.trim().is_empty() {
                session.label = label.to_string();
                session.label_source = Some("agent".to_string());
            }
            if !cli_active.is_empty() {
                session.last_active_at = cli_active.to_string();
            }
            if let Some(started) = started_at.filter(|s| !s.is_empty()) {
                if session.started_at.is_empty() {
                    session.started_at = started.to_string();
                }
            }
            session.status = "exited".to_string();
            // Only advance freshness after the transcript is safely on disk.
            // A failed index save can be retried with the same history.
            self.save_session(&session)?;
            return Ok(("updated", session));
        }

        if events.is_empty() || !atomic::import_transcript(&transcript, &events)? {
            return Err("Cannot publish an empty or conflicting imported transcript".to_string());
        }
        let id = session_id.to_string();
        let raw_log_path = session_log_path(project_path, &id);
        let session = Session {
            space_id: None,
            id: id.clone(),
            project_id: project.id,
            agent_id: agent_id.to_string(),
            label: if label.trim().is_empty() {
                "Imported session".to_string()
            } else {
                label.to_string()
            },
            label_source: Some("agent".to_string()),
            cwd: project.root_path.clone(),
            status: "exited".to_string(),
            process_id: None,
            pty_id: None,
            started_at: started_at.unwrap_or("").to_string(),
            last_active_at: if cli_active.is_empty() {
                now_string()
            } else {
                cli_active.to_string()
            },
            exited_at: None,
            exit_code: None,
            raw_log_path: raw_log_path.to_string_lossy().to_string(),
            transcript_path: crate::app_paths::project_dir(project_path)
                .join("transcripts")
                .join(format!("{id}.jsonl"))
                .to_string_lossy()
                .to_string(),
            handoff_path: crate::app_paths::project_dir(project_path)
                .join("handoff")
                .join(format!("{id}.md"))
                .to_string_lossy()
                .to_string(),
            view_mode: "clean".to_string(),
            preferred_model: None,
            preferred_mode: None,
            preferred_effort: None,
            preferred_effort_id: None,
            preferred_speed: None,
            preferred_always_approve: None,
            parent_session_id: None,
            lineage: None,
            origin: Some("import".to_string()),
            native_session_ids: native_id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(|id| vec![id.to_string()])
                .unwrap_or_default(),
            pinned_at: None,
            presentation: None,
            muted: None,
            recovered_running: None,
        };
        self.save_session(&session)?;
        Ok(("added", session))
    }

    fn merge_native_id(&self, session: &mut Session, native_id: &str) {
        let native_id = native_id.trim();
        if native_id.is_empty() {
            return;
        }
        if session.native_session_ids.iter().any(|id| id == native_id) {
            return;
        }
        session.native_session_ids.push(native_id.to_string());
        const CAP: usize = 24;
        if session.native_session_ids.len() > CAP {
            let extra = session.native_session_ids.len() - CAP;
            session.native_session_ids.drain(..extra);
        }
    }

    /// Record an ACP `sessionId` on this dialog without touching recency.
    pub fn remember_native_session_id(
        &self,
        session_id: &str,
        native_id: &str,
    ) -> Result<(), String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Ok(());
        };
        let before = session.native_session_ids.len();
        self.merge_native_id(&mut session, native_id);
        if session.native_session_ids.len() == before {
            return Ok(());
        }
        self.save_session(&session)
    }

    pub fn save_session(&self, session: &Session) -> Result<(), String> {
        self.remember_transcript_path(session);
        if session.project_id == crate::app_paths::CHAT_PROJECT_ID {
            let mut sessions = self.read_chat_sessions_all()?;
            if let Some(existing) = sessions.iter_mut().find(|current| current.id == session.id) {
                *existing = session.clone();
            } else {
                sessions.push(session.clone());
            }
            return self.write_chat_sessions(&sessions);
        }
        let project = self.project_by_id(&session.project_id)?;
        let project_path = Path::new(&project.root_path);
        self.ensure_project_dirs(project_path)?;
        let mut sessions = self.list_sessions_all(&session.project_id)?;
        if let Some(existing) = sessions.iter_mut().find(|current| current.id == session.id) {
            *existing = session.clone();
        } else {
            sessions.push(session.clone());
        }
        self.write_sessions(project_path, &sessions)
    }

    pub fn set_session_lineage(
        &self,
        session_id: &str,
        lineage: SessionLineage,
    ) -> Result<bool, String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Ok(false);
        };
        if session.lineage.as_ref() == Some(&lineage) {
            return Ok(false);
        }
        session.lineage = Some(lineage);
        self.save_session(&session)?;
        Ok(true)
    }

    pub fn find_session(&self, session_id: &str) -> Result<Option<Session>, String> {
        // One inaccessible index must not take down unrelated conversations.
        // Keep the first error for a miss, so callers cannot treat an
        // incomplete search as proof that a session has been deleted.
        let mut unreadable = None;
        let mut find = |result: Result<Vec<Session>, String>| match result {
            Ok(rows) => rows.into_iter().find(|session| session.id == session_id),
            Err(error) => {
                unreadable.get_or_insert(error);
                None
            }
        };
        if let Some(session) = find(self.read_chat_sessions_all()) {
            return Ok(Some(session));
        }
        for project in self.list_projects()? {
            if let Some(session) = find(read_project_sessions(&project)) {
                // The index is project content. It cannot nominate another
                // project's private group, memory or worker settings.
                if session.project_id != project.id {
                    return Err(crate::ts!(
                        "对话所属项目与索引不一致，已停止读取本地配置。",
                        "The conversation belongs to a different project. Private settings were not loaded."
                    ));
                }
                return Ok(Some(session));
            }
        }
        match unreadable {
            Some(error) => Err(error),
            None => Ok(None),
        }
    }

    pub fn update_session_status(&self, session_id: &str, status: &str) -> Result<(), String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Ok(());
        };
        session.status = status.to_string();
        session.last_active_at = now_string();
        if status == "running" {
            session.recovered_running = None;
            session.started_at = session.last_active_at.clone();
            session.exited_at = None;
        } else if status == "exited" || status == "error" {
            session.exited_at = Some(session.last_active_at.clone());
        }
        self.save_session(&session)
    }

    /// Persist which agent owns this dialog. Session.agent_id is the single source of truth.
    pub fn update_session_agent(&self, session_id: &str, agent_id: &str) -> Result<(), String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Err(format!("Session not found: {session_id}"));
        };
        session.agent_id = agent_id.to_string();
        session.last_active_at = now_string();
        // Transport is torn down on agent switch — mark idle until next warm.
        session.status = "exited".to_string();
        session.exited_at = Some(session.last_active_at.clone());
        session.process_id = None;
        session.pty_id = None;
        // Model/mode/effort are agent-specific — wipe so we don't apply Claude effort to OpenCode.
        session.preferred_model = None;
        session.preferred_mode = None;
        session.preferred_effort = None;
        session.preferred_effort_id = None;
        session.preferred_always_approve = None;
        self.save_session(&session)
    }

    /// Persist Composer model / mode / effort / always-approve for this dialog (SSOT on disk).
    pub fn update_session_prefs(
        &self,
        session_id: &str,
        preferred_model: Option<String>,
        preferred_mode: Option<String>,
        preferred_effort: Option<f64>,
        preferred_effort_id: Option<String>,
        preferred_speed: Option<String>,
        preferred_always_approve: Option<bool>,
    ) -> Result<(), String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Err(format!("Session not found: {session_id}"));
        };
        session.preferred_model = preferred_model
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        session.preferred_mode = preferred_mode
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        session.preferred_effort = preferred_effort.filter(|v| v.is_finite());
        session.preferred_effort_id = preferred_effort_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        session.preferred_speed = preferred_speed
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        session.preferred_always_approve = preferred_always_approve;
        session.last_active_at = now_string();
        self.save_session(&session)
    }

    pub fn update_session_label(
        &self,
        session_id: &str,
        label: &str,
        label_source: Option<&str>,
    ) -> Result<(), String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Err(format!("Session not found: {session_id}"));
        };
        let trimmed = label.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        // Keep labels short for the left shelf.
        let next = if trimmed.chars().count() > 48 {
            let short: String = trimmed.chars().take(46).collect();
            format!("{short}…")
        } else {
            trimmed.to_string()
        };
        session.label = next;
        let source = match label_source {
            Some("default") | Some("user") | Some("agent") | Some("manual") => {
                label_source.unwrap_or("manual")
            }
            _ => "manual",
        };
        session.label_source = Some(source.to_string());
        session.last_active_at = now_string();
        self.save_session(&session)
    }

    /// Pin / unpin a dialog in the left shelf, returning the saved row.
    ///
    /// Deliberately does not touch `last_active_at`: pinning is not activity, and
    /// bumping it would move the row inside the unpinned recency list the moment
    /// you unpin it.
    pub fn set_session_pinned(&self, session_id: &str, pinned: bool) -> Result<Session, String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Err(format!("Session not found: {session_id}"));
        };
        session.pinned_at = if pinned { Some(now_string()) } else { None };
        self.save_session(&session)?;
        Ok(session)
    }

    /// Persist a presentation-only shelf state (P1-11).
    ///
    /// Deliberately separate from `update_session_status`: settling, snoozing
    /// or archiving a dialog must never stop, park or otherwise touch the
    /// agent process. `status`, `process_id`, `exited_at` and `last_active_at`
    /// are left exactly as they were; presentation is not activity.
    ///
    /// Allowed states: `settled`, `snoozed` (requires a wake time),
    /// `archived`, and `working` (clears the override). Unknown states fail
    /// closed so a typo cannot silently hide a conversation.
    pub fn set_session_presentation(
        &self,
        session_id: &str,
        state: &str,
        snoozed_until: Option<&str>,
    ) -> Result<Session, String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Err(format!("Session not found: {session_id}"));
        };
        let state = state.trim().to_ascii_lowercase();
        let presentation = match state.as_str() {
            "working" => None,
            "settled" | "archived" => Some(SessionPresentation {
                state: state.clone(),
                updated_at: now_string(),
                snoozed_until: None,
            }),
            "snoozed" => {
                let until = snoozed_until
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| "Snoozed sessions need a wake time".to_string())?;
                Some(SessionPresentation {
                    state: state.clone(),
                    updated_at: now_string(),
                    snoozed_until: Some(until.to_string()),
                })
            }
            _ => return Err(format!("Unknown presentation state: {state}")),
        };
        session.presentation = presentation;
        self.save_session(&session)?;
        Ok(session)
    }

    /// Mute / unmute a dialog (2026-12-21). Like pinning, not activity:
    /// `last_active_at` is left alone so the row does not move in the list.
    pub fn set_session_muted(&self, session_id: &str, muted: bool) -> Result<Session, String> {
        let Some(mut session) = self.find_session(session_id)? else {
            return Err(format!("Session not found: {session_id}"));
        };
        session.muted = if muted { Some(true) } else { None };
        self.save_session(&session)?;
        Ok(session)
    }

    /// Clear a presentation override (back to runtime `working` / settled-by-policy).
    pub fn clear_session_presentation(&self, session_id: &str) -> Result<Session, String> {
        self.set_session_presentation(session_id, "working", None)
    }

    fn remember_transcript_path(&self, session: &Session) {
        if session.transcript_path.is_empty() {
            return;
        }
        if let Ok(mut map) = self.transcript_paths.lock() {
            map.insert(session.id.clone(), PathBuf::from(&session.transcript_path));
        }
    }

    /// Resolve the JSONL path without rewriting the file. Cache hit is a
    /// HashMap lookup; miss scans indexes once and remembers.
    pub fn transcript_path_for(&self, session_id: &str) -> Result<PathBuf, String> {
        if let Ok(map) = self.transcript_paths.lock() {
            if let Some(path) = map.get(session_id) {
                return Ok(path.clone());
            }
        }
        let session = self
            .find_session(session_id)?
            .ok_or_else(|| format!("Session not found: {session_id}"))?;
        self.remember_transcript_path(&session);
        Ok(PathBuf::from(session.transcript_path))
    }

    /// Disk write only — callers should drop the storage lock first.
    /// P0-2: canonical transcript JSONL. Its only caller path is the Tauri
    /// `write_transcript` / `append_transcript_events` commands, driven by the
    /// frontend `useSessionRails.persistSessionNow`. Rust never normalizes ACP
    /// events into this shape; the tee remains the raw ledger.
    ///
    /// `cursor` (when given) is stamped on the last row in the same write — see
    /// [`TranscriptCursor`].
    pub fn write_transcript_file(
        path: &Path,
        events: &[serde_json::Value],
        cursor: Option<TranscriptCursor<'_>>,
    ) -> Result<(), String> {
        let body = serialize_transcript_rows(events, cursor)?;
        let result =
            atomic::write_in_place(path, &body).map_err(|error| format!("Write transcript failed: {error}"));
        if result.is_ok() {
            // P0-1 stage 4: transcript hop actually received a batch.
            crate::subagent_observe::log_transcript_write(path, "rewrite", events);
        }
        result
    }

    /// 追加写（流式落盘的快路径）：只把新增事件续到文件尾，不重写整文件。
    /// 曾经每 450ms 全量序列化 + tmp/rename 整文件重写——事件数组随历史线性
    /// 膨胀（本项目最大转录 24MB），缺页风暴下每次重写都是秒级硬等待
    /// （2026-10-31 事故主因之一）。与 `write_atomic` 共用进程级写锁防交错；
    /// 语义前提：调用方保证传入事件是**当前文件末尾之后**的新增（前端按
    /// 「前缀引用全等」判定纯追加后才走这里）。
    pub fn append_transcript_file(
        path: &Path,
        events: &[serde_json::Value],
        cursor: Option<TranscriptCursor<'_>>,
    ) -> Result<(), String> {
        let _serial = WRITE_ATOMIC_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let body = serialize_transcript_rows(events, cursor)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|error| format!("Open transcript for append failed: {error}"))?;
        let result = file
            .write_all(body.as_bytes())
            .and_then(|_| file.flush())
            .map_err(|error| format!("Append transcript failed: {error}"));
        if result.is_ok() {
            // P0-1 stage 4: append batch actually landed.
            crate::subagent_observe::log_transcript_write(path, "append", events);
        }
        result
    }

    /// Rewrite Clean-view transcript as JSONL (one SessionEvent per line).
    pub fn write_transcript(
        &self,
        session_id: &str,
        events: &[serde_json::Value],
    ) -> Result<(), String> {
        let path = self.transcript_path_for(session_id)?;
        Self::write_transcript_file(&path, events, None)
    }

    pub fn load_transcript(&self, session_id: &str) -> Result<Vec<serde_json::Value>, String> {
        let path = self.transcript_path_for(session_id)?;
        Self::load_transcript_file(&path, session_id)
    }

    /// 纯文件读（无 &self）：命令层先在 storage 锁内 `transcript_path_for`
    /// 拿路径、锁外调这里——24MB 转录的顺序读 + 逐行 parse 是秒级 IO，
    /// 持全局 storage 锁跑会饿死所有其它命令（写路径 2026-10-31 已同款
    /// 挪出锁外，这是读路径补齐，2026-11-06）。
    pub fn load_transcript_file(
        path: &Path,
        session_id_for_logs: &str,
    ) -> Result<Vec<serde_json::Value>, String> {
        if !transcript_exists(path)? {
            return Ok(Vec::new());
        }
        // 逐行流式读：超长转录不再整文件 materialize 成 String 再拆行。
        let file = std::fs::File::open(path)
            .map_err(|error| format!("Read transcript failed: {error}"))?;
        let reader = BufReader::new(file);
        let mut events = Vec::new();
        let mut corrupt = 0usize;
        for line in reader.lines() {
            let line = line.map_err(|error| format!("Read transcript line failed: {error}"))?;
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            match serde_json::from_str::<serde_json::Value>(line) {
                Ok(value) => events.push(value),
                // 跳过坏行而不是整份失败，但要有痕迹可查。
                Err(_) => corrupt += 1,
            }
        }
        if corrupt > 0 {
            crate::debug_log::append(
                "storage",
                "warn",
                session_id_for_logs,
                &format!("transcript load skipped {corrupt} corrupt line(s)"),
                None,
            );
        }
        Ok(events)
    }

    /// 窗口化读取转录：`first_line = None` → 取末尾 `count` 行（首开秒开
    /// 24MB 老会话的关键——全文件只是**顺序读过**，只 parse 窗口内的行，
    /// 不再把整份 JSONL materialize 成 Vec<Value> 过一次 IPC）；
    /// `Some(i)` → 取 `[i, i+count)`（向上翻页）。空行沿用 `load_transcript`
    /// 口径跳过不计数。返回窗口事件 + 全文件行数 + 窗口首行行号（0 基）。
    pub fn load_transcript_window(
        &self,
        session_id: &str,
        first_line: Option<usize>,
        count: usize,
    ) -> Result<TranscriptPage, String> {
        let path = self.transcript_path_for(session_id)?;
        Self::load_transcript_window_file(&path, session_id, first_line, count)
    }

    /// 纯文件读（无 &self）：同 `load_transcript_file`，命令层锁外调用。
    pub fn load_transcript_window_file(
        path: &Path,
        session_id_for_logs: &str,
        first_line: Option<usize>,
        count: usize,
    ) -> Result<TranscriptPage, String> {
        // A denied or unavailable path is not a new, empty conversation.
        // The caller uses this distinction to guard later full rewrites.
        let exists = transcript_exists(path)?;
        if !exists || count == 0 {
            let total = if !exists {
                0
            } else {
                Self::count_transcript_lines_at(path)
            };
            return Ok(TranscriptPage {
                events: Vec::new(),
                total_lines: total,
                first_line: first_line.unwrap_or(total),
                applied_seq: None,
            });
        }
        let file = std::fs::File::open(path)
            .map_err(|error| format!("Read transcript failed: {error}"))?;
        let reader = BufReader::new(file);
        // tail 模式用环形缓冲只留最后 count 行（窗口要读完整个文件才知道边界）；
        // range 模式窗口已知，窗口外的行连 String 都不进。
        let mut ring: std::collections::VecDeque<String> = std::collections::VecDeque::new();
        let mut total = 0usize;
        for line in reader.lines() {
            let line = line.map_err(|error| format!("Read transcript line failed: {error}"))?;
            if line.trim().is_empty() {
                continue;
            }
            let index = total;
            total += 1;
            match first_line {
                None => {
                    ring.push_back(line);
                    if ring.len() > count {
                        ring.pop_front();
                    }
                }
                Some(start) => {
                    if index >= start && index < start.saturating_add(count) {
                        ring.push_back(line);
                    }
                }
            }
        }
        let window_first = match first_line {
            Some(start) => start.min(total),
            None => total.saturating_sub(ring.len()),
        };
        let mut events = Vec::with_capacity(ring.len());
        let mut corrupt = 0usize;
        for line in ring {
            match serde_json::from_str::<serde_json::Value>(line.trim()) {
                Ok(value) => events.push(value),
                Err(_) => corrupt += 1,
            }
        }
        if corrupt > 0 {
            crate::debug_log::append(
                "storage",
                "warn",
                session_id_for_logs,
                &format!("transcript window load skipped {corrupt} corrupt line(s)"),
                None,
            );
        }
        // Only a read that reached the end of the file saw the row that
        // carries the cursor; a page of older history never did.
        let applied_seq = if first_line.is_none() {
            applied_cursor_of(&events)
        } else {
            None
        };
        Ok(TranscriptPage {
            events,
            total_lines: total,
            first_line: window_first,
            applied_seq,
        })
    }

    fn count_transcript_lines_at(path: &Path) -> usize {
        std::fs::read_to_string(path)
            .map(|text| text.lines().filter(|line| !line.trim().is_empty()).count())
            .unwrap_or(0)
    }

    /// Root directory used for Chat metadata and transcripts. This lives under
    /// the global app directory, never under a user's workspace.
    pub fn chat_data_dir(&self) -> PathBuf {
        self.global_dir.join("chats")
    }

    fn chat_dir(&self) -> PathBuf {
        self.chat_data_dir()
    }

    fn ensure_chat_dirs(&self) -> Result<(), String> {
        for sub in ["sessions", "transcripts", "handoff"] {
            fs::create_dir_all(self.chat_dir().join(sub))
                .map_err(|error| format!("Create global chats/{sub} failed: {error}"))?;
        }
        Ok(())
    }

    fn read_chat_sessions_all(&self) -> Result<Vec<Session>, String> {
        let file = self.chat_dir().join("sessions").join("index.json");
        read_json_with_recovery(&file, "chat sessions")
    }

    fn write_chat_sessions(&self, sessions: &[Session]) -> Result<(), String> {
        self.ensure_chat_dirs()?;
        let content = serde_json::to_string_pretty(sessions)
            .map_err(|error| format!("Serialize chat sessions failed: {error}"))?;
        write_atomic(
            &self.chat_dir().join("sessions").join("index.json"),
            &format!("{content}\n"),
        )
        .map_err(|error| format!("Write chat sessions failed: {error}"))?;
        self.shelf_reads.invalidate(Path::new(""));
        Ok(())
    }

    fn chat_session_log_path(&self, session_id: &str) -> PathBuf {
        self.chat_dir()
            .join("sessions")
            .join(format!("{}.raw.log", safe_session_id(session_id)))
    }

    /// Migrate the previous implementation's fake `project-chat` row. That
    /// implementation stored Chat under `<cwd>/.marionette`; preserve its
    /// transcripts and then remove only that generated marker when it contains
    /// Chat data exclusively.
    fn migrate_legacy_chat_project(&self) -> Result<(), String> {
        let mut projects: Vec<Project> = match read_json_with_recovery(&self.projects_file, "projects") {
            Ok(rows) => rows,
            Err(error) => {
                // Keep settings and diagnostics reachable. Normal shelf reads
                // still report the error and reject edits to the broken index.
                crate::debug_log::append("storage", "warn", "", "Skipping legacy chat migration", Some(&error));
                return Ok(());
            }
        };
        let Some(legacy) = projects
            .iter()
            .find(|project| project.id == crate::app_paths::CHAT_PROJECT_ID)
            .cloned()
        else {
            return Ok(());
        };

        let legacy_root = PathBuf::from(&legacy.root_path);
        let legacy_index = sessions_file(&legacy_root);
        let legacy_sessions: Vec<Session> = read_json_with_recovery(&legacy_index, "legacy chat sessions")?;

        if !legacy_sessions.is_empty() {
            self.ensure_chat_dirs()?;
            let legacy_latest_handoff = legacy_root
                .join(crate::app_paths::DIR_NAME)
                .join("handoff.md");
            let target_latest_handoff = self.chat_dir().join("handoff.md");
            if !copy_if_present(
                &legacy_latest_handoff.to_string_lossy(),
                &target_latest_handoff,
            ) {
                // Keep the legacy row/marker so a later launch can retry.
                return Ok(());
            }
            let mut chats = self.read_chat_sessions_all()?;
            for mut session in legacy_sessions.iter().cloned() {
                let id = session.id.clone();
                let safe_id = safe_session_id(&id);
                let target_raw = self.chat_session_log_path(&id);
                let target_transcript = self
                    .chat_dir()
                    .join("transcripts")
                    .join(format!("{safe_id}.jsonl"));
                let target_handoff = self
                    .chat_dir()
                    .join("handoff")
                    .join(format!("{safe_id}.md"));
                // A failed copy must leave the legacy project and marker in
                // place so the next launch can retry without losing history.
                if !copy_if_present(&session.raw_log_path, &target_raw)
                    || !copy_if_present(&session.transcript_path, &target_transcript)
                    || !copy_if_present(&session.handoff_path, &target_handoff)
                {
                    return Ok(());
                }
                session.project_id = crate::app_paths::CHAT_PROJECT_ID.to_string();
                if session.cwd.trim().is_empty() {
                    session.cwd = legacy.root_path.clone();
                }
                session.raw_log_path = target_raw.to_string_lossy().to_string();
                session.transcript_path = target_transcript.to_string_lossy().to_string();
                session.handoff_path = target_handoff.to_string_lossy().to_string();
                chats.retain(|current| current.id != id);
                chats.push(session);
            }
            // Preserve the old index's newest-first order after merging.
            chats.sort_by(|a, b| session_recency_key(b).cmp(&session_recency_key(a)));
            self.write_chat_sessions(&chats)?;
        }

        projects.retain(|project| project.id != crate::app_paths::CHAT_PROJECT_ID);
        self.write_projects(&projects)?;
        if legacy_index.exists() {
            remove_legacy_chat_layout(&legacy_root, &legacy_sessions);
        }
        Ok(())
    }

    pub(crate) fn project_by_id(&self, project_id: &str) -> Result<Project, String> {
        self.list_projects()?
            .into_iter()
            .find(|project| project.id == project_id)
            .ok_or_else(|| format!("Unknown project: {project_id}"))
    }

    fn write_sessions(&self, project_path: &Path, sessions: &[Session]) -> Result<(), String> {
        let file = sessions_file(project_path);
        let content = serde_json::to_string_pretty(sessions)
            .map_err(|error| format!("Serialize sessions failed: {error}"))?;
        atomic::write_in_place(&file, &format!("{content}\n"))
            .map_err(|error| format!("Write sessions failed: {error}"))?;
        self.shelf_reads.invalidate(project_path);
        Ok(())
    }

    fn write_projects(&self, projects: &[Project]) -> Result<(), String> {
        let content = serde_json::to_string_pretty(projects)
            .map_err(|error| format!("Serialize projects failed: {error}"))?;
        write_atomic(&self.projects_file, &format!("{content}\n"))
            .map_err(|error| format!("Write projects failed: {error}"))?;
        self.shelf_reads.invalidate_all();
        Ok(())
    }

    fn ensure_project_dirs(&self, project_path: &Path) -> Result<(), String> {
        crate::app_paths::ensure_project_layout(project_path).map(|_| ())
    }

    pub fn global_dir(&self) -> &Path {
        &self.global_dir
    }
}

fn read_project_sessions(project: &Project) -> Result<Vec<Session>, String> {
    let root = Path::new(&project.root_path);
    if !root.is_dir() {
        return Err(format!("Unavailable project: {}", project.name));
    }
    read_json_with_recovery(&sessions_file(root), "sessions")
}

fn transcript_exists(path: &Path) -> Result<bool, String> {
    let exists = path.try_exists().map_err(|error| format!("Check transcript failed: {error}"))?;
    if !exists && path.parent().is_some_and(|dir| !dir.as_os_str().is_empty() && !dir.is_dir()) {
        return Err("Transcript folder is not available".to_string());
    }
    Ok(exists)
}

fn sessions_file(project_path: &Path) -> PathBuf {
    crate::app_paths::project_dir(project_path)
        .join("sessions")
        .join("index.json")
}

fn session_log_path(project_path: &Path, session_id: &str) -> PathBuf {
    let safe_id = safe_session_id(session_id);
    crate::app_paths::project_dir(project_path)
        .join("sessions")
        .join(format!("{safe_id}.raw.log"))
}

fn safe_session_id(session_id: &str) -> String {
    session_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect::<String>()
}

fn copy_if_present(source: &str, target: &Path) -> bool {
    let source = Path::new(source);
    if !source.is_file() {
        return true;
    }
    if let Some(parent) = target.parent() {
        if fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    fs::copy(source, target).is_ok()
}

fn session_recency_key(session: &Session) -> u128 {
    session.last_active_at.parse::<u128>().unwrap_or_default()
}

/// Newest session activity for a project (0 when it has no readable sessions).
fn project_last_activity(project: &Project) -> u128 {
    let file = sessions_file(Path::new(&project.root_path));
    match read_json_with_recovery::<Vec<Session>>(&file, "sessions") {
        Ok(sessions) => sessions
            .iter()
            .map(session_recency_key)
            .max()
            .unwrap_or_default(),
        Err(_) => 0,
    }
}

fn remove_legacy_chat_layout(root: &Path, sessions: &[Session]) {
    let marker = root.join(crate::app_paths::DIR_NAME);
    let index = marker.join("sessions").join("index.json");
    if !index.is_file() || sessions.is_empty() {
        return;
    }
    if !sessions
        .iter()
        .all(|session| session.project_id == crate::app_paths::CHAT_PROJECT_ID)
    {
        return;
    }

    // Only remove a marker that contains exactly the files the interrupted
    // Chat implementation could have created. A real project may share the
    // same folder and must never lose its metadata during migration.
    let expected_ids: std::collections::HashSet<String> = sessions
        .iter()
        .map(|session| safe_session_id(&session.id))
        .collect();
    let has_only_files = |dir: &Path, allowed: &dyn Fn(&str) -> bool| {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        entries.filter_map(Result::ok).all(|entry| {
            let Ok(file_type) = entry.file_type() else {
                return false;
            };
            file_type.is_file() && allowed(entry.file_name().to_string_lossy().as_ref())
        })
    };
    if !has_only_files(&marker.join("sessions"), &|name| {
        name == "index.json"
            || name
                .strip_suffix(".raw.log")
                .map(|id| expected_ids.contains(id))
                .unwrap_or(false)
    }) {
        return;
    }
    if !has_only_files(&marker.join("transcripts"), &|name| {
        name.strip_suffix(".jsonl")
            .map(|id| expected_ids.contains(id))
            .unwrap_or(false)
    }) {
        return;
    }
    if !has_only_files(&marker.join("handoff"), &|name| {
        name.strip_suffix(".md")
            .map(|id| expected_ids.contains(id))
            .unwrap_or(false)
    }) {
        return;
    }
    let Ok(entries) = fs::read_dir(&marker) else {
        return;
    };
    let top_level_is_safe = entries.filter_map(Result::ok).all(|entry| {
        let name = entry.file_name();
        let allowed_dir = matches!(
            name.to_string_lossy().as_ref(),
            "sessions" | "transcripts" | "handoff"
        );
        let allowed_file = name == "handoff.md";
        allowed_dir || allowed_file
    });
    if top_level_is_safe {
        let _ = fs::remove_dir_all(marker);
    }
}

fn project_id(path: &str) -> String {
    let mut hasher = DefaultHasher::new();
    path.to_lowercase().hash(&mut hasher);
    format!("project-{:x}", hasher.finish())
}

/// A main chat and several workers can be created within one clock tick.
/// Keep the existing numeric session-id format without ever replacing an
/// earlier row, including when the clock moves back or a profile is restored.
fn next_session_id(sessions: &[Session]) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    NEXT.fetch_max(millis, Ordering::Relaxed);
    loop {
        let id = format!("session-{}", NEXT.fetch_add(1, Ordering::Relaxed));
        if !sessions.iter().any(|s| s.id == id) {
            return id;
        }
    }
}

fn now_string() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    millis.to_string()
}

#[cfg(test)]
mod tests {
    use super::{now_string, StorageService};
    use crate::models::{Project, Session, SessionLineage};
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    pub(super) fn test_root() -> std::path::PathBuf {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        std::env::temp_dir().join(format!(
            "marionette-storage-test-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT_ID.fetch_add(1, Ordering::Relaxed)
        ))
    }

    /// Atomic write + corrupt-primary recovery (audit P1-D): a truncated
    /// index (power loss under the old plain fs::write) must not brick
    /// storage when a .bak exists, and the corpse must be kept aside.
    #[test]
    fn corrupt_index_recovers_from_bak_and_keeps_corpse() {
        let root = test_root();
        fs::create_dir_all(&root).unwrap();
        let index = root.join("projects.json");

        // Two healthy writes: primary holds the current generation, .bak the
        // previous one (p1 only — that is what a recovery can promise).
        super::write_atomic(&index, r#"[{"id":"p1"}]"#).unwrap();
        super::write_atomic(&index, r#"[{"id":"p1"},{"id":"p2"}]"#).unwrap();
        let restored: Vec<serde_json::Value> =
            super::read_json_with_recovery(&index, "projects").unwrap();
        assert_eq!(restored.len(), 2);

        // Simulate crash-truncation of the primary: recovery falls back to
        // the .bak (previous generation) and preserves the corpse.
        let truncated = r#"[{"id":"p1"},{"id":"p2"},{"id":"p3"#;
        fs::write(&index, truncated).unwrap();
        let recovered: Vec<serde_json::Value> =
            super::read_json_with_recovery(&index, "projects").unwrap();
        assert_eq!(
            recovered.len(),
            1,
            "restores the previous (.bak) generation"
        );
        assert!(root.join("projects.json.corrupt").exists(), "corpse kept");

        // No .bak and corrupt: the error surfaces (never silently empty).
        let lone = root.join("lone.json");
        fs::write(&lone, "{not json").unwrap();
        assert!(super::read_json_with_recovery::<Vec<Project>>(&lone, "projects").is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn backup_recovery_survives_the_next_read_and_restart() {
        let root = test_root();
        let global = root.join("global");
        let work = root.join("demo");
        fs::create_dir_all(&work).unwrap();
        let service = StorageService::from_global_dir(global.clone()).unwrap();
        let project = service.add_project(work.to_string_lossy().to_string()).unwrap();
        write_sessions_with_activity(&work, "a", "10");
        let index = super::sessions_file(&work);
        let backup = index.with_extension("json.bak");
        let clean = fs::read(&index).unwrap();
        fs::write(&backup, &clean).unwrap();
        fs::write(&index, b"[{").unwrap();
        for _ in 0..2 {
            let sessions = service.list_sessions_all(&project.id).unwrap();
            assert_eq!(sessions.len(), 1, "a second read lost the recovered conversation");
            assert_eq!(sessions[0].id, "a");
        }
        assert_eq!(fs::read(&index).unwrap(), clean);
        assert_eq!(fs::read(&backup).unwrap(), clean);
        assert_eq!(fs::read(index.with_extension("json.corrupt")).unwrap(), b"[{");
        let projects = global.join("projects.json");
        fs::copy(&projects, projects.with_extension("json.bak")).unwrap();
        fs::write(&projects, b"[{").unwrap();
        let restarted = StorageService::from_global_dir(global.clone()).unwrap();
        assert_eq!(restarted.list_projects().unwrap()[0].id, project.id);
        fs::remove_file(&projects).unwrap();
        let restarted = StorageService::from_global_dir(global).unwrap();
        assert_eq!(restarted.list_projects().unwrap()[0].id, project.id);
        let chats = restarted.chat_dir().join("sessions/index.json");
        fs::create_dir_all(chats.parent().unwrap()).unwrap();
        fs::write(chats.with_extension("json.bak"), &clean).unwrap();
        assert_eq!(restarted.read_chat_sessions_all().unwrap()[0].id, "a");
        assert_eq!(fs::read(&chats).unwrap(), clean);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn locked_index_never_rolls_back_to_old_backup() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = test_root();
        fs::create_dir_all(&root).unwrap();
        let index = root.join("index.json");
        super::write_atomic(&index, "[1]").unwrap();
        super::write_atomic(&index, "[1,2]").unwrap();
        let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&index).unwrap();
        assert!(super::read_json_with_recovery::<Vec<u64>>(&index,"test").is_err(),
            "a sharing violation should surface, not load an older version");
        drop(lock);
        assert_eq!(fs::read_to_string(&index).unwrap(), "[1,2]");
        assert_eq!(fs::read_to_string(index.with_extension("json.bak")).unwrap(), "[1]");
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_refused_index_replace_preserves_transcripts_and_previous_backup() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = test_root();
        let work = root.join("work");
        fs::create_dir_all(&work).unwrap();
        let service = StorageService::from_global_dir(root.join("global")).unwrap();
        let project = service.add_project(work.to_string_lossy().to_string()).unwrap();
        let chat = service.create_chat_session(
            "opencode".into(), "chat".into(), &work.to_string_lossy(), None
        ).unwrap();
        let session = service.create_session(&project.id, "opencode".into(), "task".into()).unwrap();
        for (index, row) in [
            (service.chat_dir().join("sessions/index.json"), chat),
            (super::sessions_file(&work), session),
        ] {
            let previous = index.with_extension("json.bak");
            fs::write(&previous, "[]").unwrap();
            fs::write(&row.transcript_path, "keep this transcript").unwrap();
            let lock = fs::OpenOptions::new().read(true).share_mode(1).open(&index).unwrap();
            assert!(service.delete_session(&row.project_id, &row.id).is_err());
            drop(lock);
            assert_eq!(service.list_sessions_all(&row.project_id).unwrap().len(),1);
            assert_eq!(fs::read_to_string(previous).unwrap(),"[]");
            assert_eq!(fs::read_to_string(&row.transcript_path).unwrap(),"keep this transcript");
            service.delete_session(&row.project_id, &row.id).unwrap();
            assert!(!Path::new(&row.transcript_path).exists());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn offline_project_is_not_an_empty_folder_and_writes_never_recreate_it() {
        let root = test_root();
        let work = root.join("demo");
        let moved = root.join("unplugged");
        fs::create_dir_all(&work).unwrap();
        let service = StorageService::from_global_dir(root.join("global")).unwrap();
        let project = service.add_project(work.to_string_lossy().to_string()).unwrap();
        let original = service.create_session(&project.id, "codex".into(), "Keep me".into()).unwrap();
        let other = root.join("other");
        fs::create_dir_all(&other).unwrap();
        let second = service.add_project(other.to_string_lossy().to_string()).unwrap();
        let other_session = service.create_session(&second.id, "codex".into(), "Other".into()).unwrap();
        service.write_transcript(&original.id, &[serde_json::json!({"text":"original"})]).unwrap();
        fs::rename(&work, &moved).unwrap();
        assert!(service.known_session_ids().is_err());
        assert!(service.find_session(&original.id).is_err());
        assert_eq!(service.find_session(&other_session.id).unwrap().unwrap().id, other_session.id);
        service.save_session(&other_session).unwrap();
        assert!(service.load_transcript(&original.id).is_err());
        assert!(service.write_transcript(&original.id, &[]).is_err());
        assert!(StorageService::load_transcript_window_file(
            Path::new(&original.transcript_path), &original.id, None, 40,
        ).is_err());
        let read = service.list_sessions_healed(&project.id, |_| false);
        let create = service.create_session(&project.id, "codex".into(), "Should fail".into());
        let save = service.save_session(&original);
        assert!(read.is_err(), "an offline folder appeared as a new project");
        assert!(create.is_err() && save.is_err(), "write accepted for a missing project");
        assert!(!work.exists(), "created a replacement folder without permission");
        assert_eq!(service.list_projects().unwrap().len(), 2);
        fs::rename(moved, &work).unwrap();
        assert_eq!(service.load_transcript(&original.id).unwrap()[0]["text"], "original");
        let restored = service.list_sessions_healed(&project.id, |_| false).unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].id, original.id);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn add_project_initializes_and_persists_across_service_restart() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();

        assert_eq!(service.list_projects().unwrap().len(), 1);
        assert!(project_dir.join(".marionette/sessions").is_dir());
        assert!(project_dir.join(".marionette/transcripts").is_dir());

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.list_projects().unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].id, project.id);
        assert_eq!(restored[0].root_path, project.root_path);

        fs::remove_dir_all(root).unwrap();
    }

    fn millis_ago(days: u128) -> String {
        let now = now_string().parse::<u128>().unwrap_or_default();
        now.saturating_sub(days * 24 * 60 * 60 * 1000).to_string()
    }

    fn write_sessions_with_activity(project_root: &Path, session_id: &str, last_active_at: &str) {
        let dir = crate::app_paths::project_dir(project_root).join("sessions");
        fs::create_dir_all(&dir).unwrap();
        let sessions = serde_json::json!([{
            "id": session_id,
            "projectId": "p",
            "agentId": "opencode",
            "label": "Session",
            "cwd": project_root.to_string_lossy(),
            "status": "exited",
            "processId": null,
            "ptyId": null,
            "startedAt": last_active_at,
            "lastActiveAt": last_active_at,
            "exitedAt": last_active_at,
            "exitCode": 0,
            "rawLogPath": "",
            "transcriptPath": "",
            "handoffPath": "",
            "viewMode": "chat"
        }]);
        fs::write(
            dir.join("index.json"),
            serde_json::to_string_pretty(&sessions).unwrap(),
        )
        .unwrap();
    }

    fn write_legacy_projects(
        global_dir: &Path,
        projects: &[(&str, &str, &Path, &str)],
    ) {
        let rows: Vec<serde_json::Value> = projects
            .iter()
            .map(|(id, name, root, last)| {
                serde_json::json!({
                    "id": id,
                    "name": name,
                    "rootPath": root.to_string_lossy(),
                    "createdAt": last,
                    "lastOpenedAt": last
                })
            })
            .collect();
        fs::write(
            global_dir.join("projects.json"),
            serde_json::to_string_pretty(&rows).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn legacy_project_json_without_shelf_reads_none() {
        let project: Project = serde_json::from_str(
            r#"{"id":"p1","name":"P","rootPath":"C:/tmp","createdAt":"1","lastOpenedAt":"1"}"#,
        )
        .unwrap();
        assert!(project.shelf.is_none());
    }

    #[test]
    fn project_shelf_migration_uses_14_day_activity_window() {
        let root = test_root();
        let global_dir = root.join("global");
        fs::create_dir_all(&global_dir).unwrap();
        let recent_root = root.join("recent");
        let old_root = root.join("old");
        fs::create_dir_all(&recent_root).unwrap();
        fs::create_dir_all(&old_root).unwrap();
        let recent = millis_ago(1);
        let old = millis_ago(20);
        write_sessions_with_activity(&recent_root, "s-recent", &recent);
        write_sessions_with_activity(&old_root, "s-old", &old);
        write_legacy_projects(
            &global_dir,
            &[
                ("p-recent", "Recent", recent_root.as_path(), &recent),
                ("p-old", "Old", old_root.as_path(), &old),
            ],
        );

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let projects = service.list_projects().unwrap();
        let by_id = |id: &str| projects.iter().find(|project| project.id == id).unwrap();
        assert_eq!(
            by_id("p-recent").shelf.as_deref(),
            Some(super::SHELF_LOADED)
        );
        assert_eq!(by_id("p-old").shelf.as_deref(), Some(super::SHELF_LIBRARY));
        assert!(global_dir.join(super::PROJECT_SHELF_MARKER).exists());

        // One-time marker: a manual shelf change survives the next launch.
        service
            .set_project_shelf("p-old", super::SHELF_LOADED)
            .unwrap();
        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let reloaded = restarted.list_projects().unwrap();
        assert!(reloaded
            .iter()
            .all(|project| project.shelf.as_deref() == Some(super::SHELF_LOADED)));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_shelf_migration_keeps_one_project_when_all_are_old() {
        let root = test_root();
        let global_dir = root.join("global");
        fs::create_dir_all(&global_dir).unwrap();
        let older_root = root.join("older");
        let newer_root = root.join("newer");
        fs::create_dir_all(&older_root).unwrap();
        fs::create_dir_all(&newer_root).unwrap();
        let older = millis_ago(30);
        let newer = millis_ago(20);
        write_sessions_with_activity(&older_root, "s-older", &older);
        write_sessions_with_activity(&newer_root, "s-newer", &newer);
        write_legacy_projects(
            &global_dir,
            &[
                ("p-older", "Older", older_root.as_path(), &older),
                ("p-newer", "Newer", newer_root.as_path(), &newer),
            ],
        );

        let service = StorageService::from_global_dir(global_dir).unwrap();
        let projects = service.list_projects().unwrap();
        let loaded: Vec<_> = projects
            .iter()
            .filter(|project| project.shelf.as_deref() == Some(super::SHELF_LOADED))
            .collect();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "p-newer");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stored_project_and_session_paths_carry_no_verbatim_prefix() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        assert!(
            !project.root_path.starts_with(r"\\?\"),
            "project root kept the verbatim prefix: {}",
            project.root_path
        );

        let session = service
            .create_session(&project.id, "deepseek".to_string(), "Hello".to_string())
            .unwrap();
        assert!(
            !session.cwd.starts_with(r"\\?\"),
            "session cwd kept the verbatim prefix: {}",
            session.cwd
        );

        // A verbatim row written by an older build still resolves to its
        // project, is reported plain, and is not duplicated by re-adding it.
        let stored = fs::read_to_string(global_dir.join("projects.json")).unwrap();
        let legacy_root = format!(r"\\?\{}", project.root_path);
        fs::write(
            global_dir.join("projects.json"),
            stored.replace(&project.root_path, &legacy_root),
        )
        .unwrap();

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let listed = restarted.list_projects().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].root_path, project.root_path);
        let again = restarted
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        assert_eq!(again.id, project.id);
        assert_eq!(restarted.list_projects().unwrap().len(), 1);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn delegated_worker_lineage_survives_without_task_ledger() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let parent = service
            .create_session(&project.id, "codex".to_string(), "Parent".to_string())
            .unwrap();
        let worker = service
            .create_session_with_lineage(
                &project.id,
                "opencode".to_string(),
                "Worker".to_string(),
                Some("agent-worker"),
                Some(SessionLineage {
                    parent_session_id: parent.id.clone(),
                    root_session_id: parent.id.clone(),
                    relationship: "subagent".to_string(),
                }),
            )
            .unwrap();

        // Workers stay top-level rows for direct opening; only the frontend
        // hides them from normal shelves.
        assert_eq!(service.list_sessions(&project.id).unwrap().len(), 2);

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.find_session(&worker.id).unwrap().unwrap();
        let lineage = restored.lineage.expect("worker lineage");
        assert_eq!(lineage.parent_session_id, parent.id);
        assert_eq!(lineage.root_session_id, parent.id);
        assert_eq!(lineage.relationship, "subagent");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn projects_can_be_reordered() {
        let root = test_root();
        let global_dir = root.join("global");
        let a_dir = root.join("workspace-a");
        let b_dir = root.join("workspace-b");
        let c_dir = root.join("workspace-c");
        fs::create_dir_all(&a_dir).unwrap();
        fs::create_dir_all(&b_dir).unwrap();
        fs::create_dir_all(&c_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let a = service
            .add_project(a_dir.to_string_lossy().to_string())
            .unwrap();
        let b = service
            .add_project(b_dir.to_string_lossy().to_string())
            .unwrap();
        let c = service
            .add_project(c_dir.to_string_lossy().to_string())
            .unwrap();

        let reordered = service
            .reorder_projects(&[c.id.clone(), a.id.clone(), b.id.clone()])
            .unwrap();
        assert_eq!(
            reordered.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec![c.id.as_str(), a.id.as_str(), b.id.as_str()]
        );

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.list_projects().unwrap();
        assert_eq!(
            restored.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec![c.id.as_str(), a.id.as_str(), b.id.as_str()]
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn sessions_persist_and_can_be_loaded_after_restart() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "codex".to_string(), "M4 session".to_string())
            .unwrap();

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.list_sessions(&project.id).unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].id, session.id);
        assert!(Path::new(&restored[0].raw_log_path)
            .parent()
            .unwrap()
            .is_dir());

        fs::remove_dir_all(root).unwrap();
    }

    /// P1-11: shelf presentation is disk-backed but strictly separate from
    /// process state. Settling a live dialog must keep it live.
    #[test]
    fn session_presentation_round_trips_without_touching_process_state() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "codex".to_string(), "Settle me".to_string())
            .unwrap();
        service
            .update_session_status(&session.id, "running")
            .unwrap();
        let live = service.find_session(&session.id).unwrap().unwrap();
        assert!(live.presentation.is_none());

        let settled = service
            .set_session_presentation(&session.id, "settled", None)
            .unwrap();
        let presentation = settled.presentation.as_ref().expect("settled presentation");
        assert_eq!(presentation.state, "settled");
        assert!(presentation.snoozed_until.is_none());
        // Presentation is not process lifecycle and is not activity.
        assert_eq!(settled.status, live.status);
        assert_eq!(settled.process_id, live.process_id);
        assert_eq!(settled.pty_id, live.pty_id);
        assert_eq!(settled.exited_at, live.exited_at);
        assert_eq!(settled.last_active_at, live.last_active_at);

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.find_session(&session.id).unwrap().unwrap();
        let presentation = restored.presentation.expect("presentation after restart");
        assert_eq!(presentation.state, "settled");
        assert_eq!(restored.status, "running");
        assert_eq!(restored.process_id, live.process_id);

        fs::remove_dir_all(root).unwrap();
    }

    /// 2026-12-21: muting is a per-row mark that survives a restart, is not
    /// activity, and rows written before the field exist read as not muted.
    #[test]
    fn session_mute_round_trips_and_old_rows_default_to_unmuted() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "codex".to_string(), "Mute me".to_string())
            .unwrap();
        let before = service.find_session(&session.id).unwrap().unwrap();
        assert_eq!(before.muted, None);

        let muted = service.set_session_muted(&session.id, true).unwrap();
        assert_eq!(muted.muted, Some(true));
        // Muting is not activity: the row must not move in the recency list.
        assert_eq!(muted.last_active_at, before.last_active_at);
        assert_eq!(muted.status, before.status);

        let restarted = StorageService::from_global_dir(global_dir.clone()).unwrap();
        assert_eq!(
            restarted.find_session(&session.id).unwrap().unwrap().muted,
            Some(true),
            "mute survives a restart"
        );

        let unmuted = restarted.set_session_muted(&session.id, false).unwrap();
        assert_eq!(unmuted.muted, None);
        assert!(service
            .set_session_muted("session-does-not-exist", true)
            .is_err());

        // A row written before the field existed: no `muted` key at all.
        let legacy: Session = serde_json::from_str(r#"{"id":"legacy","projectId":"p","agentId":"codex","label":"old","cwd":"C:/",
                "status":"waiting","processId":null,"ptyId":null,"startedAt":"","lastActiveAt":"",
                "exitedAt":null,"exitCode":null,"rawLogPath":"","transcriptPath":"","handoffPath":"",
                "viewMode":"clean"}"#)
            .expect("old rows deserialize");
        assert_eq!(legacy.muted, None);
        let serialized = serde_json::to_string(&legacy).unwrap();
        assert!(!serialized.contains("\"muted\""), "unmuted rows carry no muted key: {serialized}");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn session_presentation_validates_states_and_snooze_wake_time() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "codex".to_string(), "Snooze me".to_string())
            .unwrap();

        // A snooze without a wake time would hide the row forever.
        assert!(service
            .set_session_presentation(&session.id, "snoozed", None)
            .is_err());
        assert!(service
            .set_session_presentation(&session.id, "nonsense", None)
            .is_err());
        assert!(
            service
                .find_session(&session.id)
                .unwrap()
                .unwrap()
                .presentation
                .is_none(),
            "a rejected write must not leave a partial presentation"
        );

        let snoozed = service
            .set_session_presentation(
                &session.id,
                "snoozed",
                Some("2030-01-01T09:00:00.000Z"),
            )
            .unwrap();
        let presentation = snoozed.presentation.expect("snoozed presentation");
        assert_eq!(presentation.state, "snoozed");
        assert_eq!(
            presentation.snoozed_until.as_deref(),
            Some("2030-01-01T09:00:00.000Z")
        );

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.find_session(&session.id).unwrap().unwrap();
        assert_eq!(
            restored
                .presentation
                .as_ref()
                .and_then(|value| value.snoozed_until.as_deref()),
            Some("2030-01-01T09:00:00.000Z")
        );

        // Switching away from snoozed drops the stale wake time.
        let archived = restarted
            .set_session_presentation(
                &session.id,
                "archived",
                Some("2030-01-01T09:00:00.000Z"),
            )
            .unwrap();
        let presentation = archived.presentation.expect("archived presentation");
        assert_eq!(presentation.state, "archived");
        assert!(presentation.snoozed_until.is_none());

        let cleared = restarted.clear_session_presentation(&session.id).unwrap();
        assert!(cleared.presentation.is_none());
        assert_eq!(cleared.status, session.status);
        assert_eq!(cleared.last_active_at, session.last_active_at);

        fs::remove_dir_all(root).unwrap();
    }

    /// Pin state is disk-backed and must survive a restart (the shelf sorts on
    /// it), and pinning must not disturb the row's recency stamp.
    #[test]
    fn session_pin_round_trips_and_leaves_recency_alone() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "codex".to_string(), "Pin me".to_string())
            .unwrap();
        assert!(session.pinned_at.is_none());

        let pinned = service.set_session_pinned(&session.id, true).unwrap();
        assert!(pinned.pinned_at.is_some());
        assert_eq!(
            pinned.last_active_at, session.last_active_at,
            "pinning is not activity — it must not reorder the recency list"
        );

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let restored = restarted.list_sessions(&project.id).unwrap();
        assert_eq!(restored[0].pinned_at, pinned.pinned_at);

        let unpinned = restarted.set_session_pinned(&session.id, false).unwrap();
        assert!(unpinned.pinned_at.is_none());
        assert_eq!(unpinned.last_active_at, session.last_active_at);

        // An unknown dialog is an error, not a silent no-op.
        assert!(restarted.set_session_pinned("session-nope", true).is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn chat_sessions_are_global_and_do_not_mark_the_working_folder() {
        let root = test_root();
        let global_dir = root.join("global");
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let session = service
            .create_chat_session(
                "opencode".to_string(),
                "Chat".to_string(),
                &workspace.to_string_lossy(),
                None,
            )
            .unwrap();

        assert!(service.list_projects().unwrap().is_empty());
        assert_eq!(service.list_chat_sessions().unwrap()[0].id, session.id);
        // Chat sessions record the plain folder spelling: agent runtimes choke on
        // the verbatim (`\\?\`) form that canonicalize produces.
        assert_eq!(
            session.cwd,
            crate::app_paths::plain_path(&workspace.canonicalize().unwrap().to_string_lossy())
        );
        assert!(!workspace.join(".marionette").exists());
        assert!(global_dir.join("chats/sessions/index.json").is_file());

        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        assert_eq!(restarted.list_chat_sessions().unwrap().len(), 1);
        assert!(!workspace.join(".marionette").exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_fake_chat_project_is_migrated_without_losing_transcript() {
        let root = test_root();
        let global_dir = root.join("global");
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let old_project = service
            .add_project(workspace.to_string_lossy().to_string())
            .unwrap();
        let mut legacy_session = service
            .create_session(
                &old_project.id,
                "opencode".to_string(),
                "Legacy chat".to_string(),
            )
            .unwrap();
        legacy_session.project_id = crate::app_paths::CHAT_PROJECT_ID.to_string();
        fs::write(
            &legacy_session.transcript_path,
            "{\"type\":\"user_message\",\"text\":\"kept\"}\n",
        )
        .unwrap();
        let legacy_index = workspace.join(".marionette/sessions/index.json");
        fs::write(
            &legacy_index,
            serde_json::to_string_pretty(&vec![legacy_session.clone()]).unwrap(),
        )
        .unwrap();
        fs::write(workspace.join(".marionette/handoff.md"), "latest").unwrap();
        let fake_project = Project {
            id: crate::app_paths::CHAT_PROJECT_ID.to_string(),
            name: "聊天".to_string(),
            root_path: workspace.to_string_lossy().to_string(),
            created_at: now_string(),
            last_opened_at: now_string(),
            shelf: None,
        };
        fs::write(
            global_dir.join("projects.json"),
            serde_json::to_string_pretty(&vec![fake_project]).unwrap(),
        )
        .unwrap();

        let restarted = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let chats = restarted.list_chat_sessions().unwrap();
        assert_eq!(chats.len(), 1);
        assert_eq!(chats[0].label, "Legacy chat");
        assert_eq!(restarted.list_projects().unwrap().len(), 0);
        assert!(global_dir
            .join("chats/transcripts")
            .join(format!("{}.jsonl", chats[0].id))
            .is_file());
        assert_eq!(
            fs::read_to_string(global_dir.join("chats/handoff.md")).unwrap(),
            "latest"
        );
        assert!(!workspace.join(".marionette").exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_running_status_is_healed_on_read_and_on_disk() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "opencode".to_string(), "M4".to_string())
            .unwrap();
        service
            .update_session_status(&session.id, "running")
            .unwrap();

        // Restart: nothing is live, so the dialog must come back idle — and the
        // file must be repaired so the next reader sees the same truth.
        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let healed = restarted
            .list_sessions_healed(&project.id, |_| false)
            .unwrap();
        assert_eq!(healed[0].status, "exited");
        assert_eq!(healed[0].recovered_running, Some(true));
        assert_eq!(restarted.list_sessions(&project.id).unwrap()[0].recovered_running, Some(true));
        assert!(healed[0].exited_at.is_some());
        assert_eq!(
            restarted.list_sessions(&project.id).unwrap()[0].status,
            "exited"
        );

        // A session this process really owns keeps its live status.
        restarted
            .update_session_status(&session.id, "running")
            .unwrap();
        let live = restarted
            .list_sessions_healed(&project.id, |_| true)
            .unwrap();
        assert_eq!(live[0].status, "running");
        assert_eq!(live[0].recovered_running, None);
        restarted.update_session_status(&session.id, "waiting").unwrap();
        let idle = restarted.list_sessions_healed(&project.id, |_| false).unwrap();
        assert_eq!(idle[0].status, "exited");
        assert_eq!(idle[0].recovered_running, None);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_lifecycle_rejects_unwritable_layout_before_registering() {
        let root = test_root();
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let blocked = workspace.join(".marionette");
        fs::write(&blocked, b"user data").unwrap();
        let service = StorageService::from_global_dir(root.join("global")).unwrap();
        assert!(service.add_project(workspace.to_string_lossy().into_owned()).is_err());
        assert_eq!(fs::read(&blocked).unwrap(), b"user data");
        assert!(service.list_projects().unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_lifecycle_ids_are_unique_in_a_burst() {
        let ids: std::collections::HashSet<_> =
            (0..1000).map(|_| super::next_session_id(&[])).collect();
        assert_eq!(ids.len(), 1000);
        assert!(ids.iter().all(|id| id.starts_with("session-") && id[8..].parse::<u64>().is_ok()));
    }

    #[test]
    fn project_lifecycle_reopens_with_parent_worker_and_history() {
        let root = test_root();
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let service = StorageService::from_global_dir(root.join("global")).unwrap();
        let path = workspace.to_string_lossy().into_owned();
        let project = service.add_project(path.clone()).unwrap();
        let parent = service.create_session(&project.id, "codex".into(), "Parent".into()).unwrap();
        let worker = service.create_child_session(
            &project.id, &parent.id, "opencode".into(), "Check".into(),
        ).unwrap();
        assert_ne!(parent.id, worker.id);
        fs::write(&parent.transcript_path, b"parent reply\n").unwrap();
        fs::write(&worker.transcript_path, b"worker reply\n").unwrap();
        let index = super::sessions_file(&workspace);
        let before = fs::read(&index).unwrap();
        service.set_project_shelf(&project.id, super::SHELF_LIBRARY).unwrap();
        let again = service.add_project(path.clone()).unwrap();
        assert_eq!(again.shelf.as_deref(), Some(super::SHELF_LOADED));
        assert_eq!(service.list_projects().unwrap().len(), 1);
        service.delete_project(&project.id).unwrap();
        assert!(service.list_projects().unwrap().is_empty());
        let reopened = StorageService::from_global_dir(root.join("global")).unwrap();
        let restored = reopened.add_project(path).unwrap();
        assert_eq!(restored.id, project.id);
        assert_eq!(reopened.list_sessions(&restored.id).unwrap().len(), 1);
        assert_eq!(reopened.list_sessions_all(&restored.id).unwrap().len(), 2);
        assert_eq!(fs::read(&index).unwrap(), before);
        assert_eq!(fs::read(&parent.transcript_path).unwrap(), b"parent reply\n");
        assert_eq!(fs::read(&worker.transcript_path).unwrap(), b"worker reply\n");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn delete_project_removes_from_list_only() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();

        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        assert_eq!(service.list_projects().unwrap().len(), 1);

        service.delete_project(&project.id).unwrap();
        assert!(service.list_projects().unwrap().is_empty());
        // Workspace folder and .marionette data stay on disk.
        assert!(project_dir.is_dir());
        assert!(project_dir.join(".marionette").is_dir());

        fs::remove_dir_all(root).unwrap();
    }

    /// 尾部优先加载 / 向上翻页 / 追加写（2026-10-31 内存压力韧性批）：
    /// 大转录不再整文件过 IPC（窗口化读取），流式落盘不再全量重写（append）。
    #[test]
    fn transcript_window_and_append_semantics() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();
        let service = StorageService::from_global_dir(global_dir).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "opencode".into(), "T".into())
            .unwrap();
        let mk = |i: usize| {
            serde_json::json!({
                "type": "user_message",
                "sessionId": session.id,
                "text": format!("m{i}"),
                "createdAt": "2026-10-31T00:00:00Z"
            })
        };
        let events: Vec<_> = (0..10).map(mk).collect();
        let path = service.transcript_path_for(&session.id).unwrap();
        StorageService::write_transcript_file(&path, &events, None).unwrap();

        // tail 模式：末 3 行 + 全文件行数 + 窗口首行。
        let tail = service
            .load_transcript_window(&session.id, None, 3)
            .unwrap();
        assert_eq!(tail.total_lines, 10);
        assert_eq!(tail.first_line, 7, "尾部窗口的首行 = total - count");
        assert_eq!(tail.events.len(), 3);
        assert_eq!(tail.events[0]["text"], "m7");
        assert_eq!(tail.events[2]["text"], "m9");

        // range 模式：向上翻页 [2, 5)。
        let page = service
            .load_transcript_window(&session.id, Some(2), 3)
            .unwrap();
        assert_eq!(page.first_line, 2);
        assert_eq!(page.events.len(), 3);
        assert_eq!(page.events[0]["text"], "m2");

        // 追加写：文件尾续 2 行，头部原样。
        let extra = vec![mk(10), mk(11)];
        StorageService::append_transcript_file(&path, &extra, None).unwrap();
        let full = service.load_transcript(&session.id).unwrap();
        assert_eq!(full.len(), 12);
        assert_eq!(full[0]["text"], "m0", "append 不动头部");
        assert_eq!(full[11]["text"], "m11");

        // 空行不计行号（与 load_transcript 口径一致，翻页游标才对得齐）：
        // 覆写会话转录为「空行夹有效行」，窗口游标必须跳过空行。
        let body = format!(
            "\n{}\n\n{}\n",
            serde_json::to_string(&mk(0)).unwrap(),
            serde_json::to_string(&mk(1)).unwrap()
        );
        fs::write(&path, body).unwrap();
        let tail = service
            .load_transcript_window(&session.id, None, 1)
            .unwrap();
        assert_eq!(tail.total_lines, 2, "空行不计数");
        assert_eq!(tail.first_line, 1);
        assert_eq!(tail.events[0]["text"], "m1");
    }

    /// P0-2 canonical-writer contract: a replay that starts from a loaded
    /// transcript must append only the new suffix. The frontend owns the
    /// prefix accounting; this pins the storage half -- append never rewrites
    /// or re-emits the prefix, so an arm/flush exactly once cannot duplicate
    /// cards. (A second open with an advanced tee cursor then plans `none`.)
    #[test]
    fn canonical_append_after_load_keeps_prefix_and_adds_only_suffix() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();
        let service = StorageService::from_global_dir(global_dir).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let session = service
            .create_session(&project.id, "opencode".into(), "T".into())
            .unwrap();
        let mk = |i: usize, kind: &str| {
            serde_json::json!({
                "type": kind,
                "sessionId": session.id,
                "text": format!("e{i}"),
                "createdAt": format!("2026-11-27T00:00:{i:02}Z")
            })
        };
        let loaded = vec![mk(0, "user_message"), mk(1, "assistant_message")];
        let path = service.transcript_path_for(&session.id).unwrap();
        StorageService::write_transcript_file(&path, &loaded, None).unwrap();

        // Simulate a reopen: load the canonical tail, then append the replay
        // suffix the frontend computed from the reference-identical prefix.
        let reopened = service.load_transcript(&session.id).unwrap();
        assert_eq!(reopened.len(), 2);
        let replayed_suffix = vec![mk(2, "tool_call"), mk(3, "assistant_message")];
        StorageService::append_transcript_file(&path, &replayed_suffix, None).unwrap();

        let full = service.load_transcript(&session.id).unwrap();
        let texts: Vec<_> = full.iter().filter_map(|e| e["text"].as_str()).collect();
        assert_eq!(texts, vec!["e0", "e1", "e2", "e3"]);
        assert_eq!(full.len(), 4, "prefix is preserved exactly once");

        // A repeated open that sees cursor == max plans `none`: appending an
        // empty suffix must not change the file.
        StorageService::append_transcript_file(&path, &[], None).unwrap();
        assert_eq!(service.load_transcript(&session.id).unwrap().len(), 4);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_refresh_preserves_diverged_local_history_and_retries_failed_writes() {
        let root = test_root();
        let work = root.join("workspace");
        fs::create_dir_all(&work).unwrap();
        let storage = StorageService::from_global_dir(root.join("global")).unwrap();
        let project = storage.add_project(work.to_string_lossy().to_string()).unwrap();
        let id = "ext-codex-source";
        let event = |text: &str| serde_json::json!({
            "type": "user_message", "sessionId": id, "text": text, "createdAt": "2026-08-24T15:52:48Z"
        });
        let sync = |time: &str, events| storage.import_cli_session(
            &project.id, id, "codex", "Existing title", Some("2026-08-24T15:52:48Z"),
            Some(time), Some("source"), events,
        );
        let local = vec![event("A"), event("local continuation")];
        let (kind, session) = sync("2026-08-24T16:00:00Z", local.clone()).unwrap();
        assert_eq!(kind, "added");
        let newer = "2026-08-25T16:00:00Z";
        let result = sync(newer, vec![event("A"), event("unrelated continuation")]);
        assert_eq!(storage.load_transcript(id).unwrap(), local, "lost local continuation");
        assert_ne!(result.unwrap().0, "updated");
        assert_eq!(storage.find_session(id).unwrap().unwrap().last_active_at, session.last_active_at);
        let path = Path::new(&session.transcript_path);
        let saved = path.with_extension("saved");
        fs::rename(path, &saved).unwrap();
        fs::create_dir(path).unwrap();
        let mut extended = local.clone();
        extended.push(event("added"));
        assert!(sync(newer, extended.clone()).is_err());
        assert_eq!(storage.find_session(id).unwrap().unwrap().last_active_at, session.last_active_at);
        fs::remove_dir(path).unwrap();
        fs::rename(saved, path).unwrap();
        assert_eq!(sync(newer, extended.clone()).unwrap().0, "updated");
        assert_eq!(storage.load_transcript(id).unwrap(), extended);
        assert_ne!(sync("2026-08-26T16:00:00Z", vec![]).unwrap().0, "updated");
        assert_eq!(storage.find_session(id).unwrap().unwrap().last_active_at, newer);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_cli_session_is_idempotent_and_skips_newer_local() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();
        let service = StorageService::from_global_dir(global_dir).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let events = vec![serde_json::json!({
            "type": "user_message",
            "sessionId": "ext-grok-aaa",
            "text": "hello",
            "createdAt": "2026-08-24T15:52:48Z"
        })];
        let (kind, session) = service
            .import_cli_session(
                &project.id,
                "ext-grok-aaa",
                "grok-build",
                "Fix the freeze",
                Some("2026-08-24T15:52:48Z"),
                Some("2026-08-24T16:10:48Z"),
                Some("aaa"),
                events.clone(),
            )
            .unwrap();
        assert_eq!(kind, "added");
        assert_eq!(session.label, "Fix the freeze");
        assert_eq!(session.origin.as_deref(), Some("import"));
        assert_eq!(session.native_session_ids, vec!["aaa".to_string()]);
        let loaded = service.load_transcript(&session.id).unwrap();
        assert_eq!(loaded.len(), 1);

        let (kind, _) = service
            .import_cli_session(
                &project.id,
                "ext-grok-aaa",
                "grok-build",
                "Fix the freeze",
                Some("2026-08-24T15:52:48Z"),
                Some("2026-08-24T16:10:48Z"),
                Some("aaa"),
                events.clone(),
            )
            .unwrap();
        assert_eq!(kind, "skipped");
        assert_eq!(service.list_sessions(&project.id).unwrap().len(), 1);

        let local = service
            .create_session(&project.id, "grok-build".into(), "Local dialog".into())
            .unwrap();
        let before = local.last_active_at.clone();
        service
            .remember_native_session_id(&local.id, "native-xyz")
            .unwrap();
        let reloaded = service.find_session(&local.id).unwrap().unwrap();
        assert_eq!(reloaded.native_session_ids, vec!["native-xyz".to_string()]);
        assert_eq!(reloaded.last_active_at, before);
        service
            .remember_native_session_id(&local.id, "native-xyz")
            .unwrap();
        assert_eq!(
            service
                .find_session(&local.id)
                .unwrap()
                .unwrap()
                .native_session_ids
                .len(),
            1
        );

        fs::remove_dir_all(root).unwrap();
    }

    // ── Delivery cursor (2026-12-06) ────────────────────────────────────────

    fn transcript_rows(count: u64) -> Vec<serde_json::Value> {
        (1..=count)
            .map(|n| {
                serde_json::json!({
                    "type": "assistant_message",
                    "sessionId": "s",
                    "text": format!("t{n}"),
                })
            })
            .collect()
    }

    #[test]
    fn cursor_rides_on_the_last_row_of_the_same_write() {
        let path = test_root().join("cursor-write.jsonl");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let rows = transcript_rows(2);
        let cursor = super::TranscriptCursor { seq: 41, run: "run-a" };
        StorageService::write_transcript_file(&path, &rows, Some(cursor)).unwrap();
        let events = StorageService::load_transcript_file(&path, "s").unwrap();
        assert_eq!(events[0].get("appliedSeq"), None, "only the last row is stamped");
        assert_eq!(events[1]["appliedSeq"], 41);
        assert_eq!(events[1]["appliedRun"], "run-a");
        assert_eq!(events[1]["text"], "t2", "the row keeps its own fields");

        // An append moves the stamp: it always describes the file's last row.
        let more = transcript_rows(1);
        StorageService::append_transcript_file(
            &path,
            &more,
            Some(super::TranscriptCursor { seq: 42, run: "run-a" }),
        )
        .unwrap();
        let events = StorageService::load_transcript_file(&path, "s").unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[2]["appliedSeq"], 42);
        assert_eq!(events[1]["appliedSeq"], 41, "rows already written are not rewritten");

        // No cursor given: nothing is stamped, whatever earlier rows carry.
        StorageService::append_transcript_file(&path, &more, None).unwrap();
        let events = StorageService::load_transcript_file(&path, "s").unwrap();
        assert_eq!(events[3].get("appliedSeq"), None);
        fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn cursor_is_read_only_from_the_last_row_of_this_app_run() {
        let this_run = crate::acp::run_id();
        let row = |seq: Option<u64>, run: &str| {
            let mut value = serde_json::json!({ "type": "assistant_message", "sessionId": "s", "text": "x" });
            if let Some(seq) = seq {
                value["appliedSeq"] = serde_json::json!(seq);
                value["appliedRun"] = serde_json::json!(run);
            }
            value
        };
        assert_eq!(super::applied_cursor_of(&[row(Some(7), this_run)]), Some(7));
        assert_eq!(
            super::applied_cursor_of(&[row(Some(7), "an-earlier-run")]),
            None,
            "a cursor from the previous app run belongs to another seq space"
        );
        assert_eq!(
            super::applied_cursor_of(&[row(Some(7), this_run), row(None, this_run)]),
            None,
            "only the last row counts"
        );
        assert_eq!(super::applied_cursor_of(&[row(Some(0), this_run)]), None);
        let prompt = serde_json::json!({"type":"user_message", "text":"first"});
        for (run, expected) in [(this_run, Some(0)), ("other-process", None)] {
            let body = super::serialize_transcript_rows(
                std::slice::from_ref(&prompt),
                Some(super::TranscriptCursor { seq: 0, run }),
            ).unwrap();
            let stored = serde_json::from_str(&body).unwrap();
            assert_eq!(super::applied_cursor_of(&[stored]), expected);
        }
        assert_eq!(super::applied_cursor_of(&[prompt]), None);
        assert_eq!(super::applied_cursor_of(&[]), None);
    }

    #[test]
    fn tail_load_carries_the_cursor_and_a_history_page_does_not() {
        let path = test_root().join("cursor-load.jsonl");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let rows = transcript_rows(5);
        StorageService::write_transcript_file(
            &path,
            &rows,
            Some(super::TranscriptCursor { seq: 9, run: crate::acp::run_id() }),
        )
        .unwrap();
        let tail = StorageService::load_transcript_window_file(&path, "s", None, 3).unwrap();
        assert_eq!((tail.total_lines, tail.first_line), (5, 2));
        assert_eq!(tail.applied_seq, Some(9), "a read that reached the end saw the stamp");
        let page = StorageService::load_transcript_window_file(&path, "s", Some(0), 3).unwrap();
        assert_eq!(page.applied_seq, None, "a page of older history carries no cursor");
        fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn stale_running_is_settled_only_when_the_backend_knows_the_turn_is_over() {
        use super::settled_status;
        assert_eq!(
            settled_status("running", Some(true), Some(false)),
            Some("waiting"),
            "process alive, no prompt awaiting a response"
        );
        assert_eq!(settled_status("running", Some(true), Some(true)), None, "a turn is in flight");
        assert_eq!(
            settled_status("running", Some(false), Some(false)),
            None,
            "a dead process is list_sessions_healed's call"
        );
        assert_eq!(settled_status("running", None, None), None);
        assert_eq!(
            settled_status("running", Some(true), None),
            None,
            "in-flight state unknown: leave it alone"
        );
        for status in ["starting", "waiting", "exited", "error"] {
            assert_eq!(settled_status(status, Some(true), Some(false)), None);
        }
    }

    #[test]
    fn page_load_settles_a_running_dialog_whose_turn_already_ended() {
        let root = test_root();
        let global_dir = root.join("global");
        let project_dir = root.join("workspace");
        fs::create_dir_all(&project_dir).unwrap();
        let service = StorageService::from_global_dir(global_dir.clone()).unwrap();
        let project = service
            .add_project(project_dir.to_string_lossy().to_string())
            .unwrap();
        let ended = service.create_session(&project.id, "opencode".into(), "ended".into()).unwrap();
        let busy = service.create_session(&project.id, "opencode".into(), "busy".into()).unwrap();
        let warming = service.create_session(&project.id, "opencode".into(), "warming".into()).unwrap();
        for session in [&ended, &busy, &warming] {
            service.update_session_status(&session.id, "running").unwrap();
        }

        // Page load. `busy` still has a prompt awaiting its response; `warming`'s
        // process is gone (that one is healed elsewhere, not here).
        let settled = service
            .settle_stale_running(
                &project.id,
                |id| Some(id == ended.id || id == busy.id),
                |id| Some(id == busy.id),
            )
            .unwrap();
        assert_eq!(settled, 1);
        let sessions = service.list_sessions(&project.id).unwrap();
        let status = |id: &str| {
            sessions
                .iter()
                .find(|session| session.id == id)
                .unwrap()
                .status
                .clone()
        };
        assert_eq!(status(&ended.id), "waiting");
        assert_eq!(status(&busy.id), "running");
        assert_eq!(status(&warming.id), "running");

        // Written back: a fresh reader settles only what is still stored as
        // running (`busy` and `warming`), never `ended` again.
        let restarted = StorageService::from_global_dir(global_dir).unwrap();
        let again = restarted
            .settle_stale_running(&project.id, |_| Some(true), |_| Some(false))
            .unwrap();
        assert_eq!(again, 2);
        assert_eq!(
            restarted.settle_stale_running(&project.id, |_| Some(true), |_| Some(false)).unwrap(),
            0,
            "a third pass finds nothing left"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
