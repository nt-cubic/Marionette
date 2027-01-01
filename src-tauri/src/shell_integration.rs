//! File Explorer "Open Marionette here" context menu + launch handoff.
//!
//! - Registers under HKCU (no admin) for Directory + Directory\Background.
//! - Launch with `--open-path <dir>` (also accepts a bare directory path).
//! - Single-instance: a second start writes a pending path and wakes the first.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

/// Event the frontend listens for when a second process hands off a path.
pub const OPEN_PATH_EVENT: &str = "marionette-open-path";

const SHELL_KEY_NAME: &str = "MarionetteOpenHere";
/// Explorer context-menu label — written to the registry at register time,
/// so it bakes in the language active when the user registers (2026-10-30 i18n).
fn menu_label() -> String {
    crate::ts!("在此处打开 Marionette", "Open Marionette here")
}
const PENDING_FILE_NAME: &str = "pending-open-path.txt";
const INSTANCE_LOCK_NAME: &str = "instance.lock";

/// Path requested at process start (`--open-path`). Consumed once by the UI.
static LAUNCH_OPEN_PATH: Mutex<Option<String>> = Mutex::new(None);

/// Keep the exclusive instance lock open for the process lifetime.
static INSTANCE_LOCK: OnceLock<std::fs::File> = OnceLock::new();

/// Parse CLI for a folder to open as a project.
///
/// Supported:
/// - `--open-path <dir>` / `--open-here <dir>` / `-p <dir>`
/// - `--open-path=<dir>`
/// - a single bare path argument that is an existing directory (or a file → parent)
pub fn parse_open_path_from_args() -> Result<Option<String>, String> {
    parse_open_path(&std::env::args().skip(1).collect::<Vec<_>>())
}

fn parse_open_path(args: &[String]) -> Result<Option<String>, String> {
    let resolve = |raw: &str| {
        normalize_open_path(raw).map(Some).ok_or_else(|| {
            crate::ts!(
                "无法打开指定的文件或目录，请检查路径。",
                "Cannot open the supplied file or folder. Check the path."
            )
        })
    };
    for (i, arg) in args.iter().enumerate() {
        if matches!(arg.as_str(), "--open-path" | "--open-here" | "-p") {
            return resolve(args.get(i + 1).map(String::as_str).unwrap_or(""));
        }
        if let Some(value) = arg
            .strip_prefix("--open-path=")
            .or_else(|| arg.strip_prefix("--open-here="))
        {
            return resolve(value);
        }
    }
    if let [only] = args {
        if !only.starts_with('-') {
            return resolve(only);
        }
    }
    Ok(None)
}

/// Resolve to a real directory path string suitable for the open-here flow.
pub fn normalize_open_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = Path::new(trimmed);
    let canon = fs::canonicalize(path).ok()?;
    let dir = if canon.is_dir() {
        canon
    } else if canon.is_file() {
        canon.parent()?.to_path_buf()
    } else {
        return None;
    };
    Some(strip_extended_prefix(dir))
}

fn strip_extended_prefix(path: PathBuf) -> String {
    let s = path.to_string_lossy();
    // Windows canonicalize often yields `\\?\C:\...` — drop the prefix for display / match.
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if let Some(unc) = rest.strip_prefix(r"UNC\") {
            return format!(r"\\{unc}");
        }
        return rest.to_string();
    }
    s.into_owned()
}

pub fn set_launch_open_path(path: Option<String>) {
    if let Ok(mut g) = LAUNCH_OPEN_PATH.lock() {
        *g = path;
    }
}

/// Take the path once (startup). Further requests return `None`.
pub fn take_launch_open_path() -> Option<String> {
    LAUNCH_OPEN_PATH.lock().ok().and_then(|mut g| g.take())
}

/// Peek the launch open path without consuming it (for chat section).
pub fn peek_launch_open_path() -> Option<String> {
    LAUNCH_OPEN_PATH.lock().ok().and_then(|g| g.clone())
}

fn pending_path_file() -> Option<PathBuf> {
    crate::app_paths::global_dir()
        .ok()
        .map(|d| d.join(PENDING_FILE_NAME))
}

fn instance_lock_file() -> Option<PathBuf> {
    crate::app_paths::global_dir()
        .ok()
        .map(|d| d.join(INSTANCE_LOCK_NAME))
}

