use super::*;

/// Replay ACP events the calling window missed (a frozen main thread, a page
/// that was reloading or had its renderer replaced — a merely suspended page
/// loses nothing, WebView2 queues for it). `since_seq` is the last seq the
/// window processed, normally the transcript's delivery cursor; `target` is
/// the caller's event target ("main" or "detached-<id>") so events owned by
/// the other window are never handed out. Off the main thread: a catch-up that
/// falls back to the on-disk journal reads a file, and that must never stall
/// the window.
#[tauri::command(async)]
pub fn acp_replay_events(
    session_id: String,
    since_seq: u64,
    target: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<crate::acp::AcpEvent>, &'static str> {
    crate::acp::replay_events(
        &session_id,
        since_seq,
        target.as_deref().unwrap_or("main"),
        limit.unwrap_or(512).clamp(1, 2048),
    )
}

/// Async so the handshake runs on a blocking pool and does not stall the webview
/// (IME / typing) while OpenCode/Claude spawn + initialize.
#[tauri::command]
pub async fn start_acp_session(
    app: AppHandle,
    session_id: String,
    command: String,
    args: Vec<String>,
    cwd: String,
    state: State<'_, AppState>,
) -> Result<crate::acp::CapabilitySnapshot, String> {
    crate::debug_log::append(
        "acp",
        "info",
        &session_id,
        &format!("start_acp_session {command}"),
        Some(&cwd),
    );

    // session.agentId is the source of truth for which harness owns this dialog,
    // and it decides what project context gets lent to it.
    let agent_id = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let found = storage.find_session(&session_id)?;
        if let Some(ref session) = found {
            if let Some(parent) = session
                .parent_session_id
                .as_deref()
                .filter(|id| !id.is_empty())
            {
                crate::acp::register_parent_session(&session_id, parent);
            }
        }
        found.map(|session| session.agent_id)
    };

    let acp = state.acp.clone();
    let app_for_start = app.clone();
    let sid = session_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        acp.start(app_for_start, sid, command, args, cwd, agent_id)
    })
    .await
    .map_err(|error| format!("ACP start task failed: {error}"))?;

    match result {
        Ok(caps) => {
            {
                let storage = state
                    .storage
                    .lock()
                    .map_err(|_| "Storage lock poisoned".to_string())?;
                storage.update_session_status(&session_id, "running")?;
                if let Some(native) = state.acp.agent_session_id(&session_id) {
                    if let Err(error) = storage.remember_native_session_id(&session_id, &native) {
                        crate::debug_log::append(
                            "acp",
                            "warn",
                            &session_id,
                            "remember native session id failed",
                            Some(&error),
                        );
                    }
                }
            }
            crate::debug_log::append(
                "acp",
                "info",
                &session_id,
                &format!(
                    "ready models={} modes={}",
                    caps.models.len(),
                    caps.modes.len()
                ),
                caps.current_model.as_deref(),
            );
            Ok(caps)
        }
        Err(error) => {
            crate::debug_log::append("acp", "error", &session_id, "start failed", Some(&error));
            Err(error)
        }
    }
}

