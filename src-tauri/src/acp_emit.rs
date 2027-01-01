use super::*;

// ── UI event dispatch ──────────────────────────────────────────────────────
//
// Dispatch runs on its own thread, and that is load-bearing rather than tidy.
//
// The stdout reader used to log to disk and `app.emit` inline for every line it
// read. At streaming rates (measured: ~93 events/s, one per token) it spent
// most of its time not reading, the agent's stdout pipe filled up, and the
// agent's writer blocked on a full pipe — while its own internals carried on,
// so it looked "hung" from the UI and healthy from its own logs. That is a
// backpressure deadlock: the agent's flow control was coupled to how fast React
// could render. The reader must never do anything slower than a queue push.

pub(crate) struct UiEvent {
    pub(crate) kind: String,
    pub(crate) method: Option<String>,
    pub(crate) data: Value,
}

/// Per-session dispatch queues, so `emit_event` keeps its existing signature at
/// the ~10 call sites that only hold an `AppHandle`.
static EMITTERS: OnceLock<Mutex<HashMap<String, Sender<UiEvent>>>> = OnceLock::new();

fn emitters() -> &'static Mutex<HashMap<String, Sender<UiEvent>>> {
    EMITTERS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn register_emitter(session_id: &str, app: &AppHandle) {
    let tx = spawn_event_emitter(app.clone(), session_id.to_string());
    if let Ok(mut map) = emitters().lock() {
        // Replacing a previous session's sender drops it, which drains and ends
        // that emitter thread once its backlog is flushed.
        map.insert(session_id.to_string(), tx);
    }
}

pub(crate) fn unregister_emitter(session_id: &str) {
    if let Ok(mut map) = emitters().lock() {
        map.remove(session_id);
    }
    if let Ok(mut interests) = stream_interests().lock() {
        interests.remove(session_id);
    }
    // stop() also runs before a cold start or an Agent restart. The detached
    // window still owns this conversation until it releases it or is destroyed.
    crate::tools_mcp::revoke_session_tokens(session_id);
    crate::acp_journal::unregister(session_id);
}

// ── Stream interest (chunk deferral) ──────────────────────────────────────
//
// 2026-10-18 复发假死的补刀:分屏把多个会话的流全部送进主窗口同一个
// WebView,一个 60–80 事件/秒的长回合就能打满渲染线程,连右上角自绘窗口
// 按钮都点不动。UI 按可见性上报每个会话的兴趣等级,Rust 侧对低兴趣会话
// 的文本块延迟合并派发(内容不丢,只降速率):后台标签 1s 一次、可见非
// 聚焦 250ms 一次、聚焦即时。派发持续落后时(背压)对全部会话升格降频。
static STREAM_INTEREST: OnceLock<Mutex<HashMap<String, Arc<AtomicU8>>>> = OnceLock::new();

fn stream_interests() -> &'static Mutex<HashMap<String, Arc<AtomicU8>>> {
    STREAM_INTEREST.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 0 = hidden, 1 = visible but unfocused, 2 = focused. Unknown sessions
/// default to 2 so a UI that never reports keeps today's behaviour.
pub(crate) fn stream_interest_of(session_id: &str) -> Arc<AtomicU8> {
    let mut map = stream_interests()
        .lock()
        .expect("stream_interests poisoned");
    map.entry(session_id.to_string())
        .or_insert_with(|| Arc::new(AtomicU8::new(2)))
        .clone()
}

/// UI-reported interest levels; values above 2 are clamped to 2.
pub fn set_stream_interests(levels: &HashMap<String, u8>) {
    let Ok(mut map) = stream_interests().lock() else {
        return;
    };
    for (sid, level) in levels {
        if sid.is_empty() {
            continue;
        }
        let level = (*level).min(2);
        match map.get_mut(sid) {
            Some(slot) => slot.store(level, Ordering::Relaxed),
            None => {
                map.insert(sid.clone(), Arc::new(AtomicU8::new(level)));
            }
        }
    }
}

/// Deferral window for text chunks, by interest level + degradation state.
pub(crate) fn chunk_defer_ms_for(level: u8, degraded: bool) -> u64 {
    let base = match level {
        0 => CHUNK_DEFER_HIDDEN_MS,
        1 => CHUNK_DEFER_VISIBLE_MS,
        _ => 0,
    };
    if degraded {
        base.max(CHUNK_DEFER_DEGRADED_MS)
    } else {
        base
    }
}

// ── Which window owns a session's ACP stream ───────────────────────────────
//
// `app.emit` used to fan every token out to every WebView (main + each
// detached SPA). N windows × M concurrent streams froze the UI. Route to the
// visible detached shell for that dialog, otherwise `main`. Child @-delegate
// sessions follow their parent window.

static DETACHED_VISIBLE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static PARENT_OF: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn detached_visible() -> &'static Mutex<HashSet<String>> {
    DETACHED_VISIBLE.get_or_init(|| Mutex::new(HashSet::new()))
}

fn parent_of() -> &'static Mutex<HashMap<String, String>> {
    PARENT_OF.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn set_detached_visible(session_id: &str, visible: bool) {
    {
        let Ok(mut set) = detached_visible().lock() else {
            return;
        };
        if visible {
            set.insert(session_id.to_string());
        } else {
            set.remove(session_id);
        }
    }
    if !visible {
        // A hidden detached webview cannot re-report, so drop it to hidden
        // interest here; the main window's next report re-establishes levels.
        set_stream_interests(&[(session_id.to_string(), 0u8)].into_iter().collect());
    }
}

pub fn register_parent_session(child_id: &str, parent_id: &str) {
    if child_id.is_empty() || parent_id.is_empty() {
        return;
    }
    if let Ok(mut map) = parent_of().lock() {
        map.insert(child_id.to_string(), parent_id.to_string());
    }
}

pub fn unregister_parent_session(child_id: &str) {
    if let Ok(mut map) = parent_of().lock() {
        map.remove(child_id);
    }
}

pub fn session_id_from_detached_label(label: &str) -> Option<&str> {
    label.strip_prefix("detached-").filter(|id| !id.is_empty())
}

fn ui_root_session_id(session_id: &str) -> String {
    if let Ok(map) = parent_of().lock() {
        if let Some(parent) = map.get(session_id) {
            return parent.clone();
        }
    }
    session_id.to_string()
}

pub(crate) fn acp_ui_target(session_id: &str) -> String {
    let root = ui_root_session_id(session_id);
    let owned = detached_visible()
        .lock()
        .ok()
        .map(|set| set.contains(&root))
        .unwrap_or(false);
    if owned {
        format!("detached-{root}")
    } else {
        "main".to_string()
    }
}

pub(crate) fn emit_acp_event(app: &AppHandle, mut payload: AcpEvent) {
    // Stamp the per-session delivery counter and file the event for replay
    // BEFORE the emit: an emit that stalls (frozen main thread) or lands while
    // the page is reloading / its renderer is being replaced is lost to the UI,
    // and 2026-11-18 that swallowed a whole finished reply — the UI never saw
    // it and the transcript never got it. The ring is the UI's crash cart via
    // `acp_replay_events`. (A *suspended* webview is not one of those cases:
    // WebView2 queues what it is handed and delivers it on resume — measured
    // 2026-12-06, `verify-durability-e2e.mjs` S1/S4.)
    payload.seq = bump_session_seq(&payload.session_id);
    file_for_replay(&payload);
    // Write-ahead copy for a UI that is not there to listen (reloading,
    // renderer killed, frozen for longer than the ring holds). Never blocks
    // and never fails the emit.
    crate::acp_journal::record(
        &payload.session_id,
        payload.seq,
        &payload.kind,
        payload.method.as_deref(),
        &payload.data,
    );
    deliver_acp_event(app, payload);
}

