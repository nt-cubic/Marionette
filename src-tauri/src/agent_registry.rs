//! Built-in ACP agent harness metadata (ids, launch policy, capability ads).
//!
//! Does **not** replace project-level Skill/MCP lending (`context_inventory`).
//! Policy hooks tell `acp` how to advertise capabilities and whether to inject MCP.
//! Install/update follows npm **latest** on PATH — this file does not pin versions.

use serde::Serialize;
use serde_json::{json, Value};

/// Whether this agent may receive `session/new.mcpServers` entries at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpWirePolicy {
    /// Inject project-lent servers (default).
    Forward,
    /// Accepts field but does not use it (Pi) — skip inject to avoid noise.
    SkipForward,
}

/// How the agent binary / adapter is installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DistributionKind {
    /// Global npm / npx package. Install tracks registry latest.
    Npx,
    /// Vendor binary or release zip (binary_cache later).
    Binary,
    /// Vendor installer only (Grok, Cursor).
    Manual,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHarnessMeta {
    pub id: &'static str,
    pub label: &'static str,
    /// Claude Code subagent transcript meta.
    pub subagent_transcript: bool,
    #[serde(skip)]
    pub mcp_wire: McpWirePolicy,
    /// Serialize-friendly MCP policy.
    pub mcp_wire_label: &'static str,
    #[serde(skip)]
    pub distribution: DistributionKind,
    pub distribution_label: &'static str,
    /// Primary ACP command on PATH (or console script).
    pub cmd: &'static str,
    /// Default args after `cmd`.
    pub args: &'static [&'static str],
    /// Min Node major.minor.patch when distribution is Npx (`None` = no check).
    pub node_required: Option<&'static str>,
    /// Extra CLI commands that must exist for the agent to work (e.g. `codex`, `pi`).
    pub requires_commands: &'static [&'static str],
    /// Env vars the launcher may set (name, value). Applied in acp start when present.
    pub launch_env: &'static [(&'static str, &'static str)],
}

impl Serialize for McpWirePolicy {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(match self {
            McpWirePolicy::Forward => "forward",
            McpWirePolicy::SkipForward => "skip",
        })
    }
}

fn mcp_label(p: McpWirePolicy) -> &'static str {
    match p {
        McpWirePolicy::Forward => "forward",
        McpWirePolicy::SkipForward => "skip",
    }
}

fn dist_label(d: DistributionKind) -> &'static str {
    match d {
        DistributionKind::Npx => "npx",
        DistributionKind::Binary => "binary",
        DistributionKind::Manual => "manual",
    }
}

