//! Session 配置项 / 推理档位 / 模型目录的纯函数（从 acp.rs 搬出，2026-12-17）。
//!
//! 改之前先读：docs/agents/agent-adapters.md「Codex Fast / Persistent」（布尔 config option 必须带
//! `type: "boolean"`，`config_option_params` 是唯一拼参数处）与 docs/agents/model-bridge.md
//! 「grok 桥 effort 打通」（`BridgeEffortGate` 三态门，grok 专属）、「跨用桥 ID 与发送 fail-closed」。
//! 回归：`check.bat test --features engine-rust --bin marionette speed_ boolean_config_option bridged_effort`。
use super::*;

/// Which session knob an update is aiming at.
///
/// Needed because the pre-v2 ACP methods (`session/set_mode`, `session/set_model`)
/// are *per-knob* RPCs, so a `session/set_config_option` rejection can only be
/// retried if we still know what the config id meant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConfigTarget {
    Model,
    Mode,
    Effort,
    Permission,
    /// Speed tier (Codex Fast / Ultrafast). Boolean config option.
    Speed,
    Other,
}

/// Which knob a wire config id names, using the same classifier as the parser.
///
/// One classifier for both directions on purpose: an id this app accepts as
/// "the model select" while setting must be the same id it parsed as the model
/// select, or a patch lands on a knob nobody parsed.
fn config_target_for_id(id: &str, caps: Option<&CapabilitySnapshot>) -> ConfigTarget {
    // Some adapters call the sandbox "mode" and the actual mode "agent".
    // The parsed session knows the role even when a bare id is ambiguous.
    for target in [
        ConfigTarget::Permission, ConfigTarget::Mode, ConfigTarget::Model,
        ConfigTarget::Effort, ConfigTarget::Speed,
    ] {
        if config_id_is_advertised(caps, target, id) {
            return target;
        }
    }
    match knob_by_id(id) {
        Some(ConfigKnob::Model) => ConfigTarget::Model,
        Some(ConfigKnob::Mode) => ConfigTarget::Mode,
        Some(ConfigKnob::Effort) => ConfigTarget::Effort,
        Some(ConfigKnob::Permission) => ConfigTarget::Permission,
        Some(ConfigKnob::Speed) => ConfigTarget::Speed,
        None => ConfigTarget::Other,
    }
}

fn check_permission_value(
    caps: Option<&CapabilitySnapshot>,
    id: &str,
    value: &Value,
) -> Result<(), String> {
    if let (Some(caps), Some(level)) = (caps, value.as_str()) {
        if caps.permission_config_id.as_deref() == Some(id)
            && caps.permission_options.iter().any(|option| option.id == level)
        {
            return Ok(());
        }
    }
    Err("This permission level is not available in the current session.".to_string())
}

#[derive(Debug, Clone)]
pub(crate) struct ConfigUpdate {
    pub(crate) target: ConfigTarget,
    /// `None` = the agent advertised no config option for this knob, so only the
    /// legacy per-knob RPC can carry it. Never invent an id here: sending a
    /// fabricated `effort` makes Claude answer "Unknown config option: effort".
    pub(crate) config_id: Option<String>,
    pub(crate) value: Value,
}

