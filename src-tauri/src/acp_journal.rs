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
//!   满了丢弃并计数，**绝不反压事件派发线程**。磁盘 IO 失败时，writer 退避后从原位置重试。
//!   重连时下一名 writer 等前一名释放文件，之前尚未写入转录的段继续保留。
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
use std::io::{self, BufRead, BufReader, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError};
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

#[derive(Default)]
struct Progress {
    pending: AtomicU64,
    dropped: AtomicU64,
}

// Count events from before try_send through the last byte of the write.
// Refused enqueues and teardown of a disconnected queue take this same path.
struct QueuedEvent {
    row: Value,
    progress: Arc<Progress>,
    written: bool,
}

impl Drop for QueuedEvent {
    fn drop(&mut self) {
        if !self.written {
            self.progress.dropped.fetch_add(1, Ordering::Relaxed);
        }
        self.progress.pending.fetch_sub(1, Ordering::Release);
    }
}

enum Msg {
    Event(QueuedEvent),
    /// The transcript on disk now contains everything up to this emit seq.
    Applied(u64),
}

type Sender = std::sync::mpsc::SyncSender<Msg>;

#[derive(Default)]
struct Handle {
    // One open queue per session. A stopped writer can still be draining.
    tx: Option<Arc<Sender>>,
    // A disconnected channel signals that the preceding writer or cleanup has
    // released the files. Only background writers wait on it.
    done: Option<Receiver<()>>,
    last: u64,
    applied: u64,
    progress: Arc<Progress>,
}

impl Handle {
    fn busy(&self) -> bool {
        self.done
            .as_ref()
            .is_some_and(|rx| matches!(rx.try_recv(), Err(TryRecvError::Empty)))
    }
}

static ROOT_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

fn journals() -> &'static Mutex<HashMap<String, Handle>> {
    static JOURNALS: OnceLock<Mutex<HashMap<String, Handle>>> = OnceLock::new();
    JOURNALS.get_or_init(|| Mutex::new(HashMap::new()))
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
    try_segment_files(root, session_id).unwrap_or_default()
}

fn try_segment_files(root: &Path, session_id: &str) -> io::Result<Vec<(u64, PathBuf)>> {
    let prefix = format!("{session_id}.");
    let mut segments = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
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
    Ok(segments)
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
    let Ok(mut map) = journals().lock() else { return };
    let entry = map.entry(session_id.to_owned()).or_default();
    if entry.tx.is_some() {
        return;
    }
    let (tx, rx) = std::sync::mpsc::sync_channel::<Msg>(QUEUE_CAP);
    let tx = Arc::new(tx);
    let live = Arc::downgrade(&tx);
    let (finished, done) = std::sync::mpsc::channel();
    let previous = entry.done.replace(done);
    let last = entry.last;
    let applied = entry.applied;
    entry.tx = Some(tx);
    drop(map);

    let id = session_id.to_owned();
    let worker = live.clone();
    let result = std::thread::Builder::new()
        .name(format!("acp-journal-{id}"))
        .spawn(move || {
            // Never wait on the dispatch path. Immediate reconnects cannot
            // write into, rotate or delete the previous writer's open file.
            if let Some(prior) = previous {
                let _ = prior.recv();
            }
            write_events(&id, &root, rx, worker, last, applied);
            drop(finished);
            release_if_covered(&id);
        });
    if result.is_err() {
        if let Ok(mut map) = journals().lock() {
            if let Some(handle) = map.get_mut(session_id) {
                if handle
                    .tx
                    .as_ref()
                    .is_some_and(|tx| live.ptr_eq(&Arc::downgrade(tx)))
                {
                    handle.tx = None;
                }
            }
        }
        crate::debug_log::append("acp-journal", "error", session_id, "writer unavailable", None);
    }
}

/// Highest emit seq attempted, including events refused by a full queue.
pub fn highest_seq(session_id: &str) -> Option<u64> {
    let last = journals().lock().ok()?.get(session_id)?.last;
    (last != 0).then_some(last)
}

