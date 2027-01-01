//! ACP client `terminal/*` methods — spawn + capture for agent tool use.
//!
//! Modeled on Codeg's `terminal_runtime.rs`, but sync (`std::process` + threads)
//! to match Marionette's non-async ACP host. Grok Build and other agents call
//! `terminal/create` whenever they need a shell; advertising `terminal: true`
//! without these handlers makes plan mode / tools fail with
//! `Method not implemented by Marionette: terminal/create`.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

const DEFAULT_OUTPUT_BYTE_LIMIT: usize = 1_000_000;
/// Hard ceiling for agent-supplied `outputByteLimit` so a misbehaving tool
/// cannot allocate hundreds of MB in a single terminal buffer.
const MAX_OUTPUT_BYTE_LIMIT: usize = 2 * 1024 * 1024;
/// Cap retained exited terminals per session (oldest exited pruned on new spawn).
const MAX_EXITED_TERMINALS_PER_SESSION: usize = 16;
const READER_DRAIN_GRACE: Duration = Duration::from_millis(200);
/// How often a parked `terminal/wait_for_exit` re-checks exit while NOT
/// holding the child lock (see `wait_for_exit`).
const WAIT_EXIT_POLL: Duration = Duration::from_millis(100);

#[derive(Debug)]
pub enum TerminalError {
    InvalidParams(String),
    Internal(String),
}

impl TerminalError {
    pub fn message(&self) -> &str {
        match self {
            Self::InvalidParams(m) | Self::Internal(m) => m.as_str(),
        }
    }

    pub fn code(&self) -> i32 {
        match self {
            Self::InvalidParams(_) => -32602,
            Self::Internal(_) => -32000,
        }
    }
}

#[derive(Clone, Default)]
struct TerminalSnapshot {
    output: String,
    truncated: bool,
    exit_code: Option<i32>,
    signal: Option<String>,
}

struct TerminalInstance {
    /// ACP agent session id (from create request / process), not UI session id.
    agent_session_id: String,
    /// Marionette UI session id（create 时传入）——clear_session 靠它反向清理。
    marionette_session_id: String,
    /// 原始命令行（后台任务面板显示用）。
    command: String,
    created_at_ms: u64,
    output_limit: usize,
    child: Mutex<Option<Child>>,
    snapshot: Mutex<TerminalSnapshot>,
    readers_done: Arc<Mutex<u8>>,
}

