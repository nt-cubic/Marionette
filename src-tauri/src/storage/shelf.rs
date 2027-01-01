//! Read a normal session index without keeping every other project waiting.
//! A snapshot can only be displayed. Recovery, stale-status repair and every
//! mutation re-read under the original storage lock, never writing a snapshot.
use super::{atomic, sessions_file, Project, Session, StorageService};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Shared token for overlapping readers of a registered path. No session data
/// is cached. Writers invalidate the token before releasing the storage lock.
#[derive(Default)]
pub(super) struct ShelfReads {
    tokens: Mutex<HashMap<PathBuf, Arc<()>>>,
    // Close the gap between the ordinary startup read and installation of
    // the directory watch without fetching every session a second time.
    pub(super) initial: Mutex<HashMap<PathBuf, String>>,
}

impl ShelfReads {
    pub(super) fn token(&self, path: &Path) -> Arc<()> {
        let mut tokens = self.tokens.lock().unwrap_or_else(|e| e.into_inner());
        tokens.entry(path.to_owned()).or_default().clone()
    }

    pub(super) fn invalidate(&self, path: &Path) {
        self.tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(path);
    }

    pub(super) fn invalidate_all(&self) {
        self.tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.initial
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }
}

fn snapshot(project: &Project) -> Result<Option<Vec<Session>>, String> {
    let root = Path::new(&project.root_path);
    if !root.is_dir() {
        return Err(format!("Unavailable project: {}", project.name));
    }
    let rows: Option<Vec<Session>> = atomic::read_index_snapshot(&sessions_file(root), "sessions")?;
    // A disappearing mount must not turn a missing index into a new project.
    if rows.as_ref().is_some_and(Vec::is_empty) && !root.is_dir() {
        return Err(format!("Unavailable project: {}", project.name));
    }
    Ok(rows)
}

pub(crate) fn list(
    storage: &Mutex<StorageService>,
    project_id: &str,
    is_live: impl Fn(&str) -> bool,
) -> Result<(PathBuf, Vec<Session>), String> {
    list_with(storage, project_id, is_live, snapshot)
}

fn list_with(
    storage: &Mutex<StorageService>,
    project_id: &str,
    is_live: impl Fn(&str) -> bool,
    read: impl FnOnce(&Project) -> Result<Option<Vec<Session>>, String>,
) -> Result<(PathBuf, Vec<Session>), String> {
    let lock = || {
        storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())
    };
    let (global, project, token) = {
        let store = lock()?;
        let global = store.global_dir().to_owned();
        if project_id == crate::app_paths::CHAT_PROJECT_ID {
            let file = store.chat_data_dir().join("sessions/index.json");
            let before = super::live_shelf::revision(&file);
            let rows = store.list_sessions_healed(project_id, is_live)?;
            if let Ok(stamp) = before {
                store
                    .shelf_reads
                    .initial
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(file, stamp);
            }
            return Ok((global, rows));
        }
        let project = store.project_by_id(project_id)?;
        let token = store.shelf_reads.token(Path::new(&project.root_path));
        (global, project, token)
    };

    let file = sessions_file(Path::new(&project.root_path));
    let before = super::live_shelf::revision(&file);
    let candidate = read(&project)?;
    let store = lock()?;
    let current = store.project_by_id(project_id)?;
    if current.root_path != project.root_path {
        return Err("Project folder changed during session read".into());
    }
    if let Some(mut rows) = candidate {
        let token_now = store.shelf_reads.token(Path::new(&current.root_path));
        if Arc::ptr_eq(&token, &token_now)
            && !rows
                .iter()
                .any(|s| super::claims_live(s) && !is_live(&s.id))
        {
            if let Ok(stamp) = before {
                store
                    .shelf_reads
                    .initial
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(file, stamp);
            }
            rows.retain(super::top_level);
            return Ok((global, rows));
        }
    }

    // A writer won the race, a backup is needed or the persisted status is
    // stale. The ordinary serialized path is the sole authority in all cases.
    Ok((global, store.list_sessions_healed(project_id, is_live)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn workspace() -> (PathBuf, Mutex<StorageService>, Project, Session) {
        let root = super::super::tests::test_root();
        let dir = root.join("project");
        fs::create_dir_all(&dir).unwrap();
        let service = StorageService::from_global_dir(root.join("profile")).unwrap();
        let project = service
            .add_project(dir.to_string_lossy().into_owned())
            .unwrap();
        let row = service
            .create_session(&project.id, "codex".into(), "Initial".into())
            .unwrap();
        (root, Mutex::new(service), project, row)
    }

    #[test]
    fn no_process_can_need_cold_settle_on_a_new_service() {
        let acp = crate::acp::AcpService::new();
        assert!(acp.live_projects_for_settle().unwrap().is_empty());
    }

    #[test]
    fn slow_read_allows_another_project_and_rejects_outdated_rows() {
        let (root, state, project, mut row) = workspace();
        let other = root.join("other");
        fs::create_dir_all(&other).unwrap();
        let second = state
            .lock()
            .unwrap()
            .add_project(other.to_string_lossy().into_owned())
            .unwrap();
        let (_, rows) = list_with(
            &state,
            &project.id,
            |_| false,
            |p| {
                let stale = snapshot(p)?;
                // Simulate a paused read. Even another project write must be possible here.
                let store = state
                    .try_lock()
                    .expect("snapshot held the global storage lock");
                store.create_session(&second.id, "codex".into(), "Other".into())?;
                drop(store);
                assert_eq!(list(&state, &second.id, |_| false)?.1[0].label, "Other");
                row.label = "Edited concurrently".into();
                state.lock().unwrap().save_session(&row)?;
                Ok(stale)
            },
        )
        .unwrap();
        assert_eq!(rows[0].label, "Edited concurrently");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn removal_during_shelf_read_cannot_revive_a_project() {
        let (root, state, project, _) = workspace();
        let result = list_with(
            &state,
            &project.id,
            |_| false,
            |p| {
                let stale = snapshot(p)?;
                state.lock().unwrap().delete_project(&project.id)?;
                Ok(stale)
            },
        );
        assert!(result.is_err());
        assert!(state.lock().unwrap().list_projects().unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_process_healing_and_corrupt_index_recovery_still_use_locked_storage() {
        let (root, state, project, mut row) = workspace();
        row.status = "running".into();
        state.lock().unwrap().save_session(&row).unwrap();
        assert_eq!(
            list(&state, &project.id, |_| true).unwrap().1[0].status,
            "running"
        );
        assert_eq!(
            list(&state, &project.id, |_| false).unwrap().1[0].status,
            "exited"
        );
        let file = sessions_file(Path::new(&project.root_path));
        assert_eq!(snapshot(&project).unwrap().unwrap()[0].status, "exited");
        // A different schema must never be overwritten by a v1 backup.
        fs::write(&file, r#"{"future":[]}"#).unwrap();
        assert!(list(&state, &project.id, |_| false).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"future":[]}"#);
        // A truncated array, by contrast, is a recoverable syntax failure.
        fs::write(&file, "[{").unwrap();
        assert!(snapshot(&project).unwrap().is_none());
        assert_eq!(fs::read_to_string(&file).unwrap(), "[{");
        assert_eq!(
            list(&state, &project.id, |_| false).unwrap().1[0].id,
            row.id
        );
        assert!(file.with_extension("json.corrupt").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
