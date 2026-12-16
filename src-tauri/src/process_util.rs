//! Resolve agent CLIs on Windows (npm shims, missing PATH, .cmd wrappers).
//!
//! GUI apps often inherit a thinner PATH than an interactive shell. Prefer
//! absolute paths and `node + script.js` over `cmd /C *.cmd` so install/update
//! works the same on US, JP, CN, etc. Windows machines.

use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// Ceiling for PATH probes (`where.exe` / `which`): a wedged lookup must not
/// stall session start — it sits on the spawn path.
const WHERE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// A spawnable program + optional leading args (e.g. `cmd.exe /C script.cmd`).
#[derive(Clone, Debug)]
pub struct ResolvedCommand {
    pub program: String,
    pub prefix_args: Vec<String>,
    /// Absolute path we resolved (for diagnostics).
    pub resolved_path: String,
}

impl ResolvedCommand {
    pub fn apply_to(&self, command: &mut Command) {
        command.args(&self.prefix_args);
    }
}

/// Keep a background child from opening a console window.
///
/// Marionette is a windowed program with no console to inherit, so Windows gives
/// every console child (git, node, `cmd /C …`) a visible one unless told not to.
pub fn hide_console(command: &mut Command) -> &mut Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Resolve `command` to something `std::process::Command` can spawn on this OS.
pub fn resolve_spawn_command(command: &str) -> Result<ResolvedCommand, String> {
    let command = command.trim();
    if command.is_empty() {
        return Err("Agent command is empty".to_string());
    }

    // Absolute / relative path that already exists
    let as_path = PathBuf::from(command);
    if as_path.is_file() {
        return finalize_path(as_path);
    }

    // Search PATH + npm-ish locations
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut where_cmd = Command::new("where.exe");
        where_cmd.arg(command).creation_flags(CREATE_NO_WINDOW);
        if let Ok(output) = output_with_kill_timeout(where_cmd, WHERE_TIMEOUT) {
            if output.status.success() {
                for line in String::from_utf8_lossy(&output.stdout).lines() {
                    let line = line.trim();
                    if !line.is_empty() {
                        candidates.push(PathBuf::from(line));
                    }
                }
            }
        }
        candidates.extend(windows_extra_candidates(command));
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(output) =
            output_with_kill_timeout(Command::new("which").arg(command), WHERE_TIMEOUT)
        {
            if output.status.success() {
                if let Some(line) = String::from_utf8_lossy(&output.stdout).lines().next() {
                    let line = line.trim();
                    if !line.is_empty() {
                        candidates.push(PathBuf::from(line));
                    }
                }
            }
        }
    }

    // Dedup while preserving order
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|p| seen.insert(p.clone()));

    // Prefer the active `npm prefix -g` bin over a stale earlier PATH hit
    // (custom prefix + leftover %APPDATA%\npm is common on Windows).
    let preferred_bins = active_npm_bin_dirs();
    sort_command_candidates(&mut candidates, &preferred_bins);

    for candidate in candidates {
        if candidate.is_file() {
            if let Ok(resolved) = finalize_path(candidate) {
                return Ok(resolved);
            }
        }
    }

    Err(format!(
        "Command `{command}` was not found. Install it and ensure it is on PATH \
         (on Windows, npm global bin is usually %APPDATA%\\npm)."
    ))
}

/// Every distinct launcher-shaped path for `command` (`.exe` / `.cmd` / `.bat`),
/// across the active npm prefix, PATH and the usual npm locations.
///
/// [`resolve_spawn_command`] deliberately returns **one** candidate, ranked so
/// the active npm prefix wins. That is right for "run this CLI", but wrong for
/// "which install is newest": a stale copy sitting in the npm prefix hides a
/// newer one further down PATH. Callers that must compare (e.g. picking the
/// Codex CLI by version) enumerate here and probe each.
pub fn launcher_candidates(command: &str) -> Vec<String> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    dirs.extend(active_npm_bin_dirs());
    if let Ok(path) = env::var("PATH") {
        dirs.extend(env::split_paths(&path));
    }
    if let Some(appdata) = env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("npm"));
    }

    let mut out: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for dir in dirs {
        // A native binary beats a shell shim in the same directory, so that a
        // tie on version resolves to the more spawnable file.
        for ext in ["exe", "cmd", "bat"] {
            let candidate = dir.join(format!("{command}.{ext}"));
            if !candidate.is_file() {
                continue;
            }
            let text = strip_extended_prefix(&candidate.to_string_lossy());
            if seen.insert(text.clone()) {
                out.push(text);
            }
        }
    }
    out
}

/// PATH lookup used by the settings "test agent command" UI.
pub fn resolve_command_display_path(command: &str) -> Result<Option<String>, String> {
    match resolve_spawn_command(command) {
        Ok(resolved) => Ok(Some(resolved.resolved_path)),
        Err(_) => Ok(None),
    }
}

