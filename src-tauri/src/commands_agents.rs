use super::*;

#[tauri::command]
pub fn list_agents() -> Vec<AgentConfig> {
    let _trace = crate::debug_log::CmdTrace::new("list_agents");
    crate::custom_agents::all_agents_merged()
}

/// User-defined ACP agents (JSON under Marionette global dir).
#[tauri::command]
pub fn list_custom_agents() -> Result<Vec<crate::custom_agents::CustomAgentDef>, String> {
    crate::custom_agents::load_all()
}

#[tauri::command]
pub fn add_custom_agent(
    def: crate::custom_agents::CustomAgentDef,
) -> Result<crate::custom_agents::CustomAgentDef, String> {
    crate::custom_agents::add(def)
}

#[tauri::command]
pub fn remove_custom_agent(id: String) -> Result<(), String> {
    crate::custom_agents::remove(&id)
}

/// Public ACP agent catalog for the custom-agent picker.
#[tauri::command(async)]
pub fn fetch_acp_registry() -> Result<Vec<crate::acp_catalog::CatalogAgent>, String> {
    crate::acp_catalog::fetch()
}

/// Status for every agent in one round-trip (the agent menu asks on open).
#[tauri::command(async)]
pub fn list_agent_commands() -> Vec<AgentCommandStatus> {
    crate::custom_agents::all_agents_merged()
        .iter()
        .map(agent_command_status)
        .collect()
}

/// Codeg-style preflight: PATH + Node/uv + required CLIs for one agent.
#[tauri::command(async)]
pub fn agent_preflight(agent_id: String) -> crate::preflight::PreflightResult {
    let cmd = crate::custom_agents::all_agents_merged()
        .into_iter()
        .find(|a| a.id == agent_id)
        .map(|a| a.command);
    crate::preflight::run_preflight_with_cmd(&agent_id, cmd.as_deref())
}

/// Installed + published versions for every agent.
///
/// `check_registry: false` skips the network and answers from `--version` only,
/// which is what the agent menu wants on open.
#[tauri::command]
pub async fn agent_versions(
    check_registry: bool,
) -> Result<Vec<crate::agent_update::AgentVersionInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::agent_update::all_version_info(check_registry)
    })
    .await
    .map_err(|error| format!("Version check failed: {error}"))
}

/// Update every npm-managed agent that has a newer published version.
///
/// Called once at startup — before any session exists — so an upgrade can never
/// swap the binary out from under a running agent. The npm packages are global:
/// a second, throwaway instance (demo profile, a bug repro) would upgrade them
/// under the *real* instance's feet, so `MARIONETTE_SKIP_AGENT_AUTO_UPDATE=1`
/// turns the pass off for that launch.
pub fn auto_update_agents_in_background() {
    if std::env::var_os("MARIONETTE_SKIP_AGENT_AUTO_UPDATE").is_some() {
        crate::debug_log::append(
            "update",
            "info",
            "",
            "agent auto-update skipped (MARIONETTE_SKIP_AGENT_AUTO_UPDATE is set)",
            None,
        );
        return;
    }
    std::thread::spawn(|| {
        for info in crate::agent_update::all_version_info(true) {
            if !info.update_available {
                continue;
            }
            let (Some(package), Some(latest), Some(installed)) = (
                info.package.as_deref(),
                info.latest.as_deref(),
                info.installed.as_deref(),
            ) else {
                continue;
            };
            crate::debug_log::append(
                "update",
                "info",
                &info.id,
                &format!("auto-update {installed} → {latest}"),
                Some(package),
            );
            // `force: true` — the package is already on PATH; without it the
            // installer no-ops with "already installed" and the upgrade never
            // lands.
            match install_agent_blocking(&info.id, false, true) {
                Ok(_) => crate::debug_log::append(
                    "update",
                    "info",
                    &info.id,
                    &format!("auto-update to {latest} done"),
                    None,
                ),
                Err(error) => crate::debug_log::append(
                    "update",
                    "warn",
                    &info.id,
                    "auto-update failed — the installed version still works",
                    Some(&error),
                ),
            }
        }
    });
}

/// ZCode desktop install: the runtime zcode.cjs is discoverable (fixed roots
/// or Start-Menu/Desktop shortcut). `~/.zcode/v2` is NOT a footprint — the
/// cross-use bridge itself writes provider_config.json there (model_bridge),
/// so the dir also exists on machines that never installed the desktop app,
/// which made the status read "installed" while every prompt would die with
/// "backend dead" (2026-10-24).
fn zcode_desktop_present() -> bool {
    crate::acp::zcode_bin_path().is_some()
}

