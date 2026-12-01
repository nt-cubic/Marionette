//! Shared target policy for Host-owned delegation. Native provider subagents
//! have their own control plane and are not started through this module.

use crate::chief::types::Task;
use crate::engine::{EngineQuotaEntry, EngineQuotaWindow};
use crate::model_bridge::{self, BridgeSelection, CatalogModelRow};
use crate::models::AgentConfig;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::ErrorKind;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct AgentRule {
    agent_id: String,
    disabled: bool,
    allowed_models: Option<Vec<String>>,
    preferred_model: Option<String>,
    /// Optional host-enforced defaults for tasks routed to this agent.
    max_model_calls_per_task: u32,
    max_cost_per_task_usd: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct RoutingSettings {
    agents: Vec<AgentRule>,
    disabled_sources: Vec<String>,
    disabled_source_models: BTreeMap<String, Vec<String>>,
    allow_unknown_quota: bool,
    /// Zero means unlimited. This is a scheduling policy, not a cost cap.
    max_concurrent_delegations: usize,
}

impl Default for RoutingSettings {
    fn default() -> Self {
        Self {
            agents: Vec::new(),
            disabled_sources: Vec::new(),
            disabled_source_models: BTreeMap::new(),
            allow_unknown_quota: true,
            max_concurrent_delegations: 0,
        }
    }
}

pub(crate) fn max_concurrent_delegations() -> usize {
    load_settings()
        .map(|settings| settings.max_concurrent_delegations.min(10_000))
        .unwrap_or(0)
}

pub(crate) fn set_max_concurrent_delegations(value: usize) -> Result<(), String> {
    let mut settings = load_settings()?;
    settings.max_concurrent_delegations = value.min(10_000);
    save_delegation_routing_settings(settings)
}

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());
const MAX_QUOTA_AGE_SECONDS: u64 = 120;

fn settings_path() -> Result<std::path::PathBuf, String> {
    Ok(crate::app_paths::global_dir()?.join("delegation-routing.json"))
}

fn load_settings() -> Result<RoutingSettings, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let path = settings_path()?;
    let bytes = match std::fs::read(&path) {
        Err(error) if error.kind() == ErrorKind::NotFound => {
            std::fs::read(path.with_extension("json.bak"))
        }
        result => result,
    };
    match bytes {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(RoutingSettings::default()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command(async)]
pub(crate) fn delegation_routing_settings(app: AppHandle) -> Result<Value, String> {
    let routing = Routing::load().map_err(|error| error.note)?;
    let (catalog, _) = crate::engine::catalog_direct_or_cached_entries();
    let agents: Vec<_> = routing
        .agents
        .iter()
        .map(|agent| {
            json!({
                "agentId": agent.id,
                "label": agent.label,
                "enabled": agent.enabled,
                "models": routing.model_rows(&app, &agent.id, &catalog)
            })
        })
        .collect();
    let sources = routing.source_rows(catalog.iter().filter_map(|model| source_id(&model.id)));
    Ok(json!({ "settings": routing.settings, "agents": agents, "sources": sources }))
}

#[tauri::command(async)]
pub(crate) fn save_delegation_routing_settings(settings: RoutingSettings) -> Result<(), String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if settings.agents.len() > 500 || settings.disabled_sources.len() > 1000 {
        return Err("Delegation routing settings are too large".into());
    }
    let body = serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?;
    if body.len() > 1024 * 1024 {
        return Err("Delegation routing settings are too large".into());
    }
    crate::storage::write_atomic(&settings_path()?, &body)
}

fn source_id(engine_model: &str) -> Option<&str> {
    engine_model.split_once('/').map(|(source, _)| source)
}

fn model_key(model: &str) -> &str {
    let model = model.trim();
    model.strip_prefix("models/").unwrap_or(model)
}

fn looks_bridged(model: &str) -> bool {
    ["marionette/", "marionette::", "marionette\\"]
        .iter()
        .any(|prefix| model.starts_with(prefix))
}