impl TerminalInstance {
    fn new(
        agent_session_id: String,
        marionette_session_id: String,
        command: String,
        output_limit: usize,
        child: Child,
    ) -> Self {
        Self {
            agent_session_id,
            marionette_session_id,
            command,
            created_at_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_millis() as u64)
                .unwrap_or(0),
            output_limit,
            child: Mutex::new(Some(child)),
            snapshot: Mutex::new(TerminalSnapshot::default()),
            readers_done: Arc::new(Mutex::new(0)),
        }
    }

    fn append_output(&self, text: &str) {
        let Ok(mut snap) = self.snapshot.lock() else {
            return;
        };
        snap.output.push_str(text);
        if snap.output.len() > self.output_limit {
            let overflow = snap.output.len() - self.output_limit;
            // `drain` asserts the cut lands on a UTF-8 char boundary; bytes
            // streamed from the PTY can cut mid-codepoint (CJK, emoji), which
            // used to panic-abort the whole process (`panic = "abort"`).
            let mut end = overflow;
            while end > 0 && !snap.output.is_char_boundary(end) {
                end -= 1;
            }
            snap.output.drain(..end);
            snap.truncated = true;
            if snap.output.capacity() > self.output_limit.saturating_mul(2) {
                snap.output.shrink_to(self.output_limit);
            }
        }
    }

    fn refresh_exit_status(&self) -> Result<(), TerminalError> {
        let mut guard = self
            .child
            .lock()
            .map_err(|_| TerminalError::Internal("child lock poisoned".into()))?;
        if let Some(child) = guard.as_mut() {
            let status = child.try_wait().map_err(|err| {
                TerminalError::Internal(format!("failed to query terminal exit status: {err}"))
            })?;
            if let Some(status) = status {
                // Publish before exposing an empty child slot to a concurrent
                // wait/kill. Readers append without taking the child lock.
                self.drain_readers();
                self.record_exit(status);
                *guard = None;
            }
        }
        Ok(())
    }

    fn drain_readers(&self) {
        let start = std::time::Instant::now();
        while start.elapsed() < READER_DRAIN_GRACE {
            let done = self.readers_done.lock().map(|n| *n).unwrap_or(2);
            if done >= 2 {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn wait_for_exit(&self) -> Result<(Option<i32>, Option<String>), TerminalError> {
        // Never hold the child lock while waiting for a command to exit.
        // A concurrent Stop must be able to kill even a completely quiet command.
        loop {
            self.refresh_exit_status()?;
            {
                let snap = self
                    .snapshot
                    .lock()
                    .map_err(|_| TerminalError::Internal("snapshot lock poisoned".into()))?;
                if snap.exit_code.is_some() || snap.signal.is_some() {
                    return Ok((snap.exit_code, snap.signal.clone()));
                }
            }
            thread::sleep(WAIT_EXIT_POLL);
        }
    }

    /// First reaper of the child records its status; later ones must not
    /// clobber it.
    fn record_exit(&self, status: ExitStatus) {
        let code = status.code();
        #[cfg(unix)]
        let signal = {
            use std::os::unix::process::ExitStatusExt;
            if code.is_none() {
                status.signal().map(|sig| sig.to_string())
            } else {
                None
            }
        };
        #[cfg(not(unix))]
        let signal = None;
        if let Ok(mut snap) = self.snapshot.lock() {
            if snap.exit_code.is_none() && snap.signal.is_none() {
                snap.exit_code = code;
                snap.signal = signal;
            }
        }
    }

    fn kill_command(&self) -> Result<(), TerminalError> {
        let mut guard = self
            .child
            .lock()
            .map_err(|_| TerminalError::Internal("child lock poisoned".into()))?;
        let Some(child) = guard.as_mut() else {
            return Ok(());
        };
        let status = match child.kill() {
            Ok(()) => child.wait().map_err(|err| {
                TerminalError::Internal(format!("failed to wait for terminal: {err}"))
            })?,
            // Exiting just before Stop is a normal race. Never enter a
            // blocking wait if the OS refused to stop a still-live command.
            Err(err) => child.try_wait().ok().flatten().ok_or_else(|| {
                TerminalError::Internal(format!("failed to stop terminal: {err}"))
            })?,
        };
        self.record_exit(status);
        *guard = None;
        Ok(())
    }

    fn snapshot_json(&self) -> Result<Value, TerminalError> {
        self.refresh_exit_status()?;
        let snap = self
            .snapshot
            .lock()
            .map_err(|_| TerminalError::Internal("snapshot lock poisoned".into()))?;
        let mut out = json!({
            "output": snap.output,
            "truncated": snap.truncated,
        });
        if snap.exit_code.is_some() || snap.signal.is_some() {
            out["exitStatus"] = exit_status_json(snap.exit_code, snap.signal.as_deref());
        }
        Ok(out)
    }
}

fn exit_status_json(code: Option<i32>, signal: Option<&str>) -> Value {
    let mut m = serde_json::Map::new();
    if let Some(c) = code {
        m.insert("exitCode".into(), json!(c));
    }
    if let Some(s) = signal {
        m.insert("signal".into(), json!(s));
    }
    Value::Object(m)
}

/// Tail of the PTY buffer for the tasks panel's exit-code reading (a search
/// that matched nothing prints nothing; a shell complaint prints itself).
/// Char-boundary safe — a mid-codepoint slice panics the app on send.
fn output_tail_json(output: &str) -> Value {
    const TAIL: usize = 2_000;
    if output.len() <= TAIL {
        return json!(output);
    }
    let mut start = output.len() - TAIL;
    while start > 0 && !output.is_char_boundary(start) {
        start -= 1;
    }
    json!(&output[start..])
}

fn spawn_reader<R: Read + Send + 'static>(
    mut reader: R,
    terminal: Arc<TerminalInstance>,
    readers_done: Arc<Mutex<u8>>,
) {
    thread::spawn(move || {
        let mut buf = [0_u8; 4096];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    if !pending.is_empty() {
                        terminal.append_output(&decode_pty_bytes(&pending));
                        pending.clear();
                    }
                    break;
                }
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    drain_pty_pending(&mut pending, |text| terminal.append_output(text));
                }
                Err(_) => break,
            }
        }
        if let Ok(mut n) = readers_done.lock() {
            *n = n.saturating_add(1);
        }
    });
}