pub(crate) fn expand_config_updates(
    config: &Value,
    caps: Option<&CapabilitySnapshot>,
) -> Result<Vec<ConfigUpdate>, String> {
    let obj = config
        .as_object()
        .ok_or_else(|| "Config update must be a JSON object".to_string())?;

    if let (Some(config_id), Some(value)) = (obj.get("configId"), obj.get("value")) {
        let id = config_id
            .as_str()
            .ok_or_else(|| "configId must be a string".to_string())?
            .to_string();
        let target = config_target_for_id(&id, caps);
        if target == ConfigTarget::Permission {
            check_permission_value(caps, &id, value)?;
        }
        return Ok(vec![ConfigUpdate {
            target,
            config_id: Some(id),
            value: value.clone(),
        }]);
    }

    let mut updates = Vec::new();
    if let Some(model) = obj.get("model") {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Model,
            config_id: Some(
                caps.and_then(|c| c.model_config_id.clone())
                    .unwrap_or_else(|| "model".to_string()),
            ),
            value: model.clone(),
        });
    }
    if let Some(mode) = obj.get("mode") {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Mode,
            config_id: caps.and_then(|c| c.mode_config_id.clone()).or_else(|| {
                // A legacy session/set_mode may coexist with a permission selector named mode.
                (caps.and_then(|c| c.permission_config_id.as_deref()) != Some("mode"))
                    .then(|| "mode".to_string())
            }),
            value: mode.clone(),
        });
    }
    // `effortId` (string level) and `thinkingEffort` (0..1) are the same knob.
    if let Some(effort) = obj.get("effortId").or_else(|| obj.get("thinkingEffort")) {
        updates.push(ConfigUpdate {
            target: ConfigTarget::Effort,
            // Absent id is legal: Grok carries effort on session/set_model instead.
            config_id: caps.and_then(|c| c.effort_config_id.clone()),
            value: effort.clone(),
        });
    }
    // File permission / sandbox level. No legacy equivalent exists, so an agent
    // that advertises no such option gets a clear error rather than a silent
    // no-op — this is the one knob where pretending would be unsafe.
    if let Some(permission) = obj.get("permission") {
        if let Some(id) = caps.and_then(|c| c.permission_config_id.as_deref()) {
            check_permission_value(caps, id, permission)?;
        }
        updates.push(ConfigUpdate {
            target: ConfigTarget::Permission,
            config_id: caps.and_then(|c| c.permission_config_id.clone()),
            value: permission.clone(),
        });
    }
    // Speed tier (Codex Fast / Ultrafast). Only ids the agent advertised for
    // this model are ever sent: a fabricated `fast-mode` would come back -32602
    // with a chip that flipped for nothing. `null` / empty = back to standard,
    // which means turning off every tier that is currently advertised.
    if let Some(speed) = obj.get("speed") {
        let tier = speed.as_str().map(str::trim).filter(|s| !s.is_empty());
        match tier {
            Some(tier) => {
                let option = caps.and_then(|c| {
                    c.speed_options
                        .iter()
                        .find(|o| o.id.eq_ignore_ascii_case(tier))
                });
                let Some(option) = option else {
                    return Err(format!(
                        "This model does not advertise a \"{tier}\" speed"
                    ));
                };
                updates.push(ConfigUpdate {
                    target: ConfigTarget::Speed,
                    config_id: Some(option.config_id.clone()),
                    value: Value::Bool(true),
                });
            }
            None => {
                if let Some(caps) = caps {
                    for option in &caps.speed_options {
                        updates.push(ConfigUpdate {
                            target: ConfigTarget::Speed,
                            config_id: Some(option.config_id.clone()),
                            value: Value::Bool(false),
                        });
                    }
                }
            }
        }
    }
    Ok(updates)
}

/// True when the agent does not implement the method at all (JSON-RPC -32601),
/// as opposed to rejecting the value we sent.
pub(crate) fn is_method_not_found(error: &str) -> bool {
    error.contains("-32601") || error.to_lowercase().contains("method not found")
}

/// JSON-RPC -32602 Invalid params: the agent knows the method but not this
/// option (or not this value). Grok ≥ 1.0 implements `session/set_config_option`
/// and answers this for a config id it never advertised.
pub(crate) fn is_invalid_params(error: &str) -> bool {
    error.contains("-32602") || error.to_lowercase().contains("invalid params")
}

/// Grok 1.0.89 renamed execute from `build` to `default`. Try both.
pub(crate) fn grok_mode_ids_to_try(requested: &str) -> Vec<String> {
    match requested.trim().to_ascii_lowercase().as_str() {
        "build" | "default" => vec!["default".into(), "build".into()],
        _ => vec![requested.to_string()],
    }
}

pub(crate) fn is_unknown_mode_id(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("unknown mode id") || lower.contains("unknown mode")
}

/// Grok's per-model effort gate: the write came back
/// `-32602 … "does not support reasoning effort"`. Distinct from a bad value,
/// which grok words `unknown reasoning_effort value`.
pub(crate) fn is_effort_reject_error(error: &str) -> bool {
    error.contains("does not support reasoning effort")
}

