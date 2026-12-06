//! ACP 事件投递日志（2026-12-06）：后端发给界面的每一条事件，在发出的同一条
//! 路径上先排队落盘；页面重载了、被杀了、冻住了，之后还能按游标补收。
//!
//! 为什么需要它：`emit_acp_event` 是 fire-and-forget。事件只有送到**正在听的那
//! 张页面**才算到达——页面重载、渲染进程被杀、主线程冻住期间发出的事件，页面
//! 永远收不到；唯一的补发来源是内存里每会话 2048 条的环
//! （`acp::REPLAY_RING_CAP_PER_SESSION`），页面不在的这段时间一长就轮转出去，
//! 中间那段永远补不回来。
//!
//! **被挂起（TrySuspend）的页面不在此列**（2026-12-06 实测，S1/S4）：挂起期间
//! 发出的事件由 WebView2 排队，恢复的瞬间原样送达——2608 条一条不少。所以这个
//! 日志服务的不是「最小化」，是「页面不在 / 不动」：重载与被杀的间隙、冻住时的
//! 投递缺口、超过环容量的长间隙。回归场景 S5（`verify-durability-e2e.mjs`）把
//! 页面整个换走，让一整个回合在无人监听时跑完，回来后必须从日志补齐。
//!
//! 设计（codeg 的 ACP-native transcript / t3code 的 event log 的最小集）：
//! - **先记后发**：`emit_acp_event` 先 [`record`] 再 emit。队列有界、`try_send`，
//!   满了丢弃并计数，**绝不反压事件派发线程**；磁盘 IO 在每会话一个 writer 线程。
//! - 行形状 `{"s":<emit seq>,"k":<kind>,"m":<method>,"d":<data>}`。`s` 就是
//!   `acp-event` 的 `seq`（每次应用运行从 1 重数），所以本日志**只在同一次应用
//!   运行内有意义**：启动时整个目录清空（[`clear_previous_run`]）。
//! - **按游标回收**：转录每落盘一次，前端带来 `appliedSeq`
//!   （`storage::TranscriptCursor`）→ [`note_applied`]。当前文件写到
//!   [`ROTATE_BYTES`] 就轮转成一段；`appliedSeq` 追上某一段的最后一条，那段整段
//!   删除——不重写、不搬数据，writer 永不因回收而落后。会话停掉且游标到末尾
//!   → 文件全删。
//! - **补收**：`acp::replay_events` 在内存环覆盖不到游标时来读这里；环覆盖得住
//!   时一次 IO 都不做。
//!
//! 红线：
//! - 只存 RAW 事件的拷贝，**不整理、不生成转录**（P0-2 sole-writer：转录只有
//!   前端 `useSessionRails.persistSessionNow` 写）。
//! - 测试走 `set_root_override_for_tests` + 进程级沙箱锁，绝不碰真实 `~/.marionette`。
//! - 逃生门：`MARIONETTE_DISABLE_ACP_JOURNAL=1` 整体关闭（启动时读一次）。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};

/// Events the writer may have queued before `record` starts dropping. It only
/// ever appends, so in practice it never fills; a full queue means the disk is
/// wedged, and blocking the ACP reader would be worse than a hole in a journal.
const QUEUE_CAP: usize = 4096;
const ROTATE_BYTES: u64 = 8 * 1024 * 1024;

static ENABLED: AtomicBool = AtomicBool::new(true);
static ROTATE_BYTES_OVERRIDE: AtomicU64 = AtomicU64::new(0);

fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

fn rotate_bytes() -> u64 {
    match ROTATE_BYTES_OVERRIDE.load(Ordering::Relaxed) {
        0 => ROTATE_BYTES,
        bytes => bytes,
    }
}

enum Msg {
    Event(Value),
    /// The transcript on disk now contains everything up to this emit seq.
    Applied(u64),
}

struct Handle {
    tx: std::sync::mpsc::SyncSender<Msg>,
    /// Events lost because the writer queue was full.
    dropped: Arc<AtomicU64>,
}

static ROOT_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

fn journals() -> &'static Mutex<HashMap<String, Handle>> {
    static JOURNALS: OnceLock<Mutex<HashMap<String, Handle>>> = OnceLock::new();
    JOURNALS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Emit seq up to which the transcript is known to be on disk, per session.