// Everything that talks to a live agent process runs off the main thread.
// A plain `#[tauri::command]` executes on the main thread, so any wait inside
// it freezes the whole window — that is how a stuck turn used to take the UI
// down with it when the user hit pause. `(async)` keeps the sync body and just
// moves it onto the async runtime.
#[tauri::command(async)]
pub fn send_acp_prompt(
    session_id: String,
    text: String,
    image_paths: Option<Vec<String>>,
    file_paths: Option<Vec<String>>,
    probe: Option<bool>,
    silent: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Value, Value> {
    let probe_turn = probe.unwrap_or(false);
    let silent_turn = silent.unwrap_or(false);
    // Mark before writing the prompt: a very fast adapter may answer before
    // the command thread runs the post-send bookkeeping.
    if probe_turn {
        crate::desktop_notify::mark_probe_turn(&session_id);
    }
    if silent_turn {
        crate::desktop_notify::mark_silent_turn(&session_id);
    }
    if probe_turn || silent_turn {
        crate::links::note_silent(&session_id);
    }
    let result = state.acp.send_prompt(
        &session_id,
        text,
        image_paths.unwrap_or_default(),
        file_paths.unwrap_or_default(),
    );
    if result.is_err() {
        crate::desktop_notify::clear_turn_marks(&session_id);
    }
    // 本地探针（额度刷新发的 /status、/usage）：发送成功才标记，Telegram 桥
    // 在回合完成时不推送。失败不标——残留标记会误吞下一个真实回合的推送。
    if result.is_ok() && probe_turn {
        crate::telegram_remote::mark_probe_turn(&session_id);
    }
    // Err means the request was never enqueued. A lost IPC reply is a
    // separate (unknown) outcome and must never be retried automatically.
    result.map_err(|message| serde_json::json!({"code": "prompt_not_sent", "message": message}))
}

/// Read a local image as a `data:` URL for previews (annotator, You-card,
/// markdown replies).
///
/// A path an agent wrote into a reply is sometimes a near miss: the file is
/// there, one character off (`21-3.1_rest.png` for `LH21-3.1_rest.png`). When
/// the exact path is missing, the same folder is searched for one unique
/// case-insensitive name, or one unique name *ending* with the requested one,
/// and that file is read. The response reports the path actually used, so the
/// UI can show the real file. Two candidates keep the original error: guessing
/// between them could show the wrong picture.
#[tauri::command(async)]
pub fn read_image_data_url(path: String) -> Result<serde_json::Value, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::fs;

    let resolved = resolve_image_path(&path)?;
    let p = resolved.as_path();
    // Images only (audit P1-C): this feeds <img> previews and the annotator;
    // a non-image file has no business being base64'd into model context via
    // the preview path, whatever named it.
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    const IMAGE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("not an image file: .{ext}"));
    }
    let meta = fs::metadata(p).map_err(|e| format!("stat failed: {e}"))?;
    const MAX_BYTES: u64 = 12 * 1024 * 1024;
    if meta.len() > MAX_BYTES {
        return Err(format!("image too large (max 12 MB)"));
    }
    let bytes = fs::read(p).map_err(|e| format!("read failed: {e}"))?;
    // Header-only raster dimensions let the transcript reserve the right box
    // before the data URL decodes. SVG dimensions are viewport-dependent.
    let dimensions = if ext == "svg" {
        None
    } else {
        image::image_dimensions(p).ok()
    };
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "image/svg+xml",
    };
    let data = B64.encode(&bytes);
    let mut payload = serde_json::json!({
        "path": resolved.to_string_lossy(),
        "mimeType": mime,
        "dataUrl": format!("data:{mime};base64,{data}"),
        "byteLength": bytes.len(),
    });
    if let Some((width, height)) = dimensions {
        payload["width"] = serde_json::json!(width);
        payload["height"] = serde_json::json!(height);
    }
    Ok(payload)
}

/// Small, content-addressed preview for the seen-images rail and filmstrip.
///
/// The asset protocol still serves the full original when the viewer opens it,
/// but a 60-image rail must not ask WebView2 to decode 60 full-resolution
/// screenshots just to paint 84x64 tiles. JPEG / PNG / WebP files get a cached
/// PNG thumbnail; browser-native formats we cannot decode here fall back to the
/// original asset and are kept lazy by `SeenImageImg`.
#[tauri::command(async)]
pub fn seen_image_thumbnail(
    path: String,
    width: u32,
    height: u32,
) -> Result<Option<String>, String> {
    let resolved = resolve_image_path(&path)?;
    Ok(image_thumbnail(&resolved, width, height)?.map(|file| file.to_string_lossy().to_string()))
}