/// Built-in launch metadata. Prefer PATH binary over npx cold start.
pub fn harness_meta(agent_id: &str) -> AgentHarnessMeta {
    match agent_id {
        "web-chatgpt" | "web-deepseek" => AgentHarnessMeta {
            id: if agent_id == "web-chatgpt" {
                "web-chatgpt"
            } else {
                "web-deepseek"
            },
            label: if agent_id == "web-chatgpt" {
                crate::ts!("ChatGPT 网页版", "ChatGPT (web)").leak()
            } else {
                crate::ts!("DeepSeek 网页版", "DeepSeek (web)").leak()
            },
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::SkipForward,
            mcp_wire_label: mcp_label(McpWirePolicy::SkipForward),
            distribution: DistributionKind::Manual,
            distribution_label: dist_label(DistributionKind::Manual),
            cmd: "node",
            args: &[],
            node_required: Some("22.0.0"),
            requires_commands: &[],
            launch_env: &[],
        },
        "codex" | "codex-acp" => AgentHarnessMeta {
            id: "codex",
            label: "Codex CLI",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Npx,
            distribution_label: dist_label(DistributionKind::Npx),
            cmd: "codex-acp",
            args: &[],
            node_required: None,
            requires_commands: &["codex"],
            launch_env: &[],
        },
        "claude-code" | "claude-acp" => AgentHarnessMeta {
            id: "claude-code",
            label: "Claude Code",
            subagent_transcript: true,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Npx,
            distribution_label: dist_label(DistributionKind::Npx),
            cmd: "claude-agent-acp",
            args: &[],
            node_required: None,
            requires_commands: &["claude"],
            launch_env: &[],
        },
        "grok-build" | "grok" => AgentHarnessMeta {
            id: "grok-build",
            label: "Grok Build",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Manual,
            distribution_label: dist_label(DistributionKind::Manual),
            cmd: "grok",
            args: &["--trust", "agent", "stdio"],
            node_required: None,
            requires_commands: &[],
            launch_env: &[],
        },
        "opencode" => AgentHarnessMeta {
            id: "opencode",
            label: "OpenCode",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            // Codeg uses Binary cache; we still list npm package for one-click until binary_cache lands.
            distribution: DistributionKind::Binary,
            distribution_label: dist_label(DistributionKind::Binary),
            cmd: "opencode",
            args: &["acp"],
            node_required: None,
            requires_commands: &[],
            launch_env: &[],
        },
        "pi" | "pi-acp" => AgentHarnessMeta {
            id: "pi",
            label: "Pi",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::SkipForward,
            mcp_wire_label: mcp_label(McpWirePolicy::SkipForward),
            distribution: DistributionKind::Npx,
            distribution_label: dist_label(DistributionKind::Npx),
            cmd: "pi-acp",
            args: &[],
            node_required: Some("22.0.0"),
            requires_commands: &["pi"],
            launch_env: &[("PI_ACP_ENABLE_EMBEDDED_CONTEXT", "true")],
        },
        // @openma/deepseek-harness-acp (bin `dsh-acp`) — full-editor ACP over the
        // DSH composition (streaming, tools, MCP, permission presets, plans,
        // skills). The `dsh` engine CLI rides along as an install dependency and
        // is selected at spawn via DSH_ACP_HOST. Auth is `DEEPSEEK_API_KEY` /
        // `~/.dsh/.credentials.yaml` / `dsh-acp login`.
        "deepseek" | "deepseek-acp" => AgentHarnessMeta {
            id: "deepseek",
            label: "DeepSeek Harness",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Npx,
            distribution_label: dist_label(DistributionKind::Npx),
            cmd: "dsh-acp",
            args: &[],
            node_required: Some("22.15.0"),
            requires_commands: &["dsh"],
            launch_env: &[],
        },
        // zcode-acp-server (community bridge, Apache-2.0) — ACP over
        // `zcode app-server` (ZCode Protocol v1). Remote (url) MCP from
        // session/new rides along per-load next to ZCode's own ~/.zcode
        // servers and plugins; stdio entries would fail the whole session/new
        // schema, so accepts_stdio_mcp() filters them; skills/slash commands
        // live in the ZCode runtime. `zcode` is intentionally NOT in
        // requires_commands: desktop installs never put it on PATH — acp.rs
        // discovers the bundled zcode.cjs and hands it over via ZCODE_BIN +
        // ZCODE_NODE.
        "zcode" | "zcode-acp" => AgentHarnessMeta {
            id: "zcode",
            label: "ZCode",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Npx,
            distribution_label: dist_label(DistributionKind::Npx),
            cmd: "zcode-acp-server",
            args: &[],
            node_required: Some("22.0.0"),
            requires_commands: &[],
            launch_env: &[],
        },
        // Google Antigravity's first-party ACP server. Binary zip from
        // dl.google.com → PATH (Manual). Zero launch args on Windows — the
        // ACP registry passes `--uid=` on Linux only and an unknown flag is
        // a hard startup error here. PYTHONUNBUFFERED keeps the OAuth consent
        // URL visible if the marker ever lands on stdout (1.0.0 did);
        // AGY_ACP_FORCE_FILE_STORAGE pins credentials to the token file
        // (macOS keychain is the other home). settings.json auth sync +
        // per-launch %TEMP% scratch live in antigravity_support.rs / acp.rs.
        "antigravity" | "agy-acp-server" => AgentHarnessMeta {
            id: "antigravity",
            label: "Google Antigravity",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Manual,
            distribution_label: dist_label(DistributionKind::Manual),
            cmd: "agy_acp_server",
            args: &[],
            node_required: None,
            requires_commands: &["agy_acp_server"],
            launch_env: &[
                ("PYTHONUNBUFFERED", "1"),
                ("AGY_ACP_FORCE_FILE_STORAGE", "1"),
            ],
        },
        _ => AgentHarnessMeta {
            id: "unknown",
            label: "Agent",
            subagent_transcript: false,
            mcp_wire: McpWirePolicy::Forward,
            mcp_wire_label: mcp_label(McpWirePolicy::Forward),
            distribution: DistributionKind::Manual,
            distribution_label: dist_label(DistributionKind::Manual),
            cmd: "agent",
            args: &[],
            node_required: None,
            requires_commands: &[],
            launch_env: &[],
        },
    }
}

