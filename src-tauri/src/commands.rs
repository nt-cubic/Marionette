use crate::models::{AgentCommandStatus, AgentConfig, Project, Session};
use crate::AppState;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

/// Navigate a labeled webview (used to blank / restore detached shells without destroy).
#[tauri::command]
pub fn navigate_webview(label: String, url: String, app: AppHandle) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("navigate_webview");
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("No webview window `{label}`"))?;
    // Relative asset paths (index.html?…) and about:blank both work via JS replace
    // after hide; Url::parse is awkward for relative production assets.
    let js = format!(
        "try{{window.location.replace({})}}catch(e){{}}",
        serde_json::to_string(&url).unwrap_or_else(|_| "\"about:blank\"".into())
    );
    win.eval(&js)
        .map_err(|e| format!("eval navigate failed: {e}"))
}

#[tauri::command(async)]
pub fn list_projects(state: State<'_, AppState>) -> Result<Vec<Project>, String> {
    let _trace = crate::debug_log::CmdTrace::new("list_projects");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.list_projects()
}

#[tauri::command(async)]
pub fn add_project(path: String, state: State<'_, AppState>) -> Result<Project, String> {
    let _trace = crate::debug_log::CmdTrace::new("add_project");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.add_project(path)
}

/// Consume the folder path from `--open-path` / Explorer "在此处打开 Marionette" (once).
#[tauri::command]
pub fn take_launch_open_path() -> Option<String> {
    let _trace = crate::debug_log::CmdTrace::new("take_launch_open_path");
    crate::shell_integration::take_launch_open_path()
}

/// Get the default folder for Chat — the launch path when it is still pending,
/// otherwise the Marionette process working directory.
#[tauri::command]
pub fn get_default_folder() -> Result<String, String> {
    let _trace = crate::debug_log::CmdTrace::new("get_default_folder");
    crate::shell_integration::peek_launch_open_path()
        .or_else(|| crate::app_paths::current_dir().ok())
        .ok_or_else(|| "Unable to determine default folder".to_string())
}

/// Open a folder — as a project if it has `.marionette`, otherwise as a chat session.
#[tauri::command(async)]
pub fn open_here(
    path: String,
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _trace = crate::debug_log::CmdTrace::new("open_here");
    if crate::storage::StorageService::has_marionette_dir(&path) {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let project = storage.add_project(path)?;
        return Ok(serde_json::json!({
            "kind": "project",
            "project": project,
        }));
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let resolved_agent = if agent_id.trim().is_empty() {
        "opencode".to_string()
    } else {
        agent_id
    };
    let session = storage.create_chat_session(
        resolved_agent,
        format!("Chat · {}", folder_name(&path)),
        &path,
        None,
    )?;
    Ok(serde_json::json!({
        "kind": "chat",
        "session": session,
    }))
}

fn folder_name(path: &str) -> String {
    path.trim_end_matches(['\\', '/'])
        .rsplit(['\\', '/'])
        .find(|name| !name.is_empty())
        .unwrap_or("Folder")
        .to_string()
}

/// Create a Chat session in the global Chat store. `origin` only accepts
/// `"memo"` (收纳盒-derived dialogs, listed in the shelf's own group) or
/// `"diagnostic"` (a triage chat started from the diagnostic bundle);
/// anything else falls back to `"user"`.
#[tauri::command(async)]
pub fn create_chat_session(
    agent_id: String,
    label: String,
    cwd: Option<String>,
    origin: Option<String>,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("create_chat_session");
    let default_folder = cwd
        .filter(|path| !path.trim().is_empty())
        .or_else(crate::shell_integration::peek_launch_open_path)
        .or_else(|| crate::app_paths::current_dir().ok())
        .ok_or_else(|| "Unable to determine Chat folder".to_string())?;
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let origin = match origin.as_deref() {
        Some("memo") => Some("memo"),
        Some("diagnostic") => Some("diagnostic"),
        _ => None,
    };
    storage.create_chat_session(agent_id, label, &default_folder, origin)
}

/// Native folder picker for the Add Project dialog. `None` = user cancelled.
#[tauri::command]
pub fn pick_folder() -> Result<Option<String>, String> {
    let _trace = crate::debug_log::CmdTrace::new("pick_folder");
    let picked = rfd::FileDialog::new()
        .set_title("Select project folder")
        .pick_folder()
        .map(|path| path.to_string_lossy().to_string());
    Ok(picked)
}

/// Native "Save as" for exported Markdown (and any other text dump).
/// `Ok(None)` = the user cancelled. Failures are write errors after a path was chosen.
#[tauri::command]
pub fn save_text_file(default_name: String, contents: String) -> Result<Option<String>, String> {
    let _trace = crate::debug_log::CmdTrace::new("save_text_file");
    let picked = rfd::FileDialog::new()
        .set_title(&crate::ts!("导出对话", "Export conversation"))
        .set_file_name(&default_name)
        .add_filter("Markdown", &["md"])
        .save_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    fs::write(&path, contents.as_bytes()).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Native multi-file picker for Composer「+」. Empty vec = user cancelled.
///
/// HTML `<input type="file">` in the webview often only yields `file.name`
/// (no absolute path). Native dialog returns real filesystem paths so
/// outside-project grant + agent open-by-path both work.
#[tauri::command]
pub fn pick_files() -> Result<Vec<String>, String> {
    let _trace = crate::debug_log::CmdTrace::new("pick_files");
    let picked = rfd::FileDialog::new()
        .set_title("Add files")
        .pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect();
    Ok(picked)
}

#[tauri::command(async)]
pub fn delete_project(project_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("delete_project");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.delete_project(&project_id)
}

/// Reorder the global project list (`projects.json` array order = shelf order).
#[tauri::command(async)]
pub fn reorder_projects(
    ordered_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<Project>, String> {
    let _trace = crate::debug_log::CmdTrace::new("reorder_projects");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.reorder_projects(&ordered_ids)
}

/// Move a project to the left shelf (`loaded`) or the project library
/// (`library`). Only the project index is written; sessions stay on disk.
#[tauri::command(async)]
pub fn set_project_shelf(
    project_id: String,
    shelf: String,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_project_shelf");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_project_shelf(&project_id, &shelf)
}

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
fn apply_runtime_gate(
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
fn npm_install_args(package: &str) -> Vec<String> {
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
    pub skipped: u32,
    pub failed: u32,
    pub removed: u32,
    pub redirected: Vec<SessionRedirect>,
    pub sessions: Vec<Session>,
}

/// Scan CLI stores for this project, write matching conversations as normal
/// Marionette sessions (idempotent), and return the project's session list.
#[tauri::command]
pub async fn refresh_external_sessions(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<ExternalRefreshResult, String> {
    let _trace = crate::debug_log::CmdTrace::new("refresh_external_sessions");
    let root_path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage
            .list_projects()?
            .into_iter()
            .find(|p| p.id == project_id)
            .ok_or_else(|| format!("Unknown project: {project_id}"))?
            .root_path
    };
    let convs = tauri::async_runtime::spawn_blocking({
        let root_path = root_path.clone();
        move || crate::parsers::list_all(&root_path)
    })
    .await
    .map_err(|e| format!("external scan join: {e}"))?;

    let mut added = 0u32;
    let mut updated = 0u32;
    let mut skipped = 0u32;
    let mut failed = 0u32;
    let mut removed = 0u32;
    let mut redirected = Vec::new();

    let mut index = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let listed = storage.list_sessions_all(&project_id)?;
        listed
            .iter()
            .map(|session| {
                let live = state.acp.is_live(&session.id);
                crate::parsers::dedup::row_from_session(session, live)
            })
            .collect::<Vec<_>>()
    };

    for (drop_id, keep_id) in crate::parsers::dedup::import_ids_to_drop(&index) {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        match storage.delete_session(&project_id, &drop_id) {
            Ok(()) => {
                removed += 1;
                redirected.push(SessionRedirect {
                    from: drop_id.clone(),
                    to: keep_id,
                });
                index.retain(|row| row.id != drop_id);
            }
            Err(e) => {
                crate::debug_log::append(
                    "external",
                    "warn",
                    "",
                    "drop duplicate import failed",
                    Some(&e),
                );
            }
        }
    }

    for conv in convs {
        let session_id = crate::parsers::imported_session_id(&conv.source, &conv.native_id);
        let title_twin = crate::parsers::dedup::find_match(&index, &conv, &session_id, None)
            .and_then(|(row, kind)| (row.id != session_id).then(|| (row.id.clone(), kind)));
        if let Some((twin_id, kind)) = title_twin {
            let storage = state
                .storage
                .lock()
                .map_err(|_| "Storage lock poisoned".to_string())?;
            let _ = storage.remember_native_session_id(&twin_id, &conv.native_id);
            if let Some(row) = index.iter_mut().find(|row| row.id == twin_id) {
                if !row.native_ids.iter().any(|id| id == &conv.native_id) {
                    row.native_ids.push(conv.native_id.clone());
                }
            }
            skipped += 1;
            crate::debug_log::append(
                "external",
                "info",
                &twin_id,
                &format!("skip CLI clone ({kind:?}) {}", conv.native_id),
                None,
            );
            continue;
        }
        let existing_live = index
            .iter()
            .find(|row| row.id == session_id)
            .map(|row| row.live);
        let need_load = match existing_live {
            None => true,
            Some(live) => {
                let session = {
                    let storage = state
                        .storage
                        .lock()
                        .map_err(|_| "Storage lock poisoned".to_string())?;
                    storage.find_session(&session_id)?
                };
                let ours_newer = session
                    .as_ref()
                    .map(|s| {
                        crate::parsers::util::recency_ms(&s.last_active_at)
                            >= crate::parsers::util::recency_ms(
                                conv.last_active_at
                                    .as_deref()
                                    .or(conv.started_at.as_deref())
                                    .unwrap_or(""),
                            )
                            && crate::parsers::util::recency_ms(&s.last_active_at) > 0
                    })
                    .unwrap_or(false);
                !live && !ours_newer
            }
        };
        let events = if need_load {
            let source = conv.source.clone();
            let locator = conv.locator.clone();
            match tauri::async_runtime::spawn_blocking(move || {
                crate::parsers::load_one(&source, &locator)
            })
            .await
            {
                Ok(Ok(mut events)) => {
                    for event in &mut events {
                        if let Some(obj) = event.as_object_mut() {
                            obj.insert("sessionId".into(), serde_json::json!(session_id.clone()));
                        }
                    }
                    events
                }
                Ok(Err(e)) => {
                    crate::debug_log::append(
                        "external",
                        "warn",
                        "",
                        &format!("{} load failed", conv.source),
                        Some(&e),
                    );
                    failed += 1;
                    continue;
                }
                Err(e) => {
                    crate::debug_log::append(
                        "external",
                        "warn",
                        "",
                        "external load join failed",
                        Some(&e.to_string()),
                    );
                    failed += 1;
                    continue;
                }
            }
        } else {
            Vec::new()
        };

        if crate::parsers::dedup::events_are_resume_injection(&events) {
            skipped += 1;
            continue;
        }
        let first_user = crate::parsers::dedup::first_user_from_events(&events);
        if !first_user.is_empty() {
            let text_twin =
                crate::parsers::dedup::find_match(&index, &conv, &session_id, Some(&first_user))
                    .and_then(|(row, kind)| (row.id != session_id).then(|| (row.id.clone(), kind)));
            if let Some((twin_id, kind)) = text_twin {
                let storage = state
                    .storage
                    .lock()
                    .map_err(|_| "Storage lock poisoned".to_string())?;
                let _ = storage.remember_native_session_id(&twin_id, &conv.native_id);
                if let Some(row) = index.iter_mut().find(|row| row.id == twin_id) {
                    if !row.native_ids.iter().any(|id| id == &conv.native_id) {
                        row.native_ids.push(conv.native_id.clone());
                    }
                }
                skipped += 1;
                crate::debug_log::append(
                    "external",
                    "info",
                    &twin_id,
                    &format!("skip CLI clone ({kind:?}) {}", conv.native_id),
                    None,
                );
                continue;
            }
        }

        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        match storage.import_cli_session(
            &project_id,
            &session_id,
            &conv.agent_id,
            &conv.title,
            conv.started_at.as_deref(),
            conv.last_active_at.as_deref(),
            Some(conv.native_id.as_str()),
            events,
        ) {
            Ok(("added", session)) => {
                added += 1;
                index.push(crate::parsers::dedup::row_from_session(&session, false));
            }
            Ok(("updated", _)) => updated += 1,
            Ok(_) => skipped += 1,
            Err(e) => {
                crate::debug_log::append("external", "warn", "", "import failed", Some(&e));
                failed += 1;
            }
        }
    }

    let sessions = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.list_sessions_healed(&project_id, |session_id| state.acp.is_live(session_id))?
    };

    crate::debug_log::append(
        "external",
        "info",
        "",
        &format!(
            "refresh {project_id}: added={added} updated={updated} skipped={skipped} failed={failed} removed={removed}"
        ),
        None,
    );

    Ok(ExternalRefreshResult {
        added,
        updated,
        skipped,
        failed,
        removed,
        redirected,
        sessions,
    })
}

#[tauri::command(async)]
pub fn list_sessions(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<Session>, String> {
    let _trace = crate::debug_log::CmdTrace::new("list_sessions");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    // Only this process can own a live agent — anything else on disk is stale.
    storage.list_sessions_healed(&project_id, |session_id| state.acp.is_live(session_id))
}

#[tauri::command(async)]
pub fn create_session(
    project_id: String,
    agent_id: String,
    label: String,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("create_session");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.create_session(&project_id, agent_id, label)
}

/// Create a hidden child session for `@agent` delegate (not listed in shelf).
#[tauri::command(async)]
pub fn create_child_session(
    project_id: String,
    parent_session_id: String,
    agent_id: String,
    label: String,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("create_child_session");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let session = storage.create_child_session(&project_id, &parent_session_id, agent_id, label)?;
    crate::acp::register_parent_session(&session.id, &parent_session_id);
    Ok(session)
}

#[tauri::command(async)]
pub fn update_session_agent(
    session_id: String,
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_agent");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_agent(&session_id, &agent_id)
}

/// Persist per-dialog Composer prefs (model / mode / effort / speed / always-approve).
#[tauri::command(async)]
pub fn update_session_prefs(
    session_id: String,
    preferred_model: Option<String>,
    preferred_mode: Option<String>,
    preferred_effort: Option<f64>,
    preferred_effort_id: Option<String>,
    preferred_speed: Option<String>,
    preferred_always_approve: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_prefs");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_prefs(
        &session_id,
        preferred_model,
        preferred_mode,
        preferred_effort,
        preferred_effort_id,
        preferred_speed,
        preferred_always_approve,
    )
}

#[tauri::command(async)]
pub fn delete_session(
    project_id: String,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("delete_session");
    crate::links::forget_session(&session_id);
    crate::acp::unregister_parent_session(&session_id);
    crate::acp::set_detached_visible(&session_id, false);
    // Belt-and-suspenders: deleting a session must never leave an orphan ACP
    // process behind. The frontend already stops running sessions before this
    // command, but its decision relies on a status snapshot (exited-but-alive
    // sessions would otherwise leak). `acp.stop` is idempotent — an already
    // stopped session simply has no entry in the map and is skipped.
    // Called before taking the storage lock so the lock order stays
    // acp-then-storage everywhere (matches stop_acp_session).
    let _ = state.acp.stop(&session_id);
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let result = storage.delete_session(&project_id, &session_id);
    // The transcript is gone; its search sidecar must not outlive it (a stale
    // sidecar would serve hits for a deleted conversation until rebuilt).
    if let Ok(global_dir) = crate::app_paths::global_dir() {
        crate::transcript_search::forget_idx(&global_dir, &session_id);
    }
    result
}

/// Plan 5B: the 60s frontend tick reports whether agent work is in flight;
/// the hold decision (battery, 4h cap, release grace) lives in keep_awake.rs.
#[tauri::command(async)]
pub fn keep_awake_set(active: bool) {
    crate::keep_awake::set_keep_awake(active);
}

/// Cross-session transcript body search (plan 4A / S10). The frontend supplies
/// the candidate sessions in shelf order; the storage lock is held only to
/// resolve transcript paths — the scan itself reads files lock-free.
#[tauri::command(async)]
pub fn transcript_search(
    query: String,
    sessions: Vec<crate::transcript_search::SearchSessionInput>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<crate::transcript_search::TranscriptSearchHit>, String> {
    let _trace = crate::debug_log::CmdTrace::new("transcript_search");
    let global_dir = crate::app_paths::global_dir()?;
    let path_map: HashMap<String, PathBuf> = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        sessions
            .iter()
            .filter_map(|s| storage.transcript_path_for(&s.id).ok().map(|p| (s.id.clone(), p)))
            .collect()
    };
    crate::transcript_search::search_transcripts(
        &global_dir,
        &sessions,
        &|id| path_map.get(id).cloned(),
        &query,
        limit.unwrap_or(12),
    )
}

#[tauri::command(async)]
pub fn update_session_label(
    session_id: String,
    label: String,
    label_source: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_label");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_label(&session_id, &label, label_source.as_deref())
}

/// Pin / unpin a dialog in the left shelf. Returns the saved row so the shelf
/// can adopt the authoritative pin timestamp.
#[tauri::command(async)]
pub fn set_session_pinned(
    session_id: String,
    pinned: bool,
    state: State<'_, AppState>,
) -> Result<crate::models::Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_session_pinned");
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_session_pinned(&session_id, pinned)
}

/// Persist dialog runtime status (`starting` / `running` / `waiting` / …).
/// Detached windows read this via list_sessions so Interrupt vs Send matches
/// the live turn — ACP start alone used to leave the file stuck on `running`.
#[tauri::command(async)]
pub fn update_session_status(
    session_id: String,
    status: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("update_session_status");
    let allowed = matches!(
        status.as_str(),
        "starting" | "running" | "waiting" | "exited" | "error"
    );
    if !allowed {
        return Err(format!("invalid session status: {status}"));
    }
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_status(&session_id, &status)
}

/// Persist the presentation-lifecycle override (`settled` / `snoozed` /
/// `archived` / `working`). Presentation state never touches the process —
/// parking/starting stays exactly where it was (P1-11 red line).
#[tauri::command(async)]
pub fn set_session_presentation(
    session_id: String,
    state: String,
    snoozed_until: Option<String>,
    state_ctx: State<'_, AppState>,
) -> Result<crate::models::Session, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_session_presentation");
    let storage = state_ctx
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.set_session_presentation(&session_id, &state, snoozed_until.as_deref())
}