/// Diagnostics survive a reconnect until the transcript covers all events.
pub fn dropped(session_id: &str) -> u64 {
    journals()
        .lock()
        .ok()
        .and_then(|map| {
            map.get(session_id)
                .map(|handle| handle.progress.dropped.load(Ordering::Relaxed))
        })
        .unwrap_or(0)
}

/// Snapshot before a disk read. A gap while the writer is behind is not
/// evidence of permanent loss. Includes the row being retried and old drains.
pub fn pending(session_id: &str) -> bool {
    journals().lock().ok().is_some_and(|map| {
        map.get(session_id)
            .is_some_and(|handle| handle.progress.pending.load(Ordering::Acquire) > 0)
    })
}

/// Queue one event without waiting for IO. A successful enqueue is not a
/// durable acknowledgement. Live delivery continues even if enqueue fails.
pub fn record(session_id: &str, seq: u64, kind: &str, method: Option<&str>, data: &Value) -> bool {
    if !enabled() {
        return false;
    }
    let sender = journals().lock().ok().and_then(|mut map| {
        let entry = map.get_mut(session_id)?;
        let tx = entry.tx.clone()?;
        entry.last = entry.last.max(seq);
        entry.progress.pending.fetch_add(1, Ordering::Relaxed);
        Some((tx, entry.progress.clone()))
    });
    let Some((tx, progress)) = sender else {
        return false;
    };
    let queued = QueuedEvent {
        row: json!({ "s": seq, "k": kind, "m": method, "d": data }),
        progress,
        written: false,
    };
    tx.try_send(Msg::Event(queued)).is_ok()
}

/// Release only data already covered by a successful transcript save.
pub fn note_applied(session_id: &str, seq: u64) {
    if !enabled() {
        return;
    }
    let Ok(mut map) = journals().lock() else { return };
    let Some(entry) = map.get_mut(session_id) else {
        return;
    };
    entry.applied = entry.applied.max(seq);
    if let Some(tx) = &entry.tx {
        // A full queue delays segment collection until the next save or stop.
        let _ = tx.try_send(Msg::Applied(seq));
    } else {
        drop(map);
        release_if_covered(session_id);
    }
}

/// Close just the sending end. A writer drains off-thread and lets its
/// successor through even when the disk stays unavailable.
pub fn unregister(session_id: &str) {
    if let Ok(mut map) = journals().lock() {
        if let Some(handle) = map.get_mut(session_id) {
            handle.tx = None;
        }
    }
}