/// What a transcript card shows for a local image: the file it resolved to
/// (near misses included), a raster no larger than the cards need, and the
/// natural size so the row has its final height before anything decodes.
///
/// Cards used to carry the whole original as base64 in the page; scrolling a
/// screenshot into view then decoded megapixels to paint a 420px box.
#[tauri::command(async)]
pub fn image_preview(path: String) -> Result<serde_json::Value, String> {
    // Twice the largest card (520x360), for 200% displays.
    const PREVIEW_W: u32 = 1024;
    const PREVIEW_H: u32 = 720;

    let resolved = resolve_image_path(&path)?;
    const IMAGE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
    let ext = resolved
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("not an image file: .{ext}"));
    }
    let preview = image_thumbnail(&resolved, PREVIEW_W, PREVIEW_H)
        .ok()
        .flatten()
        .unwrap_or_else(|| resolved.clone());
    // A screenshot rewritten under the same name must not come from the cache.
    let version = fs::metadata(&resolved)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0);
    let mut payload = serde_json::json!({
        "path": resolved.to_string_lossy(),
        "preview": preview.to_string_lossy(),
        "version": version,
    });
    // SVG has no raster size: its card takes the natural size once it loads.
    if ext != "svg" {
        if let Ok((width, height)) = image::image_dimensions(&resolved) {
            payload["width"] = serde_json::json!(width);
            payload["height"] = serde_json::json!(height);
        }
    }
    Ok(payload)
}

/// The cached PNG thumbnail of a local raster, the file itself when it is
/// already small enough, or None for formats we cannot decode here.
fn image_thumbnail(
    p: &Path,
    width: u32,
    height: u32,
) -> Result<Option<std::path::PathBuf>, String> {
    use image::ImageFormat;
    use sha2::{Digest, Sha256};
    use std::io::Cursor;

    let ext = p
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Ok(None);
    }
    let meta = fs::metadata(p).map_err(|e| format!("stat failed: {e}"))?;
    const MAX_INPUT_BYTES: u64 = 64 * 1024 * 1024;
    if meta.len() > MAX_INPUT_BYTES {
        return Ok(None);
    }

    let max_w = width.clamp(32, 1024);
    let max_h = height.clamp(32, 1024);
    let modified = meta
        .modified()
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let path_key = p
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(path_key.as_bytes());
    hasher.update(b"\0");
    hasher.update(meta.len().to_le_bytes());
    hasher.update(b"\0");
    hasher.update(modified.to_le_bytes());
    hasher.update(b"\0");
    hasher.update(max_w.to_le_bytes());
    hasher.update(b"\0");
    hasher.update(max_h.to_le_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let cache_dir = crate::app_paths::global_dir()?
        .join("cache")
        .join("seen-image-thumbnails");
    fs::create_dir_all(&cache_dir).map_err(|e| format!("create thumbnail cache failed: {e}"))?;
    let target = cache_dir.join(format!("{digest}.png"));
    if target.is_file() {
        return Ok(Some(target));
    }
    // Header first: a picture that already fits is never read or decoded.
    if image::image_dimensions(p).is_ok_and(|(w, h)| w <= max_w && h <= max_h) {
        return Ok(Some(p.to_path_buf()));
    }

    let bytes = fs::read(p).map_err(|e| format!("read failed: {e}"))?;
    let image = match image::load_from_memory(&bytes) {
        Ok(image) => image,
        Err(_) => return Ok(None),
    };
    if image.width() <= max_w && image.height() <= max_h {
        return Ok(Some(p.to_path_buf()));
    }
    let thumb = image.thumbnail(max_w, max_h);
    let mut encoded = Vec::new();
    thumb
        .write_to(&mut Cursor::new(&mut encoded), ImageFormat::Png)
        .map_err(|e| format!("encode thumbnail failed: {e}"))?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let temp = cache_dir.join(format!(
        ".{digest}.{}.{}.tmp",
        std::process::id(),
        nonce
    ));
    fs::write(&temp, &encoded).map_err(|e| format!("write thumbnail failed: {e}"))?;
    if target.is_file() {
        let _ = fs::remove_file(&temp);
    } else if let Err(error) = fs::rename(&temp, &target) {
        if target.is_file() {
            let _ = fs::remove_file(&temp);
        } else {
            let _ = fs::remove_file(&temp);
            return Err(format!("publish thumbnail failed: {error}"));
        }
    }
    Ok(Some(target))
}

