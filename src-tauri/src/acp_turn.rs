//! Single owner for the one session/prompt on an ACP connection.
//!
//! Cancelling closes the turn in the UI immediately. The wire still belongs
//! to that request until its own JSON-RPC response. Transitions also order
//! the unbounded channel sends, never a pipe write or a wait on the agent.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum Phase {
    #[default]
    Idle,
    Running(u64),
    Cancelling(u64),
    Closed,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) enum PromptReply {
    Turn,
    CancelAck,
    Other,
}

#[derive(Default)]
pub(super) struct PromptSlot {
    phase: Mutex<Phase>,
    primed: AtomicBool,
}

impl PromptSlot {
    fn state(&self) -> MutexGuard<'_, Phase> {
        self.phase.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn check(phase: Phase) -> Result<(), String> {
        match phase {
            Phase::Idle => Ok(()),
            Phase::Running(_) => {
                Err("A turn is already in flight on this session — interrupt it first".into())
            }
            Phase::Cancelling(_) => Err(
                "A turn is already in flight on this session (the cancelled turn is still winding down)"
                    .into(),
            ),
            Phase::Closed => Err("ACP agent stdin is closed (process gone?)".into()),
        }
    }

    pub(super) fn ready(&self) -> Result<(), String> {
        Self::check(*self.state())
    }

    pub(super) fn running(&self) -> bool {
        matches!(*self.state(), Phase::Running(_))
    }

    pub(super) fn suppress_output(&self) -> bool {
        matches!(*self.state(), Phase::Cancelling(_) | Phase::Closed)
    }

    /// A hint for preparing context outside the turn lock. The authoritative
    /// test and commit happen inside submit, even if a different sender got
    /// through an entire turn while this caller was reading attachments.
    pub(super) fn primed(&self) -> bool {
        self.primed.load(Ordering::Acquire)
    }

    pub(super) fn submit(
        &self,
        id: u64,
        regular_prompt: bool,
        enqueue: impl FnOnce(bool) -> Result<(), String>,
    ) -> Result<bool, String> {
        let mut state = self.state();
        Self::check(*state)?;
        let first = regular_prompt && !self.primed();
        enqueue(first)?;
        if first {
            self.primed.store(true, Ordering::Release);
        }
        *state = Phase::Running(id);
        Ok(first)
    }

    /// True means there is a real acknowledgement to wait for. Idle agents
    /// may still have a background continuation that needs the notification.
    pub(super) fn cancel(
        &self,
        enqueue: impl FnOnce(Option<u64>) -> Result<(), String>,
    ) -> Result<bool, String> {
        let mut state = self.state();
        match *state {
            Phase::Running(id) => {
                enqueue(Some(id))?;
                *state = Phase::Cancelling(id);
                Ok(true)
            }
            Phase::Idle => {
                enqueue(None)?;
                Ok(false)
            }
            Phase::Cancelling(_) => Ok(true),
            Phase::Closed => Ok(false),
        }
    }

    pub(super) fn finish(&self, id: u64) -> PromptReply {
        let mut state = self.state();
        let reply = match *state {
            Phase::Running(active) if active == id => PromptReply::Turn,
            Phase::Cancelling(active) if active == id => PromptReply::CancelAck,
            _ => return PromptReply::Other,
        };
        *state = Phase::Idle;
        reply
    }

    /// Close and report the one turn whose UI boundary is still owed.
    pub(super) fn close(&self) -> bool {
        matches!(std::mem::replace(&mut *self.state(), Phase::Closed), Phase::Running(_))
    }

    /// A prompt can still be preparing attachments with a cloned Arc.
    /// Retiring the slot here also prevents that send after removal.
    pub(super) fn close_if_idle(&self) -> bool {
        let mut state = self.state();
        if matches!(*state, Phase::Running(_) | Phase::Cancelling(_)) {
            return false;
        }
        *state = Phase::Closed;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_slot_cancel_holds_wire_until_matching_ack() {
        let slot = PromptSlot::default();
        slot.submit(4, true, |_| Ok(())).unwrap();
        assert_eq!(slot.finish(2), PromptReply::Other);
        assert!(slot.running());
        assert!(!slot.close_if_idle());
        assert!(slot.cancel(|id| { assert_eq!(id, Some(4)); Ok(()) }).unwrap());
        assert!(slot.cancel(|_| panic!("duplicate cancel")).unwrap());
        assert!(!slot.running());
        assert!(slot.suppress_output());
        assert!(!slot.close_if_idle());
        assert!(slot.submit(5, true, |_| panic!("second send")).unwrap_err().contains("winding down"));
        assert_eq!(slot.finish(5), PromptReply::Other);
        assert_eq!(slot.finish(4), PromptReply::CancelAck);
        assert!(!slot.suppress_output());
        slot.submit(6, true, |_| Ok(())).unwrap();
        assert_eq!(slot.finish(4), PromptReply::Other);
        assert_eq!(slot.finish(6), PromptReply::Turn);
        assert_eq!(slot.finish(6), PromptReply::Other);
        assert!(!slot.cancel(|id| { assert_eq!(id, None); Ok(()) }).unwrap());
    }

    #[test]
    fn only_an_accepted_non_command_primes_context() {
        let slot = PromptSlot::default();
        assert!(!slot.submit(1, false, |first| { assert!(!first); Ok(()) }).unwrap());
        assert!(slot.submit(2, true, |_| unreachable!()).is_err());
        assert!(!slot.primed());
        slot.finish(1);
        assert!(slot.submit(3, true, |first| {
            assert!(first);
            Err("writer closed".into())
        }).is_err());
        assert!(!slot.primed());
        assert!(slot.submit(4, true, |first| { assert!(first); Ok(()) }).unwrap());
        assert!(slot.primed());
        slot.finish(4);
        assert!(!slot.submit(5, true, |first| { assert!(!first); Ok(()) }).unwrap());
    }

    #[test]
    fn prompt_slot_close_is_single_shot_and_prevents_stale_sends() {
        let slot = PromptSlot::default();
        assert!(slot.submit(1, true, |_| Err("disconnected".into())).is_err());
        assert!(slot.ready().is_ok());
        slot.submit(2, true, |_| Ok(())).unwrap();
        assert!(slot.close());
        assert!(!slot.close());
        assert_eq!(slot.finish(2), PromptReply::Other);
        assert!(slot.submit(3, true, |_| unreachable!()).is_err());

        let idle = PromptSlot::default();
        assert!(idle.close_if_idle());
        assert!(idle.submit(1, true, |_| unreachable!()).is_err());
    }

    #[test]
    fn prompt_slot_racing_cancel_and_return_have_one_owner() {
        use std::sync::{Arc, Barrier};
        for _ in 0..24 {
            let slot = Arc::new(PromptSlot::default());
            slot.submit(8, true, |_| Ok(())).unwrap();
            let start = Arc::new(Barrier::new(2));
            let worker = {
                let slot = slot.clone();
                let start = start.clone();
                std::thread::spawn(move || {
                    start.wait();
                    slot.finish(8)
                })
            };
            start.wait();
            let cancelled = slot.cancel(|_| Ok(())).unwrap();
            let response = worker.join().unwrap();
            assert_eq!(response, if cancelled { PromptReply::CancelAck } else { PromptReply::Turn });
            assert!(slot.ready().is_ok());
        }
    }
}
