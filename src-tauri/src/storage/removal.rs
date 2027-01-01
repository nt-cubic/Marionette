//! Read-only review for removing a project from the list. Never repair,
//! initialize or migrate an index here. No operation deletes workspace files.
use super::{atomic::read_index_snapshot, Project, Session, StorageService};
use crate::app_paths::{plain_path, CHAT_PROJECT_ID, DIR_NAME, LEGACY_DIR_NAME};
use crate::AppState;
use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;

const BUSY: &str = "project_session_busy";
const UNKNOWN: &str = "project_review_unavailable";
const CHANGED: &str = "project_review_changed";
const LIMIT: Duration = Duration::from_secs(300);

#[derive(Default)]
pub(crate) struct Reviews {
    next: AtomicU64,
    pending: Mutex<HashMap<u64, Review>>,
}

impl Reviews {
    // Normal dialog close releases the watch immediately. Reconciliation also
    // sweeps abandoned previews after a renderer reload or crash.
    pub(super) fn expire(&self) {
        if let Ok(mut items) = self.pending.lock() {
            items.retain(|_, r| r.started.elapsed() < LIMIT);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    ticket: u64,
    root_path: String,
    conversations: usize,
    archived: usize,
    workers: usize,
}

#[derive(PartialEq, Eq)]
struct Members {
    ids: Vec<String>,
    archived: usize,
    workers: usize,
}

struct Review {
    project: Project,
    members: Members,
    root: PathBuf,
    version: Arc<()>,
    started: Instant,
    dirty: Arc<AtomicBool>,
    _watcher: notify::RecommendedWatcher,
}

fn registered(storage: &StorageService, id: &str) -> Result<Project, String> {
    if id == CHAT_PROJECT_ID {
        return Err(UNKNOWN.into());
    }
    let rows: Vec<Project> = read_index_snapshot(&storage.projects_file, "projects")
        .map_err(|_| UNKNOWN)?
        .ok_or(UNKNOWN)?;
    let mut found = rows.into_iter().filter(|r| r.id == id);
    let mut project = found.next().ok_or(UNKNOWN)?;
    if found.next().is_some() {
        return Err(UNKNOWN.into());
    }
    project.root_path = plain_path(&project.root_path);
    Ok(project)
}

fn members(root: &Path, project: &Project) -> Result<Members, String> {
    // project_dir() can rename a legacy directory. This view is observational.
    let data = root.join(DIR_NAME);
    if !data.is_dir() {
        return Err(UNKNOWN.into());
    }
    let path = super::live_shelf::index_path(root);
    let rows: Vec<Session> = read_index_snapshot(&path, "sessions")
        .map_err(|_| UNKNOWN)?
        .ok_or(UNKNOWN)?;
    let mut result = Members {
        ids: Vec::with_capacity(rows.len()),
        archived: 0,
        workers: 0,
    };
    for row in rows {
        if row.id.is_empty() || row.project_id != project.id {
            return Err(UNKNOWN.into());
        }
        if matches!(row.status.as_str(), "starting" | "running") {
            return Err(BUSY.into());
        }
        if row
            .parent_session_id
            .as_ref()
            .is_some_and(|p| !p.is_empty())
        {
            result.workers += 1;
        } else if row.presentation.is_some_and(|p| p.state == "archived") {
            result.archived += 1;
        }
        result.ids.push(row.id);
    }
    result.ids.sort_unstable();
    if result.ids.windows(2).any(|pair| pair[0] == pair[1]) || !data.is_dir() {
        return Err(UNKNOWN.into());
    }
    Ok(result)
}

// Treat lost events as changes. Internal transcript/draft flushes are
// expected, so re-read their session index separately at confirmation.
fn changed(root: &Path, result: notify::Result<Event>) -> bool {
    let Ok(event) = result else { return true };
    if event.need_rescan() || event.paths.is_empty() {
        return true;
    }
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    event.paths.iter().any(|path| {
        let Ok(relative) = path.strip_prefix(root) else {
            return true;
        };
        if relative.as_os_str().is_empty() {
            return !matches!(event.kind, EventKind::Modify(_));
        }
        !relative.starts_with(DIR_NAME) && !relative.starts_with(LEGACY_DIR_NAME)
    })
}

fn idle(state: &AppState, members: &Members) -> Result<(), String> {
    if members
        .ids
        .iter()
        .any(|id| state.acp.prompt_in_flight(id) == Some(true))
    {
        return Err(BUSY.into());
    }
    if state.acp.has_project_commands(&members.ids)? {
        return Err(BUSY.into());
    }
    Ok(())
}

impl Review {
    fn begin(storage: &Mutex<StorageService>, id: &str) -> Result<Self, String> {
        let (project, version) = {
            let service = storage.lock().map_err(|_| UNKNOWN)?;
            let project = registered(&service, id)?;
            let version = service.shelf_reads.token(Path::new(&project.root_path));
            (project, version)
        };
        let root = PathBuf::from(
            crate::workspace_access::canonical(Path::new(&project.root_path))
                .map_err(|_| UNKNOWN)?,
        );
        let dirty = Arc::new(AtomicBool::new(false));
        let mark = dirty.clone();
        let watched = root.clone();
        let mut watcher = notify::recommended_watcher(move |event| {
            if changed(&watched, event) {
                mark.store(true, Ordering::Release);
            }
        })
        .map_err(|_| UNKNOWN)?;
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|_| UNKNOWN)?;
        let rows = members(&root, &project)?;
        Ok(Self {
            project,
            root,
            members: rows,
            version,
            started: Instant::now(),
            dirty,
            _watcher: watcher,
        })
    }

    fn check(&self) -> Result<(), String> {
        if self.started.elapsed() > LIMIT || self.dirty.load(Ordering::Acquire) {
            return Err(CHANGED.into());
        }
        let current = crate::workspace_access::canonical(Path::new(&self.project.root_path))
            .map_err(|_| UNKNOWN)?;
        if self.root != Path::new(&current) || members(&self.root, &self.project)? != self.members {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn commit(&self, storage: &Mutex<StorageService>) -> Result<(), String> {
        self.check()?;
        let service = storage.lock().map_err(|_| UNKNOWN)?;
        let project = registered(&service, &self.project.id)?;
        if project.root_path != self.project.root_path
            || project.created_at != self.project.created_at
            || !Arc::ptr_eq(
                &service.shelf_reads.token(Path::new(&project.root_path)),
                &self.version,
            )
            || self.dirty.load(Ordering::Acquire)
        {
            return Err(CHANGED.into());
        }
        service.delete_project(&project.id)
    }
}

#[tauri::command(async)]
pub(crate) fn preview_project_removal(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Preview, String> {
    let review = Review::begin(&state.storage, &project_id)?;
    idle(&state, &review.members)?;
    let ticket = state.reviews.next.fetch_add(1, Ordering::Relaxed) + 1;
    let result = Preview {
        ticket,
        root_path: review.project.root_path.clone(),
        conversations: review.members.ids.len() - review.members.workers,
        archived: review.members.archived,
        workers: review.members.workers,
    };
    state.reviews.expire();
    let mut pending = state.reviews.pending.lock().map_err(|_| UNKNOWN)?;
    if pending.len() >= 8 {
        return Err(UNKNOWN.into());
    }
    pending.insert(ticket, review);
    Ok(result)
}

#[tauri::command(async)]
pub(crate) fn cancel_project_removal(ticket: u64, state: State<'_, AppState>) {
    let _review = state
        .reviews
        .pending
        .lock()
        .ok()
        .and_then(|mut p| p.remove(&ticket));
}

#[tauri::command(async)]
pub(crate) fn delete_project(
    project_id: String,
    ticket: u64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("delete_project");
    let review = state
        .reviews
        .pending
        .lock()
        .map_err(|_| UNKNOWN)?
        .remove(&ticket)
        .ok_or(CHANGED)?;
    if review.project.id != project_id {
        return Err(CHANGED.into());
    }
    review.check()?;
    state.acp.with_idle_launches(&review.members.ids, || {
        idle(&state, &review.members)?;
        for id in &review.members.ids {
            state.acp.stop_if_idle(id)?;
        }
        review.commit(&state.storage)
    })?;
    for id in &review.members.ids {
        crate::window_support::note_transcript_save(id, true);
    }
    crate::model_bridge::mark_unlisted(review.members.ids.into_iter());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, Flag};
    use std::fs;

    fn workspace() -> (PathBuf, Mutex<StorageService>, Project) {
        let root = super::super::tests::test_root();
        let dir = root.join("同名 项目");
        fs::create_dir_all(&dir).unwrap();
        let service = StorageService::from_global_dir(root.join("global")).unwrap();
        let project = service
            .add_project(dir.to_string_lossy().into_owned())
            .unwrap();
        (root, Mutex::new(service), project)
    }

    #[test]
    fn review_never_migrates_or_recovers_a_broken_index() {
        let (root, storage, p) = workspace();
        let dir = Path::new(&p.root_path);
        let path = super::super::live_shelf::index_path(dir);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{").unwrap();
        fs::write(path.with_extension("json.bak"), "[]").unwrap();
        assert!(Review::begin(&storage, &p.id).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{");
        assert!(!path.with_extension("json.corrupt").exists());
        fs::rename(dir.join(DIR_NAME), dir.join(LEGACY_DIR_NAME)).unwrap();
        assert!(Review::begin(&storage, &p.id).is_err());
        assert!(!dir.join(DIR_NAME).exists());
        assert!(dir.join(LEGACY_DIR_NAME).exists());
        assert!(registered(&storage.lock().unwrap(), &p.id).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn readding_the_same_path_and_expired_reviews_cannot_remove_a_project() {
        let (root, storage, p) = workspace();
        let old = Review::begin(&storage, &p.id).unwrap();
        {
            let store = storage.lock().unwrap();
            store.delete_project(&p.id).unwrap();
            let new = store.add_project(p.root_path.clone()).unwrap();
            assert_eq!(new.id, p.id);
        }
        assert!(old.commit(&storage).is_err());
        drop(old);
        let mut expired = Review::begin(&storage, &p.id).unwrap();
        expired.started -= LIMIT + Duration::from_millis(1);
        assert!(expired.commit(&storage).is_err());
        let reviews = Reviews::default();
        reviews.pending.lock().unwrap().insert(1, expired);
        reviews.expire();
        assert!(reviews.pending.lock().unwrap().is_empty());
        assert!(registered(&storage.lock().unwrap(), &p.id).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn review_rejects_lost_events_and_distinguishes_internal_flushes() {
        let root = Path::new("project");
        let create =
            |name: &str| Event::new(EventKind::Create(CreateKind::File)).add_path(root.join(name));
        assert!(!changed(root, Ok(create(".marionette/transcripts/file"))));
        assert!(changed(root, Ok(create("src/nested/file"))));
        assert!(changed(root, Ok(create(".marionette-extra/file"))));
        assert!(changed(
            root,
            Ok(create(".marionette/index.json").set_flag(Flag::Rescan))
        ));
        assert!(changed(root, Err(notify::Error::generic("overflow"))));
    }
}