/// Resolve `npm` as `node path\to\npm-cli.js` (never `cmd /C npm.cmd`).
///
/// The GUI-update path must not depend on shell quoting or locale-specific
/// `cmd.exe` errors. Running the CLI entry through Node is stable worldwide.
pub fn resolve_npm_for_install() -> Result<ResolvedCommand, String> {
    if let Some(resolved) = resolve_npm_via_node_cli() {
        return Ok(resolved);
    }
    // Fall back to the general resolver (may still land on npm.cmd).
    resolve_spawn_command("npm").map_err(|error| {
        format!(
            "`npm` not found — install Node.js from https://nodejs.org and restart Marionette ({error})"
        )
    })
}

/// Prepend Node's directory (+ npm global bin) so child tools npm spawns can find `node`.
pub fn env_path_with_node_bins(node_program: &str) -> OsString {
    let mut prepend: Vec<PathBuf> = Vec::new();
    if let Some(dir) = Path::new(node_program).parent() {
        prepend.push(dir.to_path_buf());
    }
    // Active `npm prefix -g` first — that is where `npm install -g` writes.
    prepend.extend(active_npm_bin_dirs());
    if let Some(appdata) = env::var_os("APPDATA") {
        prepend.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        prepend.push(PathBuf::from(local).join("npm"));
    }

    let current = env::var_os("PATH").unwrap_or_default();
    let mut parts: Vec<PathBuf> = prepend;
    parts.extend(env::split_paths(&current));

    // Dedup while preserving order
    let mut seen = std::collections::HashSet::new();
    parts.retain(|p| seen.insert(p.clone()));

    env::join_paths(parts).unwrap_or(current)
}

/// Parse a `prefix=…` line from a user/global `.npmrc` (comments / blanks ignored).
fn parse_npmrc_prefix(text: &str) -> Option<PathBuf> {
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if key.trim().eq_ignore_ascii_case("prefix") {
            let value = value.trim().trim_matches('"').trim_matches('\'');
            if !value.is_empty() {
                return Some(PathBuf::from(value));
            }
        }
    }
    None
}

/// Directories `npm install -g` currently writes shims into (Windows: the prefix itself).
fn active_npm_bin_dirs() -> Vec<PathBuf> {
    static CACHED: OnceLock<Vec<PathBuf>> = OnceLock::new();
    CACHED
        .get_or_init(|| {
            let mut dirs = Vec::new();
            if let Some(prefix) = discover_npm_prefix() {
                dirs.push(prefix);
            }
            dirs
        })
        .clone()
}

fn discover_npm_prefix() -> Option<PathBuf> {
    // Env wins (matches npm's own resolution order for npm_config_*).
    for key in ["npm_config_prefix", "NPM_CONFIG_PREFIX"] {
        if let Ok(value) = env::var(key) {
            let value = value.trim();
            if !value.is_empty() {
                return Some(PathBuf::from(value));
            }
        }
    }
    let home = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"))?;
    let npmrc = PathBuf::from(home).join(".npmrc");
    let text = std::fs::read_to_string(npmrc).ok()?;
    parse_npmrc_prefix(&text)
}

/// Sort so active npm-prefix hits beat stale PATH duplicates, then by shim quality.
fn sort_command_candidates(candidates: &mut [PathBuf], preferred_bins: &[PathBuf]) {
    candidates.sort_by_key(|p| {
        let under_preferred = preferred_bins.iter().any(|bin| path_is_under(p, bin));
        (if under_preferred { 0 } else { 1 }, rank_candidate(p))
    });
}

fn path_is_under(path: &Path, parent: &Path) -> bool {
    let path = normalize_for_compare(path);
    let parent = normalize_for_compare(parent);
    path.starts_with(&parent)
}