fn release_if_covered(session_id: &str) {
    let Ok(mut map) = journals().lock() else { return };
    let Some(entry) = map.get_mut(session_id) else {
        return;
    };
    if entry.tx.is_some() || entry.applied < entry.last || entry.busy() {
        return;
    }
    // Reserve the files until cleanup finishes. A concurrent register may
    // enqueue immediately; its writer waits for this cleanup off-thread.
    let (finished, done) = std::sync::mpsc::channel();
    entry.done = Some(done);
    drop(map);
    if let Ok(root) = root() {
        drop_files(&root, session_id);
    }
    if let Ok(mut map) = journals().lock() {
        drop(finished);
        if map
            .get(session_id)
            .is_some_and(|h| h.tx.is_none() && !h.busy() && h.last <= h.applied)
        {
            map.remove(session_id);
        }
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
pub fn replay(session_id: &str, since: u64, limit: usize) -> io::Result<Vec<Row>> {
    if !enabled() || limit == 0 || !highest_seq(session_id).is_some_and(|last| last > since) {
        return Ok(Vec::new());
    }
    let root = root().map_err(io::Error::other)?;
    let mut rows: Vec<Row> = Vec::new();
    let current = current_path(&root, session_id);
    let files = try_segment_files(&root, session_id)?
        .into_iter()
        .map(|(_, path)| path)
        .chain([current.clone()]);
    for path in files {
        if rows.len() >= limit {
            break;
        }
        // Do not return the tail of a temporarily unreadable journal.
        // An open current file can be absent between rotations.
        let file = match File::open(&path) {
            Ok(file) => file,
            Err(e) if path == current && e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        // Decode per row. A short write can stop partway through a UTF-8
        // code point. Invalid data in one row must not hide later replies.
        for line in BufReader::new(file).split(b'\n') {
            let line = line?;
            let Ok(value) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            let Some(seq) = value.get("s").and_then(Value::as_u64) else {
                continue;
            };
            if seq <= since {
                continue;
            }
            let (Some(kind), Some(data)) = (value.get("k").and_then(Value::as_str), value.get("d").cloned())
            else {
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
    Ok(rows)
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

/// Keep the exact position across short writes (including a split UTF-8
/// character). Write directly to File: a failed BufWriter::flush otherwise
/// leaves an ambiguous row in memory that Drop may try to write again.
fn write_remaining(out: &mut impl Write, row: &[u8], offset: &mut usize) -> io::Result<()> {
    while *offset < row.len() {
        match out.write(&row[*offset..]) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => *offset += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[derive(Default)]
struct JournalFile {
    file: Option<File>,
    bytes: u64,
    generation: u64,
    // Segments inherited on reconnect have a conservative upper bound.
    segments: Vec<(PathBuf, u64)>,
    last: u64,
}

impl JournalFile {
    fn open(&mut self, path: &Path, offset: &mut usize) -> io::Result<()> {
        let mut file = OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(path)?;
        let mut len = file.metadata()?.len();
        if *offset == 0 || self.bytes + *offset as u64 != len {
            // A previous writer may have stopped mid-line. Isolate its tail
            // before appending. Never truncate a potentially good record.
            *offset = 0;
            if len != 0 {
                file.seek(io::SeekFrom::End(-1))?;
                let mut tail = [0u8];
                file.read_exact(&mut tail)?;
                if tail[0] != b'\n' {
                    file.write_all(b"\n")?;
                    len += 1;
                }
            }
            self.bytes = len;
        }
        self.file = Some(file);
        Ok(())
    }

    fn append(
        &mut self,
        root: &Path,
        id: &str,
        path: &Path,
        row: &[u8],
        offset: &mut usize,
    ) -> io::Result<()> {
        if self.file.is_none() {
            std::fs::create_dir_all(root)?;
            self.open(path, offset)?;
        }
        if *offset == 0 && self.bytes >= rotate_bytes() {
            self.file.take();
            let segment = segment_path(root, id, self.generation);
            // Reconnecting must never overwrite an older, unapplied segment.
            if matches!(segment.try_exists(), Ok(false)) && std::fs::rename(path, &segment).is_ok() {
                self.segments.push((segment, self.last));
                self.generation = self.generation.saturating_add(1);
                self.bytes = 0;
            }
            // A failed rename just leaves a larger current file.
            self.open(path, offset)?;
        }
        let Some(file) = self.file.as_mut() else {
            return Err(io::ErrorKind::NotConnected.into());
        };
        if let Err(e) = write_remaining(file, row, offset) {
            self.file.take();
            return Err(e);
        }
        self.bytes += row.len() as u64;
        Ok(())
    }

    fn collect(&mut self, applied: u64) {
        self.segments
            .retain(|(path, last)| *last > applied || std::fs::remove_file(path).is_err());
    }
}

fn write_events(
    id: &str,
    root: &Path,
    rx: Receiver<Msg>,
    live: std::sync::Weak<Sender>,
    last: u64,
    applied: u64,
) {
    let path = current_path(root, id);
    let mut writer = JournalFile {
        last,
        ..Default::default()
    };
    if last > 0 {
        for (generation, segment) in segment_files(root, id) {
            writer.generation = generation.saturating_add(1);
            writer.segments.push((segment, last));
        }
        writer.collect(applied);
    }
    for msg in &rx {
        let mut event = match msg {
            Msg::Applied(seq) => {
                writer.collect(seq);
                continue;
            }
            Msg::Event(event) => event,
        };
        let Ok(mut line) = serde_json::to_vec(&event.row) else {
            continue;
        };
        line.push(b'\n');
        let mut offset = 0;
        let mut delay = 40;
        while let Err(e) = writer.append(root, id, &path, &line, &mut offset) {
            if live.strong_count() == 0 {
                // No more senders. Don't strand a reconnect behind a failed
                // disk, and don't count cursor messages as lost events.
                let lost = 1 + rx.try_iter().filter(|m| matches!(m, Msg::Event(_))).count() as u64;
                crate::debug_log::append(
                    "acp-journal",
                    "error",
                    id,
                    &format!("journal unavailable at stop: lost={lost} kind={:?}", e.kind()),
                    None,
                );
                return;
            }
            if delay == 40 {
                crate::debug_log::append(
                    "acp-journal",
                    "warn",
                    id,
                    &format!("journal paused, retrying: kind={:?}", e.kind()),
                    None,
                );
            }
            // Only this session's writer waits. The original bounded queue
            // remains the sole backlog; there is no second unbounded buffer.
            std::thread::sleep(std::time::Duration::from_millis(delay));
            delay = (delay * 2).min(1000);
        }
        event.written = true;
        if delay != 40 {
            let lost = event.progress.dropped.load(Ordering::Relaxed);
            crate::debug_log::append(
                "acp-journal",
                "info",
                id,
                &format!("journal resumed: dropped={lost}"),
                None,
            );
        }
        writer.last = writer
            .last
            .max(event.row.get("s").and_then(Value::as_u64).unwrap_or(0));
    }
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
    use crate::chief::store::SANDBOX_LOCK;

    struct Sandbox {
        _guard: std::sync::MutexGuard<'static, ()>,
        root: PathBuf,
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            // Stop and wait for scratch writers before releasing the override.
            let mut handles = journals()
                .lock()
                .map(|mut m| std::mem::take(&mut *m))
                .unwrap_or_default();
            for handle in handles.values_mut() {
                handle.tx = None;
            }
            for handle in handles.into_values() {
                if let Some(done) = handle.done {
                    let _ = done.recv_timeout(std::time::Duration::from_secs(5));
                }
            }
            set_root_override_for_tests(None);
            set_enabled(true);
            ROTATE_BYTES_OVERRIDE.store(0, Ordering::Relaxed);
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn sandbox(name: &str) -> Sandbox {
        let guard = SANDBOX_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let root = std::env::temp_dir().join(format!(
            "acp-journal-test-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        set_root_override_for_tests(Some(root.clone()));
        Sandbox { _guard: guard, root }
    }

    fn record_events(session: &str, from: u64, count: u64) {
        for seq in from..from + count {
            assert!(record(
                session,
                seq,
                "acp",
                Some("session/update"),
                &json!({ "n": seq })
            ));
        }
    }

    /// Wait until the writer has made `count` rows after `since` readable.
    fn wait_rows(session: &str, since: u64, count: usize) -> Vec<Row> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let rows = replay(session, since, usize::MAX).unwrap_or_default();
            if rows.len() >= count || std::time::Instant::now() >= deadline {
                return rows;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    fn file_count(root: &Path) -> usize {
        std::fs::read_dir(root)
            .map(|entries| entries.count())
            .unwrap_or(0)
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
        assert_eq!(
            replay("session_order", 4, 10).unwrap().len(),
            1,
            "limit is a cap, not a page size"
        );
        assert!(
            replay("session_order", 5, 10).unwrap().is_empty(),
            "nothing past the cursor: no rows"
        );
        assert!(
            replay("session_never", 0, 10).unwrap().is_empty(),
            "never journaled: no rows"
        );
    }

    #[test]
    fn rotation_keeps_reading_order_and_applied_releases_segments() {
        let sandbox = sandbox("rotate");
        // Each row is ~40 bytes: a 120-byte file rotates every three rows.
        ROTATE_BYTES_OVERRIDE.store(120, Ordering::Relaxed);
        register("session_rotate");
        record_events("session_rotate", 1, 9);
        let rows = wait_rows("session_rotate", 0, 9);
        assert_eq!(
            rows.iter().map(|row| row.seq).collect::<Vec<_>>(),
            (1..=9).collect::<Vec<_>>()
        );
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
        assert_eq!(
            file_count(&sandbox.root),
            0,
            "a fully covered journal is released"
        );
        assert!(highest_seq("session_release").is_none());
    }

    #[test]
    fn disabled_journal_records_and_replays_nothing() {
        let sandbox = sandbox("disabled");
        set_enabled(false);
        register("session_off");
        assert!(!record("session_off", 1, "acp", None, &json!(1)));
        note_applied("session_off", 1);
        assert!(replay("session_off", 0, 10).unwrap().is_empty());
        assert_eq!(
            file_count(&sandbox.root),
            0,
            "a disabled journal creates no files"
        );
        set_enabled(true);
    }

    #[test]
    fn an_unwritable_journal_recovers_without_restarting_the_agent() {
        let sandbox = sandbox("open");
        let id = "session_open";
        // A directory where the writer expects a file makes even an elevated
        // process fail the open. No ACL changes and no real disk exhaustion.
        let blocked = current_path(&sandbox.root, id);
        std::fs::create_dir(&blocked).unwrap();
        register(id);
        record_events(id, 1, 1);
        std::thread::sleep(std::time::Duration::from_millis(150));
        std::fs::remove_dir(&blocked).unwrap();
        record_events(id, 2, 2);
        let rows = wait_rows(id, 0, 3);
        assert_eq!(rows.iter().map(|r| r.seq).collect::<Vec<_>>(), [1, 2, 3]);
        assert_eq!(dropped(id), 0);
    }

    #[test]
    fn full_queue_counts_only_refused_events_and_recovers_in_order() {
        let sandbox = sandbox("overflow");
        let id = "session_overflow";
        let blocked = current_path(&sandbox.root, id);
        std::fs::create_dir(&blocked).unwrap();
        register(id);
        let count = QUEUE_CAP as u64 + 12;
        let mut accepted = Vec::new();
        for seq in 1..=count {
            if record(id, seq, "acp", None, &json!(seq)) {
                accepted.push(seq);
            }
        }
        assert!((QUEUE_CAP..=QUEUE_CAP + 1).contains(&accepted.len()));
        assert_eq!(dropped(id), count - accepted.len() as u64);
        assert_eq!(highest_seq(id), Some(count));
        assert!(pending(id));
        assert!(matches!(
            crate::acp::replay_events(id, 0, "main", 32),
            Err("ACP_JOURNAL_PENDING")
        ));
        // An unrelated window cannot use the signal to infer a blocked session.
        assert!(crate::acp::replay_events(id, 0, "detached-other", 32)
            .unwrap()
            .is_empty());
        register("session_other");
        record_events("session_other", 1, 2);
        assert_eq!(wait_rows("session_other", 0, 2).len(), 2);
        std::fs::remove_dir(&blocked).unwrap();
        let rows = wait_rows(id, 0, accepted.len());
        assert_eq!(rows.iter().map(|row| row.seq).collect::<Vec<_>>(), accepted);
        record_events(id, count + 1, 1);
        assert_eq!(wait_rows(id, count, 1)[0].seq, count + 1);
    }

    #[test]
    fn a_torn_utf8_tail_does_not_swallow_the_next_reply() {
        let sandbox = sandbox("torn");
        let id = "session_torn";
        std::fs::write(current_path(&sandbox.root, id), b"{\"s\":1,\"d\":\"\xe6\xb5").unwrap();
        register(id);
        record_events(id, 2, 2);
        let rows = wait_rows(id, 0, 2);
        assert_eq!(rows.iter().map(|r| r.seq).collect::<Vec<_>>(), [2, 3]);
    }

    #[test]
    fn reopening_with_unapplied_segments_preserves_each_event_once() {
        let _sandbox = sandbox("reenter");
        let id = "session_reenter";
        ROTATE_BYTES_OVERRIDE.store(1, Ordering::Relaxed);
        register(id);
        record_events(id, 1, 4);
        assert_eq!(wait_rows(id, 0, 4).len(), 4);
        unregister(id);
        register(id);
        record_events(id, 5, 3);
        assert_eq!(wait_rows(id, 6, 1).len(), 1);
        let rows = replay(id, 0, 10).unwrap();
        assert_eq!(
            rows.iter().map(|r| r.seq).collect::<Vec<_>>(),
            [1, 2, 3, 4, 5, 6, 7]
        );
    }

    #[test]
    fn full_disk_after_a_short_write_preserves_the_pending_utf8_bytes() {
        struct FullDisk(Vec<u8>);
        impl Write for FullDisk {
            fn write(&mut self, data: &[u8]) -> io::Result<usize> {
                if self.0.is_empty() {
                    self.0.extend_from_slice(&data[..2]);
                    return Ok(2);
                }
                Err(io::ErrorKind::StorageFull.into())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let row = "测试完整性\n".as_bytes();
        let mut disk = FullDisk(Vec::new());
        let mut offset = 0;
        assert_eq!(
            write_remaining(&mut disk, row, &mut offset).unwrap_err().kind(),
            io::ErrorKind::StorageFull
        );
        assert_eq!(offset, 2);
        write_remaining(&mut disk.0, row, &mut offset).unwrap();
        assert_eq!(disk.0, row);
    }

    #[test]
    fn stopping_during_an_outage_counts_only_events_and_allows_reconnect() {
        let sandbox = sandbox("stop");
        let id = "session_stop";
        let blocked = current_path(&sandbox.root, id);
        std::fs::create_dir(&blocked).unwrap();
        register(id);
        record_events(id, 1, 3);
        note_applied(id, 1);
        unregister(id);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
        while dropped(id) < 3 && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(dropped(id), 3);
        assert!(!pending(id));
        std::fs::remove_dir(&blocked).unwrap();
        register(id);
        record_events(id, 4, 1);
        assert_eq!(wait_rows(id, 0, 1)[0].seq, 4);
        assert_eq!(dropped(id), 3);
    }

    #[test]
    fn rapid_reconnects_drain_in_order_and_late_saves_do_not_delete_live_rows() {
        let _sandbox = sandbox("drain");
        let id = "session_drain";
        ROTATE_BYTES_OVERRIDE.store(512, Ordering::Relaxed);
        for turn in 0..8 {
            register(id);
            record_events(id, 1 + turn * 50, 50);
            unregister(id);
        }
        register(id);
        record_events(id, 401, 1);
        assert_eq!(wait_rows(id, 400, 1)[0].seq, 401);
        let rows = replay(id, 0, 500).unwrap();
        assert_eq!(
            rows.iter().map(|r| r.seq).collect::<Vec<_>>(),
            (1..=401).collect::<Vec<_>>()
        );
        note_applied(id, 400);
        record_events(id, 402, 1);
        let tail = wait_rows(id, 400, 2);
        assert_eq!(tail.iter().map(|r| r.seq).collect::<Vec<_>>(), [401, 402]);
    }

    #[cfg(windows)]
    #[test]
    fn a_temporarily_locked_file_does_not_advance_the_replay_cursor() {
        use std::os::windows::fs::OpenOptionsExt;
        let sandbox = sandbox("reader");
        let id = "session_reader";
        register(id);
        record_events(id, 1, 3);
        assert_eq!(wait_rows(id, 0, 3).len(), 3);
        unregister(id);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while journals().lock().unwrap()[id].busy() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(current_path(&sandbox.root, id))
            .unwrap();
        assert!(!pending(id));
        assert!(matches!(
            crate::acp::replay_events(id, 0, "main", 32),
            Err("ACP_JOURNAL_PENDING")
        ));
        drop(lock);
        let rows = crate::acp::replay_events(id, 0, "main", 32).unwrap();
        assert_eq!(rows.iter().map(|r| r.seq).collect::<Vec<_>>(), [1, 2, 3]);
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