// Keep the existing file format for interoperability with installed versions.
// A second caller must never truncate an unread request. On Windows, exclusive
// creation also prevents the watcher from seeing a partial UTF-8 string.
fn publish_at(file: &Path, path: &str, timeout: Duration) -> std::io::Result<()> {
    use std::io::{ErrorKind, Write};
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    let started = std::time::Instant::now();
    loop {
        match options.open(file) {
            Ok(mut output) => {
                let result = output
                    .write_all(path.as_bytes())
                    .and_then(|_| output.flush());
                drop(output);
                if result.is_err() {
                    let _ = fs::remove_file(file);
                }
                return result;
            }
            Err(error)
                if (error.kind() == ErrorKind::AlreadyExists || holds_another_instance(&error))
                    && started.elapsed() < timeout =>
            {
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(error) => return Err(error),
        }
    }
}

fn consume_at(file: &Path) -> std::io::Result<Option<String>> {
    let raw = match fs::read_to_string(file) {
        Ok(raw) => raw,
        Err(error)
            if error.kind() == std::io::ErrorKind::NotFound || holds_another_instance(&error) =>
        {
            return Ok(None)
        }
        Err(error) => return Err(error),
    };
    fs::remove_file(file)?;
    Ok(Some(raw.trim().to_owned()))
}

// The main page consumes only after its startup restore is complete. The
// listener may be absent temporarily while a suspended webview recovers.
#[tauri::command(async)]
pub fn take_pending_open_path(window: tauri::Window) -> Result<Option<String>, String> {
    if window.label() != "main" || INSTANCE_LOCK.get().is_none() {
        return Ok(None);
    }
    static READING: Mutex<()> = Mutex::new(());
    let _guard = READING
        .lock()
        .map_err(|_| "Pending path lock failed".to_string())?;
    let file = pending_path_file().ok_or_else(|| "No global data dir".to_string())?;
    consume_at(&file).map_err(|e| format!("Read pending open path failed: {e}"))
}

/// Current process image path (for registry command / icon).
pub fn current_exe_string() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
    let canon = fs::canonicalize(&exe).unwrap_or(exe);
    Ok(strip_extended_prefix(canon))
}

// ── Single-instance ────────────────────────────────────────────────────────

/// Returns `true` if this process should continue as the primary UI.
/// Returns `false` after handing off to an already-running instance (caller should exit).
pub fn acquire_single_instance_or_handoff(open_path: Option<&str>) -> Result<bool, String> {
    // A dev build exists to run next to the installed app: both read the same
    // global dir, so the lock would hand the dev window off to the release
    // process and the dev build would exit without a window. Debug-only, so a
    // second release start still focuses the running one.
    if cfg!(debug_assertions) && std::env::var("MARIONETTE_DEV_INSTANCE").is_ok() {
        return Ok(true);
    }

    let Some(lock_path) = instance_lock_file() else {
        return Ok(true);
    };
    if let Some(parent) = lock_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    match try_acquire_instance_lock(&lock_path) {
        Ok(file) => {
            let _ = INSTANCE_LOCK.set(file);
            Ok(true)
        }
        Err(err) if holds_another_instance(&err) => {
            // Another Marionette holds the lock — hand off and exit.
            let file = pending_path_file().ok_or_else(|| "No global data dir".to_string())?;
            publish_at(&file, open_path.unwrap_or(""), Duration::from_secs(8))
                .map_err(|e| format!("Write pending open path failed: {e}"))?;
            Ok(false)
        }
        Err(err) => {
            // Not "someone else has it": this process could not open the lock at
            // all (permissions, missing directory). Treating that as a handoff
            // exits with no window and no log, so the app looks dead for a reason
            // nobody can see. Start as primary and leave a trace instead.
            crate::debug_log::append(
                "shell",
                "warn",
                "",
                "instance lock could not be opened — starting anyway",
                Some(&format!("{}: {err}", lock_path.display())),
            );
            Ok(true)
        }
    }
}

/// Only a sharing/lock violation means a second Marionette owns the lock.
///
/// `share_mode(0)` asks for exclusive access, so Windows answers
/// `ERROR_SHARING_VIOLATION` (32) — or `ERROR_LOCK_VIOLATION` (33) for a byte
/// range lock — while another process holds it. Every other error (access
/// denied, path not found) describes this process, not a running instance.
fn holds_another_instance(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(32) | Some(33))
}

fn try_acquire_instance_lock(path: &Path) -> Result<std::fs::File, std::io::Error> {
    use std::fs::OpenOptions;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // share_mode 0 = exclusive; a second process fails while the first holds the file.
        OpenOptions::new()
            .create(true)
            .write(true)
            .read(true)
            .share_mode(0)
            .open(path)
    }
    #[cfg(not(windows))]
    {
        // Best-effort lock via create_new; not perfect across crashes but fine for UX.
        if path.exists() {
            // Stale lock from a crash — try remove if process is gone is hard; allow multi.
            let _ = fs::remove_file(path);
        }
        OpenOptions::new().create_new(true).write(true).open(path)
    }
}

// ── Explorer context menu (HKCU) ───────────────────────────────────────────

