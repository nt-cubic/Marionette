//! Chief 的 UI 命令层（前端「远程助理」面与 tee 回填）。
//!
//! 与 broker 的关系：这些命令是**本地 UI** 的入口（ Ctrl K / 设置面 /
//! 任务区），不经过 MCP 门禁（UI 是 Host，Host 有全部权力）；broker 里
//! 的工具 dispatch 才是 Chief（模型）的门禁入口。

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::store;
use super::tee;
use crate::AppState;

/// 读 Chief 配置（无凭据）。
#[tauri::command(async)]
pub fn chief_config_load() -> Value {
    let config = store::load_config();
    serde_json::to_value(&config).unwrap_or_else(|_| json!({ "mode": "off" }))
}

/// 保存 Chief 配置。mode / 项目白名单在这里定型；chief_session_id 由
/// broker 引导时维护，UI 传 None 表示保持现状。
#[tauri::command]
pub fn chief_config_save(config: Value) -> Result<Value, String> {
    let mut parsed: super::types::ChiefConfig =
        serde_json::from_value(config).map_err(|e| format!("配置格式错误：{e}"))?;
    // 版本与并发上限的硬顶在 types::ChiefConfig（clamp 用时再收）；
    // 这里只做结构性校验，策略细节交给 policy 层。
    if parsed.max_concurrent_workers == 0 {
        parsed.max_concurrent_workers = 1;
    }
    // 保持既有 chief 会话引用（UI 不改它）。
    if parsed.chief_session_id.is_none() {
        parsed.chief_session_id = store::load_config().chief_session_id;
    }
    store::save_config(&parsed)?;
    Ok(serde_json::to_value(&parsed).unwrap_or(json!({})))
}

/// 全量任务清单（本地 UI 用：跨 chief、不过 MCP 门禁）。
#[tauri::command(async)]
pub fn chief_tasks_list_all() -> Value {
    json!({
        "tasks": store::load_tasks()
            .iter()
            .map(super::broker::task_with_presentation)
            .collect::<Vec<_>>()
    })
}

/// 本地急停（与 Telegram 急停同路）。
#[tauri::command(async)]
pub fn chief_stop_all(app: AppHandle) -> Result<usize, String> {
    super::broker::chief_stop_all(&app)
}

/// 某个任务的账本事件（本地 UI 时间线用，只读）。不推进「读取即送达」游标：
/// 那是员工工具 `task_status` 的语义，用户在界面上看时间线不等于员工读过了。
#[tauri::command(async)]
pub fn chief_task_events(task_id: String) -> Result<Value, String> {
    let events = store::load_events_for_task(&task_id);
    Ok(json!({ "taskId": task_id, "events": events }))
}

/// 员工任务的归属会话：由任务行的 `staff_id` 反查，不信任前端传来的会话 id。
fn staff_owner_session(task_id: &str) -> Result<String, String> {
    let task = store::find_task(task_id).ok_or_else(|| "任务不存在。".to_string())?;
    let staff_id = task
        .staff_id
        .ok_or_else(|| "这不是员工的任务。".to_string())?;
    let profile = super::staff_commands::profile_for_staff_id(&staff_id)
        .ok_or_else(|| format!("任务所属的员工已不存在：{staff_id}"))?;
    Ok(profile.session_id)
}

/// 界面停止一个员工任务：与员工 agent 的 `marionette_task_cancel` 走同一个
/// broker 函数，策略闸门一个不少。AI 派活的任务走 `delegation_cancel_task`。
#[tauri::command(async)]
pub fn chief_task_cancel(
    app: AppHandle,
    task_id: String,
    reason: Option<String>,
) -> Result<Value, String> {
    let owner = staff_owner_session(&task_id)?;
    let reason = reason.unwrap_or_else(|| "用户在界面上停止了任务。".to_string());
    let args = json!({ "taskId": task_id, "reason": reason });
    Ok(super::broker::chief_task_cancel(&app, &owner, &args))
}

/// 界面继续一个已中断的员工任务（`interrupted → starting`）。恢复会重新下发
/// 原始目标——界面在按钮旁写明这一点。
#[tauri::command(async)]
pub fn chief_task_resume(app: AppHandle, task_id: String, note: Option<String>) -> Result<Value, String> {
    let owner = staff_owner_session(&task_id)?;
    let args = json!({ "taskId": task_id, "note": note.unwrap_or_default() });
    Ok(super::broker::chief_task_resume(&app, &owner, &args))
}

