//! Host-side limits for ordinary delegated workers. Staff retain their own
//! project policies. One snapshot is stored with the task, so editing defaults
//! cannot silently change a running job's limits.
use serde::{Deserialize, Serialize};
use std::path::Path;

const MINUTE: u64 = 60_000;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OnHard {
    #[default]
    Handoff,
    Ask,
    Stop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DelegationPolicy {
    #[serde(alias = "softToolCalls")]
    pub soft_tool_calls: u32,
    #[serde(alias = "hardToolCalls")]
    pub hard_tool_calls: u32,
    #[serde(alias = "softMinutes")]
    pub soft_minutes: u32,
    #[serde(alias = "hardMinutes")]
    pub hard_minutes: u32,
    #[serde(alias = "graceMinutes")]
    pub grace_minutes: u32,
    #[serde(alias = "onHard")]
    pub on_hard: OnHard,
}

impl Default for DelegationPolicy {
    fn default() -> Self {
        Self {
            soft_tool_calls: 60, hard_tool_calls: 90, soft_minutes: 15,
            hard_minutes: 40, grace_minutes: 15, on_hard: OnHard::Handoff,
        }
    }
}

impl DelegationPolicy {
    fn read_at(path: &Path) -> Result<Self, String> {
        let policy: Self = match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| crate::ts!(
                "delegation-policy.json 格式有误，未启动子代理。",
                "Invalid delegation-policy.json. The worker was not started."
            ))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(_) => return Err(crate::ts!(
                "无法读取 delegation-policy.json，未启动子代理。",
                "Cannot read delegation-policy.json. The worker was not started."
            )),
        };
        if !(1..=500).contains(&policy.hard_tool_calls)
            || !(1..=480).contains(&policy.hard_minutes)
            || policy.grace_minutes > 480
        {
            return Err(crate::ts!(
                "请检查 delegation-policy.json 的步数（1–500）和时间（1–480 分钟）上限。",
                "Check the limits in delegation-policy.json (1–500 steps and 1–480 minutes)."
            ));
        }
        Ok(policy)
    }

    pub(crate) fn load() -> Result<Self, String> {
        #[cfg(test)]
        { Ok(Self::default()) }
        #[cfg(not(test))]
        { Self::read_at(&crate::app_paths::global_dir()?.join("delegation-policy.json")) }
    }

    pub(crate) fn hint(&self) -> String {
        let budget = self.snapshot(None, None);
        format!(
            "Host budget: warn at {} tool calls / {} min, pause or stop at {} / {} min. Set maxToolCalls or maxRuntimeMinutes per task.",
            budget.soft, budget.warn_minutes, budget.hard, budget.minutes
        )
    }

    pub(crate) fn snapshot(&self, calls: Option<u32>, minutes: Option<u32>) -> TaskBudget {
        let hard = calls.unwrap_or(self.hard_tool_calls).clamp(1, 500);
        let minutes = minutes.unwrap_or(self.hard_minutes).clamp(1, 480);
        TaskBudget {
            soft: self.soft_tool_calls.min(hard.saturating_sub(1)),
            hard, minutes,
            warn_minutes: self.soft_minutes.min(minutes.saturating_sub(1)),
            grace_minutes: self.grace_minutes,
            on_hard: self.on_hard,
            ..TaskBudget::default()
        }
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    #[default]
    Running,
    Warned,
    Handoff,
    Paused,
    Resuming,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TaskBudget {
    pub hard: u32,
    pub soft: u32,
    pub minutes: u32,
    pub warn_minutes: u32,
    pub grace_minutes: u32,
    pub on_hard: OnHard,
    pub state: Phase,
    pub used: u32,
    pub elapsed_ms: u64,
    pub warned_at_ms: Option<u64>,
    pub revision: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Action {
    None,
    Warn,
    Hold,
}

impl TaskBudget {
    pub fn decision(&self) -> Action {
        if self.blocked() {
            return Action::None;
        }
        if self.used >= self.hard || self.elapsed_ms >= u64::from(self.minutes) * MINUTE
            || self.warned_at_ms.is_some_and(|at| self.grace_minutes > 0
                && self.elapsed_ms.saturating_sub(at) >= u64::from(self.grace_minutes) * MINUTE)
        {
            return Action::Hold;
        }
        if self.state == Phase::Running && ((self.soft > 0 && self.used >= self.soft)
            || (self.warn_minutes > 0 && self.elapsed_ms >= u64::from(self.warn_minutes) * MINUTE))
        {
            return Action::Warn;
        }
        Action::None
    }

    pub fn blocked(&self) -> bool {
        matches!(self.state, Phase::Handoff | Phase::Paused | Phase::Resuming)
    }

    pub fn set_phase(&mut self, state: Phase) {
        self.state = state;
        if state == Phase::Warned {
            self.warned_at_ms = Some(self.elapsed_ms);
        }
        self.revision = self.revision.saturating_add(1);
    }

    pub fn extend(&mut self) {
        self.hard = self.hard.max(self.used).saturating_add(30);
        self.soft = self.used.saturating_add(20).min(self.hard - 1);
        let elapsed_minutes = (self.elapsed_ms / MINUTE).min(u32::MAX as u64) as u32;
        self.minutes = self.minutes.max(elapsed_minutes).saturating_add(15);
        self.warn_minutes = elapsed_minutes.saturating_add(10);
        self.warned_at_ms = None;
        self.set_phase(Phase::Running);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thresholds_are_inclusive_and_updates_do_not_reissue_the_warning() {
        let mut budget = DelegationPolicy::default().snapshot(None, None);
        budget.used = 59;
        assert_eq!(budget.decision(), Action::None);
        budget.used = 60;
        assert_eq!(budget.decision(), Action::Warn);
        budget.set_phase(Phase::Warned);
        assert_eq!(budget.decision(), Action::None);
        for used in [90, 91] {
            budget.used = used;
            assert_eq!(budget.decision(), Action::Hold);
        }
        budget.set_phase(Phase::Paused);
        assert!(budget.blocked());
        budget.extend();
        assert_eq!((budget.used, budget.hard, budget.revision), (91, 121, 3));
        assert_eq!(budget.decision(), Action::None);
    }

    #[test]
    fn deadline_grace_and_explicit_small_caps() {
        let policy = DelegationPolicy::default();
        let mut budget = policy.snapshot(None, None);
        budget.elapsed_ms = 15 * MINUTE;
        assert_eq!(budget.decision(), Action::Warn);
        budget.set_phase(Phase::Warned);
        budget.elapsed_ms = 30 * MINUTE;
        assert_eq!(budget.decision(), Action::Hold);
        budget.extend();
        assert_eq!(budget.decision(), Action::None);
        let mut short = policy.snapshot(Some(1), Some(1));
        assert_eq!(short.decision(), Action::None);
        short.used = 1;
        assert_eq!(short.decision(), Action::Hold);
    }

    #[test]
    fn local_policy_obeys_explicit_limits_and_rejects_a_corrupt_override() {
        let dir = std::env::temp_dir().join(format!("worker-policy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("policy.json");
        std::fs::write(&path, r#"{"hardToolCalls":17,"hard_minutes":19,"on_hard":"ask"}"#).unwrap();
        let policy = DelegationPolicy::read_at(&path).unwrap();
        let budget = policy.snapshot(None, None);
        assert_eq!((budget.hard, budget.minutes, budget.on_hard), (17, 19, OnHard::Ask));
        assert_eq!(policy.snapshot(Some(12), None).hard, 12);
        std::fs::write(&path, r#"{"hardToolCalls":0}"#).unwrap();
        assert!(DelegationPolicy::read_at(&path).is_err());
        std::fs::write(&path, "{").unwrap();
        assert!(DelegationPolicy::read_at(&path).is_err());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