/// Is the agent's own command on PATH, and are the CLIs it drives present too?
fn agent_command_status(agent: &AgentConfig) -> AgentCommandStatus {
    // Antigravity: the in-app installer owns a verified tree under
    // ~/.marionette/agents — a complete copy there counts as installed even
    // when nothing is on PATH (and spawn prefers it over a PATH entry).
    let bridge = if agent.id == "antigravity" {
        match crate::antigravity_support::installed_entry() {
            Some(entry) => Ok(Some(entry.to_string_lossy().to_string())),
            None => resolve_command(&agent.command),
        }
    } else {
        resolve_command(&agent.command)
    };
    let mut missing: Vec<String> = Vec::new();
    let mut installable = false;

    let (status, path, mut message) = match bridge {
        Ok(Some(path)) => (
            "installed".to_string(),
            Some(path),
            format!("{} is available", agent.command),
        ),
        Ok(None) => {
            missing.push(format!("{} (`{}`)", agent.label, agent.command));
            installable = agent.install.package.is_some() || agent.install.manager == "binary";
            (
                "missing".to_string(),
                None,
                format!("{} was not found on PATH", agent.command),
            )
        }
        Err(error) => (
            "failed".to_string(),
            None,
            format!("Command lookup failed: {error}"),
        ),
    };

    // A present bridge with an absent CLI still cannot answer a prompt.
    for dependency in &agent.install.requires {
        // ZCode desktop installs never put `zcode` on PATH — the app writes
        // ~/.zcode/v2 regardless of install dir, and acp.rs hands the
        // discovered zcode.cjs to the bridge via ZCODE_BIN. Count a desktop
        // footprint as satisfying the dependency instead of a perpetual
        // "needs: ZCode CLI" tag.
        if dependency.command == "zcode" && zcode_desktop_present() {
            continue;
        }
        if matches!(resolve_command(&dependency.command), Ok(None)) {
            missing.push(format!("{} (`{}`)", dependency.label, dependency.command));
            installable = installable || dependency.package.is_some();
        }
    }

    if status == "installed" && !missing.is_empty() {
        message = format!("{} needs: {}", agent.label, missing.join(", "));
    }
    if let Some(note) = &agent.install.note {
        if !missing.is_empty() {
            message = format!("{message}. {note}");
        }
    }

    // ZCode runtime gate — applied last so its guidance wins over the generic
    // "needs CLI" wording. Without a local engine the in-app installer can
    // only add the ACP translator, and the agent stays dead ("zcode backend
    // reader exited"); the UI must not offer that dead-end install.
    let (installable, message, runtime_gate) =
        apply_runtime_gate(&agent.id, zcode_runtime_available(), installable, message);

    AgentCommandStatus {
        id: agent.id.clone(),
        // "installed" only when the whole chain can actually run.
        status: if status == "installed" && !missing.is_empty() {
            "incomplete".to_string()
        } else {
            status
        },
        path,
        message,
        installable,
        missing,
        runtime_gate,
    }
}

/// Is a ZCode engine reachable: a user-set `ZCODE_BIN`, `zcode` on PATH, or a
/// discoverable desktop install (fixed roots / Start-Menu / Desktop shortcut)?
/// `zcode_bin_path()` alone ignores a deliberate `ZCODE_BIN`, and the spawn
/// path in acp.rs honors exactly these three, so the gate must match them.
fn zcode_runtime_available() -> bool {
    std::env::var_os("ZCODE_BIN").is_some()
        || matches!(resolve_command("zcode"), Ok(Some(_)))
        || zcode_desktop_present()
}

fn zcode_runtime_gate_guidance() -> String {
    crate::ts!(
        "ZCode 需要本机运行时：先安装 ZCode 桌面版（任意目录均可，通过开始菜单/桌面快捷方式自动发现），或自行设置 ZCODE_BIN 指向 zcode.cjs。应用内只能安装 ACP 适配器（翻译层），没有引擎装了也无法使用。",
        "ZCode needs a local runtime: install the ZCode desktop app first (any directory works; it is auto-discovered via the Start Menu / desktop shortcut), or set ZCODE_BIN to point to zcode.cjs. The in-app install only adds the ACP adapter (translation layer); without the engine it cannot be used."
    )
}

/// Hide the install affordance when a missing local runtime cannot be
/// npm-installed. Currently only ZCode: the engine ships with the desktop
/// app, so `install zcode-acp-server` alone always ends in a dead agent.
pub(crate) fn apply_runtime_gate(
    agent_id: &str,
    runtime_available: bool,
    installable: bool,
    message: String,
) -> (bool, String, Option<String>) {
    if agent_id == "zcode" && !runtime_available {
        return (
            false,
            zcode_runtime_gate_guidance(),
            Some(zcode_runtime_gate_guidance()),
        );
    }
    (installable, message, None)
}

/// Install the agent's ACP command (and optionally the CLIs it drives) with npm.
///
/// Packages come from the built-in table only — never from the UI — so this
/// cannot be talked into installing something the app does not ship support for.
///
/// `force` reinstalls the main package even when the command is already on PATH
/// (the update button path). Without it an installed agent is a no-op, which
/// made "→ 1.2.3" look successful while the binary never changed.
#[tauri::command]
pub async fn install_agent(
    agent_id: String,
    include_dependencies: bool,
    force: Option<bool>,
) -> Result<serde_json::Value, String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        install_agent_blocking(&agent_id, include_dependencies, force)
    })
    .await
    .map_err(|error| format!("Install task failed: {error}"))?
}

fn install_agent_blocking(
    agent_id: &str,
    include_dependencies: bool,
    force: bool,
) -> Result<serde_json::Value, String> {
    let agent = crate::custom_agents::all_agents_merged()
        .into_iter()
        .find(|agent| agent.id == agent_id)
        .ok_or_else(|| format!("Unknown agent: {agent_id}"))?;

    // Binary agents (Antigravity): download the vendor archive, verify the
    // required sibling, place the tree under ~/.marionette/agents.
    if agent.install.manager == "binary" {
        return install_binary_agent_blocking(&agent, force);
    }

    if agent.install.manager != "npm" {
        return Err(agent
            .install
            .note
            .clone()
            .unwrap_or_else(|| format!("{} has no automatic installer", agent.label)));
    }

    let mut packages: Vec<String> = Vec::new();
    if let Some(package) = &agent.install.package {
        let missing = matches!(resolve_command(&agent.command), Ok(None));
        if force || missing {
            // Bare name (no @ver) so install/auto-update always gets registry latest.
            packages.push(crate::agent_update::npm_registry_name(package).to_string());
        }
    }
    if include_dependencies {
        for dependency in &agent.install.requires {
            if let Some(package) = &dependency.package {
                let missing = matches!(resolve_command(&dependency.command), Ok(None));
                // UI "→ latest" passes force=true with deps included — refresh the
                // driven CLI (e.g. @openai/codex) into the same npm prefix too.
                if force || missing {
                    packages.push(crate::agent_update::npm_registry_name(package).to_string());
                }
            }
        }
    }

    if packages.is_empty() {
        return Ok(serde_json::json!({
            "agentId": agent.id,
            "installed": [],
            "message": format!("{} is already installed", agent.label),
            "status": agent_command_status(&agent),
        }));
    }

    let mut installed: Vec<String> = Vec::new();
    for package in &packages {
        npm_install_global(&agent.id, package)?;
        installed.push(package.clone());
    }

    let status = agent_command_status(&agent);
    let verb = if force { "Updated" } else { "Installed" };
    Ok(serde_json::json!({
        "agentId": agent.id,
        "installed": installed,
        "message": format!("{verb} {}", installed.join(", ")),
        "status": status,
    }))
}