// The pre-spawn progress hint is live-only. It predates journal registration,
// has no transcript effects and can contain launch arguments. Giving it a
// delivery number would leave a permanent hole before the first journal row.
pub(super) fn deliver_acp_event(app: &AppHandle, payload: AcpEvent) {
    let target = acp_ui_target(&payload.session_id);
    let delegate_child = parent_of()
        .lock()
        .map(|parents| parents.contains_key(&payload.session_id))
        .unwrap_or(false);
    crate::desktop_notify::observe_acp_event(
        app,
        &payload.session_id,
        &target,
        &payload.kind,
        payload.method.as_deref(),
        &payload.data,
        delegate_child,
    );
    if app.emit_to(&target, ACP_EVENT, &payload).is_err() && target != "main" {
        let _ = app.emit_to("main", ACP_EVENT, &payload);
    }
}

// ── Delivery replay (drop recovery) ────────────────────────────────────────
//
// Per-session seq + a bounded per-session ring of what was emitted. A window
// that sees seq jump (dropped delivery) asks for the gap; events routed to a
// different window (detached) are filtered out so ownership is never
// double-delivered. Per-session rings, not one global queue: a streaming turn
// emits thousands of chunks and a global ring would age out in seconds —
// exactly the window a frozen main thread needs refilled.

/// Events kept per session in memory. Chunk payloads are small; ~2048 covers
/// the tail of a long turn. It is the first place a catch-up reads and the only
/// one that costs no IO; when it no longer reaches back to the caller's cursor,
/// `replay_events` reads the on-disk journal (`acp_journal`) for the older part.
pub(crate) const REPLAY_RING_CAP_PER_SESSION: usize = 2048;
/// Per-session and global byte caps for in-memory replay rings; older events
/// still live on disk in `acp_journal`, so capping RAM never loses durability.
const REPLAY_RING_MAX_BYTES_PER_SESSION: usize = 2 * 1024 * 1024;
const REPLAY_RING_MAX_TOTAL_BYTES: usize = 16 * 1024 * 1024;
/// Sessions whose rings are kept at once. Least-recently-touched session is
/// evicted wholesale past this.
const REPLAY_RING_MAX_SESSIONS: usize = 48;

struct ReplayRing {
    events: VecDeque<(AcpEvent, usize)>,
    bytes: usize,
    last_used: u64,
}

#[derive(Default)]
struct ReplayRingsState {
    map: HashMap<String, ReplayRing>,
    total_bytes: usize,
    tick: u64,
}

static REPLAY_RINGS: OnceLock<Mutex<ReplayRingsState>> = OnceLock::new();
static SESSION_SEQS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();

fn estimate_value_bytes(v: &Value) -> usize {
    match v {
        Value::Null | Value::Bool(_) => 8,
        Value::Number(_) => 16,
        Value::String(s) => s.len() + 24,
        Value::Array(arr) => 24 + arr.iter().map(estimate_value_bytes).sum::<usize>(),
        Value::Object(obj) => {
            32 + obj
                .iter()
                .map(|(k, val)| k.len() + 24 + estimate_value_bytes(val))
                .sum::<usize>()
        }
    }
}

fn estimate_acp_event_bytes(ev: &AcpEvent) -> usize {
    128 + ev.session_id.len()
        + ev.kind.len()
        + ev.method.as_ref().map_or(0, String::len)
        + estimate_value_bytes(&ev.data)
}

/// Identifies this app run in delivery cursors. `seq` restarts at 1 in every
/// run, so a cursor left behind by a previous run must never be read as if it
/// belonged to this one: every event of the new run would look like a
/// duplicate. Written next to each transcript's delivery cursor
/// (`storage::TranscriptCursor`) and checked when it is read back.
pub fn run_id() -> &'static str {
    static RUN_ID: OnceLock<String> = OnceLock::new();
    RUN_ID.get_or_init(|| {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        format!("{nanos:x}-{:x}", std::process::id())
    })
}

fn replay_rings() -> &'static Mutex<ReplayRingsState> {
    REPLAY_RINGS.get_or_init(|| Mutex::new(ReplayRingsState::default()))
}

fn session_seqs() -> &'static Mutex<HashMap<String, u64>> {
    SESSION_SEQS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn bump_session_seq(session_id: &str) -> u64 {
    session_seqs()
        .lock()
        .map(|mut seqs| {
            let next = seqs.get(session_id).copied().unwrap_or(0) + 1;
            seqs.insert(session_id.to_string(), next);
            next
        })
        .unwrap_or(1)
}

pub(crate) fn file_for_replay(payload: &AcpEvent) {
    let ev_bytes = estimate_acp_event_bytes(payload);
    if let Ok(mut state) = replay_rings().lock() {
        state.tick += 1;
        let tick = state.tick;
        let mut removed_bytes = 0usize;
        {
            let ring = state
                .map
                .entry(payload.session_id.clone())
                .or_insert_with(|| ReplayRing {
                    events: VecDeque::new(),
                    bytes: 0,
                    last_used: tick,
                });
            ring.last_used = tick;
            ring.events.push_back((payload.clone(), ev_bytes));
            ring.bytes = ring.bytes.saturating_add(ev_bytes);
            while ring.events.len() > REPLAY_RING_CAP_PER_SESSION
                || (ring.bytes > REPLAY_RING_MAX_BYTES_PER_SESSION && ring.events.len() > 1)
            {
                if let Some((_, dropped)) = ring.events.pop_front() {
                    ring.bytes = ring.bytes.saturating_sub(dropped);
                    removed_bytes = removed_bytes.saturating_add(dropped);
                } else {
                    break;
                }
            }
        }
        state.total_bytes = state
            .total_bytes
            .saturating_add(ev_bytes)
            .saturating_sub(removed_bytes);
        while state.map.len() > REPLAY_RING_MAX_SESSIONS
            || (state.total_bytes > REPLAY_RING_MAX_TOTAL_BYTES && state.map.len() > 1)
        {
            let oldest_key = state
                .map
                .iter()
                .filter(|(k, _)| k.as_str() != payload.session_id.as_str())
                .min_by_key(|(_, r)| r.last_used)
                .map(|(k, _)| k.clone());
            let Some(key) = oldest_key else {
                break;
            };
            if let Some(removed) = state.map.remove(&key) {
                state.total_bytes = state.total_bytes.saturating_sub(removed.bytes);
            }
        }
    }
}