/// The file to read for a reported image path: the path itself, or a unique
/// near miss in the same folder (see `read_image_data_url`).
pub(crate) fn resolve_image_path(path: &str) -> Result<std::path::PathBuf, String> {
    use std::fs;
    use std::path::PathBuf;

    let requested = PathBuf::from(path);
    if requested.is_file() {
        return Ok(requested);
    }
    let not_found = || format!("not a file: {path}");
    let Some(dir) = requested.parent() else {
        return Err(not_found());
    };
    if !dir.is_dir() {
        return Err(not_found());
    }
    let name = requested
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if name.is_empty() {
        return Err(not_found());
    }
    // A one- or two-letter name matches half the folder; only guess when the
    // requested name carries enough of itself to be a real near miss.
    let stem = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name);
    if stem.chars().count() < 3 {
        return Err(not_found());
    }
    let wanted = name.to_lowercase();
    let is_image_name = |file: &str| -> bool {
        const IMAGE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
        file.rsplit_once('.')
            .map(|(_, ext)| IMAGE_EXTS.contains(&ext))
            .unwrap_or(false)
    };
    let mut same_name: Vec<PathBuf> = Vec::new();
    let mut name_suffix: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let candidate = entry.file_name().to_string_lossy().to_lowercase();
        if !is_image_name(&candidate) {
            continue;
        }
        if candidate == wanted {
            same_name.push(entry.path());
        } else if candidate.ends_with(&wanted) {
            name_suffix.push(entry.path());
        }
    }
    if same_name.len() == 1 {
        return Ok(same_name.remove(0));
    }
    if name_suffix.len() == 1 {
        return Ok(name_suffix.remove(0));
    }
    Err(not_found())
}

/// 文件清单剪贴板（CF_HDROP，资源管理器复制）：粘贴时把 webview 给的
/// `File`（只有名字和大小，没有路径）配上真实路径，按路径附加（与拖放同款）。
#[tauri::command(async)]
pub fn clipboard_files() -> Result<Vec<serde_json::Value>, String> {
    let mut out = Vec::new();
    for path in crate::computer::win::clipboard_file_paths() {
        // 大小与目录标记在粘贴配对时用：名字 NFC 相同 +（普通文件）大小相同。
        let meta = std::fs::metadata(&path).ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let name = path.rsplit(['\\', '/']).next().unwrap_or(&path).to_string();
        out.push(serde_json::json!({ "path": path, "name": name, "size": size, "isDir": is_dir }));
    }
    Ok(out)
}

// Time plus an image header is not unique. Identical-size screenshots can
// share the same header, and concurrent windows can write in the same tick.
fn write_paste_image(
    dir: &std::path::Path,
    ms: u128,
    ext: &str,
    bytes: &[u8],
) -> std::io::Result<String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    for _ in 0..64 {
        let seq = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let name = format!("paste-{ms}-{seq:04x}.{ext}");
        match crate::storage::write_new(&dir.join(&name), bytes, false) {
            Ok(()) => return Ok(name),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(std::io::ErrorKind::AlreadyExists.into())
}

/// Materialize a clipboard/paste image (base64) under `~/.marionette/clipboard/`.
/// Returns an absolute path so the rest of the path-based image pipeline can reuse it.
#[tauri::command(async)]
pub fn save_pasted_image(
    base64_data: String,
    mime_type: Option<String>,
) -> Result<serde_json::Value, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    let raw = base64_data.trim();
    // data:image/png;base64,.... from the web layer is accepted too.
    let b64 = raw
        .split_once("base64,")
        .map(|(_, rest)| rest.trim())
        .unwrap_or(raw);
    let bytes = B64
        .decode(b64)
        .map_err(|e| format!("invalid base64 image data: {e}"))?;
    if bytes.is_empty() {
        return Err("empty image data".into());
    }
    const MAX_BYTES: usize = 12 * 1024 * 1024;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "image too large ({} MB > 12 MB)",
            bytes.len() / (1024 * 1024)
        ));
    }

    let mime_raw = mime_type
        .as_deref()
        .unwrap_or("image/png")
        .trim()
        .to_ascii_lowercase();
    // Strip parameters: "image/png; charset=..." → "image/png"
    let mime = mime_raw.split(';').next().unwrap_or("image/png").trim();
    let (ext, mime_out) = match mime {
        "image/jpeg" | "image/jpg" => ("jpg", "image/jpeg"),
        "image/gif" => ("gif", "image/gif"),
        "image/webp" => ("webp", "image/webp"),
        "image/bmp" => ("bmp", "image/bmp"),
        "image/svg+xml" => ("svg", "image/svg+xml"),
        "image/png" => ("png", "image/png"),
        // Screenshots / unknown bitmap → png is the safe default.
        _ => ("png", "image/png"),
    };

    let dir = crate::app_paths::global_dir()?.join("clipboard");
    fs::create_dir_all(&dir).map_err(|e| format!("create clipboard dir failed: {e}"))?;

    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let name = write_paste_image(&dir, ms, ext, &bytes)
        .map_err(|e| format!("write pasted image failed: {e}"))?;
    let path = dir.join(&name);
    let path_str = path.to_string_lossy().to_string();
    Ok(serde_json::json!({
        "path": path_str,
        "mimeType": mime_out,
        "byteLength": bytes.len(),
        "name": name,
    }))
}

