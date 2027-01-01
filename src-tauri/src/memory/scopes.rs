//! The legacy global JSON and private group TOML never share a write target.
//! An older binary can continue to read its own file without broadcasting a
//! newly saved project or group note. Unknown ownership never becomes global.
use super::{load_at, refresh, save_at, MemoryEntry, MemoryStore, ScanHit, MEMORY_LOCK};
use crate::models::Project;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

const AUTO: &str = "import-claude-auto-";
pub(super) fn local_id(id: &str) -> bool {
    id.starts_with("scoped-") || id.starts_with(AUTO)
}

fn invalid() -> String {
    crate::ts!(
        "项目记忆格式有误。已保留原文件，请检查用户目录里的 .marionette/memory/scoped.toml。",
        "Project memory could not be read. The file was preserved. Check .marionette/memory/scoped.toml in your home folder."
    )
}

fn check(store: &MemoryStore) -> Result<(), String> {
    let mut ids = BTreeSet::new();
    if store.version != 1 {
        return Err(invalid());
    }
    for e in &store.entries {
        let auto = e.source == "claude-auto";
        if !local_id(&e.id)
            || !ids.insert(&e.id)
            || e.id.starts_with(AUTO) != auto
            || (e.id.starts_with("scoped-space-") && e.space_id.is_none())
            || (e.id.starts_with("scoped-project-") && e.space_id.is_some())
            || (!auto && e.project_id.as_deref().map_or(true, str::is_empty))
            || (auto && (e.space_id.is_some() || e.origin_path.is_none()))
            || e.space_id.as_deref() == Some("")
        {
            return Err(invalid());
        }
    }
    Ok(())
}

fn read(path: &Path) -> Result<MemoryStore, String> {
    let store = crate::storage::read_private_record(
        path,
        |bytes| {
            let raw = std::str::from_utf8(bytes).map_err(|_| invalid())?;
            let store = toml::from_str(raw).map_err(|_| invalid())?;
            check(&store)?;
            Ok(store)
        },
        |_| invalid(),
    )?;
    Ok(store.unwrap_or_else(MemoryStore::fresh))
}

fn save(path: &Path, store: &MemoryStore) -> Result<(), String> {
    check(store)?;
    let body = toml::to_string_pretty(store).map_err(|_| invalid())?;
    crate::storage::write_private_record(path, &body)
}

pub(super) fn change<T>(
    global: &Path,
    edit: impl FnOnce(&mut MemoryStore) -> Result<T, String>,
) -> Result<T, String> {
    let path = global.with_file_name("scoped.toml");
    let _guard = MEMORY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut store = read(&path)?;
    let result = edit(&mut store)?;
    save(&path, &store)?;
    Ok(result)
}

fn key(path: &str) -> String {
    let clean = path.trim_end_matches(['/', '\\']);
    let slug: String = clean
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .collect();
    if cfg!(windows) {
        slug.to_ascii_lowercase()
    } else {
        slug
    }
}

fn owners(projects: &[Project]) -> BTreeMap<String, Option<String>> {
    // Claude's directory encoding is lossy. D:\a-b and D:\a\b collide.
    // Do not use a display name, a prefix, or the first project in a tie.
    let mut lookup = BTreeMap::new();
    for project in projects {
        if project.id == crate::app_paths::CHAT_PROJECT_ID || project.root_path.trim().is_empty() {
            continue;
        }
        lookup
            .entry(key(&crate::app_paths::plain_path(&project.root_path)))
            .and_modify(|previous| *previous = None)
            .or_insert_with(|| Some(project.id.clone()));
    }
    lookup
}

fn owner<'a>(
    entry: &MemoryEntry,
    by_slug: &'a BTreeMap<String, Option<String>>,
) -> Option<&'a str> {
    let slug = entry.id.strip_prefix(AUTO)?;
    if slug.is_empty() || !slug.bytes().all(|c| c == b'-' || c.is_ascii_alphanumeric()) {
        return None;
    }
    let name = if cfg!(windows) {
        slug.to_ascii_lowercase()
    } else {
        slug.to_string()
    };
    by_slug.get(&name)?.as_deref()
}