fn normalize_for_compare(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    let stripped = raw
        .strip_prefix(r"\\?\")
        .unwrap_or(raw.as_ref())
        .replace('/', "\\");
    #[cfg(windows)]
    {
        PathBuf::from(stripped.to_ascii_lowercase())
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(stripped)
    }
}

/// Decode subprocess stdout/stderr that may be UTF-8 or the Windows ANSI code page.
///
/// Japanese/Chinese Windows often emit Shift-JIS (CP932) from `cmd`/`npm` — treating
/// that as UTF-8 produces the classic mojibake users report as "乱码".
pub fn decode_process_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(text) = decode_windows_ansi(bytes) {
            return text;
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

/// Turn common localized Windows "command not found" lines into a clear English tip.
pub fn humanize_install_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    // EN: "is not recognized as an internal or external command"
    // JP: "は、内部コマンドまたは外部コマンド、…として認識されていません"
    // CN: "不是内部或外部命令"
    let not_recognized = lower.contains("is not recognized as an internal or external command")
        || raw.contains("認識されていません")
        || raw.contains("认识")
        || raw.contains("不是内部或外部命令")
        || raw.contains("не является внутренней или внешней")
        || raw.contains("не распознано");
    if not_recognized {
        return format!(
            "{raw}\n\n\
             Tip: Marionette could not run a Node/npm helper (often a PATH issue when the app is \
             started from the desktop). Install Node.js LTS, ensure `node` and `npm` work in a new \
             terminal, then fully quit and reopen Marionette."
        );
    }
    if lower.contains("eperm") || lower.contains("operation not permitted") {
        return format!(
            "{raw}\n\n\
             Tip: a running agent binary is locked. Stop that agent in Marionette (or end \
             `claude.exe` / the agent process in Task Manager), then update again."
        );
    }
    raw.to_string()
}

fn resolve_npm_via_node_cli() -> Option<ResolvedCommand> {
    let node = resolve_node_program()?;
    let node_dir = Path::new(&node).parent()?;
    let cli = node_dir
        .join("node_modules")
        .join("npm")
        .join("bin")
        .join("npm-cli.js");
    if !cli.is_file() {
        return None;
    }
    let cli_str = strip_extended_prefix(&cli.canonicalize().unwrap_or(cli).to_string_lossy());
    Some(ResolvedCommand {
        program: node,
        prefix_args: vec![cli_str.clone()],
        resolved_path: cli_str,
    })
}

fn resolve_node_program() -> Option<String> {
    if let Ok(resolved) = resolve_spawn_command("node") {
        // Prefer a real node.exe, not a weird wrapper with prefix args.
        if resolved.prefix_args.is_empty() {
            return Some(resolved.program);
        }
    }
    for candidate in node_install_candidates() {
        if candidate.is_file() {
            return Some(strip_extended_prefix(
                &candidate
                    .canonicalize()
                    .unwrap_or(candidate)
                    .to_string_lossy(),
            ));
        }
    }
    None
}

fn node_install_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut push_node = |dir: PathBuf| {
        out.push(dir.join("node.exe"));
        out.push(dir.join("node"));
    };

    for key in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Ok(root) = env::var(key) {
            push_node(PathBuf::from(&root).join("nodejs"));
            push_node(PathBuf::from(&root).join("Programs").join("nodejs"));
            push_node(PathBuf::from(&root).join("Programs").join("node"));
        }
    }
    if let Ok(home) = env::var("USERPROFILE") {
        let home = PathBuf::from(home);
        push_node(
            home.join("scoop")
                .join("apps")
                .join("nodejs")
                .join("current"),
        );
        push_node(
            home.join("scoop")
                .join("apps")
                .join("nodejs-lts")
                .join("current"),
        );
        push_node(
            home.join("AppData")
                .join("Roaming")
                .join("fnm")
                .join("aliases")
                .join("default"),
        );
    }
    if let Ok(volta) = env::var("VOLTA_HOME") {
        push_node(PathBuf::from(volta).join("bin"));
    }
    if let Ok(nvm) = env::var("NVM_SYMLINK") {
        push_node(PathBuf::from(nvm));
    }
    if let Ok(nvm_home) = env::var("NVM_HOME") {
        // nvm-windows: NVM_HOME holds versions; active one is NVM_SYMLINK — still scan latest.
        if let Ok(entries) = std::fs::read_dir(nvm_home) {
            let mut versions: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.is_dir())
                .collect();
            versions.sort();
            if let Some(last) = versions.pop() {
                push_node(last);
            }
        }
    }
    if let Ok(fnm) = env::var("FNM_MULTISHELL_PATH") {
        push_node(PathBuf::from(fnm));
    }
    out
}