fn applied_map() -> &'static Mutex<HashMap<String, u64>> {
    static APPLIED: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    APPLIED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Highest emit seq ever recorded for a session in this app run. Outlives the
/// writer: after the session stops it is what tells a late flush the journal
/// can be released.
fn last_seq_map() -> &'static Mutex<HashMap<String, u64>> {
    static LAST_SEQ: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    LAST_SEQ.get_or_init(|| Mutex::new(HashMap::new()))
}

fn root() -> Result<PathBuf, String> {
    if let Ok(Some(dir)) = ROOT_OVERRIDE.lock().map(|slot| slot.clone()) {
        return Ok(dir);
    }
    crate::app_paths::global_dir().map(|dir| dir.join("acp-journal"))
}

fn current_path(root: &Path, session_id: &str) -> PathBuf {
    root.join(format!("{session_id}.jsonl"))
}

fn segment_path(root: &Path, session_id: &str, generation: u64) -> PathBuf {
    root.join(format!("{session_id}.{generation}.seg.jsonl"))
}

/// `(generation, path)` of a session's rotated segments, oldest first.
fn segment_files(root: &Path, session_id: &str) -> Vec<(u64, PathBuf)> {
    let prefix = format!("{session_id}.");
    let mut segments = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return segments;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(stem) = name.strip_prefix(&prefix) else {
            continue;
        };
        let Some(digits) = stem.strip_suffix(".seg.jsonl") else {
            continue;
        };
        if let Ok(generation) = digits.parse::<u64>() {
            segments.push((generation, entry.path()));
        }
    }
    segments.sort();
    segments
}

fn drop_files(root: &Path, session_id: &str) {
    let _ = std::fs::remove_file(current_path(root, session_id));
    for (_, path) in segment_files(root, session_id) {
        let _ = std::fs::remove_file(path);
    }
}

/// Start journalling a dialog. Idempotent. Called where the ACP session is
/// created, before any of its events is dispatched.
///
/// File IO (mkdir, open) stays outside the registry lock.
pub fn register(session_id: &str) {
    if !enabled() || crate::chief::tee::validate_session_id(session_id).is_err() {
        return;
    }
    let Ok(root) = root() else { return };
    if std::fs::create_dir_all(&root).is_err() {
        return;
    }
    let map = journals();
    if let Ok(guard) = map.lock() {
        if guard.contains_key(session_id) {
            return;
        }
    }
    let (tx, rx) = std::sync::mpsc::sync_channel::<Msg>(QUEUE_CAP);
    // The writer outlives this call; it exits when the last sender is dropped.
    spawn_writer(session_id.to_string(), root, rx);
    let mut guard = match map.lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    if guard.contains_key(session_id) {
        // Lost to a concurrent register: drop the sender so our writer exits.
        drop(tx);
        return;
    }
    guard.insert(
        session_id.to_string(),
        Handle {
            tx,
            dropped: Arc::new(AtomicU64::new(0)),
        },
    );
}

/// Highest emit seq recorded for this session in this app run, if any.
pub fn highest_seq(session_id: &str) -> Option<u64> {
    last_seq_map().lock().ok()?.get(session_id).copied()
}

/// Events this session lost because the writer could not keep up. Diagnostics
/// only; a hole in the journal shows up as a `gap` in the replay log line.
pub fn dropped(session_id: &str) -> u64 {
    journals()
        .lock()
        .ok()
        .and_then(|map| map.get(session_id).map(|handle| handle.dropped.load(Ordering::Relaxed)))
        .unwrap_or(0)
}

/// Queue one event for the writer. Returns false when it was dropped (queue
/// full, session not journaled, or the journal is off) — the caller just
/// carries on and emits.
pub fn record(
    session_id: &str,
    seq: u64,
    kind: &str,
    method: Option<&str>,
    data: &Value,
) -> bool {
    if !enabled() {
        return false;
    }
    let sender = journals()
        .lock()
        .ok()
        .and_then(|map| {
            map.get(session_id)
                .map(|handle| (handle.tx.clone(), handle.dropped.clone()))
        });
    let Some((tx, dropped)) = sender else {
        return false;
    };
    let event = json!({ "s": seq, "k": kind, "m": method, "d": data });
    if let Ok(mut last) = last_seq_map().lock() {
        let entry = last.entry(session_id.to_string()).or_insert(0);
        if seq > *entry {
            *entry = seq;
        }
    }
    match tx.try_send(Msg::Event(event)) {
        Ok(()) => true,
        Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => {
            dropped.fetch_add(1, Ordering::Relaxed);
            false
        }
    }
}

