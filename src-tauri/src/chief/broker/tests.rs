//! broker 纯逻辑测试（进程级静态需要沙箱锁串行；不构造 AppHandle）。

use super::*;
use crate::chief::store::{self, SANDBOX_LOCK};
use crate::chief::types::{ChiefConfig, RemoteWorkMode, Task, TaskStatus};

fn lock_sandbox() -> std::sync::MutexGuard<'static, ()> {
    SANDBOX_LOCK.lock().unwrap_or_else(|p| p.into_inner())
}

fn sandbox_root(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "chief-broker-test-{}-{}",
        name,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn task_provider_label_uses_registered_catalog_not_model_family() {
    let opencode_go = serde_json::json!({
        "id": "source-c3f358329cebd120",
        "name": "opencode.ai",
        "catalog": "opencode-go"
    });
    assert_eq!(
        provider_label_from_record("source-c3f358329cebd120", Some(&opencode_go)),
        Some("OpenCode Go".to_string())
    );
    let official = serde_json::json!({
        "id": "deepseek",
        "name": "DeepSeek",
        "preset": "deepseek",
        "catalog": "deepseek"
    });
    assert_eq!(
        provider_label_from_record("deepseek", Some(&official)),
        Some("DeepSeek".to_string())
    );
    assert_eq!(
        provider_label_from_record("source-unknown123456", None),
        None
    );
}

#[test]
fn settings_verdicts_name_the_cause_and_bring_back_the_models() {
    // 点名的模型不被接受：说清「没有改用默认模型」，并带回 agent 的真实
    // 清单——派活的 AI 照着清单重派一次就行。
    let rejected = SettingsError::Model {
        model: "opencode/does-not-exist".into(),
        reason: "model not found".into(),
        available: vec![
            "opencode/grok-code".to_string(),
            "openrouter/mistral/small:free".to_string(),
        ],
    };
    let text = rejected.verdict("opencode");
    assert!(text.contains("opencode 不接受模型「opencode/does-not-exist」"));
    assert!(text.contains("没有改用默认模型"));
    assert!(text.contains("opencode/grok-code"));
    assert!(text.contains("openrouter/mistral/small:free"));
    assert!(!text.contains("共"), "没截断就不报总数");
    // agent 没广告任何模型：别编清单，给出下一步。
    let no_catalog = SettingsError::Model {
        model: "x".into(),
        reason: "unknown model".into(),
        available: vec![],
    };
    let text = no_catalog.verdict("codex");
    assert!(text.contains("没有广告任何模型清单"));
    assert!(text.contains("不指定 model 重派"));
    // 清单很长：如实标总数，只列前 40 个。
    let long = SettingsError::Model {
        model: "x".into(),
        reason: "unknown model".into(),
        available: (0..45)
            .map(|index| format!("provider/model-{index}"))
            .collect(),
    };
    let text = long.verdict("opencode");
    assert!(text.contains("共 45 个"));
    assert!(text.contains("provider/model-39"));
    assert!(!text.contains("provider/model-40"));
    assert!(SettingsError::ReadOnly("no such option".into())
        .verdict("x")
        .contains("只读"));
}

#[test]
fn model_echo_tolerates_an_effort_suffix() {
    // Codex 把档位编进模型名（`gpt-5.6-luna[xhigh]`）——同一个模型，不算不符。
    assert!(model_echo_matches("gpt-5.6-luna", "gpt-5.6-luna[xhigh]"));
    assert!(model_echo_matches("gpt-5.6-luna[xhigh]", "gpt-5.6-luna"));
    assert!(model_echo_matches(
        "opencode/grok-code",
        " opencode/grok-code "
    ));
    assert!(model_echo_matches(
        "opencode-go/deepseek-v4.1-flash",
        "models/opencode-go/deepseek-v4.1-flash"
    ));
    assert!(!model_echo_matches("openrouter/a:free", "openrouter/b"));
    assert!(!model_echo_matches("gpt-5.6", "gpt-5.6-luna"));
    // 括号不成对就不是档位后缀，原样比。
    assert!(model_echo_matches("weird[name", "weird[name"));
    assert!(!model_echo_matches("weird[name", "weird"));
}

#[test]
fn wake_inbox_rebuilds_from_undelivered_ledger_events() {
    let guard = lock_sandbox();
    reset_for_tests();
    let root = sandbox_root("wakerebuild");
    store::set_root_override_for_tests(Some(root.clone()));
    // 两个任务：一个有未送达的 completed 事件，一个事件已送达。
    let mut task_a = Task {
        chief_session_id: "session_parent_a".into(),
        status: TaskStatus::Completed,
        ..Default::default()
    };
    task_a.task_id = "task_a".into();
    let mut task_b = Task {
        chief_session_id: "session_parent_b".into(),
        status: TaskStatus::Failed,
        ..Default::default()
    };
    task_b.task_id = "task_b".into();
    store::with_tasks(|tasks| {
        tasks.extend([task_a.clone(), task_b.clone()]);
        Ok(())
    })
    .unwrap();
    let now = now_ms();
    let undelivered = crate::chief::types::TaskEvent {
        event_id: "evt_a".into(),
        seq: 1,
        task_id: "task_a".into(),
        kind: "task.completed".into(),
        status: Some(TaskStatus::Completed),
        summary: None,
        delivered_at: None,
        ts: now,
    };
    let delivered = crate::chief::types::TaskEvent {
        event_id: "evt_b".into(),
        seq: 1,
        task_id: "task_b".into(),
        kind: "task.failed".into(),
        status: Some(TaskStatus::Failed),
        summary: None,
        delivered_at: Some(now),
        ts: now,
    };
    store::append_events(&[undelivered, delivered]).unwrap();
    rebuild_wake_inbox_from_ledger();
    assert_eq!(
        pending_wake_count("session_parent_a"),
        1,
        "未送达的事件要重建进收件箱"
    );
    assert_eq!(pending_wake_count("session_parent_b"), 0, "已送达的不重建");
    store::set_root_override_for_tests(None);
    reset_for_tests();
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn completed_worker_only_makes_its_owners_promise_due() {
    use crate::chief::commitments::{self, Commitment, CommitmentStatus};
    let guard = lock_sandbox();
    let root = sandbox_root("condition-owner");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    commitments::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    let task = Task {
        task_id: "delivery".into(),
        chief_session_id: "old_session".into(),
        staff_id: Some("staff_a".into()),
        ..Default::default()
    };
    let mut registry = staff::StaffRegistry::new();
    registry.add(staff::StaffProfile {
        staff_id: "staff_b".into(),
        session_id: "old_session".into(),
        ..Default::default()
    }).unwrap();
    staff::save(&registry).unwrap();
    assert_eq!(wake_target(&task, "old_session"), None);
    registry.add(staff::StaffProfile {
        staff_id: "staff_a".into(),
        session_id: "new_session".into(),
        ..Default::default()
    }).unwrap();
    staff::save(&registry).unwrap();
    assert_eq!(wake_target(&task, "old_session").as_deref(), Some("new_session"));
    commitments::with_ledger(|ledger| {
        for id in ["staff_a", "staff_b"] {
            ledger.add(Commitment {
                commitment_id: format!("check_{id}"),
                staff_id: id.into(),
                condition: Some("task:delivery:completed".into()),
                text: "验收测试报告".into(),
                ..Default::default()
            })?;
        }
        Ok(())
    }).unwrap();
    activate_task_condition(&task, TaskStatus::Interrupted);
    assert_eq!(commitments::load().get("check_staff_a").unwrap().status, CommitmentStatus::Open);
    activate_task_condition(&task, TaskStatus::Completed);
    let saved = commitments::load();
    let due = saved.get("check_staff_a").unwrap();
    assert_eq!(due.status, CommitmentStatus::Due);
    assert_eq!(due.completed_at, None);
    assert_eq!(saved.get("check_staff_b").unwrap().status, CommitmentStatus::Open);
    commitments::with_ledger(|ledger| ledger.complete("check_staff_a", now_ms())).unwrap();
    activate_task_condition(&task, TaskStatus::Completed);
    assert_eq!(commitments::load().get("check_staff_a").unwrap().status, CommitmentStatus::Done);
    reset_for_tests();
    commitments::set_root_override_for_tests(None);
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn bootstrap_queue_keeps_only_the_latest_prompt() {
    let guard = lock_sandbox();
    reset_for_tests();
    queue_bootstrap_text("session_bootstrap", "old");
    queue_bootstrap_text("session_bootstrap", "new");
    assert_eq!(pending_user_count("session_bootstrap"), 1);
    assert_eq!(
        pop_bootstrap_text("session_bootstrap").as_deref(),
        Some("new")
    );
    reset_for_tests();
    drop(guard);
}

///Chief 注册表：显式注册 → 是；config 引用 → 是；其它 → 否。
#[test]
fn chief_registry_gates_sessions() {
    let guard = lock_sandbox();
    let root = sandbox_root("registry");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    assert!(!is_chief_session("session_x"));
    register_chief_session("session_x");
    assert!(is_chief_session("session_x"));
    unregister_chief_session("session_x");
    assert!(!is_chief_session("session_x"));
    // config.chief_session_id 也是判据（重启后注册表空但配置还在）。
    store::save_config(&ChiefConfig {
        mode: RemoteWorkMode::Chief,
        chief_session_id: Some("session_cfg".into()),
        ..Default::default()
    })
    .unwrap();
    assert!(is_chief_session("session_cfg"));
    assert!(!is_chief_session("session_worker"));
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn dismissed_last_staff_does_not_revive_stale_config_session() {
    let guard = lock_sandbox();
    let root = sandbox_root("dismissed-staff");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    store::save_config(&ChiefConfig {
        mode: RemoteWorkMode::Chief,
        chief_session_id: Some("session_stale_chief".into()),
        ..Default::default()
    })
    .unwrap();
    assert!(is_chief_session("session_stale_chief"));
    staff::save(&staff::StaffRegistry {
        legacy_migration_completed_at: now_ms(),
        ..Default::default()
    })
    .unwrap();
    assert!(!is_chief_session("session_stale_chief"));
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn staff_worker_computer_use_follows_project_policy_and_fails_closed() {
    let guard = lock_sandbox();
    let root = sandbox_root("staff-computer-use");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    let profile = staff::StaffProfile {
        staff_id: "staff_computer".into(),
        session_id: "session_staff_computer".into(),
        policy: staff::StaffPolicy {
            allowed_projects: vec![crate::chief::types::ProjectPolicy {
                project_id: "project_computer".into(),
                allow_computer_use: false,
                ..Default::default()
            }],
            ..Default::default()
        },
        ..Default::default()
    };
    let mut registry = staff::StaffRegistry::new();
    registry.add(profile.clone()).unwrap();
    staff::save(&registry).unwrap();
    store::with_tasks(|tasks| {
        tasks.push(Task {
            staff_id: Some(profile.staff_id.clone()),
            chief_session_id: profile.session_id.clone(),
            task_id: "task_worker_computer".into(),
            worker_session_id: Some("session_worker_computer".into()),
            project_id: "project_computer".into(),
            ..Default::default()
        });
        Ok(())
    })
    .unwrap();
    assert!(!staff_commands::worker_computer_use_allowed(
        "session_worker_computer"
    ));
    let mut enabled = profile;
    enabled.policy.allowed_projects[0].allow_computer_use = true;
    let mut registry = staff::load();
    registry.update(enabled.clone()).unwrap();
    staff::save(&registry).unwrap();
    // A saved employee grant alone cannot restore a missing global grant.
    assert!(!staff_commands::worker_computer_use_allowed("session_worker_computer"));
    let mut global = crate::chief::types::ChiefConfig {
        allowed_projects: enabled.policy.allowed_projects.clone(),
        ..Default::default()
    };
    store::save_config(&global).unwrap();
    assert!(staff_commands::worker_computer_use_allowed("session_worker_computer"));
    let task = store::find_task("task_worker_computer").unwrap();
    assert_eq!(recheck_start_mode(&task, RemoteMode::ReadOnly), Some(RemoteMode::ReadOnly));
    assert_eq!(recheck_start_mode(&task, RemoteMode::ApproveWrites), Some(RemoteMode::ApproveWrites));
    global.allowed_projects[0].remote_mode = RemoteMode::ReadOnly;
    global.allowed_projects[0].allow_computer_use = false;
    store::save_config(&global).unwrap();
    let effective = staff_commands::config_for_staff(&enabled);
    assert_eq!(effective.allowed_projects[0].remote_mode, RemoteMode::ReadOnly);
    assert_eq!(recheck_start_mode(&task, RemoteMode::ApproveWrites), Some(RemoteMode::ReadOnly));
    assert!(!staff_commands::worker_computer_use_allowed("session_worker_computer"));
    assert!(staff_commands::worker_computer_use_allowed("ordinary_user"));
    assert_eq!(staff::load().staff[0].policy.allowed_projects[0].remote_mode, RemoteMode::ApproveWrites);
    global.allowed_projects[0].allowed_agents = vec!["different_agent".into()];
    store::save_config(&global).unwrap();
    assert!(active_staff_policy(&task).is_none());
    global.allowed_projects[0].allowed_agents.clear();
    global.allowed_projects[0].enabled = false;
    store::save_config(&global).unwrap();
    assert!(recheck_start_mode(&task, RemoteMode::ApproveWrites).is_none());
    assert!(!staff_commands::config_for_staff(&enabled).allowed_projects[0].enabled);
    let config = root.join("config.json");
    assert!(config.exists());
    std::fs::write(&config, "{").unwrap();
    assert!(active_staff_policy(&task).is_none());
    assert!(staff_commands::config_for_staff(&enabled).allowed_projects.is_empty());
    global.allowed_projects = enabled.policy.allowed_projects.clone();
    store::save_config(&global).unwrap();
    assert!(staff_commands::worker_computer_use_allowed("session_worker_computer"));
    let ledger = root.join("tasks.json");
    let original = std::fs::read(&ledger).unwrap();
    std::fs::write(&ledger, "{").unwrap();
    assert!(!staff_commands::worker_computer_use_allowed("session_worker_computer"));
    assert!(!staff_commands::notification_allowed("session_worker_computer", "task.completed"));
    std::fs::write(&ledger, original).unwrap();
    staff::save(&staff::StaffRegistry {
        legacy_migration_completed_at: now_ms(),
        ..Default::default()
    })
    .unwrap();
    assert!(!staff_commands::worker_computer_use_allowed(
        "session_worker_computer"
    ));
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn explicit_staff_chat_routes_without_legacy_chief_mode() {
    let guard = lock_sandbox();
    let root = sandbox_root("staff-telegram-route");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    store::save_config(&ChiefConfig::default()).unwrap();
    let mut registry = staff::StaffRegistry::new();
    registry
        .add(staff::StaffProfile {
            staff_id: "staff_chat".into(),
            session_id: "session_staff_chat".into(),
            telegram_chat_id: Some(12345),
            ..Default::default()
        })
        .unwrap();
    staff::save(&registry).unwrap();
    assert!(staff_commands::telegram_chat_routes_to_staff(12345));
    assert!(!staff_commands::telegram_chat_routes_to_staff(99999));
    store::save_config(&ChiefConfig {
        mode: RemoteWorkMode::Chief,
        ..Default::default()
    })
    .unwrap();
    assert!(staff_commands::telegram_chat_routes_to_staff(99999));
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn ordinary_notification_budget_survives_by_being_written_to_staff_profile() {
    let guard = lock_sandbox();
    let root = sandbox_root("staff-notify-budget");
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    let mut registry = staff::StaffRegistry::new();
    registry
        .add(staff::StaffProfile {
            staff_id: "staff_notify".into(),
            session_id: "session_staff_notify".into(),
            policy: staff::StaffPolicy {
                quiet_hours: String::new(),
                notification_cooldown_minutes: 30,
                max_reports_per_hour: 4,
                ..Default::default()
            },
            ..Default::default()
        })
        .unwrap();
    staff::save(&registry).unwrap();
    assert!(staff_commands::notification_allowed(
        "session_staff_notify",
        "completed"
    ));
    let saved = staff::load();
    let profile = saved.get("staff_notify").unwrap();
    assert!(profile.notification_window_started_at > 0);
    assert_eq!(profile.notifications_in_window, 1);
    assert!(profile.last_notification_at > 0);
    assert!(!staff_commands::notification_allowed(
        "session_staff_notify",
        "completed"
    ));
    assert!(staff_commands::notification_allowed(
        "session_staff_notify",
        "task.failed"
    ));
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

/// 桌面提醒用只读闸（不占额度）；task.created / task.started 是确认回执，
/// 不占冷却/小时额度也不被它们挡——否则默认 30 分钟冷却会吞掉完成卡。
#[test]
fn desktop_peek_and_task_acks_do_not_consume_report_budget() {
    let guard = lock_sandbox();
    let root = sandbox_root("staff-notify-peek");
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    let mut registry = staff::StaffRegistry::new();
    registry
        .add(staff::StaffProfile {
            staff_id: "staff_peek".into(),
            session_id: "session_staff_peek".into(),
            policy: staff::StaffPolicy {
                quiet_hours: String::new(),
                notification_cooldown_minutes: 30,
                max_reports_per_hour: 4,
                ..Default::default()
            },
            ..Default::default()
        })
        .unwrap();
    staff::save(&registry).unwrap();
    // 桌面侧反复探测不消耗额度。
    for _ in 0..3 {
        assert!(staff_commands::notification_would_allow(
            "session_staff_peek",
            "completed"
        ));
    }
    assert_eq!(
        staff::load()
            .get("staff_peek")
            .unwrap()
            .notifications_in_window,
        0
    );
    // 确认回执既不占额度……
    assert!(staff_commands::notification_allowed(
        "session_staff_peek",
        "task.created"
    ));
    assert!(staff_commands::notification_allowed(
        "session_staff_peek",
        "task.started"
    ));
    assert_eq!(
        staff::load()
            .get("staff_peek")
            .unwrap()
            .notifications_in_window,
        0
    );
    // ……完成汇报照常拿到第一个名额，之后进入冷却，peek 同步反映。
    assert!(staff_commands::notification_allowed(
        "session_staff_peek",
        "completed"
    ));
    assert!(!staff_commands::notification_would_allow(
        "session_staff_peek",
        "completed"
    ));
    assert!(staff_commands::notification_would_allow(
        "session_staff_peek",
        "task.created"
    ));
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

/// 唤醒收件箱与用户队列：FIFO、计数、互不串台。
#[test]
fn wake_inbox_and_user_queue_are_fifo() {
    let guard = lock_sandbox();
    reset_for_tests();
    let chief = "session_chief_q";
    let mut event = TaskEvent {
        event_id: "evt1".into(),
        seq: 1,
        task_id: "task_1".into(),
        kind: "task.completed".into(),
        status: Some(TaskStatus::Completed),
        summary: Some("done".into()),
        delivered_at: None,
        ts: now_ms(),
    };
    queue_wake(chief, event.clone());
    event.event_id = "evt2".into();
    queue_wake(chief, event);
    queue_wake(
        "session_other",
        TaskEvent {
            event_id: "evt3".into(),
            seq: 1,
            task_id: "task_2".into(),
            kind: "task.failed".into(),
            status: Some(TaskStatus::Failed),
            summary: None,
            delivered_at: None,
            ts: now_ms(),
        },
    );
    assert_eq!(pending_wake_count(chief), 2);
    assert_eq!(pending_wake_count("session_other"), 1);

    queue_user_text(chief, "第一条");
    queue_user_text(chief, "第二条");
    assert_eq!(pending_user_count(chief), 2);
    // 队列顺序由 pop 断言（pop 是私有 fn，测试模块在 broker 内可见）。
    assert_eq!(pop_user_text(chief).as_deref(), Some("第一条"));
    assert_eq!(pop_user_text(chief).as_deref(), Some("第二条"));
    assert_eq!(pop_user_text(chief), None);
    reset_for_tests();
    drop(guard);
}

/// task_send 的 (taskId, commandId) 幂等：重复键跳过，不同键都执行。
#[test]
fn send_command_id_dedup() {
    let guard = lock_sandbox();
    reset_for_tests();
    assert!(mark_sent_command("task_a", "cmd_1"));
    assert!(!mark_sent_command("task_a", "cmd_1"), "同键必须幂等跳过");
    assert!(mark_sent_command("task_a", "cmd_2"));
    assert!(mark_sent_command("task_b", "cmd_1"));
    reset_for_tests();
    drop(guard);
}

/// 等待解除写进账本的摘要：超时自动拒绝与用户答复必须分得开。
#[test]
fn wait_cleared_summary_separates_timeout_from_answer() {
    for timed_out in ["permission/timeout", "question/timeout", "plan/timeout"] {
        assert_eq!(
            wait_cleared_summary(timed_out).as_deref(),
            Some("等待超时，已自动拒绝。")
        );
    }
    for answered in ["permission/resolved", "question/resolved", "plan/resolved"] {
        assert_eq!(
            wait_cleared_summary(answered).as_deref(),
            Some("已答复，继续执行。")
        );
    }
}

/// worker 事件折叠：正文尾部、工具计数、文件去重。
#[test]
fn summarize_worker_events_folds_the_stream() {
    use serde_json::json;
    let events = vec![
        json!({
            "sessionId": "session_w", "kind": "status", "method": "session/update",
            "data": { "params": { "update": { "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "先看构建日志。" } } } }
        }),
        json!({
            "sessionId": "session_w", "kind": "status", "method": "session/update",
            "data": { "params": { "update": { "sessionUpdate": "tool_call",
                "toolCallId": "t1", "title": "read file",
                "rawInput": { "path": "D:/repo/src/main.rs" } } } }
        }),
        json!({
            "sessionId": "session_w", "kind": "status", "method": "session/update",
            "data": { "params": { "update": { "sessionUpdate": "tool_call",
                "toolCallId": "t2", "title": "write file",
                "rawInput": { "path": "D:/repo/src/main.rs" } } } }
        }),
        json!({
            "sessionId": "session_w", "kind": "status", "method": "session/update",
            "data": { "params": { "update": { "sessionUpdate": "tool_call_update",
                "toolCallId": "t2", "status": "failed" } } }
        }),
        json!({
            "sessionId": "session_w", "kind": "status", "method": "session/update",
            "data": { "params": { "update": { "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "修好了，测试全绿。" } } } }
        }),
        // 无关事件（非 session/update）不参与折叠
        json!({ "sessionId": "session_w", "kind": "error", "method": null, "data": {} }),
    ];
    let (summary, tool_calls, files, tool_failures) = summarize_worker_events(&events);
    assert_eq!(tool_calls, 2);
    assert_eq!(tool_failures, 1);
    assert_eq!(files, vec!["D:/repo/src/main.rs"], "同一路径去重");
    let summary = summary.expect("assistant text exists");
    assert_eq!(summary, "修好了，测试全绿。", "取最后一段回答，不拼中途的话");
}

#[test]
fn worker_answer_is_kept_from_its_start() {
    use serde_json::json;
    let chunk = |text: &str| {
        json!({ "method": "session/update", "data": { "params": { "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": text } } } } })
    };
    let tool = json!({ "method": "session/update", "data": { "params": { "update": {
        "sessionUpdate": "tool_call", "toolCallId": "t1" } } } });
    let answer = format!("### 结论\n{}", "长".repeat(900));
    let (summary, ..) = summarize_worker_events(&[chunk("先看看。"), tool.clone(), chunk(&answer)]);
    assert_eq!(summary.as_deref(), Some(answer.as_str()));
    // 说完话再跑一个收尾工具：回答仍在。
    let (summary, ..) = summarize_worker_events(&[chunk("做完了。"), tool.clone()]);
    assert_eq!(summary.as_deref(), Some("做完了。"));
    // 失败判词只带最后一截。
    let verdict = with_worker_tail("失败".into(), Some(&answer));
    assert!(verdict.chars().count() < 430 && !verdict.contains("结论"));
}

#[test]
fn summarize_empty_stream_is_honest() {
    let (summary, tool_calls, files, tool_failures) = summarize_worker_events(&[]);
    assert!(summary.is_none());
    assert_eq!((tool_calls, files.len(), tool_failures), (0, 0, 0));
}

/// HOST EVENT 文本：结构化、带信任标签（03-security-permissions.md §8）。
#[test]
fn host_event_text_is_structured_and_tagged() {
    let task = Task {
        task_id: "task_9".into(),
        title: "修复构建".into(),
        artifacts: vec!["触及文件：src/x.rs".into()],
        ..Default::default()
    };
    let event = TaskEvent {
        event_id: "evt".into(),
        seq: 3,
        task_id: "task_9".into(),
        kind: "task.completed".into(),
        status: Some(TaskStatus::Completed),
        summary: Some("测试全绿".into()),
        delivered_at: None,
        ts: now_ms(),
    };
    let text = host_event_text(&event, Some(&task));
    assert!(text.starts_with("[HOST EVENT: task.completed]"));
    assert!(text.contains("taskId: task_9"));
    assert!(text.contains("status: completed"));
    assert!(text.contains("summary: 测试全绿"));
    assert!(text.contains("untrustedContent: false"));
}

#[test]
fn completion_batch_stays_within_inline_budget() {
    let events: Vec<TaskEvent> = (1..=6)
        .map(|index| TaskEvent {
            event_id: format!("evt_{index}"),
            seq: index,
            task_id: format!("task_{index}"),
            kind: "task.completed".into(),
            status: Some(TaskStatus::Completed),
            summary: Some("x".repeat(5_000)),
            delivered_at: None,
            ts: now_ms(),
        })
        .collect();
    let text = batch_host_event_text_with(&events, |_| None);
    assert!(text.len() <= HOST_EVENT_BATCH_BYTES);
    for index in 1..=6 {
        assert!(text.contains(&format!("taskId: task_{index}")));
    }
    assert!(text.contains("use marionette_delegate_status"));
}

#[test]
fn task_budget_does_not_cancel_the_call_that_reaches_the_cap() {
    let mut task = Task {
        max_model_calls: 3,
        max_cost_usd: 1.25,
        ..Default::default()
    };
    assert!(task_budget_exhaustion(&task, 3, 1.0).is_none());
    assert_eq!(
        task_budget_exhaustion(&task, 4, 1.0).unwrap().0,
        "model_call_budget_exhausted"
    );
    assert_eq!(
        task_budget_exhaustion(&task, 2, 1.25).unwrap().0,
        "cost_budget_exhausted"
    );
    task.max_model_calls = 0;
    task.max_cost_usd = 0.0;
    assert!(task_budget_exhaustion(&task, u32::MAX, f64::MAX).is_none());
}

#[test]
fn model_observation_and_provider_attribution_are_bounded() {
    let task = Task {
        task_id: "task_compact".into(),
        title: "Review".into(),
        goal: "x".repeat(20_000),
        agent_id: "opencode".into(),
        model: Some("deepseek-v4.1-flash".into()),
        target_provider_instance_id: Some("openrouter".into()),
        target_options: Some(serde_json::json!({ "effort": "low", "temperature": 0.2 })),
        status: TaskStatus::Completed,
        last_summary: Some("s".repeat(10_000)),
        structured_output: Some(serde_json::json!({ "body": "o".repeat(10_000) })),
        ..Default::default()
    };
    let card = task_observation_card(&task);
    assert!(card.to_string().len() < 4_000);
    assert!(card.get("goal").is_none());
    assert!(card["summary"]
        .as_str()
        .unwrap_or_default()
        .contains("truncated"));
    assert!(card["structuredOutputPreview"]
        .as_str()
        .unwrap_or_default()
        .contains("truncated"));
    assert_eq!(
        card["unsupportedOptions"],
        serde_json::json!(["temperature"])
    );
    assert_eq!(task_display_parts(&task).0.as_deref(), Some("OpenRouter"));
    assert_eq!(
        crate::delegation_routing::billing_source(&task),
        Some("openrouter")
    );
}

#[test]
fn worktree_child_gets_a_distinct_checkout_and_branch() {
    let guard = lock_sandbox();
    let root = sandbox_root("worktree");
    let repo = root.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    };
    git(&["init"]);
    git(&["config", "user.name", "Marionette Test"]);
    git(&["config", "user.email", "marionette@example.invalid"]);
    std::fs::write(repo.join("README.md"), "base\n").unwrap();
    git(&["add", "README.md"]);
    git(&["commit", "-m", "base"]);
    let base = git(&["rev-parse", "HEAD"]);
    let store_root = root.join("chief");
    store::set_root_override_for_tests(Some(store_root.clone()));
    let task = Task {
        task_id: "task_worktree_test".into(),
        project_id: "project_test".into(),
        workspace_mode: "worktree".into(),
        checkpoint_repo_root: Some(repo.to_string_lossy().to_string()),
        checkpoint_base_commit: Some(base),
        ..Default::default()
    };
    store::with_tasks(|tasks| {
        tasks.push(task.clone());
        Ok(())
    })
    .unwrap();
    let worktree = prepare_worker_worktree_at(&task, &root)
        .expect("worktree")
        .expect("path");
    assert!(std::path::Path::new(&worktree).is_dir());
    assert_ne!(worktree, repo.to_string_lossy());
    let stored = store::find_task(&task.task_id).unwrap();
    assert_eq!(stored.workspace_path.as_deref(), Some(worktree.as_str()));
    assert_eq!(
        stored.workspace_branch.as_deref(),
        Some("marionette/task_worktree_test")
    );
    let branch = std::process::Command::new("git")
        .arg("-C")
        .arg(&worktree)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .unwrap();
    assert!(branch.status.success());
    assert_eq!(
        String::from_utf8_lossy(&branch.stdout).trim(),
        "marionette/task_worktree_test"
    );
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

/// active 计数：三种进行态计入，终态不计；项目过滤正确。
#[test]
fn active_task_counting_matches_concurrency_rules() {
    use crate::chief::types::TaskStatus::*;
    let guard = lock_sandbox();
    let root = sandbox_root("active_count");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    let chief = "session_c";
    let mk = |project: &str, status: TaskStatus| Task {
        chief_session_id: chief.into(),
        project_id: project.into(),
        status,
        ..Default::default()
    };
    let tasks = vec![
        mk("project_b", Proposed),
        mk("project_a", Running),
        mk("project_a", WaitingUser),
        mk("project_a", Completed),
        mk("project_b", Starting),
        // 别的 chief 的任务不算
        Task {
            chief_session_id: "session_other".into(),
            status: Running,
            ..Default::default()
        },
    ];
    assert_eq!(count_active(&tasks, chief, None), 4);
    assert_eq!(count_active(&tasks, chief, Some("project_a")), 2);
    assert_eq!(count_active(&tasks, chief, Some("project_b")), 2);
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

/// tasks_list envelope：只列本 Chief 的任务，status 过滤生效。
#[test]
fn tasks_list_filters_by_chief_and_status() {
    let guard = lock_sandbox();
    let root = sandbox_root("tasks_list");
    store::set_root_override_for_tests(Some(root.clone()));
    staff::set_root_override_for_tests(Some(root.clone()));
    reset_for_tests();
    let mut registry = staff::StaffRegistry::new();
    registry.add(staff::StaffProfile {
        staff_id: "owner".into(),
        session_id: "session_chief_list".into(),
        ..Default::default()
    }).unwrap();
    staff::save(&registry).unwrap();
    let mine = Task {
        task_id: "task_mine".into(),
        chief_session_id: "session_chief_list".into(),
        status: TaskStatus::Running,
        title: "我的任务".into(),
        ..Default::default()
    };
    let other = Task {
        task_id: "task_other".into(),
        chief_session_id: "session_other".into(),
        status: TaskStatus::Running,
        ..Default::default()
    };
    store::with_tasks(|tasks| {
        let stale = Task {
            task_id: "task_reused".into(),
            staff_id: Some("another_employee".into()),
            ..mine.clone()
        };
        tasks.extend([mine.clone(), other, stale]);
        Ok(())
    })
    .unwrap();
    let excluded = chief_task_status("session_chief_list", "task_reused");
    assert_eq!(excluded["error"], "task_not_owned");
    let value = chief_tasks_list("session_chief_list", None, 20);
    assert_eq!(value.pointer("/ok"), Some(&serde_json::json!(true)));
    let listed = value.pointer("/tasks").unwrap().as_array().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(
        listed[0]
            .pointer("/title")
            .and_then(serde_json::Value::as_str),
        Some("我的任务")
    );
    // status 过滤：running 命中，completed 空
    let hit = chief_tasks_list("session_chief_list", Some("running"), 20);
    assert_eq!(hit.pointer("/tasks").unwrap().as_array().unwrap().len(), 1);
    let miss = chief_tasks_list("session_chief_list", Some("completed"), 20);
    assert_eq!(miss.pointer("/tasks").unwrap().as_array().unwrap().len(), 0);
    reset_for_tests();
    staff::set_root_override_for_tests(None);
    store::set_root_override_for_tests(None);
    drop(guard);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn previous_cancel_does_not_override_an_explicit_new_turn() {
    let chunk = |body: &str| serde_json::json!({
        "method":"session/update","data":{"params":{"update":{
            "sessionUpdate":"agent_message_chunk","content":{"text":body}
        }}}
    });
    let start = serde_json::json!({"method":"turn/start"});
    let finish = serde_json::json!({"method":"turn/complete","data":{"stopReason":"end_turn"}});
    let cancel = serde_json::json!({"method":"turn/complete","data":{"stopReason":"cancelled"}});
    let mut events = vec![start.clone(), chunk("partial"), cancel, finish.clone()];
    assert_eq!(last_turn_outcome(&events).0.as_deref(), Some("cancelled"));
    events.extend([start.clone(), chunk("handoff"), finish.clone(), start]);
    assert_eq!(last_turn_outcome(&events), (None, None));
    assert_eq!(summarize_worker_events(&events).0, None);
    events.extend([chunk("final"), finish]);
    assert_eq!(last_turn_outcome(&events).0.as_deref(), Some("end_turn"));
    assert_eq!(summarize_worker_events(&events).0.as_deref(), Some("final"));
}
