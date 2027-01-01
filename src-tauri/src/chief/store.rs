//! Chief 本地账本：config.json / tasks.json / events.jsonl。
//!
//! 布局（02-architecture.md §9）：
//!
//! ```text
//! ~/.marionette/chief/
//!   config.json    Chief 配置与允许项目（无凭据）
//!   tasks.json     任务快照（原子写，带 version）
//!   events.jsonl   全量 Host 事件（append-only）
//! ```
//!
//! 纪律：
//! - 快照与事件都是**本地真相**；Telegram 消息不是事实源。
//! - 账本损坏只允许只读降级。派活、回写与裁剪必须保留原件，禁止空表覆盖。
//! - 写全部走 [`crate::storage::write_atomic`]（进程级 .tmp 写锁 + 重试）。
//! - 测试沙箱：[`set_root_override_for_tests`] + [`SANDBOX_LOCK`]（对齐
//!   council store 模式——broker 测试与 store 测试共用一把锁）。

use super::types::{now_ms, ChiefConfig, Task, TaskEvent, TaskStatus};
use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::Mutex;

static ROOT_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);
/// chief 账本的单写者锁（config / tasks / events 都走它）。
static STORE_LOCK: Mutex<()> = Mutex::new(());
/// 测试串行锁：store 与 broker 的测试共用（进程级静态，override 互踩）。
#[cfg(test)]
pub(crate) static SANDBOX_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
pub fn set_root_override_for_tests(path: Option<PathBuf>) {
    if let Ok(mut slot) = ROOT_OVERRIDE.lock() {
        *slot = path;
    }
}

fn chief_root() -> Result<PathBuf, String> {
    if let Ok(Some(dir)) = ROOT_OVERRIDE.lock().map(|slot| slot.clone()) {
        return Ok(dir);
    }
    crate::app_paths::global_dir().map(|dir| dir.join("chief"))
}

fn config_path() -> Result<PathBuf, String> {
    chief_root().map(|dir| dir.join("config.json"))
}

fn tasks_path() -> Result<PathBuf, String> {
    chief_root().map(|dir| dir.join("tasks.json"))
}

fn events_path() -> Result<PathBuf, String> {
    chief_root().map(|dir| dir.join("events.jsonl"))
}

fn warn(scope: &str, message: &str, detail: Option<&str>) {
    crate::debug_log::append(scope, "warn", "", message, detail);
}

// ── config ────────────────────────────────────────────────────────────────

/// 读 Chief 配置。坏档 / 无档 fail-open 成默认（mode=off，绝不带凭据）。
pub fn load_config() -> ChiefConfig {
    load_config_for_edit().unwrap_or_else(|error| {
        warn(
            "chief",
            "chief config unreadable — using defaults",
            Some(&error),
        );
        ChiefConfig::default()
    })
}

// An unreadable policy must never become the basis for a write.
pub fn load_config_for_edit() -> Result<ChiefConfig, String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let failure = |detail: String| {
        format!(
            "{} ({detail})",
            crate::ts!(
                "无法读取项目权限，请检查 chief/config.json 后重试",
                "Cannot read project permissions. Check chief/config.json and try again."
            )
        )
    };
    let path = config_path().map_err(failure)?;
    match std::fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).map_err(|error| failure(error.to_string())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(ChiefConfig::default()),
        Err(error) => Err(failure(error.to_string())),
    }
}

pub fn save_config(config: &ChiefConfig) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("chief: mkdir failed: {e}"))?;
    }
    let body = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    crate::storage::write_atomic(&path, &body)
}

// ── tasks snapshot ────────────────────────────────────────────────────────

/// A partial ledger is unsafe for writes, deduplication and budgets. In
/// particular an older .bak may predate a dispatch, so never replay it here.
pub(crate) fn try_load_tasks() -> Result<Vec<Task>, String> {
    let path = tasks_path()?;
    let invalid = || crate::ts!(
        "任务记录无法读取，已保留原文件。请检查 chief/tasks.json。",
        "Task history is unreadable. The original file was preserved. Check chief/tasks.json."
    );
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            for ext in ["json.bak", "json.corrupt"] {
                if path.with_extension(ext).try_exists().map_err(|_| invalid())? {
                    return Err(invalid());
                }
            }
            return Ok(Vec::new());
        }
        Err(_) => return Err(invalid()),
    };
    let mut parsed: Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    let rows = if parsed.is_array() {
        parsed
    } else {
        if parsed.get("version").is_some_and(|v| v.as_u64() != Some(1)) {
            return Err(invalid());
        }
        parsed.get_mut("tasks").ok_or_else(invalid)?.take()
    };
    let mut ids = std::collections::HashSet::new();
    for row in rows.as_array().ok_or_else(invalid)? {
        let id = row.get("taskId").and_then(Value::as_str).ok_or_else(invalid)?;
        if id.trim().is_empty() || !ids.insert(id) { return Err(invalid()); }
    }
    serde_json::from_value(rows).map_err(|_| invalid())
}

