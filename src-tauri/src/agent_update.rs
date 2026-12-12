//! Installed vs published version for the agent CLIs.
//!
//! Marionette launches whatever `opencode` / `codex-acp` / … happens to be on
//! PATH, so without this the user has no way to tell which build they are
//! talking to, and an install from three weeks ago looks identical to a fresh
//! one. Everything here runs off the main thread: `--version` shells out and
//! the registry lookup is network I/O.

use crate::models::AgentConfig;
use serde::Serialize;
use serde_json::Value;
use std::process::Command;
use std::time::Duration;

/// Registry lookups are a nicety — never let one stall a launch.
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(8);
/// A CLI that will answer `--version` answers fast.
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentVersionInfo {
    pub id: String,
    /// npm package name, when Marionette knows how to install this agent.
    pub package: Option<String>,
    pub installed: Option<String>,
    pub latest: Option<String>,
    pub update_available: bool,
    /// Why a field is empty (offline, no `--version`, manual install, …).
    pub note: Option<String>,
}

/// Ask the CLI what it is. Best-effort: agents disagree about `--version`, and
/// a missing answer is normal rather than an error worth surfacing loudly.
pub fn installed_version(command: &str) -> Option<String> {
    // Never execute the Antigravity server from probe paths: its PyInstaller
    // onefile unpacks ~100 MB into %TEMP% before even `--version` can answer,
    // and the probe kill leaks it (antigravity_support::is_server_command).
    if crate::antigravity_support::is_server_command(command) {
        return None;
    }
    let resolved = crate::process_util::resolve_spawn_command(command).ok()?;
    version_of_program(&resolved.program, &resolved.prefix_args)
}

/// `--version` of one specific launcher path, for callers comparing several
/// installs of the same CLI (see `acp::newest_codex_candidate`).
///
/// Unlike [`installed_version`] this never runs `resolve_spawn_command`, so it
/// reports on *that* file rather than on whatever the ranking would pick.
pub fn installed_version_at(path: &str) -> Option<String> {
    // A path we cannot spawn (no exec bit, a `.js` entry) still answers through
    // the general resolver's launcher shape when it names the same directory.
    if let Ok(resolved) = crate::process_util::resolve_spawn_command(path) {
        if let Some(version) = version_of_program(&resolved.program, &resolved.prefix_args) {
            return Some(version);
        }
    }
    version_of_program(path, &[])
}

fn version_of_program(program: &str, prefix_args: &[String]) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(prefix_args);
    cmd.arg("--version");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let text = crate::process_util::output_with_kill_timeout(cmd, VERSION_TIMEOUT).ok()?;
    parse_version(&format!(
        "{}{}",
        crate::process_util::decode_process_bytes(&text.stdout),
        crate::process_util::decode_process_bytes(&text.stderr)
    ))
}

/// First semver-looking token in `--version` output.
///
/// CLIs pad this with names, banners and ANSI colour, so anchoring on the shape
/// of the number is far more durable than trying to match each agent's format.
pub fn parse_version(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // A preceding digit/dot means we are mid-token — skip to its end.
        if i > 0 && (bytes[i - 1].is_ascii_digit() || bytes[i - 1] == b'.') {
            i += 1;
            continue;
        }
        let start = i;
        let mut dots = 0;
        while i < bytes.len() {
            let c = bytes[i];
            if c.is_ascii_digit() {
                i += 1;
            } else if c == b'.' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit() {
                dots += 1;
                i += 1;
            } else {
                break;
            }
        }
        if dots >= 2 {
            let mut end = i;
            // Keep a prerelease/build suffix: 1.2.3-beta.1
            if end < bytes.len() && (bytes[end] == b'-' || bytes[end] == b'+') {
                end += 1;
                while end < bytes.len()
                    && (bytes[end].is_ascii_alphanumeric()
                        || bytes[end] == b'.'
                        || bytes[end] == b'-')
                {
                    end += 1;
                }
            }
            return Some(text[start..end].to_string());
        }
    }
    None
}

/// npm registry wants the bare package name — strip accidental `name@1.2.3`
/// so auto-update still tracks **latest** even if a pin sneaks into install.package.
pub fn npm_registry_name(package: &str) -> &str {
    let p = package.trim();
    if let Some(rest) = p.strip_prefix('@') {
        // scoped: @scope/name[@ver] — only the second @ is a version separator
        if let Some(slash) = rest.find('/') {
            let after_name = &rest[slash + 1..];
            if let Some(at) = after_name.find('@') {
                let ver = &after_name[at + 1..];
                if looks_like_npm_version(ver) {
                    // "@" + scope/name  (exclude @ver)
                    return &p[..1 + slash + 1 + at];
                }
            }
        }
        return p;
    }
    // unscoped: name@1.2.3
    if let Some((name, ver)) = p.rsplit_once('@') {
        if looks_like_npm_version(ver) {
            return name;
        }
    }
    p
}

fn looks_like_npm_version(s: &str) -> bool {
    let s = s.trim();
    !s.is_empty() && s.chars().next().is_some_and(|c| c.is_ascii_digit())
}