/// Did the agent already reject effort writes for this model?
pub(crate) fn effort_write_rejected(caps: &CapabilitySnapshot, model: Option<&str>) -> bool {
    model.is_some_and(|m| caps.effort_reject_models.iter().any(|x| x == m))
}

/// Wire params for one `session/set_config_option`.
///
/// ACP v1 has two value forms: the string-id form (`{value: "high"}`) and the
/// boolean form, which additionally requires `type: "boolean"`. Sending a bool
/// without the discriminator answers -32602 ("expected string") — probed
/// 2026-12-14 against codex-acp 2.14.1 for `fast-mode`.
pub(crate) fn config_option_params(agent_session_id: &str, config_id: &str, value: &Value) -> Value {
    let mut params = json!({
        "sessionId": agent_session_id,
        "configId": config_id,
        "value": value,
    });
    if value.is_boolean() {
        params["type"] = json!("boolean");
    }
    params
}

/// Did the agent advertise this config id for the knob?
///
/// Only an *invented* id may fall back to the legacy per-knob RPC on Invalid
/// params: an advertised id failing that way is a bad value, which must surface.
pub(crate) fn config_id_is_advertised(
    caps: Option<&CapabilitySnapshot>,
    target: ConfigTarget,
    config_id: &str,
) -> bool {
    let advertised = match target {
        ConfigTarget::Model => caps.and_then(|c| c.model_config_id.as_deref()),
        ConfigTarget::Mode => caps.and_then(|c| c.mode_config_id.as_deref()),
        ConfigTarget::Effort => caps.and_then(|c| c.effort_config_id.as_deref()),
        ConfigTarget::Permission => caps.and_then(|c| c.permission_config_id.as_deref()),
        ConfigTarget::Speed => return caps
            .is_some_and(|c| c.speed_options.iter().any(|o| o.config_id == config_id)),
        ConfigTarget::Other => None,
    };
    advertised == Some(config_id)
}

/// Collapse a 0..1 UI strength onto the discrete levels legacy agents accept.
pub(crate) fn numeric_effort_to_level(n: f64) -> String {
    if n <= 0.25 {
        "low".to_string()
    } else if n >= 0.75 {
        "high".to_string()
    } else {
        "medium".to_string()
    }
}

/// The level to re-assert when a bare `session/set_model` would otherwise snap
/// effort back to the model's default.
///
/// The menu is per model and wider than the old low/medium/high trio (a custom
/// Grok catalog entry publishes `none` … `max`), so the session's own advertised
/// list is the gate. An empty list means the harness published no menu at all,
/// where the historical trio is all we ever sent.
pub(crate) fn reassertable_effort(caps: &CapabilitySnapshot) -> Option<String> {
    caps.current_effort_id.clone().filter(|id| {
        if id.is_empty() {
            return false;
        }
        // Codex encoded this level in `model[effort]`; keep it across a switch
        // even when the catalog did not publish a menu (xhigh is not in the
        // historical low/medium/high trio).
        if caps.effort_in_model_id {
            return true;
        }
        if caps.effort_options.is_empty() {
            matches!(id.as_str(), "low" | "medium" | "high")
        } else {
            caps.effort_options.iter().any(|o| &o.id == id)
        }
    })
}

/// 跨用桥原生模型 id（引擎目录经各 agent 的托管 provider 广告的形态）：
/// grok / opencode `marionette/<id>`、dsh `marionette::<provider/model>`、
/// zcode `marionette\<engineId>`。与前端 `errors.ts::isBridgeNativeModelId`
/// 同口径——改动两边要一起。
pub(crate) fn is_bridge_native_model_id(model_id: &str) -> bool {
    let id = model_id.trim();
    id.starts_with("marionette/")
        || id.starts_with("marionette::")
        || id.starts_with("marionette\\")
}