pub fn load_tasks() -> Vec<Task> {
    try_load_tasks().unwrap_or_else(|reason| {
        warn("chief", "cannot display task ledger", Some(&reason));
        Vec::new()
    })
}

/// 锁内读-改-写任务快照。转移/幂等检查全部应经由这里，保证单写者。
pub fn with_tasks<T>(f: impl FnOnce(&mut Vec<Task>) -> Result<T, String>) -> Result<T, String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut tasks = try_load_tasks()?;
    let result = f(&mut tasks)?;
    save_tasks(&tasks)?;
    Ok(result)
}

pub fn save_tasks(tasks: &[Task]) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    if tasks.iter().any(|task| task.task_id.trim().is_empty() || !ids.insert(task.task_id.as_str())) {
        return Err(crate::ts!(
            "任务编号为空或重复，未写入记录。",
            "Missing or duplicate task ID. History was left unchanged."
        ));
    }
    let path = tasks_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("chief: mkdir failed: {e}"))?;
    }
    let body = serde_json::to_string_pretty(&json!({ "version": 1, "tasks": tasks }))
        .map_err(|e| e.to_string())?;
    crate::storage::write_atomic(&path, &body)
}

#[cfg(test)]
pub fn find_by_request_id(request_id: &str) -> Option<Task> {
    load_tasks()
        .into_iter()
        .find(|task| task.request_id == request_id)
}

pub fn find_task(task_id: &str) -> Option<Task> {
    load_tasks()
        .into_iter()
        .find(|task| task.task_id == task_id)
}

/// 启动恢复：所有非终态任务标 `interrupted`（02-architecture.md §10.1：
/// 没有活进程的任务标 interrupted，绝不标 completed）。返回被改写的任务。
/// 注意：`append_events` 与 `with_tasks` 共用一把非重入锁，事件必须在
/// 状态转移的锁**释放后**补写。
pub fn mark_interrupted_on_startup() -> Result<Vec<Task>, String> {
    let marked = with_tasks(|tasks| {
        let mut marked = Vec::new();
        let ts = now_ms();
        for task in tasks.iter_mut() {
            if matches!(
                task.status,
                TaskStatus::Starting | TaskStatus::Running | TaskStatus::WaitingUser
            ) {
                task.status = TaskStatus::Interrupted;
                task.updated_at = ts;
                task.last_event_at = ts;
                task.last_summary =
                    Some("应用重启，worker 失联 — 可用 task_resume 继续".to_string());
                marked.push(task.clone());
            }
        }
        Ok(marked)
    })?;
    if marked.is_empty() {
        return Ok(marked);
    }
    let ts = now_ms();
    let events: Vec<TaskEvent> = marked
        .iter()
        .map(|task| {
            let seq = load_events_for_task(&task.task_id).len() as u64 + 1;
            TaskEvent {
                event_id: super::types::short_id("evt"),
                seq,
                task_id: task.task_id.clone(),
                kind: "task.interrupted".into(),
                status: Some(TaskStatus::Interrupted),
                summary: task.last_summary.clone(),
                delivered_at: None,
                ts,
            }
        })
        .collect();
    append_events(&events)?;
    Ok(marked)
}