fn strip_extended_prefix(path: &str) -> String {
    path.trim_start_matches(r"\\?\").to_string()
}

#[cfg(target_os = "windows")]
fn decode_windows_ansi(bytes: &[u8]) -> Option<String> {
    use windows_sys::Win32::Globalization::{CP_ACP, CP_OEMCP};

    for cp in [CP_ACP, CP_OEMCP] {
        if let Some(text) = decode_windows_code_page(bytes, cp) {
            return Some(text);
        }
    }
    None
}

/// Decode one explicit Windows code page. Tests use this with CP932 so their
/// result does not depend on the machine running them (for example CP936 here).
#[cfg(target_os = "windows")]
pub(crate) fn decode_windows_code_page(bytes: &[u8], cp: u32) -> Option<String> {
    use windows_sys::Win32::Globalization::{MultiByteToWideChar, MB_ERR_INVALID_CHARS};

    let needed = unsafe {
        MultiByteToWideChar(
            cp,
            MB_ERR_INVALID_CHARS,
            bytes.as_ptr(),
            bytes.len() as i32,
            std::ptr::null_mut(),
            0,
        )
    };
    if needed <= 0 {
        return None;
    }
    let mut wide = vec![0u16; needed as usize];
    let written = unsafe {
        MultiByteToWideChar(
            cp,
            MB_ERR_INVALID_CHARS,
            bytes.as_ptr(),
            bytes.len() as i32,
            wide.as_mut_ptr(),
            needed,
        )
    };
    if written <= 0 {
        return None;
    }
    wide.truncate(written as usize);
    Some(String::from_utf16_lossy(&wide))
}

/// Prefer a globally-installed ACP binary over slow `npx -y …` cold starts.
///
/// Example: `npx -y @agentclientprotocol/codex-acp` → `codex-acp` when on PATH.
pub fn prefer_fast_acp_launch(command: &str, args: &[String]) -> (String, Vec<String>) {
    let cmd = command.trim();
    let is_npx = cmd.eq_ignore_ascii_case("npx")
        || cmd.eq_ignore_ascii_case("npx.cmd")
        || cmd.to_ascii_lowercase().ends_with("\\npx.cmd")
        || cmd.to_ascii_lowercase().ends_with("/npx");

    if !is_npx {
        return (command.to_string(), args.to_vec());
    }

    let package = args
        .iter()
        .find(|a| a.contains("agentclientprotocol") || a.ends_with("-acp"))
        .map(|s| s.as_str());

    let candidates: &[&str] = match package {
        Some(p) if p.contains("codex") => &["codex-acp"],
        Some(p) if p.contains("claude") => &["claude-agent-acp", "claude-code-acp"],
        _ => &[],
    };

    for bin in candidates {
        if resolve_spawn_command(bin).is_ok() {
            return ((*bin).to_string(), Vec::new());
        }
    }

    // Keep npx, but drop redundant noise; ensure -y for non-interactive
    let mut next_args = args.to_vec();
    if !next_args.iter().any(|a| a == "-y" || a == "--yes") {
        next_args.insert(0, "-y".to_string());
    }
    (command.to_string(), next_args)
}

fn rank_candidate(path: &Path) -> i32 {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.ends_with(".exe") {
        return 0;
    }
    if name.ends_with(".cmd") || name.ends_with(".bat") {
        return 10;
    }
    if name.ends_with(".ps1") {
        return 50;
    }
    // Extensionless npm shim — often a Unix shell script; worst choice on Windows
    100
}

fn finalize_path(path: PathBuf) -> Result<ResolvedCommand, String> {
    let path = path.canonicalize().unwrap_or(path);
    let path_str = path.to_string_lossy().to_string();
    // Strip Windows \\?\ prefix for friendlier command lines
    let path_str = path_str
        .strip_prefix(r"\\?\")
        .unwrap_or(&path_str)
        .to_string();

    #[cfg(target_os = "windows")]
    {
        let lower = path_str.to_ascii_lowercase();
        if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            // Prefer node + script.js: cmd /C breaks piped stdin for ACP adapters on Windows.
            if let Some(resolved) = unwrap_npm_cmd_to_node(&path) {
                return Ok(resolved);
            }
            // Prefer unwrapping npm .cmd → real .exe when possible
            if let Some(exe) = unwrap_npm_cmd_to_exe(&path) {
                return Ok(ResolvedCommand {
                    program: exe.clone(),
                    prefix_args: Vec::new(),
                    resolved_path: exe,
                });
            }
            // Last resort: cmd /C (may break interactive stdio)
            return Ok(ResolvedCommand {
                program: "cmd.exe".to_string(),
                prefix_args: vec!["/D".into(), "/S".into(), "/C".into(), path_str.clone()],
                resolved_path: path_str,
            });
        }
        if lower.ends_with(".ps1") {
            return Ok(ResolvedCommand {
                program: "powershell.exe".to_string(),
                prefix_args: vec![
                    "-NoProfile".into(),
                    "-ExecutionPolicy".into(),
                    "Bypass".into(),
                    "-File".into(),
                    path_str.clone(),
                ],
                resolved_path: path_str,
            });
        }
        // Extensionless "opencode" shim next to opencode.cmd — try sibling .cmd / real exe
        if path.extension().is_none() {
            let cmd_sibling = path.with_extension("cmd");
            if cmd_sibling.is_file() {
                return finalize_path(cmd_sibling);
            }
            if let Some(exe) = unwrap_npm_shim_dir_to_exe(&path) {
                return Ok(ResolvedCommand {
                    program: exe.clone(),
                    prefix_args: Vec::new(),
                    resolved_path: exe,
                });
            }
        }
    }

    Ok(ResolvedCommand {
        program: path_str.clone(),
        prefix_args: Vec::new(),
        resolved_path: path_str,
    })
}

#[cfg(target_os = "windows")]
fn windows_extra_candidates(command: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let file_names = [
        format!("{command}.exe"),
        format!("{command}.cmd"),
        format!("{command}.bat"),
        command.to_string(),
    ];

    let mut dirs: Vec<PathBuf> = Vec::new();
    // Active npm prefix first so a custom global dir is found even when PATH
    // still lists an older %APPDATA%\npm ahead of it.
    dirs.extend(active_npm_bin_dirs());
    if let Ok(path) = env::var("PATH") {
        for part in env::split_paths(&path) {
            dirs.push(part);
        }
    }
    if let Some(appdata) = env::var_os("APPDATA") {
        dirs.push(PathBuf::from(&appdata).join("npm"));
        // Common npm package binary layouts
        dirs.push(
            PathBuf::from(&appdata)
                .join("npm")
                .join("node_modules")
                .join("opencode-ai")
                .join("bin"),
        );
        dirs.push(
            PathBuf::from(&appdata)
                .join("npm")
                .join("node_modules")
                .join("@anthropic-ai")
                .join("claude-code")
                .join("bin"),
        );
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(&local).join("npm"));
    }
    // User profile npm
    if let Some(home) = env::var_os("USERPROFILE") {
        dirs.push(
            PathBuf::from(&home)
                .join("AppData")
                .join("Roaming")
                .join("npm"),
        );
    }
    // Node install dirs (GUI apps often miss these when User PATH is stale).
    for candidate in node_install_candidates() {
        if let Some(dir) = candidate.parent() {
            dirs.push(dir.to_path_buf());
        }
    }

    for dir in dirs {
        for name in &file_names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                out.push(candidate);
            }
        }
        // package bin folder may use command.exe directly
        let direct_exe = dir.join(format!("{command}.exe"));
        if direct_exe.is_file() {
            out.push(direct_exe);
        }
    }
    out
}