/// Shift-JIS / CP932 lead byte. A lone lead at the end of a chunk must wait.
fn is_dbcs_lead(b: u8) -> bool {
    (0x81..=0x9F).contains(&b) || (0xE0..=0xFC).contains(&b)
}

/// Decode PTY bytes that may be UTF-8 or the Windows ANSI/OEM page (CP932).
fn decode_pty_bytes(bytes: &[u8]) -> String {
    crate::process_util::decode_process_bytes(bytes)
}

/// Emit complete decoded text from `pending`, leaving an incomplete trailing
/// UTF-8 / DBCS sequence in the buffer.
fn drain_pty_pending(pending: &mut Vec<u8>, emit: impl FnMut(&str)) {
    drain_pty_pending_with(pending, decode_pty_bytes, emit);
}

fn drain_pty_pending_with(
    pending: &mut Vec<u8>,
    mut decode: impl FnMut(&[u8]) -> String,
    mut emit: impl FnMut(&str),
) {
    loop {
        if pending.is_empty() {
            return;
        }
        match std::str::from_utf8(pending) {
            Ok(text) => {
                if !text.is_empty() {
                    emit(text);
                }
                pending.clear();
                return;
            }
            Err(err) => {
                let valid = err.valid_up_to();
                if valid > 0 {
                    if let Ok(text) = std::str::from_utf8(&pending[..valid]) {
                        if !text.is_empty() {
                            emit(text);
                        }
                    }
                    pending.drain(..valid);
                    continue;
                }
                // Incomplete UTF-8 at the end — wait for more bytes.
                if err.error_len().is_none() {
                    return;
                }
                // Complete invalid UTF-8. Japanese cmd.exe errors are CP932
                // (`ファイル名、ディレクトリ名…`). A lone lead byte is an
                // incomplete pair — wait rather than lossy-replace it.
                if pending.len() == 1 && is_dbcs_lead(pending[0]) {
                    return;
                }
                // Remaining bytes are CP932 pairs (ASCII already drained as
                // UTF-8). Odd length + trailing lead = truncated pair.
                let keep_lead =
                    pending.len() % 2 == 1 && pending.last().copied().is_some_and(is_dbcs_lead);
                let take = if keep_lead {
                    pending.len() - 1
                } else {
                    pending.len()
                };
                if take == 0 {
                    return;
                }
                let text = decode(&pending[..take]);
                if !text.is_empty() {
                    emit(&text);
                }
                pending.drain(..take);
                return;
            }
        }
    }
}

/// Shared terminal host for all ACP sessions.
pub struct TerminalRuntime {
    terminals: Mutex<HashMap<String, Arc<TerminalInstance>>>,
    /// Marionette UI session id → default cwd when agent omits cwd.
    session_cwd: Mutex<HashMap<String, PathBuf>>,
    next_id: AtomicU64,
}

impl Default for TerminalRuntime {
    fn default() -> Self {
        Self {
            terminals: Mutex::new(HashMap::new()),
            session_cwd: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }
}

impl TerminalRuntime {
    pub fn set_session_cwd(&self, marionette_session_id: &str, cwd: PathBuf) {
        if let Ok(mut map) = self.session_cwd.lock() {
            map.insert(marionette_session_id.to_string(), cwd);
        }
    }

    pub fn clear_session(&self, marionette_session_id: &str) {
        if let Ok(mut map) = self.session_cwd.lock() {
            map.remove(marionette_session_id);
        }
        // Agent-local session ids can repeat across processes. Retire
        // commands by their owning Marionette conversation only.
        let removed: Vec<Arc<TerminalInstance>> = {
            let Ok(mut map) = self.terminals.lock() else {
                return;
            };
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, t)| t.marionette_session_id == marionette_session_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter().filter_map(|id| map.remove(&id)).collect()
        };
        for term in removed {
            let _ = term.kill_command();
        }
    }