/// Install / refresh the Explorer right-click entries with the current exe path.
pub fn register_context_menu() -> Result<(), String> {
    // HKCU is shared even if the developer or test runner redirected HOME,
    // USERPROFILE and the app data directory to a disposable profile.
    if cfg!(debug_assertions) || std::env::var_os("MARIONETTE_SKIP_SHELL_REGISTRATION").is_some() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        return windows_register_context_menu();
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

#[cfg(windows)]
fn windows_register_context_menu() -> Result<(), String> {
    let exe = current_exe_string()?;
    // "%V" = selected folder, or current folder for background click.
    let command = format!("\"{exe}\" --open-path \"%V\"");
    let icon = format!("\"{exe}\",0");

    for base in [
        r"Software\Classes\Directory\shell",
        r"Software\Classes\Directory\Background\shell",
    ] {
        let key_path = format!(r"{base}\{SHELL_KEY_NAME}");
        reg_set_string(&key_path, None, &menu_label())?;
        reg_set_string(&key_path, Some("MUIVerb"), &menu_label())?;
        reg_set_string(&key_path, Some("Icon"), &icon)?;
        reg_set_string(&key_path, Some("Position"), "Middle")?;
        let cmd_path = format!(r"{key_path}\command");
        reg_set_string(&cmd_path, None, &command)?;
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn reg_set_string(
    subkey: &str,
    value_name: Option<&str>,
    data: &str,
) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyW, RegSetValueExW, HKEY_CURRENT_USER, REG_SZ,
    };

    let sub_w: Vec<u16> = std::ffi::OsStr::new(subkey)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut hkey = std::ptr::null_mut();
    let status = unsafe { RegCreateKeyW(HKEY_CURRENT_USER, sub_w.as_ptr(), &mut hkey) };
    if status != ERROR_SUCCESS {
        return Err(format!("RegCreateKeyW({subkey}) failed: {status}"));
    }

    let name_w: Option<Vec<u16>> = value_name.map(|n| {
        std::ffi::OsStr::new(n)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    });
    // REG_SZ data must be UTF-16 including trailing NUL, size in bytes.
    let mut data_w: Vec<u16> = std::ffi::OsStr::new(data)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let bytes = (data_w.len() * 2) as u32;
    let name_ptr = name_w
        .as_ref()
        .map(|v| v.as_ptr())
        .unwrap_or(std::ptr::null());

    let set_status = unsafe {
        RegSetValueExW(
            hkey,
            name_ptr,
            0,
            REG_SZ,
            data_w.as_mut_ptr() as *const u8,
            bytes,
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if set_status != ERROR_SUCCESS {
        return Err(format!("RegSetValueExW failed: {set_status}"));
    }
    Ok(())
}

/// Wake the main view only. Do not consume requests before the receiving
/// page has mounted, and never focus another profile by its window title.
pub fn spawn_pending_open_watcher(app: AppHandle) {
    if INSTANCE_LOCK.get().is_none() {
        return;
    }
    let Some(file) = pending_path_file() else {
        return;
    };
    std::thread::spawn(move || {
        let mut waking = false;
        loop {
            std::thread::sleep(Duration::from_millis(450));
            if !file.is_file() {
                waking = false;
                continue;
            }
            let Some(win) = app.get_webview_window("main") else {
                continue;
            };
            if !waking {
                // Lift webview suspension before restoring the native window.
                let _ = win.as_ref().show();
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
                waking = true;
            }
            let _ = win.emit_to("main", OPEN_PATH_EVENT, ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(name: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "marionette 测试 {name}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn open_path_arguments_resolve_files_and_preserve_spaces() {
        let dir = sandbox("path");
        let file = dir.join("示例 文件.md");
        fs::write(&file, "keep").unwrap();
        let file = file.to_string_lossy().into_owned();
        let folder = dir.to_string_lossy().into_owned();
        let expected = Some(strip_extended_prefix(fs::canonicalize(&dir).unwrap()));
        for args in [
            vec![file.clone()],
            vec!["--open-path".into(), folder.clone()],
            vec!["--open-here".into(), file.clone()],
            vec![format!("--open-path=\"{folder}\"")],
            vec![format!("--open-here={file}")],
            vec!["-p".into(), file],
        ] {
            assert_eq!(parse_open_path(&args).unwrap(), expected);
        }
        assert_eq!(parse_open_path(&[]).unwrap(), None);
        assert_eq!(parse_open_path(&["--other".into()]).unwrap(), None);
        assert!(parse_open_path(&["--open-path".into()]).is_err());
        assert!(parse_open_path(&[format!("{folder}/missing")]).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unread_path_is_never_overwritten_or_returned_twice() {
        let dir = sandbox("pending");
        let pending = dir.join(PENDING_FILE_NAME);
        let first = "先打开 文件";
        let second = "再打开 文件";
        publish_at(&pending, first, Duration::ZERO).unwrap();
        assert!(publish_at(&pending, "", Duration::ZERO).is_err());
        assert_eq!(fs::read_to_string(&pending).unwrap(), first);
        let next = pending.clone();
        let writer = std::thread::spawn(move || publish_at(&next, second, Duration::from_secs(3)));
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(consume_at(&pending).unwrap().as_deref(), Some(first));
        writer.join().unwrap().unwrap();
        assert_eq!(consume_at(&pending).unwrap().as_deref(), Some(second));
        assert_eq!(consume_at(&pending).unwrap(), None);
        publish_at(&pending, "", Duration::ZERO).unwrap();
        assert_eq!(consume_at(&pending).unwrap().as_deref(), Some(""));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn empty_normalize_is_none() {
        assert!(normalize_open_path("").is_none());
        assert!(normalize_open_path("   ").is_none());
    }
}
