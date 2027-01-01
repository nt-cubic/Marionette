//! Agent-runtime keep-awake (plan 5B): while any session is starting/running
//! or has queued sends waiting, hold `ES_SYSTEM_REQUIRED` so an overnight run
//! is not killed by Windows going to sleep. A queued scheduled send counts as
//! "waiting to fire" too — a sleeping machine would silently swallow it.
//!
//! Rules (plan 9.2):
//! - the hold lives on a dedicated thread (`SetThreadExecutionState` is
//!   per-thread and only applies while that thread lives);
//! - released after a 90s idle grace (the frontend tick decides);
//! - hard cap 4 hours per continuous hold, so a stuck status can never keep
//!   the machine awake forever;
//! - battery powered (ACLineStatus != online) ⇒ never hold. Overnight runs on
//!   battery are the user's explicit choice, not ours (plan: battery default
//!   off).
//!
//! Pure decision logic is split out for tests; the thread body is trivial.

use serde::Serialize;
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

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepAwakeStatus {
    pub requested: bool,
    pub state: &'static str,
}

static STATUS: Mutex<&str> = Mutex::new("idle");

pub fn status() -> KeepAwakeStatus {
    KeepAwakeStatus {
        requested: REQUESTED.load(Ordering::SeqCst),
        state: *STATUS.lock().unwrap_or_else(|e| e.into_inner()),
    }
}

