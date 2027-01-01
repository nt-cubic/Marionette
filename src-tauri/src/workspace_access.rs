//! Additional directories are a decision made by the local user. A project
//! can carry its own context.json (including old workspaceRoots), but never
//! authority to lend arbitrary folders from the machine that opens it.
use crate::context_inventory::is_inside;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};

/// Only file read/modify/publish and snapshot registration happen here.
/// Never wait for an agent, a pipe or a child process under this lock.
static ISSUED: Mutex<Vec<Weak<Access>>> = Mutex::new(Vec::new());

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Scope {
    file: PathBuf,
    root: String,
    project: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    version: u32,
    project_id: String,
    project_root: String,
    folders: Vec<String>,
}

#[derive(Default)]
pub(crate) struct Access {
    scope: Option<Scope>,
    pub roots: Vec<String>,
    revoked: AtomicBool,
}

fn invalid() -> String {
    crate::ts!(
        "无法核对本机的文件夹授权。原记录已保留，请检查后重试。",
        "Could not verify local folder permissions. The original record was preserved. Check it and retry."
    )
}

pub(crate) fn changed() -> String {
    crate::ts!(
        "文件夹的位置已变化或暂时不可用。请确认路径后重试。",
        "The folder moved or is unavailable. Check its location and retry."
    )
}

pub(crate) fn canonical(path: &Path) -> Result<String, String> {
    if !path.is_absolute() {
        return Err(changed());
    }
    let resolved = fs::canonicalize(path).map_err(|_| changed())?;
    Ok(crate::app_paths::plain_path(
        resolved.to_str().ok_or_else(changed)?,
    ))
}

fn same(a: &str, b: &str) -> bool {
    is_inside(a, b) && is_inside(b, a)
}

impl Scope {
    pub fn new(global: &Path, project: &str, root: &Path) -> Result<Self, String> {
        if project.is_empty()
            || project == crate::app_paths::CHAT_PROJECT_ID
            || !project
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || !root.is_absolute()
        {
            return Err(invalid());
        }
        Ok(Self {
            file: global
                .join("folder-grants")
                .join(format!("project-{project}.json")),
            root: crate::app_paths::plain_path(root.to_str().ok_or_else(invalid)?),
            project: project.to_owned(),
        })
    }

    fn read(&self) -> Result<Vec<String>, String> {
        let data = match fs::read(&self.file) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(invalid()),
        };
        let stored: Record = serde_json::from_slice(&data).map_err(|_| invalid())?;
        if stored.version != 1
            || stored.project_id != self.project
            || !same(&stored.project_root, &self.root)
            || stored.folders.iter().any(|f| !Path::new(f).is_absolute())
        {
            return Err(invalid());
        }
        Ok(stored.folders)
    }

    fn save(&self, folders: &[String]) -> Result<(), String> {
        let data = serde_json::to_string_pretty(&Record {
            version: 1,
            project_id: self.project.clone(),
            project_root: self.root.clone(),
            folders: folders.to_vec(),
        })
        .map_err(|_| invalid())?;
        crate::storage::write_private_atomic(&self.file, &data).map_err(|_| {
            crate::ts!(
                "文件夹授权未能保存，请检查本机目录是否可写。",
                "Folder permissions were not saved. Check write access to your local profile."
            )
        })
    }

    pub fn list(&self) -> Result<Vec<String>, String> {
        let _lock = ISSUED.lock().unwrap_or_else(|p| p.into_inner());
        self.read()
    }

    /// Validate the entire prompt before writing. A late failure must not
    /// partially authorize the earlier paths in a multi-file message.
    pub fn grant(&self, dirs: &[String]) -> Result<Vec<String>, String> {
        let project = Path::new(&self.root);
        if !same(&canonical(project)?, &self.root) || !project.is_dir() || dirs.is_empty() {
            return Err(changed());
        }
        for dir in dirs {
            let path = Path::new(dir);
            if !same(&canonical(path)?, dir) || !path.is_dir() || is_inside(&self.root, dir) {
                return Err(changed());
            }
        }
        let _lock = ISSUED.lock().unwrap_or_else(|p| p.into_inner());
        let mut folders = self.read()?;
        for dir in dirs {
            if !folders.iter().any(|f| is_inside(f, dir)) {
                folders.retain(|f| !is_inside(dir, f));
                folders.push(dir.to_owned());
            }
        }
        self.save(&folders)?;
        Ok(folders)
    }

    /// Revocation must also work while a removable drive is unplugged.
    pub fn revoke(&self, dir: &str) -> Result<Vec<String>, String> {
        let mut issued = ISSUED.lock().unwrap_or_else(|p| p.into_inner());
        let mut folders = self.read()?;
        folders.retain(|f| !same(f, dir));
        if folders.iter().any(|f| is_inside(f, dir)) {
            return Err(crate::ts!(
                "上级文件夹已获授权，请先刷新列表。",
                "A parent folder is now shared. Refresh the list first."
            ));
        }
        self.save(&folders)?;
        // Mark outstanding launches too, even before the ACP session map
        // contains them. Never reactivate an old process after granting again.
        issued.retain(|weak| {
            let Some(live) = weak.upgrade() else {
                return false;
            };
            if live.scope.as_ref() == Some(self) && live.roots.iter().any(|r| is_inside(dir, r)) {
                live.revoked.store(true, Ordering::Release);
            }
            true
        });
        Ok(folders)
    }

    fn issue(self, cwd: &Path) -> Result<Arc<Access>, String> {
        let saved = self.list()?;
        // An unplugged drive must not prevent talking about this project.
        // Resolve paths outside the lock. Recheck the decision on publication.
        if saved.is_empty() || !same(&canonical(cwd)?, &self.root) {
            return Ok(Arc::default());
        }
        let roots: Vec<_> = saved
            .iter()
            .filter(|dir| {
                let path = Path::new(dir);
                canonical(path).is_ok_and(|p| same(&p, dir)) && path.is_dir()
            })
            .cloned()
            .collect();
        let mut issued = ISSUED.lock().unwrap_or_else(|p| p.into_inner());
        if saved != self.read()? {
            return Err(changed());
        }
        let live = Arc::new(Access {
            scope: Some(self),
            roots,
            revoked: AtomicBool::new(false),
        });
        issued.retain(|w| w.strong_count() > 0);
        issued.push(Arc::downgrade(&live));
        Ok(live)
    }
}

