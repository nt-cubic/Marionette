use super::*;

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

fn build_model_library_scan_payload(extra_warnings: Vec<String>) -> serde_json::Value {
    let mut discovery = crate::model_sources::discover();
    discovery.warnings.extend(extra_warnings);
    // 来源别名（发现来源 / 凭据条目 → 引擎 provider）+ 同一账号的重复 provider
    // 别名（模型设置只列一个来源；providers.json 不删，已有绑定照旧解析）。
    let mut aliases = crate::engine::model_source_aliases(&discovery.sources);
    aliases.extend(crate::engine::provider_account_aliases(&discovery.sources));
    // 「订阅共享」四行的已登录 / 未登录：直接问各账号模块，不走上面的账号去重清单
    // （那份只为菜单合并而设，只产出 ChatGPT 一家）。四族在 Rust 引擎里都有对话桥
    // （gemini = Antigravity 的 Code Assist 桥，2026-11-26 补齐），没有「暂不支持」的族。
    let signed_in = crate::engine::signed_in_families();
    let family_accounts = crate::engine::subscription_family_accounts();
    serde_json::json!({
        "sources": discovery.sources.into_iter().map(|s| s.view).collect::<Vec<_>>(),
        "warnings": discovery.warnings,
        "paths": discovery.paths,
        "aliases": aliases,
        "accounts": discovery.accounts,
        "signedIn": signed_in,
        "familyAccounts": family_accounts,
    })
}

#[tauri::command(async)]
pub fn model_library_scan(app: AppHandle, force_refresh: Option<bool>) -> serde_json::Value {
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::Emitter;

    static FORCE_REFRESH_ACTIVE: AtomicBool = AtomicBool::new(false);
    // 默认被动扫描（打开模型菜单、首次挂载、后台自愈）走非强制路径，绝不绕过
    // 10 分钟失败退避去串行等离线本地端口（多个 127.0.0.1 端口超时总计 >14s，
    // 直接触发前端 8s 超时并把共享模型选择器永久锁死在「共享模型刷新失败」）。
    let warnings = crate::engine::sync_discovered_sources(false);
    if force_refresh.unwrap_or(false)
        && FORCE_REFRESH_ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    {
        std::thread::spawn(move || {
            let bg_warnings = crate::engine::sync_discovered_sources(true);
            let payload = build_model_library_scan_payload(bg_warnings);
            let _ = app.emit("model-library-sources-changed", payload);
            FORCE_REFRESH_ACTIVE.store(false, Ordering::Release);
        });
    }
    build_model_library_scan_payload(warnings)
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
        let session = storage.find_session(&session_id)?;
        if selection.is_some() && session.is_none() {
            return Err(crate::ts!("对话已不存在", "Conversation no longer exists"));
        }
        session.map(|session| session.agent_id)
    };
    crate::model_bridge::bind_session(&session_id, agent_id.as_deref(), selection)
}

/// Current cross-use binding for a session (frontend restores the picker
/// display state after suspend/restart; spawn applies it independently).
#[tauri::command(async)]
pub fn bridge_get_binding(session_id: String) -> Result<Option<crate::model_bridge::BridgeSelection>, String> {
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

/// 订阅配额。返回最近成功时间和本次查询结果，失败时保留快照。
#[tauri::command(async)]
pub fn engine_quota(force: Option<bool>) -> crate::engine::EngineQuotaResponse {
    let _trace = crate::debug_log::CmdTrace::new("engine_quota");
    crate::engine::quota(force.unwrap_or(false))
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