// Staged files can be edited outside Marionette. An unchanged name is not
// proof that we would attach the text the user actually pasted this time.
fn matches_staged_text(path: &std::path::Path, bytes: &[u8]) -> bool {
    use std::io::Read;
    let Ok(meta) = path.symlink_metadata() else { return false };
    if !meta.is_file() || meta.len() != bytes.len() as u64 {
        return false;
    }
    let Ok(file) = std::fs::File::open(path) else { return false };
    let mut stored = Vec::with_capacity(bytes.len());
    file.take(bytes.len() as u64 + 1).read_to_end(&mut stored).is_ok() && stored == bytes
}

#[cfg(test)]
mod paste_storage_tests {
    use super::{matches_staged_text, write_paste_image};
    use std::{fs, time::{SystemTime, UNIX_EPOCH}};

    #[test]
    fn same_tick_images_stay_distinct_and_changed_content_is_not_reused() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("marionette-paste-{}-{stamp}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let saved = std::thread::scope(|scope| {
            let tasks: Vec<_> = (0..12u8).map(|id| {
                let dir = &dir;
                scope.spawn(move || {
                    let mut content = [9u8; 40];
                    content[39] = id;
                    let name = write_paste_image(dir, 1000, "png", &content).unwrap();
                    (dir.join(name), content)
                })
            }).collect();
            tasks.into_iter().map(|task| task.join().unwrap()).collect::<Vec<_>>()
        });
        for (path, bytes) in saved {
            assert_eq!(fs::read(&path).unwrap(), bytes);
            fs::remove_file(path).unwrap();
        }
        let text = dir.join("paste.txt");
        fs::write(&text, "first").unwrap();
        assert!(matches_staged_text(&text, b"first"));
        fs::write(&text, "later").unwrap();
        assert!(!matches_staged_text(&text, b"first"));
        assert!(!matches_staged_text(&text, b"late"));
        assert!(matches_staged_text(&text, b"later"));
        fs::remove_file(text).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}

/// Materialize a folded large paste under `~/.marionette/attachments/pasted-text/`.
/// Content-addressed (SHA-256), so repeated paste events reuse one owned file
/// instead of accumulating copies or duplicate attachment chips.
#[tauri::command(async)]
pub fn save_pasted_text(text: String) -> Result<serde_json::Value, String> {
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    if text.is_empty() {
        return Err("empty pasted text".into());
    }
    let bytes = text.as_bytes();
    const MAX_BYTES: usize = 8 * 1024 * 1024;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "pasted text too large ({} KiB > {} KiB)",
            bytes.len() / 1024,
            MAX_BYTES / 1024
        ));
    }

    let digest = Sha256::digest(bytes);
    let hash = digest
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let name = format!("paste-{}.txt", &hash[..16]);
    let dir = crate::app_paths::global_dir()?
        .join("attachments")
        .join("pasted-text");
    fs::create_dir_all(&dir).map_err(|e| format!("create pasted-text dir failed: {e}"))?;

    let path = dir.join(&name);
    if !path.try_exists().map_err(|e| format!("inspect pasted text failed: {e}"))? {
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        let seq = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let tmp = dir.join(format!(".{name}.{}.{seq}.tmp", std::process::id()));
        crate::storage::write_new(&tmp, bytes, false)
            .map_err(|e| format!("write pasted text failed: {e}"))?;
        if let Err(err) = fs::rename(&tmp, &path) {
            let _ = fs::remove_file(&tmp);
            if !matches_staged_text(&path, bytes) {
                return Err(format!("write pasted text failed: {err}"));
            }
        }
    } else if !matches_staged_text(&path, bytes) {
        return Err(crate::ts!(
            "暂存的文本已被更改或无法读取",
            "The saved text has changed or cannot be read"
        ));
    }

    Ok(serde_json::json!({
        "path": path.to_string_lossy().to_string(),
        "name": name,
        "byteLength": bytes.len(),
        "sha256": hash,
    }))
}