impl Access {
    pub fn for_session(
        context: &crate::spaces::SessionContext,
        cwd: &Path,
    ) -> Result<Arc<Self>, String> {
        let Some(project) = &context.project else {
            return Ok(Arc::default());
        };
        Scope::new(&context.global, project, &context.root)?.issue(cwd)
    }

    pub fn revoked(&self) -> bool {
        self.revoked.load(Ordering::Acquire)
    }

    pub fn verify(&self) -> Result<(), String> {
        if self.revoked() {
            return Err(crate::ts!(
                "文件夹授权已撤回，请重新连接 Agent。",
                "Folder access was revoked. Reconnect the agent."
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_stay_with_one_profile_and_never_revive_old_processes() {
        let tmp = std::env::temp_dir().join(crate::chief::types::short_id("folder-grant"));
        let a = tmp.join("a/demo");
        let b = tmp.join("b/demo");
        let parent = tmp.join("shared");
        let outside = parent.join("图片 Files");
        for dir in [&a, &b, &outside] {
            fs::create_dir_all(dir).unwrap();
        }
        let p = canonical(&parent).unwrap();
        let sub = canonical(&outside).unwrap();
        let own = Scope::new(&tmp, "a", &a).unwrap();
        let other = Scope::new(&tmp, "b", &b).unwrap();
        let second = Scope::new(&tmp.join("user2"), "a", &a).unwrap();
        let new_agent = || own.clone().issue(&a).unwrap();
        assert!(own.grant(&[sub.clone(), "gone".to_string()]).is_err());
        assert!(own.list().unwrap().is_empty());
        own.grant(std::slice::from_ref(&sub)).unwrap();
        assert_eq!(new_agent().roots, vec![sub.clone()]);
        assert!(own.clone().issue(&b).unwrap().roots.is_empty());
        assert!(other.list().unwrap().is_empty() && second.list().unwrap().is_empty());
        let old = new_agent();
        own.grant(std::slice::from_ref(&p)).unwrap();
        assert!(own.revoke(&sub).is_err()); // stale list now covered by parent
        assert!(!old.revoked());
        let broader = new_agent();
        other.grant(std::slice::from_ref(&p)).unwrap();
        let unrelated = other.clone().issue(&b).unwrap();
        fs::rename(&parent, tmp.join("offline")).unwrap();
        assert!(new_agent().roots.is_empty());
        assert!(own.revoke(&p).unwrap().is_empty());
        fs::rename(tmp.join("offline"), &parent).unwrap();
        own.grant(std::slice::from_ref(&p)).unwrap();
        assert!(old.verify().is_err() && broader.verify().is_err());
        assert!(!unrelated.revoked());
        assert!(!new_agent().revoked());
        assert!(Scope::new(&tmp, "a", &b).unwrap().list().is_err());
        fs::write(&own.file, "{").unwrap();
        assert!(own.grant(&[sub]).is_err());
        assert!(own.revoke(&p).is_err());
        assert_eq!(fs::read_to_string(&own.file).unwrap(), "{");
        fs::remove_dir_all(&tmp).unwrap();
    }
}