/// The frontend's `applied_seq` (highest `acp-event` seq whose effects are in
/// the transcript being written) as a cursor bound to this app run. Absent for
/// callers that do not track one — nothing is stamped then.
fn transcript_cursor(
    applied_seq: Option<u64>,
) -> Option<crate::storage::TranscriptCursor<'static>> {
    applied_seq
        .filter(|seq| *seq > 0)
        .map(|seq| crate::storage::TranscriptCursor {
            seq,
            run: crate::acp::run_id(),
        })
}

#[tauri::command(async)]
pub fn write_transcript(
    session_id: String,
    events: Vec<serde_json::Value>,
    applied_seq: Option<u64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    let cursor = transcript_cursor(applied_seq);
    let result = crate::storage::StorageService::write_transcript_file(&path, &events, cursor);
    if result.is_ok() {
        if let Some(cursor) = &cursor {
            crate::acp_journal::note_applied(&session_id, cursor.seq);
        }
    }
    result
}

/// Detached SPA claims (or releases) ownership of a session's ACP event stream.
#[tauri::command(async)]
pub fn set_detached_session_owner(session_id: String, visible: bool) {
    crate::acp::set_detached_visible(&session_id, visible);
}

/// UI reports per-session stream interest (0 hidden / 1 visible-unfocused /
/// 2 focused) so Rust can defer+coalesce text chunks for sessions the user is
/// not looking at. Full map semantics: omitted ids keep their current level.
#[tauri::command(async)]
pub fn set_stream_interests(levels: HashMap<String, u8>) {
    crate::acp::set_stream_interests(&levels);
}

/// 窗口化读取：`tail = Some(n)` → 只取末尾 n 行（首开秒开超长转录）；
/// `tail = None` → 全量（导出 / 编辑重发补头 / 标签修复等全量消费者）。
/// 路径解析在锁内、文件读在锁外（2026-11-06）：24MB 转录的顺序读是秒级
/// IO，持全局 storage 锁跑会饿死所有其它命令（写路径早已同款）。
#[tauri::command(async)]
pub fn load_transcript(
    session_id: String,
    tail: Option<usize>,
    state: State<'_, AppState>,
) -> Result<crate::storage::TranscriptPage, String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    match tail {
        None => {
            let events = crate::storage::StorageService::load_transcript_file(&path, &session_id)?;
            Ok(crate::storage::TranscriptPage {
                total_lines: events.len(),
                first_line: 0,
                // This read reached the end of the file, so its last row can
                // carry the delivery cursor.
                applied_seq: crate::storage::applied_cursor_of(&events),
                events,
            })
        }
        Some(count) => crate::storage::StorageService::load_transcript_window_file(
            &path,
            &session_id,
            None,
            count,
        ),
    }
}

/// 向上翻页：读 `[first_line, first_line + count)`。锁外读，同上。
#[tauri::command(async)]
pub fn load_transcript_window(
    session_id: String,
    first_line: usize,
    count: usize,
    state: State<'_, AppState>,
) -> Result<crate::storage::TranscriptPage, String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    crate::storage::StorageService::load_transcript_window_file(
        &path,
        &session_id,
        Some(first_line),
        count,
    )
}

/// 流式落盘快路径：把**纯新增**事件追加到文件尾（见 storage 的
/// `append_transcript_file`——语义前提由前端「前缀引用全等」判定保证）。
#[tauri::command(async)]
pub fn append_transcript_events(
    session_id: String,
    events: Vec<serde_json::Value>,
    applied_seq: Option<u64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cursor = transcript_cursor(applied_seq);
    // Nothing new to append still means the transcript on disk is complete up
    // to the cursor: the journal may release what it holds for this dialog.
    if events.is_empty() {
        if let Some(cursor) = &cursor {
            crate::acp_journal::note_applied(&session_id, cursor.seq);
        }
        return Ok(());
    }
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    let result = crate::storage::StorageService::append_transcript_file(&path, &events, cursor);
    if result.is_ok() {
        if let Some(cursor) = &cursor {
            crate::acp_journal::note_applied(&session_id, cursor.seq);
        }
    }
    result
}

