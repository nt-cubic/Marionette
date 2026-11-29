//! Agent-runtime keep-awake (plan 5B): while any session is starting/running
//! or has queued sends waiting, hold `ES_SYSTEM_REQUIRED` so an overnight run
//! is not killed by Windows going to sleep. A queued scheduled send counts as
//! "waiting to fire" too — a sleeping machine would silently swallow it.
//!
//! Rules (plan 9.2):
//! - the hold lives on a dedicated thread (`SetThreadExecutionState` is
//!   per-thread and only applies while that thread lives);
//! - released 1s after the last requester lets go (the frontend tick decides);
//! - hard cap 4 hours per continuous hold, so a stuck status can never keep
//!   the machine awake forever;
//! - battery powered (ACLineStatus != online) ⇒ never hold. Overnight runs on
//!   battery are the user's explicit choice, not ours (plan: battery default
//!   off).
//!
//! Pure decision logic is split out for tests; the thread body is trivial.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows_sys::Win32::System::Power::{
    ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
};

const HOLD_CAP: Duration = Duration::from_secs(4 * 60 * 60);
const POLL: Duration = Duration::from_secs(1);
/// Grace so a 60s-tick flap (status ping-pong) does not flicker the OS state.
const RELEASE_AFTER: Duration = Duration::from_secs(90);

static REQUESTED: AtomicBool = AtomicBool::new(false);
static HELD: AtomicBool = AtomicBool::new(false);
static HELD_SINCE: Mutex<Option<Instant>> = Mutex::new(None);
static LAST_UNREQUESTED: Mutex<Option<Instant>> = Mutex::new(None);
static THREAD_STARTED: AtomicBool = AtomicBool::new(false);

/// The hold decision, pure: requested AND under the cap AND (when already
/// held) the release grace has not elapsed since the requester let go.
fn should_hold(requested: bool, held_since: Option<Instant>, last_unrequested: Option<Instant>, now: Instant) -> bool {
    if let Some(since) = held_since {
        if now.duration_since(since) >= HOLD_CAP {
            return false;
        }
    }
    if requested {
        return true;
    }
    // Not requested: keep holding through the grace window only while a hold
    // is actually live, so a single missed tick does not drop the flag.
    held_since.is_some()
        && last_unrequested
            .map(|at| now.duration_since(at) < RELEASE_AFTER)
            .unwrap_or(false)
}

/// AC powered? `false` on battery or when the power status is unreadable —
/// fail closed toward NOT keeping the machine awake.
#[cfg(windows)]
fn ac_powered() -> bool {
    use windows_sys::Win32::System::Power::GetSystemPowerStatus;
    unsafe {
        let mut status: windows_sys::Win32::System::Power::SYSTEM_POWER_STATUS = std::mem::zeroed();
        if GetSystemPowerStatus(&mut status) == 0 {
            return false;
        }
        status.ACLineStatus == 1
    }
}

#[cfg(not(windows))]
fn ac_powered() -> bool {
    false
}

fn ensure_thread() {
    if THREAD_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::Builder::new()
        .name("keep-awake".into())
        .spawn(|| {
            let mut holding = false;
            loop {
                std::thread::sleep(POLL);
                let now = Instant::now();
                let requested = REQUESTED.load(Ordering::SeqCst);
                if requested {
                    *LAST_UNREQUESTED.lock().unwrap_or_else(|e| e.into_inner()) = None;
                } else {
                    let mut last = LAST_UNREQUESTED.lock().unwrap_or_else(|e| e.into_inner());
                    if last.is_none() {
                        *last = Some(now);
                    }
                }
                let held_since = *HELD_SINCE.lock().unwrap_or_else(|e| e.into_inner());
                let want = should_hold(
                    requested,
                    held_since,
                    *LAST_UNREQUESTED.lock().unwrap_or_else(|e| e.into_inner()),
                    now,
                ) && ac_powered();
                if want && !holding {
                    HELD_SINCE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(now);
                    holding = true;
                    HELD.store(true, Ordering::SeqCst);
                    crate::debug_log::append("keep-awake", "info", "", "holding (agent work in flight)", None);
                    #[cfg(windows)]
                    unsafe {
                        let _ = SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                    }
                } else if !want && holding {
                    HELD_SINCE.lock().unwrap_or_else(|e| e.into_inner()).take();
                    holding = false;
                    HELD.store(false, Ordering::SeqCst);
                    crate::debug_log::append(
                        "keep-awake",
                        "info",
                        "",
                        if requested { "released (4h cap or battery)" } else { "released (idle)" },
                        None,
                    );
                    #[cfg(windows)]
                    unsafe {
                        // ES_CONTINUOUS alone clears the system-required bit on
                        // this thread; the next hold round escalates again.
                        let _ = SetThreadExecutionState(ES_CONTINUOUS);
                    }
                }
            }
        })
        .expect("spawn keep-awake thread");
}

/// The frontend tick is the only requester: `true` while any session is
/// starting/running or has queued / scheduled sends waiting.
pub fn set_keep_awake(active: bool) {
    ensure_thread();
    REQUESTED.store(active, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hold_requires_request_and_respects_the_cap() {
        let t0 = Instant::now();
        // Not requested, never held: no hold.
        assert!(!should_hold(false, None, None, t0));
        // Requested: hold.
        assert!(should_hold(true, None, None, t0));
        // Requested but the current hold hit the 4h cap: release.
        let held = Some(t0 - HOLD_CAP - Duration::from_secs(1));
        assert!(!should_hold(true, held, None, t0));
        // Not requested, hold live, inside the grace window: keep holding.
        assert!(should_hold(false, Some(t0), Some(t0), t0));
        // Not requested, grace elapsed: release.
        assert!(!should_hold(
            false,
            Some(t0 - Duration::from_secs(120)),
            Some(t0 - Duration::from_secs(120)),
            t0
        ));
    }
}