#[tauri::command(async)]
pub fn cancel_acp_session(session_id: String, state: State<'_, AppState>) -> Result<bool, String> {
    state.acp.cancel_with_status(&session_id)
}

/// 后台任务面板：ACP `terminal/*` 宿主里所有活的/已结束未清理的命令。
#[tauri::command(async)]
pub fn list_acp_terminals(state: State<'_, AppState>) -> Result<Vec<serde_json::Value>, String> {
    state.acp.list_terminals()
}

#[tauri::command(async)]
pub fn list_acp_terminal_outputs(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    state.acp.terminal_outputs()
}

/// 后台任务面板：终止一个 agent 起的后台命令（同 terminal/kill，不清理条目，
/// 保留退出码供面板展示）。
#[tauri::command(async)]
pub fn kill_acp_terminal(
    terminal_id: String,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .kill_terminal(&terminal_id, &session_id)
        .map_err(|err| err.message().to_string())
}

#[tauri::command(async)]
pub fn get_session_capabilities(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Option<crate::acp::CapabilitySnapshot>, String> {
    let _trace = crate::debug_log::CmdTrace::new("get_session_capabilities");
    Ok(state.acp.live_capabilities(&session_id))
}

/// Codex goal control: `set` / `pause` / `resume` / `clear` over the adapter's
/// `_session/goal` extension. Returns the goal snapshot the adapter publishes
/// separately, so the UI keeps following `session_info_update` events.
#[tauri::command]
pub async fn codex_goal_control(
    session_id: String,
    action: String,
    objective: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let acp = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || {
        acp.codex_goal_control(&session_id, &action, objective.as_deref())
    })
    .await
    .map_err(|error| format!("Goal control task failed: {error}"))?
    .map(|_| ())
}

/// Blocks on a 60s RPC round-trip, and `expand_config_updates` can issue several
/// in a row — so this goes to the blocking pool, not a tokio worker. `(async)`
/// alone would run the wait *on* a worker thread, and those same workers are
/// what deliver every other command's response.
#[tauri::command]
pub async fn update_acp_session(
    session_id: String,
    config: serde_json::Value,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let acp = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || acp.update_session(&session_id, config))
        .await
        .map_err(|error| format!("ACP update task failed: {error}"))?
}

/// Blocks on `child.kill()` + `child.wait()` — blocking pool, same reasoning as
/// `update_acp_session` above.
#[tauri::command]
pub async fn stop_acp_session(
    session_id: String,
    idle_only: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let acp = state.acp.clone();
    let sid = session_id.clone();
    // An idle UI snapshot can be stale by the time a maintenance request
    // arrives. Retire the prompt slot under the same lock as session removal.
    tauri::async_runtime::spawn_blocking(move || {
        if idle_only == Some(true) {
            acp.stop_if_idle(&sid)
        } else {
            acp.stop(&sid)
        }
    })
        .await
        .map_err(|error| format!("ACP stop task failed: {error}"))??;
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_status(&session_id, "exited")
}

/// X3（2026-11-06 内存压制批）：把空闲会话进程树的物理工作集压出去。
/// 前端巡逻 tick 已保证 waiting + 安静≥2min + 非 busy；这里纯机械执行，
/// 不碰进程生死。返回 {trimmed, total}；total=0 表示会话不在表或 job
/// 降级（沙箱收编）——前端把它当「这次没什么可压」即可。
#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn trim_session_working_set(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let acp = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || acp.trim_session_tree(&session_id))
        .await
        .map_err(|error| format!("trim task failed: {error}"))
        .map(|counts| {
            let (trimmed, total) = counts.unwrap_or((0, 0));
            serde_json::json!({ "trimmed": trimmed, "total": total })
        })
}