/// `(events past the cursor, ring length, oldest seq the ring still holds,
/// whether the asking window is the one this session is routed to)`. The ring
/// is read only when its events would be routed to the asking window *now*:
/// ownership can move (tear-off, merge-back) after the events landed.
fn ring_events(
    session_id: &str,
    since_seq: u64,
    target: &str,
    limit: usize,
) -> (Vec<AcpEvent>, usize, Option<u64>, bool) {
    let Some(state) = replay_rings().lock().ok() else {
        return (Vec::new(), 0, None, true);
    };
    if acp_ui_target(session_id) != target {
        // Routed to the other window; none of it is this caller's to apply —
        // not from the ring, and not from the journal either.
        return (Vec::new(), 0, None, false);
    }
    let Some(ring) = state.map.get(session_id) else {
        return (Vec::new(), 0, None, true);
    };
    let oldest = ring.events.front().map(|(event, _)| event.seq);
    let events = ring
        .events
        .iter()
        .filter(|(event, _)| event.seq > since_seq)
        .take(limit)
        .map(|(event, _)| event.clone())
        .collect();
    (events, ring.events.len(), oldest, true)
}

/// Events for one session with `seq > since_seq`, oldest first, at most
/// `limit`, for the window that would receive this session's events live
/// (`target`: "main" or "detached-<id>"). Never includes `since_seq` itself.
///
/// Two sources, in seq order: the on-disk journal for the stretch the ring no
/// longer holds, then the ring. When the ring's oldest row is at or before the
/// cursor the ring is the whole answer and nothing touches the disk; the
/// journal is read only when the cursor fell behind it — a page that was
/// reloading, killed or frozen for longer than the ring's 2048 events — or
/// when the ring has nothing for the session at all. (A suspended webview is
/// not that case: it queues what it is handed and takes it on resume.)
/// A writer may still have the earlier rows. Never report a permanent gap
/// or advance the caller past these rows while they are queued.
pub fn replay_events(
    session_id: &str,
    since_seq: u64,
    target: &str,
    limit: usize,
) -> Result<Vec<AcpEvent>, &'static str> {
    let (mut events, ring_len, oldest, routed_here) =
        ring_events(session_id, since_seq, target, limit);
    if !routed_here {
        return Ok(Vec::new());
    }
    let limit = limit.max(1);
    let ring_reaches_back = oldest.map_or(true, |oldest| oldest <= since_seq.saturating_add(1));
    let journal_ahead = oldest.is_none()
        && crate::acp_journal::highest_seq(session_id).is_some_and(|last| last > since_seq);
    let mut from_journal = 0usize;
    let read_journal = !ring_reaches_back || journal_ahead;
    let pending = read_journal && crate::acp_journal::pending(session_id);
    if read_journal {
        // The ring supplies everything from its oldest row on; the journal is
        // only asked for what lies between the cursor and that row.
        let want = oldest
            .map_or(limit as u64, |oldest| {
                oldest.saturating_sub(since_seq.saturating_add(1))
            })
            .min(limit as u64) as usize;
        let mut head: Vec<AcpEvent> = crate::acp_journal::replay(session_id, since_seq, want)
            .map_err(|e| {
                crate::debug_log::append(
                    "acp", "info", session_id,
                    &format!("journal pending, read unavailable: kind={:?}", e.kind()), None,
                );
                "ACP_JOURNAL_PENDING"
            })?
            .into_iter()
            .map(|row| AcpEvent {
                session_id: session_id.to_string(),
                kind: row.kind,
                method: row.method,
                data: row.data,
                seq: row.seq,
            })
            .collect();
        from_journal = head.len();
        head.extend(events);
        events = head;
    }
    events.sort_by_key(|event| event.seq);
    events.dedup_by_key(|event| event.seq);
    events.truncate(limit);

    // Count holes up to the last returned seq, even on a full page.
    // No inference about the (possibly paginated) tail beyond that row.
    let last = events.last().map_or(since_seq, |event| event.seq);
    let gap = last.saturating_sub(since_seq).saturating_sub(events.len() as u64);
    let partial_tail = journal_ahead && events.len() < limit
        && crate::acp_journal::highest_seq(session_id).is_some_and(|seq| seq > last);
    if pending && (gap > 0 || partial_tail) {
        crate::debug_log::append("acp", "info", session_id, "journal pending, retry replay", None);
        return Err("ACP_JOURNAL_PENDING");
    }

    if !events.is_empty() {
        crate::debug_log::append(
            "acp",
            if gap > 0 { "warn" } else { "info" },
            session_id,
            &format!(
                "replay since={since_seq} returned={} journal={from_journal} ring={ring_len} oldest={:?} gap={gap} journalDropped={}",
                events.len(),
                oldest.unwrap_or(0),
                crate::acp_journal::dropped(session_id)
            ),
            None,
        );
    }
    Ok(events)
}

pub(crate) fn queue_event(session_id: &str, event: UiEvent) -> Result<(), UiEvent> {
    let Ok(map) = emitters().lock() else {
        return Err(event);
    };
    let Some(tx) = map.get(session_id) else {
        return Err(event);
    };
    let result = tx.send(event).map_err(|err| err.0);
    if result.is_ok() {
        QUEUE_DEPTH.fetch_add(1, Ordering::Relaxed);
    }
    result
}

/// Hand an event to the session's dispatch thread. Never blocks.
pub(crate) fn emit_event(app: &AppHandle, session_id: &str, kind: &str, method: Option<&str>, data: Value) {
    let event = UiEvent {
        kind: kind.to_string(),
        method: method.map(str::to_string),
        data,
    };
    // Before the session registers (or after it is gone) there is no queue to
    // use — those are rare and low-volume, so going direct is fine.
    if let Err(event) = queue_event(session_id, event) {
        emit_now(app, session_id, event);
    }
}

/// crate 内旁路出口（telegram 远程解答后的 UI 卡片清理事件）。
/// 走与 UI 完全相同的投递路径（会话队列 → 直发兜底）。
pub(crate) fn emit_ui_event(
    app: &AppHandle,
    session_id: &str,
    kind: &str,
    method: Option<&str>,
    data: Value,
) {
    emit_event(app, session_id, kind, method, data)
}

/// Pull ACP `stopReason` from a `session/prompt` result object.
pub(crate) fn extract_stop_reason(result: Option<&Value>) -> Option<&'static str> {
    let obj = result?;
    let raw = obj
        .get("stopReason")
        .or_else(|| obj.get("stop_reason"))
        .and_then(Value::as_str)?;
    Some(match raw {
        "end_turn" | "endTurn" => "end_turn",
        "cancelled" | "canceled" => "cancelled",
        "refusal" => "refusal",
        "max_tokens" | "maxTokens" => "max_tokens",
        "max_turn_requests" | "maxTurnRequests" => "max_turn_requests",
        "error" => "error",
        _ => "end_turn",
    })
}

/// Dedicated turn-end event. Frontend must only leave `running` on this
/// (or process death) — never on generic `rpc/response`.
pub(crate) fn emit_turn_complete(
    app: &AppHandle,
    session_id: &str,
    kind: &str,
    stop_reason: &str,
    data: Value,
) {
    let payload = match data {
        Value::Object(mut map) => {
            map.insert("stopReason".into(), json!(stop_reason));
            Value::Object(map)
        }
        other => json!({
            "stopReason": stop_reason,
            "data": other,
        }),
    };
    crate::debug_log::append(
        "acp",
        "info",
        session_id,
        "turn/complete",
        Some(&format!("kind={kind} stopReason={stop_reason}")),
    );
    emit_event(app, session_id, kind, Some("turn/complete"), payload);
}