/// Parse npm `.cmd` shim → `node path\to\dist\index.js` so stdin/stdout pipes work for ACP.
#[cfg(target_os = "windows")]
fn unwrap_npm_cmd_to_node(cmd_path: &Path) -> Option<ResolvedCommand> {
    let content = std::fs::read_to_string(cmd_path).ok()?;

    // Typical npm shim after `%`/quote split:
    //   "%_prog%"  "%dp0%\node_modules\@scope\pkg\dist\index.js" %*
    // becomes tokens like `dp0` + `\node_modules\...\index.js`, or `~dp0\node_modules\...`.
    let mut js_hits: Vec<PathBuf> = Vec::new();
    for raw in content.split(|c: char| c == '"' || c == '%' || c.is_whitespace()) {
        let token = raw.trim().replace('/', "\\");
        if token.is_empty() {
            continue;
        }
        let lower = token.to_ascii_lowercase();
        if !(lower.contains("node_modules") && lower.ends_with(".js")) {
            continue;
        }
        // npm.cmd also references npm-prefix.js — that only prints a path.
        if lower.ends_with("npm-prefix.js") || lower.ends_with("-prefix.js") {
            continue;
        }
        if let Some(js_path) = resolve_batch_relative_path(cmd_path, &token) {
            js_hits.push(js_path);
        }
    }

    // Prefer the real CLI entry when several .js files appear in the shim.
    js_hits.sort_by_key(|p| {
        let name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if name == "npm-cli.js" || name == "cli.js" || name == "index.js" {
            0
        } else {
            10
        }
    });

    let js_path = js_hits.into_iter().next()?;
    let js_str =
        strip_extended_prefix(&js_path.canonicalize().unwrap_or(js_path).to_string_lossy());

    let node = resolve_node_program()?;
    Some(ResolvedCommand {
        program: node,
        prefix_args: vec![js_str.clone()],
        resolved_path: js_str,
    })
}

/// Map a token from a `.cmd` shim to a real file, expanding `%~dp0` / `%dp0%`.
///
/// After we split on `%`, those become `~dp0\...`, `dp0` + `\...`, etc.
#[cfg(target_os = "windows")]
fn resolve_batch_relative_path(cmd_path: &Path, token: &str) -> Option<PathBuf> {
    let dir = cmd_path.parent()?;
    let token = token.trim().replace('/', "\\");
    if token.is_empty() {
        return None;
    }

    // Absolute path that already exists (skip bare `\foo` drive-root false friends).
    let as_path = PathBuf::from(&token);
    if as_path.is_file() {
        return Some(as_path);
    }
    // Windows treats `\node_modules\...` as absolute (current-drive root) — those
    // almost never exist; treat as relative to the shim directory instead.
    let looks_like_drive_root = token.starts_with('\\') && !token.starts_with("\\\\");

    let mut stripped = token.as_str();
    for prefix in ["~dp0", "dp0", ".\\", "./"] {
        if let Some(rest) = stripped.strip_prefix(prefix).or_else(|| {
            let lower = stripped.to_ascii_lowercase();
            if lower.starts_with(&prefix.to_ascii_lowercase()) {
                Some(&stripped[prefix.len()..])
            } else {
                None
            }
        }) {
            stripped = rest;
            break;
        }
    }
    stripped = stripped.trim_start_matches('\\');

    let candidates = [
        dir.join(stripped),
        dir.join(token.trim_start_matches('\\')),
        PathBuf::from(token),
    ];
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
        // Prefer shim-dir join over a non-existent drive-root absolute.
        if looks_like_drive_root {
            continue;
        }
    }
    None
}