/// Page-load repair (2026-12-06): a dialog stored as `running` whose agent
/// process is alive with no prompt awaiting a response never saw its turn end
/// — the boundary event arrived while no page was listening (reload, renderer
/// kill). Demote it to `waiting`. Called once per page load, before the first
/// `list_sessions`: while the app runs, `running` without a prompt in flight is
/// legitimate for a moment (send clicked, prompt not yet written) and for
/// agents that continue after the prompt response (re-entry).
#[tauri::command(async)]
pub fn settle_stale_sessions(state: State<'_, AppState>) -> Result<usize, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let acp = &state.acp;
    let process_alive = |session_id: &str| Some(acp.is_live(session_id));
    let prompt_in_flight = |session_id: &str| acp.prompt_in_flight(session_id);
    let mut settled = storage.settle_stale_running(
        crate::app_paths::CHAT_PROJECT_ID,
        process_alive,
        prompt_in_flight,
    )?;
    for project in storage.list_projects()? {
        settled += storage.settle_stale_running(&project.id, process_alive, prompt_in_flight)?;
    }
    if settled > 0 {
        crate::debug_log::append(
            "storage",
            "info",
            "",
            &format!("page load settled {settled} dialog(s) left running by a turn that already ended"),
            None,
        );
    }
    Ok(settled)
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

fn file_mtime_stamp(path: &Path) -> Option<u64> {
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
fn classify_codex_status(exit_ok: bool, text: &str) -> &'static str {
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
fn grok_auth_has_credential(text: &str) -> bool {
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
fn kimi_config_has_credential(text: &str) -> bool {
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
fn json_has_credential_markers(text: &str) -> bool {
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
fn opencode_model_provider(model_id: Option<&str>) -> Option<&str> {
    let model = model_id?.trim();
    let (provider, rest) = model.split_once('/')?;
    if provider.is_empty() || rest.trim().is_empty() {
        return None;
    }
    Some(provider)
}

fn opencode_auth_has_provider(text: &str, provider: &str) -> bool {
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

/// Replay ACP events the calling window missed (a frozen main thread, a page
/// that was reloading or had its renderer replaced — a merely suspended page
/// loses nothing, WebView2 queues for it). `since_seq` is the last seq the
/// window processed, normally the transcript's delivery cursor; `target` is
/// the caller's event target ("main" or "detached-<id>") so events owned by
/// the other window are never handed out. Off the main thread: a catch-up that
/// falls back to the on-disk journal reads a file, and that must never stall
/// the window.
#[tauri::command(async)]
pub fn acp_replay_events(
    session_id: String,
    since_seq: u64,
    target: Option<String>,
    limit: Option<usize>,
) -> Vec<crate::acp::AcpEvent> {
    crate::acp::replay_events(
        &session_id,
        since_seq,
        target.as_deref().unwrap_or("main"),
        limit.unwrap_or(512).clamp(1, 2048),
    )
}

/// Async so the handshake runs on a blocking pool and does not stall the webview
/// (IME / typing) while OpenCode/Claude spawn + initialize.
#[tauri::command]
pub async fn start_acp_session(
    app: AppHandle,
    session_id: String,
    command: String,
    args: Vec<String>,
    cwd: String,
    state: State<'_, AppState>,
) -> Result<crate::acp::CapabilitySnapshot, String> {
    crate::debug_log::append(
        "acp",
        "info",
        &session_id,
        &format!("start_acp_session {command}"),
        Some(&cwd),
    );

    // session.agentId is the source of truth for which harness owns this dialog,
    // and it decides what project context gets lent to it.
    let agent_id = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let found = storage.find_session(&session_id).ok().flatten();
        if let Some(ref session) = found {
            if let Some(parent) = session
                .parent_session_id
                .as_deref()
                .filter(|id| !id.is_empty())
            {
                crate::acp::register_parent_session(&session_id, parent);
            }
        }
        found.map(|session| session.agent_id)
    };

    let acp = state.acp.clone();
    let staff_session = crate::chief::staff_commands::profile_for_session(&session_id).is_some();
    let app_for_start = app.clone();
    let sid = session_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        acp.start(app_for_start, sid, command, args, cwd, agent_id)
    })
    .await
    .map_err(|error| format!("ACP start task failed: {error}"))?;

    match result {
        Ok(caps) => {
            if staff_session {
                if let Err(error) = crate::chief::runner::enforce_read_only(&app, &session_id) {
                    let _ = state.acp.stop(&session_id);
                    return Err(format!(
                        "员工会话必须使用 Agent 的只读/plan 权限；当前 Agent 无法强制只读：{error}"
                    ));
                }
            }
            {
                let storage = state
                    .storage
                    .lock()
                    .map_err(|_| "Storage lock poisoned".to_string())?;
                storage.update_session_status(&session_id, "running")?;
                if let Some(native) = state.acp.agent_session_id(&session_id) {
                    if let Err(error) = storage.remember_native_session_id(&session_id, &native) {
                        crate::debug_log::append(
                            "acp",
                            "warn",
                            &session_id,
                            "remember native session id failed",
                            Some(&error),
                        );
                    }
                }
            }
            crate::debug_log::append(
                "acp",
                "info",
                &session_id,
                &format!(
                    "ready models={} modes={}",
                    caps.models.len(),
                    caps.modes.len()
                ),
                caps.current_model.as_deref(),
            );
            Ok(caps)
        }
        Err(error) => {
            crate::debug_log::append("acp", "error", &session_id, "start failed", Some(&error));
            Err(error)
        }
    }
}

// Everything that talks to a live agent process runs off the main thread.
// A plain `#[tauri::command]` executes on the main thread, so any wait inside
// it freezes the whole window — that is how a stuck turn used to take the UI
// down with it when the user hit pause. `(async)` keeps the sync body and just
// moves it onto the async runtime.
#[tauri::command(async)]
pub fn send_acp_prompt(
    session_id: String,
    text: String,
    image_paths: Option<Vec<String>>,
    file_paths: Option<Vec<String>>,
    probe: Option<bool>,
    silent: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let probe_turn = probe.unwrap_or(false);
    let silent_turn = silent.unwrap_or(false);
    // Mark before writing the prompt: a very fast adapter may answer before
    // the command thread runs the post-send bookkeeping.
    if probe_turn {
        crate::desktop_notify::mark_probe_turn(&session_id);
    }
    if silent_turn {
        crate::desktop_notify::mark_silent_turn(&session_id);
    }
    if probe_turn || silent_turn {
        crate::links::note_silent(&session_id);
    }
    let result = state.acp.send_prompt(
        &session_id,
        text,
        image_paths.unwrap_or_default(),
        file_paths.unwrap_or_default(),
    );
    if result.is_err() {
        crate::desktop_notify::clear_turn_marks(&session_id);
    }
    // 本地探针（额度刷新发的 /status、/usage）：发送成功才标记，Telegram 桥
    // 在回合完成时不推送。失败不标——残留标记会误吞下一个真实回合的推送。
    if result.is_ok() && probe_turn {
        crate::telegram_remote::mark_probe_turn(&session_id);
    }
    result
}

/// Read a local image as a `data:` URL for previews (annotator, You-card,
/// markdown replies).
///
/// A path an agent wrote into a reply is sometimes a near miss: the file is
/// there, one character off (`21-3.1_rest.png` for `LH21-3.1_rest.png`). When
/// the exact path is missing, the same folder is searched for one unique
/// case-insensitive name, or one unique name *ending* with the requested one,
/// and that file is read. The response reports the path actually used, so the
/// UI can show the real file. Two candidates keep the original error: guessing
/// between them could show the wrong picture.
#[tauri::command(async)]
pub fn read_image_data_url(path: String) -> Result<serde_json::Value, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::fs;

    let resolved = resolve_image_path(&path)?;
    let p = resolved.as_path();
    // Images only (audit P1-C): this feeds <img> previews and the annotator;
    // a non-image file has no business being base64'd into model context via
    // the preview path, whatever named it.
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    const IMAGE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("not an image file: .{ext}"));
    }
    let meta = fs::metadata(p).map_err(|e| format!("stat failed: {e}"))?;
    const MAX_BYTES: u64 = 12 * 1024 * 1024;
    if meta.len() > MAX_BYTES {
        return Err(format!("image too large (max 12 MB)"));
    }
    let bytes = fs::read(p).map_err(|e| format!("read failed: {e}"))?;
    // Header-only raster dimensions let the transcript reserve the right box
    // before the data URL decodes. SVG dimensions are viewport-dependent.
    let dimensions = if ext == "svg" {
        None
    } else {
        image::image_dimensions(p).ok()
    };
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "image/svg+xml",
    };
    let data = B64.encode(&bytes);
    let mut payload = serde_json::json!({
        "path": resolved.to_string_lossy(),
        "mimeType": mime,
        "dataUrl": format!("data:{mime};base64,{data}"),
        "byteLength": bytes.len(),
    });
    if let Some((width, height)) = dimensions {
        payload["width"] = serde_json::json!(width);
        payload["height"] = serde_json::json!(height);
    }
    Ok(payload)
}

/// Small, content-addressed preview for the seen-images rail and filmstrip.
///
/// The asset protocol still serves the full original when the viewer opens it,
/// but a 60-image rail must not ask WebView2 to decode 60 full-resolution
/// screenshots just to paint 84x64 tiles. JPEG / PNG / WebP files get a cached
/// PNG thumbnail; browser-native formats we cannot decode here fall back to the
/// original asset and are kept lazy by `SeenImageImg`.
#[tauri::command(async)]
pub fn seen_image_thumbnail(
    path: String,
    width: u32,
    height: u32,
) -> Result<Option<String>, String> {
    let resolved = resolve_image_path(&path)?;
    Ok(image_thumbnail(&resolved, width, height)?.map(|file| file.to_string_lossy().to_string()))
}

/// What a transcript card shows for a local image: the file it resolved to
/// (near misses included), a raster no larger than the cards need, and the
/// natural size so the row has its final height before anything decodes.
///
/// Cards used to carry the whole original as base64 in the page; scrolling a
/// screenshot into view then decoded megapixels to paint a 420px box.
#[tauri::command(async)]
pub fn image_preview(path: String) -> Result<serde_json::Value, String> {
    // Twice the largest card (520x360), for 200% displays.
    const PREVIEW_W: u32 = 1024;
    const PREVIEW_H: u32 = 720;

    let resolved = resolve_image_path(&path)?;
    const IMAGE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
    let ext = resolved
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("not an image file: .{ext}"));
    }
    let preview = image_thumbnail(&resolved, PREVIEW_W, PREVIEW_H)
        .ok()
        .flatten()
        .unwrap_or_else(|| resolved.clone());
    // A screenshot rewritten under the same name must not come from the cache.
    let version = fs::metadata(&resolved)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0);
    let mut payload = serde_json::json!({
        "path": resolved.to_string_lossy(),
        "preview": preview.to_string_lossy(),
        "version": version,
    });
    // SVG has no raster size: its card takes the natural size once it loads.
    if ext != "svg" {
        if let Ok((width, height)) = image::image_dimensions(&resolved) {
            payload["width"] = serde_json::json!(width);
            payload["height"] = serde_json::json!(height);
        }
    }
    Ok(payload)
}

/// The cached PNG thumbnail of a local raster, the file itself when it is
/// already small enough, or None for formats we cannot decode here.
fn image_thumbnail(
    p: &Path,
    width: u32,
    height: u32,
) -> Result<Option<std::path::PathBuf>, String> {
    use image::ImageFormat;
    use sha2::{Digest, Sha256};
    use std::io::Cursor;

    let ext = p
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Ok(None);
    }
    let meta = fs::metadata(p).map_err(|e| format!("stat failed: {e}"))?;
    const MAX_INPUT_BYTES: u64 = 64 * 1024 * 1024;
    if meta.len() > MAX_INPUT_BYTES {
        return Ok(None);
    }

    let max_w = width.clamp(32, 1024);
    let max_h = height.clamp(32, 1024);
    let modified = meta
        .modified()
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let path_key = p
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(path_key.as_bytes());
    hasher.update(b"\0");
    hasher.update(meta.len().to_le_bytes());
    hasher.update(b"\0");
    hasher.update(modified.to_le_bytes());
    hasher.update(b"\0");
    hasher.update(max_w.to_le_bytes());
    hasher.update(b"\0");
    hasher.update(max_h.to_le_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let cache_dir = crate::app_paths::global_dir()?
        .join("cache")
        .join("seen-image-thumbnails");
    fs::create_dir_all(&cache_dir).map_err(|e| format!("create thumbnail cache failed: {e}"))?;
    let target = cache_dir.join(format!("{digest}.png"));
    if target.is_file() {
        return Ok(Some(target));
    }
    // Header first: a picture that already fits is never read or decoded.
    if image::image_dimensions(p).is_ok_and(|(w, h)| w <= max_w && h <= max_h) {
        return Ok(Some(p.to_path_buf()));
    }

    let bytes = fs::read(p).map_err(|e| format!("read failed: {e}"))?;
    let image = match image::load_from_memory(&bytes) {
        Ok(image) => image,
        Err(_) => return Ok(None),
    };
    if image.width() <= max_w && image.height() <= max_h {
        return Ok(Some(p.to_path_buf()));
    }
    let thumb = image.thumbnail(max_w, max_h);
    let mut encoded = Vec::new();
    thumb
        .write_to(&mut Cursor::new(&mut encoded), ImageFormat::Png)
        .map_err(|e| format!("encode thumbnail failed: {e}"))?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let temp = cache_dir.join(format!(
        ".{digest}.{}.{}.tmp",
        std::process::id(),
        nonce
    ));
    fs::write(&temp, &encoded).map_err(|e| format!("write thumbnail failed: {e}"))?;
    if target.is_file() {
        let _ = fs::remove_file(&temp);
    } else if let Err(error) = fs::rename(&temp, &target) {
        if target.is_file() {
            let _ = fs::remove_file(&temp);
        } else {
            let _ = fs::remove_file(&temp);
            return Err(format!("publish thumbnail failed: {error}"));
        }
    }
    Ok(Some(target))
}

/// The file to read for a reported image path: the path itself, or a unique
/// near miss in the same folder (see `read_image_data_url`).
fn resolve_image_path(path: &str) -> Result<std::path::PathBuf, String> {
    use std::fs;
    use std::path::PathBuf;

    let requested = PathBuf::from(path);
    if requested.is_file() {
        return Ok(requested);
    }
    let not_found = || format!("not a file: {path}");
    let Some(dir) = requested.parent() else {
        return Err(not_found());
    };
    if !dir.is_dir() {
        return Err(not_found());
    }
    let name = requested
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if name.is_empty() {
        return Err(not_found());
    }
    // A one- or two-letter name matches half the folder; only guess when the
    // requested name carries enough of itself to be a real near miss.
    let stem = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name);
    if stem.chars().count() < 3 {
        return Err(not_found());
    }
    let wanted = name.to_lowercase();
    let is_image_name = |file: &str| -> bool {
        const IMAGE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
        file.rsplit_once('.')
            .map(|(_, ext)| IMAGE_EXTS.contains(&ext))
            .unwrap_or(false)
    };
    let mut same_name: Vec<PathBuf> = Vec::new();
    let mut name_suffix: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let candidate = entry.file_name().to_string_lossy().to_lowercase();
        if !is_image_name(&candidate) {
            continue;
        }
        if candidate == wanted {
            same_name.push(entry.path());
        } else if candidate.ends_with(&wanted) {
            name_suffix.push(entry.path());
        }
    }
    if same_name.len() == 1 {
        return Ok(same_name.remove(0));
    }
    if name_suffix.len() == 1 {
        return Ok(name_suffix.remove(0));
    }
    Err(not_found())
}

/// 文件清单剪贴板（CF_HDROP，资源管理器复制）：粘贴时把 webview 给的
/// `File`（只有名字和大小，没有路径）配上真实路径，按路径附加（与拖放同款）。
#[tauri::command(async)]
pub fn clipboard_files() -> Result<Vec<serde_json::Value>, String> {
    let mut out = Vec::new();
    for path in crate::computer::win::clipboard_file_paths() {
        // 大小与目录标记在粘贴配对时用：名字 NFC 相同 +（普通文件）大小相同。
        let meta = std::fs::metadata(&path).ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let name = path.rsplit(['\\', '/']).next().unwrap_or(&path).to_string();
        out.push(serde_json::json!({ "path": path, "name": name, "size": size, "isDir": is_dir }));
    }
    Ok(out)
}