/// Global-install args for one agent package. `zcode-acp-server`'s postinstall
/// is Unix-only (`node dist/remote/hub-upgrade-notify.js 2>/dev/null || true` —
/// cmd has neither `/dev/null` nor `true`), so on Windows it always fails and
/// npm rolls the install back to an empty package dir (2026-10-24). The adapter
/// runs fine without its lifecycle scripts (probed: initialize + session/new),
/// so skip them for this package only — opencode-ai and friends need theirs.
pub(crate) fn npm_install_args(package: &str) -> Vec<String> {
    let mut args = vec!["install".to_string(), "-g".to_string()];
    if package == "zcode-acp-server" {
        args.push("--ignore-scripts".to_string());
    }
    args.push(package.to_string());
    args
}

/// Antigravity (the only `binary` agent): resolve the target version from the
/// ACP registry when reachable (sha256 included), fall back to the audited
/// pin, then download/extract/verify. `force` is the UI update path.
fn install_binary_agent_blocking(
    agent: &AgentConfig,
    force: bool,
) -> Result<serde_json::Value, String> {
    let installed = crate::antigravity_support::installed_version();
    if !force {
        if let Some(version) = installed.as_deref() {
            return Ok(serde_json::json!({
                "agentId": agent.id,
                "installed": [format!("agy-acp-server {version}")],
                "message": format!("{} {version} is already installed", agent.label),
                "status": agent_command_status(agent),
            }));
        }
    }
    // Registry first: fresher than the pin and carries a sha256. Offline or
    // unrecognized layout → the pin (an old, audited build beats no build).
    let (version, url, sha256) = match crate::antigravity_support::registry_latest() {
        Some((version, url, sha256)) => (version, url, sha256),
        None => (
            crate::antigravity_support::PIN_VERSION.to_string(),
            crate::antigravity_support::pin_archive_url_public(
                crate::antigravity_support::PIN_VERSION,
            ),
            None,
        ),
    };
    if installed.as_deref() == Some(version.as_str()) && !force {
        return Ok(serde_json::json!({
            "agentId": agent.id,
            "installed": [format!("agy-acp-server {version}")],
            "message": format!("{} {version} is already installed", agent.label),
            "status": agent_command_status(agent),
        }));
    }
    let progress = |message: &str| {
        crate::debug_log::append("install", "info", "antigravity", message, None);
    };
    let entry = crate::antigravity_support::install(&version, &url, sha256.as_deref(), &progress)?;
    Ok(serde_json::json!({
        "agentId": agent.id,
        "installed": [format!("agy-acp-server {version}")],
        "message": format!(
            "{} — {}",
            crate::ts!("已安装", "Installed"),
            entry.to_string_lossy()
        ),
        "status": agent_command_status(agent),
    }))
}

fn npm_install_global(agent_id: &str, package: &str) -> Result<(), String> {
    use std::process::Command;

    // Prefer `node …/npm-cli.js` over `cmd /C npm.cmd` — the latter breaks on
    // spaced paths (Program Files) and surfaces locale-garbled "not recognized"
    // errors when PATH is thinner for GUI apps than for interactive shells.
    let resolved = crate::process_util::resolve_npm_for_install()?;
    crate::debug_log::append(
        "install",
        "info",
        agent_id,
        &format!("npm install -g {package}"),
        Some(&format!("{} {:?}", resolved.program, resolved.prefix_args)),
    );

    let mut command = Command::new(&resolved.program);
    resolved.apply_to(&mut command);
    command.args(npm_install_args(package));
    // Ensure npm's child processes can find `node` even when the desktop-launched
    // app inherited a stale/minimal PATH.
    command.env(
        "PATH",
        crate::process_util::env_path_with_node_bins(&resolved.program),
    );
    // Non-interactive; avoid npm prompts hanging a headless spawn forever.
    command.env("npm_config_yes", "true");
    command.env("npm_config_fund", "false");
    command.env("npm_config_audit", "false");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let output = crate::process_util::output_with_kill_timeout(
        command,
        // npm installs are minutes-scale, not seconds; but an unbounded wait
        // pins the thread (and its spawn_blocking slot) forever if npm wedges.
        std::time::Duration::from_secs(10 * 60),
    )
    .map_err(|error| format!("Run npm install -g {package} failed: {error}"))?;
    let stdout = crate::process_util::decode_process_bytes(&output.stdout);
    let stderr = crate::process_util::decode_process_bytes(&output.stderr);
    crate::debug_log::append(
        "install",
        if output.status.success() {
            "info"
        } else {
            "error"
        },
        agent_id,
        &format!("npm install -g {package} → {}", output.status),
        Some(&format!("{stdout}\n{stderr}")),
    );
    if output.status.success() {
        return Ok(());
    }
    // Prefer the last meaningful stderr lines; include a bit of context when
    // the final line is a localized OS shell fragment.
    let reason = install_failure_reason(&stderr, &stdout);
    Err(format!(
        "npm install -g {package} failed: {}",
        crate::process_util::humanize_install_error(&reason)
    ))
}