    pub fn handle(
        &self,
        method: &str,
        params: &Value,
        marionette_session_id: &str,
        fallback_agent_session_id: Option<&str>,
        active: impl Fn() -> bool,
    ) -> Result<Value, TerminalError> {
        if method == "terminal/create" {
            if !active() {
                return Err(TerminalError::InvalidParams(
                    "terminal owner has stopped".into(),
                ));
            }
            return self.create(
                params,
                marionette_session_id,
                fallback_agent_session_id,
                active,
            );
        }
        // Agent ids alone are not globally unique. Retain the exact
        // instance through lookup, wait, stop and release.
        let id = params
            .get("terminalId")
            .or_else(|| params.get("terminal_id"))
            .and_then(Value::as_str)
            .ok_or_else(|| {
                TerminalError::InvalidParams("terminal request requires terminalId".into())
            })?;
        let agent_id = params
            .get("sessionId")
            .or_else(|| params.get("session_id"))
            .and_then(Value::as_str);
        let term = {
            let map = self
                .terminals
                .lock()
                .map_err(|_| TerminalError::Internal("terminals lock poisoned".into()))?;
            map.get(id)
                .filter(|term| {
                    active()
                        && term.marionette_session_id == marionette_session_id
                        && agent_id.map_or(true, |agent| agent == term.agent_session_id)
                })
                .cloned()
                .ok_or_else(|| {
                    TerminalError::InvalidParams(format!(
                        "terminal {id} not found in this conversation"
                    ))
                })?
        };
        match method {
            "terminal/output" => term.snapshot_json(),
            "terminal/wait_for_exit" => {
                let (code, signal) = term.wait_for_exit()?;
                Ok(json!({ "exitStatus": exit_status_json(code, signal.as_deref()) }))
            }
            "terminal/kill" | "terminal/release" => {
                term.kill_command()?;
                if method == "terminal/release" {
                    let mut map = self
                        .terminals
                        .lock()
                        .map_err(|_| TerminalError::Internal("terminals lock poisoned".into()))?;
                    if map
                        .get(id)
                        .is_some_and(|current| Arc::ptr_eq(current, &term))
                    {
                        map.remove(id);
                    }
                }
                Ok(json!({}))
            }
            other => Err(TerminalError::InvalidParams(format!(
                "unknown terminal method: {other}"
            ))),
        }
    }

    // A snapshot may wait briefly for final output. Do not keep the global
    // registry locked while waiting on any individual command.
    fn snapshots(
        &self,
        render: impl Fn(&str, &TerminalInstance, &TerminalSnapshot) -> Value,
    ) -> Result<Vec<Value>, String> {
        let mut entries: Vec<_> = self
            .terminals
            .lock()
            .map_err(|_| "terminals lock poisoned".to_owned())?
            .iter()
            .map(|(id, term)| (id.clone(), Arc::clone(term)))
            .collect();
        entries
            .sort_by(|(a, x), (b, y)| x.created_at_ms.cmp(&y.created_at_ms).then_with(|| a.cmp(b)));
        entries
            .into_iter()
            .map(|(id, term)| {
                term.refresh_exit_status()
                    .map_err(|e| e.message().to_owned())?;
                let snap = term
                    .snapshot
                    .lock()
                    .map_err(|_| "terminal snapshot lock poisoned".to_owned())?;
                Ok(render(&id, &term, &snap))
            })
            .collect()
    }