/// 桥接模型的 effort 门控（2026-11-13，grok 桥打通批）：
/// - [`BridgeEffortGate::NotBridge`]——非桥接 id，或桥接但**不是 grok** 会话
///   （dsh/zcode/opencode 的档位旋钮是会话级的，从不因模型拒收，走原逻辑；
///   5f796506 按前缀一刀切把它们的桥接档位也吞了，这里顺手还原）。
/// - [`BridgeEffortGate::NoMenu`]——grok 桥接但 owned 表没写菜单（preset
///   直连、旧版表）：维持 5f796506 的不发（grok 对无菜单模型任何值都回
///   -32602 "unknown reasoning_effort value"）。
/// - [`BridgeEffortGate::Menu`]——grok 引擎桥，owned 表带我们写的
///   `reasoning_efforts`（model_bridge 的 `GROK_BRIDGE_EFFORT_MENU`）：
///   grok 按表菜单校验放行，chat 请求体真带 `reasoning_effort`
///   （2026-11-13 echo 探针实测，grok 1.0.77）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum BridgeEffortGate {
    NotBridge,
    NoMenu,
    Menu(Vec<String>),
}

impl BridgeEffortGate {
    /// The written menu's default level ("high"), or its first entry.
    fn default_effort(&self) -> Option<&str> {
        match self {
            BridgeEffortGate::Menu(menu) => menu
                .iter()
                .find(|id| id.as_str() == "high")
                .or_else(|| menu.first())
                .map(String::as_str),
            _ => None,
        }
    }

    /// Snap `effort` onto the written menu: a level outside it would draw
    /// grok's -32602 ("unknown reasoning_effort value").
    pub(crate) fn clamp(&self, effort: &str) -> String {
        match self {
            BridgeEffortGate::Menu(menu) if !menu.is_empty() => {
                if menu.iter().any(|id| id == effort) {
                    effort.to_string()
                } else {
                    self.default_effort().unwrap_or(effort).to_string()
                }
            }
            _ => effort.to_string(),
        }
    }
}

/// Effort to send when switching onto `model_id`.
///
/// Keep the session's current level when the target model advertises it;
/// otherwise the model's default. No per-model catalog (older harness, or a
/// session-wide effort select like DeepSeek Harness) falls back to
/// `reassertable_effort`.
///
/// 桥接模型按 [`BridgeEffortGate`] 分流（2026-11-13 起）：grok 桥 + owned
/// 表菜单 → 按菜单选档（grok 对 config 表模型不广告 `_meta` 菜单，我们写
/// 进表里的就是唯一真相）；grok 桥无菜单 → None（5f796506 行为：grok 对
/// 这类模型任何值都回 -32602）；非 grok 桥 / 非桥 → 原逻辑。
pub(crate) fn effort_for_model(
    caps: &CapabilitySnapshot,
    model_id: &str,
    gate: &BridgeEffortGate,
) -> Option<String> {
    if is_bridge_native_model_id(model_id) {
        return match gate {
            BridgeEffortGate::Menu(menu) if !menu.is_empty() => {
                if let Some(id) = caps.current_effort_id.as_deref() {
                    if menu.iter().any(|m| m == id) {
                        return Some(id.to_string());
                    }
                }
                gate.default_effort().map(str::to_string)
            }
            BridgeEffortGate::NoMenu => None,
            BridgeEffortGate::NotBridge | BridgeEffortGate::Menu(_) => {
                // 非 grok 桥（dsh/zcode/opencode）：会话级旋钮按广告走。
                if let Some(menu) = caps.model_effort_menus.get(model_id) {
                    if !menu.is_empty() {
                        if let Some(id) = caps.current_effort_id.as_deref() {
                            if menu.iter().any(|o| o.id == id) {
                                return Some(id.to_string());
                            }
                        }
                        return caps
                            .model_default_efforts
                            .get(model_id)
                            .cloned()
                            .or_else(|| menu.first().map(|o| o.id.clone()));
                    }
                }
                reassertable_effort(caps)
            }
        };
    }
    if let Some(menu) = caps.model_effort_menus.get(model_id) {
        if !menu.is_empty() {
            if let Some(id) = caps.current_effort_id.as_deref() {
                if menu.iter().any(|o| o.id == id) {
                    return Some(id.to_string());
                }
            }
            return caps
                .model_default_efforts
                .get(model_id)
                .cloned()
                .or_else(|| menu.first().map(|o| o.id.clone()));
        }
    }
    reassertable_effort(caps)
}