/// The transcript of this dialog is on disk up to `seq`. Tells the writer it
/// may release rotated segments it no longer needs; if the session has already
/// stopped, releases the whole journal once the cursor reaches its end.
pub fn note_applied(session_id: &str, seq: u64) {
    if !enabled() {
        return;
    }
    let sender = journals()
        .lock()
        .ok()
        .and_then(|map| map.get(session_id).map(|handle| handle.tx.clone()));
    if let Ok(mut applied) = applied_map().lock() {
        let entry = applied.entry(session_id.to_string()).or_insert(0);
        if seq > *entry {
            *entry = seq;
        }
    }
    match sender {
        Some(tx) => {
            // A full queue only delays the release: the next flush sends a later seq.
            let _ = tx.try_send(Msg::Applied(seq));
        }
        None => release_if_covered(session_id),
    }
}

/// Stop journalling a dialog: the writer drains what it has and exits. Never
/// blocks — the drain happens on the writer thread.
pub fn unregister(session_id: &str) {
    if let Ok(mut map) = journals().lock() {
        map.remove(session_id);
    }
}

/// `(applied up to, highest recorded)` for a session that has both.
fn covered_state(session_id: &str) -> Option<(u64, u64)> {
    let applied = applied_map().lock().ok()?.get(session_id).copied()?;
    let last = last_seq_map().lock().ok()?.get(session_id).copied()?;
    Some((applied, last))
}

fn release_if_covered(session_id: &str) {
    let Some((applied, last)) = covered_state(session_id) else {
        return;
    };
    if applied < last {
        return;
    }
    if let Ok(root) = root() {
        drop_files(&root, session_id);
    }
    if let Ok(mut applied) = applied_map().lock() {
        applied.remove(session_id);
    }
    if let Ok(mut last) = last_seq_map().lock() {
        last.remove(session_id);
    }
}

/// One journalled event.
pub struct Row {
    pub seq: u64,
    pub kind: String,
    pub method: Option<String>,
    pub data: Value,
}

/// Events with `seq > since`, oldest first, at most `limit`. Reads the rotated
/// segments in order and then the current file. A torn last line (the writer
/// is mid-append) fails to parse and is skipped; it is still in the ring.
pub fn replay(session_id: &str, since: u64, limit: usize) -> Vec<Row> {
    if !enabled() || limit == 0 {
        return Vec::new();
    }
    // Nothing was ever recorded past the cursor: no IO at all.
    if !highest_seq(session_id).is_some_and(|last| last > since) {
        return Vec::new();
    }
    let Ok(root) = root() else {
        return Vec::new();
    };
    let mut rows: Vec<Row> = Vec::new();
    let files = segment_files(&root, session_id)
        .into_iter()
        .map(|(_, path)| path)
        .chain([current_path(&root, session_id)]);
    for path in files {
        if rows.len() >= limit {
            break;
        }
        let Ok(file) = File::open(&path) else {
            continue;
        };
        for line in BufReader::new(file).lines() {
            let Ok(line) = line else { break };
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(seq) = value.get("s").and_then(Value::as_u64) else {
                continue;
            };
            if seq <= since {
                continue;
            }
            let (Some(kind), Some(data)) = (
                value.get("k").and_then(Value::as_str),
                value.get("d").cloned(),
            ) else {
                continue;
            };
            rows.push(Row {
                seq,
                kind: kind.to_string(),
                method: value.get("m").and_then(Value::as_str).map(str::to_string),
                data,
            });
            if rows.len() >= limit {
                break;
            }
        }
    }
    rows
}

/// Delete every journal from the previous app run. Their `s` values belong to
/// a seq space that no longer exists. Startup only, before the first register.
pub fn clear_previous_run() {
    if let Ok(root) = root() {
        let _ = std::fs::remove_dir_all(&root);
    }
}

pub fn set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}

