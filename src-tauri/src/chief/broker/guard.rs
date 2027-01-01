//! Budget transitions share the existing broker watcher. Only an explicit
//! desktop command can add budget. No extra watcher or periodic disk writes.
use super::{emit_event, finalize_task, runner, store, task_card, tee};
use crate::chief::budget::{Action, OnHard, Phase, TaskBudget};
use crate::chief::types::{now_ms, Task, TaskStatus};
use serde_json::Value;
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub(super) fn snapshot(task: &Task, running: Option<bool>) -> Option<TaskBudget> {
    let mut budget = task.budget.clone()?;
    if let Some(meter) = task.worker_session_id.as_deref().and_then(tee::meter) {
        meter.snapshot(&mut budget, running);
    }
    Some(budget)
}

fn stale() -> String {
    crate::ts!("任务状态已变化，请查看最新进度。", "The task changed. Check its latest progress.")
}

fn transition(
    task_id: &str, revision: u32, update: impl FnOnce(&mut Task, &mut TaskBudget) -> Result<(), String>,
) -> Result<Task, String> {
    store::with_tasks(|tasks| {
        let task = tasks.iter_mut().find(|t| t.task_id == task_id).ok_or_else(stale)?;
        if task.staff_id.is_some()
            || !matches!(task.status, TaskStatus::Running | TaskStatus::WaitingUser)
        {
            return Err(stale());
        }
        let mut budget = snapshot(task, None).filter(|b| b.revision == revision).ok_or_else(stale)?;
        update(task, &mut budget)?;
        task.budget = Some(budget);
        task.updated_at = now_ms();
        Ok(task.clone())
    })
}

fn announce(app: &AppHandle, task: &Task, kind: &str) {
    // A UI warning or pause isn't a completion and mustn't wake a paid parent.
    let mut event = emit_event(task, kind, task.status, task.last_summary.clone());
    event.delivered_at = Some(now_ms());
    if let Err(error) = store::append_events(&[event]) {
        crate::debug_log::append("chief", "warn", &task.task_id, "budget event", Some(&error));
    }
    crate::delegation::emit_delegate_ui_event(app, task, kind);
}

fn request_handoff(task: &mut Task, budget: &mut TaskBudget) {
    task.status = TaskStatus::WaitingUser;
    task.waiting_reason = Some("budget".into());
    task.stop_reason = Some("budget".into());
    task.retry_at = None;
    budget.set_phase(Phase::Handoff);
}

pub(super) enum Outcome { Run, Wait, End }

/// A handoff may use one extra *text-only* turn on the existing route. Never
/// retry it or exceed an explicit model call / cost cap to request a summary.
fn collect(app: &AppHandle, task: &Task, sid: &str) -> Option<String> {
    let meter = tee::meter(sid)?;
    let still_ours = || store::find_task(&task.task_id).is_some_and(|t| {
        t.status == TaskStatus::WaitingUser && t.worker_session_id.as_deref() == Some(sid)
            && t.budget.is_some_and(|b| b.state == Phase::Handoff)
    });
    let ready = runner::wait_turn_idle_checked(app, sid, 8_000, still_ours);
    if !ready || !runner::session_alive(app, sid) || !still_ours()
        || task.budget.as_ref()?.on_hard != OnHard::Handoff
        || (task.max_model_calls > 0 &&
            super::worker_reported_model_calls(sid).max(task.turn_count) >= task.max_model_calls)
        || (task.max_cost_usd > 0.0 && super::worker_reported_cost_usd(sid) >= task.max_cost_usd)
        || crate::delegation_routing::check_task(task).is_err()
    {
        return None;
    }
    let used = meter.calls();
    meter.start_summary();
    if runner::send_prompt(app, sid,
        "预算已到。停止操作，禁止使用任何工具、修改文件或继续任务。仅用文字在 20 行以内交接：已完成、已改文件、当前参数、下一步和未决问题。写完立即结束。"
    ).is_err() {
        meter.finish_summary();
        return None;
    }
    let until = Instant::now() + Duration::from_secs(60);
    while !runner::turn_idle_now(app, sid) {
        if Instant::now() >= until || meter.calls() != used || !still_ours() {
            runner::cancel_turn(app, sid);
            break;
        }
        std::thread::park_timeout(Duration::from_millis(250));
    }
    meter.finish_summary()
}

