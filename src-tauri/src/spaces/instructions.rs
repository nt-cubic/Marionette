//! Reading is initiated only from a user-opened review. Never watch a
//! checkout or silently include changes after the saved revision was read.
use std::io::Read;
use std::path::Path;
use tauri::State;

pub(super) fn normalize(raw: &str) -> Result<String, String> {
    let mut paths = super::relative_paths(vec![raw.into()])?;
    paths
        .pop()
        .filter(|item| item.rsplit('/').next() == Some("INSTRUCTIONS.md"))
        .ok_or_else(|| {
            crate::ts!(
                "请填写项目内的 INSTRUCTIONS.md 相对路径。",
                "Enter the relative path to an INSTRUCTIONS.md file in the project."
            )
        })
}

fn invalid() -> String {
    crate::ts!(
        "无法读取这份说明。请选择项目内的 UTF-8 文本文件，最多 8,000 字，不能是链接。",
        "Could not read instructions. Choose a UTF-8 file inside the project, up to 8,000 characters. Links are not supported."
    )
}

fn read(root: &Path, file: &str) -> Result<String, String> {
    let path = normalize(file)?;
    let root = std::fs::canonicalize(root).map_err(|_| invalid())?;
    let mut candidate = root.clone();
    for component in path.split('/') {
        candidate.push(component);
        let meta = std::fs::symlink_metadata(&candidate).map_err(|_| invalid())?;
        if meta.is_symlink() {
            return Err(invalid());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(invalid());
            }
        }
    }
    let real = std::fs::canonicalize(&candidate).map_err(|_| invalid())?;
    if !real.starts_with(&root) || !real.is_file() {
        return Err(invalid());
    }
    let mut raw = String::new();
    std::fs::File::open(real)
        .map_err(|_| invalid())?
        .take(32_004)
        .read_to_string(&mut raw)
        .map_err(|_| invalid())?;
    if raw.len() >= 32_004 || raw.contains('\0') {
        return Err(invalid());
    }
    let clean = raw.trim_start_matches('\u{feff}').trim();
    if clean.is_empty() || clean.chars().count() > 8000 {
        return Err(invalid());
    }
    Ok(clean.to_string())
}

#[tauri::command(async)]
pub fn space_read_instructions(
    project_id: String,
    file: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let project = state
        .storage
        .lock()
        .map_err(|_| invalid())?
        .project_by_id(&project_id)?;
    read(Path::new(&project.root_path), &file)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_only_matching_relative_markdown_within_bound() {
        let root = std::env::temp_dir().join(crate::chief::types::short_id("space-review"));
        std::fs::create_dir_all(root.join("ui")).unwrap();
        let file = root.join("ui/INSTRUCTIONS.md");
        std::fs::write(&file, "\u{feff}中文\r\n").unwrap();
        assert_eq!(read(&root, "ui/INSTRUCTIONS.md").unwrap(), "中文");
        for name in [
            "ui/../ui/INSTRUCTIONS.md",
            "../INSTRUCTIONS.md",
            "ui/.env",
            "ui/INSTRUCTIONS.md:secret",
        ] {
            assert!(read(&root, name).is_err());
        }
        std::fs::write(&file, "字".repeat(8001)).unwrap();
        assert!(read(&root, "ui/INSTRUCTIONS.md").is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