/// Materialize a clipboard/paste image (base64) under `~/.marionette/clipboard/`.
/// Returns an absolute path so the rest of the path-based image pipeline can reuse it.
#[tauri::command(async)]
pub fn save_pasted_image(
    base64_data: String,
    mime_type: Option<String>,
) -> Result<serde_json::Value, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    let raw = base64_data.trim();
    // data:image/png;base64,.... from the web layer is accepted too.
    let b64 = raw
        .split_once("base64,")
        .map(|(_, rest)| rest.trim())
        .unwrap_or(raw);
    let bytes = B64
        .decode(b64)
        .map_err(|e| format!("invalid base64 image data: {e}"))?;
    if bytes.is_empty() {
        return Err("empty image data".into());
    }
    const MAX_BYTES: usize = 12 * 1024 * 1024;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "image too large ({} MB > 12 MB)",
            bytes.len() / (1024 * 1024)
        ));
    }

    let mime_raw = mime_type
        .as_deref()
        .unwrap_or("image/png")
        .trim()
        .to_ascii_lowercase();
    // Strip parameters: "image/png; charset=..." → "image/png"
    let mime = mime_raw.split(';').next().unwrap_or("image/png").trim();
    let (ext, mime_out) = match mime {
        "image/jpeg" | "image/jpg" => ("jpg", "image/jpeg"),
        "image/gif" => ("gif", "image/gif"),
        "image/webp" => ("webp", "image/webp"),
        "image/bmp" => ("bmp", "image/bmp"),
        "image/svg+xml" => ("svg", "image/svg+xml"),
        "image/png" => ("png", "image/png"),
        // Screenshots / unknown bitmap → png is the safe default.
        _ => ("png", "image/png"),
    };

    let dir = crate::app_paths::global_dir()?.join("clipboard");
    fs::create_dir_all(&dir).map_err(|e| format!("create clipboard dir failed: {e}"))?;

    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    // Cheap unique suffix from first bytes + length (no extra deps).
    let mut h: u32 = bytes.len() as u32;
    for b in bytes.iter().take(32) {
        h = h.wrapping_mul(31).wrapping_add(u32::from(*b));
    }
    let name = format!("paste-{ms}-{:04x}.{ext}", h & 0xffff);
    let path = dir.join(&name);
    fs::write(&path, &bytes).map_err(|e| format!("write pasted image failed: {e}"))?;

    let path_str = path.to_string_lossy().to_string();
    Ok(serde_json::json!({
        "path": path_str,
        "mimeType": mime_out,
        "byteLength": bytes.len(),
        "name": name,
    }))
}

/// Materialize a folded large paste under `~/.marionette/attachments/pasted-text/`.
/// Content-addressed (SHA-256), so repeated paste events reuse one owned file
/// instead of accumulating copies or duplicate attachment chips.
#[tauri::command(async)]
pub fn save_pasted_text(text: String) -> Result<serde_json::Value, String> {
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    if text.is_empty() {
        return Err("empty pasted text".into());
    }
    let bytes = text.as_bytes();
    const MAX_BYTES: usize = 8 * 1024 * 1024;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "pasted text too large ({} KiB > {} KiB)",
            bytes.len() / 1024,
            MAX_BYTES / 1024
        ));
    }

    let digest = Sha256::digest(bytes);
    let hash = digest
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let name = format!("paste-{}.txt", &hash[..16]);
    let dir = crate::app_paths::global_dir()?
        .join("attachments")
        .join("pasted-text");
    fs::create_dir_all(&dir).map_err(|e| format!("create pasted-text dir failed: {e}"))?;

    let path = dir.join(&name);
    if !path.is_file() {
        // Unique temp name: two windows staging identical bytes must not share
        // one rename target.
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = dir.join(format!(".{name}.{}.{nanos}.tmp", std::process::id()));
        let mut file =
            fs::File::create(&tmp).map_err(|e| format!("create pasted text failed: {e}"))?;
        file.write_all(bytes)
            .map_err(|e| format!("write pasted text failed: {e}"))?;
        file.flush()
            .map_err(|e| format!("flush pasted text failed: {e}"))?;
        drop(file);
        if let Err(err) = fs::rename(&tmp, &path) {
            let _ = fs::remove_file(&tmp);
            // Another window may have won the content-addressed rename.
            if !path.is_file() {
                return Err(format!("write pasted text failed: {err}"));
            }
        }
    }

    Ok(serde_json::json!({
        "path": path.to_string_lossy().to_string(),
        "name": name,
        "byteLength": bytes.len(),
        "sha256": hash,
    }))
}

#[tauri::command(async)]
pub fn cancel_acp_session(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.acp.cancel(&session_id)
}

/// 后台任务面板：ACP `terminal/*` 宿主里所有活的/已结束未清理的命令。
#[tauri::command(async)]
pub fn list_acp_terminals(state: State<'_, AppState>) -> Result<Vec<serde_json::Value>, String> {
    Ok(state.acp.list_terminals())
}

#[tauri::command(async)]
pub fn list_acp_terminal_outputs(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    Ok(state.acp.terminal_outputs())
}

/// 后台任务面板：终止一个 agent 起的后台命令（同 terminal/kill，不清理条目，
/// 保留退出码供面板展示）。
#[tauri::command(async)]
pub fn kill_acp_terminal(terminal_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .acp
        .kill_terminal(&terminal_id)
        .map_err(|err| err.message().to_string())
}

#[tauri::command(async)]
pub fn get_session_capabilities(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Option<crate::acp::CapabilitySnapshot>, String> {
    let _trace = crate::debug_log::CmdTrace::new("get_session_capabilities");
    Ok(state.acp.live_capabilities(&session_id))
}

/// Codex goal control: `set` / `pause` / `resume` / `clear` over the adapter's
/// `_session/goal` extension. Returns the goal snapshot the adapter publishes
/// separately, so the UI keeps following `session_info_update` events.
#[tauri::command]
pub async fn codex_goal_control(
    session_id: String,
    action: String,
    objective: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let acp = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || {
        acp.codex_goal_control(&session_id, &action, objective.as_deref())
    })
    .await
    .map_err(|error| format!("Goal control task failed: {error}"))?
    .map(|_| ())
}

/// Blocks on a 60s RPC round-trip, and `expand_config_updates` can issue several
/// in a row — so this goes to the blocking pool, not a tokio worker. `(async)`
/// alone would run the wait *on* a worker thread, and those same workers are
/// what deliver every other command's response.
#[tauri::command]
pub async fn update_acp_session(
    session_id: String,
    config: serde_json::Value,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let acp = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || acp.update_session(&session_id, config))
        .await
        .map_err(|error| format!("ACP update task failed: {error}"))?
}

/// Blocks on `child.kill()` + `child.wait()` — blocking pool, same reasoning as
/// `update_acp_session` above.
#[tauri::command]
pub async fn stop_acp_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let acp = state.acp.clone();
    let sid = session_id.clone();
    tauri::async_runtime::spawn_blocking(move || acp.stop(&sid))
        .await
        .map_err(|error| format!("ACP stop task failed: {error}"))??;
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    storage.update_session_status(&session_id, "exited")
}

/// X3（2026-11-06 内存压制批）：把空闲会话进程树的物理工作集压出去。
/// 前端巡逻 tick 已保证 waiting + 安静≥2min + 非 busy；这里纯机械执行，
/// 不碰进程生死。返回 {trimmed, total}；total=0 表示会话不在表或 job
/// 降级（沙箱收编）——前端把它当「这次没什么可压」即可。
#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn trim_session_working_set(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let acp = state.acp.clone();
    tauri::async_runtime::spawn_blocking(move || acp.trim_session_tree(&session_id))
        .await
        .map_err(|error| format!("trim task failed: {error}"))
        .map(|counts| {
            let (trimmed, total) = counts.unwrap_or((0, 0));
            serde_json::json!({ "trimmed": trimmed, "total": total })
        })
}

#[tauri::command(async)]
pub fn append_debug_log(
    window: tauri::Window,
    source: String,
    level: String,
    session_id: String,
    summary: String,
    detail: Option<String>,
) {
    // 前端 60s 心跳同时喂 webview 自愈看门狗（webview_recovery）。
    if source == "ui-heartbeat" {
        crate::webview_recovery::note_heartbeat(window.label());
    }
    crate::debug_log::append(&source, &level, &session_id, &summary, detail.as_deref());
}

/// 前端帧活性探测的结果（`webview_recovery` 形态 B：JS 活着但网页不出帧）。
/// 只喂看门狗，不写日志——前端每 20s 上报一次，状态翻转才由看门狗记一笔。
#[tauri::command(async)]
pub fn report_ui_frames(window: tauri::Window, frames_alive: bool) {
    crate::webview_recovery::note_frames(window.label(), frames_alive);
}

#[tauri::command]
pub fn debug_log_path() -> String {
    let _trace = crate::debug_log::CmdTrace::new("debug_log_path");
    crate::debug_log::log_path_display()
}

/// Probe billing/balance for the active OpenCode-style model id (`provider/model`).
/// Uses keys from OpenCode `auth.json`; never returns secrets.
#[tauri::command(async)]
pub fn probe_provider_usage(
    model_id: Option<String>,
) -> crate::provider_usage::ProviderUsageSnapshot {
    crate::provider_usage::probe_provider_usage(model_id)
}

/// Grok weekly credit usage via ACP extension `_x.ai/billing` (live session only).
/// Same data the TUI `/usage` panel shows (`creditUsagePercent` + period end).
#[tauri::command(async)]
pub fn probe_acp_billing(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _trace = crate::debug_log::CmdTrace::new("probe_acp_billing");
    state.acp.probe_billing(&session_id)
}

/// Generate handoff metadata and a composer prefill prompt. Project handoffs
/// live under `.marionette`; Chat handoffs live under the global Chat store.
/// Does not send.
/// Returns `Ok(None)` (writes nothing) when the dialog has no messages yet —
/// switching agents on a fresh dialog must not create an empty handoff.
/// Pass `source_agent_id` when the session may already be rebound to the target.
#[tauri::command(async)]
pub fn generate_handoff(
    project_id: String,
    session_id: String,
    target_agent_id: String,
    source_agent_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<crate::models::HandoffResult>, String> {
    // 锁内只取所需数据（会话/项目/聊天根），生成在锁外跑——交接要读整份
    // 转录再写文件，大转录下持锁数秒（与 git 命令同一教训，2026-10-31）。
    let (session, chat_root, project) = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        let session = storage
            .find_session(&session_id)?
            .ok_or_else(|| format!("Unknown session: {session_id}"))?;
        let chat_root = storage.chat_data_dir();
        let project = if project_id == crate::app_paths::CHAT_PROJECT_ID {
            None
        } else {
            Some(
                storage
                    .list_projects()?
                    .into_iter()
                    .find(|p| p.id == project_id)
                    .ok_or_else(|| format!("Unknown project: {project_id}"))?,
            )
        };
        (session, chat_root, project)
    };

    let agents = crate::models::AgentConfig::defaults();
    let agent_label = |id: &str| {
        agents
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.label.clone())
            .unwrap_or_else(|| id.to_string())
    };

    let source_id = source_agent_id
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| session.agent_id.clone());
    let source_label = agent_label(&source_id);
    let target_label = agent_label(&target_agent_id);

    if let Some(project) = project {
        crate::handoff::generate_handoff(
            &project.id,
            Path::new(&project.root_path),
            &project.name,
            &session.id,
            &session.label,
            &source_id,
            &source_label,
            &target_agent_id,
            &target_label,
            Path::new(&session.transcript_path),
        )
    } else {
        crate::handoff::generate_handoff_with_storage(
            &project_id,
            Path::new(&session.cwd),
            &crate::ts!("聊天", "Chat"),
            &session.id,
            &session.label,
            &source_id,
            &source_label,
            &target_agent_id,
            &target_label,
            Path::new(&session.transcript_path),
            &chat_root,
        )
    }
}