/// Only the live scan authorizes using an external project file. If a drive
/// is offline, preserve both the local copy and its opt-out, but do not inject it.
pub(super) fn merge(
    path: &Path,
    hits: &[ScanHit],
    projects: &[Project],
) -> Result<MemoryStore, String> {
    let local_path = path.with_file_name("scoped.toml");
    let _guard = MEMORY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut global = load_at(path)?;
    let mut local = read(&local_path)?;
    let real = hits
        .iter()
        .filter(|h| h.source == "claude-auto")
        .collect::<Vec<_>>();
    let live: BTreeSet<_> = real.iter().map(|h| h.stable_id.as_str()).collect();
    let mut changed = false;
    // Bring over historical opt-outs only when the matching source still
    // exists. Never publish the new, scoped copies back to the legacy file.
    for old in global
        .entries
        .iter()
        .filter(|e| e.source == "claude-auto" && e.id.starts_with(AUTO))
    {
        if live.contains(old.id.as_str())
            && old.origin_path.is_some()
            && !local.entries.iter().any(|e| e.id == old.id)
        {
            local.entries.push(old.clone());
            changed = true;
        }
    }
    if refresh(
        &mut global,
        hits.iter().filter(|h| h.source != "claude-auto"),
    ) {
        save_at(path, &global)?;
    }
    global.entries.retain(|e| {
        e.source != "claude-auto"
            && !local_id(&e.id)
            && e.project_id.is_none()
            && e.space_id.is_none()
    });
    changed |= refresh(&mut local, real);
    let by_slug = owners(projects);
    for entry in &mut local.entries {
        if entry.source != "claude-auto" {
            continue;
        }
        let id = owner(entry, &by_slug);
        if entry.project_id.is_none() && id.is_some() {
            entry.project_id = id.map(str::to_owned);
            changed = true;
        }
    }
    if changed {
        save(&local_path, &local)?;
    }
    for mut entry in local.entries {
        if entry.source == "claude-auto" {
            if !live.contains(entry.id.as_str()) {
                continue;
            }
            // If a colliding project arrived later, quarantine the projection
            // but keep the original owner on disk to prevent silent reassignment.
            if owner(&entry, &by_slug) != entry.project_id.as_deref() {
                entry.project_id = None;
            }
        }
        global.entries.push(entry);
    }
    Ok(global)
}