    /// A project review only needs liveness. Do not collect command lines or
    /// output, and never wait on terminals owned by an unrelated project.
    pub(crate) fn any_running(&self, owners: &std::collections::HashSet<&str>) -> Result<bool, String> {
        let entries: Vec<_> = self.terminals.lock()
            .map_err(|_| "terminals lock poisoned".to_owned())?
            .values()
            .filter(|t| owners.contains(t.marionette_session_id.as_str()))
            .cloned()
            .collect();
        for term in entries {
            term.refresh_exit_status().map_err(|e| e.message().to_owned())?;
            let state = term.snapshot.lock().map_err(|_| "terminal snapshot lock poisoned".to_owned())?;
            if state.exit_code.is_none() && state.signal.is_none() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Retain exit status through a user Stop until release or history trimming.
    pub fn list_running(&self) -> Result<Vec<Value>, String> {
        self.snapshots(|id, term, snap| {
            let exited = snap.exit_code.is_some() || snap.signal.is_some();
            let mut row = json!({
                "terminalId": id,
                "sessionId": term.marionette_session_id,
                "command": term.command,
                "running": !exited,
                "startedAtMs": term.created_at_ms,
                "outputTail": output_tail_json(&snap.output),
            });
            if exited {
                row["exitStatus"] = exit_status_json(snap.exit_code, snap.signal.as_deref());
            }
            row
        })
    }

    /// Bounded tails for the dev-server watcher, separate from the task list.
    pub fn output_snapshots(&self) -> Result<Vec<Value>, String> {
        const TAIL_BYTES: usize = 64 * 1024;
        self.snapshots(|id, term, snap| {
            let mut start = snap.output.len().saturating_sub(TAIL_BYTES);
            while start < snap.output.len() && !snap.output.is_char_boundary(start) {
                start += 1;
            }
            json!({
                "terminalId": id,
                "sessionId": term.marionette_session_id,
                "running": snap.exit_code.is_none() && snap.signal.is_none(),
                "output": &snap.output[start..],
            })
        })
    }

    fn create(
        &self,
        params: &Value,
        marionette_session_id: &str,
        fallback_agent_session_id: Option<&str>,
        active: impl Fn() -> bool,
    ) -> Result<Value, TerminalError> {
        let command = params
            .get("command")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                TerminalError::InvalidParams("terminal/create requires a non-empty command".into())
            })?;

        let args: Vec<String> = params
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        let agent_session_id = params
            .get("sessionId")
            .or_else(|| params.get("session_id"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| fallback_agent_session_id.map(str::to_string))
            .unwrap_or_else(|| marionette_session_id.to_string());

        let output_limit = params
            .get("outputByteLimit")
            .or_else(|| params.get("output_byte_limit"))
            .and_then(Value::as_u64)
            .map(|n| (n as usize).min(MAX_OUTPUT_BYTE_LIMIT))
            .unwrap_or(DEFAULT_OUTPUT_BYTE_LIMIT);
        if output_limit == 0 {
            return Err(TerminalError::InvalidParams(
                "terminal/create outputByteLimit must be greater than 0".into(),
            ));
        }

        let cwd = resolve_cwd(params, &self.session_cwd, marionette_session_id)?;

        let mut child = match spawn_command(command, &args, cwd.as_deref(), params) {
            Ok(c) => c,
            Err(err) if args.is_empty() && command.contains(char::is_whitespace) => {
                // Codeg: agents sometimes pass a full shell line in `command`.
                spawn_shell_line(command, cwd.as_deref(), params).map_err(|e| {
                    TerminalError::Internal(format!(
                        "failed to spawn terminal command {command}: {err}; shell fallback: {e}"
                    ))
                })?
            }
            Err(err) => {
                return Err(TerminalError::Internal(format!(
                    "failed to spawn terminal command {command}: {err}"
                )));
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let command_display = if args.is_empty() {
            command.to_string()
        } else {
            format!("{command} {}", args.join(" "))
        };
        let terminal = Arc::new(TerminalInstance::new(
            agent_session_id,
            marionette_session_id.to_string(),
            command_display,
            output_limit,
            child,
        ));
        let readers_done = Arc::clone(&terminal.readers_done);
        // Initialize before spawning a reader that could finish immediately.
        if let Ok(mut n) = readers_done.lock() {
            *n = u8::from(stdout.is_none()) + u8::from(stderr.is_none());
        }
        if let Some(out) = stdout {
            spawn_reader(out, Arc::clone(&terminal), Arc::clone(&readers_done));
        }
        if let Some(err) = stderr {
            spawn_reader(err, Arc::clone(&terminal), Arc::clone(&readers_done));
        }

        let id_num = self.next_id.fetch_add(1, Ordering::Relaxed);
        let terminal_id = format!("term_{}_{id_num}", crate::acp::run_id());
        {
            let Ok(mut map) = self.terminals.lock() else {
                let _ = terminal.kill_command();
                return Err(TerminalError::Internal("terminals lock poisoned".into()));
            };
            // Stop marks the process before taking this same lock. A late
            // creation must reap its own command instead of orphaning it.
            if !active() {
                drop(map);
                terminal.kill_command()?;
                return Err(TerminalError::InvalidParams(
                    "terminal owner has stopped".into(),
                ));
            }
            // Prune oldest exited terminals for this session if past cap so
            // long coding sessions do not accumulate tens of MB of exited logs.
            let mut exited: Vec<(u64, String)> = map
                .iter()
                .filter(|(_, t)| {
                    t.marionette_session_id == marionette_session_id
                        && t.snapshot
                            .lock()
                            .map(|s| s.exit_code.is_some() || s.signal.is_some())
                            .unwrap_or(false)
                })
                .map(|(id, t)| (t.created_at_ms, id.clone()))
                .collect();
            if exited.len() >= MAX_EXITED_TERMINALS_PER_SESSION {
                exited.sort_by_key(|(ts, _)| *ts);
                let drop_count = exited.len() + 1 - MAX_EXITED_TERMINALS_PER_SESSION;
                for (_, old_id) in exited.into_iter().take(drop_count) {
                    map.remove(&old_id);
                }
            }
            map.insert(terminal_id.clone(), terminal);
        }

        Ok(json!({ "terminalId": terminal_id }))
    }
}

fn resolve_cwd(
    params: &Value,
    session_cwd: &Mutex<HashMap<String, PathBuf>>,
    marionette_session_id: &str,
) -> Result<Option<PathBuf>, TerminalError> {
    if let Some(cwd) = params
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let path = PathBuf::from(cwd);
        if !path.is_absolute() {
            return Err(TerminalError::InvalidParams(
                "terminal/create requires an absolute cwd when provided".into(),
            ));
        }
        return Ok(Some(path));
    }
    let fallback = session_cwd
        .lock()
        .ok()
        .and_then(|m| m.get(marionette_session_id).cloned())
        .filter(|p| p.is_dir());
    Ok(fallback)
}

fn apply_env(cmd: &mut Command, params: &Value) {
    if let Some(env) = params.get("env").and_then(Value::as_array) {
        for item in env {
            let name = item
                .get("name")
                .or_else(|| item.get("key"))
                .and_then(Value::as_str);
            let value = item.get("value").and_then(Value::as_str);
            if let (Some(n), Some(v)) = (name, value) {
                cmd.env(n, v);
            }
        }
    }
    // Also accept object form { "KEY": "val" }
    if let Some(obj) = params.get("env").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                cmd.env(k, s);
            }
        }
    }
}