fn install_failure_reason(stderr: &str, stdout: &str) -> String {
    let combined = if stderr.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    let lines: Vec<&str> = combined
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.is_empty() {
        return "npm install failed (no output)".to_string();
    }
    // Last 3 non-empty lines usually hold npm's real diagnosis.
    let start = lines.len().saturating_sub(3);
    lines[start..].join(" | ")
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRedirect {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalRefreshResult {
    pub added: u32,
    pub updated: u32,
    pub updated_ids: Vec<String>,
    pub preserved: u32,
    pub skipped: u32,
    pub failed: u32,
    pub removed: u32,
    pub redirected: Vec<SessionRedirect>,
    pub sessions: Vec<Session>,
}

/// Best-effort local auth probe: CLI status commands where available, credential
/// files / env vars otherwise. Every built-in agent is probed so the Clean
/// banner can offer a per-agent Sign in.
#[tauri::command(async)]
pub fn probe_agent_auth(
    agent_id: String,
    model_id: Option<String>,
) -> Result<serde_json::Value, String> {
    match agent_id.as_str() {
        "claude-code" | "claude" => probe_claude_auth(),
        "codex" | "codex-acp" => probe_codex_auth(),
        "grok-build" | "grok" => probe_grok_auth(),
        "kimi-code" | "kimi" => probe_kimi_auth(),
        "cursor" => probe_cursor_auth(),
        "openclaw" => probe_openclaw_auth(),
        "cline" => probe_cline_auth(),
        "gemini" => probe_gemini_auth(),
        "pi" => probe_pi_auth(),
        "codebuddy" => probe_codebuddy_auth(),
        "opencode" => probe_opencode_auth(model_id.as_deref()),
        "deepseek" | "deepseek-acp" => probe_deepseek_auth(),
        "zcode" | "zcode-acp" => probe_zcode_auth(),
        "antigravity" | "agy-acp-server" => {
            let (status, message) = crate::antigravity_support::auth_probe();
            Ok(auth_result(&agent_id, status, message))
        }
        _ => Ok(auth_result(
            &agent_id,
            "unknown",
            "No local auth probe for this agent",
        )),
    }
}

fn auth_result(agent_id: &str, status: &str, message: impl AsRef<str>) -> serde_json::Value {
    serde_json::json!({
        "agentId": agent_id,
        "status": status,
        "loggedIn": status == "logged_in",
        "message": message.as_ref(),
    })
}

fn with_stamp(mut value: serde_json::Value, stamp: Option<u64>) -> serde_json::Value {
    if let Some(stamp) = stamp {
        if let Some(obj) = value.as_object_mut() {
            obj.insert("stamp".into(), serde_json::json!(stamp));
        }
    }
    value
}

pub(crate) fn file_mtime_stamp(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn env_var_set(name: &str) -> bool {
    std::env::var(name)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

/// Run `bin args...` capturing output; returns (success, combined text).
/// Never shows a console window.
fn run_cli_status(bin: &str, args: &[&str]) -> Result<(bool, String), String> {
    use std::process::Command;
    let resolved = crate::process_util::resolve_spawn_command(bin)
        .map_err(|error| format!("`{bin}` not found on PATH: {error}"))?;
    let mut command = Command::new(&resolved.program);
    resolved.apply_to(&mut command);
    command.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = crate::process_util::output_with_kill_timeout(
        command,
        // These are `--version`-style probes against third-party CLIs; silence
        // past half a minute means wedged, not slow.
        std::time::Duration::from_secs(30),
    )
    .map_err(|error| format!("Run `{bin} {args:?}` failed: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let text = if !stdout.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    Ok((output.status.success(), text))
}

fn probe_claude_auth() -> Result<serde_json::Value, String> {
    let (ok, text) = run_cli_status("claude", &["auth", "status"])?;
    // Prefer JSON if the CLI prints it.
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(text.trim()) {
        let logged_in = value
            .get("loggedIn")
            .and_then(|v| v.as_bool())
            .or_else(|| value.get("logged_in").and_then(|v| v.as_bool()))
            .unwrap_or(false);
        return Ok(auth_result(
            "claude-code",
            if logged_in { "logged_in" } else { "logged_out" },
            if logged_in {
                "Claude is logged in"
            } else {
                "Claude is not logged in"
            },
        ));
    }
    let lower = text.to_ascii_lowercase();
    let logged_in = lower.contains("\"loggedin\": true")
        || lower.contains("logged in")
        || (lower.contains("loggedin") && lower.contains("true"));
    let logged_out = lower.contains("\"loggedin\": false")
        || lower.contains("not logged")
        || lower.contains("loggedin\":false");
    let status = if logged_in && !logged_out {
        "logged_in"
    } else if logged_out || lower.contains("false") {
        "logged_out"
    } else {
        "unknown"
    };
    let message = if status == "logged_in" {
        "Claude is logged in".to_string()
    } else if status == "logged_out" {
        "Claude is not logged in".to_string()
    } else if ok {
        text.chars().take(240).collect::<String>()
    } else {
        "Claude auth status unknown".to_string()
    };
    Ok(auth_result("claude-code", status, message))
}

/// `codex login status`: exit 0 = logged in; exit 1 prints "Not logged in".
pub(crate) fn classify_codex_status(exit_ok: bool, text: &str) -> &'static str {
    if exit_ok {
        return "logged_in";
    }
    let lower = text.to_ascii_lowercase();
    if lower.contains("not logged in") {
        "logged_out"
    } else {
        "unknown"
    }
}

fn probe_codex_auth() -> Result<serde_json::Value, String> {
    match run_cli_status("codex", &["login", "status"]) {
        Ok((ok, text)) => {
            let status = classify_codex_status(ok, &text);
            let message = if status == "logged_in" {
                "Codex is logged in".to_string()
            } else if status == "logged_out" {
                "Codex is not logged in (run `codex login`)".to_string()
            } else {
                text.chars().take(240).collect::<String>()
            };
            Ok(auth_result("codex", status, message))
        }
        Err(_) => {
            // CLI missing / probe failed — fall back to the credential file.
            let auth_json = home_dir().map(|h| h.join(".codex").join("auth.json"));
            if auth_json.map(|p| p.exists()).unwrap_or(false) {
                Ok(auth_result(
                    "codex",
                    "logged_in",
                    "Codex credentials found (~/.codex/auth.json)",
                ))
            } else {
                Ok(auth_result(
                    "codex",
                    "unknown",
                    "Could not determine Codex login (CLI not on PATH?)",
                ))
            }
        }
    }
}

fn probe_cursor_auth() -> Result<serde_json::Value, String> {
    match run_cli_status("cursor-agent", &["status"]) {
        Ok((ok, text)) => {
            let lower = text.to_ascii_lowercase();
            let status = if ok && !lower.contains("not signed") && !lower.contains("not logged") {
                "logged_in"
            } else if !ok || lower.contains("not signed") || lower.contains("not logged") {
                "logged_out"
            } else {
                "unknown"
            };
            let message = if status == "logged_in" {
                "Cursor is logged in".to_string()
            } else if status == "logged_out" {
                "Cursor is not signed in (run `cursor-agent login`)".to_string()
            } else {
                text.chars().take(240).collect::<String>()
            };
            Ok(auth_result("cursor", status, message))
        }
        Err(_) => Ok(auth_result(
            "cursor",
            "unknown",
            "Could not determine Cursor login (CLI not on PATH?)",
        )),
    }
}

fn probe_grok_auth() -> Result<serde_json::Value, String> {
    let auth_json = home_dir().map(|h| h.join(".grok").join("auth.json"));
    let stamp = auth_json.as_ref().and_then(|p| file_mtime_stamp(p));
    if env_var_set("XAI_API_KEY") {
        return Ok(with_stamp(
            auth_result(
                "grok-build",
                "logged_in",
                "Grok API key set via XAI_API_KEY",
            ),
            stamp,
        ));
    }
    // A stub or empty auth.json is not a login. Claude/Codex only raise the
    // Sign in banner when the probe says logged_out — existence alone hid it.
    if let Some(path) = auth_json {
        if let Ok(text) = fs::read_to_string(&path) {
            if grok_auth_has_credential(&text) {
                return Ok(with_stamp(
                    auth_result(
                        "grok-build",
                        "logged_in",
                        "Grok credentials found (~/.grok/auth.json) — tokens expire after ~7 days",
                    ),
                    stamp,
                ));
            }
        }
    }
    Ok(with_stamp(
        auth_result(
            "grok-build",
            "logged_out",
            "Grok is not logged in (run `grok login`)",
        ),
        stamp,
    ))
}

/// True when `~/.grok/auth.json` holds a non-empty token (`key` / `access_token` / …).
pub(crate) fn grok_auth_has_credential(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    fn walk(value: &serde_json::Value) -> bool {
        match value {
            serde_json::Value::Object(map) => map.iter().any(|(key, child)| {
                let name = key.to_ascii_lowercase();
                let named = matches!(
                    name.as_str(),
                    "key"
                        | "access_token"
                        | "refresh_token"
                        | "id_token"
                        | "api_key"
                        | "apikey"
                        | "token"
                );
                if named {
                    if let Some(secret) = child.as_str() {
                        if !secret.trim().is_empty() {
                            return true;
                        }
                    }
                }
                walk(child)
            }),
            serde_json::Value::Array(items) => items.iter().any(walk),
            _ => false,
        }
    }
    walk(&value)
}

/// A `~/.kimi/config.toml` line that looks like a stored credential.
pub(crate) fn kimi_config_has_credential(text: &str) -> bool {
    const CRED_KEYS: [&str; 7] = [
        "api_key",
        "apikey",
        "access_token",
        "auth_token",
        "token",
        "refresh_token",
        "kimi_token",
    ];
    text.lines().any(|line| {
        let line = line.trim();
        let Some(eq) = line.find('=') else {
            return false;
        };
        let key = line[..eq].trim().to_ascii_lowercase();
        let value = line[eq + 1..].trim();
        CRED_KEYS.contains(&key.as_str())
            && !value.is_empty()
            && !value.eq_ignore_ascii_case("null")
            && value != "\"\""
            && value != "''"
    })
}

fn probe_kimi_auth() -> Result<serde_json::Value, String> {
    let Some(cfg) = home_dir().map(|h| h.join(".kimi").join("config.toml")) else {
        return Ok(auth_result(
            "kimi-code",
            "logged_out",
            "Kimi is not logged in (run `kimi login`)",
        ));
    };
    let text = fs::read_to_string(&cfg).unwrap_or_default();
    if kimi_config_has_credential(&text) {
        Ok(auth_result(
            "kimi-code",
            "logged_in",
            "Kimi credentials found (~/.kimi/config.toml)",
        ))
    } else if cfg.exists() {
        Ok(auth_result(
            "kimi-code",
            "logged_out",
            "Kimi config found but no credentials — run `kimi login`",
        ))
    } else {
        Ok(auth_result(
            "kimi-code",
            "logged_out",
            "Kimi is not logged in (run `kimi login`)",
        ))
    }
}

/// Substring markers of a credential-bearing JSON store (auth.json, providers.json…).
pub(crate) fn json_has_credential_markers(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let no_empty_key = lower
        .replace("\"key\": \"\"", "")
        .replace("\"key\":\"\"", "");
    no_empty_key.contains("\"key\"")
        || lower.contains("\"apikey\"")
        || lower.contains("\"api_key\"")
        || lower.contains("\"accesstoken\"")
        || lower.contains("\"refreshtoken\"")
        || lower.contains("\"tokens\"")
        || lower.contains("\"oauth\"")
}

fn probe_cline_auth() -> Result<serde_json::Value, String> {
    let Some(providers) = home_dir().map(|h| {
        h.join(".cline")
            .join("data")
            .join("settings")
            .join("providers.json")
    }) else {
        return Ok(auth_result(
            "cline",
            "logged_out",
            "Cline is not authenticated (run `cline auth`)",
        ));
    };
    let text = fs::read_to_string(&providers).unwrap_or_default();
    if json_has_credential_markers(&text) {
        Ok(auth_result(
            "cline",
            "logged_in",
            "Cline provider credentials found",
        ))
    } else {
        Ok(auth_result(
            "cline",
            "logged_out",
            "Cline has no provider configured (run `cline auth`)",
        ))
    }
}

fn gcloud_adc_exists() -> bool {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        if PathBuf::from(appdata)
            .join("gcloud")
            .join("application_default_credentials.json")
            .exists()
        {
            return true;
        }
    }
    home_dir()
        .map(|h| {
            [".config", ".gcloud"].iter().any(|d| {
                h.join(d)
                    .join("application_default_credentials.json")
                    .exists()
            })
        })
        .unwrap_or(false)
}

fn probe_gemini_auth() -> Result<serde_json::Value, String> {
    let creds = home_dir().map(|h| h.join(".gemini").join("oauth_creds.json"));
    if creds.map(|p| p.exists()).unwrap_or(false)
        || env_var_set("GEMINI_API_KEY")
        || env_var_set("GOOGLE_API_KEY")
        || gcloud_adc_exists()
    {
        Ok(auth_result(
            "gemini",
            "logged_in",
            "Gemini credentials found (OAuth / API key / ADC)",
        ))
    } else {
        Ok(auth_result(
            "gemini",
            "logged_out",
            "Gemini is not logged in — run `gemini` and choose «Login with Google»",
        ))
    }
}

fn probe_pi_auth() -> Result<serde_json::Value, String> {
    let auth_json = home_dir().map(|h| h.join(".pi").join("agent").join("auth.json"));
    let has_file = auth_json.map(|p| p.exists()).unwrap_or(false);
    let env_key = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]
        .iter()
        .any(|k| env_var_set(k));
    if has_file || env_key {
        Ok(auth_result(
            "pi",
            "logged_in",
            "Pi credentials found (~/.pi/agent/auth.json or API key env)",
        ))
    } else {
        Ok(auth_result(
            "pi",
            "logged_out",
            "Pi is not authenticated — run `pi` and use `/login`",
        ))
    }
}

/// CodeBuddy keeps credentials in the OS keyring — only env vars or local
/// storage can be probed; absence is "unknown", never "logged_out".
fn probe_codebuddy_auth() -> Result<serde_json::Value, String> {
    if env_var_set("CODEBUDDY_API_KEY") || env_var_set("CODEBUDDY_AUTH_TOKEN") {
        return Ok(auth_result(
            "codebuddy",
            "logged_in",
            "CodeBuddy API key / auth token env var is set",
        ));
    }
    let storage = home_dir().map(|h| h.join(".codebuddy").join("local_storage"));
    let found = storage
        .map(|dir| {
            std::fs::read_dir(&dir)
                .map(|entries| {
                    entries.flatten().any(|entry| {
                        if !entry.file_name().to_string_lossy().ends_with(".info") {
                            return false;
                        }
                        let Ok(text) = fs::read_to_string(entry.path()) else {
                            return false;
                        };
                        text.contains("eyJ")
                            || text.contains("access_token")
                            || text.contains("refresh_token")
                    })
                })
                .unwrap_or(false)
        })
        .unwrap_or(false);
    if found {
        Ok(auth_result(
            "codebuddy",
            "logged_in",
            "CodeBuddy credentials found",
        ))
    } else {
        Ok(auth_result(
            "codebuddy",
            "unknown",
            "CodeBuddy stores credentials in the OS keyring — run `codebuddy` and use /login if sign-in is needed",
        ))
    }
}

fn probe_openclaw_auth() -> Result<serde_json::Value, String> {
    let agents_dir = home_dir().map(|h| h.join(".openclaw").join("agents"));
    let has_profile = agents_dir
        .map(|dir| {
            std::fs::read_dir(&dir)
                .map(|entries| {
                    entries.flatten().any(|entry| {
                        entry
                            .path()
                            .join("agent")
                            .join("auth-profiles.json")
                            .exists()
                    })
                })
                .unwrap_or(false)
        })
        .unwrap_or(false);
    let env_key = [
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "XAI_API_KEY",
        "OPENROUTER_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
    ]
    .iter()
    .any(|k| env_var_set(k));
    if has_profile || env_key {
        Ok(auth_result(
            "openclaw",
            "logged_in",
            "OpenClaw auth profile / API key found",
        ))
    } else {
        Ok(auth_result(
            "openclaw",
            "logged_out",
            "OpenClaw has no credentials (run `openclaw models auth login`)",
        ))
    }
}

fn probe_opencode_auth(model_id: Option<&str>) -> Result<serde_json::Value, String> {
    // OpenCode runs fine without login (local / free models), so absence of
    // credentials is "unknown", never "logged_out": the banner only appears
    // when an actual turn fails with an auth error.
    // Heal legacy key-only auth.json entries (OpenCode requires type: "api").
    let _ = crate::provider_usage::repair_opencode_auth_file();
    let Some(path) = crate::provider_usage::opencode_auth_path() else {
        return Ok(auth_result(
            "opencode",
            "unknown",
            "OpenCode has no saved login — auth optional for local/free models",
        ));
    };
    let stamp = file_mtime_stamp(&path);
    let text = fs::read_to_string(&path).unwrap_or_default();
    if let Some(provider) = opencode_model_provider(model_id) {
        if opencode_auth_has_provider(&text, provider) {
            Ok(with_stamp(
                auth_result(
                    "opencode",
                    "logged_in",
                    format!("OpenCode credentials found for {provider}"),
                ),
                stamp,
            ))
        } else {
            Ok(with_stamp(
                auth_result(
                    "opencode",
                    "unknown",
                    format!(
                        "OpenCode has no saved login for {provider} — auth optional for local/free models"
                    ),
                ),
                stamp,
            ))
        }
    } else if json_has_credential_markers(&text) {
        Ok(with_stamp(
            auth_result(
                "opencode",
                "logged_in",
                "OpenCode credentials found (auth.json)",
            ),
            stamp,
        ))
    } else {
        Ok(with_stamp(
            auth_result(
                "opencode",
                "unknown",
                "OpenCode has no saved login — auth optional for local/free models",
            ),
            stamp,
        ))
    }
}

/// OpenCode model ids are `provider/model` (e.g. `opencode-go/deepseek-v4.1-flash`).
pub(crate) fn opencode_model_provider(model_id: Option<&str>) -> Option<&str> {
    let model = model_id?.trim();
    let (provider, rest) = model.split_once('/')?;
    if provider.is_empty() || rest.trim().is_empty() {
        return None;
    }
    Some(provider)
}

pub(crate) fn opencode_auth_has_provider(text: &str, provider: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    match value.get(provider) {
        Some(entry) if !entry.is_null() => {
            grok_auth_has_credential(&entry.to_string())
                || json_has_credential_markers(&entry.to_string())
        }
        _ => false,
    }
}

fn probe_deepseek_auth() -> Result<serde_json::Value, String> {
    if env_var_set("DEEPSEEK_API_KEY") {
        return Ok(auth_result(
            "deepseek",
            "logged_in",
            "DeepSeek API key found in DEEPSEEK_API_KEY",
        ));
    }
    if crate::provider_usage::peek_provider_key("deepseek").is_some() {
        return Ok(auth_result(
            "deepseek",
            "logged_in",
            "DeepSeek API key found in OpenCode auth.json",
        ));
    }
    let creds = home_dir().map(|h| h.join(".dsh").join(".credentials.yaml"));
    if creds
        .as_ref()
        .map(|p| p.exists() && fs::metadata(p).map(|m| m.len() > 0).unwrap_or(false))
        .unwrap_or(false)
    {
        return Ok(auth_result(
            "deepseek",
            "logged_in",
            "DeepSeek credentials found (~/.dsh/.credentials.yaml)",
        ));
    }
    Ok(auth_result(
        "deepseek",
        "logged_out",
        "DeepSeek has no API key (set DEEPSEEK_API_KEY, add it in Provider keys, or run `dsh-acp login`)",
    ))
}

/// ZCode shares the desktop app's credentials: provider API keys in
/// `~/.zcode/v2/config.json`, OAuth tokens in the encrypted
/// `~/.zcode/v2/credentials.json`. Either one lets the runtime answer a
/// prompt without another login round.
fn probe_zcode_auth() -> Result<serde_json::Value, String> {
    let v2 = home_dir().map(|h| h.join(".zcode").join("v2"));
    let has_providers = v2
        .as_ref()
        .map(|dir| {
            fs::read_to_string(dir.join("config.json"))
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|value| {
                    value
                        .get("provider")
                        .and_then(Value::as_object)
                        .map(|providers| !providers.is_empty())
                })
                .unwrap_or(false)
        })
        .unwrap_or(false);
    if has_providers {
        return Ok(auth_result(
            "zcode",
            "logged_in",
            "ZCode credentials found (~/.zcode/v2/config.json)",
        ));
    }
    let has_tokens = v2
        .as_ref()
        .map(|dir| {
            let creds = dir.join("credentials.json");
            creds.exists() && fs::metadata(&creds).map(|m| m.len() > 0).unwrap_or(false)
        })
        .unwrap_or(false);
    if has_tokens {
        return Ok(auth_result(
            "zcode",
            "logged_in",
            "ZCode login found (~/.zcode/v2/credentials.json)",
        ));
    }
    Ok(auth_result(
        "zcode",
        "logged_out",
        "ZCode is signed out — click Sign in (`zcode login`), or install and sign in to the ZCode desktop app first",
    ))
}

/// Open `grok update` in its own console. The ACP process already running
/// keeps the old binary until the user starts a new session.
#[tauri::command(async)]
pub fn start_grok_update() -> Result<serde_json::Value, String> {
    start_cli_login(
        "grok",
        &["update"],
        "grok-build",
        "Opened `grok update` — when it finishes, start a new session so the new CLI is picked up.",
    )
}

/// Kick off an agent's native login (browser / CLI / TUI flow).
/// Non-blocking spawn; the flow runs in its own console window.
#[tauri::command(async)]
pub fn start_agent_login(agent_id: String) -> Result<serde_json::Value, String> {
    let (bin, args, id, message) = match agent_id.as_str() {
        "claude-code" | "claude" => (
            "claude",
            &["auth", "login"][..],
            "claude-code",
            "Opened Claude login — complete sign-in in the browser/terminal window, then return here.",
        ),
        "codex" | "codex-acp" => (
            "codex",
            &["login"][..],
            "codex",
            "Opened Codex login — complete sign-in in the browser window, then return here.",
        ),
        "grok-build" | "grok" => (
            "grok",
            &["login"][..],
            "grok-build",
            "Opened Grok login — complete sign-in in the browser window (tokens last ~7 days), then return here.",
        ),
        "kimi-code" | "kimi" => (
            "kimi",
            &["login"][..],
            "kimi-code",
            "Opened Kimi login — finish the device-code flow in the terminal window, then return here.",
        ),
        "cursor" => (
            "cursor-agent",
            &["login"][..],
            "cursor",
            "Opened Cursor login — complete sign-in in the browser window, then return here.",
        ),
        "openclaw" => (
            "openclaw",
            &["models", "auth", "login"][..],
            "openclaw",
            "Opened OpenClaw login — follow the prompts in the terminal window, then return here.",
        ),
        "cline" => (
            "cline",
            &["auth"][..],
            "cline",
            "Opened Cline auth — choose a provider and sign in in the terminal window, then return here.",
        ),
        "gemini" => (
            "gemini",
            &[][..],
            "gemini",
            "Opened Gemini CLI — select «Login with Google» in the terminal window, then return here.",
        ),
        "pi" => (
            "pi",
            &[][..],
            "pi",
            "Opened Pi — run `/login` in the terminal window, then return here.",
        ),
        "codebuddy" => (
            "codebuddy",
            &[][..],
            "codebuddy",
            "Opened CodeBuddy — run `/login` in the terminal window, then return here.",
        ),
        "opencode" => (
            "opencode",
            &["auth", "login"][..],
            "opencode",
            "Opened OpenCode login — complete sign-in in the terminal window, then return here.",
        ),
        "deepseek" | "deepseek-acp" => (
            "dsh-acp",
            &["login"][..],
            "deepseek",
            "Opened dsh-acp login — store an API key (or set DEEPSEEK_API_KEY), then return here.",
        ),
        "zcode" | "zcode-acp" => {
            // Desktop-only installs have no `zcode` on PATH — drive the
            // bundled CLI through node in its own console instead.
            if crate::process_util::resolve_spawn_command("zcode").is_ok() {
                (
                    "zcode",
                    &["login"][..],
                    "zcode",
                    "Opened ZCode login — finish the browser sign-in, then return here.",
                )
            } else {
                let cjs = crate::acp::zcode_bin_path().ok_or(
                    "`zcode` is not on PATH and no ZCode desktop install was found — \
                     install ZCode first, then Sign in again",
                )?;
                return start_zcode_cjs_login(&cjs);
            }
        }
        // Antigravity has no login CLI: drive the ACP `authenticate` browser
        // flow through a one-shot server process (issue #14).
        "antigravity" | "agy-acp-server" => return crate::antigravity_login::start_login(),
        _ => return Err(format!("No in-app login flow for agent `{agent_id}`")),
    };
    start_cli_login(bin, args, id, message)
}

/// 订阅族统一的「切换账号」：同一时间只保留一个活动登录——先登出当前账号，
/// 再打开该族官方 CLI 的登录窗口换另一个账号（Antigravity 无 CLI，走浏览器
/// 重授权，新账号授权完成后才替换 live token）。
#[tauri::command(async)]
pub fn agent_switch_account(agent_id: String) -> Result<serde_json::Value, String> {
    match agent_id.as_str() {
        "antigravity" | "agy-acp-server" => crate::antigravity_login::start_switch(),
        "claude-code" | "claude" => {
            logout_cli_for_switch("claude", &["auth", "logout"]);
            start_cli_login(
                "claude",
                &["auth", "login"],
                "claude-code",
                "Opened Claude login for another account — complete sign-in in the browser/terminal window, then return here.",
            )
        }
        "codex" | "codex-acp" => {
            // codex 的登出是顶层命令 `codex logout`（不是 `codex login logout`）。
            logout_cli_for_switch("codex", &["logout"]);
            start_cli_login(
                "codex",
                &["login"],
                "codex",
                "Opened Codex login for another account — complete sign-in in the browser window, then return here.",
            )
        }
        "grok-build" | "grok" => {
            logout_cli_for_switch("grok", &["logout"]);
            start_cli_login(
                "grok",
                &["login"],
                "grok-build",
                "Opened Grok login for another account — complete sign-in in the browser window (tokens last ~7 days), then return here.",
            )
        }
        _ => Err(format!("No in-app switch-account flow for agent `{agent_id}`")),
    }
}

/// 「切换账号」前同步跑官方 CLI 的 logout：带超时、不弹控制台；失败或非零
/// 退出只记日志后忽略——登出失败不挡后面的登录窗口。调用方是 async 命令线程，
/// 这里绝不能在持锁状态下调（`run_cli_status` 会等子进程退出）。
fn logout_cli_for_switch(bin: &str, args: &[&str]) {
    match run_cli_status(bin, args) {
        Ok((true, _)) => crate::debug_log::append(
            "auth",
            "info",
            "",
            &format!("switch logout {bin} {}", args.join(" ")),
            None,
        ),
        Ok((false, text)) => crate::debug_log::append(
            "auth",
            "warn",
            "",
            &format!("switch logout {bin} exited non-zero"),
            Some(&format!(
                "args={args:?} output={}",
                text.chars().take(240).collect::<String>()
            )),
        ),
        Err(error) => crate::debug_log::append(
            "auth",
            "warn",
            "",
            &format!("switch logout {bin} failed"),
            Some(&format!("args={args:?} error={error}")),
        ),
    }
}

/// `node <zcode.cjs> login` in its own console — for machines where only the
/// ZCode desktop install exists (no `zcode` shim on PATH).
fn start_zcode_cjs_login(cjs: &Path) -> Result<serde_json::Value, String> {
    use std::process::{Command, Stdio};
    let resolved = crate::process_util::resolve_spawn_command("node")
        .map_err(|error| format!("`node` not found on PATH: {error}"))?;
    let cjs = cjs.display().to_string();
    let mut command = Command::new(&resolved.program);
    resolved.apply_to(&mut command);
    command
        .args([&cjs, "login"])
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
    command
        .spawn()
        .map_err(|error| format!("Start `node zcode.cjs login` failed: {error}"))?;
    crate::debug_log::append(
        "auth",
        "info",
        "",
        "started zcode login (desktop CLI via node)",
        Some(&cjs),
    );
    Ok(serde_json::json!({
        "agentId": "zcode",
        "started": true,
        "message": "Opened ZCode login — finish the browser sign-in, then return here.",
    }))
}

/// Spawn the agent's login command in its own console window.
///
/// Windows: CREATE_NEW_CONSOLE gives the OAuth / TUI flow a real TTY so it can
/// print a device-code URL or open a browser. Do NOT combine it with
/// DETACHED_PROCESS — Windows rejects that pair with ERROR_INVALID_PARAMETER.
fn start_cli_login(
    bin: &str,
    args: &[&str],
    agent_id: &str,
    message: &str,
) -> Result<serde_json::Value, String> {
    use std::process::{Command, Stdio};
    let resolved = crate::process_util::resolve_spawn_command(bin)
        .map_err(|error| format!("`{bin}` not found on PATH: {error}"))?;
    let mut command = Command::new(&resolved.program);
    resolved.apply_to(&mut command);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
    command
        .spawn()
        .map_err(|error| format!("Start `{bin} {args:?}` failed: {error}"))?;
    crate::debug_log::append(
        "auth",
        "info",
        "",
        &format!("started {bin} login"),
        Some(&format!(
            "agent={agent_id} program={} prefix={:?}",
            resolved.program, resolved.prefix_args
        )),
    );
    Ok(serde_json::json!({
        "agentId": agent_id,
        "started": true,
        "message": message,
    }))
}