fn spawn_writer(session_id: String, root: PathBuf, rx: Receiver<Msg>) {
    std::thread::Builder::new()
        .name(format!("acp-journal-{session_id}"))
        .spawn(move || {
            let open = |path: &Path| -> Option<(BufWriter<File>, u64)> {
                let file = OpenOptions::new().create(true).append(true).open(path).ok()?;
                let bytes = file.metadata().map(|meta| meta.len()).unwrap_or(0);
                Some((BufWriter::new(file), bytes))
            };
            let path = current_path(&root, &session_id);
            let (mut writer, mut bytes) = match open(&path) {
                Some(opened) => opened,
                None => {
                    crate::debug_log::append(
                        "acp-journal",
                        "error",
                        &session_id,
                        "journal file open failed; events for this session are not journaled",
                        None,
                    );
                    return;
                }
            };
            // `(path, highest emit seq written into it)`, oldest first.
            let mut segments: Vec<(PathBuf, u64)> = Vec::new();
            let mut generation: u64 = 0;
            let mut applied: u64 = 0;
            let mut last_written: u64 = 0;
            for msg in rx {
                match msg {
                    Msg::Event(event) => {
                        if bytes >= rotate_bytes() {
                            let _ = writer.flush();
                            drop(writer);
                            let segment = segment_path(&root, &session_id, generation);
                            if std::fs::rename(&path, &segment).is_ok() {
                                segments.push((segment, last_written));
                                generation += 1;
                            }
                            // A failed rename leaves everything in one file:
                            // larger than intended, still complete.
                            let (next, next_bytes) = match open(&path) {
                                Some(opened) => opened,
                                None => {
                                    crate::debug_log::append(
                                        "acp-journal",
                                        "error",
                                        &session_id,
                                        "journal reopen after rotation failed",
                                        None,
                                    );
                                    return;
                                }
                            };
                            writer = next;
                            bytes = next_bytes;
                        }
                        let Ok(line) = serde_json::to_string(&event) else {
                            continue;
                        };
                        // One line per write, flushed at once: a reader sees
                        // every row the writer has taken; what is still queued
                        // is in the ring.
                        if writeln!(writer, "{line}").is_ok() && writer.flush().is_ok() {
                            bytes += line.len() as u64 + 1;
                            last_written = last_written
                                .max(event.get("s").and_then(Value::as_u64).unwrap_or(0));
                        }
                    }
                    Msg::Applied(seq) => {
                        applied = applied.max(seq);
                        segments.retain(|(segment, last)| {
                            if *last <= applied {
                                let _ = std::fs::remove_file(segment);
                                false
                            } else {
                                true
                            }
                        });
                    }
                }
            }
            // Sender gone: drained. Leave nothing behind once it is all folded.
            let _ = writer.flush();
            if last_written <= applied && segments.iter().all(|(_, last)| *last <= applied) {
                drop_files(&root, &session_id);
            }
        })
        .expect("spawn acp journal writer");
}

