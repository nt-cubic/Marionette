use super::now_string;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

/// Write beside the destination and publish with a single replace. Moving
/// a live file to .bak first exposes a missing index, including to other
/// StorageService instances. Direct-write fallbacks leave partial files.
pub(super) static WRITE_ATOMIC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn write_atomic(path: &Path, body: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Create dir failed: {error}"))?;
    }
    write_in_place(path, body)
}

/// Sensitive local state must not leave a readable .bak copy of deleted
/// data. Flush the new bytes before replacing the current generation.
pub(crate) fn write_private_atomic(path: &Path, body: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let _serial = WRITE_ATOMIC_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    replace_contents(path, body.as_bytes(), false)
}

/// The parent belongs to an existing project. If a folder was moved or a
/// drive disconnected, never manufacture a new project at the cached path.
pub(super) fn write_in_place(path: &Path, body: &str) -> Result<(), String> {
    let _serial = WRITE_ATOMIC_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    replace_contents(path, body.as_bytes(), true)
}

/// A CLI file can be newer even though the user has continued, edited or
/// branched the conversation locally. Only publish an equal history or a
/// strict extension. The check shares the append lock with live delivery.
pub(super) fn import_transcript(
    path: &Path,
    events: &[serde_json::Value],
) -> Result<bool, String> {
    use std::io::{BufRead, BufReader};
    let body = super::serialize_transcript_rows(events, None)?;
    let _serial = WRITE_ATOMIC_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    match fs::File::open(path) {
        Ok(file) => {
            let mut incoming = events.iter();
            for line in BufReader::new(file).lines() {
                let line = line.map_err(|e| format!("Read local history failed: {e}"))?;
                if line.trim().is_empty() {
                    continue;
                }
                let Some(next) = incoming.next() else { return Ok(false) };
                let Ok(previous) = serde_json::from_str::<serde_json::Value>(&line) else {
                    return Ok(false);
                };
                if &previous != next {
                    return Ok(false);
                }
            }
            if incoming.len() == 0 {
                return Ok(true);
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Open local history failed: {e}")),
    }
    replace_contents(path, body.as_bytes(), true)?;
    Ok(true)
}

pub(crate) fn write_new(path: &Path, body: &[u8], sync: bool) -> std::io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let result = file
        .write_all(body)
        .and_then(|_| if sync { file.sync_data() } else { Ok(()) });
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

// NTFS and local Unix filesystems can keep the old generation without
// copying a large transcript on every flush. Fall back for removable drives.
fn snapshot_previous(path: &Path, stage: &Path) -> std::io::Result<()> {
    if fs::hard_link(path, stage).is_ok() {
        return Ok(());
    }
    let mut from = fs::File::open(path)?;
    let mut to = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(stage)?;
    let result = std::io::copy(&mut from, &mut to);
    drop(to);
    if let Err(error) = result {
        let _ = fs::remove_file(stage);
        return Err(error);
    }
    Ok(())
}

/// Called under WRITE_ATOMIC_LOCK. On a failed replace neither the current
/// file nor its prior known-good backup is discarded.
fn replace_contents(path: &Path, body: &[u8], rotate: bool) -> Result<(), String> {
    let tag = format!("{}-{}", std::process::id(), now_string());
    let tmp = path.with_extension(format!("json.tmp-{tag}"));
    let stage = path.with_extension(format!("json.prev-{tag}"));
    let backup = path.with_extension("json.bak");
    let previous = rotate
        && path
            .try_exists()
            .map_err(|e| format!("Read destination failed: {e}"))?;
    let sync = !rotate
        || matches!(
            path.file_name().and_then(|n| n.to_str()),
            Some("index.json" | "projects.json" | "staff.json")
        );
    write_new(&tmp, body, sync).map_err(|e| format!("Write temporary file failed: {e}"))?;
    if previous {
        if let Err(error) = snapshot_previous(path, &stage) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Back up previous file failed: {error}"));
        }
    }
    let mut result = fs::rename(&tmp, path);
    for _ in 0..2 {
        if result.is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
        result = fs::rename(&tmp, path);
    }
    if let Err(error) = result {
        let _ = fs::remove_file(&tmp);
        if previous {
            let _ = fs::remove_file(&stage);
        }
        return Err(format!("Replace file failed: {error}"));
    }
    if previous && fs::rename(&stage, &backup).is_err() {
        // The new primary is already committed. Reporting a failed operation
        // here would invite a duplicate save. Keep the prior backup.
        let _ = fs::remove_file(&stage);
    }
    Ok(())
}

fn read_index_bytes(primary: &Path, what: &str) -> Result<Option<Vec<u8>>, String> {
    match fs::read(primary) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Read {what} failed: {e}")),
    }
}