fn hold(app: &AppHandle, task: &Task, sid: &str, budget: &TaskBudget) -> Result<Outcome, String> {
    runner::cancel_turn(app, sid);
    if budget.on_hard == OnHard::Stop {
        finalize_task(app, &task.chief_session_id, &task.task_id, TaskStatus::Cancelled,
            Some("budget"), Some(&crate::ts!("已到预算上限，工作已停止。", "Budget reached. Work stopped.")))?;
        return Ok(Outcome::End);
    }
    let summary = collect(app, task, sid);
    if !runner::wait_turn_idle_checked(app, sid, 5_000, || true) {
        runner::stop_session(app, sid);
    }
    if !runner::session_alive(app, sid) {
        let reason = crate::ts!(
            "已到预算上限，子代理未能保持连接。可在对话中查看已完成的工作。",
            "Budget reached. The worker disconnected. Open its conversation to review progress."
        );
        finalize_task(app, &task.chief_session_id, &task.task_id, TaskStatus::Interrupted,
            Some("budget"), Some(summary.as_deref().unwrap_or(&reason)))?;
        tee::unregister(sid);
        return Ok(Outcome::End);
    }
    let paused = transition(&task.task_id, budget.revision, |task, live| {
        live.set_phase(Phase::Paused);
        if summary.is_some() { task.turn_count = task.turn_count.saturating_add(1); }
        task.last_summary = Some(summary.unwrap_or_else(|| crate::ts!(
            "已暂停。可打开子代理对话查看进度，再决定是否继续。",
            "Paused. Review the worker conversation before deciding whether to continue."
        )));
        Ok(())
    })?;
    announce(app, &paused, "task.budget_paused");
    Ok(Outcome::Wait)
}

pub(super) fn check(app: &AppHandle, task: &Task, sid: &str) -> Result<Outcome, String> {
    let active = task.status == TaskStatus::Running && task.retry_at.is_none();
    let Some(budget) = snapshot(task, Some(active)) else { return Ok(Outcome::Run) };
    if budget.state == Phase::Handoff {
        return hold(app, task, sid, &budget);
    }
    if budget.blocked() { return Ok(Outcome::Wait); }
    if !active { return Ok(Outcome::Run); }
    let action = budget.decision();
    if action == Action::None { return Ok(Outcome::Run); }
    if runner::turn_idle_now(app, sid) && budget.used <= budget.hard {
        return Ok(Outcome::Run); // finished at the threshold
    }
    let changed = transition(&task.task_id, budget.revision, |t, live| {
        if t.status != TaskStatus::Running || t.worker_session_id.as_deref() != Some(sid) {
            return Err(stale());
        }
        if action == Action::Warn {
            live.set_phase(Phase::Warned);
        } else {
            request_handoff(t, live);
        }
        Ok(())
    })?;
    if action == Action::Warn {
        announce(app, &changed, "task.budget_warn");
        Ok(Outcome::Run)
    } else {
        announce(app, &changed, "task.budget_handoff");
        let current = changed.budget.as_ref().ok_or_else(stale)?;
        snapshot(&changed, Some(false));
        hold(app, &changed, sid, current)
    }
}

fn authorize(task: &Task, sid: &str) -> Result<(), String> {
    crate::delegation_routing::check_task(task).map_err(|error| error.note)?;
    if (task.max_model_calls > 0 && super::worker_reported_model_calls(sid)
        .max(task.turn_count) >= task.max_model_calls)
        || (task.max_cost_usd > 0.0 && super::worker_reported_cost_usd(sid) >= task.max_cost_usd)
    {
        return Err(crate::ts!(
            "已达到模型调用或费用上限，增加步数无法继续。",
            "The model-call or cost limit was reached. Extra steps cannot override it."
        ));
    }
    Ok(())
}

pub(crate) fn control(app: &AppHandle, id: &str, revision: u32, action: &str) -> Result<Value, String> {
    let task = store::find_task(id).ok_or_else(stale)?;
    let sid = task.worker_session_id.as_deref().ok_or_else(stale)?;
    let meter = tee::meter(sid).ok_or_else(stale)?;
    let resume = task.budget.as_ref().is_some_and(|b| b.state == Phase::Paused);
    if action == "extend" && resume {
        authorize(&task, sid)?;
        if !runner::session_alive(app, sid) || !runner::turn_idle_now(app, sid) {
            return Err(stale());
        }
    }
    let updated = transition(id, revision, |t, budget| {
        if t.worker_session_id.as_deref() != Some(sid) { return Err(stale()); }
        match (action, t.status, budget.state) {
            ("hold", TaskStatus::Running, Phase::Warned) => request_handoff(t, budget),
            ("extend", TaskStatus::Running, Phase::Warned) => budget.extend(),
            ("extend", TaskStatus::WaitingUser, Phase::Paused) if resume => {
                budget.set_phase(Phase::Resuming);
            }
            _ => return Err(stale()),
        }
        Ok(())
    })?;
    let updated = if resume {
        let sent = runner::send_prompt(app, sid, "用户已明确增加预算，请在原任务范围内接着做。");
        let next = match transition(id, revision.saturating_add(1), |task, budget| {
            if sent.is_ok() {
                budget.extend();
                task.status = TaskStatus::Running;
                task.waiting_reason = None;
                task.stop_reason = None;
                task.last_summary = None;
                task.turn_count = task.turn_count.saturating_add(1);
                task.last_event_at = now_ms();
            } else {
                budget.set_phase(Phase::Paused);
            }
            Ok(())
        }) {
            Ok(next) => next,
            Err(error) => {
                if sent.is_ok() { runner::cancel_turn(app, sid); }
                return Err(error);
            }
        };
        announce(app, &next, if sent.is_ok() { "task.progress" } else { "task.budget_paused" });
        sent?;
        next
    } else {
        announce(app, &updated, if action == "hold" { "task.budget_handoff" } else { "task.progress" });
        updated
    };
    meter.wake();
    Ok(task_card(&updated))
}