/// Snap `effort` onto a level `model_id` actually advertises.
///
/// Unknown ids become the model's default (then the first menu item). A
/// session with no per-model catalog returns `effort` unchanged — we never
/// invent a level the agent did not publish.
pub(crate) fn clamp_effort_id(caps: &CapabilitySnapshot, model_id: &str, effort: &str) -> String {
    let Some(menu) = caps.model_effort_menus.get(model_id) else {
        return effort.to_string();
    };
    if menu.is_empty() || menu.iter().any(|o| o.id == effort) {
        return effort.to_string();
    }
    caps.model_default_efforts
        .get(model_id)
        .cloned()
        .or_else(|| menu.first().map(|o| o.id.clone()))
        .unwrap_or_else(|| effort.to_string())
}

/// Push an effort level after a model switch that could not carry it.
pub(super) fn send_effort_for_model(
    process: &Arc<AcpProcess>,
    agent_session_id: &str,
    caps: &CapabilitySnapshot,
    model_id: &str,
    effort: &str,
) -> Result<Value, String> {
    if let Some(config_id) = caps.effort_config_id.as_deref() {
        request_quiet(
            process,
            "session/set_config_option",
            json!({
                "sessionId": agent_session_id,
                "configId": config_id,
                "value": effort,
            }),
        )
    } else if caps.effort_in_model_id {
        request_quiet(
            process,
            "session/set_model",
            json!({
                "sessionId": agent_session_id,
                "modelId": wire_model_id(caps, model_id, Some(effort)),
            }),
        )
    } else {
        request_quiet(
            process,
            "session/set_model",
            json!({
                "sessionId": agent_session_id,
                "modelId": model_id,
                "_meta": { "reasoningEffort": effort },
            }),
        )
    }
}

/// Wire model id for `session/set_model`. Codex 2.x wants `base[effort]`;
/// Grok (and everyone else) wants the bare catalog id.
/// Engine share ids (`codex/gpt-6.1-terra`) must stay bare — Codex's catalog
/// after `providers/set` does not list them, and magpie members pin effort
/// with `:xhigh`, not `[xhigh]`.
pub(crate) fn wire_model_id(caps: &CapabilitySnapshot, model_id: &str, effort: Option<&str>) -> String {
    if caps.effort_in_model_id && !model_id.contains('/') {
        combine_model_effort_id(model_id, effort)
    } else {
        split_combined_model_id(model_id).0
    }
}

/// Model id of one `availableModels[]` entry (Grok uses `modelId`).
pub(crate) fn model_entry_id(entry: &Value) -> Option<&str> {
    entry
        .get("modelId")
        .or_else(|| entry.get("model_id"))
        .or_else(|| entry.get("id"))
        .and_then(Value::as_str)
}

/// Context ceiling one `availableModels[]` entry advertises, if any.
fn model_entry_context_size(entry: &Value) -> Option<u64> {
    for key in ["totalContextTokens", "contextWindow", "contextWindowTokens"] {
        if let Some(n) = entry
            .get("_meta")
            .and_then(|meta| meta.get(key))
            .and_then(Value::as_u64)
        {
            return Some(n);
        }
        if let Some(n) = entry.get(key).and_then(Value::as_u64) {
            return Some(n);
        }
    }
    None
}