/// Queue `turn/complete` when the caller has no `AppHandle` (cancel/stop).
/// Relies on the session still having a registered emitter.
pub(crate) fn emit_turn_complete_for_session(session_id: &str, kind: &str, stop_reason: &str, data: Value) {
    let payload = match data {
        Value::Object(mut map) => {
            map.insert("stopReason".into(), json!(stop_reason));
            Value::Object(map)
        }
        other => json!({
            "stopReason": stop_reason,
            "data": other,
        }),
    };
    crate::debug_log::append(
        "acp",
        "info",
        session_id,
        "turn/complete",
        Some(&format!("kind={kind} stopReason={stop_reason} (no-app)")),
    );
    let event = UiEvent {
        kind: kind.to_string(),
        method: Some("turn/complete".to_string()),
        data: payload,
    };
    // Session gone → drop; stop() already tears the process down.
    let _ = queue_event(session_id, event);
}

// ── Pipeline liveness ──────────────────────────────────────────────────────
//
// Three things in a row can each stop delivering without any error surfacing:
// the stdout reader, the dispatch queue, and the `app.emit` call itself. Timing
// a call *after* it returns cannot catch a call that never returns, which is
// the failure being hunted — so progress is recorded before each step, and a
// watchdog reports what is outstanding.

pub(crate) static READER_LINES: AtomicU64 = AtomicU64::new(0);
static EMITS_DONE: AtomicU64 = AtomicU64::new(0);
static QUEUE_DEPTH: AtomicU64 = AtomicU64::new(0);
static EMIT_INFLIGHT: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();

fn emit_inflight() -> &'static Mutex<Option<(String, Instant)>> {
    EMIT_INFLIGHT.get_or_init(|| Mutex::new(None))
}

pub fn pipeline_summary() -> String {
    let inflight = match emit_inflight().lock() {
        Ok(slot) => match slot.as_ref() {
            Some((label, since)) => format!("{label} for {}ms", since.elapsed().as_millis()),
            None => "idle".to_string(),
        },
        Err(_) => "<poisoned>".to_string(),
    };
    format!(
        "readerLines={} emitsDone={} queueDepth={} emitting={}",
        READER_LINES.load(Ordering::Relaxed),
        EMITS_DONE.load(Ordering::Relaxed),
        QUEUE_DEPTH.load(Ordering::Relaxed),
        inflight
    )
}

/// Reports an `app.emit` that has not returned, or a queue nobody is draining.
///
/// Also emits a periodic heartbeat while a session is live. Without it the
/// counters are only ever printed when something looks stuck — which is useless
/// for the opposite failure, where every component is healthy and idle and the
/// bytes simply never arrive. The heartbeat makes "readerLines stopped moving"
/// visible as a fact instead of an inference.
pub fn spawn_pipeline_watchdog() {
    thread::spawn(|| {
        let mut last_beat = Instant::now();
        let mut last_seen = (0u64, 0u64);
        let mut reported = false;
        loop {
            thread::sleep(Duration::from_secs(3));

            let live = emitters().lock().map(|m| !m.is_empty()).unwrap_or(false);
            let now = (
                READER_LINES.load(Ordering::Relaxed),
                EMITS_DONE.load(Ordering::Relaxed),
            );
            if live && last_beat.elapsed() >= Duration::from_secs(10) {
                last_beat = Instant::now();
                let moved = now != last_seen;
                last_seen = now;
                crate::debug_log::append(
                    "watchdog",
                    if moved { "debug" } else { "info" },
                    "",
                    if moved {
                        "pipeline heartbeat"
                    } else {
                        "pipeline heartbeat (no movement)"
                    },
                    Some(&pipeline_summary()),
                );
            }
            let stuck_emit = emit_inflight()
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().map(|(l, s)| (l.clone(), s.elapsed())))
                .filter(|(_, age)| *age > Duration::from_secs(3));
            let idle_backlog = stuck_emit.is_none() && QUEUE_DEPTH.load(Ordering::Relaxed) > 0;

            if stuck_emit.is_none() && !idle_backlog {
                reported = false;
                continue;
            }
            if reported {
                continue; // one line per episode, not one every 3s
            }
            reported = true;
            let what = match &stuck_emit {
                Some((label, age)) => {
                    format!(
                        "app.emit has not returned for {}s on {label}",
                        age.as_secs()
                    )
                }
                None => "events queued but the dispatch thread is not draining them".to_string(),
            };
            crate::debug_log::append(
                "watchdog",
                "error",
                "",
                "ACP DELIVERY STALLED — UI will stop updating",
                Some(&format!("{what} | {}", pipeline_summary())),
            );
        }
    });
}

/// Locate the globally installed `@deepseek-ai/dsh` package dir: npm layouts
/// keep `<prefix>/dsh.cmd` and `<prefix>/node_modules/@deepseek-ai/dsh` side by
/// side, so walk from the `dsh` launcher on PATH, with the default Windows npm
/// prefix as fallback.
pub(crate) fn dsh_package_from_resolved(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|ancestor| {
            ancestor.file_name().is_some_and(|name| name == "dsh")
                && ancestor.join("package.json").is_file()
                && ancestor
                    .parent()
                    .and_then(|p| p.file_name())
                    .is_some_and(|name| name == "@deepseek-ai")
        })
        .map(Path::to_path_buf)
}

pub(crate) fn dsh_runtime_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resolved) = crate::process_util::resolve_spawn_command("dsh") {
        let resolved_path = PathBuf::from(&resolved.resolved_path);
        // npm shims can resolve inside the package rather than beside node_modules.
        if let Some(package) = dsh_package_from_resolved(&resolved_path) {
            candidates.push(package);
        }
        if let Some(bin_dir) = resolved_path.parent() {
            candidates.push(
                bin_dir
                    .join("node_modules")
                    .join("@deepseek-ai")
                    .join("dsh"),
            );
        }
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        candidates.push(
            PathBuf::from(appdata)
                .join("npm")
                .join("node_modules")
                .join("@deepseek-ai")
                .join("dsh"),
        );
    }
    candidates.into_iter().find(|dir| dir.is_dir())
}

/// DSH's own resolution: a non-blank `$DSH_HOME` wins, then `~/.dsh`.
/// DSH 的 home 目录（$DSH_HOME 或 ~/.dsh）。dsh_bridge 的托管路由也写这里。
pub(crate) fn dsh_home() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("DSH_HOME") {
        if !raw.to_string_lossy().trim().is_empty() {
            return Some(PathBuf::from(raw));
        }
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".dsh"))
}

/// Locate the ZCode desktop CLI (`resources/glm/zcode.cjs`) for the
/// `zcode-acp-server` bridge. Desktop installs pick arbitrary dirs, write no
/// uninstall-registry entry and rarely touch PATH, so after the default
/// roots we read the Start-Menu / Desktop shortcut and pull every
/// path-like run out of the .lnk bytes (ANSI LocalBasePath *and* UTF-16
/// LocalBasePathUnicode — a UTF-16-only scan of the real shortcut on
/// 2026-10-23 returned `D:\Program Files\ZCode`` and missed the install).
pub(crate) fn zcode_bin_path() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("Programs")
                .join("ZCode")
                .join("resources")
                .join("glm")
                .join("zcode.cjs"),
        );
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        candidates.push(
            PathBuf::from(program_files)
                .join("ZCode")
                .join("resources")
                .join("glm")
                .join("zcode.cjs"),
        );
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(
            PathBuf::from(program_files)
                .join("ZCode")
                .join("resources")
                .join("glm")
                .join("zcode.cjs"),
        );
    }
    if let Some(candidate) = candidates.iter().find(|p| p.is_file()) {
        return Some(candidate.clone());
    }
    for shortcut in zcode_shortcuts() {
        for dir in lnk_candidate_dirs(&shortcut) {
            let cjs = dir.join("resources").join("glm").join("zcode.cjs");
            if cjs.is_file() {
                return Some(cjs);
            }
        }
    }
    None
}