#[derive(Debug)]
pub(crate) struct RouteError {
    pub code: &'static str,
    pub note: String,
}

impl RouteError {
    fn new(code: &'static str, note: impl Into<String>) -> Self {
        Self {
            code,
            note: note.into(),
        }
    }
}

pub(crate) struct Target {
    pub agent_id: String,
    pub model: Option<String>,
    pub bridge: Option<BridgeSelection>,
    pub reason: &'static str,
}

impl Target {
    fn shared_source(&self) -> Option<&str> {
        self.bridge
            .as_ref()
            .and_then(|bridge| source_id(&bridge.model_id))
    }

    fn effective_model(&self) -> Option<&str> {
        self.bridge
            .as_ref()
            .map(|bridge| bridge.model_id.as_str())
            .or(self.model.as_deref())
    }
}

pub(crate) struct Routing {
    settings: RoutingSettings,
    agents: Vec<AgentConfig>,
    quota: Option<(u64, Vec<EngineQuotaEntry>)>,
    sources: BTreeMap<String, SourceDetails>,
}

struct SourceDetails {
    account: Option<String>,
    label: Option<String>,
    host: Option<String>,
}

fn source_details(records: &[Value]) -> BTreeMap<String, SourceDetails> {
    #[cfg(engine_rust_active)]
    let accounts = {
        let providers: Vec<_> = records
            .iter()
            .filter_map(|record| serde_json::from_value(record.clone()).ok())
            .collect();
        let aliases = crate::engine::provider_account_aliases_for(&providers, &[]);
        providers
            .into_iter()
            .map(|provider| {
                let key = format!("engine:{}", provider.id);
                let representative = aliases
                    .get(&key)
                    .and_then(|id| id.strip_prefix("engine:"))
                    .unwrap_or(&provider.id)
                    .to_string();
                (provider.id, representative)
            })
            .collect::<BTreeMap<_, _>>()
    };
    #[cfg(not(engine_rust_active))]
    let accounts: BTreeMap<String, String> = BTreeMap::new();

    records
        .iter()
        .filter_map(|record| {
            let id = record.get("id")?.as_str()?;
            let label = ["preset", "catalog", "id"]
                .into_iter()
                .find_map(|key| {
                    let value = record.get(key)?.as_str()?;
                    model_bridge::find_preset(value).map(|preset| preset.label)
                })
                .or_else(|| {
                    let name = record.get("name")?.as_str()?.trim();
                    (!name.is_empty() && !name.starts_with("source-")).then_some(name)
                });
            let host = ["chat", "responses", "anthropic", "gemini"]
                .into_iter()
                .find_map(|key| {
                    // A provider endpoint can include user info, a path or a query.
                    // Only the host is useful for disambiguating names in the UI.
                    let url = tauri::Url::parse(record.get(key)?.as_str()?).ok()?;
                    url.host_str().map(str::to_string)
                });
            Some((
                id.to_string(),
                SourceDetails {
                    account: accounts.get(id).cloned(),
                    label: label.map(str::to_string),
                    host,
                },
            ))
        })
        .collect()
}

impl Routing {
    pub fn load() -> Result<Self, RouteError> {
        let settings = load_settings().map_err(|error| {
            RouteError::new(
                "routing_settings_unavailable",
                format!("Cannot read delegation policy: {error}"),
            )
        })?;
        Ok(Self {
            settings,
            agents: crate::custom_agents::all_agents_merged(),
            quota: crate::engine::cached_delegation_quota(),
            sources: source_details(&model_bridge::catalog_provider_records()),
        })
    }

    pub(crate) fn task_budget(&self, agent_id: &str) -> (u32, f64) {
        self.rule(agent_id)
            .map(|rule| {
                (
                    rule.max_model_calls_per_task.min(100_000),
                    if rule.max_cost_per_task_usd.is_finite() {
                        rule.max_cost_per_task_usd.max(0.0).min(1_000_000.0)
                    } else {
                        0.0
                    },
                )
            })
            .unwrap_or((0, 0.0))
    }