#[tauri::command(async)]
pub fn get_changed_files(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<crate::models::ChangedFile>, String> {
    // 锁内只解析项目根，git 在锁外跑：曾经持 storage 锁等 `git status` 完成
    // ——git 一慢（大仓/慢盘/管道死锁，2026-10-31 实锤 69.7KB 输出卡死 60s
    // 超时全程），新建对话/会话列表这些也要拿锁的命令全部跟着饿死。
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::get_changed_files(&root)
}

#[tauri::command(async)]
pub fn get_current_branch(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    // 同 get_changed_files：git 一律在 storage 锁外执行。
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::get_current_branch(&root)
}

#[tauri::command(async)]
pub fn get_file_diff(
    project_id: String,
    path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    // 同 get_changed_files：git 一律在 storage 锁外执行。
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::get_file_diff(&root, &path)
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreTurnFileDto {
    pub path: String,
}

#[tauri::command(async)]
pub fn restore_turn_files(
    project_id: String,
    files: Vec<RestoreTurnFileDto>,
    state: State<'_, AppState>,
) -> Result<crate::git_service::RestoreTurnResult, String> {
    let _trace = crate::debug_log::CmdTrace::new("restore_turn_files");
    let root = project_root_of(&project_id, &state)?;
    let paths: Vec<String> = files.into_iter().map(|file| file.path).collect();
    crate::git_service::restore_turn_files(&root, &paths)
}

/// Baseline for one turn: a content tree of the whole worktree, taken through
/// a private index/object dir so the repo's own index is never locked or
/// rewritten. `None` = not a git work tree → the turn keeps the tool ledger and
/// publishes no git truth (see `git_service::begin_workspace_snapshot`).
#[tauri::command(async)]
pub fn begin_workspace_snapshot(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Option<crate::git_service::TurnSnapshotStart>, String> {
    let _trace = crate::debug_log::CmdTrace::new("begin_workspace_snapshot");
    let root = project_root_of(&project_id, &state)?;
    crate::git_service::begin_workspace_snapshot(&root)
}

/// Turn delta: the same worktree walked again at turn end, diffed against the
/// baseline tree (`diff-tree --numstat`) — content truth, not `git status`.
#[tauri::command(async)]
pub fn end_workspace_snapshot(
    snapshot_id: String,
) -> Result<crate::git_service::TurnSnapshotEnd, String> {
    let _trace = crate::debug_log::CmdTrace::new("end_workspace_snapshot");
    crate::git_service::end_workspace_snapshot(&snapshot_id)
}

/// Drop a turn baseline whose prompt never reached the agent.
#[tauri::command(async)]
pub fn discard_workspace_snapshot(snapshot_id: String) {
    crate::git_service::discard_workspace_snapshot(&snapshot_id);
}

/// Answer a pending ACP `session/request_permission` prompt.
#[tauri::command(async)]
pub fn respond_acp_permission(
    request_id: String,
    option_id: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .respond_permission(&request_id, &option_id)
        .map(|()| emit_resolved(&app, &request_id, "permission/resolved"))
}

/// Answer a pending `_x.ai/ask_user_question` multi-choice prompt.
#[tauri::command(async)]
pub fn respond_acp_question(
    request_id: String,
    answers: serde_json::Value,
    declined: bool,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .respond_question(&request_id, answers, declined)
        .map(|()| emit_resolved(&app, &request_id, "question/resolved"))
}

/// Answer a pending Grok `_x.ai/exit_plan_mode` plan-approval prompt.
///
/// `decision`: `"approve"` | `"request_changes"` | `"abandon"`.
/// `feedback` is freeform revision notes for request_changes (optional).
#[tauri::command(async)]
pub fn respond_acp_plan_approval(
    request_id: String,
    decision: String,
    feedback: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .acp
        .respond_plan_approval(&request_id, &decision, feedback)
        .map(|()| emit_resolved(&app, &request_id, "plan/resolved"))
}

/// Broadcast a `*/resolved` UI event after any successful waiter resolve so
/// every surface (UI cards, telegram tracker) drops the request. request_id
/// embeds the session (`<session>:<kind>:<seq>`); unknown shapes are skipped.
fn emit_resolved(app: &tauri::AppHandle, request_id: &str, method: &str) {
    let session_id = request_id
        .rsplit_once(":perm:")
        .or_else(|| request_id.rsplit_once(":ask:"))
        .or_else(|| request_id.rsplit_once(":plan:"))
        .or_else(|| request_id.rsplit_once(":elic:"))
        .map(|(session, _)| session.to_string())
        .unwrap_or_default();
    if session_id.is_empty() {
        return;
    }
    crate::acp::emit_ui_event(
        app,
        &session_id,
        "system",
        Some(method),
        serde_json::json!({ "requestId": request_id }),
    );
}

// ── Telegram 远程桥（docs/plans/telegram-bridge.md）──────────────────────────────

#[tauri::command(async)]
pub fn telegram_remote_status() -> Result<crate::telegram_remote::TelegramStatus, String> {
    Ok(crate::telegram_remote::status())
}

#[tauri::command(async)]
pub fn telegram_remote_save(
    config: crate::telegram_remote::TelegramSave,
) -> Result<crate::telegram_remote::TelegramStatus, String> {
    crate::telegram_remote::save(config)
}

#[tauri::command(async)]
pub fn telegram_remote_accept_pairing() -> Result<crate::telegram_remote::TelegramStatus, String> {
    crate::telegram_remote::accept_pairing()
}

#[tauri::command(async)]
pub fn telegram_remote_dismiss_pairing() -> Result<crate::telegram_remote::TelegramStatus, String> {
    Ok(crate::telegram_remote::dismiss_pairing())
}

#[tauri::command(async)]
pub fn telegram_remote_reset_pairing() -> Result<crate::telegram_remote::TelegramStatus, String> {
    crate::telegram_remote::reset_pairing()
}

/// 前端 performSend 的回执：ok=false 时带错误摘要回给手机。
#[tauri::command(async)]
pub fn telegram_remote_ack(
    ok: bool,
    error: Option<String>,
    message_id: Option<i64>,
    session_id: Option<String>,
) -> Result<(), String> {
    crate::telegram_remote::ack(ok, error, message_id, session_id);
    Ok(())
}

/// 前端执行远程命令（/new、/model）后的回执；bind_session_id 同时切换裸文本绑定。
#[tauri::command(async)]
pub fn telegram_remote_result(text: String, bind_session_id: Option<String>) -> Result<(), String> {
    crate::telegram_remote::result(text, bind_session_id);
    Ok(())
}

/// Check GitHub Releases for a newer Marionette portable build.
#[tauri::command(async)]
pub fn check_app_update() -> Result<crate::app_update::AppUpdateInfo, String> {
    Ok(crate::app_update::check_for_update())
}

/// Download the latest release exe into the updates staging folder.
#[tauri::command(async)]
pub fn download_app_update() -> Result<serde_json::Value, String> {
    let (path, version) = crate::app_update::download_latest()?;
    Ok(serde_json::json!({
        "path": path.to_string_lossy(),
        "version": version,
    }))
}

/// Replace the running exe with the staged download and relaunch.
/// Does not return on success (process exits).
#[tauri::command(async)]
pub fn apply_app_update_and_relaunch() -> Result<(), String> {
    crate::app_update::apply_and_relaunch()
}

fn resolve_command(command: &str) -> Result<Option<String>, String> {
    crate::process_util::resolve_command_display_path(command)
}

// ─── Project context: MCP servers + skills lent to agents that lack them ────

fn project_root_of(project_id: &str, state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let storage = state
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned".to_string())?;
    let project = storage
        .list_projects()?
        .into_iter()
        .find(|project| project.id == project_id)
        .ok_or_else(|| format!("Unknown project: {project_id}"))?;
    Ok(PathBuf::from(project.root_path))
}

// ─── Project todos (`.marionette/todos.json`) ───────────────────────────────

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItemDto {
    pub id: String,
    pub text: String,
    pub status: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_session_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TodoFileDto {
    version: u32,
    items: Vec<TodoItemDto>,
    updated_at: String,
}

fn todos_path(project_root: &Path) -> PathBuf {
    crate::app_paths::project_dir(project_root).join("todos.json")
}

fn write_todos_atomic(path: &Path, body: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create .marionette failed: {e}"))?;
    }
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&temp, body).map_err(|e| format!("Write todos temp failed: {e}"))?;
    // rename 前落盘：掉电可能得到「rename 已完成、数据还在缓存」的空文件。
    // Windows 的 FlushFileBuffers 要求句柄带写权限，所以不能只读 File::open。
    std::fs::OpenOptions::new()
        .write(true)
        .open(&temp)
        .and_then(|file| file.sync_all())
        .map_err(|error| {
            let _ = fs::remove_file(&temp);
            format!("Flush todos temp failed: {error}")
        })?;
    if let Err(error) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("Rename todos failed: {error}"));
    }
    Ok(())
}

/// Full project todo list (frontend owns truth; whole-file write on each edit).
#[tauri::command(async)]
pub fn list_todos(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<TodoItemDto>, String> {
    let _trace = crate::debug_log::CmdTrace::new("list_todos");
    let root = project_root_of(&project_id, &state)?;
    let path = todos_path(&root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Ok(Vec::new());
    };
    let file: TodoFileDto =
        serde_json::from_str(&raw).map_err(|e| format!("Parse todos.json failed: {e}"))?;
    Ok(file.items)
}

#[tauri::command(async)]
pub fn save_todos(
    project_id: String,
    items: Vec<TodoItemDto>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("save_todos");
    let root = project_root_of(&project_id, &state)?;
    let path = todos_path(&root);
    let updated_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| "0".into());
    let file = TodoFileDto {
        version: 1,
        items,
        updated_at,
    };
    let body =
        serde_json::to_string_pretty(&file).map_err(|e| format!("Serialize todos failed: {e}"))?;
    write_todos_atomic(&path, &format!("{body}\n"))
}

/// Scan this machine + project for MCP servers and skills, with what the user
/// has already decided to lend. Cheap enough to call whenever the panel opens.
#[tauri::command(async)]
pub fn scan_project_context(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let root = project_root_of(&project_id, &state)?;
    let inventory = crate::context_inventory::scan(&root);
    let selection = crate::context_inventory::load_selection(&root);
    Ok(serde_json::json!({
        "projectId": project_id,
        "inventory": inventory,
        "selection": selection,
    }))
}

/// Machine-level MCP/skill inventory for the settings pages (no project files).
/// `disabled` is the global lending switch state (settings › MCP).
#[tauri::command(async)]
pub fn scan_global_context() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "inventory": crate::context_inventory::scan_global(),
        "disabled": crate::context_inventory::disabled_mcp_ids(),
    }))
}

#[tauri::command]
pub fn mcp_server_set_enabled(id: String, enabled: bool) -> Result<(), String> {
    crate::context_inventory::set_mcp_enabled(&id, enabled)
}

#[tauri::command]
pub fn set_project_context_enabled(
    project_id: String,
    kind: String,
    id: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _trace = crate::debug_log::CmdTrace::new("set_project_context_enabled");
    let root = project_root_of(&project_id, &state)?;
    let selection = crate::context_inventory::set_enabled(&root, &kind, &id, enabled)?;
    crate::debug_log::append(
        "context",
        "info",
        "",
        &format!("{kind} {id} → {}", if enabled { "lend" } else { "off" }),
        Some(&root.display().to_string()),
    );
    // MCP 勾选变了 → zcode stdio 桥跟着重算（stdio 借给 zcode 走的是
    // ~/.zcode/cli/config.json，不是 ACP session/new）。
    if kind == "mcp" {
        let projects = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?
            .list_projects()?;
        let project_roots: Vec<PathBuf> = projects
            .iter()
            .map(|project| PathBuf::from(&project.root_path))
            .collect();
        if let Err(error) = crate::zcode_mcp_bridge::sync(&project_roots) {
            crate::debug_log::append(
                "bridge",
                "warn",
                "",
                "zcode stdio mcp bridge sync failed",
                Some(&error),
            );
        }
    }
    Ok(serde_json::to_value(selection).unwrap_or_default())
}

/// Which paths in a draft message point outside the project and are not granted.
#[tauri::command(async)]
pub fn check_outside_project_paths(
    project_id: String,
    paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let root = project_root_of(&project_id, &state)?;
    Ok(crate::context_inventory::outside_project_paths(
        &root, &paths,
    ))
}

/// Grant a folder outside the project to this project's agents.
///
/// Returns `restartNeeded` when a live ACP session already exists: the scope is
/// fixed at `session/new`, so it only applies from the next connection.
#[tauri::command(async)]
pub fn grant_workspace_root(
    project_id: String,
    dir: String,
    session_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let root = project_root_of(&project_id, &state)?;
    let roots = crate::context_inventory::grant_workspace_root(&root, &dir)?;
    let restart_needed = session_id
        .as_deref()
        .map(|id| state.acp.is_live(id))
        .unwrap_or(false);
    crate::debug_log::append(
        "context",
        "info",
        session_id.as_deref().unwrap_or(""),
        &format!("granted workspace root: {dir}"),
        Some(if restart_needed {
            "live session will be restarted to apply it"
        } else {
            "applies on next connect"
        }),
    );
    Ok(serde_json::json!({ "workspaceRoots": roots, "restartNeeded": restart_needed }))
}

/// Skills preamble for an agent that has no skill system of its own.
/// Returns null when the agent already ships everything that is enabled.
#[tauri::command(async)]
pub fn project_context_prompt(
    project_id: String,
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let root = project_root_of(&project_id, &state)?;
    Ok(crate::context_inventory::skills_prompt_for_agent(
        &root, &agent_id,
    ))
}

/// Save a provider API key to OpenCode's auth.json.
///
/// `force` is the UI's confirmation that overwriting an OAuth login is intended.
#[tauri::command(async)]
pub fn save_provider_key(provider: String, key: String, force: Option<bool>) -> Result<(), String> {
    crate::provider_usage::write_provider_key(&provider, &key, force.unwrap_or(false))?;
    // Heal any other legacy key-only entries so a re-save of one provider
    // also resurrects siblings OpenCode was silently ignoring.
    let _ = crate::provider_usage::repair_opencode_auth_file();
    Ok(())
}

/// List configured providers (without exposing keys).
#[tauri::command(async)]
pub fn list_providers() -> Result<Vec<crate::provider_usage::ProviderInfo>, String> {
    crate::provider_usage::list_providers()
}

#[tauri::command]
pub fn upsert_provider_meta(
    id: String,
    label: String,
    key_aliases: Vec<String>,
    probe_strategy: String,
) -> Result<(), String> {
    crate::provider_usage::upsert_provider_meta(id, label, key_aliases, probe_strategy)
}

/// Delete a provider API key from OpenCode's auth.json.
#[tauri::command(async)]
pub fn delete_provider_key(provider: String, force: Option<bool>) -> Result<(), String> {
    crate::provider_usage::delete_provider_key(&provider, force.unwrap_or(false))
}

// ─── Cross-agent model bridge (docs/cross-agent-bridge.md M1) ────────────────

