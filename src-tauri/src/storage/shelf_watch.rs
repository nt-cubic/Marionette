//! One native, non-recursive watcher for the mounted collection. Group by
//! directory so an atomic rename of index.json cannot orphan a file handle.
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

type Files = BTreeMap<PathBuf, String>;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Invalidation {
    projects: BTreeSet<String>,
    rescan: bool,
    lost: bool,
}

impl Invalidation {
    fn add(&mut self, files: &Files, change: notify::Result<Event>) {
        match change {
            Err(_) => self.lost = true,
            Ok(event) if event.need_rescan() => self.rescan = true,
            Ok(event) if matches!(event.kind, EventKind::Access(_)) => return,
            Ok(event) => {
                for path in event.paths {
                    // Disappearance of the watched directory itself can
                    // terminate a subscription even if its path soon returns.
                    if files
                        .keys()
                        .any(|file| file.parent() == Some(path.as_path()))
                    {
                        self.lost = true;
                        continue;
                    }
                    if !path
                        .file_name()
                        .is_some_and(|name| name.eq_ignore_ascii_case("index.json"))
                    {
                        continue;
                    }
                    if let Some(id) = files.get(&path.with_file_name("index.json")) {
                        self.projects.insert(id.clone());
                    }
                }
            }
        }
        if self.lost || self.rescan {
            self.projects.extend(files.values().cloned());
        }
    }
}

#[derive(Default)]
pub(super) struct Subscriptions {
    watcher: Option<RecommendedWatcher>,
    files: Files,
    unavailable: Vec<String>,
}

impl Subscriptions {
    pub(super) fn sync(
        &mut self,
        app: AppHandle,
        files: Files,
        rearm: bool,
    ) -> Result<Vec<String>, String> {
        if !rearm && files == self.files && self.watcher.is_some() {
            return Ok(self.unavailable.clone());
        }
        if files.is_empty() {
            *self = Self::default();
            return Ok(Vec::new());
        }
        let targets = files.clone();
        let pending = Arc::new(Mutex::new(Invalidation::default()));
        let mut watcher = notify::recommended_watcher(move |event| {
            let mut batch = pending.lock().unwrap_or_else(|e| e.into_inner());
            let empty = batch.projects.is_empty();
            batch.add(&targets, event);
            if !empty || batch.projects.is_empty() {
                return;
            }
            // Nothing runs between bursts. No IPC for log files or one IPC
            // per individual write. A late batch carries identities only.
            let queue = pending.clone();
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                std::thread::sleep(Duration::from_millis(95));
                let dirty = std::mem::take(&mut *queue.lock().unwrap_or_else(|e| e.into_inner()));
                if dirty.lost || dirty.rescan {
                    crate::debug_log::append(
                        "shelf",
                        "warn",
                        "",
                        if dirty.lost {
                            "Session index watch interrupted"
                        } else {
                            "Session index watch requires rescan"
                        },
                        None,
                    );
                }
                let _ = handle.emit_to("main", "shelf-index-invalidated", dirty);
            });
        })
        .map_err(|e| e.to_string())?;
        let mut unavailable = Vec::new();
        for (file, id) in &files {
            if watcher
                .watch(
                    file.parent().unwrap_or(Path::new("")),
                    RecursiveMode::NonRecursive,
                )
                .is_err()
            {
                unavailable.push(id.clone());
            }
        }
        self.watcher = Some(watcher);
        self.files = files;
        self.unavailable = unavailable.clone();
        Ok(unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{Flag, ModifyKind, RenameMode};
    #[test]
    fn ignores_log_and_staging_writes_and_collapses_replaces() {
        let files = Files::from([
            (PathBuf::from("a/index.json"), "a".into()),
            (PathBuf::from("b/index.json"), "b".into()),
        ]);
        let mut pending = Invalidation::default();
        for file in ["a/acp.raw.log", "a/index.json.bak", "a/tmp", "b/foo.json"] {
            pending.add(&files, Ok(Event::new(EventKind::Any).add_path(file.into())));
        }
        assert!(pending.projects.is_empty());
        for _ in 0..100 {
            pending.add(
                &files,
                Ok(
                    Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
                        .add_path("a/tmp".into())
                        .add_path("a/INDEX.JSON".into()),
                ),
            );
        }
        assert_eq!(pending.projects, BTreeSet::from(["a".to_string()]));
        assert!(!pending.lost && !pending.rescan);
    }

    #[test]
    fn lost_events_invalidate_every_registered_root() {
        let files = Files::from([
            (PathBuf::from("a/index.json"), "a".into()),
            (PathBuf::from("b/index.json"), "b".into()),
        ]);
        let mut pending = Invalidation::default();
        pending.add(
            &files,
            Ok(Event::new(EventKind::Other).set_flag(Flag::Rescan)),
        );
        assert_eq!(pending.projects.len(), 2);
        assert!(pending.rescan && !pending.lost);
        let mut lost = Invalidation::default();
        lost.add(&files, Err(notify::Error::generic("test error")));
        assert_eq!(lost.projects, pending.projects);
        assert!(lost.lost);
    }
}