pub(super) fn tier(
    entry: &MemoryEntry,
    project: Option<&str>,
    space: Option<&crate::spaces::Space>,
) -> Option<u8> {
    if entry.project_id.is_none() {
        return (entry.source != "claude-auto" && entry.space_id.is_none() && !local_id(&entry.id))
            .then_some(2);
    }
    if entry.project_id.as_deref() != project {
        return None;
    }
    if let Some(group) = &entry.space_id {
        let active = space?;
        return (!active.archived
            && Some(active.project_id.as_str()) == project
            && &active.id == group)
            .then_some(0);
    }
    (!space.is_some_and(|s| s.skip_project_memory)).then_some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{new_entry, scan_claude_auto};
    use std::fs;
    fn project(id: &str, root: &str) -> Project {
        Project {
            id: id.into(),
            name: "demo".into(),
            root_path: root.into(),
            created_at: "".into(),
            last_opened_at: "".into(),
            shelf: None,
        }
    }

    #[test]
    fn scoped_notes_stay_out_of_legacy_json_and_keep_one_edit() {
        let root = std::env::temp_dir().join(crate::chief::types::short_id("scope-note"));
        let path = root.join("memory.json");
        let mut legacy = MemoryStore::fresh();
        legacy
            .entries
            .push(new_entry("manual", "global", "Only global", None, None));
        save_at(&path, &legacy).unwrap();
        let original = fs::read(&path).unwrap();
        let mut note = new_entry("session", "foo", "line 1\n- 中文", None, None);
        note.set_scope(Some("p".into()), Some("s".into()));
        note.revise("bar".into(), "edit".into()).unwrap();
        note.revise("last".into(), "edit again".into()).unwrap();
        note.pinned = true;
        change(&path, |store| {
            store.entries.push(note);
            Ok(())
        })
        .unwrap();
        let mut joined = merge(&path, &[], &[]).unwrap();
        assert_eq!(joined.entries.len(), 2);
        let note = &mut joined.entries[1];
        assert_eq!(note.space_id.as_deref(), Some("s"));
        assert!(note.pinned);
        note.restore().unwrap();
        assert_eq!(note.title, "bar");
        assert_eq!(note.text, "edit");
        assert_eq!(note.previous.as_ref().unwrap().text, "edit again");
        assert_eq!(fs::read(&path).unwrap(), original);
        let scoped = root.join("scoped.toml");
        fs::write(&scoped, "invalid").unwrap();
        assert!(change(&path, |_| Ok(())).is_err());
        assert_eq!(fs::read_to_string(scoped).unwrap(), "invalid");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn incomplete_group_note_never_falls_back_to_project_scope_during_recovery() {
        let root = std::env::temp_dir().join(crate::chief::types::short_id("scope-tmp"));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("scoped.toml");
        let stage = root.join("scoped.toml.tmp");
        let mut note = new_entry("manual", "Design", "private", None, None);
        note.set_scope(Some("ui".into()), Some("team".into()));
        let mut store = MemoryStore::fresh();
        store.entries.push(note);
        let body = toml::to_string_pretty(&store).unwrap();
        let broken = body.replace("spaceId", "group");
        assert_ne!(broken, body);
        fs::write(&stage, &broken).unwrap();
        assert!(read(&path).is_err());
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(&stage).unwrap(), broken);
        fs::write(&stage, body).unwrap();
        let recovered = read(&path).unwrap();
        assert!(path.is_file() && !stage.exists());
        assert_eq!(tier(&recovered.entries[0], Some("ui"), None), None);
        assert_eq!(recovered.entries[0].space_id.as_deref(), Some("team"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn claude_auto_unique_path_only_collision_and_offline_do_not_leak_or_reset() {
        let root = std::env::temp_dir().join(crate::chief::types::short_id("scope-auto"));
        let path = root.join("memory.json");
        let source = root.join(".claude/projects/D--Projects-Demo/memory");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("MEMORY.md"), "private project context").unwrap();
        let hits = scan_claude_auto(&root);
        assert_eq!(hits.len(), 1);
        let a = project("a", r"D:\Projects\Demo");
        let alias = project("b", r"D:\Projects-Demo");
        let hidden = merge(&path, &hits, &[]).unwrap();
        let auto = &hidden.entries[0];
        assert_eq!(tier(auto, Some("a"), None), None);
        assert!(!path.exists());
        let bound = merge(&path, &hits, std::slice::from_ref(&a)).unwrap();
        assert_eq!(tier(&bound.entries[0], Some("a"), None), Some(1));
        assert_eq!(tier(&bound.entries[0], Some("b"), None), None);
        let both = merge(&path, &hits, &[a.clone(), alias.clone()]).unwrap();
        assert_eq!(tier(&both.entries[0], Some("a"), None), None);
        let replaced = merge(&path, &hits, &[alias]).unwrap();
        assert_eq!(tier(&replaced.entries[0], Some("b"), None), None);
        change(&path, |s| {
            s.entries[0].enabled = false;
            Ok(())
        })
        .unwrap();
        assert!(merge(&path, &[], std::slice::from_ref(&a))
            .unwrap()
            .entries
            .is_empty());
        let back = merge(&path, &hits, &[a]).unwrap();
        assert!(!back.entries[0].enabled);
        let _ = fs::remove_dir_all(root);
    }
}
