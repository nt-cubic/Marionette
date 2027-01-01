//! A meter belongs to the existing tee registration. Counting happens before
//! try_send; backpressure on the journal must never buy a worker more steps.
//! No I/O, task-store locks, or extra threads on the observation path.
use super::budget::TaskBudget;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

pub(super) struct Meter {
    owner: std::thread::Thread,
    count: AtomicU32,
    warn: AtomicU32,
    hold: AtomicU32,
    last_event_ms: AtomicU64,
    tick: Mutex<(Instant, u64, bool)>,
    ids: Mutex<HashSet<String>>,
    handoff: Mutex<Option<String>>,
}

impl Meter {
    pub fn new(budget: &TaskBudget) -> Self {
        Self {
            owner: std::thread::current(),
            count: AtomicU32::new(budget.used),
            warn: AtomicU32::new(budget.soft),
            hold: AtomicU32::new(budget.hard),
            last_event_ms: AtomicU64::new(0),
            tick: Mutex::new((Instant::now(), budget.elapsed_ms, false)),
            ids: Mutex::new(HashSet::new()),
            handoff: Mutex::new(None),
        }
    }

    pub fn observe(&self, method: Option<&str>, data: &Value) {
        self.last_event_ms.store(super::types::now_ms(), Ordering::Relaxed);
        if method == Some("turn/start") {
            self.ids.lock().unwrap_or_else(|e| e.into_inner()).clear();
            return;
        }
        if method != Some("session/update") { return; }
        let Some(update) = data.pointer("/params/update") else { return };
        let kind = update.get("sessionUpdate").and_then(Value::as_str);
        if kind == Some("agent_message_chunk") {
            if let Some(chunk) = update.pointer("/content/text").and_then(Value::as_str) {
                if let Some(text) = self.handoff.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                    if text.len() < 6000 {
                        text.extend(chunk.chars().take(1500));
                    }
                }
            }
        }
        if kind != Some("tool_call") { return; }
        if let Some(id) = update.get("toolCallId").and_then(Value::as_str)
            .filter(|id| !id.is_empty() && id.len() <= 512)
        {
            let mut seen = self.ids.lock().unwrap_or_else(|e| e.into_inner());
            if seen.len() < 1024 && !seen.insert(id.to_owned()) { return; }
        }
        let count = self.count.fetch_add(1, Ordering::Relaxed).saturating_add(1);
        if count == self.warn.load(Ordering::Relaxed) || count == self.hold.load(Ordering::Relaxed) {
            self.owner.unpark();
        }
    }

    /// Monotonic active time, excluding approval waits and paused tasks.
    pub fn snapshot(&self, budget: &mut TaskBudget, running: Option<bool>) -> u64 {
        let mut tick = self.tick.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if tick.2 {
            tick.1 = tick.1.saturating_add(now.duration_since(tick.0).as_millis() as u64);
        }
        tick.0 = now;
        if let Some(active) = running {
            tick.2 = active;
            self.warn.store(budget.soft, Ordering::Relaxed);
            self.hold.store(budget.hard, Ordering::Relaxed);
        }
        budget.elapsed_ms = tick.1;
        budget.used = self.count.load(Ordering::Relaxed);
        self.last_event_ms.load(Ordering::Relaxed)
    }

    pub fn start_summary(&self) {
        *self.handoff.lock().unwrap_or_else(|e| e.into_inner()) = Some(String::new());
    }

    pub fn finish_summary(&self) -> Option<String> {
        self.handoff.lock().unwrap_or_else(|e| e.into_inner()).take()
            .map(|text| text.trim().lines().take(20).collect::<Vec<_>>().join("\n"))
            .filter(|text| !text.is_empty())
    }

    pub fn calls(&self) -> u32 { self.count.load(Ordering::Relaxed) }

    pub fn wake(&self) {
        self.owner.unpark();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chief::budget::{Action, DelegationPolicy};
    use serde_json::json;

    #[test]
    fn counts_started_tools_once_even_when_updates_flood_the_queue() {
        let mut budget = DelegationPolicy::default().snapshot(None, None);
        let meter = Meter::new(&budget);
        for n in 1..=91 {
            for kind in ["tool_call", "tool_call_update", "tool_call"] {
                meter.observe(Some("session/update"), &json!({
                    "params":{"update":{"sessionUpdate":kind, "toolCallId":n.to_string()}}
                }));
            }
            meter.snapshot(&mut budget, Some(true));
            assert_eq!(budget.used, n);
            if n == 60 {
                assert_eq!(budget.decision(), Action::Warn);
            }
        }
        assert_eq!(budget.decision(), Action::Hold);
        meter.observe(Some("turn/start"), &Value::Null);
        meter.observe(Some("session/update"), &json!({
            "params":{"update":{"sessionUpdate":"tool_call", "toolCallId":"1"}}
        }));
        assert!(meter.snapshot(&mut budget, Some(false)) > 0);
        assert_eq!(budget.used, 92);
    }
}