/// The shortcuts a ZCode desktop install leaves behind, most specific first.
fn zcode_shortcuts() -> Vec<PathBuf> {
    let mut shortcuts = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        shortcuts.push(
            PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("ZCode.lnk"),
        );
    }
    if let Some(program_data) = std::env::var_os("ProgramData") {
        shortcuts.push(
            PathBuf::from(program_data.clone())
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("ZCode.lnk"),
        );
        shortcuts.push(
            PathBuf::from(program_data)
                .join("Desktop")
                .join("ZCode.lnk"),
        );
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        shortcuts.push(PathBuf::from(home).join("Desktop").join("ZCode.lnk"));
    }
    shortcuts
}

/// Backend floor for the CLI that decides the Codex session model menu.
///
/// `codex-acp` runs its **own bundled** `@openai/codex` unless `CODEX_PATH` says
/// otherwise, and that copy is pinned by the adapter's `^0.176.0` caret — which
/// on 0.x means `>=0.176.0 <0.177.0`. ChatGPT gates model rows by the
/// `client_version` the CLI reports, and `gpt-6.3-astra` starts at 0.177.1
/// (probed 2026-12-12 against this machine's Plus account: 0.177.0 and below
/// omit the row entirely; the same version string is also what `/responses`
/// sends, where 0.176.1 answers 400 `model is not supported`). So a bundle at
/// 0.176.x can never show 6.3 Astra, no matter how new the user's global CLI is.
pub(crate) const CODEX_ACP_MIN_CLIENT: &str = "0.177.1";

/// Escape hatch for the CLI choice below: `MARIONETTE_CODEX_CLI=bundle` (or
/// `builtin` / `off`) pins the adapter's own copy back. The adapter generates
/// its app-server typings from one Codex version, so a much newer ambient CLI
/// is the one thing that could drift — this is the way back without a rebuild.
const CODEX_CLI_ENV: &str = "MARIONETTE_CODEX_CLI";

pub(crate) fn force_bundled_codex(value: Option<&str>) -> bool {
    matches!(
        value.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("bundle") | Some("builtin") | Some("off")
    )
}

/// Is this ambient Codex CLI new enough to be worth overriding the adapter's
/// bundled copy with? Unparsable input loses (keep the bundle).
pub(crate) fn codex_cli_passes_floor(version: &str) -> bool {
    let v = version.trim();
    if v.is_empty() || crate::agent_update::parse_version(v).is_none() {
        return false;
    }
    !crate::agent_update::is_newer(CODEX_ACP_MIN_CLIENT, v)
}

/// Which `codex` binary the ACP adapter should drive, if the ambient one is
/// worth overriding its bundled copy with.
///
/// Handing `CODEX_PATH` to a copy **older** than the bundle makes things worse:
/// the model menu shrinks (probed with 0.171.0 → still 8 rows, no 6.3 Astra) and
/// it drags the app-server JSON-RPC schema backwards. So the gate is "at least
/// [`CODEX_ACP_MIN_CLIENT`]", not "whatever is on PATH". A user-set `CODEX_PATH`
/// always wins — this only fills the gap.
///
/// Enumerates **every** candidate rather than taking the first: on this machine
/// the stale copy in the active npm prefix (`D:\npm-global`, 0.171.0) outranks a
/// newer one further down PATH, so a "first match" gate would reject the whole
/// machine on the strength of the copy that happens to be ranked first
/// (2026-12-12, found while verifying this very change).
///
/// Returns the path to put in `CODEX_PATH` plus its version, for the log line.
static CODEX_MODEL_CATALOG_CACHE: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
static CODEX_MODEL_CATALOG_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn codex_engine_reasoning_levels(model_id: &str) -> Vec<String> {
    #[cfg(engine_rust_active)]
    {
        crate::engine_gateway::presets::lookup(model_id)
            .map(|preset| preset.reasoning_levels)
            .unwrap_or_default()
    }
    #[cfg(not(engine_rust_active))]
    {
        let _ = model_id;
        Vec::new()
    }
}

pub(crate) fn prepare_codex_model_catalog_file(
    resolved: &crate::process_util::ResolvedCommand,
    cwd: &str,
    selected_cli: Option<&str>,
    capability: &crate::model_bridge::CatalogModelRow,
) -> Result<PathBuf, String> {
    let base = codex_bundled_model_catalog(resolved, cwd, selected_cli)?;
    let reasoning_levels = codex_engine_reasoning_levels(&capability.id);
    let catalog = crate::model_bridge::transform_codex_model_catalog(
        &base,
        capability,
        &reasoning_levels,
    )?;
    let dir = crate::app_paths::global_dir()?
        .join("cache")
        .join("codex-model-catalog");
    write_codex_model_catalog_at(&dir, &catalog)
}

fn codex_home_for_config() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("CODEX_HOME") {
        if !raw.to_string_lossy().trim().is_empty() {
            return Some(PathBuf::from(raw));
        }
    }
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|home| PathBuf::from(home).join(".codex"))
}

fn codex_toml_has_model_catalog(text: &str) -> bool {
    let Ok(value) = toml::from_str::<toml::Value>(text) else {
        return false;
    };
    value
        .get("model_catalog_json")
        .and_then(toml::Value::as_str)
        .is_some_and(|path| !path.trim().is_empty())
}

