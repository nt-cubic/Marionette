//! Read-only, main-window reconciliation of session lists. Never invoke CLI
//! import, transcript hydration, backup recovery or process healing here.
use super::{atomic, Project, Session, StorageService};
use crate::{app_paths::CHAT_PROJECT_ID, AppState};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(windows)]
#[path = "shelf_watch.rs"]
mod watch;

#[derive(Default)]
pub(crate) struct Subscriptions {
    #[cfg(windows)]
    inner: Mutex<watch::Subscriptions>,
}

const MISSING: &str = "missing";
// A stable reason lets the shelf explain a conflict without leaking a raw path.
const CONFLICT: &str = "session-index-conflict";

pub(super) fn revision(file: &Path) -> Result<String, String> {
    match std::fs::metadata(file) {
        Ok(m) => {
            let nanos = |time: std::io::Result<std::time::SystemTime>| {
                time.ok()
                    .and_then(|v| v.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0)
            };
            Ok(format!(
                "{}-{}-{}",
                m.len(),
                nanos(m.modified()),
                nanos(m.created())
            ))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(MISSING.into()),
        Err(e) => Err(format!("Session index metadata: {e}")),
    }
}

// Do not use project_dir here. That helper can migrate a legacy directory.
// Only normal, deliberate opens may touch the project layout.
pub(super) fn index_path(root: &Path) -> PathBuf {
    root.join(crate::app_paths::DIR_NAME)
        .join("sessions/index.json")
}

// The renderer supplies identities, never directories to watch. The catalog
// lives on the local app drive. Project disks are accessed outside the lock.
fn registered(store: &StorageService, ids: &[String]) -> Result<BTreeMap<PathBuf, String>, String> {
    let mut result = BTreeMap::new();
    let wanted: HashSet<_> = ids.iter().map(String::as_str).collect();
    if wanted.contains(CHAT_PROJECT_ID) {
        result.insert(
            store.chat_data_dir().join("sessions/index.json"),
            CHAT_PROJECT_ID.into(),
        );
    }
    if result.len() == wanted.len() {
        return Ok(result);
    }
    let projects: Vec<Project> = atomic::read_index_snapshot(&store.projects_file, "projects")?
        .ok_or("Project list unavailable")?;
    let mut found = HashSet::new();
    for project in projects {
        if project.id != CHAT_PROJECT_ID && wanted.contains(project.id.as_str()) {
            let file = index_path(Path::new(&project.root_path));
            if !found.insert(project.id.clone()) || result.insert(file, project.id).is_some() {
                return Err(CONFLICT.into());
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn watch_session_indexes(
    window: WebviewWindow,
    app: AppHandle,
    project_ids: Vec<String>,
    rearm: bool,
) -> Result<Vec<String>, String> {
    if window.label() != "main" {
        return Err("Main window only".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.reviews.expire();
        let files = {
            let store = state.storage.lock().map_err(|_| "Storage unavailable")?;
            registered(&store, &project_ids)?
        };
        #[cfg(windows)]
        {
            let watches = app.state::<Subscriptions>();
            let mut subscriptions = watches
                .inner
                .lock()
                .map_err(|_| "Session watcher unavailable")?;
            subscriptions.sync(app.clone(), files, rearm)
        }
        #[cfg(not(windows))]
        {
            let _ = rearm;
            Ok(files.into_values().collect())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inspection {
    revision: String,
    // None means unchanged. An empty array is a verified empty collection.
    sessions: Option<Vec<Session>>,
}

fn inspect(
    storage: &Mutex<StorageService>,
    project_id: &str,
    root: &str,
    since: Option<String>,
    force: bool,
    live: impl Fn(&str) -> bool,
) -> Result<Inspection, String> {
    let lock = || {
        storage
            .lock()
            .map_err(|_| "Storage unavailable".to_string())
    };
    let (global, file, baseline, token) = {
        let store = lock()?;
        let file = registered(&store, &[project_id.to_string()])?
            .into_keys()
            .next()
            .ok_or(CONFLICT)?;
        if (project_id == CHAT_PROJECT_ID && !root.is_empty())
            || (project_id != CHAT_PROJECT_ID && file != index_path(Path::new(root)))
        {
            return Err(CONFLICT.into());
        }
        let known = since.or_else(|| {
            store
                .shelf_reads
                .initial
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&file)
                .cloned()
        });
        let token = store.shelf_reads.token(Path::new(root));
        (store.global_dir().to_owned(), file, known, token)
    };
    let stamp = revision(&file)?;
    if stamp == MISSING {
        if baseline.as_deref().is_some_and(|s| s != MISSING)
            || (project_id != CHAT_PROJECT_ID && !Path::new(root).is_dir())
        {
            return Err("Session index unavailable".into());
        }
        // The first session has not been created yet. Never fabricate an
        // empty snapshot for a disappeared index, even after a lost event.
        return Ok(Inspection {
            revision: stamp,
            sessions: None,
        });
    }
    if !force && baseline.as_deref() == Some(&stamp) {
        return Ok(Inspection {
            revision: stamp,
            sessions: None,
        });
    }

    let mut rows: Vec<Session> =
        atomic::read_index_snapshot(&file, "sessions")?.ok_or("Session index is incomplete")?;
    let mut ids = HashSet::new();
    if rows
        .iter()
        .any(|s| s.project_id != project_id || s.id.is_empty() || !ids.insert(s.id.as_str()))
    {
        return Err(CONFLICT.into());
    }
    rows.retain(super::top_level);
    for row in &mut rows {
        if super::claims_live(row) && !live(&row.id) {
            row.status = "exited".into();
            row.process_id = None;
        }
    }
    crate::spaces::attach_memberships(&global, project_id, &mut rows);
    if revision(&file)? != stamp
        || !Arc::ptr_eq(&token, &lock()?.shelf_reads.token(Path::new(root)))
    {
        return Err("Session index changed during read".into());
    }
    Ok(Inspection {
        revision: stamp,
        sessions: Some(rows),
    })
}

#[tauri::command]
pub(crate) async fn inspect_session_index(
    window: WebviewWindow,
    app: AppHandle,
    project_id: String,
    root: String,
    since: Option<String>,
    force: bool,
) -> Result<Inspection, String> {
    if window.label() != "main" {
        return Err("Main window only".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        inspect(&state.storage, &project_id, &root, since, force, |id| {
            state.acp.is_live(id)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> (PathBuf, Mutex<StorageService>, Project, Session) {
        let root = super::super::tests::test_root();
        let project_dir = root.join("app");
        fs::create_dir_all(&project_dir).unwrap();
        let storage = StorageService::from_global_dir(root.join("profile")).unwrap();
        let project = storage
            .add_project(project_dir.to_string_lossy().into_owned())
            .unwrap();
        let row = storage
            .create_session(&project.id, "codex".into(), "Initial".into())
            .unwrap();
        (root, Mutex::new(storage), project, row)
    }

    #[test]
    fn startup_stamp_and_read_only_inspections() {
        let (dir, storage, p, mut row) = fixture();
        let file = index_path(Path::new(&p.root_path));
        let read = |since, force| inspect(&storage, &p.id, &p.root_path, since, force, |_| false);
        super::super::shelf::list(&storage, &p.id, |_| false).unwrap();
        let first = read(None, false).unwrap();
        assert!(first.sessions.is_none());
        row.status = "running".into();
        row.process_id = Some(999);
        row.label = "Edited from a different window".into();
        let mut child = row.clone();
        child.id = "child".into();
        child.parent_session_id = Some(row.id.clone());
        let raw = serde_json::to_vec(&[row, child]).unwrap();
        fs::write(&file, &raw).unwrap();
        let next = read(None, false).unwrap();
        let rows = next.sessions.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].label, "Edited from a different window");
        assert_eq!(rows[0].status, "exited");
        assert_eq!(rows[0].process_id, None);
        assert_eq!(fs::read(&file).unwrap(), raw);
        assert!(read(Some(next.revision.clone()), false)
            .unwrap()
            .sessions
            .is_none());
        assert!(read(Some(next.revision.clone()), true)
            .unwrap()
            .sessions
            .is_some());
        fs::remove_file(&file).unwrap();
        assert!(read(Some(next.revision), true).is_err());
        fs::write(&file, "[]").unwrap();
        assert!(read(None, true).unwrap().sessions.unwrap().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn invalid_roots_and_incomplete_or_conflicting_indexes_never_trigger_repair() {
        let (dir, storage, p, mut row) = fixture();
        let file = index_path(Path::new(&p.root_path));
        let legacy = dir.join(crate::app_paths::LEGACY_DIR_NAME);
        fs::create_dir_all(&legacy).unwrap();
        assert!(
            inspect(&storage, &p.id, &dir.to_string_lossy(), None, true, |_| {
                false
            })
            .is_err()
        );
        assert!(legacy.is_dir());
        let read = || inspect(&storage, &p.id, &p.root_path, None, true, |_| false);
        fs::write(&file, "[{").unwrap();
        assert!(read().is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "[{");
        assert!(!file.with_extension("json.corrupt").exists());
        fs::write(&file, serde_json::to_vec(&[&row, &row]).unwrap()).unwrap();
        assert!(read().is_err());
        row.project_id = CHAT_PROJECT_ID.into();
        fs::write(&file, serde_json::to_vec(&[row]).unwrap()).unwrap();
        assert_eq!(read().unwrap_err(), CONFLICT);
        let catalog = storage.lock().unwrap().projects_file.clone();
        let mut other = p.clone();
        other.root_path = dir.to_string_lossy().into_owned();
        fs::write(catalog, serde_json::to_vec(&[&p, &other]).unwrap()).unwrap();
        assert_eq!(read().unwrap_err(), CONFLICT);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn local_writes_discard_a_pending_inspection() {
        let (dir, storage, p, mut row) = fixture();
        row.status = "running".into();
        storage.lock().unwrap().save_session(&row).unwrap();
        let answer = inspect(&storage, &p.id, &p.root_path, None, true, |_| {
            let store = storage.try_lock().expect("session read held storage lock");
            store.shelf_reads.invalidate(Path::new(&p.root_path));
            true
        });
        assert!(answer.is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