/// 任务账本修剪（启动时跑一次，bootstrap_chief 调用）。AI 派活把账本开放
/// 给所有会话后，tasks.json / events.jsonl 不再只属于少数员工任务——
/// 没有修剪就是两个永远增长的文件（每 2s 心跳都在整档重写 tasks.json，
/// 越大越贵）。规则：非终态任务全留；终态任务保留 `retention` 窗口内、
/// 且总量不超过 400；事件按同一时间窗丢弃。返回被修剪的任务数。
pub fn prune_ledger(retention_ms: u64) -> Result<usize, String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let now = now_ms();
    let tasks = try_load_tasks()?;
    let mut kept: Vec<Task> = Vec::with_capacity(tasks.len());
    let mut dropped = 0usize;
    for task in tasks {
        if !task.status.is_terminal() || now.saturating_sub(task.updated_at) <= retention_ms {
            kept.push(task);
        } else {
            dropped += 1;
        }
    }
    // 硬顶：终态任务超过 400 个时按 updated_at 新→旧保留（非终态不占额）。
    const MAX_TERMINAL: usize = 400;
    let terminal_count = kept.iter().filter(|t| t.status.is_terminal()).count();
    if terminal_count > MAX_TERMINAL {
        let mut terminal_sorted: Vec<Task> = kept
            .iter()
            .filter(|t| t.status.is_terminal())
            .cloned()
            .collect();
        terminal_sorted.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let survivors: std::collections::HashSet<String> = terminal_sorted
            .into_iter()
            .take(MAX_TERMINAL)
            .map(|t| t.task_id)
            .collect();
        let before = kept.len();
        kept.retain(|t| !t.status.is_terminal() || survivors.contains(&t.task_id));
        dropped += before - kept.len();
    }
    if dropped > 0 {
        save_tasks(&kept)?;
    }
    // 事件按同一时间窗修剪（重写文件；启动期单线程，无并发写者）。
    if let Ok(path) = events_path() {
        if path.exists() {
            if let Ok(file) = std::fs::File::open(&path) {
                let mut body = String::new();
                let mut dropped_lines = 0usize;
                for line in BufReader::new(file).lines().map_while(Result::ok) {
                    match serde_json::from_str::<TaskEvent>(&line) {
                        Ok(event) if now.saturating_sub(event.ts) <= retention_ms => {
                            body.push_str(&line);
                            body.push('\n');
                        }
                        Ok(_) => dropped_lines += 1,
                        // 坏行直接丢弃（append-only JSONL 里的已知姿态）。
                        Err(_) => dropped_lines += 1,
                    }
                }
                if dropped_lines > 0 {
                    if let Some(parent) = path.parent() {
                        std::fs::create_dir_all(parent)
                            .map_err(|e| format!("chief: mkdir failed: {e}"))?;
                    }
                    crate::storage::write_atomic(&path, &body)?;
                }
            }
        }
    }
    Ok(dropped)
}

// ── events ledger ─────────────────────────────────────────────────────────

/// 追加事件行（单写者锁内）。事件先落盘再谈副作用（ccteam 硬原则 3）。
pub fn append_events(events: &[TaskEvent]) -> Result<(), String> {
    if events.is_empty() {
        return Ok(());
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = events_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("chief: mkdir failed: {e}"))?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("chief: open events failed: {e}"))?;
    let mut body = String::new();
    for event in events {
        let line = serde_json::to_string(event).map_err(|e| e.to_string())?;
        body.push_str(&line);
        body.push('\n');
    }
    file.write_all(body.as_bytes())
        .map_err(|e| format!("chief: append events failed: {e}"))?;
    file.flush().ok();
    Ok(())
}

/// 未送达的唤醒类事件（终态 + delivered_at=None）——启动时重建唤醒收件箱
/// 用（broker::rebuild_wake_inbox_from_ledger）。坏行跳过；上限 500 条
/// （prune 之后正常余量远小于此，防手改巨档拖慢启动）。
pub fn undelivered_wake_events() -> Vec<TaskEvent> {
    const WAKE_KINDS: &[&str] = &[
        "task.completed",
        "task.failed",
        "task.cancelled",
        "task.interrupted",
    ];
    const CAP: usize = 500;
    let path = match events_path() {
        Ok(path) => path,
        Err(_) => return Vec::new(),
    };
    let Ok(file) = std::fs::File::open(&path) else {
        return Vec::new();
    };
    let mut events = Vec::new();
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<TaskEvent>(&line) else {
            continue;
        };
        if value.delivered_at.is_none() && WAKE_KINDS.contains(&value.kind.as_str()) {
            events.push(value);
            if events.len() >= CAP {
                break;
            }
        }
    }
    events
}

/// 读某任务的事件（坏行跳过）。
pub fn load_events_for_task(task_id: &str) -> Vec<TaskEvent> {
    let path = match events_path() {
        Ok(path) => path,
        Err(_) => return Vec::new(),
    };
    let Ok(file) = std::fs::File::open(&path) else {
        return Vec::new();
    };
    let mut events = Vec::new();
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<TaskEvent>(&line) else {
            continue;
        };
        if value.task_id == task_id {
            events.push(value);
        }
    }
    events
}

/// 读全部事件（唤醒队列重建 / 审计用）。
#[cfg(test)]
pub fn load_all_events() -> Vec<TaskEvent> {
    let path = match events_path() {
        Ok(path) => path,
        Err(_) => return Vec::new(),
    };
    let Ok(file) = std::fs::File::open(&path) else {
        return Vec::new();
    };
    BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str::<TaskEvent>(&line).ok())
        .collect()
}