/// Read-only credential scan across the four CLIs (transparency for the
/// credentials settings page). The scan itself is a pure read; it also doubles
/// as the «absorb external auth.json edits» trigger for a running engine
/// (background, idempotent upsert — see the reregister call below).
#[tauri::command(async)]
pub fn bridge_scan() -> crate::model_bridge::BridgeScanReport {
    let _trace = crate::debug_log::CmdTrace::new("bridge_scan");
    // 扫描刷新也是「无脑可用」的补注册时机：opencode auth.json 的外部变更
    // （用户在 opencode 里加/换 key）在这里被引擎吸收。幂等 upsert，无变化
    // 时只是每 provider 两条短命 CLI 调用。
    crate::engine::reregister_key_providers();
    crate::credentials::scan_all()
}

/// Stored bridge entries (manual API keys in the DPAPI store). Keys are
/// masked to their last four characters — plaintext never crosses this line.
#[tauri::command(async)]
pub fn bridge_list_entries() -> Result<Vec<crate::model_bridge::BridgeEntryView>, String> {
    let _trace = crate::debug_log::CmdTrace::new("bridge_list_entries");
    crate::model_bridge::list_entries()
}

/// Add (or rotate) an API key for a known preset. Same id = key rotation.
#[tauri::command(async)]
pub fn bridge_add_key(
    preset: String,
    label: Option<String>,
    key: String,
) -> Result<crate::model_bridge::BridgeEntryView, String> {
    let _trace = crate::debug_log::CmdTrace::new("bridge_add_key");
    let view = crate::model_bridge::add_key(&preset, label.as_deref(), &key)?;
    // 引擎可能已在 Running（enable 流水线只在拉起时注册一次）→ 后台补注册，
    // 新 key 即时进引擎目录。删除条目暂不回收引擎侧 provider（已知限制，
    // 见 docs/cross-agent-bridge.md M3）。
    crate::engine::reregister_key_providers();
    Ok(view)
}

#[tauri::command]
pub fn bridge_delete_entry(id: String) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("bridge_delete_entry");
    let result = crate::model_bridge::delete_entry(&id);
    // 删除也要被引擎吸收：注册对账会把账本里不再有凭据来源的 provider
    // 从引擎侧 `provider rm`（engine::register_key_providers 的 reconcile）。
    if result.is_ok() {
        crate::engine::reregister_key_providers();
    }
    result
}

/// Which engine-catalog models take images (id → bool; only ids the catalog actually
/// described). Read-only and never wakes the engine — feeds the "can this model see
/// images" state of the right-rail 图片 section.
#[tauri::command(async)]
pub fn engine_model_images() -> std::collections::HashMap<String, bool> {
    let _trace = crate::debug_log::CmdTrace::new("engine_model_images");
    crate::engine::catalog_image_flags()
}

/// Cross-use models one agent may borrow (dedup per the product table: M1
/// lists key-plan models for Claude Code / Grok only; codex needs the M2
/// engine; opencode uses its native provider manager).
#[tauri::command(async)]
pub fn bridge_list_models(agent_id: String) -> crate::model_bridge::BridgeModelsResult {
    let _trace = crate::debug_log::CmdTrace::new("bridge_list_models");
    // 空闲回收后的一键优雅（2026-10-17）：菜单打开 = 有人要跨用。对引擎相关
    // agent 先短暂等引擎醒来（已安装才等，绝不惊喜下载），这一次响应就能
    // 带上引擎源；睡过头（>5s）就按当前状态答（note 有指引）。
    // 2026-10-20 补课：dsh / pi 接入当天漏把这两家加进唤醒名单——DSH 菜单
    // 打开引擎纹丝不动，直接按「未运行」回答（用户实测踩坑）。
    // 2026-11-06 懒启动门：纯浏览菜单不再拉引擎——仅当存在引擎模型
    // 绑定（engine_binding_count>0，与空闲回收同源信号）才等唤醒。绑定=在
    // 用引擎模型（引擎意外死掉时菜单打开即自愈）；无绑定的浏览走离线缓存
    // 目录（model_bridge 回放 engine-catalog.json），引擎保持零进程。
    if crate::engine::engine_binding_count() > 0
        && matches!(
            crate::model_bridge::classify_agent(&agent_id),
            crate::model_bridge::BridgeAgent::ClaudeCode
                | crate::model_bridge::BridgeAgent::GrokBuild
                | crate::model_bridge::BridgeAgent::Codex
                | crate::model_bridge::BridgeAgent::Opencode
                | crate::model_bridge::BridgeAgent::Deepseek
                | crate::model_bridge::BridgeAgent::Pi
                // 2026-10-23：zcode 接入当天同样漏登记——引擎睡着时它的菜单直接
                // 按「未运行」回答，与 DSH/Pi 那次是同一个坑。
                | crate::model_bridge::BridgeAgent::Zcode
        )
    {
        crate::engine::ensure_bridge_ready_if_installed(std::time::Duration::from_secs(5));
    }
    if crate::model_bridge::classify_agent(&agent_id) == crate::model_bridge::BridgeAgent::GrokBuild
    {
        // Repair stale loopback Grok tables before the menu can return or
        // select a model for a session whose agent process is still alive.
        crate::model_bridge::refresh_grok_engine_tables();
    }
    // 被动路径（非强制）：不排队等同步锁、不强制 live 重抓——菜单打开不该
    // 被后台注册链/网络 refresh 挡住（0.5.4 启动卡顿共犯）。
    let _ = crate::engine::sync_discovered_sources(false);
    let result = crate::model_bridge::list_models(&agent_id);
    // B4-2 漂移防线：按 source 对比指纹存档，变化记 dev.log（只记日志，失败
    // 不影响目录本身）。
    crate::model_bridge::note_catalog_drift(&result);
    result
}

#[tauri::command(async)]
pub fn bridge_add_custom_provider(
    label: String,
    key: String,
    config: crate::credentials::CustomProviderConfig,
) -> Result<(), String> {
    crate::credentials::add_custom_provider(&label, &key, config)?;
    crate::engine::reregister_key_providers();
    Ok(())
}

/// 编辑一条手动自定义来源（2026-11-26）。`key = None` 沿用原密钥，`Some("")`
/// 改成无认证。返回（改名/改址/改协议后会变的）条目 id。
#[tauri::command(async)]
pub fn bridge_update_custom_provider(
    entry_id: String,
    label: String,
    key: Option<String>,
    config: crate::credentials::CustomProviderConfig,
) -> Result<String, String> {
    let _trace = crate::debug_log::CmdTrace::new("bridge_update_custom_provider");
    let id = crate::credentials::update_custom_provider(&entry_id, &label, key.as_deref(), config)?;
    // 换了地址或清单 → 引擎侧按新配置重登记；换了 id → 账本对账回收旧 provider。
    crate::engine::reregister_key_providers();
    Ok(id)
}

/// 「添加自定义来源」保存前的模型目录预览：按地址 + 协议 + key 拉一次目录，
/// 不落盘、不注册、不发生成请求。
#[tauri::command(async)]
pub fn model_library_probe_custom(
    endpoint: String,
    protocol: String,
    key: String,
) -> crate::model_sources::CustomProbe {
    let _trace = crate::debug_log::CmdTrace::new("model_library_probe_custom");
    crate::model_sources::probe_custom(&endpoint, &protocol, &key)
}

/// 订阅族的模型清单（模型设置里点开订阅行）：只读 peek，无视共享开关。
/// 要联网（最慢 ~10s × 并发），`async` 让它离开主线程。
#[tauri::command(async)]
pub fn model_library_family_models() -> serde_json::Value {
    crate::engine::subscription_family_models()
}

#[tauri::command(async)]
pub fn model_library_scan() -> serde_json::Value {
    let mut discovery = crate::model_sources::discover();
    // 手动面板刷新：强制 live 重抓 + 排队等锁（用户显式要新数据）。
    discovery
        .warnings
        .extend(crate::engine::sync_discovered_sources(true));
    // 来源别名（发现来源 / 凭据条目 → 引擎 provider）+ 同一账号的重复 provider
    // 别名（模型设置只列一个来源；providers.json 不删，已有绑定照旧解析）。
    let mut aliases = crate::engine::model_source_aliases(&discovery.sources);
    aliases.extend(crate::engine::provider_account_aliases(&discovery.sources));
    // 「订阅共享」四行的已登录 / 未登录：直接问各账号模块，不走上面的账号去重清单
    // （那份只为菜单合并而设，只产出 ChatGPT 一家）。四族在 Rust 引擎里都有对话桥
    // （gemini = Antigravity 的 Code Assist 桥，2026-11-26 补齐），没有「暂不支持」的族。
    let signed_in = crate::engine::signed_in_families();
    let family_accounts = crate::engine::subscription_family_accounts();
    serde_json::json!({ "sources": discovery.sources.into_iter().map(|s|s.view).collect::<Vec<_>>(), "warnings": discovery.warnings, "paths": discovery.paths, "aliases": aliases, "accounts": discovery.accounts, "signedIn": signed_in, "familyAccounts": family_accounts })
}

#[tauri::command(async)]
pub fn model_library_check_source(id: String) -> serde_json::Value {
    crate::model_sources::check_source(&id)
}

#[tauri::command(async)]
pub fn model_library_preferences() -> Result<serde_json::Value, String> {
    crate::model_sources::load_preferences()
}

#[tauri::command(async)]
pub fn model_library_save_preferences(preferences: serde_json::Value) -> Result<(), String> {
    crate::model_sources::save_preferences(preferences)
}

/// 订阅共享开关（2026-11-22 产品定案：claude/codex/grok/gemini 四族默认不
/// 共享）。写 model-library.json 的 `subscriptionShares`，刷新 engine.rs 偏好
/// 缓存并向运行中的网关推送执行闸——开 = 目录/拦截器即时放行，关 = 即时退场。
#[tauri::command(async)]
pub fn model_library_set_subscription_share(family: String, enabled: bool) -> Result<(), String> {
    crate::engine::set_subscription_share(&family, enabled)
}

/// Bind (or unbind: `selection = None`) a session to a cross-use model.
/// Side effects: binding records `lastUsedAt`; unbinding a grok session also
/// removes the owned model tables (they stay advertised otherwise).
#[tauri::command(async)]
pub fn bridge_bind(
    session_id: String,
    selection: Option<crate::model_bridge::BridgeSelection>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _trace = crate::debug_log::CmdTrace::new("bridge_bind");
    // 一键优雅（2026-10-17 用户反馈）：绑定 engine 模型时引擎恰好睡着
    // （空闲回收 / 应用刚启动 / 残留绑定恢复）→ **同步等它就绪**再继续校验，
    // 切换一次成功；不再「先报错、用户重试」。已装引擎通常 2-5s（内嵌版首启
    // 含离线解压）；超时仍按原路走指引错误。
    if selection
        .as_ref()
        .is_some_and(|s| s.entry_id == crate::engine::ENGINE_ENTRY_ID)
        && !crate::engine::bridge_ready()
    {
        crate::engine::ensure_bridge_ready(std::time::Duration::from_secs(20));
    }
    // The session's agent decides the unbind semantics (grok tables); look it
    // up the same way start_acp_session does — session.agentId is the truth.
    let agent_id = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage
            .find_session(&session_id)
            .ok()
            .flatten()
            .map(|session| session.agent_id)
    };
    crate::model_bridge::bind_session(&session_id, agent_id.as_deref(), selection)
}

/// Current cross-use binding for a session (frontend restores the picker
/// display state after suspend/restart; spawn applies it independently).
#[tauri::command(async)]
pub fn bridge_get_binding(session_id: String) -> Option<crate::model_bridge::BridgeSelection> {
    let _trace = crate::debug_log::CmdTrace::new("bridge_get_binding");
    crate::model_bridge::binding_for(&session_id)
}

/// M2 翻译引擎：状态快照（含子进程存活检查）。UI 只读这一个命令 + 事件。
#[tauri::command(async)]
pub fn engine_status() -> crate::engine::EngineStatus {
    let _trace = crate::debug_log::CmdTrace::new("engine_status");
    crate::engine::status()
}

/// M2 翻译引擎：幂等启用（下载 → serve → key 型 provider 注册 → Running）。
/// 后台线程执行，进度走 `engine-download-progress` 事件、状态迁移走
/// `engine-state-changed` 事件；这里只返回启动时的快照。
#[tauri::command(async)]
pub fn engine_enable() -> Result<crate::engine::EngineStatus, String> {
    let _trace = crate::debug_log::CmdTrace::new("engine_enable");
    crate::engine::enable()
}

/// 订阅配额（网关 `/v1/magpie/quotas`，失败再 `magpie quota --json`）。
/// `force=true` 跳过短缓存、现场问供应商；引擎没跑返回空表。
/// `stale=true`：两侧都失败，entries 是上一次成功取回的快照（UI 必须标注，
/// 别让静止的数字冒充实时额度——2026-11-13 全量审计批）。
#[derive(serde::Serialize)]
pub struct EngineQuotaResponse {
    pub entries: Vec<crate::engine::EngineQuotaEntry>,
    pub stale: bool,
}

#[tauri::command(async)]
pub fn engine_quota(force: Option<bool>) -> EngineQuotaResponse {
    let _trace = crate::debug_log::CmdTrace::new("engine_quota");
    let (entries, stale) = crate::engine::quota(force.unwrap_or(false));
    EngineQuotaResponse { entries, stale }
}

/// 手动停止网关（浮层「停止网关」）：仅自拉实例；复用实例跳过并留痕。
#[tauri::command(async)]
pub fn engine_stop() {
    let _trace = crate::debug_log::CmdTrace::new("engine_stop");
    crate::engine::stop()
}