    fn rule(&self, agent: &str) -> Option<&AgentRule> {
        self.settings
            .agents
            .iter()
            .find(|rule| rule.agent_id == agent)
    }

    fn source_account<'a>(&'a self, source: &'a str) -> &'a str {
        if let Some(account) = self
            .sources
            .get(source)
            .and_then(|meta| meta.account.as_deref())
        {
            return account;
        }
        let Some((_, entries)) = &self.quota else {
            return source;
        };
        // Quota aliases are the fallback when the engine has no current record.
        // A current account mapping wins over an older quota sample.
        let mut matches = entries
            .iter()
            .filter(|entry| entry.aliases.iter().any(|alias| alias == source));
        let Some(entry) = matches.next() else {
            return source;
        };
        if matches.next().is_some() {
            return source;
        }
        self.sources
            .get(&entry.provider)
            .and_then(|meta| meta.account.as_deref())
            .unwrap_or(&entry.provider)
    }

    fn source_label(&self, source: &str) -> Option<&str> {
        self.sources
            .get(source)
            .and_then(|meta| meta.label.as_deref())
            .or_else(|| model_bridge::find_preset(source).map(|preset| preset.label))
            .or_else(|| {
                self.quota_for(source)
                    .map(|(_, entry)| entry.name.trim())
                    .filter(|label| !label.is_empty() && !label.starts_with("source-"))
            })
    }