fn parse_index<T: serde::de::DeserializeOwned>(bytes: &[u8], what: &str) -> Result<Option<T>, String> {
    match serde_json::from_slice::<T>(bytes) {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.is_syntax() || e.is_eof() => Ok(None),
        Err(e) => Err(format!("Parse {what} failed: {e}")),
    }
}

/// No mutation. None means the caller must re-read under the normal recovery lock.
/// A missing index and no backup is a new collection. A sharing violation,
/// permission failure or newer (valid but incompatible) schema is never one.
pub(super) fn read_index_snapshot<T: serde::de::DeserializeOwned + Default>(
    primary: &Path,
    what: &str,
) -> Result<Option<T>, String> {
    if let Some(bytes) = read_index_bytes(primary, what)? {
        return parse_index(&bytes, what);
    }
    if !primary.with_extension("json.bak").try_exists().map_err(|e| e.to_string())? {
        if primary
            .with_extension("json.corrupt")
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Err(format!("Missing {what} index after an incomplete recovery"));
        }
        return Ok(Some(T::default()));
    }
    Ok(None)
}

pub(super) fn read_json_with_recovery<T: serde::de::DeserializeOwned + Default>(
    primary: &Path,
    what: &str,
) -> Result<T, String> {
    if let Some(value) = read_index_snapshot(primary, what)? {
        return Ok(value);
    }
    let backup = primary.with_extension("json.bak");
    // Recheck after joining the write queue. Only a syntactically corrupt
    // or genuinely missing primary may be replaced by an older generation.
    let _serial = WRITE_ATOMIC_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let failed = read_index_bytes(primary, what)?;
    if let Some(bytes) = &failed {
        if let Some(value) = parse_index(bytes, what)? {
            return Ok(value);
        }
    }
    let bytes = fs::read(&backup).map_err(|e| format!("Cannot restore {what} from backup: {e}"))?;
    let value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid {what} backup: {e}"))?;
    if let Some(original) = failed {
        let mut copy = primary.with_extension("json.corrupt");
        if copy.try_exists().map_err(|e| e.to_string())? {
            copy = primary.with_extension(format!("json.corrupt-{}", now_string()));
        }
        write_new(&copy, &original, true).map_err(|e| format!("Preserve {what} failed: {e}"))?;
    }
    // Do not rotate the bad primary into the valid backup. Repair the file
    // before returning anything so a second read cannot see an empty shelf.
    replace_contents(primary, &bytes, false)?;
    drop(_serial);
    crate::debug_log::append(
        "storage",
        "warn",
        "",
        &format!("Restored {what} index from backup"),
        None,
    );
    Ok(value)
}

fn pending_private(path: &Path) -> std::path::PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".tmp");
    name.into()
}

/// A first write has no previous committed copy. Only expose a recoverable
/// file after the entire body has been synced. Subsequent replacements keep
/// the previous primary authoritative until rename succeeds.
pub(crate) fn write_private_record(path: &Path, body: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let _serial = WRITE_ATOMIC_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if path.try_exists().map_err(|e| e.to_string())? {
        return replace_contents(path, body.as_bytes(), false);
    }
    let ready = pending_private(path);
    match fs::symlink_metadata(&ready) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err(crate::ts!(
            "检测到未完成的写入，请重新读取后再保存。",
            "An interrupted save needs recovery. Reload before saving."
        )),
    }
    replace_contents(&ready, body.as_bytes(), false)?;
    if let Err(error) = fs::rename(&ready, path) {
        // On an ordinary error the caller can retry, so do not replay it later.
        let _ = fs::remove_file(&ready);
        return Err(error.to_string());
    }
    Ok(())
}

/// Use the existing memory.json.tmp convention for both local TOML records
/// and legacy JSON. Ignore uncommitted process-specific partial writes.
pub(crate) fn read_private_record<T>(
    path: &Path,
    parse: impl Fn(&[u8]) -> Result<T, String>,
    read_error: impl Fn(std::io::Error) -> String,
) -> Result<Option<T>, String> {
    match fs::read(path) {
        Ok(bytes) => return parse(&bytes).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(read_error(e)),
    }
    let _serial = WRITE_ATOMIC_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    // A writer may have published the main file while we waited.
    match fs::symlink_metadata(path) {
        Ok(_) => return parse(&fs::read(path).map_err(&read_error)?).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(read_error(e)),
    }
    let ready = pending_private(path);
    let metadata = match fs::symlink_metadata(&ready) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(read_error(e)),
    };
    #[cfg(windows)]
    let linked = std::os::windows::fs::MetadataExt::file_attributes(&metadata) & 0x400 != 0;
    #[cfg(not(windows))]
    let linked = metadata.is_symlink();
    if !metadata.is_file() || linked {
        return Err(read_error(std::io::ErrorKind::InvalidData.into()));
    }
    let recovered = parse(&fs::read(&ready).map_err(&read_error)?)?;
    fs::rename(&ready, path).map_err(read_error)?;
    Ok(Some(recovered))
}