/// Whether one `availableModels[]` entry says the model takes images, if it says anything.
///
/// ACP has no standard model-modality field, so this reads the shapes agents and model
/// catalogs actually use, on the entry and on its `_meta`: a boolean
/// (`supportsImage(s)` / `vision`), a modality list (`inputModalities`, `modalities`
/// as a list or `{ input: [...] }`), or `capabilities` (`image` / `vision` flag or an
/// `input` list). An empty list is "not said". There is no model-name table here.
pub(crate) fn model_entry_images(entry: &Value) -> Option<bool> {
    fn from_list(list: &[Value]) -> Option<bool> {
        let words: Vec<String> = list
            .iter()
            .filter_map(Value::as_str)
            .map(|s| s.to_ascii_lowercase())
            .collect();
        if words.is_empty() {
            None
        } else {
            Some(words.iter().any(|w| w == "image" || w == "images"))
        }
    }
    fn from_node(node: &Value) -> Option<bool> {
        for key in [
            "supportsImage",
            "supportsImages",
            "supports_image",
            "vision",
            "supportsVision",
        ] {
            if let Some(b) = node.get(key).and_then(Value::as_bool) {
                return Some(b);
            }
        }
        for key in ["inputModalities", "input_modalities"] {
            if let Some(found) = node
                .get(key)
                .and_then(Value::as_array)
                .and_then(|l| from_list(l))
            {
                return Some(found);
            }
        }
        if let Some(m) = node.get("modalities") {
            let list = m
                .as_array()
                .or_else(|| m.get("input").and_then(Value::as_array));
            if let Some(found) = list.and_then(|l| from_list(l)) {
                return Some(found);
            }
        }
        if let Some(caps) = node.get("capabilities") {
            for key in ["image", "images", "vision"] {
                if let Some(b) = caps.get(key).and_then(Value::as_bool) {
                    return Some(b);
                }
            }
            if let Some(found) = caps
                .get("input")
                .and_then(Value::as_array)
                .and_then(|l| from_list(l))
            {
                return Some(found);
            }
        }
        None
    }
    from_node(entry).or_else(|| entry.get("_meta").and_then(from_node))
}

/// Per-model "accepts images" flags from the `session/new` catalog, keyed by model id.
pub(crate) fn advertised_model_images(session_response: &Value) -> HashMap<String, bool> {
    let mut flags = HashMap::new();
    let Some(list) = session_response
        .get("models")
        .and_then(|models| {
            models
                .get("availableModels")
                .or_else(|| models.get("available_models"))
        })
        .and_then(Value::as_array)
    else {
        return flags;
    };
    for entry in list {
        if let (Some(id), Some(flag)) = (model_entry_id(entry), model_entry_images(entry)) {
            flags.insert(id.to_string(), flag);
        }
    }
    flags
}

/// Per-model context ceilings from the `session/new` catalog, keyed by model id.
pub(crate) fn advertised_model_context_sizes(session_response: &Value) -> HashMap<String, u64> {
    let mut sizes = HashMap::new();
    let Some(list) = session_response
        .get("models")
        .and_then(|models| {
            models
                .get("availableModels")
                .or_else(|| models.get("available_models"))
        })
        .and_then(Value::as_array)
    else {
        return sizes;
    };
    for entry in list {
        if let (Some(id), Some(size)) = (model_entry_id(entry), model_entry_context_size(entry)) {
            sizes.insert(id.to_string(), size);
        }
    }
    sizes
}