fn normalized_codex_project_path(value: &str) -> String {
    value
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn codex_project_is_trusted(global: &toml::Value, root: &Path) -> bool {
    let Some(projects) = global.get("projects").and_then(toml::Value::as_table) else {
        return false;
    };
    let root = normalized_codex_project_path(&root.to_string_lossy());
    projects.iter().any(|(path, value)| {
        normalized_codex_project_path(path) == root
            && value
                .get("trust_level")
                .and_then(toml::Value::as_str)
                .is_some_and(|level| level.trim().eq_ignore_ascii_case("trusted"))
    })
}

/// Whether Codex itself will load an explicit `model_catalog_json` from its
/// global config or from a trusted Git project. The env-level CODEX_CONFIG is
/// checked by the caller first. Mirroring the project trust rule matters: an
/// ignored `.codex/config.toml` must not prevent Marionette from supplying the
/// bridged model's real context window.
pub(crate) fn codex_config_layers_define_model_catalog_at(codex_home: &Path, cwd: &Path) -> bool {
    let global_path = codex_home.join("config.toml");
    let Ok(global_text) = fs::read_to_string(&global_path) else {
        return false;
    };
    if codex_toml_has_model_catalog(&global_text) {
        return true;
    }
    let Some(root) = cwd.ancestors().find(|dir| dir.join(".git").exists()) else {
        return false;
    };
    let Ok(global) = toml::from_str::<toml::Value>(&global_text) else {
        return false;
    };
    if !codex_project_is_trusted(&global, root) {
        return false;
    }
    fs::read_to_string(root.join(".codex").join("config.toml"))
        .ok()
        .is_some_and(|text| codex_toml_has_model_catalog(&text))
}

pub(crate) fn codex_user_config_has_model_catalog(existing: Option<&str>, cwd: &str) -> bool {
    crate::model_bridge::codex_config_has_model_catalog(existing)
        || codex_home_for_config().is_some_and(|home| {
            codex_config_layers_define_model_catalog_at(&home, Path::new(cwd))
        })
}

fn codex_bundled_model_catalog(
    resolved: &crate::process_util::ResolvedCommand,
    cwd: &str,
    selected_cli: Option<&str>,
) -> Result<Value, String> {
    let inherited_cli = std::env::var("CODEX_PATH")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let effective_cli = selected_cli
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or(inherited_cli);
    let cache_key = format!(
        "{}|{}",
        resolved.resolved_path,
        effective_cli.as_deref().unwrap_or("<bundled>")
    );
    let cache = CODEX_MODEL_CATALOG_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(catalog) = guard.get(&cache_key) {
            return Ok(catalog.clone());
        }
    }

    let mut command = Command::new(&resolved.program);
    resolved.apply_to(&mut command);
    command
        .args(["cli", "debug", "models", "--bundled"])
        .current_dir(cwd);
    if let Some(cli) = effective_cli.as_deref() {
        command.env("CODEX_PATH", cli);
    } else {
        command.env_remove("CODEX_PATH");
    }
    command.env_remove("CODEX_CONFIG");
    let adapter_error = match run_codex_catalog_probe(command) {
        Ok(catalog) => {
            if let Ok(mut guard) = cache.lock() {
                guard.insert(cache_key, catalog.clone());
            }
            return Ok(catalog);
        }
        Err(error) => error,
    };

    if let Some(cli) = effective_cli.as_deref() {
        let resolved_cli = crate::process_util::resolve_spawn_command(cli)
            .map_err(|error| format!("adapter catalog probe failed ({adapter_error}); {error}"))?;
        let mut command = Command::new(&resolved_cli.program);
        resolved_cli.apply_to(&mut command);
        command
            .args(["debug", "models", "--bundled"])
            .current_dir(cwd)
            .env_remove("CODEX_CONFIG");
        let catalog = run_codex_catalog_probe(command).map_err(|direct_error| {
            format!("adapter catalog probe failed ({adapter_error}); direct CLI probe failed ({direct_error})")
        })?;
        if let Ok(mut guard) = cache.lock() {
            guard.insert(cache_key, catalog.clone());
        }
        return Ok(catalog);
    }
    Err(format!("codex adapter catalog probe failed: {adapter_error}"))
}

fn run_codex_catalog_probe(mut command: Command) -> Result<Value, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = crate::process_util::output_with_kill_timeout(
        command,
        Duration::from_secs(15),
    )
    .map_err(|error| format!("run codex catalog probe: {error}"))?;
    if !output.status.success() {
        let stderr = crate::process_util::decode_process_bytes(&output.stderr);
        let detail = stderr.trim();
        return Err(format!(
            "codex catalog probe exited with {}: {}",
            output.status,
            detail.chars().take(500).collect::<String>()
        ));
    }
    if output.stdout.len() > 8 * 1024 * 1024 {
        return Err("codex catalog probe output exceeds 8 MiB".to_string());
    }
    let text = crate::process_util::decode_process_bytes(&output.stdout);
    parse_codex_catalog_output(&text)
}

pub(crate) fn parse_codex_catalog_output(text: &str) -> Result<Value, String> {
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    let value = serde_json::from_str::<Value>(trimmed).or_else(|first_error| {
        let start = trimmed
            .find('{')
            .ok_or_else(|| format!("codex catalog output has no JSON object: {first_error}"))?;
        let end = trimmed
            .rfind('}')
            .filter(|end| *end >= start)
            .ok_or_else(|| format!("codex catalog output has incomplete JSON: {first_error}"))?;
        serde_json::from_str::<Value>(&trimmed[start..=end])
            .map_err(|error| format!("parse codex catalog output: {error}"))
    })?;
    let valid = value
        .get("models")
        .and_then(Value::as_array)
        .is_some_and(|models| !models.is_empty());
    if !valid {
        return Err("codex catalog output has no models array".to_string());
    }
    Ok(value)
}

pub(crate) fn write_codex_model_catalog_at(dir: &Path, catalog: &Value) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};

    fs::create_dir_all(dir).map_err(|error| {
        format!("create codex catalog cache {}: {error}", dir.display())
    })?;
    let bytes = serde_json::to_vec(catalog)
        .map_err(|error| format!("serialize codex model catalog: {error}"))?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let path = dir.join(format!("codex-models-{}.json", &digest[..16]));
    if fs::read(&path)
        .ok()
        .is_some_and(|existing| existing == bytes)
    {
        return Ok(path);
    }
    if path.exists() {
        fs::remove_file(&path).map_err(|error| {
            format!("replace codex catalog cache {}: {error}", path.display())
        })?;
    }
    let sequence = CODEX_MODEL_CATALOG_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = dir.join(format!(
        ".codex-models-{}-{}-{}.tmp",
        &digest[..16],
        std::process::id(),
        sequence
    ));
    fs::write(&temp, &bytes)
        .map_err(|error| format!("write codex catalog {}: {error}", temp.display()))?;
    match fs::rename(&temp, &path) {
        Ok(()) => Ok(path),
        Err(error) => {
            let _ = fs::remove_file(&temp);
            if fs::read(&path)
                .ok()
                .is_some_and(|existing| existing == bytes)
            {
                Ok(path)
            } else {
                Err(format!("store codex catalog {}: {error}", path.display()))
            }
        }
    }
}

pub(crate) fn codex_cli_for_acp() -> Option<(String, String)> {
    if std::env::var_os("CODEX_PATH").is_some() {
        return None;
    }
    if force_bundled_codex(std::env::var(CODEX_CLI_ENV).ok().as_deref()) {
        return None;
    }
    newest_codex_candidate(
        &crate::process_util::launcher_candidates("codex"),
        |path| crate::agent_update::installed_version_at(path),
    )
}

/// Pick the newest candidate that clears [`CODEX_ACP_MIN_CLIENT`].
///
/// Separate from the probing so it can be tested without a filesystem: `probe`
/// supplies each candidate's version (`None` = could not tell).
pub(crate) fn newest_codex_candidate(
    candidates: &[String],
    probe: impl Fn(&str) -> Option<String>,
) -> Option<(String, String)> {
    let mut best: Option<(String, String)> = None;
    for path in candidates {
        let Some(version) = probe(path) else { continue };
        if !codex_cli_passes_floor(&version) {
            continue;
        }
        let better = match &best {
            None => true,
            // Ties keep the earlier candidate: the ranking already decides
            // which install a plain `codex` would run.
            Some((_, current)) => crate::agent_update::is_newer(&version, current),
        };
        if better {
            best = Some((path.clone(), version));
        }
    }
    best
}

