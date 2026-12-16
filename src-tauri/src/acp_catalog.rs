//! Public ACP agent catalog (cdn.agentclientprotocol.com).
//!
//! Used by the custom-agent picker. Binary-only entries are listed so the UI
//! can say "put the command on PATH" — Marionette does not download archives.

use serde::Serialize;
use serde_json::Value;

const REGISTRY_URL: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogChannel {
    pub kind: String,
    pub package: Option<String>,
    pub cmd: Option<String>,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogAgent {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub channels: Vec<CatalogChannel>,
    /// True when this machine has an npx or uvx recipe (in-app installable).
    pub installable: bool,
}

fn as_obj(v: &Value) -> Option<&serde_json::Map<String, Value>> {
    v.as_object()
}

fn str_field(obj: &serde_json::Map<String, Value>, key: &str) -> String {
    obj.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn string_vec(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn channel_from_npx(npx: &Value) -> Option<CatalogChannel> {
    let obj = as_obj(npx)?;
    let package = str_field(obj, "package");
    if package.is_empty() {
        return None;
    }
    let cmd = str_field(obj, "cmd");
    Some(CatalogChannel {
        kind: "npx".into(),
        package: Some(package),
        cmd: if cmd.is_empty() { None } else { Some(cmd) },
        args: string_vec(obj.get("args")),
    })
}

fn channel_from_uvx(uvx: &Value) -> Option<CatalogChannel> {
    let obj = as_obj(uvx)?;
    let package = str_field(obj, "package");
    if package.is_empty() {
        return None;
    }
    let cmd = str_field(obj, "cmd");
    Some(CatalogChannel {
        kind: "uvx".into(),
        package: Some(package),
        cmd: if cmd.is_empty() { None } else { Some(cmd) },
        args: string_vec(obj.get("args")),
    })
}

fn summarize_agent(entry: &Value) -> Option<CatalogAgent> {
    let obj = as_obj(entry)?;
    let id = str_field(obj, "id");
    let name = str_field(obj, "name");
    if id.is_empty() || name.is_empty() {
        return None;
    }
    let dist = obj.get("distribution")?;
    let dist_obj = as_obj(dist)?;
    let mut channels = Vec::new();
    if let Some(npx) = dist_obj.get("npx").and_then(channel_from_npx) {
        channels.push(npx);
    }
    if let Some(uvx) = dist_obj.get("uvx").and_then(channel_from_uvx) {
        channels.push(uvx);
    }
    if dist_obj.get("binary").is_some() {
        channels.push(CatalogChannel {
            kind: "binary".into(),
            package: None,
            cmd: None,
            args: Vec::new(),
        });
    }
    if channels.is_empty() {
        return None;
    }
    let installable = channels.iter().any(|c| c.kind == "npx" || c.kind == "uvx");
    Some(CatalogAgent {
        id,
        name,
        description: str_field(obj, "description"),
        version: str_field(obj, "version"),
        channels,
        installable,
    })
}

pub fn fetch() -> Result<Vec<CatalogAgent>, String> {
    let raw = crate::http_client::get_json(REGISTRY_URL)?;
    let agents = raw
        .get("agents")
        .and_then(Value::as_array)
        .ok_or_else(|| "ACP registry JSON has no agents[]".to_string())?;
    Ok(agents.iter().filter_map(summarize_agent).collect())
}