/// JSON clientCapabilities for ACP `initialize`.
///
/// Advertise every client feature we actually implement so agents will use it
/// (form questions, compaction summaries, session notices). Per-agent gates
/// stay only where the wire is agent-specific (`subagent-transcript`).
///
/// `fs.readTextFile` is deliberately not advertised. An agent that sees it
/// routes every `read_file` through ACP's `fs/read_text_file`, whose result is
/// a `String` and so can never carry an image; Grok then answers a PNG/JPG read
/// with `stream did not contain valid UTF-8`. Our reader is a plain disk
/// passthrough anyway, so the capability buys nothing and only denies agents
/// their own image-aware reader.
pub fn build_client_capabilities_json(agent_id: Option<&str>) -> Value {
    let meta = agent_id.map(harness_meta);
    let mut caps = json!({
        "fs": {
            "writeTextFile": true
        },
        "terminal": true,
        "elicitation": {
            "form": {}
        },
        "session": {
            "configOptions": {
                "boolean": {}
            },
            "compaction": {},
            "notices": {}
        }
    });
    // AIR extension: typed session failures, and (codex-acp 2.14+) the goal
    // contract + AIR-namespaced session metadata.
    //
    // `isAirClient` on codex-acp reads `_meta.jetbrains.air` as a *nested*
    // object; a literal `"jetbrains.air"` key is invisible to it. That made the
    // whole extension a no-op: no typed failures, and goal snapshots were never
    // published at all (2026-12-14 probe). Send the nested shape, and keep the
    // dotted key as an alias for any reader that indexes it literally.
    let mut meta_obj = serde_json::Map::new();
    let air = json!({
        "version": 1,
        "capabilities": ["sessionFailure"]
    });
    meta_obj.insert("jetbrains".into(), json!({ "air": air.clone() }));
    meta_obj.insert("jetbrains.air".into(), air);
    // Command output chunks. Without this an AIR client gets NO output stream for
    // a shell command (codex-acp's `terminalOutputKey` returns null), and the
    // command card would only ever show the exit code.
    meta_obj.insert("terminal_output_delta".into(), json!(true));
    if meta
        .as_ref()
        .map(|m| m.subagent_transcript)
        .unwrap_or(false)
    {
        meta_obj.insert("subagent-transcript".into(), json!(true));
    }
    // OpenCode v2: opt into `opencode/session/child_update` so Task child
    // tokens are not remapped onto the parent as unattributed message chunks.
    if agent_id == Some("opencode") {
        meta_obj.insert("opencode/child-session-updates".into(), json!(true));
    }
    caps.as_object_mut()
        .unwrap()
        .insert("_meta".into(), Value::Object(meta_obj));
    caps
}

/// Whether to call `mcp_payload_for_agent` for this agent.
pub fn should_inject_mcp(agent_id: Option<&str>) -> bool {
    match agent_id.map(harness_meta).map(|m| m.mcp_wire) {
        Some(McpWirePolicy::SkipForward) => false,
        _ => true,
    }
}

/// Whether this agent accepts **stdio** entries in `session/new.mcpServers`.
/// Every ACP-native agent does. zcode-acp-server is the exception: its
/// session/new schema only validates remote (url-based) servers, and one
/// stdio entry makes the whole call fail with -32602 — session creation dies,
/// not just that server (probed 2026-10-23). Remote entries still ride along.
pub fn accepts_stdio_mcp(agent_id: Option<&str>) -> bool {
    !matches!(agent_id, Some("zcode" | "zcode-acp"))
}