/// Every install-dir candidate buried in a .lnk. Windows LinkInfo stores
/// LocalBasePath as ANSI and LocalBasePathUnicode as UTF-16; a UTF-16-only
/// even-aligned scan of a real ZCode.lnk (2026-10-23) hits a junk run
/// (`D:\Program Files\ZCode``) *before* the ANSI `…\ZCode.exe`, and
/// returning that first match made us skip a present desktop install.
pub(crate) fn lnk_candidate_dirs(lnk: &Path) -> Vec<PathBuf> {
    let Ok(bytes) = fs::read(lnk) else {
        return Vec::new();
    };
    let mut runs = Vec::new();
    collect_ascii_runs(&bytes, &mut runs);
    collect_utf16_runs(&bytes, 0, &mut runs);
    collect_utf16_runs(&bytes, 1, &mut runs);
    runs.into_iter()
        .filter_map(|run| zcode_dir_from_run(&run))
        .collect()
}

fn collect_ascii_runs(bytes: &[u8], runs: &mut Vec<String>) {
    let mut current = String::new();
    for &b in bytes {
        if (0x20..0x7f).contains(&b) {
            current.push(b as char);
        } else if current.len() >= 4 {
            runs.push(std::mem::take(&mut current));
        } else {
            current.clear();
        }
    }
    if current.len() >= 4 {
        runs.push(current);
    }
}

fn collect_utf16_runs(bytes: &[u8], offset: usize, runs: &mut Vec<String>) {
    if offset >= bytes.len() {
        return;
    }
    let mut current = String::new();
    for pair in bytes[offset..].chunks_exact(2) {
        let code = u16::from_le_bytes([pair[0], pair[1]]);
        let ch = char::from_u32(code as u32).filter(|c| (*c as u32) >= 0x20 && !c.is_control());
        match ch {
            Some(ch) => current.push(ch),
            None if current.len() >= 4 => runs.push(std::mem::take(&mut current)),
            None => current.clear(),
        }
    }
    if current.len() >= 4 {
        runs.push(current);
    }
}

fn zcode_dir_from_run(run: &str) -> Option<PathBuf> {
    let lower = run.to_ascii_lowercase();
    if !lower.contains("zcode") || !lower.contains(':') {
        return None;
    }
    // "<dir>\ZCode.exe" → parent; a bare dir run works as-is.
    if lower.ends_with(".exe") {
        PathBuf::from(run).parent().map(Path::to_path_buf)
    } else {
        Some(PathBuf::from(run))
    }
}

/// `Marionette_RAW_LOG=1` mirrors every stdout line the reader yields to
/// `~/.marionette/logs/raw-<session>.log`, unabridged. dev.log clips detail to
/// 4000 chars, which is smaller than a `read` tool result — so it cannot answer
/// "did we receive this line" on its own.
pub(crate) fn raw_stdout_tap(session_id: &str) -> Option<Sender<String>> {
    if std::env::var("Marionette_RAW_LOG").ok().as_deref() != Some("1") {
        return None;
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let dir = PathBuf::from(home).join(".marionette").join("logs");
    fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("raw-{session_id}.log"));

    let (tx, rx) = channel::<String>();
    thread::spawn(move || {
        let Ok(mut file) = fs::File::create(&path) else {
            return;
        };
        for line in rx {
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    });
    Some(tx)
}

const SLOW_DISPATCH: Duration = Duration::from_millis(250);
/// Bounded so one merge cannot build an unbounded payload.
const MAX_BATCH: usize = 256;
const MAX_MERGED_TEXT: usize = 64 * 1024;
/// Text-chunk deferral by stream interest (see `STREAM_INTEREST`): hidden
/// session, visible-but-unfocused pane.
pub(crate) const CHUNK_DEFER_HIDDEN_MS: u64 = 1000;
pub(crate) const CHUNK_DEFER_VISIBLE_MS: u64 = 250;
/// Backpressure tier: while dispatch keeps falling behind, defer every
/// session's chunks (focused included) so the webview can catch up.
pub(crate) const CHUNK_DEFER_DEGRADED_MS: u64 = 750;
/// How long degraded mode lasts after the last "behind" signal.
const DEGRADE_RECOVERY: Duration = Duration::from_secs(2);
/// While chunks are deferred, re-check interest at least this often.
const CHUNK_DEFER_RECHECK: Duration = Duration::from_millis(200);

fn spawn_event_emitter(app: AppHandle, session_id: String) -> Sender<UiEvent> {
    let (tx, rx) = channel::<UiEvent>();
    let interest = stream_interest_of(&session_id);
    thread::spawn(move || {
        let mut last_backlog_report: Option<Instant> = None;
        // Text chunks held back for a low-interest session. They are merged
        // (never dropped) at flush, so transcripts stay complete — only the
        // event rate to the webview drops.
        let mut pending: Vec<UiEvent> = Vec::new();
        let mut pending_deadline: Option<Instant> = None;
        // Backpressure: while the webview keeps falling behind, every session
        // (focused included) gets its chunks deferred, trading stream latency
        // for a UI that still answers input.
        let mut degraded_until: Option<Instant> = None;

        // Emits one event, returning how long the webview emit took so the
        // loop can enter backpressure mode; panics are contained and logged.
        let emit_one = |event: UiEvent| -> Duration {
            let label = event.method.clone().unwrap_or_else(|| event.kind.clone());
            let app = &app;
            let session = session_id.as_str();
            // A panic here used to end the session's UI updates for good,
            // with no error anywhere. Drop the offending event instead.
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
                emit_now(app, session, event)
            })) {
                Ok(took) => took,
                Err(_) => {
                    crate::debug_log::append(
                        "acp",
                        "error",
                        &session_id,
                        "dropped an event that panicked during dispatch",
                        Some(&label),
                    );
                    Duration::ZERO
                }
            }
        };

        loop {
            // Wake on the next event, the pending deadline, or a recheck tick
            // (interest may have risen with no traffic to signal it).
            let first = if pending.is_empty() {
                match rx.recv() {
                    Ok(event) => event,
                    Err(_) => break,
                }
            } else {
                let timeout = pending_deadline
                    .map(|d| d.saturating_duration_since(Instant::now()))
                    .unwrap_or(Duration::from_millis(0))
                    .min(CHUNK_DEFER_RECHECK);
                match rx.recv_timeout(timeout) {
                    Ok(event) => event,
                    Err(RecvTimeoutError::Timeout) => {
                        let now = Instant::now();
                        let degraded = degraded_until.map(|t| now < t).unwrap_or(false);
                        let due = pending_deadline.map(|d| now >= d).unwrap_or(true);
                        let refocused = !degraded && interest.load(Ordering::Relaxed) >= 2;
                        if due || refocused {
                            for merged in coalesce_stream_chunks(std::mem::take(&mut pending)) {
                                if emit_one(merged) > SLOW_DISPATCH {
                                    degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
                                }
                            }
                            pending_deadline = None;
                        }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            };

            let mut batch = vec![first];
            // Only ever batches what is *already* waiting. If the UI is keeping
            // up, `try_recv` is empty on the first poll and behaviour is
            // identical to emitting one at a time.
            while batch.len() < MAX_BATCH {
                match rx.try_recv() {
                    Ok(next) => batch.push(next),
                    Err(_) => break,
                }
            }
            // Drained as far as the watchdog is concerned; deferred chunks sit
            // in `pending` and flush within ≤1s, far inside its stall window.
            QUEUE_DEPTH.fetch_sub(batch.len() as u64, Ordering::Relaxed);

            if batch.len() >= 32 {
                let report = last_backlog_report
                    .map(|at| at.elapsed() >= Duration::from_secs(1))
                    .unwrap_or(true);
                if report {
                    last_backlog_report = Some(Instant::now());
                    crate::debug_log::append(
                        "acp",
                        "warn",
                        &session_id,
                        "UI dispatch is behind — coalescing stream chunks",
                        Some(&format!("batch={}", batch.len())),
                    );
                }
                degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
            }

            let now = Instant::now();
            let degraded = degraded_until.map(|t| now < t).unwrap_or(false);
            let defer_ms = chunk_defer_ms_for(interest.load(Ordering::Relaxed), degraded);

            for event in batch {
                let defer = defer_ms > 0 && chunk_key(&event).is_some();
                if defer {
                    pending.push(event);
                    let deadline = Instant::now() + Duration::from_millis(defer_ms);
                    pending_deadline = Some(match pending_deadline {
                        Some(existing) => existing.min(deadline),
                        None => deadline,
                    });
                } else {
                    // Ordering: a non-deferred event flushes everything older.
                    if !pending.is_empty() {
                        for merged in coalesce_stream_chunks(std::mem::take(&mut pending)) {
                            if emit_one(merged) > SLOW_DISPATCH {
                                degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
                            }
                        }
                        pending_deadline = None;
                    }
                    if emit_one(event) > SLOW_DISPATCH {
                        degraded_until = Some(Instant::now() + DEGRADE_RECOVERY);
                    }
                }
            }
        }

        // Channel closed (session stop / process end): flush the tail so
        // teardown cannot swallow deferred chunks.
        for merged in coalesce_stream_chunks(std::mem::take(&mut pending)) {
            emit_one(merged);
        }
    });
    tx
}