/// 界面向一个员工任务的 worker 追加指令。`interrupt` = 先打断当前回合。
#[tauri::command(async)]
pub fn chief_task_send(
    app: AppHandle,
    task_id: String,
    message: String,
    interrupt: Option<bool>,
) -> Result<Value, String> {
    let owner = staff_owner_session(&task_id)?;
    let urgency = if interrupt.unwrap_or(false) { "interrupt" } else { "normal" };
    let args = json!({ "taskId": task_id, "message": message, "urgency": urgency });
    Ok(super::broker::chief_task_send(&app, &owner, &args))
}

/// tee 回放（前端把离线期间的事件喂进会话流）。
#[tauri::command(async)]
pub fn chief_tee_replay(session_id: String) -> Result<Value, String> {
    let (events, bad) = tee::replay(&session_id)?;
    Ok(json!({ "sessionId": session_id, "events": events, "badLines": bad }))
}

/// tee 消费游标推进（前端成功回填后调用；下次只回放 seq 更大的事件）。
#[tauri::command]
pub fn chief_tee_consume(session_id: String, upto_seq: u64) -> Result<(), String> {
    tee::set_consumed_seq(&session_id, upto_seq)
}

#[tauri::command(async)]
pub fn chief_tee_cursor(session_id: String) -> u64 {
    tee::consumed_seq(&session_id)
}

/// P0-3: content-free tee health for the worker UI (counts only; no bodies,
/// paths or secrets). Read-only: never registers or wakes a writer.
#[tauri::command(async)]
pub fn chief_tee_health(session_id: String) -> Result<Value, String> {
    let health = tee::health(&session_id)?;
    serde_json::to_value(health).map_err(|e| e.to_string())
}

/// P0-3 recovery action: one bounded slice of the immutable ledger. The
/// frontend feeds it through the same `applyStreamPart` pipeline as live events
/// and only advances the cursor after its canonical flush succeeds.
#[tauri::command(async)]
pub fn chief_tee_replay_segment(
    session_id: String,
    after_seq: u64,
    limit: u64,
) -> Result<Value, String> {
    let segment = tee::replay_segment(&session_id, after_seq, limit as usize)?;
    Ok(json!({
        "events": segment.events,
        "badLines": segment.bad_lines,
        "hasMore": segment.has_more,
        "nextSeq": segment.next_seq,
    }))
}

/// 唤醒心跳线程 + 启动恢复：main.rs setup 调用。
pub fn bootstrap_chief(app: &AppHandle) {
    let _ = super::staff_commands::chief_staff_list(app.clone());
    // 启动恢复（02-architecture.md §10.1）：失联任务标 interrupted，
    // 绝不标 completed；事件账本留痕。
    match store::mark_interrupted_on_startup() {
        Ok(marked) if !marked.is_empty() => {
            for task in &marked {
                crate::debug_log::append(
                    "chief",
                    "info",
                    &task.task_id,
                    "startup recovery: interrupted",
                    Some(&format!("worker={:?}", task.worker_session_id)),
                );
            }
        }
        Ok(_) => {}
        Err(error) => {
            crate::debug_log::append("chief", "warn", "", "startup recovery failed", Some(&error))
        }
    }
    // 账本修剪（AI 派活开放后任务量不再只属于员工——30 天窗口 + 终态
    // 硬顶，防 tasks.json / events.jsonl 无界增长）。
    let migrated_lineage = super::broker::backfill_worker_lineage(app);
    if migrated_lineage > 0 {
        crate::debug_log::append(
            "chief",
            "info",
            "",
            "worker lineage backfilled",
            Some(&format!("migrated {migrated_lineage} sessions")),
        );
    }
    match store::prune_ledger(crate::delegation::TASK_RETENTION_MS) {
        Ok(dropped) if dropped > 0 => {
            crate::debug_log::append(
                "chief",
                "info",
                "",
                "ledger pruned",
                Some(&format!("dropped {dropped} terminal tasks")),
            );
        }
        _ => {}
    }
    // （第二期「可信」）唤醒收件箱跨重启：从事件账本把未送达的终态回执
    // 重新入队——重启前「没被答的结果」不再蒸发。
    super::broker::rebuild_wake_inbox_from_ledger();
    // 心跳（幂等）：唤醒 flush / 用户队列 / 超时 / 失联检测。
    super::broker::ensure_heartbeat(app.clone());
    let _ = &app.state::<AppState>(); // 确保 state 就绪（setup 时序自检）
}