#[tauri::command(async)]
pub fn append_debug_log(
    window: tauri::Window,
    source: String,
    level: String,
    session_id: String,
    summary: String,
    detail: Option<String>,
) {
    // 前端 60s 心跳同时喂 webview 自愈看门狗（webview_recovery）。
    if source == "ui-heartbeat" {
        crate::webview_recovery::note_heartbeat(window.label());
    }
    crate::debug_log::append(&source, &level, &session_id, &summary, detail.as_deref());
}

/// 前端帧活性探测的结果（`webview_recovery` 形态 B：JS 活着但网页不出帧）。
/// 只喂看门狗，不写日志——前端每 20s 上报一次，状态翻转才由看门狗记一笔。
#[tauri::command(async)]
pub fn report_ui_frames(window: tauri::Window, frames_alive: bool) {
    crate::webview_recovery::note_frames(window.label(), frames_alive);
}

#[tauri::command]
pub fn debug_log_path() -> String {
    let _trace = crate::debug_log::CmdTrace::new("debug_log_path");
    crate::debug_log::log_path_display()
}

/// Probe billing/balance for the active OpenCode-style model id (`provider/model`).
/// Uses keys from OpenCode `auth.json`; never returns secrets.
#[tauri::command(async)]
pub fn probe_provider_usage(
    model_id: Option<String>,
) -> crate::provider_usage::ProviderUsageSnapshot {
    crate::provider_usage::probe_provider_usage(model_id)
}

/// Grok weekly credit usage via ACP extension `_x.ai/billing` (live session only).
/// Same data the TUI `/usage` panel shows (`creditUsagePercent` + period end).
#[tauri::command(async)]
pub fn probe_acp_billing(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _trace = crate::debug_log::CmdTrace::new("probe_acp_billing");
    state.acp.probe_billing(&session_id)
}

/// Answer a pending ACP `session/request_permission` prompt.
#[tauri::command(async)]
pub fn respond_acp_permission(
    request_id: String,
    option_id: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .respond_permission(&request_id, &option_id)
        .map(|()| emit_resolved(&app, &request_id, "permission/resolved"))
}

/// Answer a pending `_x.ai/ask_user_question` multi-choice prompt.
#[tauri::command(async)]
pub fn respond_acp_question(
    request_id: String,
    answers: serde_json::Value,
    declined: bool,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .respond_question(&request_id, answers, declined)
        .map(|()| emit_resolved(&app, &request_id, "question/resolved"))
}

/// Answer a pending Grok `_x.ai/exit_plan_mode` plan-approval prompt.
///
/// `decision`: `"approve"` | `"request_changes"` | `"abandon"`.
/// `feedback` is freeform revision notes for request_changes (optional).
#[tauri::command(async)]
pub fn respond_acp_plan_approval(
    request_id: String,
    decision: String,
    feedback: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .respond_plan_approval(&request_id, &decision, feedback)
        .map(|()| emit_resolved(&app, &request_id, "plan/resolved"))
}

/// Broadcast a `*/resolved` UI event after any successful waiter resolve so
/// every surface (UI cards, telegram tracker) drops the request. request_id
/// embeds the session (`<session>:<kind>:<seq>`); unknown shapes are skipped.
fn emit_resolved(app: &tauri::AppHandle, request_id: &str, method: &str) {
    let session_id = request_id
        .rsplit_once(":perm:")
        .or_else(|| request_id.rsplit_once(":ask:"))
        .or_else(|| request_id.rsplit_once(":plan:"))
        .or_else(|| request_id.rsplit_once(":elic:"))
        .map(|(session, _)| session.to_string())
        .unwrap_or_default();
    if session_id.is_empty() {
        return;
    }
    crate::acp::emit_ui_event(
        app,
        &session_id,
        "system",
        Some(method),
        serde_json::json!({ "requestId": request_id }),
    );
}