/// 检查 magpie 是否有比本机更新的稳定版（GitHub latest）。
#[tauri::command(async)]
pub fn engine_check_update() -> crate::engine::EngineUpdateInfo {
    let _trace = crate::debug_log::CmdTrace::new("engine_check_update");
    crate::engine::check_update()
}

/// 引擎形态偏好（逃生口）：当前选择 + magpie 安装态。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnginePreferenceInfo {
    /// "rust" | "magpie"
    pub choice: String,
    /// magpie 是否已安装（engine/ 目录有完整 manifest+exe）。
    pub magpie_installed: bool,
    /// 已安装 magpie 的版本号。
    pub magpie_version: Option<String>,
    /// 引擎当前是否在跑 + 版本（切换后 UI 刷新用）。
    pub running: bool,
    pub running_version: Option<String>,
}

fn engine_preference_info() -> EnginePreferenceInfo {
    let magpie_version = crate::engine::magpie_install_version();
    match crate::engine::status() {
        crate::engine::EngineStatus::Running { version, .. } => EnginePreferenceInfo {
            choice: crate::engine::preferred_engine().as_str().to_string(),
            magpie_installed: magpie_version.is_some(),
            magpie_version,
            running: true,
            running_version: version,
        },
        _ => EnginePreferenceInfo {
            choice: crate::engine::preferred_engine().as_str().to_string(),
            magpie_installed: magpie_version.is_some(),
            magpie_version,
            running: false,
            running_version: None,
        },
    }
}

#[tauri::command]
pub fn engine_preference_get() -> EnginePreferenceInfo {
    engine_preference_info()
}

/// 切换引擎形态：写偏好 → 停当前 serve → 按新偏好拉起。偏好 magpie 但还没
/// 下载时，引擎保持 Absent（面板的「检查更新/更新」就是下载入口），绝不
/// 悄悄用另一个引擎顶包。
#[tauri::command(async)]
pub fn engine_preference_set(choice: String) -> Result<EnginePreferenceInfo, String> {
    let _trace = crate::debug_log::CmdTrace::new("engine_preference_set");
    let parsed = match choice.as_str() {
        "rust" => crate::engine::EngineChoice::Rust,
        "magpie" => crate::engine::EngineChoice::Magpie,
        other => {
            return Err(format!(
                "unknown engine choice {other:?} (want \"rust\" or \"magpie\")"
            ))
        }
    };
    crate::engine::set_preferred_engine(parsed)?;
    crate::debug_log::append(
        "engine",
        "info",
        "",
        "engine preference switched",
        Some(parsed.as_str()),
    );
    // 活切换：停当前（若在跑），再按新形态拉起（magpie 未装则自然 Absent）。
    crate::engine::stop();
    let _ = crate::engine::enable();
    Ok(engine_preference_info())
}

/// 下载 GitHub latest 稳定 CLI，落位为本机权威引擎后拉起。
#[tauri::command(async)]
pub fn engine_update() -> Result<crate::engine::EngineStatus, String> {
    let _trace = crate::debug_log::CmdTrace::new("engine_update");
    crate::engine::update()
}

/// 用 exe 内嵌种子覆盖本机引擎（恢复出厂）后拉起。
#[tauri::command(async)]
pub fn engine_restore_factory() -> Result<crate::engine::EngineStatus, String> {
    let _trace = crate::debug_log::CmdTrace::new("engine_restore_factory");
    crate::engine::restore_factory()
}

/// Read the agent proxy config (single exit address for spawned agents).
#[tauri::command]
pub fn get_proxy_config() -> crate::proxy::ProxyConfig {
    crate::proxy::load_proxy_config()
}

/// Persist the agent proxy config. An enabled config must validate as a URL.
#[tauri::command]
pub fn set_proxy_config(config: crate::proxy::ProxyConfig) -> Result<(), String> {
    crate::proxy::save_proxy_config(&config)
}

/// Round-trip through `url` to OpenAI's API and report latency.
#[tauri::command]
pub fn test_proxy(url: String) -> Result<crate::proxy::ProxyTestResult, String> {
    crate::proxy::test_proxy(&url)
}

// ── 跨 agent 共享记忆（memory.rs） ──────────────────────────────────────

#[tauri::command(async)]
pub fn memory_get() -> Result<serde_json::Value, String> {
    // 打开面板即同步各家全局记忆（Claude/Codex/Grok/OpenCode/ZCode…，
    // 阵容见 memory.rs 的 IMPORT_SPECS）。
    serde_json::to_value(crate::memory::load_synced()).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn memory_add(
    title: String,
    text: String,
    source: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut store = crate::memory::load();
    let entry = crate::memory::new_entry(
        source.as_deref().unwrap_or("manual"),
        &title,
        &text,
        None,
        None,
    );
    store.entries.push(entry.clone());
    crate::memory::save(&store)?;
    serde_json::to_value(&entry).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn memory_update(id: String, title: String, text: String) -> Result<(), String> {
    let mut store = crate::memory::load();
    let entry = store
        .entries
        .iter_mut()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("Memory entry not found: {id}"))?;
    entry.title = title.trim().to_string();
    entry.text = text.trim_end().to_string();
    crate::memory::mark_updated(entry);
    crate::memory::save(&store)
}

#[tauri::command(async)]
pub fn memory_delete(id: String) -> Result<(), String> {
    let mut store = crate::memory::load();
    let before = store.entries.len();
    store.entries.retain(|e| e.id != id);
    if store.entries.len() == before {
        return Err(format!("Memory entry not found: {id}"));
    }
    crate::memory::save(&store)
}

#[tauri::command(async)]
pub fn memory_set_entry_enabled(id: String, enabled: bool) -> Result<(), String> {
    let mut store = crate::memory::load();
    let entry = store
        .entries
        .iter_mut()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("Memory entry not found: {id}"))?;
    entry.enabled = enabled;
    crate::memory::mark_updated(entry);
    crate::memory::save(&store)
}

#[tauri::command(async)]
pub fn memory_import_preview() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "sources": crate::memory::import_sources() }))
}

/// 把会话尾部发给 DeepSeek 提炼记忆草稿；用户确认后走 `memory_add` 落库。
#[tauri::command(async)]
pub fn memory_distill(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let path = {
        let storage = state
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;
        storage.transcript_path_for(&session_id)?
    };
    let digest = crate::memory::transcript_digest(&path).ok_or_else(|| {
        crate::ts!(
            "会话记录里没有可提炼的文本",
            "No text in the transcript to distill"
        )
    })?;
    let draft = crate::memory::distill_with_deepseek(&digest)?;
    Ok(serde_json::json!({ "draft": draft }))
}

// （DSH 专属插件面板 2026-11-06 随统一插件层收口移除；dsh 跨用桥与 spawn
// 链不受影响——已装进 profile 的 DSH 插件对 dsh 自家照常生效。）

#[cfg(test)]
mod tests {
    use super::resolve_command;
    use crate::process_util::resolve_spawn_command;

    #[test]
    fn zcode_acp_server_installs_without_lifecycle_scripts() {
        let args = super::npm_install_args("zcode-acp-server");
        assert!(
            args.iter().any(|a| a == "--ignore-scripts"),
            "args: {args:?}"
        );
        assert_eq!(args.last().map(String::as_str), Some("zcode-acp-server"));
    }

    #[test]
    fn other_agents_keep_default_install_args() {
        assert_eq!(
            super::npm_install_args("opencode-ai"),
            vec![
                "install".to_string(),
                "-g".to_string(),
                "opencode-ai".to_string()
            ]
        );
    }

    /// ZCode without a local runtime: the install affordance must be hidden
    /// and the message replaced with the desktop-setup guidance — installing
    /// the npm translator alone produces a dead agent ("backend dead",
    /// 2026-10-24). Runtime present, or any other agent: pass through.
    #[test]
    fn zcode_runtime_gate_hides_install() {
        let (installable, message, gate) =
            super::apply_runtime_gate("zcode", false, true, "ZCode needs: ZCode CLI".into());
        assert!(!installable, "install button must not be offered");
        assert!(gate.is_some());
        assert!(
            message.contains("桌面版"),
            "guidance must name the desktop install"
        );

        let (installable, message, gate) =
            super::apply_runtime_gate("zcode", true, true, "ok".into());
        assert!(installable);
        assert!(gate.is_none());
        assert_eq!(message, "ok");

        let (installable, message, gate) =
            super::apply_runtime_gate("opencode", false, true, "keep".into());
        assert!(installable, "other agents are never gated");
        assert!(gate.is_none());
        assert_eq!(message, "keep");
    }

    #[test]
    fn detects_a_command_available_on_path() {
        let command = if cfg!(target_os = "windows") {
            "where.exe"
        } else {
            "sh"
        };
        let path = resolve_command(command).unwrap();
        assert!(path.is_some(), "expected {command} to be available on PATH");
    }

    #[test]
    fn resolves_opencode_when_installed() {
        // Soft check: only assert structure when opencode is present on the machine
        if let Ok(resolved) = resolve_spawn_command("opencode") {
            assert!(
                resolved.program.to_ascii_lowercase().ends_with(".exe")
                    || resolved.program.eq_ignore_ascii_case("cmd.exe")
                    || resolved.program.eq_ignore_ascii_case("powershell.exe"),
                "unexpected program: {}",
                resolved.program
            );
            assert!(
                !resolved.resolved_path.is_empty(),
                "resolved path should not be empty"
            );
        }
    }

