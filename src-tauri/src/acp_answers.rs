//! All interactive responders (main window, popup and Telegram) share the
//! same waiters. Validate and enqueue exactly once, then publish resolution.
use super::{
    acp_transport::write_message, build_exit_plan_mode_response, question_answer_response,
    AcpProcess, AcpService,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Only run validation and a nonblocking channel send under this lock.
/// A failed send leaves the waiter for retry or process-exit cleanup. A
/// timeout or another window can never take it between validation and send.
fn answer_once<T>(
    waiters: &Mutex<HashMap<String, T>>,
    id: &str,
    enqueue: impl FnOnce(&T) -> Result<(), String>,
) -> Result<bool, String> {
    let mut pending = waiters
        .lock()
        .map_err(|_| "Prompt lock poisoned".to_string())?;
    let Some(prompt) = pending.get(id) else {
        return Ok(false);
    };
    enqueue(prompt)?;
    pending.remove(id);
    Ok(true)
}

fn reply(process: &Arc<AcpProcess>, id: &Value, result: Value) -> Result<(), String> {
    write_message(process, json!({"jsonrpc":"2.0", "id":id, "result":result}))
}

fn invalid_choice() -> String {
    crate::ts!(
        "此选项已失效，请重新选择",
        "This option is unavailable. Choose again."
    )
    .to_string()
}

fn permission_outcome(options: &Value, option_id: &str) -> Result<Value, String> {
    let mut matching = options.as_array().into_iter().flatten().filter(|o| {
        o.get("optionId")
            .or_else(|| o.get("option_id"))
            .and_then(Value::as_str)
            == Some(option_id)
    });
    let choice = matching.next().ok_or_else(invalid_choice)?;
    if option_id.trim().is_empty() || matching.next().is_some() {
        return Err(invalid_choice());
    }
    let mut outcome = json!({"outcome":"selected", "optionId":option_id});
    if let Some(label) = choice.get("name").and_then(Value::as_str) {
        outcome["optionLabel"] = json!(label);
    }
    Ok(json!({"outcome":outcome}))
}

impl AcpService {
    /// Resolve a UI-gated ACP permission request or an elicitation approval.
    pub fn respond_permission(&self, request_id: &str, option_id: &str) -> Result<(), String> {
        if answer_once(&self.permissions, request_id, |p| {
            reply(
                &p.process,
                &p.rpc_id,
                permission_outcome(&p.options, option_id)?,
            )
        })? {
            return Ok(());
        }
        if answer_once(&self.elicitations, request_id, |p| {
            if p.kind != "approval" {
                return Err(invalid_choice());
            }
            let approval = crate::elicitation::approval_from_stored(&p.stored)
                .ok_or_else(|| "Corrupt elicitation approval state".to_string())?;
            if !approval.options.iter().any(|o| o.option_id == option_id) {
                return Err(invalid_choice());
            }
            reply(
                &p.process,
                &p.rpc_id,
                crate::elicitation::build_approval_response(&approval, option_id),
            )
        })? {
            return Ok(());
        }
        Err(format!(
            "Unknown or expired permission request: {request_id}"
        ))
    }

    /// Grok, Antigravity and elicitation use different wire formats.
    pub fn respond_question(
        &self,
        request_id: &str,
        answers: Value,
        declined: bool,
    ) -> Result<(), String> {
        if answer_once(&self.questions, request_id, |p| {
            reply(
                &p.process,
                &p.rpc_id,
                question_answer_response(&p.antigravity_options, &answers, declined),
            )
        })? {
            return Ok(());
        }
        if answer_once(&self.elicitations, request_id, |p| {
            if p.kind != "questions" {
                return Err(invalid_choice());
            }
            let questions = crate::elicitation::questions_from_stored(&p.stored)
                .ok_or_else(|| "Corrupt elicitation questions state".to_string())?;
            reply(
                &p.process,
                &p.rpc_id,
                crate::elicitation::build_questions_response(&questions, &answers, declined),
            )
        })? {
            return Ok(());
        }
        Err(format!("Unknown or expired question request: {request_id}"))
    }

    /// Grok exit-plan-mode replies use an outcome, not a decision field.
    pub fn respond_plan_approval(
        &self,
        request_id: &str,
        decision: &str,
        feedback: Option<String>,
    ) -> Result<(), String> {
        if answer_once(&self.plan_approvals, request_id, |p| {
            reply(
                &p.process,
                &p.rpc_id,
                build_exit_plan_mode_response(decision, feedback.as_deref()),
            )
        })? {
            return Ok(());
        }
        Err(format!(
            "Unknown or expired plan approval request: {request_id}"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{mpsc, Barrier};
    use std::thread;

    #[test]
    fn concurrent_main_and_popup_answers_enqueue_once_and_leave_other_sessions_alone() {
        let pending = Mutex::new(HashMap::from([("a".to_string(), 1), ("b".to_string(), 2)]));
        let start = Barrier::new(2);
        let (tx, rx) = mpsc::channel();
        thread::scope(|s| {
            let answer = |source| {
                start.wait();
                answer_once(&pending, "a", |p| {
                    tx.send((source, *p)).map_err(|e| e.to_string())
                })
                .unwrap()
            };
            let popup = s.spawn(move || answer("popup"));
            let main = answer("main");
            assert_ne!(main, popup.join().unwrap());
        });
        assert_eq!(rx.try_recv().unwrap().1, 1);
        assert!(rx.try_recv().is_err());
        assert!(!answer_once(&pending, "a", |_| panic!("stale action")).unwrap());
        assert_eq!(pending.lock().unwrap().get("b"), Some(&2));
    }

    #[test]
    fn unknown_or_duplicate_options_and_closed_writer_do_not_consume_requests() {
        let options =
            json!([{"optionId":"once","name":"Allow once"},{"option_id":"no","name":"Reject"}]);
        let pending = Mutex::new(HashMap::from([("a".to_string(), options)]));
        assert!(
            answer_once(&pending, "a", |opts| permission_outcome(opts, "always")
                .map(drop))
            .is_err()
        );
        assert!(
            permission_outcome(&json!([{"optionId":"one"},{"optionId":"one"}]), "one").is_err()
        );
        let (tx, rx) = mpsc::channel();
        drop(rx);
        assert!(answer_once(&pending, "a", |opts| tx
            .send(permission_outcome(opts, "no")?)
            .map_err(|e| e.to_string()))
        .is_err());
        assert!(answer_once(&pending, "a", |opts| {
            let out = permission_outcome(opts, "no")?;
            assert_eq!(out["outcome"]["optionLabel"], "Reject");
            assert_eq!(out["outcome"]["optionId"], "no");
            Ok(())
        })
        .unwrap());
        assert!(pending.lock().unwrap().is_empty());
    }

    #[test]
    fn timeout_and_process_cleanup_win_over_late_clicks() {
        let pending = Mutex::new(HashMap::from([("a".to_string(), 1)]));
        pending.lock().unwrap().remove("a");
        assert!(!answer_once(&pending, "a", |_| panic!("already expired")).unwrap());
    }
}