fn configure_stdio(cmd: &mut Command, cwd: Option<&Path>) {
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn spawn_command(
    command: &str,
    args: &[String],
    cwd: Option<&Path>,
    params: &Value,
) -> Result<Child, std::io::Error> {
    // Prefer PATH resolution helpers for Windows npm shims when no args look shell-like.
    let mut cmd = if args.is_empty() && !command.contains(char::is_whitespace) {
        match crate::process_util::resolve_spawn_command(command) {
            Ok(resolved) => {
                let mut c = Command::new(&resolved.program);
                resolved.apply_to(&mut c);
                c
            }
            Err(_) => Command::new(command),
        }
    } else {
        let mut c = Command::new(command);
        c.args(args);
        c
    };
    configure_stdio(&mut cmd, cwd);
    apply_env(&mut cmd, params);
    cmd.spawn()
}

fn spawn_shell_line(
    line: &str,
    cwd: Option<&Path>,
    params: &Value,
) -> Result<Child, std::io::Error> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd.exe");
        cmd.arg("/C").arg(line);
        configure_stdio(&mut cmd, cwd);
        apply_env(&mut cmd, params);
        cmd.spawn()
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg(line);
        configure_stdio(&mut cmd, cwd);
        apply_env(&mut cmd, params);
        cmd.spawn()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn quiet_command(rt: &TerminalRuntime, owner: &str) -> String {
        #[cfg(windows)]
        let (command, args) = (
            "powershell.exe",
            json!([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Sleep -Seconds 12"
            ]),
        );
        #[cfg(not(windows))]
        let (command, args) = ("sleep", json!(["12"]));
        let created = rt
            .handle(
                "terminal/create",
                &json!({ "sessionId":"local-1", "command":command, "args":args }),
                owner,
                Some("local-1"),
                || true,
            )
            .unwrap();
        created["terminalId"].as_str().unwrap().to_owned()
    }

    #[test]
    fn separate_conversations_can_have_the_same_agent_local_id() {
        let rt = TerminalRuntime::default();
        let first = quiet_command(&rt, "a");
        let second = quiet_command(&rt, "b");
        assert_ne!(first, second);
        // Same sequence as closing one conversation.
        rt.clear_session("a");
        let rows = rt.list_running().unwrap();
        rt.clear_session("b");
        assert_eq!(
            rows.len(),
            1,
            "the second conversation still owns its command"
        );
        assert_eq!(rows[0]["terminalId"], second);
        assert_eq!(rows[0]["running"], true);
        assert_eq!(rows[0]["outputTail"], "");
    }

    #[test]
    fn stopping_a_replaced_command_does_not_touch_the_new_one() {
        let rt = TerminalRuntime::default();
        let old = quiet_command(&rt, "a");
        rt.clear_session("a");
        let id = quiet_command(&rt, "a");
        assert_ne!(old, id);
        let current = json!({"terminalId": id});
        let previous = json!({"terminalId": old});
        for method in [
            "terminal/output",
            "terminal/wait_for_exit",
            "terminal/kill",
            "terminal/release",
        ] {
            assert!(rt.handle(method, &previous, "a", None, || true).is_err());
            assert!(rt.handle(method, &current, "b", None, || true).is_err());
            assert!(rt.handle(method, &current, "a", None, || false).is_err());
        }
        let other = json!({"terminal_id": id, "session_id": "another-agent"});
        assert!(rt
            .handle("terminal/release", &other, "a", None, || true)
            .is_err());
        let rows = rt.list_running().unwrap();
        rt.handle("terminal/kill", &current, "a", None, || true)
            .unwrap();
        let stopped = rt
            .handle("terminal/wait_for_exit", &current, "a", None, || true)
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["running"], true);
        assert!(
            stopped["exitStatus"]["exitCode"].is_number()
                || stopped["exitStatus"]["signal"].is_string()
        );
        assert_eq!(rt.list_running().unwrap()[0]["running"], false);
        rt.clear_session("a");
    }

    #[test]
    fn a_command_finishing_startup_after_stop_is_not_registered() {
        use std::cell::Cell;
        let rt = TerminalRuntime::default();
        let active = Cell::new(true);
        #[cfg(windows)]
        let args = json!({"command":"cmd.exe","args":["/D","/C","echo hello"]});
        #[cfg(not(windows))]
        let args = json!({"command":"echo","args":["hello"]});
        let result = rt.handle("terminal/create", &args, "late", None, || {
            active.replace(false)
        });
        assert!(matches!(result, Err(TerminalError::InvalidParams(_))));
        assert!(rt.list_running().unwrap().is_empty());
    }

    #[test]
    fn pruning_old_commands_preserves_a_quiet_command_and_its_owner() {
        let rt = TerminalRuntime::default();
        let quiet = quiet_command(&rt, "a");
        #[cfg(windows)]
        let command = json!({"command":"cmd.exe","args":["/D","/C","echo done"]});
        #[cfg(not(windows))]
        let command = json!({"command":"echo","args":["done"]});
        for _ in 0..MAX_EXITED_TERMINALS_PER_SESSION + 3 {
            let created = rt
                .handle("terminal/create", &command, "a", None, || true)
                .unwrap();
            let result = rt
                .handle("terminal/wait_for_exit", &created, "a", None, || true)
                .unwrap();
            assert_eq!(result["exitStatus"]["exitCode"], 0);
        }
        let rows = rt.list_running().unwrap();
        let tails = rt.output_snapshots().unwrap();
        assert!(rt.any_running(&["a"].into_iter().collect()).unwrap());
        assert!(!rt.any_running(&["b"].into_iter().collect()).unwrap());
        rt.clear_session("a");
        assert!(!rt.any_running(&["a"].into_iter().collect()).unwrap());
        assert_eq!(rows.len(), MAX_EXITED_TERMINALS_PER_SESSION + 1);
        assert_eq!(rows.iter().filter(|r| r["running"] == true).count(), 1);
        assert!(rows
            .iter()
            .any(|r| r["terminalId"] == quiet && r["running"] == true && r["outputTail"] == ""));
        assert!(tails
            .iter()
            .any(|r| r["terminalId"] == quiet && r["running"] == true));
        assert!(rt.list_running().unwrap().is_empty());
    }

    #[test]
    fn create_echo_and_wait() {
        let rt = TerminalRuntime::default();
        let sid = "ui-sess";
        rt.set_session_cwd(sid, std::env::temp_dir());

        #[cfg(windows)]
        let command = "cmd.exe";
        #[cfg(windows)]
        let args = json!(["/C", "echo hello-marionette"]);
        #[cfg(not(windows))]
        let command = "echo";
        #[cfg(not(windows))]
        let args = json!(["hello-marionette"]);

        let created = rt
            .handle(
                "terminal/create",
                &json!({
                    "sessionId": "agent-1",
                    "command": command,
                    "args": args,
                }),
                sid,
                Some("agent-1"),
                || true,
            )
            .expect("create");
        let term_id = created["terminalId"].as_str().expect("id");

        let waited = rt
            .handle(
                "terminal/wait_for_exit",
                &json!({ "sessionId": "agent-1", "terminalId": term_id }),
                sid,
                None,
                || true,
            )
            .expect("wait");
        assert!(waited["exitStatus"]["exitCode"].as_i64().is_some());

        let out = rt
            .handle(
                "terminal/output",
                &json!({ "sessionId": "agent-1", "terminalId": term_id }),
                sid,
                None,
                || true,
            )
            .expect("output");
        let text = out["output"].as_str().unwrap_or("");
        assert!(text.contains("hello-marionette"), "output was: {text:?}");

        let _ = rt.handle(
            "terminal/release",
            &json!({ "sessionId": "agent-1", "terminalId": term_id }),
            sid,
            None,
            || true,
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn drain_pty_pending_decodes_cp932_filename_error() {
        // CP932 for ファイル (the start of the Japanese "filename syntax" error).
        let mut pending = vec![0x83, 0x74, 0x83, 0x40, 0x83, 0x43];
        let mut out = String::new();
        drain_pty_pending_with(
            &mut pending,
            |bytes| crate::process_util::decode_windows_code_page(bytes, 932).unwrap_or_default(),
            |t| out.push_str(t),
        );
        assert!(
            out.contains("ファイ"),
            "expected CP932 ファイ, got {out:?} pending={pending:?}"
        );
        assert!(pending.is_empty(), "complete CP932 should drain");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn drain_pty_pending_does_not_split_a_cp932_pair_on_trail_in_lead_range() {
        // ル = 83 8B. Trail 0x8B is also a lead-range byte — must still decode
        // the complete pair, not hold the trail for the next chunk.
        let mut pending = vec![0x83, 0x8B];
        let mut out = String::new();
        drain_pty_pending_with(
            &mut pending,
            |bytes| crate::process_util::decode_windows_code_page(bytes, 932).unwrap_or_default(),
            |t| out.push_str(t),
        );
        assert!(out.contains("ル"), "expected ル, got {out:?}");
        assert!(pending.is_empty());
    }

    #[test]
    fn drain_pty_pending_holds_a_trailing_dbcs_lead() {
        let mut pending = vec![0x83];
        let mut out = String::new();
        drain_pty_pending(&mut pending, |t| out.push_str(t));
        assert!(out.is_empty(), "must not emit a lone lead as U+FFFD");
        assert_eq!(pending, vec![0x83]);
    }

    #[test]
    fn drain_pty_pending_keeps_utf8() {
        let mut pending = "hello 人质".as_bytes().to_vec();
        let mut out = String::new();
        drain_pty_pending(&mut pending, |t| out.push_str(t));
        assert_eq!(out, "hello 人质");
        assert!(pending.is_empty());
    }

    /// Regression for the close-freeze deadlock: wait_for_exit used to block
    /// in `child.wait()` while holding the `child` lock, so the shutdown-path
    /// kill_command (main thread) deadlocked on that lock whenever an agent
    /// left a `terminal/wait_for_exit` pending. Kill must proceed while a
    /// waiter is parked, and the waiter must report the kill's status.
    #[test]
    fn kill_proceeds_while_wait_for_exit_is_parked() {
        let mut cmd = Command::new(if cfg!(windows) { "cmd" } else { "sh" });
        if cfg!(windows) {
            cmd.args(["/C", "ping -n 30 127.0.0.1 > nul"]);
        } else {
            cmd.arg("-c").arg("sleep 30");
        }
        let child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn long-running child");
        let term = Arc::new(TerminalInstance::new(
            "agent-wait-kill-test".to_string(),
            "ui-session-wait-kill-test".to_string(),
            "ping-test".to_string(),
            DEFAULT_OUTPUT_BYTE_LIMIT,
            child,
        ));

        let waiter_term = Arc::clone(&term);
        let waiter = thread::spawn(move || waiter_term.wait_for_exit());

        // Park the waiter, then act as the close path: kill from this thread
        // while the waiter holds nothing we need.
        thread::sleep(Duration::from_millis(150));
        let started = std::time::Instant::now();
        term.kill_command().expect("kill must not deadlock");
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "kill_command blocked behind a parked wait_for_exit"
        );

        let (code, signal) = waiter
            .join()
            .expect("waiter thread must not panic")
            .expect("wait_for_exit succeeds after kill");
        if cfg!(windows) {
            assert_eq!(code, Some(1), "TerminateProcess exits with code 1");
        } else {
            assert!(code.is_none() && signal.is_some(), "killed by signal");
        }
    }
}
