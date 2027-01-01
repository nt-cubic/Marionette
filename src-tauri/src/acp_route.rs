//! A saved cross-use choice is an explicit destination. A fresh process
//! must acquire its route and a live process must still match it at submit.
use crate::model_bridge::{self, classify_agent, BridgeAgent, BridgeSelection, SpawnInjection};
use std::time::Duration;

pub(super) fn unavailable() -> String {
    crate::ts!(
        "选定的共享模型暂时不可用，消息未发送。请检查模型设置中的来源，或在输入框里重新选择模型。",
        "Your selected shared model is unavailable. Nothing was sent. Check the source in Model settings or choose a model in the composer."
    )
}

fn configured(agent: BridgeAgent, selection: &BridgeSelection) -> bool {
    agent != BridgeAgent::Other
        && !selection.model_id.trim().is_empty()
        && !selection.entry_id.trim().is_empty()
        && (matches!(agent, BridgeAgent::ClaudeCode | BridgeAgent::GrokBuild)
            || selection.entry_id == crate::engine::ENGINE_ENTRY_ID)
}

pub(super) fn prepare(
    agent_id: &str,
    selection: Option<&BridgeSelection>,
) -> Result<Option<(SpawnInjection, String)>, String> {
    let Some(selection) = selection else {
        return Ok(None);
    };
    let agent = classify_agent(agent_id);
    if !configured(agent, selection) {
        return Err(unavailable());
    }
    if !matches!(agent, BridgeAgent::ClaudeCode | BridgeAgent::GrokBuild) {
        return Ok(None);
    }
    if selection.entry_id == crate::engine::ENGINE_ENTRY_ID {
        crate::engine::wake_if_installed();
        if !crate::engine::ensure_bridge_ready_if_installed(Duration::from_secs(20)) {
            return Err(unavailable());
        }
    }
    let injection =
        model_bridge::injection_for_agent(agent_id, &selection.entry_id, &selection.model_id)
            .map_err(|_| unavailable())?
            .ok_or_else(unavailable)?;
    let key = model_bridge::peek_spawn_key(&selection.entry_id)
        .filter(|key| !key.trim().is_empty())
        .ok_or_else(unavailable)?;
    Ok(Some((injection, key)))
}

fn validate(
    agent_id: &str,
    started: Option<&BridgeSelection>,
    current: Option<&BridgeSelection>,
    live_model: Option<&str>,
) -> Result<(), String> {
    let agent = classify_agent(agent_id);
    if matches!(
        agent,
        BridgeAgent::ClaudeCode
            | BridgeAgent::GrokBuild
            | BridgeAgent::Codex
            | BridgeAgent::Antigravity
    ) && started != current
    {
        return Err(crate::ts!(
            "对话的模型来源已更改，消息未发送。请重新连接 Agent 后再发送。",
            "The model source changed. Reconnect the agent before sending. Nothing was sent."
        ));
    }
    let Some(route) = current else {
        return Ok(());
    };
    if !configured(agent, route) {
        return Err(unavailable());
    }
    // Native catalogs can change in place. Trust the ACP process's last
    // acknowledged model, never the UI preference or an unsent config patch.
    if matches!(
        agent,
        BridgeAgent::Opencode
            | BridgeAgent::Deepseek
            | BridgeAgent::Pi
            | BridgeAgent::Zcode
            | BridgeAgent::GrokBuild
    ) {
        let expected = model_bridge::worker_native_model_id(agent_id, &route.model_id);
        if expected.is_none() || expected.as_deref() != live_model {
            return Err(crate::ts!(
                "Agent 没有确认选定的共享模型，消息未发送。请重新选择模型后再发送。",
                "The agent did not confirm your selected shared model. Choose the model again before sending. Nothing was sent."
            ));
        }
    }
    Ok(())
}

pub(super) fn check_before_send(
    session_id: &str,
    agent_id: &str,
    started: Option<&BridgeSelection>,
    live_model: Option<&str>,
) -> Result<(), String> {
    if classify_agent(agent_id) == BridgeAgent::Other {
        return Ok(());
    }
    let current = model_bridge::binding_for(session_id)?;
    validate(agent_id, started, current.as_ref(), live_model)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn route(entry: &str, model: &str) -> BridgeSelection {
        BridgeSelection {
            entry_id: entry.into(),
            model_id: model.into(),
        }
    }
    #[test]
    fn process_routes_refuse_changed_accounts_and_unbinding_until_restarted() {
        let old = route("engine", "fast");
        let new = route("another", "fast");
        for id in ["claude-code", "grok-build", "codex", "antigravity"] {
            assert!(validate(id, None, None, None).is_ok());
            assert!(validate(id, Some(&old), Some(&old), Some("marionette/fast")).is_ok());
            assert!(validate(id, Some(&old), Some(&new), Some("marionette/fast")).is_err());
            assert!(validate(id, None, Some(&old), Some("marionette/fast")).is_err());
            assert!(validate(id, Some(&old), None, Some("fast")).is_err());
        }
        assert!(validate("codex", Some(&new), Some(&new), Some("fast")).is_err());
        assert!(prepare("codex", Some(&new)).is_err());
        assert!(prepare("claude-code", None).unwrap().is_none());
    }

    #[test]
    fn advertised_models_require_the_right_native_id_but_allow_live_changes() {
        let picked = route("engine", "plan/model");
        for (id, live) in [
            ("pi", "marionette/plan/model"),
            ("opencode", "marionette/plan/model"),
            ("deepseek-acp", "marionette::plan/model"),
            ("zcode", "marionette\\plan/model"),
        ] {
            assert!(validate(id, None, Some(&picked), Some(live)).is_ok());
            assert!(validate(id, None, Some(&picked), Some("fallback")).is_err());
            assert!(validate(id, None, Some(&picked), None).is_err());
            assert!(validate(id, Some(&picked), None, Some("native")).is_ok());
        }
        assert!(validate("grok", Some(&picked), Some(&picked), Some("native")).is_err());
    }
}