/// Parse npm's .cmd shim and/or look beside it for the real .exe.
#[cfg(target_os = "windows")]
fn unwrap_npm_cmd_to_exe(cmd_path: &Path) -> Option<String> {
    if let Some(exe) = unwrap_npm_shim_dir_to_exe(cmd_path) {
        return Some(exe);
    }
    // Read the .cmd contents for `node_modules\...\bin\xxx.exe` or `node.exe ...`
    let content = std::fs::read_to_string(cmd_path).ok()?;
    // Typical: "%dp0%\node_modules\opencode-ai\bin\opencode.exe"
    for token in content.split(|c: char| c.is_whitespace() || c == '"' || c == '%') {
        let token = token.trim();
        if !token.to_ascii_lowercase().ends_with(".exe") {
            continue;
        }
        if let Some(path) = resolve_batch_relative_path(cmd_path, token) {
            return Some(strip_extended_prefix(&path.to_string_lossy()));
        }
        // Bare `node.exe` next to the shim / on PATH
        if token.eq_ignore_ascii_case("node.exe") {
            if let Some(node) = resolve_node_program() {
                return Some(node);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn unwrap_npm_shim_dir_to_exe(shim_path: &Path) -> Option<String> {
    let dir = shim_path.parent()?;
    let stem = shim_path.file_stem()?.to_str()?;

    // %APPDATA%\npm\node_modules\<pkg>\bin\<stem>.exe
    // Try a few known package folder names for popular agents
    let package_guesses = [
        format!("{stem}-ai"),   // opencode-ai
        stem.to_string(),       // opencode
        format!("{stem}-code"), // claude-code style
        format!("@agentclientprotocol/{stem}-acp"),
    ];

    let node_modules = dir.join("node_modules");
    for pkg in package_guesses {
        // scoped packages: @scope/name
        let pkg_path = if pkg.starts_with('@') {
            let mut parts = pkg.splitn(2, '/');
            let scope = parts.next()?;
            let name = parts.next()?;
            node_modules.join(scope).join(name)
        } else {
            node_modules.join(&pkg)
        };
        let exe = pkg_path.join("bin").join(format!("{stem}.exe"));
        if exe.is_file() {
            return Some(exe.to_string_lossy().to_string());
        }
        // some packages put binary at package root
        let root_exe = pkg_path.join(format!("{stem}.exe"));
        if root_exe.is_file() {
            return Some(root_exe.to_string_lossy().to_string());
        }
    }

    // Direct: npm\node_modules\opencode-ai\bin\opencode.exe when shim is npm\opencode
    let opencode = node_modules
        .join("opencode-ai")
        .join("bin")
        .join("opencode.exe");
    if stem.eq_ignore_ascii_case("opencode") && opencode.is_file() {
        return Some(opencode.to_string_lossy().to_string());
    }

    None
}

/// `Command::output()` with a hard ceiling: on timeout the child is **killed**,
/// not just abandoned.
///
/// Plain `output()` waits forever, and the spawn-with-thread-and-recv_timeout
/// variant leaves the child running after the deadline — every preflight that
/// hits it accumulates another zombie process plus a thread that never exits.
/// This runs the child via `spawn`, polls, and kills on the deadline so both
/// the process and the thread are reclaimed.
///
/// 2026-10-31 补排水线程：曾经的「先 try_wait 等退出、退出后才读管道」在
/// 输出超过 OS 管道缓冲（Windows 64KB）时是经典管道死锁——子进程写满管道
/// 阻塞、永不退出，父进程干等。实测 `git status --porcelain -uall` 在
/// Marionette 主仓输出 69.7KB，恰好越线，配合上层「持 storage 锁跑 git」
/// 把整个应用的新建对话/列表全部饿死。现在两条管道各起一个读线程并发排
/// 水，子进程永不因输出量阻塞；超时兜底不变。
pub fn output_with_kill_timeout(
    mut cmd: Command,
    wait: std::time::Duration,
) -> Result<std::process::Output, String> {
    use std::io::Read;

    // Its output is captured, so it never has anything to show: without this a
    // console program started by the windowed app opens its own window.
    hide_console(&mut cmd);

    let mut child = cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_reader = std::thread::Builder::new()
        .name("pipe-drain-stdout".to_string())
        .spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut pipe) = stdout_pipe {
                let _ = pipe.read_to_end(&mut buf);
            }
            buf
        })
        .map_err(|e| e.to_string())?;
    let stderr_reader = std::thread::Builder::new()
        .name("pipe-drain-stderr".to_string())
        .spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut pipe) = stderr_pipe {
                let _ = pipe.read_to_end(&mut buf);
            }
            buf
        })
        .map_err(|e| e.to_string())?;

    let deadline = std::time::Instant::now() + wait;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    // 排水线程不同步 join：kill 只杀直接子进程，孙进程
                    // （cmd /C 的 ping、sh 的子命令）还攥着继承来的管道句柄，
                    // read_to_end 要等它们全部退出才 EOF——同步等会把「超时
                    // 立即返回」拖成等整棵进程树（回归测试实锤 29s）。读
                    // 线程留着自然收尾。
                    std::mem::forget(stdout_reader);
                    std::mem::forget(stderr_reader);
                    return Err(format!(
                        "timed out after {}s (child killed)",
                        wait.as_secs()
                    ));
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(error) => {
                std::mem::forget(stdout_reader);
                std::mem::forget(stderr_reader);
                return Err(error.to_string());
            }
        }
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

// ─── 每会话 kill-on-close Job Object（2026-11-06 内存压制批）─────────────────
//
// ACP 会话的进程树是「适配器 node → 引擎/启动器 → codex.exe / MCP server」三层。
// `stop()` 的 child.kill() 只够到第一层，孙进程只能靠 stdin EOF 自退——agent
// 崩溃/我们被强杀时就变成孤儿（2026-11-06 实测：每棵 100-250MB，跨重启累积）。
// 每个会话一个 kill-on-close job：直接子进程 assign 进去，孙进程出生即继承；
// 句柄一关（RAII Drop / terminate）内核带走整树，Marionette 自己被杀也一样。
// 与 engine.rs 那个「进程级共享 job」不同：那个句柄故意持有到进程退出（引擎
// 可反复重启共用），这里每个会话各自一个、随会话生命周期。

#[cfg(target_os = "windows")]
pub(crate) struct KillJobGuard {
    /// HANDLE 存 isize（Send/Sync）。0 = 已 terminate / 创建失败。
    handle: std::sync::atomic::AtomicIsize,
}