/// Reasoning menu of one `availableModels[]` entry (`_meta.reasoningEfforts`).
fn model_entry_effort_menu(entry: &Value) -> Vec<ModeDef> {
    let Some(levels) = entry
        .get("_meta")
        .and_then(|meta| {
            meta.get("reasoningEfforts")
                .or_else(|| meta.get("reasoning_efforts"))
        })
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut menu = Vec::new();
    for level in levels {
        let id = level
            .get("id")
            .or_else(|| level.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if id.is_empty() {
            continue;
        }
        let label = level
            .get("label")
            .or_else(|| level.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(id.as_str())
            .to_string();
        menu.push(ModeDef {
            id,
            label,
            description: level
                .get("description")
                .and_then(Value::as_str)
                .map(str::to_string),
        });
    }
    menu
}

/// Default effort of one catalog entry: `default: true` on a menu item, else
/// `_meta.reasoningEffort`.
fn model_entry_default_effort(entry: &Value) -> Option<String> {
    let meta = entry.get("_meta")?;
    if let Some(levels) = meta
        .get("reasoningEfforts")
        .or_else(|| meta.get("reasoning_efforts"))
        .and_then(Value::as_array)
    {
        for level in levels {
            if level.get("default").and_then(Value::as_bool) != Some(true) {
                continue;
            }
            if let Some(id) = level
                .get("id")
                .or_else(|| level.get("value"))
                .and_then(Value::as_str)
            {
                if !id.is_empty() {
                    return Some(id.to_string());
                }
            }
        }
    }
    meta.get("reasoningEffort")
        .or_else(|| meta.get("reasoning_effort"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

/// Per-model reasoning menus and defaults from the `session/new` catalog.
pub(crate) fn advertised_model_effort_catalog(
    session_response: &Value,
) -> (HashMap<String, Vec<ModeDef>>, HashMap<String, String>) {
    let mut menus = HashMap::new();
    let mut defaults = HashMap::new();
    let Some(list) = session_response
        .get("models")
        .and_then(|models| {
            models
                .get("availableModels")
                .or_else(|| models.get("available_models"))
        })
        .and_then(Value::as_array)
    else {
        return (menus, defaults);
    };
    for entry in list {
        let Some(id) = model_entry_id(entry) else {
            continue;
        };
        let menu = model_entry_effort_menu(entry);
        if !menu.is_empty() {
            menus.insert(id.to_string(), menu);
        }
        if let Some(default) = model_entry_default_effort(entry) {
            defaults.insert(id.to_string(), default);
        }
    }
    (menus, defaults)
}

/// Context window size the agent advertised for the model the session is on.
///
/// Standard ACP only reports context size inside `usage_update`, which some
/// agents (Grok) never send — but they do publish the ceiling per model at
/// session setup, so the UI can show `used / size` from turn one.
pub(crate) fn advertised_context_size(session_response: &Value) -> Option<u64> {
    let models = session_response.get("models")?;
    let available = models
        .get("availableModels")
        .or_else(|| models.get("available_models"))?
        .as_array()?;
    let current = models
        .get("currentModelId")
        .or_else(|| models.get("current_model_id"))
        .and_then(Value::as_str);
    let pick = available
        .iter()
        .find(|m| current.is_some() && model_entry_id(m) == current)
        .or_else(|| available.first())?;
    model_entry_context_size(pick)
}

pub(crate) fn apply_local_config_change(
    caps: &mut CapabilitySnapshot,
    target: ConfigTarget,
    config_id: &str,
    value: &Value,
) {
    let text = value
        .as_str()
        .map(str::to_string)
        .or_else(|| value.as_f64().map(|n| n.to_string()));
    if target == ConfigTarget::Model {
        if let Some(text) = text.clone() {
            caps.current_model = Some(text);
        }
    }
    if target == ConfigTarget::Mode {
        if let Some(text) = text.clone() {
            caps.current_mode = Some(text);
        }
    }
    if target == ConfigTarget::Effort {
        if let Some(n) = value.as_f64() {
            caps.current_effort = Some(n);
            caps.current_effort_id = Some(n.to_string());
        } else if let Some(text) = text.clone() {
            caps.current_effort_id = Some(text.clone());
            caps.current_effort = text.parse().ok();
        }
    }
    // File permission / sandbox: an echo-less agent (no `configOptions` in its
    // response) still changed the level, and the chip has to follow it. Same
    // classifier as everywhere else, so an alias cannot drift apart.
    if target == ConfigTarget::Permission {
        if let Some(text) = text.clone() {
            caps.current_permission = Some(text);
        }
    }
    // Speed tier: boolean option (Codex Fast). `false` clears only the tier it
    // belongs to, so turning Fast off cannot stomp a simultaneously-on Ultrafast.
    if let Some(option) = caps
        .speed_options
        .iter()
        .find(|o| target == ConfigTarget::Speed && o.config_id == config_id)
        .map(|o| o.id.clone())
    {
        let enabled = value.as_bool().unwrap_or_else(|| {
            matches!(
                value.as_str().map(|s| s.trim().to_ascii_lowercase()).as_deref(),
                Some("on") | Some("true")
            )
        });
        if enabled {
            caps.current_speed = Some(option);
        } else if caps.current_speed.as_deref() == Some(option.as_str()) {
            caps.current_speed = None;
        }
    }
    normalize_combined_model_ids(caps);
}