fn set_status(value: &'static str) {
    *STATUS.lock().unwrap_or_else(|e| e.into_inner()) = value;
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PowerSource { Ac, Battery, Unknown, Unsupported }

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

fn update_latches(
    mut capped: bool,
    mut acquire_failed: bool,
    requested: bool,
    held_since: Option<Instant>,
    last_unrequested: Option<Instant>,
    now: Instant,
) -> (bool, bool) {
    if held_since.is_some_and(|since| now.duration_since(since) >= HOLD_CAP) {
        capped = true;
    }
    if !requested && last_unrequested.is_some_and(|at| now.duration_since(at) >= RELEASE_AFTER) {
        capped = false;
        acquire_failed = false;
    }
    (capped, acquire_failed)
}

/// A refused release leaves the system state unknown. At the next retry
/// confirm the currently requested state, including when AC power has since
/// returned. Never renew a hold just for the idle grace period.
fn confirm_hold(
    want: bool,
    requested: bool,
    last_attempt: Option<Instant>,
    now: Instant,
) -> Option<bool> {
    if last_attempt.is_some_and(|at| now.duration_since(at) < Duration::from_secs(60)) {
        return None;
    }
    if !want {
        Some(false)
    } else if requested && last_attempt.is_some() {
        Some(true)
    } else {
        None
    }
}

#[cfg(windows)]
fn power_source() -> PowerSource {
    use windows_sys::Win32::System::Power::GetSystemPowerStatus;
    unsafe {
        let mut status: windows_sys::Win32::System::Power::SYSTEM_POWER_STATUS = std::mem::zeroed();
        if GetSystemPowerStatus(&mut status) == 0 {
            return PowerSource::Unknown;
        }
        match status.ACLineStatus {
            1 => PowerSource::Ac,
            0 => PowerSource::Battery,
            _ => PowerSource::Unknown,
        }
    }
}

#[cfg(not(windows))]
fn power_source() -> PowerSource { PowerSource::Unsupported }

#[cfg(windows)]
fn set_system_hold(hold: bool) -> bool {
    unsafe { SetThreadExecutionState(if hold { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS }) != 0 }
}

#[cfg(not(windows))]
fn set_system_hold(_hold: bool) -> bool { false }

fn ensure_thread() {
    if THREAD_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::Builder::new()
        .name("keep-awake".into())
        .spawn(|| {
            let mut holding = false;
            let mut capped = false;
            let mut acquire_failed = false;
            let mut last_release_attempt: Option<Instant> = None;
            loop {
                std::thread::sleep(POLL);
                let now = Instant::now();
                let requested = REQUESTED.load(Ordering::SeqCst);
                let last_unrequested = {
                    let mut last = LAST_UNREQUESTED.lock().unwrap_or_else(|e| e.into_inner());
                    if requested { *last = None; }
                    else if last.is_none() { *last = Some(now); }
                    *last
                };
                let held_since = *HELD_SINCE.lock().unwrap_or_else(|e| e.into_inner());
                // A short status flap cannot silently start another four-hour period.
                (capped, acquire_failed) = update_latches(
                    capped, acquire_failed, requested, held_since, last_unrequested, now,
                );
                let power = power_source();
                let want = !capped && !acquire_failed && power == PowerSource::Ac
                    && should_hold(requested, held_since, last_unrequested, now);
                if want && !holding {
                    if set_system_hold(true) {
                        *HELD_SINCE.lock().unwrap_or_else(|e| e.into_inner()) = Some(now);
                        holding = true;
                        HELD.store(true, Ordering::SeqCst);
                        crate::debug_log::append("keep-awake", "info", "", "system accepted hold", None);
                    } else {
                        acquire_failed = true;
                        crate::debug_log::append("keep-awake", "warn", "", "system rejected hold", None);
                    }
                } else if holding {
                    if let Some(target) = confirm_hold(want, requested, last_release_attempt, now) {
                        if set_system_hold(target) {
                            last_release_attempt = None;
                            // A re-confirmation must not reset the four-hour limit.
                            if !target {
                                HELD_SINCE.lock().unwrap_or_else(|e| e.into_inner()).take();
                                holding = false;
                                HELD.store(false, Ordering::SeqCst);
                            }
                        } else {
                            last_release_attempt = Some(now);
                            crate::debug_log::append("keep-awake", "warn", "", "system did not confirm power state", None);
                        }
                    }
                }
                let state = if holding && (!want || last_release_attempt.is_some()) { "releaseUnconfirmed" }
                    else if capped { "timeLimit" }
                    else if !requested && !holding { "idle" }
                    else if power == PowerSource::Battery { "battery" }
                    else if power == PowerSource::Unknown { "powerUnknown" }
                    else if power == PowerSource::Unsupported { "unsupported" }
                    else if acquire_failed { "systemError" }
                    else if holding && requested { "active" }
                    else if holding { "grace" }
                    else { "pending" };
                set_status(state);
            }
        })
        .expect("spawn keep-awake thread");
}

/// The frontend tick is the only requester: `true` while any session is
/// starting/running or has queued / scheduled sends waiting.
pub fn set_keep_awake(active: bool) {
    ensure_thread();
    REQUESTED.store(active, Ordering::SeqCst);
    if active && !HELD.load(Ordering::SeqCst) {
        let current = status().state;
        if current == "idle" { set_status("pending"); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refused_release_tracks_the_latest_request_without_extending_grace() {
        let now = Instant::now();
        let retry = now + Duration::from_secs(60);
        assert_eq!(confirm_hold(true, true, None, now), None);
        assert_eq!(confirm_hold(false, true, None, now), Some(false));
        assert_eq!(confirm_hold(true, true, Some(now), retry - POLL), None);
        assert_eq!(confirm_hold(true, true, Some(now), retry), Some(true));
        assert_eq!(confirm_hold(true, false, Some(now), retry), None);
        assert_eq!(confirm_hold(false, true, Some(now), retry), Some(false));
        assert_eq!(confirm_hold(false, false, Some(now), retry), Some(false));
    }

    #[test]
    fn cap_stays_latched_until_a_full_idle_grace() {
        let now = Instant::now();
        let (cap, failed) = update_latches(false, false, true, Some(now - HOLD_CAP), None, now);
        assert!(cap);
        let (cap, _) = update_latches(cap, failed, true, None, None, now + POLL);
        assert!(cap, "releasing the OS hold must not reset the cap");
        let (cap, _) = update_latches(cap, false, false, None, Some(now), now + POLL);
        assert!(cap, "a short request flap must not reset the cap");
        let (cap, _) = update_latches(cap, false, false, None, Some(now), now + RELEASE_AFTER);
        assert!(!cap);
    }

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