/// 事件回填送达时间（唤醒消费后调用；幂等，只填 None）。
pub fn mark_events_delivered(event_ids: &[String], delivered_at: u64) -> Result<(), String> {
    if event_ids.is_empty() {
        return Ok(());
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = events_path()?;
    let Ok(content) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    let mut out = String::with_capacity(content.len());
    for line in content.lines() {
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<TaskEvent>(line) {
            Ok(mut event) => {
                if event_ids.iter().any(|id| id == &event.event_id) && event.delivered_at.is_none()
                {
                    event.delivered_at = Some(delivered_at);
                    out.push_str(&serde_json::to_string(&event).map_err(|e| e.to_string())?);
                } else {
                    out.push_str(line);
                }
                out.push('\n');
            }
            Err(_) => {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    crate::storage::write_atomic(&path, &out)
}

#[cfg(test)]
mod tests {
    use super::super::types::{short_id, TaskStatus};
    use super::*;
    use std::path::PathBuf;

    fn sandbox(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "chief-store-test-{}-{}",
            name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn lock_sandbox() -> std::sync::MutexGuard<'static, ()> {
        SANDBOX_LOCK.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn sample_task(project: &str) -> Task {
        Task {
            task_id: short_id("task"),
            request_id: short_id("req"),
            chief_session_id: "session_chief".into(),
            title: "修复构建".into(),
            goal: "goal text".into(),
            project_id: project.into(),
            agent_id: "codex".into(),
            status: TaskStatus::Proposed,
            ..Default::default()
        }
    }

    #[test]
    fn config_roundtrip_and_fail_open() {
        let guard = lock_sandbox();
        let root = sandbox("config");
        set_root_override_for_tests(Some(root.clone()));
        save_config(&ChiefConfig {
            mode: super::super::types::RemoteWorkMode::Chief,
            chief_agent_id: Some("codex".into()),
            max_concurrent_workers: 2,
            ..Default::default()
        })
        .unwrap();
        let loaded = load_config();
        assert_eq!(loaded.mode, super::super::types::RemoteWorkMode::Chief);
        assert_eq!(loaded.max_concurrent_workers, 2);
        // 坏档 fail-open
        std::fs::write(root.join("config.json"), "{not json").unwrap();
        assert_eq!(load_config().mode, super::super::types::RemoteWorkMode::Off);
        set_root_override_for_tests(None);
        drop(guard);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn tasks_roundtrip_request_id_idempotency() {
        let guard = lock_sandbox();
        let root = sandbox("tasks");
        set_root_override_for_tests(Some(root.clone()));
        let task = sample_task("project_a");
        let request_id = task.request_id.clone();
        with_tasks(|tasks| {
            tasks.push(task.clone());
            Ok(())
        })
        .unwrap();
        let found = find_by_request_id(&request_id).expect("request id lookup");
        assert_eq!(found.task_id, task.task_id);
        assert!(find_by_request_id("req_missing").is_none());
        // 裸数组兜底
        std::fs::write(
            root.join("tasks.json"),
            serde_json::to_string(&vec![sample_task("b")]).unwrap(),
        )
        .unwrap();
        assert_eq!(load_tasks().len(), 1);
        for invalid in ["nope", "{}", "[{}]", r#"{"tasks":[],"version":2}"#, r#"[{"taskId":"a"},{"taskId":"a"}]"#] {
            let path = root.join("tasks.json");
            std::fs::write(&path, invalid).unwrap();
            assert!(try_load_tasks().is_err());
            assert!(with_tasks::<()>(|_| unreachable!()).is_err());
            assert!(prune_ledger(1000).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), invalid);
        }
        set_root_override_for_tests(None);
        drop(guard);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn startup_marks_running_tasks_interrupted() {
        let guard = lock_sandbox();
        let root = sandbox("recover");
        set_root_override_for_tests(Some(root.clone()));
        let mut running = sample_task("project_a");
        running.status = TaskStatus::Running;
        let mut waiting = sample_task("project_b");
        waiting.status = TaskStatus::WaitingUser;
        let mut done = sample_task("project_c");
        done.status = TaskStatus::Completed;
        with_tasks(|tasks| {
            tasks.extend([running.clone(), waiting.clone(), done.clone()]);
            Ok(())
        })
        .unwrap();
        let marked = mark_interrupted_on_startup().unwrap();
        assert_eq!(marked.len(), 2);
        assert!(marked.iter().all(|t| t.status == TaskStatus::Interrupted));
        let statuses: Vec<TaskStatus> = load_tasks()
            .into_iter()
            .filter(|t| t.task_id == running.task_id || t.task_id == waiting.task_id)
            .map(|t| t.status)
            .collect();
        assert_eq!(
            statuses,
            vec![TaskStatus::Interrupted, TaskStatus::Interrupted]
        );
        // completed 不被碰
        let done_now = find_task(&done.task_id).unwrap();
        assert_eq!(done_now.status, TaskStatus::Completed);
        // 事件账本收到 task.interrupted
        let events = load_events_for_task(&running.task_id);
        assert!(events.iter().any(|e| e.kind == "task.interrupted"));
        set_root_override_for_tests(None);
        drop(guard);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn events_append_filter_and_delivery_mark() {
        let guard = lock_sandbox();
        let root = sandbox("events");
        set_root_override_for_tests(Some(root.clone()));
        let mut event_a = TaskEvent {
            event_id: short_id("evt"),
            seq: 1,
            task_id: "task_a".into(),
            kind: "task.started".into(),
            status: Some(TaskStatus::Running),
            summary: None,
            delivered_at: None,
            ts: now_ms(),
        };
        append_events(&[event_a.clone()]).unwrap();
        let event_b = TaskEvent {
            event_id: short_id("evt"),
            seq: 2,
            task_id: "task_b".into(),
            kind: "task.completed".into(),
            status: Some(TaskStatus::Completed),
            summary: Some("done".into()),
            delivered_at: None,
            ts: now_ms(),
        };
        append_events(&[event_b]).unwrap();
        assert_eq!(load_events_for_task("task_a").len(), 1);
        assert_eq!(load_events_for_task("task_b").len(), 1);
        assert_eq!(load_all_events().len(), 2);
        // 送达回填：只改目标事件，幂等
        mark_events_delivered(&[event_a.event_id.clone()], 123).unwrap();
        let back = load_events_for_task("task_a");
        assert_eq!(back[0].delivered_at, Some(123));
        mark_events_delivered(&[event_a.event_id.clone()], 999).unwrap();
        let again = load_events_for_task("task_a");
        assert_eq!(again[0].delivered_at, Some(123), "幂等：只填 None");
        let _ = &mut event_a;
        set_root_override_for_tests(None);
        drop(guard);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn sandbox_does_not_touch_real_chief_dir() {
        // override 为 None 时路径指向真实全局目录；测试里绝不走到写路径，
        // 这里只断言 override 生效（读测试沙箱）。
        let guard = lock_sandbox();
        let root = sandbox("pathing");
        set_root_override_for_tests(Some(root.clone()));
        let path = config_path().unwrap();
        assert!(path.starts_with(&root));
        assert!(path.ends_with("config.json"));
        set_root_override_for_tests(None);
        drop(guard);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn prune_keeps_active_and_fresh_terminal_tasks() {
        let guard = lock_sandbox();
        let root = sandbox("prune");
        set_root_override_for_tests(Some(root.clone()));
        let mut running = sample_task("project_a");
        running.status = TaskStatus::Running;
        let mut fresh_done = sample_task("project_b");
        fresh_done.status = TaskStatus::Completed;
        // 更新时间由 now_ms() 填充——落盘前把 fresh_done 拨到现在、
        // stale_done 拨到 40 天前。
        let mut stale_done = sample_task("project_c");
        stale_done.status = TaskStatus::Cancelled;
        stale_done.updated_at = now_ms() - 40 * 24 * 3600 * 1000;
        let stale_id = stale_done.task_id.clone();
        let fresh_id = fresh_done.task_id.clone();
        with_tasks(|tasks| {
            tasks.extend([running.clone(), fresh_done, stale_done]);
            Ok(())
        })
        .unwrap();
        let dropped = prune_ledger(30 * 24 * 3600 * 1000).unwrap();
        assert_eq!(dropped, 1);
        let remaining: Vec<String> = load_tasks().into_iter().map(|t| t.task_id).collect();
        assert!(!remaining.contains(&stale_id), "40 天前的终态任务应被修剪");
        assert!(remaining.contains(&fresh_id), "新完成的终态任务保留");
        assert!(
            remaining.contains(&running.task_id),
            "非终态任务无论多旧都保留"
        );
        set_root_override_for_tests(None);
        drop(guard);
        std::fs::remove_dir_all(&root).ok();
    }
}