/// Launch env pairs for an agent (empty if none).
pub fn launch_env_for(agent_id: &str) -> &'static [(&'static str, &'static str)] {
    harness_meta(agent_id).launch_env
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_agent_gets_form_elicitation_compaction_and_notices() {
        for agent in [
            None,
            Some("grok-build"),
            Some("opencode"),
            Some("claude-code"),
            Some("codex"),
            Some("pi"),
        ] {
            let caps = build_client_capabilities_json(agent);
            assert_eq!(
                caps["elicitation"]["form"],
                json!({}),
                "form elicitation (agent: {agent:?})"
            );
            assert_eq!(
                caps["session"]["compaction"],
                json!({}),
                "compaction (agent: {agent:?})"
            );
            assert_eq!(
                caps["session"]["notices"],
                json!({}),
                "notices (agent: {agent:?})"
            );
        }
    }

    #[test]
    fn pi_skips_mcp_inject() {
        assert_eq!(harness_meta("pi").mcp_wire, McpWirePolicy::SkipForward);
        assert!(!should_inject_mcp(Some("pi")));
        assert!(should_inject_mcp(Some("codex")));
    }

    /// zcode-acp-server's session/new schema rejects stdio mcpServers entries
    /// with -32602 (whole call fails), so only remote servers may be lent.
    #[test]
    fn zcode_forwards_remote_mcp_only() {
        assert!(should_inject_mcp(Some("zcode")), "remote lending stays on");
        assert!(!accepts_stdio_mcp(Some("zcode")));
        assert!(!accepts_stdio_mcp(Some("zcode-acp")));
        assert!(accepts_stdio_mcp(Some("codex")));
        assert!(accepts_stdio_mcp(Some("deepseek")));
        assert!(accepts_stdio_mcp(None));
    }

    #[test]
    fn launch_metadata_still_names_the_binaries() {
        assert_eq!(harness_meta("deepseek").cmd, "dsh-acp");
        assert_eq!(harness_meta("pi").node_required, Some("22.0.0"));
        assert_eq!(harness_meta("codex").cmd, "codex-acp");
    }

    #[test]
    fn client_capabilities_advertise_air_session_failure() {
        let caps = build_client_capabilities_json(Some("claude-code"));
        // Nested is the shape codex-acp's `isAirClient` reads; the dotted key
        // stays as an alias.
        assert_eq!(
            caps["_meta"]["jetbrains"]["air"]["capabilities"][0],
            "sessionFailure"
        );
        assert_eq!(
            caps["_meta"]["jetbrains.air"]["capabilities"][0],
            "sessionFailure"
        );
        assert_eq!(caps["_meta"]["subagent-transcript"], true);
        assert_eq!(caps["_meta"]["terminal_output_delta"], true);
        let grok = build_client_capabilities_json(Some("grok-build"));
        assert!(grok["_meta"]["subagent-transcript"].is_null());
        assert!(grok["_meta"]["opencode/child-session-updates"].is_null());
        assert_eq!(
            grok["_meta"]["jetbrains"]["air"]["capabilities"][0],
            "sessionFailure"
        );
        let opencode = build_client_capabilities_json(Some("opencode"));
        assert_eq!(opencode["_meta"]["opencode/child-session-updates"], true);
        assert!(opencode["_meta"]["subagent-transcript"].is_null());
    }

    /// Regression: advertising `fs.readTextFile` makes image-aware agents send
    /// every `read_file` through ACP's text-only `fs/read_text_file`, so a PNG
    /// or JPG read comes back as `stream did not contain valid UTF-8`.
    #[test]
    fn client_capabilities_never_advertise_text_file_reads() {
        for agent in [
            None,
            Some("grok-build"),
            Some("claude-code"),
            Some("codex"),
            Some("gemini"),
        ] {
            let caps = build_client_capabilities_json(agent);
            assert!(
                caps["fs"]["readTextFile"].is_null(),
                "readTextFile must stay off (agent: {agent:?})"
            );
            assert_eq!(caps["fs"]["writeTextFile"], json!(true));
        }
    }
}