/// Text chunks arrive one token at a time; when we are behind, adjacent chunks
/// of the same message can be delivered as one without the UI noticing — it
/// appends the text either way.
pub(crate) fn coalesce_stream_chunks(batch: Vec<UiEvent>) -> Vec<UiEvent> {
    let mut out: Vec<UiEvent> = Vec::with_capacity(batch.len());
    for event in batch {
        let key = chunk_key(&event);
        let merged = match (key, out.last_mut()) {
            (Some(key), Some(previous)) if chunk_key(previous).as_ref() == Some(&key) => {
                match (chunk_text(&event), chunk_text(previous)) {
                    (Some(extra), Some(existing))
                        if existing.len() + extra.len() <= MAX_MERGED_TEXT =>
                    {
                        let combined = format!("{existing}{extra}");
                        set_chunk_text(previous, combined)
                    }
                    _ => false,
                }
            }
            _ => false,
        };
        if !merged {
            out.push(event);
        }
    }
    out
}

/// `Some((updateKind, messageId))` for a mergeable text chunk, else `None`.
fn chunk_key(event: &UiEvent) -> Option<(String, String)> {
    if event.method.as_deref() != Some("session/update") {
        return None;
    }
    let update = event.data.pointer("/params/update")?;
    let kind = update.get("sessionUpdate")?.as_str()?;
    if kind != "agent_message_chunk" && kind != "agent_thought_chunk" {
        return None;
    }
    if update.pointer("/content/type")?.as_str()? != "text" {
        return None;
    }
    // Web replies carry cumulative text + HTML. Concatenating snapshots would
    // corrupt text and discard the newer layout metadata under backpressure.
    if update.pointer("/_meta/marionette.webReply").is_some() {
        return None;
    }
    let message_id = update
        .get("messageId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    Some((kind.to_string(), message_id.to_string()))
}

pub(crate) fn chunk_text(event: &UiEvent) -> Option<&str> {
    event.data.pointer("/params/update/content/text")?.as_str()
}

fn set_chunk_text(event: &mut UiEvent, text: String) -> bool {
    match event.data.pointer_mut("/params/update/content/text") {
        Some(slot) => {
            *slot = Value::String(text);
            true
        }
        None => false,
    }
}

/// Takes the event by value: this runs once per streamed chunk, so the payload
/// is moved into the emit rather than cloned. Returns how long the webview
/// emit took so the dispatch loop can enter backpressure mode.
fn emit_now(app: &AppHandle, session_id: &str, event: UiEvent) -> Duration {
    // Telegram 远程桥旁路：所有 UI 事件的唯一收口（含排队与直发两条路）。
    // 未启用时函数前两行即返回；绝不在此做网络 IO（推送走 mpsc 队列）。
    crate::telegram_remote::observe_ui_event(
        session_id,
        &event.kind,
        event.method.as_deref(),
        &event.data,
    );
    // Chief durable event tee（M0）：被 Chief 驱动的会话在这里整流落盘。
    // 未注册的会话一次 map miss 即返回；文件 IO 在 tee 自己的 writer 线程。
    crate::chief::tee::observe(
        session_id,
        &event.kind,
        event.method.as_deref(),
        &event.data,
    );
    // Conversation links: one atomic load when none exist.
    crate::links::observe(
        session_id,
        &event.kind,
        event.method.as_deref(),
        &event.data,
    );
    // Chief 任务状态机（waiting_user / 解除）：只看 worker 会话的等待类
    // 事件；其它会话与事件一次方法名比较即返回。
    crate::chief::broker::observe_chief_event(
        app,
        session_id,
        event.method.as_deref(),
        &event.data,
    );
    // Developer diary on disk — not a product UI surface.
    let summary = event.method.clone().unwrap_or_else(|| event.kind.clone());
    // Token chunks are tiny and frequent; serializing the whole JSON payload
    // for the diary is more expensive than delivering the event to the UI.
    let detail = if chunk_key(&event).is_some()
        || event
            .data
            .pointer("/params/update/_meta/marionette.webReply")
            .is_some()
    {
        None
    } else {
        serde_json::to_string(&event.data).ok()
    };
    let level = if event.kind == "error" {
        "error"
    } else {
        "info"
    };

    let log_started = Instant::now();
    crate::debug_log::append("acp", level, session_id, &summary, detail.as_deref());
    let log_took = log_started.elapsed();

    // Marked *before* the call: an emit that never returns is the failure mode
    // this is here to catch, and it would leave no trace if only timed after.
    let emit_started = Instant::now();
    if let Ok(mut slot) = emit_inflight().lock() {
        *slot = Some((format!("{session_id}:{summary}"), emit_started));
    }
    emit_acp_event(
        app,
        AcpEvent {
            session_id: session_id.to_string(),
            kind: event.kind,
            method: event.method,
            data: event.data,
            seq: 0,
        },
    );
    if let Ok(mut slot) = emit_inflight().lock() {
        *slot = None;
    }
    EMITS_DONE.fetch_add(1, Ordering::Relaxed);
    let emit_took = emit_started.elapsed();

    // Names which half is slow, so the next stall does not need to be guessed at.
    if log_took > SLOW_DISPATCH || emit_took > SLOW_DISPATCH {
        crate::debug_log::append(
            "acp",
            "warn",
            session_id,
            "slow UI event dispatch",
            Some(&format!(
                "log={}ms emit={}ms method={}",
                log_took.as_millis(),
                emit_took.as_millis(),
                summary
            )),
        );
    }
    emit_took
}