#[cfg(test)]
pub fn set_root_override_for_tests(path: Option<PathBuf>) {
    if let Ok(mut slot) = ROOT_OVERRIDE.lock() {
        *slot = path;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Registry, override and the rotation size are process-wide statics.
    static SANDBOX_LOCK: Mutex<()> = Mutex::new(());

    struct Sandbox {
        _guard: std::sync::MutexGuard<'static, ()>,
        root: PathBuf,
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            set_root_override_for_tests(None);
            ROTATE_BYTES_OVERRIDE.store(0, Ordering::Relaxed);
            if let Ok(mut map) = journals().lock() {
                map.clear();
            }
            if let Ok(mut map) = applied_map().lock() {
                map.clear();
            }
            if let Ok(mut map) = last_seq_map().lock() {
                map.clear();
            }
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn sandbox(name: &str) -> Sandbox {
        let guard = SANDBOX_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let root = std::env::temp_dir().join(format!(
            "acp-journal-test-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        set_root_override_for_tests(Some(root.clone()));
        Sandbox {
            _guard: guard,
            root,
        }
    }

    fn record_events(session: &str, from: u64, count: u64) {
        for seq in from..from + count {
            assert!(record(session, seq, "acp", Some("session/update"), &json!({ "n": seq })));
        }
    }

    /// Wait until the writer has made `count` rows after `since` readable.
    fn wait_rows(session: &str, since: u64, count: usize) -> Vec<Row> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let rows = replay(session, since, usize::MAX);
            if rows.len() >= count || std::time::Instant::now() >= deadline {
                return rows;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    fn file_count(root: &Path) -> usize {
        std::fs::read_dir(root).map(|entries| entries.count()).unwrap_or(0)
    }

    #[test]
    fn rows_come_back_in_seq_order_after_the_cursor() {
        // The guard is only kept alive for the test's duration.
        let _sandbox = sandbox("order");
        register("session_order");
        record_events("session_order", 1, 5);
        let rows = wait_rows("session_order", 0, 5);
        assert_eq!(
            rows.iter().map(|row| row.seq).collect::<Vec<_>>(),
            vec![1, 2, 3, 4, 5]
        );
        assert_eq!(rows[2].method.as_deref(), Some("session/update"));
        assert_eq!(rows[2].data, json!({ "n": 3 }));
        let tail = wait_rows("session_order", 3, 2);
        assert_eq!(tail.iter().map(|row| row.seq).collect::<Vec<_>>(), vec![4, 5]);
        assert_eq!(replay("session_order", 4, 10).len(), 1, "limit is a cap, not a page size");
        assert!(replay("session_order", 5, 10).is_empty(), "nothing past the cursor: no rows");
        assert!(replay("session_never", 0, 10).is_empty(), "never journaled: no rows");
    }

    #[test]
    fn rotation_keeps_reading_order_and_applied_releases_segments() {
        let sandbox = sandbox("rotate");
        // Each row is ~40 bytes: a 120-byte file rotates every three rows.
        ROTATE_BYTES_OVERRIDE.store(120, Ordering::Relaxed);
        register("session_rotate");
        record_events("session_rotate", 1, 9);
        let rows = wait_rows("session_rotate", 0, 9);
        assert_eq!(rows.iter().map(|row| row.seq).collect::<Vec<_>>(), (1..=9).collect::<Vec<_>>());
        let segments = segment_files(&sandbox.root, "session_rotate");
        assert!(
            segments.len() >= 2,
            "expected the file to rotate, got {} segments",
            segments.len()
        );

        // The transcript reached seq 6: every segment ending at or before it goes.
        note_applied("session_rotate", 6);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while segment_files(&sandbox.root, "session_rotate").len() >= segments.len()
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let kept = segment_files(&sandbox.root, "session_rotate");
        assert!(
            kept.len() < segments.len(),
            "a covered segment must be released: had {}, kept {}",
            segments.len(),
            kept.len()
        );
        // Nothing past the cursor was lost by the release.
        let tail = wait_rows("session_rotate", 6, 3);
        assert_eq!(tail.iter().map(|row| row.seq).collect::<Vec<_>>(), vec![7, 8, 9]);
    }

    #[test]
    fn a_stopped_session_is_released_once_the_cursor_catches_up() {
        let sandbox = sandbox("release");
        register("session_release");
        record_events("session_release", 1, 4);
        wait_rows("session_release", 0, 4);
        unregister("session_release");
        // Late events after unregister are not journaled, and do not panic.
        assert!(!record("session_release", 5, "acp", None, &json!(null)));

        // The cursor is still behind: the journal stays for a later catch-up.
        note_applied("session_release", 2);
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert_eq!(file_count(&sandbox.root), 1, "an uncovered journal is kept");

        note_applied("session_release", 4);
        assert_eq!(file_count(&sandbox.root), 0, "a fully covered journal is released");
        assert!(highest_seq("session_release").is_none());
    }

    #[test]
    fn disabled_journal_records_and_replays_nothing() {
        let sandbox = sandbox("disabled");
        set_enabled(false);
        register("session_off");
        assert!(!record("session_off", 1, "acp", None, &json!(1)));
        note_applied("session_off", 1);
        assert!(replay("session_off", 0, 10).is_empty());
        assert_eq!(file_count(&sandbox.root), 0, "a disabled journal creates no files");
        set_enabled(true);
    }

    #[test]
    fn clear_previous_run_removes_every_file() {
        let sandbox = sandbox("clear");
        std::fs::write(sandbox.root.join("session_old.jsonl"), "{\"s\":1}\n").unwrap();
        std::fs::write(sandbox.root.join("session_old.0.seg.jsonl"), "{\"s\":0}\n").unwrap();
        clear_previous_run();
        assert!(!sandbox.root.exists());
    }
}