fn latest_version(package: &str) -> Option<String> {
    let name = npm_registry_name(package);
    // Scoped packages need the slash encoded for the registry URL path.
    let encoded = name.replace('/', "%2F");
    let url = format!("https://registry.npmjs.org/{encoded}/latest");
    let resp = crate::http_client::agent()
        .ok()?
        .get(&url)
        .set("Accept", "application/json")
        .set("User-Agent", "Marionette/0.1 (agent-update)")
        .timeout(REGISTRY_TIMEOUT)
        .call()
        .ok()?;
    let value: Value = resp.into_json().ok()?;
    value
        .get("version")
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// Compare two dotted versions numerically; non-numeric tails lose to numbers.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    let core = |v: &str| -> Vec<u64> {
        v.split(['-', '+'])
            .next()
            .unwrap_or(v)
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let (a, b) = (core(candidate), core(current));
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    // Equal cores: a release outranks the prerelease of the same number.
    !candidate.contains('-') && current.contains('-')
}

pub fn version_info(agent: &AgentConfig, check_registry: bool) -> AgentVersionInfo {
    if crate::web_chat_bridge::site(&agent.id).is_some() {
        return AgentVersionInfo {
            id: agent.id.clone(),
            package: None,
            installed: Some(env!("CARGO_PKG_VERSION").into()),
            latest: None,
            update_available: false,
            note: Some(crate::ts!(
                "内置网页聊天桥，随 Marionette 更新",
                "Built-in web chat bridge; updates with Marionette"
            )),
        };
    }
    // Binary agents (Antigravity): the version is the install dir name and
    // "latest" comes from the ACP registry — never executed from probe paths
    // (a `--version` run unpacks the whole PyInstaller archive; see
    // antigravity_support::is_server_command).
    if agent.install.manager == "binary" {
        let installed = crate::antigravity_support::installed_version();
        let (latest, note) = if check_registry {
            match crate::antigravity_support::registry_latest() {
                Some((version, _, _)) => (Some(version), None),
                None => (None, Some("Could not reach the ACP registry".to_string())),
            }
        } else {
            (None, None)
        };
        let update_available = match (&installed, &latest) {
            (Some(installed), Some(latest)) => is_newer(latest, installed),
            _ => false,
        };
        return AgentVersionInfo {
            id: agent.id.clone(),
            package: None,
            installed,
            latest,
            update_available,
            note,
        };
    }
    let installed = installed_version(&agent.command);
    // Always surface bare package name so install/auto-update track **latest**.
    let package = agent
        .install
        .package
        .as_deref()
        .map(|p| npm_registry_name(p).to_string());

    let latest = match (&package, check_registry) {
        (Some(pkg), true) => latest_version(pkg),
        _ => None,
    };

    let update_available = match (&installed, &latest) {
        (Some(installed), Some(latest)) => is_newer(latest, installed),
        _ => false,
    };

    let note = if installed.is_none() {
        Some("This CLI does not report `--version`".to_string())
    } else if package.is_none() {
        Some("Installed outside npm — update with its own installer".to_string())
    } else if check_registry && latest.is_none() {
        Some("Could not reach the npm registry".to_string())
    } else {
        None
    };

    AgentVersionInfo {
        id: agent.id.clone(),
        package,
        installed,
        latest,
        update_available,
        note,
    }
}

pub fn all_version_info(check_registry: bool) -> Vec<AgentVersionInfo> {
    crate::custom_agents::all_agents_merged()
        .iter()
        .map(|agent| version_info(agent, check_registry))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_pin_for_registry_name() {
        assert_eq!(npm_registry_name("cline@3.0.38"), "cline");
        assert_eq!(
            npm_registry_name("@agentclientprotocol/codex-acp@1.1.0"),
            "@agentclientprotocol/codex-acp"
        );
        assert_eq!(
            npm_registry_name("@agentclientprotocol/codex-acp"),
            "@agentclientprotocol/codex-acp"
        );
        assert_eq!(npm_registry_name("openclaw"), "openclaw");
    }

    #[test]
    fn parses_version_out_of_noisy_cli_output() {
        assert_eq!(parse_version("1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(
            parse_version("opencode 0.14.7\n").as_deref(),
            Some("0.14.7")
        );
        assert_eq!(
            parse_version("codex-acp v2.10.0-beta.3 (build 99)").as_deref(),
            Some("2.10.0-beta.3")
        );
        // A two-part number is not a version — keep looking.
        assert_eq!(
            parse_version("node 22 / tool 3.4.5").as_deref(),
            Some("3.4.5")
        );
        assert_eq!(parse_version("no numbers here"), None);
        assert_eq!(parse_version("only 12 and 3.4"), None);
    }

    #[test]
    fn a_cli_that_never_answers_version_does_not_hang_the_check() {
        // `timeout /t` on Windows, `sleep` elsewhere — either way it outlives
        // the bound, so the call must give up rather than block.
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "ping -n 30 127.0.0.1 > NUL"]);
            c
        } else {
            let mut c = Command::new("sleep");
            c.arg("30");
            c
        };
        cmd.stdin(std::process::Stdio::null());

        let started = std::time::Instant::now();
        let got = crate::process_util::output_with_kill_timeout(cmd, Duration::from_millis(300));

        assert!(got.is_err(), "a silent CLI must report no version");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "must give up at the bound, waited {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn compares_versions_numerically_not_lexically() {
        assert!(is_newer("0.10.0", "0.9.9"), "10 > 9 even though '1' < '9'");
        assert!(is_newer("1.0.0", "0.99.99"));
        assert!(!is_newer("1.2.3", "1.2.3"));
        assert!(!is_newer("1.2.2", "1.2.3"));
        assert!(is_newer("1.2", "1.1.9"), "short versions pad with zeros");
        assert!(
            is_newer("1.2.3", "1.2.3-beta.1"),
            "release beats its prerelease"
        );
        assert!(!is_newer("1.2.3-beta.1", "1.2.3"));
    }
}