#[cfg(target_os = "windows")]
impl KillJobGuard {
    /// 创建 job 并把 `child` 挂进去。创建/assign 失败（沙箱把本进程收编进
    /// 别的 job 时 Assign 会失败，engine.rs 同款先例）返回 None，调用方降级
    /// 为现状——这是兜底机制，不许报错炸启动。
    pub(crate) fn create(child: &std::process::Child, session_id: &str) -> Option<KillJobGuard> {
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        // SAFETY: plain Win32 calls; the handle is ours alone and only ever
        // closed through `terminate`.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                crate::debug_log::append(
                    "acp",
                    "warn",
                    session_id,
                    "session kill job: CreateJobObjectW failed (crash cleanup lost)",
                    None,
                );
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                crate::debug_log::append(
                    "acp",
                    "warn",
                    session_id,
                    "session kill job: SetInformationJobObject failed (crash cleanup lost)",
                    None,
                );
                windows_sys::Win32::Foundation::CloseHandle(job);
                return None;
            }
            use std::os::windows::io::AsRawHandle;
            if AssignProcessToJobObject(job, child.as_raw_handle()) == 0 {
                // 沙箱收编等场景：job 建了但挂不上，等于没有。warn 后降级。
                crate::debug_log::append(
                    "acp",
                    "warn",
                    session_id,
                    "session kill job: assign failed (already inside a job?)",
                    None,
                );
                windows_sys::Win32::Foundation::CloseHandle(job);
                return None;
            }
            Some(KillJobGuard {
                handle: std::sync::atomic::AtomicIsize::new(job as isize),
            })
        }
    }

    /// Close the job handle exactly once → KILL_ON_JOB_CLOSE takes the whole
    /// tree down. Idempotent.
    pub(crate) fn terminate(&self) {
        use std::sync::atomic::Ordering;
        let handle = self.handle.swap(0, Ordering::AcqRel);
        if handle != 0 {
            // SAFETY: the handle came from CreateJobObjectW and is closed
            // exactly here (swap guarantees single execution).
            unsafe { windows_sys::Win32::Foundation::CloseHandle(handle as _) };
        }
    }

    /// PIDs currently in the job (adapter + grandchildren). Empty when the
    /// guard already terminated. Used by the idle working-set trim.
    #[cfg(target_os = "windows")]
    pub(crate) fn process_ids(&self) -> Vec<u32> {
        use std::sync::atomic::Ordering;
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicProcessIdList, QueryInformationJobObject,
        };
        let handle = self.handle.load(Ordering::Acquire);
        if handle == 0 {
            return Vec::new();
        }
        // Layout after the buffer: [NumberOfProcessIdsInList: u32,
        // NumberOfAssignedProcesses: u32, ProcessIdList: usize[]] — the
        // struct's own [1] array is only the first list slot, so the header
        // offset is 8 bytes, NOT size_of::<JOBOBJECT_BASIC_PROCESS_ID_LIST>().
        let header = std::mem::size_of::<u32>() * 2;
        let slot = std::mem::size_of::<usize>();
        // SAFETY: query into a buffer sized for the common case; the API
        // reports the true total when the buffer is too small, in which case
        // we retry with the reported size (bounded — a dying tree can shrink
        // the counts between queries).
        unsafe {
            let mut capacity = 32usize;
            for _ in 0..3 {
                let mut buffer = vec![0u8; header + capacity * slot];
                let ok = QueryInformationJobObject(
                    handle as _,
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr() as *mut core::ffi::c_void,
                    buffer.len() as u32,
                    std::ptr::null_mut(),
                );
                if ok == 0 {
                    return Vec::new();
                }
                let in_list = u32::from_ne_bytes(buffer[0..4].try_into().unwrap()) as usize;
                let assigned = u32::from_ne_bytes(buffer[4..8].try_into().unwrap()) as usize;
                if in_list == assigned {
                    return buffer[header..]
                        .chunks_exact(slot)
                        .take(in_list)
                        .filter_map(|chunk| {
                            let value = usize::from_ne_bytes(chunk.try_into().ok()?);
                            u32::try_from(value).ok()
                        })
                        .collect();
                }
                capacity = assigned.max(in_list).max(capacity + 1);
            }
            Vec::new()
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for KillJobGuard {
    fn drop(&mut self) {
        self.terminate();
    }
}

/// Trim an idle session tree's physical working set. Pages move to the
/// standby list — committed memory and the processes are untouched; the next
/// soft fault pages them back in. Red-line (AGENTS 2026-11-06): only ever
/// called for sessions that are `waiting`, quiet ≥2min and not in the busy
/// set. Returns (trimmed, skipped) process counts.
#[cfg(target_os = "windows")]
pub(crate) fn trim_working_set(pid: u32) -> bool {
    use windows_sys::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    };
    // SAFETY: handle opened and closed within this function.
    unsafe {
        let process = OpenProcess(
            PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            pid,
        );
        if process.is_null() {
            return false;
        }
        let ok = EmptyWorkingSet(process) != 0;
        windows_sys::Win32::Foundation::CloseHandle(process);
        ok
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_exe_above_extensionless_shim() {
        assert!(rank_candidate(Path::new("opencode.exe")) < rank_candidate(Path::new("opencode")));
        assert!(rank_candidate(Path::new("opencode.cmd")) < rank_candidate(Path::new("opencode")));
    }

    #[test]
    fn resolves_something_on_path() {
        let command = if cfg!(target_os = "windows") {
            "where.exe"
        } else {
            "sh"
        };
        let resolved = resolve_spawn_command(command).expect("should resolve");
        assert!(!resolved.program.is_empty());
    }

    #[test]
    fn humanize_flags_command_not_found_and_eperm() {
        let en = humanize_install_error(
            "'node' is not recognized as an internal or external command,\r\noperable program or batch file.",
        );
        assert!(en.contains("Tip:"), "expected actionable tip, got {en}");

        let eperm =
            humanize_install_error("Error: EPERM: operation not permitted, unlink 'claude.exe'");
        assert!(eperm.to_ascii_lowercase().contains("locked") || eperm.contains("Tip:"));
    }

    #[test]
    fn decode_process_bytes_keeps_utf8() {
        assert_eq!(decode_process_bytes(b"npm ERR! 404"), "npm ERR! 404");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn decode_process_bytes_reads_cp932_filename_error() {
        // ファイ in CP932 — prefix of cmd.exe's "filename syntax" error.
        let text = decode_windows_code_page(&[0x83, 0x74, 0x83, 0x40, 0x83, 0x43], 932)
            .expect("CP932 bytes decode");
        assert!(
            text.contains("ファイ"),
            "expected CP932 ファイ, got {text:?}"
        );
        assert!(!text.contains('\u{FFFD}'));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn batch_relative_path_expands_dp0_tokens() {
        let dir =
            std::env::temp_dir().join(format!("marionette-batch-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("node_modules").join("pkg")).unwrap();
        let js = dir.join("node_modules").join("pkg").join("index.js");
        std::fs::write(&js, "console.log(1)").unwrap();
        let cmd = dir.join("tool.cmd");
        std::fs::write(&cmd, "@echo off\n").unwrap();

        // After `%` split: `~dp0\node_modules\pkg\index.js`
        let hit = resolve_batch_relative_path(&cmd, r"~dp0\node_modules\pkg\index.js")
            .expect("expand ~dp0");
        assert!(hit.ends_with(Path::new("index.js")));

        // After `%` split of `%dp0%\node_modules\...` → `\node_modules\...`
        let hit2 = resolve_batch_relative_path(&cmd, r"\node_modules\pkg\index.js")
            .expect("expand drive-root-looking relative");
        assert!(hit2.is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_npm_for_install_finds_something_when_node_present() {
        // CI / dev machines with Node should resolve; pure containers may skip.
        if resolve_spawn_command("node").is_err() && resolve_node_program().is_none() {
            return;
        }
        let npm = resolve_npm_for_install().expect("npm should resolve via node or PATH");
        assert!(!npm.program.is_empty());
    }

    #[test]
    fn parses_prefix_from_user_npmrc() {
        assert_eq!(
            parse_npmrc_prefix("prefix=D:\\npm-global\r\ncache=D:\\npm-cache\n"),
            Some(PathBuf::from(r"D:\npm-global"))
        );
        assert_eq!(
            parse_npmrc_prefix("cache=D:\\npm-cache\n; prefix=/ignored\nprefix = C:/custom-npm\n"),
            Some(PathBuf::from(r"C:/custom-npm"))
        );
        assert_eq!(parse_npmrc_prefix("cache=/tmp\n"), None);
    }

    #[test]
    fn prefers_active_npm_prefix_over_stale_appdata_shim() {
        // Repro: npm install -g writes to a custom prefix (D:\npm-global) while an
        // older shim remains earlier on PATH under %APPDATA%\npm. Version checks
        // and launches must follow the active prefix or upgrades look like no-ops.
        let active = PathBuf::from(r"D:\npm-global");
        let stale = PathBuf::from(r"C:\Users\Administrator\AppData\Roaming\npm\codex-acp.cmd");
        let fresh = PathBuf::from(r"D:\npm-global\codex-acp.cmd");
        let mut candidates = vec![stale.clone(), fresh.clone()];
        sort_command_candidates(&mut candidates, &[active]);
        assert_eq!(
            candidates[0], fresh,
            "active npm prefix must win over an earlier PATH hit"
        );
        assert_eq!(candidates[1], stale);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn live_codex_acp_follows_active_npm_prefix_when_dual_copy_exists() {
        let Some(active) = discover_npm_prefix() else {
            return;
        };
        let fresh = active.join("codex-acp.cmd");
        let Some(appdata) = env::var_os("APPDATA") else {
            return;
        };
        let stale = PathBuf::from(appdata).join("npm").join("codex-acp.cmd");
        if !fresh.is_file() || !stale.is_file() {
            return;
        }
        if normalize_for_compare(&fresh) == normalize_for_compare(&stale) {
            return;
        }
        let resolved = resolve_spawn_command("codex-acp").expect("codex-acp on PATH");
        assert!(
            path_is_under(Path::new(&resolved.resolved_path), &active),
            "dual install: expected active prefix {:?}, got {}",
            active,
            resolved.resolved_path
        );
    }
}