    fn source_rows<'a>(&'a self, catalog_ids: impl Iterator<Item = &'a str>) -> Vec<Value> {
        let mut groups: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
        for id in catalog_ids
            .chain(self.settings.disabled_sources.iter().map(String::as_str))
            .chain(
                self.settings
                    .disabled_source_models
                    .keys()
                    .map(String::as_str),
            )
        {
            let representative = self.source_account(id);
            groups
                .entry(representative)
                .or_default()
                .extend([representative, id]);
        }
        groups
            .into_iter()
            .map(|(id, ids)| {
                let label = self
                    .source_label(id)
                    .or_else(|| ids.iter().find_map(|alias| self.source_label(alias)));
                let host = self
                    .sources
                    .get(id)
                    .and_then(|meta| meta.host.as_deref())
                    .or_else(|| {
                        ids.iter()
                            .find_map(|alias| self.sources.get(*alias)?.host.as_deref())
                    });
                json!({ "id": id, "ids": ids, "label": label, "host": host })
            })
            .collect()
    }

    fn quota_for(&self, source: &str) -> Option<(u64, &EngineQuotaEntry)> {
        let (age, entries) = self.quota.as_ref()?;
        let account = self.source_account(source);
        let mut matches = entries
            .iter()
            .filter(|entry| self.source_account(&entry.provider) == account);
        let entry = matches.next()?;
        matches.next().is_none().then_some((*age, entry))
    }

    fn quota_status(&self, source: Option<&str>) -> &'static str {
        match source.and_then(|id| self.quota_for(id)) {
            None => "unknown",
            Some((age, _)) if age >= MAX_QUOTA_AGE_SECONDS => "stale",
            Some((_, entry)) if entry.windows.iter().any(exhausted) => "exhausted",
            Some((_, entry))
                if entry.balance.is_some()
                    || entry
                        .windows
                        .iter()
                        .any(|w| w.used.is_some() || w.remaining.is_some()) =>
            {
                "reported"
            }
            Some(_) => "unknown",
        }
    }

    fn quota_view(&self, source: Option<&str>) -> Value {
        let status = self.quota_status(source);
        if let Some((age, entry)) = source.and_then(|id| self.quota_for(id)) {
            json!({
                "status": status, "sourceId": entry.provider, "sampleAgeSeconds": age,
                "windows": entry.windows, "balance": entry.balance,
            })
        } else {
            json!({ "status": status })
        }
    }

    fn check(&self, target: &Target, automatic: bool) -> Result<(), RouteError> {
        let agent = &target.agent_id;
        if !self
            .agents
            .iter()
            .any(|row| row.id == *agent && row.enabled && row.transport == "acp")
        {
            return Err(RouteError::new(
                "agent_unavailable",
                format!("{agent} is not an enabled ACP agent."),
            ));
        }
        let rule = self.rule(agent);
        if rule.is_some_and(|rule| rule.disabled) {
            return Err(RouteError::new(
                "agent_not_allowed",
                format!("{agent} is disabled for delegation."),
            ));
        }
        if let Some(allowed) = rule.and_then(|rule| rule.allowed_models.as_ref()) {
            if !target.effective_model().is_some_and(|model| {
                allowed
                    .iter()
                    .any(|allowed| model_key(allowed) == model_key(model))
            }) {
                return Err(RouteError::new(
                    "model_not_allowed",
                    format!(
                        "Select an allowed, explicit model for {agent} in the delegation settings."
                    ),
                ));
            }
        }
        if target.bridge.is_none() && target.model.as_deref().is_some_and(looks_bridged) {
            return Err(RouteError::new(
                "model_unavailable",
                "The shared model has no resolved binding.",
            ));
        }
        let source = target.shared_source();
        if let Some(source) = source {
            let disabled = &self.settings.disabled_sources;
            let account = self.source_account(source);
            if disabled.iter().any(|id| self.source_account(id) == account) {
                let label = self.source_label(account).unwrap_or("The shared source");
                return Err(RouteError::new(
                    "source_not_allowed",
                    format!("{label} is disabled for delegation."),
                ));
            }
            if let Some((_, model)) = target
                .bridge
                .as_ref()
                .and_then(|bridge| bridge.model_id.split_once('/'))
            {
                let disabled = self
                    .settings
                    .disabled_source_models
                    .iter()
                    .any(|(id, models)| {
                        self.source_account(id) == account
                            && models.iter().any(|entry| entry == model)
                    });
                if disabled {
                    let label = self.source_label(account).unwrap_or("The shared source");
                    return Err(RouteError::new(
                        "model_not_allowed",
                        format!("{model} is disabled for delegation on {label}."),
                    ));
                }
            }
        }
        let quota_status = self.quota_status(source);
        if quota_status == "exhausted" {
            return Err(RouteError::new(
                "quota_exhausted",
                format!(
                    "The selected source has no remaining quota. Quota: {}",
                    self.quota_view(source)
                ),
            ));
        }
        if automatic && !self.settings.allow_unknown_quota && quota_status != "reported" {
            return Err(RouteError::new(
                "quota_unknown",
                "Automatic routing requires a current quota report. Choose a target explicitly.",
            ));
        }
        Ok(())
    }

    fn order(&self, project_agents: &[String]) -> Vec<&AgentConfig> {
        let mut agents: Vec<_> = self
            .agents
            .iter()
            .filter(|agent| project_agents.is_empty() || project_agents.contains(&agent.id))
            .collect();
        agents.sort_by_key(|agent| {
            self.settings
                .agents
                .iter()
                .position(|rule| rule.agent_id == agent.id)
                .unwrap_or(usize::MAX)
        });
        agents
    }

    pub fn select(
        &self,
        project_agents: &[String],
        requested_agent: Option<&str>,
        requested_model: Option<&str>,
        project_default: Option<&str>,
        project_model: Option<&str>,
        default_model: Option<&str>,
    ) -> Result<Target, RouteError> {
        let requested_agent = requested_agent.filter(|id| !id.trim().is_empty());
        let requested_model = requested_model.filter(|id| !id.trim().is_empty());
        let chosen_agent = requested_agent.or(project_default);
        if let Some(agent) = chosen_agent.filter(|_| !project_agents.is_empty()) {
            if !project_agents.iter().any(|allowed| allowed == agent) {
                return Err(RouteError::new(
                    "agent_not_allowed",
                    format!("{agent} is outside the project's allowed agents."),
                ));
            }
        }
        let automatic = chosen_agent.is_none() && requested_model.is_none();
        let mut last_error = RouteError::new(
            "agent_unavailable",
            "No eligible ACP agent. Check the project and delegation settings.",
        );
        for agent in self.order(project_agents) {
            if chosen_agent.is_some_and(|id| id != agent.id) {
                continue;
            }
            let rule = self.rule(&agent.id);
            let mut models = Vec::new();
            if let Some(model) = requested_model.or(project_model) {
                models.push(Some(model));
            } else {
                if let Some(preferred) = rule.and_then(|rule| rule.preferred_model.as_deref()) {
                    models.push(Some(preferred));
                }
                if let Some(allowed) = rule.and_then(|rule| rule.allowed_models.as_ref()) {
                    for model in allowed {
                        if !models.contains(&Some(model.as_str())) {
                            models.push(Some(model.as_str()));
                        }
                    }
                }
                if models.is_empty() {
                    models.push(default_model);
                }
            }
            if chosen_agent.is_some() {
                models.truncate(1);
            }
            for model in models {
                let (model, bridge) = crate::delegation::resolve_delegate_model(&agent.id, model);
                let reason = if requested_agent.is_some() || requested_model.is_some() {
                    "explicit"
                } else if project_default.is_some() || project_model.is_some() {
                    "projectDefault"
                } else if rule.is_some() {
                    "priority"
                } else {
                    "default"
                };
                let target = Target {
                    agent_id: agent.id.clone(),
                    model,
                    bridge,
                    reason,
                };
                match self.check(&target, automatic) {
                    Ok(()) => return Ok(target),
                    Err(error) if chosen_agent.is_some() => return Err(error),
                    Err(error) => last_error = error,
                }
            }
        }
        Err(last_error)
    }

    pub fn agent_rows(&self, project_agents: &[String]) -> Vec<Value> {
        self.order(project_agents).into_iter().map(|agent| {
            let rule = self.rule(&agent.id);
            let preferred = rule.and_then(|rule| rule.preferred_model.as_deref().or_else(|| {
                rule.allowed_models.as_ref()?.first().map(String::as_str)
            }));
            let (model, bridge) = crate::delegation::resolve_delegate_model(&agent.id, preferred);
            let target = Target { agent_id: agent.id.clone(), model, bridge, reason: "default" };
            let eligibility = self.check(&target, true).err();
            json!({
                "agentId": agent.id, "label": agent.label, "enabled": agent.enabled,
                "allowedForProject": true,
                "allowedForDelegation": agent.enabled && agent.transport == "acp" && !rule.is_some_and(|r| r.disabled),
                "preferredModel": preferred, "requiresModel": rule.is_some_and(|r| r.allowed_models.is_some()),
                "quota": self.quota_view(target.shared_source()),
                "automaticBlock": eligibility.map(|e| e.code),
            })
        }).collect()
    }

    pub fn model_rows(
        &self,
        app: &AppHandle,
        agent_id: &str,
        catalog: &[CatalogModelRow],
    ) -> Vec<Value> {
        let live = app
            .state::<crate::AppState>()
            .acp
            .agent_capability_snapshot(agent_id);
        let mut rows = Vec::new();
        if let Some(live) = live {
            for model in live.models.into_iter().filter(|model| {
                !looks_bridged(&model.id) && !catalog.iter().any(|entry| entry.id == model.id)
            }) {
                rows.push(self.model_row(agent_id, model.id, model.label, None));
            }
        }
        for entry in catalog {
            if let Some(native) = model_bridge::worker_native_model_id(agent_id, &entry.id) {
                rows.push(self.model_row(
                    agent_id,
                    entry.id.clone(),
                    entry.id.clone(),
                    Some(native),
                ));
            }
        }
        rows
    }

    fn model_row(&self, agent: &str, id: String, label: String, native: Option<String>) -> Value {
        let bridge = native.as_ref().map(|_| BridgeSelection {
            entry_id: crate::engine::ENGINE_ENTRY_ID.to_string(),
            model_id: id.clone(),
        });
        let target = Target {
            agent_id: agent.to_string(),
            model: Some(native.unwrap_or_else(|| id.clone())),
            bridge,
            reason: "explicit",
        };
        json!({
            "id": id, "label": label, "sourceId": target.shared_source(),
                "allowed": self.check(&target, false).is_ok(),
            "quota": self.quota_view(target.shared_source()),
        })
    }
}