    #[test]
    fn grok_auth_json_needs_a_real_token() {
        use super::grok_auth_has_credential;
        assert!(!grok_auth_has_credential(""));
        assert!(!grok_auth_has_credential("{}"));
        assert!(!grok_auth_has_credential(
            r#"{"https://accounts.x.ai/sign-in":{"type":"oauth","key":""}}"#
        ));
        assert!(grok_auth_has_credential(
            r#"{"https://accounts.x.ai/sign-in":{"type":"oauth","key":"sess-1"}}"#
        ));
        assert!(grok_auth_has_credential(r#"{"access_token":"eyJabc"}"#));
        assert!(!grok_auth_has_credential(r#"{"access_token":"  "}"#));
    }

    #[test]
    fn opencode_probe_follows_current_model_provider() {
        use super::{opencode_auth_has_provider, opencode_model_provider};
        assert_eq!(
            opencode_model_provider(Some("opencode-go/deepseek-v4.1-flash")),
            Some("opencode-go")
        );
        assert_eq!(
            opencode_model_provider(Some("opencode/deepseek-v4.1-flash-free")),
            Some("opencode")
        );
        assert_eq!(opencode_model_provider(Some("grok-4.6")), None);
        assert_eq!(opencode_model_provider(Some("")), None);
        assert_eq!(opencode_model_provider(None), None);

        let auth = r#"{"opencode-go":{"type":"api","key":"sk-abc"},"deepseek":{"type":"api","key":"sk-ds"}}"#;
        assert!(opencode_auth_has_provider(auth, "opencode-go"));
        assert!(opencode_auth_has_provider(auth, "deepseek"));
        assert!(!opencode_auth_has_provider(auth, "opencode"));
        assert!(!opencode_auth_has_provider("{}", "opencode-go"));
    }

    #[test]
    fn file_mtime_stamp_reads_existing_file() {
        use super::file_mtime_stamp;
        use std::fs;
        let path =
            std::env::temp_dir().join(format!("marionette-stamp-{}.txt", std::process::id()));
        fs::write(&path, "ok").unwrap();
        let stamp = file_mtime_stamp(&path);
        let _ = fs::remove_file(&path);
        assert!(stamp.is_some() && stamp.unwrap() > 0);
        assert!(file_mtime_stamp(std::path::Path::new(
            "C:\\this-path-should-not-exist-marionette-stamp"
        ))
        .is_none());
    }

    #[test]
    fn classifies_codex_login_status_output() {
        use super::classify_codex_status;
        assert_eq!(
            classify_codex_status(true, "Logged in using ChatGPT"),
            "logged_in"
        );
        assert_eq!(
            classify_codex_status(true, "Logged in using an API key - sk-.."),
            "logged_in"
        );
        assert_eq!(classify_codex_status(false, "Not logged in"), "logged_out");
        assert_eq!(
            classify_codex_status(false, "Error checking login status: boom"),
            "unknown"
        );
    }

    #[test]
    fn kimi_config_credential_scan() {
        use super::kimi_config_has_credential;
        assert!(kimi_config_has_credential("api_key = \"sk-abc\"\n"));
        assert!(kimi_config_has_credential("access_token = \"eyJ...\"\n"));
        assert!(kimi_config_has_credential("[provider]\ntoken=\"xyz\""));
        assert!(!kimi_config_has_credential("[provider]\napi_key = \"\""));
        assert!(!kimi_config_has_credential("[provider]\napi_key = null"));
        assert!(!kimi_config_has_credential("model = \"kimi-k2\""));
    }

    #[test]
    fn json_credential_marker_scan() {
        use super::json_has_credential_markers;
        assert!(json_has_credential_markers(
            r#"{"openai": {"key": "sk-abc"}}"#
        ));
        assert!(json_has_credential_markers(
            r#"{"anthropic": {"type": "oauth", "tokens": {"access": "x"}}}"#
        ));
        assert!(json_has_credential_markers(
            r#"{"cline": {"apiKey": "sk-.."}}"#
        ));
        assert!(!json_has_credential_markers("{}"));
        assert!(!json_has_credential_markers(r#"{"openai": {"key": ""}}"#));
    }

    #[test]
    fn image_path_falls_back_to_a_unique_near_miss() {
        use super::resolve_image_path;
        use std::fs;

        let root =
            std::env::temp_dir().join(format!("marionette-image-path-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // The real name an agent misquoted in its reply, and a decoy that must
        // not be picked when the near miss is ambiguous.
        let real = root.join("LH21-3.1_rest.png");
        fs::write(&real, b"png").unwrap();

        let exact = resolve_image_path(real.to_str().unwrap()).unwrap();
        assert_eq!(exact.file_name().unwrap(), "LH21-3.1_rest.png");

        let near = root.join("21-3.1_rest.png");
        let matched = resolve_image_path(near.to_str().unwrap()).unwrap();
        assert_eq!(matched, real);

        fs::write(root.join("OLD21-3.1_rest.png"), b"png").unwrap();
        assert!(
            resolve_image_path(near.to_str().unwrap()).is_err(),
            "two candidates must not be guessed between"
        );

        assert!(resolve_image_path(root.join("nope.png").to_str().unwrap()).is_err());
        // A two-letter name would match half the folder — never guessed at.
        fs::write(root.join("ab.png"), b"png").unwrap();
        assert!(resolve_image_path(root.join("b.png").to_str().unwrap()).is_err());
        // Near-miss matching only considers image files: a same-suffix text
        // file must never be handed back to the preview reader.
        fs::write(root.join("notes_21-3.1_rest.txt"), b"no").unwrap();
        let near_txt = root.join("21-3.1_rest.txt");
        assert!(resolve_image_path(near_txt.to_str().unwrap()).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}

#[tauri::command(async)]
pub fn model_library_set_environment(
    source_id: String,
    name: String,
    value: String,
) -> Result<(), String> {
    crate::model_sources::set_environment(&source_id, &name, &value)
}

// ===========================================================================
// Council Mode(多模型审议)——命令面。实现见 `crate::council::*`。
// ===========================================================================

use crate::council::orchestrator::CouncilEventEmitter;
use crate::council::types as council_types;

fn council_detail(run_id: &str) -> Result<council_types::RunDetail, String> {
    let spec = crate::council::store::load_spec(run_id)?;
    let state = crate::council::store::load_state(run_id)?;
    let messages = crate::council::store::load_messages(run_id)?;
    let transitions = crate::council::store::load_transitions(run_id)?;
    let plan = crate::council::store::load_plan(run_id)?;
    let live = crate::council::orchestrator::run_is_live(run_id);
    Ok(council_types::RunDetail {
        spec,
        state,
        messages,
        transitions,
        plan,
        live,
    })
}

/// 创建并启动一个 Council run。`input` 的 runId/createdAt 由后端重写
/// (不信任前端);成员/模型/预算等配置保留。
#[tauri::command(async)]
pub fn council_create(
    app: tauri::AppHandle,
    input: council_types::CouncilSpec,
) -> Result<council_types::RunDetail, String> {
    let mut spec = input;
    spec.run_id = council_types::new_run_id();
    spec.created_at = council_types::now_millis();
    council_types::validate_spec(&spec)?;
    let state = council_types::CouncilState {
        run_id: spec.run_id.clone(),
        phase: council_types::RunPhase::Created,
        round: 1,
        paused_from: None,
        member_status: spec
            .members
            .iter()
            .map(|m| (m.id.clone(), council_types::MemberRuntimeStatus::Idle))
            .collect(),
        budget_usage: Default::default(),
        tasks: Vec::new(),
        verify_attempts: 0,
        pending_approval: None,
        approved_verifications: None,
        rejected_verifications: None,
        updated_at: council_types::now_millis(),
        error: None,
    };
    crate::council::store::save_spec(&spec)?;
    crate::council::store::save_state(&state)?;
    crate::council::orchestrator::start_run(
        CouncilEventEmitter::new(Some(app)),
        spec.run_id.clone(),
        crate::council::orchestrator::RunClients::default(),
    )?;
    council_detail(&spec.run_id)
}

#[tauri::command]
pub fn council_list_runs() -> Result<Vec<council_types::RunSummary>, String> {
    crate::council::store::list_runs()
}

#[tauri::command]
pub fn council_get_run(run_id: String) -> Result<council_types::RunDetail, String> {
    council_detail(&run_id)
}

/// 取消 run。活线程 → 置标志由编排线程落账;非活线程(PlanReady/
/// Paused/残留运行态)→ 直接落盘转移。
#[tauri::command]
pub fn council_cancel_run(run_id: String) -> Result<council_types::CouncilState, String> {
    let live = crate::council::orchestrator::cancel_run(&run_id)?;
    if live {
        // 编排线程即将完成转移;短暂等待其落账。
        for _ in 0..80 {
            std::thread::sleep(std::time::Duration::from_millis(25));
            if let Ok(state) = crate::council::store::load_state(&run_id) {
                if state.phase == council_types::RunPhase::Cancelled {
                    return Ok(state);
                }
            }
        }
    }
    let mut state = crate::council::store::load_state(&run_id)?;
    if state.phase.is_terminal() {
        return Ok(state);
    }
    let record = crate::council::state::apply_transition(
        &mut state,
        council_types::RunPhase::Cancelled,
        Some("用户取消"),
    )?;
    crate::council::store::append_transition(&run_id, &record)?;
    crate::council::store::save_state(&state)?;
    Ok(state)
}

/// 暂停 run(当前批次的活请求会完成,随后停在阶段边界)。
#[tauri::command]
pub fn council_pause_run(run_id: String) -> Result<(), String> {
    let paused = crate::council::orchestrator::pause_run(&run_id)?;
    if !paused {
        return Err(format!("run {run_id} 没有正在运行的编排线程"));
    }
    Ok(())
}

/// 恢复暂停的 run(回到 paused_from 指向的阶段)。
#[tauri::command(async)]
pub fn council_resume_run(
    app: tauri::AppHandle,
    run_id: String,
) -> Result<council_types::CouncilState, String> {
    let mut state = crate::council::store::load_state(&run_id)?;
    let target = crate::council::state::can_resume(&state)?;
    let record = crate::council::state::apply_transition(&mut state, target, Some("用户恢复"))?;
    crate::council::store::append_transition(&run_id, &record)?;
    crate::council::store::save_state(&state)?;
    crate::council::orchestrator::start_run(
        CouncilEventEmitter::new(Some(app)),
        run_id.clone(),
        crate::council::orchestrator::RunClients::default(),
    )?;
    Ok(state)
}

/// Plan Gate:用户对计划做出裁决。accept=true →
/// - council-only(或未配置执行器):交付完成(PlanReady→Completed);
/// - 执行型模式 + executor:PlanReady→Executing,拉起执行线程(真实
///   agent 落码;验收 #9:这是进入 Executing 的唯一入口)。
/// accept=false → 保持 PlanReady(前端引导修改或取消),记录 Status 消息。
#[tauri::command]
pub fn council_approve_plan(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    accept: bool,
) -> Result<council_types::CouncilState, String> {
    let mut run_state = crate::council::store::load_state(&run_id)?;
    let spec = crate::council::store::load_spec(&run_id)?;
    if run_state.phase != council_types::RunPhase::PlanReady {
        return Err(format!(
            "计划未就绪(当前状态 {:?}),不能裁决",
            run_state.phase
        ));
    }
    if !accept {
        let msg = council_types::CouncilMessage {
            message_id: format!("reject-{}", council_types::now_millis()),
            run_id: run_id.clone(),
            round: run_state.round,
            from: "system".into(),
            to: "all".into(),
            kind: council_types::MessageKind::Status,
            reply_to: None,
            content: "用户未接受当前计划;可调整任务后重新发起,或取消本次 run。".into(),
            timestamp: council_types::now_millis(),
            meta: None,
        };
        crate::council::store::append_message(&run_id, &msg).ok();
        return Ok(run_state);
    }
    let executor_mode = spec.mode != council_types::CouncilMode::CouncilOnly;
    if executor_mode && spec.executor.is_some() {
        let executor = spec.executor.clone().unwrap();
        let agent = crate::custom_agents::all_agents_merged()
            .into_iter()
            .find(|a| a.id == executor.agent_id)
            .ok_or_else(|| format!("执行器 agent 不可用:{}", executor.agent_id))?;
        let harness = crate::council::executor::AcpHarness {
            app: app.clone(),
            acp: state.acp.clone(),
            agent_id: agent.id,
            command: agent.command,
            args: agent.args,
        };
        let record = crate::council::state::apply_transition(
            &mut run_state,
            council_types::RunPhase::Executing,
            Some("计划被用户接受,开始执行"),
        )?;
        crate::council::store::append_transition(&run_id, &record)?;
        crate::council::store::save_state(&run_state)?;
        crate::council::orchestrator::start_run(
            CouncilEventEmitter::new(Some(app)),
            run_id.clone(),
            crate::council::orchestrator::RunClients {
                model: None,
                harness: Some(std::sync::Arc::new(harness)),
            },
        )?;
        return Ok(run_state);
    }
    let reason = "计划被接受;council-only 交付完成(无代码执行)";
    let record = crate::council::state::apply_transition(
        &mut run_state,
        council_types::RunPhase::Completed,
        Some(reason),
    )?;
    crate::council::store::append_transition(&run_id, &record)?;
    crate::council::store::save_state(&run_state)?;
    Ok(run_state)
}

/// Attention 门的人工裁决:破坏性验证命令浮出后由用户决定放行或
/// 拒绝(DSH 式「需要人的事浮出来」;命令集合由后端从 state 读,
/// 前端只传决定与备注,模型输出永远进不了裁决名单)。
#[tauri::command(async)]
pub fn council_resolve_approval(
    app: tauri::AppHandle,
    run_id: String,
    approve: bool,
    note: Option<String>,
) -> Result<council_types::CouncilState, String> {
    crate::council::orchestrator::resolve_approval(
        CouncilEventEmitter::new(Some(app)),
        &run_id,
        approve,
        note.as_deref(),
        crate::council::orchestrator::RunClients::default(),
    )
}

// ---------------------------------------------------------------------------
// M5:能力感知组队(AI 参与团队设置)
// ---------------------------------------------------------------------------

#[tauri::command(async)]
pub fn council_probe_models(
    models: Vec<String>,
) -> Result<Vec<crate::council::formation::ProbeOutcome>, String> {
    if models.is_empty() {
        return Err("候选模型列表为空".into());
    }
    crate::engine::wake_if_installed();
    let ready = crate::engine::ensure_bridge_ready_if_installed(std::time::Duration::from_secs(20));
    if !ready {
        return Err("模型共享引擎未就绪,无法探测".into());
    }
    let client = crate::council::worker::EngineClient::default();
    let mut results = Vec::new();
    for model in &models {
        results.push(crate::council::formation::probe_model(&client, model));
    }
    let merged = crate::council::formation::merge_probe_results(&models, &results);
    crate::council::formation::save_probe_results(&merged)?;
    Ok(results)
}

/// 自动组队:组队 agent(池中画像分最高者)读任务 + 全部画像,产出
/// 团队配置(成员/角色/分层/职责/理由)。**建议而已**——经 UI 审阅、
/// 用户确认后才进 CouncilSpec(人在环)。
#[tauri::command(async)]
pub fn council_auto_formation(
    task: String,
    models: Vec<String>,
) -> Result<serde_json::Value, String> {
    if task.trim().len() < 10 {
        return Err("任务描述太短,组队 agent 无法判断需求".into());
    }
    if models.len() < 2 {
        return Err("候选池至少 2 个模型".into());
    }
    crate::engine::wake_if_installed();
    let ready = crate::engine::ensure_bridge_ready_if_installed(std::time::Duration::from_secs(20));
    if !ready {
        return Err("模型共享引擎未就绪".into());
    }
    let probes = crate::council::formation::load_probe_results();
    let profiles: Vec<crate::council::formation::ModelProfile> = models
        .iter()
        .map(|m| crate::council::formation::build_profile(m, &probes))
        .collect();
    let client = crate::council::worker::EngineClient::default();
    let plan = crate::council::formation::auto_formation(&client, &task, &profiles)?;
    Ok(serde_json::json!({ "profiles": profiles, "plan": plan }))
}

#[tauri::command]
pub fn council_delete_run(run_id: String) -> Result<(), String> {
    if crate::council::orchestrator::run_is_live(&run_id) {
        return Err("run 正在运行,先取消再删除".into());
    }
    crate::council::store::delete_run(&run_id)
}

/// Council 可用模型清单(引擎目录直通)。顺带短暂唤醒引擎,让目录
/// 尽量新鲜;未就绪时返回空清单 + ready=false,前端给安装/启动引导。
#[tauri::command(async)]
pub fn council_list_models() -> Result<serde_json::Value, String> {
    let ready = crate::engine::ensure_bridge_ready_if_installed(std::time::Duration::from_secs(5));
    let models: Vec<serde_json::Value> = if ready {
        crate::engine::catalog_direct_entries()
            .into_iter()
            .map(|row| {
                serde_json::json!({
                    "id": row.id,
                    "contextWindow": row.context_window,
                    "maxOutput": row.max_output,
                    "images": row.images,
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    Ok(serde_json::json!({ "ready": ready, "models": models }))
}