fn exhausted(window: &EngineQuotaWindow) -> bool {
    let reset_passed = window
        .resets_at
        .as_deref()
        .and_then(|reset| chrono::DateTime::parse_from_rfc3339(reset).ok())
        .is_some_and(|reset| reset.timestamp() <= chrono::Utc::now().timestamp());
    !reset_passed && window.remaining.is_some_and(|remaining| remaining == 0.0)
}

pub(crate) fn check_task(task: &Task) -> Result<(), RouteError> {
    if let Some(staff_id) = task.staff_id.as_deref() {
        let staff =
            crate::chief::staff_commands::profile_for_staff_id(staff_id).ok_or_else(|| {
                RouteError::new(
                    "staff_missing",
                    "The employee profile is no longer available.",
                )
            })?;
        let project = staff
            .policy
            .policy_for(&task.project_id)
            .ok_or_else(|| RouteError::new("project_not_allowed", "Project access was removed."))?;
        if !project.enabled || project.remote_mode == crate::chief::types::RemoteMode::Blocked {
            return Err(RouteError::new(
                "project_blocked",
                "Project access was disabled.",
            ));
        }
        if !project.allowed_agents.is_empty() && !project.allowed_agents.contains(&task.agent_id) {
            return Err(RouteError::new(
                "agent_not_allowed",
                "The target is outside the project's allowed agents.",
            ));
        }
    }
    Routing::load()?.check(
        &Target {
            agent_id: task.agent_id.clone(),
            model: task.model.clone(),
            bridge: task.bridge.clone(),
            reason: "explicit",
        },
        false,
    )
}

pub(crate) fn billing_source(task: &Task) -> Option<&str> {
    task.bridge
        .as_ref()
        .and_then(|bridge| source_id(&bridge.model_id))
        .or_else(|| {
            task.target_provider_instance_id
                .as_deref()
                .map(str::trim)
                .filter(|source| !source.is_empty())
        })
}

pub(crate) fn verify_native_model(task: &Task, current: Option<&str>) -> Result<(), RouteError> {
    if task.bridge.is_some()
        || !load_settings()
            .map_err(|error| RouteError::new("routing_settings_unavailable", error))?
            .agents
            .iter()
            .any(|rule| rule.agent_id == task.agent_id && rule.allowed_models.is_some())
    {
        return Ok(());
    }
    if task
        .model
        .as_deref()
        .zip(current)
        .is_some_and(|(expected, actual)| {
            crate::chief::broker::model_echo_matches(expected, actual)
        })
    {
        return Ok(());
    }
    Err(RouteError::new(
        "model_not_verified",
        format!(
            "The worker did not confirm the allowed model (configured: {}, reported: {}).",
            task.model.as_deref().unwrap_or("unspecified"),
            current.unwrap_or("unknown")
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy() -> Routing {
        let mut agents = AgentConfig::defaults();
        agents.retain(|agent| ["codex", "claude-code"].contains(&agent.id.as_str()));
        for agent in &mut agents {
            agent.enabled = true;
        }
        Routing {
            settings: RoutingSettings {
                agents: vec![
                    AgentRule {
                        agent_id: "codex".into(),
                        ..AgentRule::default()
                    },
                    AgentRule {
                        agent_id: "claude-code".into(),
                        ..AgentRule::default()
                    },
                ],
                ..RoutingSettings::default()
            },
            agents,
            quota: None,
            sources: BTreeMap::new(),
        }
    }

    #[test]
    fn routing_budget_defaults_survive_old_settings_and_clamp_to_host_limits() {
        let settings: RoutingSettings = serde_json::from_value(json!({
            "agents": [{ "agentId": "opencode" }]
        }))
        .expect("old routing settings");
        assert_eq!(settings.max_concurrent_delegations, 0);
        assert_eq!(settings.agents[0].max_model_calls_per_task, 0);
        assert_eq!(settings.agents[0].max_cost_per_task_usd, 0.0);

        let mut routing = policy();
        routing.settings.agents[0].max_model_calls_per_task = u32::MAX;
        routing.settings.agents[0].max_cost_per_task_usd = f64::INFINITY;
        assert_eq!(routing.task_budget("codex"), (100_000, 0.0));
        routing.settings.agents[0].max_model_calls_per_task = 12;
        routing.settings.agents[0].max_cost_per_task_usd = 1.25;
        assert_eq!(routing.task_budget("codex"), (12, 1.25));
        assert_eq!(routing.task_budget("missing"), (0, 0.0));
    }

    #[test]
    fn billing_uses_the_engine_source_then_the_explicit_native_source() {
        let shared = Task {
            bridge: Some(BridgeSelection {
                entry_id: crate::engine::ENGINE_ENTRY_ID.to_string(),
                model_id: "source-a/model-x".into(),
            }),
            target_provider_instance_id: Some("source-b".into()),
            ..Task::default()
        };
        assert_eq!(billing_source(&shared), Some("source-a"));
        let native = Task {
            target_provider_instance_id: Some("openrouter".into()),
            ..Task::default()
        };
        assert_eq!(billing_source(&native), Some("openrouter"));
    }

    fn shared_target() -> Target {
        Target {
            agent_id: "codex".into(),
            model: Some("source-a/model-x".into()),
            bridge: Some(BridgeSelection {
                entry_id: crate::engine::ENGINE_ENTRY_ID.to_string(),
                model_id: "source-a/model-x".into(),
            }),
            reason: "explicit",
        }
    }

    fn quota() -> EngineQuotaEntry {
        EngineQuotaEntry {
            provider: "source-a".into(),
            name: "Plan".into(),
            user: Some("private-user".into()),
            plan: None,
            windows: vec![EngineQuotaWindow {
                name: "hourly".into(),
                used: Some(100.0),
                remaining: Some(0.0),
                resets_at: Some("2099-01-01T00:00:00Z".into()),
            }],
            balance: None,
            aliases: vec!["another-source".into()],
        }
    }

    #[test]
    fn defaults_follow_priority_and_project_scope() {
        let mut routing = policy();
        assert_eq!(
            routing
                .select(&[], None, None, None, None, None)
                .unwrap()
                .agent_id,
            "codex"
        );
        let only_claude = ["claude-code".into()];
        assert_eq!(
            routing
                .select(&only_claude, None, None, None, None, None)
                .unwrap()
                .agent_id,
            "claude-code"
        );
        let error = routing
            .select(&only_claude, Some("codex"), None, None, None, None)
            .err()
            .unwrap();
        assert_eq!(error.code, "agent_not_allowed");
        routing.settings.agents[0].disabled = true;
        assert_eq!(
            routing
                .select(&[], None, None, None, None, None)
                .unwrap()
                .agent_id,
            "claude-code"
        );
        assert_eq!(
            routing
                .select(&[], Some("codex"), None, None, None, None)
                .err()
                .unwrap()
                .code,
            "agent_not_allowed"
        );
    }

    #[test]
    fn shared_model_rules_match_resolved_id_and_account_alias() {
        let mut routing = policy();
        routing.settings.agents[0].allowed_models = Some(vec!["source-a/model-x".into()]);
        let target = shared_target();
        assert!(routing.check(&target, false).is_ok());
        let wrong = Target {
            bridge: None,
            model: Some("unknown-model".into()),
            ..shared_target()
        };
        assert_eq!(
            routing.check(&wrong, false).unwrap_err().code,
            "model_not_allowed"
        );
        routing.quota = Some((0, vec![quota()]));
        routing
            .settings
            .disabled_sources
            .push("another-source".into());
        assert_eq!(
            routing.check(&target, false).unwrap_err().code,
            "source_not_allowed"
        );
        let view = routing.quota_view(Some("another-source"));
        assert_eq!(view["status"], "exhausted");
        assert!(!view.to_string().contains("private-user"));
    }

    #[test]
    fn only_fresh_unambiguous_quota_can_block_an_explicit_target() {
        let mut routing = policy();
        let target = shared_target();
        routing.quota = Some((0, vec![quota()]));
        assert_eq!(
            routing.check(&target, false).unwrap_err().code,
            "quota_exhausted"
        );
        routing.quota = Some((MAX_QUOTA_AGE_SECONDS, vec![quota()]));
        assert!(routing.check(&target, false).is_ok());
        routing.settings.allow_unknown_quota = false;
        assert_eq!(
            routing.check(&target, true).unwrap_err().code,
            "quota_unknown"
        );
        routing.quota = Some((0, vec![quota(), quota()]));
        assert_eq!(routing.quota_status(Some("source-a")), "unknown");
        assert!(routing.check(&target, false).is_ok());
    }

    #[test]
    fn disabled_shared_model_is_scoped_to_its_account_including_aliases() {
        let mut routing = policy();
        routing.sources.insert(
            "source-copy".into(),
            SourceDetails {
                account: Some("source-a".into()),
                label: None,
                host: None,
            },
        );
        routing
            .settings
            .disabled_source_models
            .insert("source-copy".into(), vec!["model-x".into()]);
        let rows = routing.source_rows(["source-a"].into_iter());
        assert_eq!(rows[0]["ids"], json!(["source-a", "source-copy"]));
        assert_eq!(
            routing.check(&shared_target(), false).unwrap_err().code,
            "model_not_allowed"
        );
        assert_eq!(
            routing.check(&shared_target(), true).unwrap_err().code,
            "model_not_allowed"
        );
        for model in ["source-a/model-y", "other-account/model-x"] {
            let mut target = shared_target();
            target.bridge.as_mut().unwrap().model_id = model.into();
            assert!(routing.check(&target, false).is_ok());
        }
    }

    #[cfg(engine_rust_active)]
    #[test]
    fn lists_accounts_by_identity_with_readable_labels_before_quota_loads() {
        let mut routing = policy();
        routing.sources = source_details(&[
            json!({ "id": "source-a", "name": "source-a", "chat": "https://user:secret@example.com/v1", "key": "one" }),
            json!({ "id": "source-a-copy", "name": "Team API", "responses": "https://user:secret@example.com/other", "key": "one" }),
            json!({ "id": "source-b", "name": "Team API", "chat": "https://example.com/v1", "key": "two" }),
        ]);
        routing
            .settings
            .disabled_sources
            .push("source-a-copy".into());
        let sources = routing.source_rows(["source-a", "source-b"].into_iter());
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0]["ids"], json!(["source-a", "source-a-copy"]));
        assert_eq!(sources[0]["label"], "Team API");
        assert_eq!(sources[1]["label"], "Team API");
        assert_eq!(sources[0]["host"], "example.com");
        assert!(!json!(sources).to_string().contains("secret"));
        assert_eq!(
            routing.check(&shared_target(), false).unwrap_err().code,
            "source_not_allowed"
        );

        let other = Target {
            bridge: Some(BridgeSelection {
                entry_id: crate::engine::ENGINE_ENTRY_ID.to_string(),
                model_id: "source-b/model-x".into(),
            }),
            ..shared_target()
        };
        assert!(routing.check(&other, false).is_ok());
    }
}
