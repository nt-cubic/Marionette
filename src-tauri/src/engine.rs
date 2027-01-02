//! L2 翻译引擎 — 内嵌 magpie 无头子进程（docs/cross-agent-bridge.md §4.5，S1 处方）。
//!
//! 订阅型跨用（Grok / Claude / ChatGPT 登录态）不经 Marionette 自己翻译，而是
//! 按需下载 [magpie](https://github.com/yetone/magpie) 的 CLI 二进制，以
//! `magpie serve` 无头跑在 127.0.0.1 上，把私有端点翻成标准 OpenAI / Anthropic
//! 协议。S1 spike 的源码级结论（本模块照抄的处方）：
//!
//! - **安装**：`~/.marionette/engine/`——`magpie.exe`（GitHub releases 的
//!   `magpie-cli-windows-amd64.exe` 资产，~100MB——2026-11-26 实测 101.3MB；
//!   11 月中已从 ~48MB 涨到 ~91MB，v0.1.4612 起稳在 99–102MB）+ 空 `.portable` 标记文件
//!   （全部状态自动进 `engine/data/`，零 env 围栏）+ `manifest.json`
//!   `{version, sha256, installedAt}`。SHA256SUMS 校验失败删除重下一次；
//!   临时文件 + rename 原子落位；下载尊重 `proxy.rs` 的代理配置。
//!   **embedded-engine 构建**（产品定稿 2026-10-16「单 exe 内置引擎」）：
//!   nogui magpie 从 `third_party/magpie`（`tools\import-magpie.ps1` 吸纳）
//!   编出后 **UPX 压缩直嵌**进 exe（47.9MB → ~13.6MB，自解压零解码），
//!   **出厂种子**：本机 `~/.marionette/engine/` 尚无完整安装时离线落位。
//!   用户经 UI「更新引擎」从 GitHub 装上的版本成为本机权威，启动不再用内嵌
//!   盖回；「恢复出厂」才再解内嵌。无内嵌的开发构建仍走下载路径。
//! - **拉起**：`magpie serve`，env `MAGPIE_ADDR=127.0.0.1:<port>` +
//!   `MAGPIE_NO_STATS=1`；**不设** `MAGPIE_NO_ACCOUNTS`（订阅 discovery 要开）、
//!   **保留** `USERPROFILE`/`APPDATA`（discovery 要读 `~/.grok` 等真实凭证）。
//! - **端口**：先探测 3425 —— `GET /` 的 body 含 `"magpie"` 即用户自装实例在
//!   跑，直接复用（`reused=true`，绝不强杀别人的进程）；否则从 3425 起找空闲
//!   端口拉自己的。
//! - **健康**：`GET /v1/models` 200 且 body 是 JSON 目录形状（不能只看状态码，
//!   附录 B4.4——200 + HTML 是 Cloudflare 挑战，不是引擎）。
//! - **退出**：child 句柄存全局状态，app 退出路径 TerminateProcess 直杀
//!   （magpie 的 JSON 全部 tmp+rename 原子写，强杀安全）。
//! - **provider add**：引擎健康后把「凭据库 key-plan + opencode 扫描引用的
//!   api key」注册进引擎（2026-10-16 产品定稿「无脑打开软件就能用」；先
//!   `provider key` 更新、不存在再 `provider add`——直接 add 对已存在的
//!   provider 会开出 `deepseek-2` 副本；同一 provider 的 key-plan 优先于
//!   扫描引用）。订阅账号由引擎自己的 discovery 发现，Marionette 不碰。
//!   引擎随应用启动自动拉起（main.rs setup → `enable()`）；凭据变化 /
//!   扫描刷新时经 `reregister_key_providers()` 后台补注册（仅自拉实例）。
//!
//! 安全底线（§5）：key 只进子进程命令行（短命、不落日志、不落 Marionette 磁盘）；
//! 日志只记 provider 名与事件。引擎令牌是字面量 `magpie`（S1：网关回环任意
//! token 放行），所以它也 不是机密。
//!
//! engine-rust 构建下（feature `engine-rust`，docs/plans/plan-engine-rust.md T6）：
//! serve 路径改跑进程内 `engine_gateway::httpd` 线程、CLI 家族直调
//! `engine_gateway::cli`；magpie 子进程形态的整条路径（下载/落位/复用探测/
//! CLI 子进程/日志线程）**休眠但保留**——它是双 SKU 灰度的回退形态，T12/T14
//! 才退役。下面这条集中压掉休眠代码在该 feature 下的 dead_code 噪音，避免
//! 逐函数挂 cfg_attr 把两个形态的diff搅浑。
#![cfg_attr(engine_rust_active, allow(dead_code))]

// 发布 SKU 由 build.rs 派生一个内部 cfg：默认取 engine-rust；
// `MARIONETTE_ENGINE=magpie` 或 embedded-engine 存在时自动让位给 Magpie。
// Tauri CLI 没有 --no-default-features，因此不能靠两个 Cargo feature 直接互斥。

use serde::{Deserialize, Serialize};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// model_bridge 侧的引擎伪来源 id（绑定 entry_id / preset 都是它）。
pub const ENGINE_ENTRY_ID: &str = "engine";
/// grok owned 表里的 preset id 变体（指到引擎的 base）。
pub const ENGINE_PRESET_ID: &str = "engine";
/// 注入给 agent 的网关令牌（字面量；回环任意 token 放行，S1 实测）。
pub const ENGINE_TOKEN: &str = "magpie";

const DEFAULT_PORT: u16 = 3425;
const GITHUB_REPO: &str = "yetone/magpie";
const ASSET_NAME: &str = "magpie-cli-windows-amd64.exe";
const USER_AGENT: &str = "Marionette/0.1 (engine)";
/// ~100MB 下载的整体预算（慢网络 + 断点重来一次）。按原 48MB / 600s 的同一
/// 速率余量翻倍（≈85KB/s 也能下完）；上游再涨体积时同步放宽。
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(1200);
/// 下载体积上限：真实 magpie ~100MB，5 倍余量防「无限流」把磁盘写穿。
const MAX_MAGPIE_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
/// serve 起来后等 /v1/models 变健康的窗口（discovery 首启可能慢）。
const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_POLL: Duration = Duration::from_millis(300);
/// 环回请求（探测 / 健康 / 目录）的超时——引擎在本机，慢即异常。
const LOOP_HTTP_TIMEOUT: Duration = Duration::from_secs(4);
/// 用量面板点刷新时 magpie 会去问各家订阅，比目录查询慢一截。
const QUOTA_LIVE_TIMEOUT: Duration = Duration::from_secs(20);
/// 用量面板短缓存：回合结束和点刷新都会问，不该每次都打网关。
const QUOTA_CACHE_TTL: Duration = Duration::from_secs(30);
const REUSE_PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
/// 引擎目录缓存的 TTL；失败负缓存短一些（订阅登录进来后目录会变）。
const CATALOG_TTL: Duration = Duration::from_secs(60);
const CATALOG_FAIL_TTL: Duration = Duration::from_secs(15);
/// 子进程 stdout/stderr 进 debug_log 的单行上限（防刷屏）。
const MAX_LOG_LINE: usize = 200;
/// 从默认端口向上找空闲端口的尝试次数。
const PORT_SCAN_ATTEMPTS: u32 = 64;

// ─── 状态机 ─────────────────────────────────────────────────────────────────

/// 引擎的对外状态（`engine_status` 的返回 + `engine-state-changed` 事件负载）。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum EngineStatus {
    /// 未安装也未尝试。UI 引导「启用」。
    Absent,
    /// 后台下载中（进度同时走 `engine-download-progress` 事件）。
    Downloading {
        downloaded: u64,
        total: u64,
    },
    /// 已装好，正在拉 serve + 等健康。
    Starting,
    /// 网关在 127.0.0.1 上可用。`reused = true` 表示复用了用户自装实例
    /// （3425 上探测到 magpie——那种进程不属于我们，退出时不杀）。
    Running {
        port: u16,
        version: Option<String>,
        reused: bool,
    },
    Failed {
        error: String,
    },
}

/// serve 子进程句柄。测试用 Fake 变体（不起真进程）。
enum ChildHandle {
    Real(std::process::Child),
    /// engine-rust 形态：没有子进程——网关是本进程里的后台线程，停止 =
    /// 置 shutdown 标志（httpd 的 accept 非阻塞轮询 ≤50ms 退出）。
    #[cfg(engine_rust_active)]
    InProcess(InProcessServe),
    #[allow(dead_code)]
    Fake,
}

/// 进程内网关的「句柄」：serve 线程退出时把 `exited` 翻真，`try_wait` 靠它
/// 把死线程翻成 Failed——与子进程形态的存活检查同语义（status() 的
/// dead-check / serve_and_run 的健康等待共用）。
#[cfg(engine_rust_active)]
struct InProcessServe {
    shutdown: std::sync::Arc<std::sync::atomic::AtomicBool>,
    exited: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(engine_rust_active)]
impl InProcessServe {
    fn stop(&self) {
        self.shutdown
            .store(true, std::sync::atomic::Ordering::Release);
        // 有界等退出：kill 之后立刻有端口探测的路径（update → place_and_prep
        // → find_free_port_from / 复用探测），必须确认监听真关了再放行；
        // 但绝不能无限等——线程卡死时把关窗挂死比留个残监听更糟。50ms 轮询
        // 节拍下 1s 足够，超时就放行（下一轮 enable 会挑别的端口）。
        let deadline = Instant::now() + Duration::from_millis(1000);
        while !self.exited.load(std::sync::atomic::Ordering::Acquire) {
            if Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

/// InProcess 的「退出状态」：ExitStatus 没有跨平台公共构造器，按平台 cfg
/// from_raw（仅用于把死线程翻成 Failed 的展示，退出码数值无语义）。
#[cfg(engine_rust_active)]
fn in_process_exit_status(serve: &InProcessServe) -> Option<std::process::ExitStatus> {
    if !serve.exited.load(std::sync::atomic::Ordering::Acquire) {
        return None;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::ExitStatusExt;
        return Some(std::process::ExitStatus::from_raw(1));
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

impl ChildHandle {
    fn try_wait(&mut self) -> std::io::Result<Option<std::process::ExitStatus>> {
        match self {
            ChildHandle::Real(child) => child.try_wait(),
            #[cfg(engine_rust_active)]
            ChildHandle::InProcess(serve) => Ok(in_process_exit_status(serve)),
            ChildHandle::Fake => Ok(None),
        }
    }
    fn kill(&mut self) {
        if let ChildHandle::Real(child) = self {
            let _ = child.kill();
            let _ = child.wait();
        }
        #[cfg(engine_rust_active)]
        if let ChildHandle::InProcess(serve) = self {
            serve.stop();
        }
    }
}

struct EngineState {
    status: EngineStatus,
    /// 我们自己拉起的 serve 进程（reused 实例为 None）。
    child: Option<ChildHandle>,
    /// 最近一次「有人需要引擎」的时刻（目录查询 / 别名同步 / 注入解析 /
    /// 注册）。空闲回收的计时基准。
    last_needed_at: Option<Instant>,
    /// 本安装的网关 Bearer 令牌（2026-11-22 安全批；`serve-token.txt` 读出，
    /// 引擎回收再唤醒不变）。None = magpie 子进程/复用外部实例/尚未拉起。
    serve_token: Option<String>,
}

static STATE: Mutex<EngineState> = Mutex::new(EngineState {
    status: EngineStatus::Absent,
    child: None,
    last_needed_at: None,
    serve_token: None,
});

fn state_lock() -> &'static Mutex<EngineState> {
    &STATE
}

fn lock_state() -> std::sync::MutexGuard<'static, EngineState> {
    state_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ─── 事件（进度驱动 UI；无 AppHandle 的测试环境静默跳过）─────────────────────

static APP_HANDLE: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();

/// main.rs setup 里登记，供后台线程发 tauri 事件。
pub fn set_app_handle(app: tauri::AppHandle) {
    let slot = APP_HANDLE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(app);
    }
}

fn emit_event<T: Serialize>(event: &str, payload: &T) {
    let Some(slot) = APP_HANDLE.get() else { return };
    let Ok(guard) = slot.lock() else { return };
    let Some(app) = guard.as_ref() else { return };
    use tauri::Emitter;
    let _ = app.emit(event, payload);
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
}

/// 状态迁移的唯一入口：写状态 + 发 `engine-state-changed` + 记 dev.log。
/// Downloading 的刷屏态只发进度事件（不下日志），终态/阶段态走完整通知。
fn set_status(status: EngineStatus) {
    {
        let mut state = lock_state();
        state.status = status.clone();
    }
    if let EngineStatus::Downloading { downloaded, total } = &status {
        emit_download_progress(*downloaded, *total);
        return;
    }
    emit_event("engine-state-changed", &status);
    let summary: String = match &status {
        EngineStatus::Absent => "engine state → absent".to_string(),
        EngineStatus::Downloading { .. } => unreachable!("handled above"),
        EngineStatus::Starting => "engine state → starting".to_string(),
        EngineStatus::Running {
            port,
            version,
            reused,
        } => format!(
            "engine state → running port={port} version={} reused={reused}",
            version.as_deref().unwrap_or("?")
        ),
        EngineStatus::Failed { error } => format!("engine state → failed: {error}"),
    };
    let level = if matches!(status, EngineStatus::Failed { .. }) {
        "warn"
    } else {
        "info"
    };
    crate::debug_log::append("engine", level, "", &summary, None);
}

fn emit_download_progress(downloaded: u64, total: u64) {
    let progress = DownloadProgress { downloaded, total };
    emit_event("engine-download-progress", &progress);
}

// ─── 路径与 manifest ─────────────────────────────────────────────────────────

/// `serve.json` records the live endpoint for processes that are NOT this one
/// (`Marionette.exe --doctor` / tools\doctor.bat). The in-memory engine state
/// cannot answer that from another process: a fresh doctor run reported
/// "engine not running" while the app was serving on 3425 (2026-11-27).
/// Stale files are harmless -- the doctor probes the port and treats a silent
/// one as "asleep".
fn write_serve_state(dir: &Path, port: u16, version: Option<&str>) {
    let body = serde_json::json!({
        "port": port,
        "pid": std::process::id(),
        "version": version,
        "at": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    });
    if let Ok(text) = serde_json::to_string(&body) {
        let _ = std::fs::write(dir.join("serve.json"), text);
    }
}

pub fn engine_dir() -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Some(dir) = test_engine_dir() {
        return Ok(dir);
    }
    crate::app_paths::global_dir()
        .map(|dir| dir.join("engine"))
        .map_err(|error| {
            crate::ts!(
                "无法定位 ~/.marionette: {error}",
                "Could not locate ~/.marionette: {error}"
            )
        })
}

fn exe_path(dir: &Path) -> PathBuf {
    dir.join("magpie.exe")
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.json")
}

/// 安装清单：版本 + 期望的 sha256（exe 完整性的本地记录）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineManifest {
    pub version: String,
    pub sha256: String,
    pub installed_at: String,
}

/// 读 manifest；损坏（坏 JSON / 缺字段）→ 改名留档后视为未安装（下次启用
/// 重新下载），绝不静默当作有效。
pub(crate) fn load_manifest_at(dir: &Path) -> Option<EngineManifest> {
    let path = manifest_path(dir);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return None;
    };
    match serde_json::from_str::<EngineManifest>(&text) {
        Ok(manifest)
            if !manifest.version.trim().is_empty() && !manifest.sha256.trim().is_empty() =>
        {
            // sha256 归一成小写（SHA256SUMS 与我们自己的计算都是小写；规范
            // 化后 roundtrip 与比较不用惦记大小写）。
            let manifest = EngineManifest {
                sha256: manifest.sha256.trim().to_ascii_lowercase(),
                ..manifest
            };
            Some(manifest)
        }
        _ => {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let archived = path.with_file_name(format!("manifest.corrupt-{ts}.json"));
            let _ = std::fs::rename(&path, &archived);
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "manifest.json corrupted; archived, engine will re-download",
                Some(&archived.display().to_string()),
            );
            None
        }
    }
}

pub(crate) fn save_manifest_at(dir: &Path, manifest: &EngineManifest) -> Result<(), String> {
    let body = serde_json::to_string_pretty(manifest).map_err(|e| {
        crate::ts!(
            "序列化 manifest.json 失败: {e}",
            "Failed to serialize manifest.json: {e}"
        )
    })?;
    std::fs::create_dir_all(dir).map_err(|e| {
        crate::ts!(
            "创建 engine 目录失败: {e}",
            "Failed to create engine directory: {e}"
        )
    })?;
    let temp = dir.join(format!("manifest.json.{}.tmp", std::process::id()));
    std::fs::write(&temp, format!("{body}\n")).map_err(|e| {
        crate::ts!(
            "写 manifest.json 失败: {e}",
            "Failed to write manifest.json: {e}"
        )
    })?;
    if let Err(error) = std::fs::rename(&temp, manifest_path(dir)) {
        let _ = std::fs::remove_file(&temp);
        return Err(crate::ts!(
            "manifest.json 原子落位失败: {error}",
            "Failed to atomically place manifest.json: {error}"
        ));
    }
    Ok(())
}

/// exe 是否在位且与 manifest 记录的 sha256 一致（决定要不要重新下载）。
fn is_installed_at(dir: &Path) -> bool {
    let Some(manifest) = load_manifest_at(dir) else {
        return false;
    };
    let exe = exe_path(dir);
    if !exe.is_file() {
        return false;
    }
    match sha256_of_file(&exe) {
        Ok(actual) => actual.eq_ignore_ascii_case(&manifest.sha256),
        Err(_) => false,
    }
}

// ─── SHA256 ─────────────────────────────────────────────────────────────────

#[cfg(test)]
fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn sha256_of_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path).map_err(|e| {
        crate::ts!(
            "打开 {path} 失败: {e}",
            "Failed to open {path}: {e}",
            path = path.display()
        )
    })?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buffer).map_err(|e| {
            crate::ts!(
                "读取 {path} 失败: {e}",
                "Failed to read {path}: {e}",
                path = path.display()
            )
        })?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 解析 SHA256SUMS 里目标资产的条目（`<sha>  <name>` / `<sha> *<name>`）。
fn parse_sums_entry(text: &str, asset: &str) -> Option<String> {
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let (sha, name) = match line.split_once(' ').or_else(|| line.split_once('\t')) {
            Some(pair) => pair,
            None => continue,
        };
        let name = name.trim().trim_start_matches('*');
        if name.eq_ignore_ascii_case(asset) {
            let sha = sha.trim();
            if sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(sha.to_ascii_lowercase());
            }
        }
    }
    None
}

// ─── 网络（下载走代理配置；环回请求绝不走代理）───────────────────────────────

/// 下载用 agent：native-tls + 可选代理（尊重 proxy.rs）。
fn download_agent() -> Result<ureq::Agent, String> {
    #[cfg(test)]
    if test_direct_http() {
        // 测试直连（绕过用户本机代理，本地假 HTTP 服务才可达）。
        return loopback_agent();
    }
    let connector = ureq::native_tls::TlsConnector::new().map_err(|e| {
        crate::ts!(
            "TLS 初始化失败 (schannel): {e}",
            "TLS init failed (schannel): {e}"
        )
    })?;
    let mut builder = ureq::AgentBuilder::new();
    builder = builder.tls_connector(std::sync::Arc::new(connector));
    let config = crate::proxy::load_proxy_config();
    if config.enabled && !config.url.trim().is_empty() {
        match crate::proxy::ureq_proxy(&config.url) {
            Ok(proxy) => builder = builder.proxy(proxy),
            Err(error) => {
                crate::debug_log::append(
                    "engine",
                    "warn",
                    "",
                    "proxy config invalid; downloading directly",
                    Some(&format!("{error}")),
                );
            }
        }
    }
    Ok(builder.build())
}

/// 环回 agent：显式不带代理（系统代理劫持 127.0.0.1 的坑，B2 观察名单）。
fn loopback_agent() -> Result<ureq::Agent, String> {
    crate::http_client::agent()
}

// ─── release 解析与下载 ─────────────────────────────────────────────────────

#[derive(Clone)]
struct ReleasePlan {
    version: String,
    asset_url: String,
    sha256: String,
}

fn strip_v(tag: &str) -> &str {
    tag.trim().trim_start_matches(['v', 'V'])
}

fn resolve_latest_release() -> Result<ReleasePlan, String> {
    #[cfg(test)]
    if let Some(mock) = test_release_plan() {
        return mock;
    }
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let agent = download_agent()?;
    let response = agent
        .get(&url)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", USER_AGENT)
        .timeout(Duration::from_secs(20))
        .call()
        .map_err(|e| {
            crate::ts!(
                "查询 GitHub Releases 失败（无网络或被墙？）: {e}",
                "Failed to query GitHub Releases (offline or blocked?): {e}"
            )
        })?;
    let value: serde_json::Value = response.into_json().map_err(|e| {
        crate::ts!(
            "解析 GitHub Releases 应答失败: {e}",
            "Failed to parse GitHub Releases response: {e}"
        )
    })?;
    let tag = value
        .get("tag_name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    if tag.is_empty() {
        return Err(crate::ts!(
            "GitHub Releases 应答里没有 tag_name",
            "GitHub Releases response has no tag_name"
        ));
    }
    let assets = value
        .get("assets")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let asset_url = assets
        .iter()
        .find(|asset| {
            asset
                .get("name")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|name| name.eq_ignore_ascii_case(ASSET_NAME))
        })
        .and_then(|asset| asset.get("browser_download_url"))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| {
            crate::ts!(
                "latest release 没有 `{ASSET_NAME}` 资产",
                "latest release has no `{ASSET_NAME}` asset"
            )
        })?
        .to_string();
    let sums_url = assets
        .iter()
        .find(|asset| {
            asset
                .get("name")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|name| name.to_ascii_lowercase().contains("sha256sums"))
        })
        .and_then(|asset| asset.get("browser_download_url"))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| {
            crate::ts!(
                "latest release 没有校验文件（SHA256SUMS）— 拒绝无校验下载",
                "latest release has no checksums file (SHA256SUMS) — refusing unverified download"
            )
        })?
        .to_string();
    let sums_text = agent
        .get(&sums_url)
        .set("User-Agent", USER_AGENT)
        .timeout(Duration::from_secs(20))
        .call()
        .map_err(|e| {
            crate::ts!(
                "下载 SHA256SUMS 失败: {e}",
                "Failed to download SHA256SUMS: {e}"
            )
        })?
        .into_string()
        .map_err(|e| {
            crate::ts!(
                "读取 SHA256SUMS 失败: {e}",
                "Failed to read SHA256SUMS: {e}"
            )
        })?;
    let sha256 = parse_sums_entry(&sums_text, ASSET_NAME).ok_or_else(|| {
        crate::ts!(
            "SHA256SUMS 里没有 `{ASSET_NAME}` 的条目",
            "No `{ASSET_NAME}` entry in SHA256SUMS"
        )
    })?;
    Ok(ReleasePlan {
        version: strip_v(&tag).to_string(),
        asset_url,
        sha256,
    })
}

/// 流式下载资产到临时文件，边收边报进度；sha 校验失败 → 删除并 **重试一次**
/// （仍是坏的就放弃）。成功才 rename 落位 + 写 `.portable` + manifest。
fn download_and_install(plan: &ReleasePlan, dir: &Path) -> Result<(), String> {
    let mut last_error = String::new();
    for attempt in 0..2 {
        match download_once(plan, dir) {
            Ok(()) => {
                // 完整版引擎带 provider CLI——摘掉种子短路标记，注册链恢复。
                let _ = std::fs::remove_file(cli_absent_marker_path(dir));
                return Ok(());
            }
            Err(error) => {
                if attempt == 0 {
                    crate::debug_log::append(
                        "engine",
                        "warn",
                        "",
                        "engine download attempt 1 failed; retrying",
                        Some(&error),
                    );
                }
                last_error = error;
            }
        }
    }
    Err(last_error)
}

fn download_once(plan: &ReleasePlan, dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| {
        crate::ts!(
            "创建 engine 目录失败: {e}",
            "Failed to create engine directory: {e}"
        )
    })?;
    let temp = dir.join(format!("magpie.exe.{}.download", std::process::id()));
    let response = download_agent()?
        .get(&plan.asset_url)
        .set("User-Agent", USER_AGENT)
        .set("Accept", "application/octet-stream")
        .timeout(DOWNLOAD_TIMEOUT)
        .call()
        .map_err(|e| crate::ts!("下载 magpie 失败: {e}", "Failed to download magpie: {e}"))?;
    let total: u64 = response
        .header("Content-Length")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let mut reader = response.into_reader();
    let mut file = std::fs::File::create(&temp).map_err(|e| {
        crate::ts!(
            "创建临时文件失败（{temp}）: {e}",
            "Failed to create temp file ({temp}): {e}",
            temp = temp.display()
        )
    })?;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut downloaded: u64 = 0;
    let mut last_event = Instant::now();
    loop {
        let n = reader.read(&mut buffer).map_err(|e| {
            crate::ts!("读取下载流失败: {e}", "Failed to read download stream: {e}")
        })?;
        if n == 0 {
            break;
        }
        file.write_all(&buffer[..n]).map_err(|e| {
            crate::ts!(
                "写入下载流失败: {e}",
                "Failed to write download stream: {e}"
            )
        })?;
        downloaded += n as u64;
        // 体积上限：sha256 只保证「内容对」，不保证不是 20GB 的假镜像。
        // 超限立刻止损，别把磁盘写穿。
        if downloaded > MAX_MAGPIE_DOWNLOAD_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&temp);
            return Err(crate::ts!(
                "下载超过 {limit} MiB 上限 — 不像 magpie.exe（~100MB）",
                "Download exceeds {limit} MiB limit — not plausibly magpie.exe (~100MB)",
                limit = MAX_MAGPIE_DOWNLOAD_BYTES / (1024 * 1024)
            ));
        }
        // 进度节流：状态机每 250ms 刷一次，事件同频（UI 不需要更密）。
        if last_event.elapsed() >= Duration::from_millis(250) {
            set_status(EngineStatus::Downloading { downloaded, total });
            last_event = Instant::now();
        }
    }
    file.flush()
        .map_err(|e| crate::ts!("落盘失败: {e}", "Failed to flush file: {e}"))?;
    drop(file);
    if downloaded < 1024 * 1024 {
        let _ = std::fs::remove_file(&temp);
        return Err(crate::ts!(
            "下载的文件只有 {size} 字节 — 不像 magpie.exe（~100MB）",
            "Downloaded file is only {size} bytes — not plausibly magpie.exe (~100MB)",
            size = downloaded
        ));
    }
    let actual = sha256_of_file(&temp)?;
    if !actual.eq_ignore_ascii_case(&plan.sha256) {
        let _ = std::fs::remove_file(&temp);
        return Err(crate::ts!(
            "SHA256 校验失败（期望 {expected}…，实际 {actual}…）— 已删除，重试下载",
            "SHA256 mismatch (expected {expected}…, got {actual}…) — deleted, retrying download",
            expected = &plan.sha256[..8.min(plan.sha256.len())],
            actual = &actual[..8.min(actual.len())]
        ));
    }
    set_status(EngineStatus::Downloading {
        downloaded,
        total: downloaded,
    });
    // 原子落位 + 围栏标记 + manifest。
    replace_engine_exe(&temp, dir)?;
    std::fs::write(dir.join(".portable"), b"").map_err(|e| {
        crate::ts!(
            "写 .portable 标记失败: {e}",
            "Failed to write .portable marker: {e}"
        )
    })?;
    let manifest = EngineManifest {
        version: plan.version.clone(),
        sha256: plan.sha256.clone(),
        installed_at: now_epoch_millis(),
    };
    save_manifest_at(dir, &manifest)?;
    crate::debug_log::append(
        "engine",
        "info",
        "",
        &format!("engine installed version={}", plan.version),
        Some(&format!(
            "sha256={}…",
            &plan.sha256[..12.min(plan.sha256.len())]
        )),
    );
    Ok(())
}

fn now_epoch_millis() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
        .to_string()
}

// ─── 内嵌引擎（embedded-engine feature：UPX 压缩进 exe，离线解出安装）──────
//
// 产品定稿（2026-10-16）：带引擎版把 nogui magpie（third_party/magpie，
// `tools\import-magpie.ps1` 吸纳的上游子集）压进二进制。压缩层 2026-10-17
// 从 gzip 换成 **UPX**（实测 47.9MB → ~13.6MB，比 gzip 的 18.5MB 小 5MB，
// 且免掉运行时解码——UPX exe 启动时自解压）。
//
// 本机权威 = `~/.marionette/engine/`（manifest + exe）。内嵌只作出厂种子：
// 未安装 / 损坏 / **比内嵌旧** 时落位；用户「更新引擎」装上的更新版本粘住
// （种子只会单向前移，不倒退）。打包升内嵌 = import-magpie（默认同 latest
// 稳定 tag）+ 重编，并把 `third_party/magpie` 一起提交（见 tools/README.md）。

/// 内嵌引擎版本（下载路径存的是去 v 形态，这里同规矩归一后比较）。
/// T12：engine-rust 形态额外排除——include_bytes/include_str 的载荷绝不能
/// 进进程内 SKU（即便上面的互斥断言失效，这里也保证不参与编译）。
#[cfg(all(feature = "embedded-engine", not(engine_rust_active)))]
const EMBEDDED_ENGINE_VERSION: &str = include_str!("../engine-embedded/VERSION");
/// UPX 压缩后的 magpie exe 字节（自解压，无需解码层）。
#[cfg(all(feature = "embedded-engine", not(engine_rust_active)))]
const EMBEDDED_MAGPIE: &[u8] = include_bytes!("../engine-embedded/magpie-windows-amd64.exe");

fn embedded_version() -> Option<&'static str> {
    #[cfg(all(feature = "embedded-engine", not(engine_rust_active)))]
    {
        Some(strip_v(EMBEDDED_ENGINE_VERSION))
    }
    #[cfg(not(all(feature = "embedded-engine", not(engine_rust_active))))]
    {
        None
    }
}

fn embedded_artifact() -> (&'static [u8], &'static str) {
    #[cfg(all(feature = "embedded-engine", not(engine_rust_active)))]
    {
        (EMBEDDED_MAGPIE, strip_v(EMBEDDED_ENGINE_VERSION))
    }
    #[cfg(not(all(feature = "embedded-engine", not(engine_rust_active))))]
    {
        (&[], "")
    }
}

/// 种子与本机版本的取舍（纯函数，便于测试）：本机缺失/损坏 → 落位；
/// 内嵌比本机新 → 前移（否则用户重装的包永远停在旧引擎）；
/// 用户自己更新过、比内嵌还新 → 保留（不倒退）。
fn seed_is_newer_than(seed: &str, installed: Option<&str>) -> bool {
    match installed {
        Some(current) => crate::agent_update::is_newer(seed, current),
        None => true,
    }
}

/// 端口上已有的 magpie 是否值得复用：版本未知 / 没有内嵌种子 → 沿用老语义复用；
/// 有种子时只有「不比内嵌旧」才复用，避免旧实例把新构建显示的版本拖回去。
fn reuse_foreign_engine(running: Option<&str>, seed: Option<&str>) -> bool {
    match (running, seed) {
        (Some(version), Some(seed)) => !crate::agent_update::is_newer(seed, strip_v(version)),
        _ => true,
    }
}

/// 需要用内嵌种子落位：有内嵌构建，且本机没装 / 装坏了 / 装的是旧版本。
fn needs_embedded_seed(dir: &Path) -> bool {
    let Some(seed) = embedded_version() else {
        return false;
    };
    if !is_installed_at(dir) {
        return true;
    }
    seed_is_newer_than(seed, installed_version_at(dir).as_deref())
}

/// 清掉历次落位留下的临时件（`.extract` / `.download` / 让位出来的 `.old`）；
/// 仍被旧进程占着的 `.old` 删不掉，忽略即可，下次再试。
fn sweep_engine_temp_files(dir: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("magpie.exe.") {
            continue;
        }
        if name.ends_with(".extract") || name.ends_with(".download") || name.ends_with(".old") {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// `replace_engine_exe` 的 target→aside / temp→target 两步之间崩溃的恢复：
/// target 缺位但 aside（挪到一边的旧镜像）还在时，把旧镜像改回 target。
/// 旧版本能跑，胜过「内嵌引擎落位后仍不完整」的必死错误。
fn recover_interrupted_replace(dir: &Path) {
    let target = exe_path(dir);
    if target.is_file() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut asides: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .map(|name| {
                    let name = name.to_string_lossy();
                    name.starts_with("magpie.exe.") && name.ends_with(".old")
                })
                .unwrap_or(false)
        })
        .collect();
    // 最新挪开的一份优先（同进程多次替换的极端情形）。
    asides.sort_by_key(|path| {
        std::fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
    });
    if let Some(aside) = asides.last() {
        if std::fs::rename(aside, &target).is_ok() {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "recovered magpie.exe from a replacement aside left by a crash",
                Some(&format!("target={}", target.display())),
            );
        }
    }
}

/// 把落位好的临时文件换成 `magpie.exe`。Windows 不允许覆盖**正在运行**的
/// 镜像（上一个实例的孤儿 serve 还从这个路径跑着，rename 直接 os error 5）：
/// 运行中的镜像可以改名，先把它挪到 `magpie.exe.<pid>.old` 再落位新的。
/// 老进程继续从 .old 跑完自己的生命周期；下次启动端口不同，不会互相踩。
fn replace_engine_exe(temp: &Path, dir: &Path) -> Result<(), String> {
    sweep_engine_temp_files(dir, temp);
    let target = exe_path(dir);
    let error = match std::fs::rename(temp, &target) {
        Ok(()) => return Ok(()),
        Err(error) => error,
    };
    if !target.exists() {
        return Err(crate::ts!(
            "magpie.exe 原子落位失败: {error}",
            "Failed to atomically place magpie.exe: {error}"
        ));
    }
    let aside = dir.join(format!("magpie.exe.{}.old", std::process::id()));
    let _ = std::fs::remove_file(&aside);
    std::fs::rename(&target, &aside).map_err(|move_error| {
        crate::ts!("magpie.exe 原子落位失败（旧文件也让不开: {move_error}）: {error}", "Failed to atomically place magpie.exe (old file would not move aside: {move_error}): {error}")
    })?;
    std::fs::rename(temp, &target).map_err(|e| {
        crate::ts!(
            "magpie.exe 原子落位失败: {e}",
            "Failed to atomically place magpie.exe: {e}"
        )
    })?;
    crate::debug_log::append(
        "engine",
        "info",
        "",
        "running magpie.exe was moved aside to replace it",
        Some(&format!("aside={}", aside.display())),
    );
    Ok(())
}

/// 把内嵌的（UPX 自解压）magpie 字节落位安装：临时文件 + rename 原子写 +
/// `.portable` 围栏 + manifest 记真实 sha——与下载路径共用 `is_installed_at`
/// 的校验语义。纯输入参数，测试直接喂小夹具。
fn install_embedded_engine_at(bytes: &[u8], version: &str, dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| {
        crate::ts!(
            "创建 engine 目录失败: {e}",
            "Failed to create engine directory: {e}"
        )
    })?;
    let temp = dir.join(format!("magpie.exe.{}.extract", std::process::id()));
    std::fs::write(&temp, bytes).map_err(|e| {
        crate::ts!(
            "写解出临时文件失败（{temp}）: {e}",
            "Failed to write extracted temp file ({temp}): {e}",
            temp = temp.display()
        )
    })?;
    let sha = sha256_of_file(&temp)?;
    replace_engine_exe(&temp, dir)?;
    std::fs::write(dir.join(".portable"), b"").map_err(|e| {
        crate::ts!(
            "写 .portable 标记失败: {e}",
            "Failed to write .portable marker: {e}"
        )
    })?;
    let manifest = EngineManifest {
        version: version.to_string(),
        sha256: sha,
        installed_at: now_epoch_millis(),
    };
    save_manifest_at(dir, &manifest)?;
    // 内嵌产物是种子（marionette_seed 构建）：落短路标记，TUI/quota 等完整
    // CLI 不再白起子进程。自定义来源走种子自己的 provider 命令。
    mark_cli_absent(dir);
    crate::debug_log::append(
        "engine",
        "info",
        "",
        &format!("engine embedded artifact installed version={version}"),
        Some(&format!("bytes={}", bytes.len())),
    );
    Ok(())
}

// ─── 端口探测 / 拉起 / 健康 ────────────────────────────────────────────────

/// `GET http://127.0.0.1:<port>/` 的 body 含 "magpie"（网关 info 端点返回
/// `{"name":"magpie",...}`）→ 认为用户自装实例在跑。顺带抠 version。
fn probe_reuse_at(port: u16) -> Option<Option<String>> {
    #[cfg(test)]
    if let Some(hook) = test_reuse_hook() {
        return hook(port);
    }
    let Ok(agent) = loopback_agent() else {
        return None;
    };
    let Ok(response) = agent
        .get(&format!("http://127.0.0.1:{port}/"))
        .timeout(REUSE_PROBE_TIMEOUT)
        .call()
    else {
        return None;
    };
    let Ok(body) = response.into_string() else {
        return None;
    };
    if !body.contains("magpie") {
        return None;
    }
    let version = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("version")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        });
    Some(version)
}

/// 从 `start` 起找一个能 bind 的环回端口（绑定后立刻释放；serve 马上会占上）。
fn find_free_port_from(start: u16) -> Option<u16> {
    for offset in 0..PORT_SCAN_ATTEMPTS {
        let candidate = u32::from(start) + offset;
        if candidate > u32::from(u16::MAX) {
            break;
        }
        let port = candidate as u16;
        match std::net::TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => {
                drop(listener);
                return Some(port);
            }
            Err(_) => continue,
        }
    }
    None
}

/// `magpie serve` 拉起（S1 处方的 env 全集）。stdout/stderr 逐行进 debug_log
/// （截断防刷屏）。engine-rust 形态下没有子进程——`exe` 只是调用链签名占位，
/// 实际由 [`spawn_serve_in_process`] 在本进程起网关线程。
fn spawn_serve(exe: &Path, port: u16, token: &str) -> Result<ChildHandle, String> {
    #[cfg(test)]
    if let Some(hook) = test_launch_hook() {
        return hook(port).map(|()| ChildHandle::Fake);
    }
    #[cfg(engine_rust_active)]
    {
        // 逃生口：偏好 magpie 且已安装 → 子进程形态，与从前完全一致。
        if serve_magpie_runtime() {
            return spawn_serve_magpie_child(exe, port);
        }
        let _ = exe;
        return spawn_serve_in_process(port, token);
    }
    #[cfg(not(engine_rust_active))]
    {
        let _ = token;
        return spawn_serve_magpie_child(exe, port);
    }
}

/// 本安装的网关 Bearer 令牌（2026-11-22 安全批）：`<engine_dir>/serve-token.txt`
/// 读出/铸成。**每安装一枚、引擎回收再唤醒不变**——30 分钟空闲回收后端口重落
/// 3425，令牌也不换，活会话注入的 baseURL+令牌才不至于 401。落盘失败（目录
/// 只读等）降级为本轮内存令牌并记 warn：重启后令牌轮换，会话随应用重启重注
/// 入，不致断流。
fn ensure_serve_token(dir: &Path) -> String {
    let path = dir.join("serve-token.txt");
    if let Ok(text) = std::fs::read_to_string(&path) {
        let text = text.trim();
        if text.len() == 48 && text.bytes().all(|b| b.is_ascii_hexdigit()) {
            return text.to_string();
        }
    }
    #[cfg(engine_rust_active)]
    let token = crate::engine_gateway::mint_gateway_token();
    // magpie 回退 SKU 没有进程内 httpd，也就没有令牌校验：给调用方一个形状相同的
    // 占位即可（子进程形态不看它，下一次以 Rust SKU 启动时因不是 48-hex 会重铸）。
    // 这两处 2026-11-22 加调用时漏了门，回退 SKU 自那时起 `--no-default-features`
    // 编不过（2026-11-26 跑手册回归清单时发现）。
    #[cfg(not(engine_rust_active))]
    let token = ENGINE_TOKEN.to_string();
    if let Err(error) = std::fs::write(&path, &token) {
        crate::debug_log::append(
            "engine",
            "warn",
            "",
            "serve token persist failed; using an in-memory token for this run",
            Some(&error.to_string()),
        );
    }
    token
}

/// magpie 子进程形态的拉起（S1 处方的 env 全集；stdout/stderr 进 debug_log）。
fn spawn_serve_magpie_child(exe: &Path, port: u16) -> Result<ChildHandle, String> {
    {
        let mut command = std::process::Command::new(exe);
        command
            .arg("serve")
            // S1：显式钉住监听地址；关每日遥测。
            .env("MAGPIE_ADDR", format!("127.0.0.1:{port}"))
            .env("MAGPIE_NO_STATS", "1")
            // 刻意不设 MAGPIE_NO_ACCOUNTS（订阅 discovery 要开）、保留
            // USERPROFILE/APPDATA（discovery 读 ~/.grok 等真实凭证）——
            // std Command 默认继承父 env，正是我们要的。
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .current_dir(exe.parent().unwrap_or(Path::new(".")));
        // Go 软内存上限：实测引擎空转常驻 ~120-160MB private，128MiB 让 GC 在
        // 长尾增长前先收。软限制——逼近时只是更勤 GC（STW 微秒级，不碍流式代理），
        // 不会 OOM。用户自设时不覆盖（与 acp.rs 的 env 注入同规矩）。
        if std::env::var_os("GOMEMLIMIT").is_none() {
            command.env("GOMEMLIMIT", "128MiB");
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|e| {
            crate::ts!(
                "拉起 magpie serve 失败（{exe}）: {e}",
                "Failed to launch magpie serve ({exe}): {e}",
                exe = exe.display()
            )
        })?;
        // 崩溃/强杀兜底：Job Object kill-on-close 带走引擎，防孤儿 magpie 常驻
        // （实测每个 ~100-160MB private，出过后要几分钟才自退）。正常退出路径
        // 本来就显式 kill，这里只补意外路径。
        #[cfg(target_os = "windows")]
        assign_child_to_kill_job(&child);
        if let Some(stdout) = child.stdout.take() {
            spawn_log_thread(stdout);
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_thread(stderr);
        }
        Ok(ChildHandle::Real(child))
    }
}

/// engine-rust 形态的「拉起」：本进程后台线程跑 engine_gateway::httpd——
/// 端口由调用方按既有逻辑（find_free_port_from）挑好，这里**同步 bind 后把
/// listener 交给线程**（挑完就占上，消灭「释放→重绑」竞态；bind 失败走与
/// spawn 失败相同的错误路径）。Gateway::open 失败同样 Err（引擎状态机照旧
/// 转 Failed）。线程退出时翻 `exited` 标志——status() 的存活检查据此把死
/// 线程翻成 Failed（与子进程 try_wait 同语义）。
#[cfg(engine_rust_active)]
fn use_engine_data_dir() {
    // 与 magpie 子进程同一份数据（见 engine_gateway::set_config_dir）。
    // 测试里 engine_dir 是临时目录、且 OnceLock 一次性——测试不设，
    // 沙箱靠 XDG_CONFIG_HOME。
    #[cfg(not(test))]
    if let Ok(dir) = engine_dir() {
        let data = dir.join("data");
        let _ = std::fs::create_dir_all(&data);
        crate::engine_gateway::set_config_dir(data);
    }
}

/// 给网关的命令查找。`cmd /S /C <脚本>` 那种兜底形态改交脚本本身：std 能安全地
/// 直接起 .cmd，而 /S 会把带空格路径的引号剥掉。
#[cfg(engine_rust_active)]
fn resolve_for_gateway(command: &str) -> Option<(String, Vec<String>)> {
    let resolved = crate::process_util::resolve_spawn_command(command).ok()?;
    if resolved.program.eq_ignore_ascii_case("cmd.exe") {
        return Some((resolved.resolved_path, Vec::new()));
    }
    Some((resolved.program, resolved.prefix_args))
}

#[cfg(engine_rust_active)]
fn spawn_serve_in_process(port: u16, token: &str) -> Result<ChildHandle, String> {
    use_engine_data_dir();
    crate::engine_gateway::set_command_resolver(resolve_for_gateway);
    // 订阅共享闸随引擎启动对齐（2026-11-22：四族默认不共享，用户开了的族才放行）。
    if lock_shares().is_none() {
        reload_subscription_shares();
    }
    push_subscription_gate();
    // 出站代理注入：engine_gateway 不 import 主程序模块（dev bin 的 crate
    // 根不是 marionette），Marionette 的代理设置在这里喂给它。
    let proxy_config = crate::proxy::load_proxy_config();
    crate::engine_gateway::set_outbound_proxy(if proxy_config.enabled {
        Some(proxy_config.url)
    } else {
        None
    });
    let gateway = crate::engine_gateway::Gateway::open().map_err(|e| {
        crate::ts!(
            "打开进程内引擎网关失败: {e}",
            "Failed to open the in-process engine gateway: {e}"
        )
    })?;
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).map_err(|e| {
        crate::ts!(
            "绑定进程内引擎端口 {port} 失败: {e}",
            "Failed to bind the in-process engine port {port}: {e}"
        )
    })?;
    let shutdown = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let exited = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let thread_shutdown = shutdown.clone();
    let thread_exited = exited.clone();
    let gateway = std::sync::Arc::new(gateway);
    let thread_token = token.to_string();
    let spawned = std::thread::Builder::new()
        .name("engine-gateway-httpd".to_string())
        .spawn(move || {
            // httpd 静默（GUI 进程无控制台）；失败与退出都只留 dev.log。
            if let Err(error) = crate::engine_gateway::httpd::serve_on(
                listener,
                gateway,
                thread_shutdown,
                Some(thread_token),
            ) {
                crate::debug_log::append(
                    "engine",
                    "warn",
                    "",
                    "in-process gateway serve failed",
                    Some(&error),
                );
            }
            thread_exited.store(true, std::sync::atomic::Ordering::Release);
        })
        .is_ok();
    if !spawned {
        return Err(crate::ts!(
            "启动进程内引擎线程失败",
            "Failed to spawn the in-process engine thread"
        ));
    }
    Ok(ChildHandle::InProcess(InProcessServe { shutdown, exited }))
}

fn spawn_log_thread<R: Read + Send + 'static>(reader: R) {
    let _ = std::thread::Builder::new()
        .name("engine-serve-log".into())
        .spawn(move || {
            let mut reader = std::io::BufReader::new(reader);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let trimmed = line.trim_end_matches(['\r', '\n']);
                        if trimmed.is_empty() {
                            continue;
                        }
                        crate::debug_log::append(
                            "engine",
                            "info",
                            "",
                            "serve:",
                            Some(cap_at_char_boundary(trimmed, MAX_LOG_LINE)),
                        );
                    }
                }
            }
        });
}

/// Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）：本进程退出
/// （含 panic-abort / 任务管理器强杀）时内核带走所有挂进来的引擎子进程。
/// 句柄随进程存活故意持有不关——job 的生命周期就是我们的生命周期。
/// 引擎可能反复重启（更新/端口让位），共用同一个 job 即可。若本进程已被
/// 别的 job 收编（沙箱启动器，breakaway 受限），AssignProcess 会失败——
/// 这只是兜底机制，失败记一条日志即可。
#[cfg(target_os = "windows")]
pub(crate) fn assign_child_to_kill_job(child: &std::process::Child) {
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    // HANDLE（*mut c_void）不是 Send/Sync，存 isize。
    static JOB: OnceLock<isize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "kill-on-close job: CreateJobObjectW failed (engine crash cleanup lost)",
                None,
            );
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "kill-on-close job: SetInformationJobObject failed (engine crash cleanup lost)",
                None,
            );
            return 0;
        }
        job as isize
    });
    if job == 0 {
        return;
    }
    use std::os::windows::io::AsRawHandle;
    unsafe {
        if AssignProcessToJobObject(job as _, child.as_raw_handle()) == 0 {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "kill-on-close job: assign engine failed (already inside a job?)",
                None,
            );
        }
    }
}

// ─── 孤儿引擎收割 ───────────────────────────────────────────────────────────
//
// Job Object 是崩溃兜底，但它有三个漏洞：本进程被沙箱收编时 Assign 失败、
// Job 创建本身失败（上面刚补的 warn）、以及老版本 Marionette（无 Job 机制时
// 期）留下的进程。2026-10-31 实锤：20:08 被已死实例拉起的 magpie 孤儿跑了
// 近 5 小时占着默认端口，新实例只能让位到 3426 并把运行中的 exe move-aside。
// magpie 没有 HTTP shutdown 端点（vendored 源里 gateway 路由表可查），收割
// 只能进程级。规则刻意保守——fail-open，宁可漏杀绝不误杀。

/// 判定一个进程条目是否是我们该收的孤儿引擎（纯函数，便于单测）。
///
/// 全部满足才收：
/// 1. 进程名是 `magpie.exe` / `magpie-bun.exe`；
/// 2. 镜像路径位于我们的 `engine_dir` 之下（大小写不敏感；同时覆盖被
///    move-aside 改名的 `magpie.exe.<pid>.old` 与 `engine/data/cache/bun/`
///    里的 magpie-bun）——绝不碰用户在别处自装的 magpie；
/// 3. 父进程已死。我们自己的引擎父进程是本进程（活着），天然豁免；PID
///    复用只会让死父「看起来活着」从而跳过（fail-open 的唯一误差方向）。
fn is_orphan_engine(
    name: &str,
    image_path: &str,
    parent_pid: u32,
    engine_dir: &Path,
    parent_alive: impl Fn(u32) -> bool,
) -> bool {
    if !matches!(name, "magpie.exe" | "magpie-bun.exe") {
        return false;
    }
    if parent_pid == 0 {
        return false; // System Idle 亲子关系不明，宁可不碰
    }
    let dir = engine_dir.to_string_lossy().to_lowercase();
    let dir = if dir.ends_with('\\') {
        dir
    } else {
        format!("{dir}\\")
    };
    if !image_path.to_lowercase().starts_with(&dir) {
        return false;
    }
    !parent_alive(parent_pid)
}

/// 启用引擎前扫一遍进程表，收割上一代孤儿。扫描/句柄失败只记 warn 不阻塞
/// （最坏情况退回旧行为：端口让位）。`engine_dir` 传测试 seam 目录时天然
/// 匹配不到任何真实进程，单测里调用是无害空转。
#[cfg(target_os = "windows")]
fn reap_orphan_engines(dir: &Path) {
    use std::collections::HashSet;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot.is_null() || snapshot == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        crate::debug_log::append(
            "engine",
            "warn",
            "",
            "orphan engine scan failed (snapshot)",
            None,
        );
        return;
    }
    // 先收齐整张表再判定：父进程存活要看「全表 PID 集合」，边遍历边杀会
    // 让后面条目的父判定失真。
    let mut entries: Vec<(u32, u32, String)> = Vec::new(); // (pid, ppid, 小写进程名)
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    if unsafe { Process32FirstW(snapshot, &mut entry) } != 0 {
        loop {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
            entries.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                break;
            }
        }
    }
    unsafe { CloseHandle(snapshot) };

    let live_pids: HashSet<u32> = entries.iter().map(|(pid, _, _)| *pid).collect();
    for (pid, ppid, name) in entries {
        if !matches!(name.as_str(), "magpie.exe" | "magpie-bun.exe") {
            continue;
        }
        // 镜像路径拿不到（权限/竞态）就当不认识——绝不误杀。
        let Some(image) = process_image_path(pid) else {
            continue;
        };
        if !is_orphan_engine(&name, &image, ppid, dir, |p| live_pids.contains(&p)) {
            continue;
        }
        if terminate_process(pid) {
            crate::debug_log::append(
                "engine",
                "info",
                "",
                "reaped an orphan engine process",
                Some(&format!("name={name} pid={pid} parent={ppid}")),
            );
        }
    }
}

#[cfg(target_os = "windows")]
fn process_image_path(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

#[cfg(target_os = "windows")]
fn terminate_process(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if handle.is_null() {
            return false;
        }
        // 退出码 1 与我们 kill_engine 的 TerminateProcess 语义一致：magpie 的
        // JSON 落盘全是 tmp+rename 原子写，强杀不留半文件。
        let ok = TerminateProcess(handle, 1);
        CloseHandle(handle);
        ok != 0
    }
}

#[cfg(not(target_os = "windows"))]
fn reap_orphan_engines(_dir: &Path) {}

/// 按字符边界截断（PTY drain 断言的教训：绝不在多字节字符中间切）。
fn cap_at_char_boundary(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// 健康检查：`GET /v1/models` 200 且 body 是 JSON 目录形状（`data[]` /
/// `models[]`）——只看状态码会把「200 + HTML 挑战页」当健康（B4.4）。
fn engine_healthy_at(port: u16) -> bool {
    #[cfg(test)]
    if let Some(hook) = test_health_hook() {
        return hook(port);
    }
    let Ok(agent) = loopback_agent() else {
        return false;
    };
    let Ok(response) = agent
        .get(&format!("http://127.0.0.1:{port}/v1/models"))
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {}", gateway_token()))
        .timeout(LOOP_HTTP_TIMEOUT)
        .call()
    else {
        return false;
    };
    if response.status() != 200 {
        return false;
    }
    let Ok(body) = response.into_string() else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&body) else {
        return false;
    };
    value
        .get("data")
        .and_then(serde_json::Value::as_array)
        .or_else(|| value.get("models").and_then(serde_json::Value::as_array))
        .is_some()
}

// ─── key 型 provider 注册（订阅账号由引擎 discovery 自己发现）────────────────

/// 我们的 preset id → magpie 的 provider 注册参数（preset 名, add 的 k=v 附带）。
/// 名字以 magpie 源码 internal/provider/presets.go 为准（2026-10-16 核实）：
/// deepseek→`deepseek`、kimi→`moonshot`、glm→`zhipu`（我们的 chat 端点是
/// Coding Plan 端点，add 时要带 `region=coding`，否则落到按量端点报「无余额」）、
/// openrouter→`openrouter`、xai→`xai`、opencode-go→`opencode-go`。
fn magpie_provider_for_preset(preset: &str) -> Option<(&'static str, &'static str)> {
    match preset {
        "deepseek" => Some(("deepseek", "")),
        "kimi" => Some(("moonshot", "")),
        "glm" => Some(("zhipu", "region=coding")),
        "openrouter" => Some(("openrouter", "")),
        "xai" => Some(("xai", "")),
        "opencode-go" => Some(("opencode-go", "")),
        _ => None,
    }
}

/// 本次要注册的 (magpie provider, key, add 附带 k=v)。key-plan 优先：同一
/// provider 已有 key-plan 时跳过它的扫描引用（否则两边各注册一次会开出 `-2`
/// 副本 / 互相覆盖 key）。
fn registration_plan(
    key_plans: &[(String, String)],
    references: &[(String, String)],
) -> Vec<(&'static str, String, &'static str)> {
    let mut plan: Vec<(&'static str, String, &'static str)> = Vec::new();
    for (preset, key) in key_plans.iter().chain(references.iter()) {
        let Some((name, extra)) = magpie_provider_for_preset(preset) else {
            continue;
        };
        if plan.iter().any(|(n, _, _)| *n == name) {
            continue;
        }
        plan.push((name, key.clone(), extra));
    }
    plan
}

/// 注册对账：账本里有、本次计划没有的 provider → 应从引擎回收。
/// （凭据被删 / opencode auth.json 变更后，注册器只加不减就会留下旧 key。）
fn reconcile_removals(ledger: &[String], plan_names: &[&str]) -> Vec<String> {
    ledger
        .iter()
        .filter(|name| !plan_names.contains(&name.as_str()))
        .cloned()
        .collect()
}

/// 我们注册进引擎的 provider 账本（engine/registered-providers.json）。
/// 只记名字——对账用；回收只碰账本里的名字，绝不动用户在 magpie 里自加的。
fn load_registered_ledger(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_registered_ledger(path: &Path, names: &[String]) {
    // 落盘前去重排序：register_key_providers 的 kept_ledger 从「ledger ∩ plan」
    // 起步、成功注册再 push 一份，账本里已有同名时每轮 +1 条重复（实测
    // opencode-go 累积到 41 份，每轮启动都要对账一遍）。这里是两个账本写点
    // 的唯一 choke point，历史脏数据下一次保存自愈。
    let mut unique = names.to_vec();
    unique.sort();
    unique.dedup();
    if let Ok(text) = serde_json::to_string(&unique) {
        let temp = path.with_extension("json.tmp");
        if std::fs::write(&temp, text)
            .and_then(|_| std::fs::rename(&temp, path))
            .is_err()
        {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "engine provider ledger write failed",
                Some(&path.display().to_string()),
            );
        }
    }
}

/// 把「凭据库 key-plan + opencode 扫描引用的 api key」注册进引擎。
///
/// 2026-10-16 产品定稿「无脑打开软件就能用」：引用（opencode auth.json）的
/// key 只在注册瞬间读出、只进 magpie CLI 的命令行（除此之外扫描路径仍然
/// 绝不复制/存储 key，`scan_entry` 的 secret 恒为 None 不变）。幂等策略：
/// 先试 `provider key <id> <key>`（已存在 → 换 key），失败再 `provider add`
/// （不存在 → 新增；对已存在会开出 `-2` 副本，所以顺序是 key 在前）。
/// 任何一条失败只记 warn，不阻塞引擎进入 Running。
fn register_key_providers(exe: &Path) {
    #[cfg(test)]
    if test_register_hook().is_some() {
        return;
    }
    // 种子自带精简 provider add/set/key/rm/refresh/models，自定义来源和
    // preset 钥匙走同一条注册链。cli-absent.marker 只挡 TUI/quota 等完整
    // CLI，不再整段跳过注册。
    let _ = sync_sources_at(exe, false);
    let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    else {
        return;
    };
    let credentials = home.join(".marionette").join("credentials.json");
    let mut key_plans: Vec<(String, String)> = Vec::new();
    if let Ok(store) = crate::credentials::load_store_at(&credentials) {
        for entry in store
            .entries
            .iter()
            .filter(|entry| entry.kind == crate::credentials::CredentialKind::KeyPlan)
        {
            let Some(preset) = entry.preset.as_deref() else {
                continue;
            };
            if magpie_provider_for_preset(preset).is_none() {
                continue;
            }
            match crate::credentials::peek_secret_at(&credentials, &entry.id) {
                Ok(Some(key)) => key_plans.push((preset.to_string(), key)),
                Ok(None) => {}
                Err(_) => {
                    crate::debug_log::append(
                        "engine",
                        "warn",
                        "",
                        "engine provider register: key undecryptable",
                        Some(&format!("entry={}", entry.id)),
                    );
                }
            }
        }
    }
    // 引用侧是 opencode 的原始 provider id（zhipuai-coding-plan / moonshot…），
    // 先归一化成 preset id —— registration_plan 只认 preset（同名巧合
    // deepseek/opencode-go 之外，原名直查会整体漏注册）。
    // 叠加 ZCode 个人 provider 层里的 Coding Plan 钥匙（glm preset）：显式
    // key-plan 仍优先（上面已入列），ZCode 次之，opencode 扫描引用殿后。
    key_plans.extend(crate::credentials::peek_zcode_coding_plan_keys());
    let references = crate::model_bridge::reference_keys_as_presets(
        crate::credentials::peek_opencode_api_keys(),
    );
    let plan = registration_plan(&key_plans, &references);
    let ledger_path = home
        .join(".marionette")
        .join("engine")
        .join("registered-providers.json");
    let ledger = load_registered_ledger(&ledger_path);
    let plan_names: Vec<&str> = plan.iter().map(|(name, _, _)| *name).collect();
    // 对账：账本里有、本次计划没有 → 引擎侧回收（只碰我们自己注册过的名字）。
    let mut kept_ledger: Vec<String> = ledger
        .iter()
        .filter(|name| plan_names.contains(&name.as_str()))
        .cloned()
        .collect();
    for name in reconcile_removals(&ledger, &plan_names) {
        match run_magpie_cli(exe, &["provider", "rm", name.as_str()]) {
            Ok(()) => {
                crate::debug_log::append(
                    "engine",
                    "info",
                    "",
                    "engine provider reclaimed",
                    Some(&name),
                );
            }
            Err(error) if error.contains("no provider") => {
                // 引擎侧本来就没有这个名字——回收已完成，别留在账本里
                // 每轮重试（曾以 ~1s 频率刷屏 dev.log）。
                crate::debug_log::append(
                    "engine",
                    "info",
                    "",
                    "engine provider reclaim: already absent",
                    Some(&name),
                );
            }
            Err(error) => {
                // 其它失败留在账本里，下次注册时机重试。
                crate::debug_log::append(
                    "engine",
                    "warn",
                    "",
                    "engine provider reclaim failed",
                    Some(&format!("provider={name}: {error}")),
                );
                kept_ledger.push(name);
            }
        }
    }
    if plan.is_empty() && kept_ledger.is_empty() && ledger.is_empty() {
        return;
    }
    for (provider_name, key, extra) in plan {
        // key 绝不进日志/事件——命令行参数只存在于这个短命子进程里。
        let updated = run_magpie_cli(exe, &["provider", "key", provider_name, key.as_str()]);
        let result = match updated {
            Ok(()) => Ok(()),
            Err(_) => {
                let mut args: Vec<&str> = vec!["provider", "add", provider_name, key.as_str()];
                if !extra.is_empty() {
                    args.push(extra);
                }
                run_magpie_cli(exe, &args)
            }
        };
        match result {
            Ok(()) => {
                crate::debug_log::append(
                    "engine",
                    "info",
                    "",
                    "engine provider registered",
                    Some(provider_name),
                );
                kept_ledger.push(provider_name.to_string());
            }
            Err(error) => crate::debug_log::append(
                "engine",
                "warn",
                "",
                "engine provider register failed",
                Some(&format!("provider={provider_name}: {error}")),
            ),
        }
    }
    save_registered_ledger(&ledger_path, &kept_ledger);
}

/// 注册链的后台执行器。enable 可被并发触发（多个会话同时 spawn、唤醒 +
/// 手动补注册撞车），in-flight 标记去重——正在跑的那一轮刚读过凭据，晚几
/// 百毫秒的增量下轮补得上，不值得为它再排一整轮 CLI。
static PROVIDER_REGISTRATION_IN_FLIGHT: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn spawn_provider_registration(exe: PathBuf) {
    if PROVIDER_REGISTRATION_IN_FLIGHT.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("engine-provider-registration".to_string())
        .spawn(move || {
            register_key_providers(&exe);
            PROVIDER_REGISTRATION_IN_FLIGHT.store(false, std::sync::atomic::Ordering::Release);
        })
        .is_ok();
    if !spawned {
        PROVIDER_REGISTRATION_IN_FLIGHT.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// magpie 的 provider id 只收小写字母、数字和横线——发现来源带着主机名形态的
/// id（`deepseek.com`、`opencode.ai`、`open.bigmodel.cn`），CLI 直接拒收
/// （"provider id must be lowercase letters, digits and dashes"），于是
/// `provider set`（不存在）和 `provider add`（id 非法）两头失败，面板永远
/// 报"来源注册失败，可刷新重试"。slug 化只动引擎侧 id；`name=` 保留可读标题。
/// 合法 id 过 slug 是恒等变换，账本无缝延续。
fn provider_id_slug(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    let mut pending_dash = false;
    for ch in id.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_lowercase() || lower.is_ascii_digit() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(lower);
        } else if !out.is_empty() {
            pending_dash = true;
        }
    }
    out
}

/// 厂商 live 清单驱动的来源刷新（`provider refresh` + `models all` 解钉）。
/// 曾经把发现到的模型清单**钉死**进注册（models=），中央中转（opencode.ai
/// 的免费池、openrouter 的 :free）上新模型永远进不来，grok 里只剩老快照。
/// 现在注册不带 models=（新增时 add 自动抓 live 列表），已钉住的来源用
/// refresh→all 迁移到全量 live 语义。顺序不能反：`models all` 暴露的是
/// **最近一次抓取**的清单。refresh 失败（中转 /models 不可用）保持旧列表
/// 不动。手动面板刷新 force=true；引擎拉起等自动链路每来源 6h 一次、
/// 进程重启后首轮也会刷一次。失败（含 CLI 超时）退避 10 分钟——曾经的
/// 语义是失败与成功同盖 6h 戳，但计时表在进程内存里，重启即清零，每轮
/// 首刷都对死端点全量重试，是 0.5.4 启动卡顿的共犯。
const SOURCE_LIVE_REFRESH_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);
const SOURCE_LIVE_RETRY_BACKOFF: std::time::Duration = std::time::Duration::from_secs(10 * 60);

fn maybe_refresh_source_live(exe: &Path, id: &str, force: bool, changed: &mut bool) {
    static NEXT_DUE: OnceLock<Mutex<std::collections::HashMap<String, Instant>>> = OnceLock::new();
    {
        let Ok(due_map) = NEXT_DUE
            .get_or_init(|| Mutex::new(std::collections::HashMap::new()))
            .lock()
        else {
            return;
        };
        if !force && due_map.get(id).is_some_and(|t| *t > Instant::now()) {
            return;
        }
    }
    let ok = run_magpie_cli(exe, &["provider", "refresh", id]).is_ok()
        && run_magpie_cli(exe, &["provider", "models", id, "all"]).is_ok();
    if ok {
        *changed = true;
    } else {
        // 此前失败完全无痕——「已注册但目录为空」的静默态没法归因
        // （2026-11-13 全量审计批）。10 分钟退避照旧。
        crate::debug_log::append(
            "engine",
            "warn",
            "",
            "source live refresh failed; provider stays on its last model list",
            Some(id),
        );
    }
    if let Ok(mut due_map) = NEXT_DUE
        .get_or_init(|| Mutex::new(std::collections::HashMap::new()))
        .lock()
    {
        due_map.insert(
            id.to_string(),
            Instant::now()
                + if ok {
                    SOURCE_LIVE_REFRESH_EVERY
                } else {
                    SOURCE_LIVE_RETRY_BACKOFF
                },
        );
    }
}

/// 发现来源注册时端点写在哪个键下：Anthropic / Responses 各有字段，其余（Chat
/// Completions 兼容）走 `url`。
fn endpoint_key(source: &crate::model_sources::Source) -> &'static str {
    match source.view.protocol.as_str() {
        "anthropic" => "anthropic",
        "responses" => "responses",
        _ => "url",
    }
}

/// 注册对里的模型清单：**只有**手动自定义来源填了模型 ID 才带 `models=`（钉死
/// 清单——厂商抓不到目录时引擎按清单合成行，没有 `/models` 的中转靠它才能用）。
/// 其余一律不带 = live 目录（2026-10-30 定案：中转上新模型自动进目录）。
/// 「是不是手动来源」由 `model_sources::Source::manual_entry_id` 判（按 origin，
/// **不是**按 `custom-` 前缀——发现来源的 id 是 `source-<摘要>`）。
///
/// 2026-11-26 修：live 化时把所有来源的 `models=` 都拿掉了，于是「手填模型 ID」
/// 在引擎里成了空话——目录抓不到的自定义来源一个模型都不出，用户只能去手改
/// credentials.json。空清单绝不发 `models=`（引擎把空清单读成「一个都不暴露」）。
fn pinned_models_pair(is_manual: bool, model_ids: &[String]) -> Option<String> {
    if !is_manual {
        return None;
    }
    let ids: Vec<&str> = model_ids
        .iter()
        .map(String::as_str)
        .map(str::trim)
        // 逗号是注册对的分隔符；保存时已拒绝，这里是旧数据的兜底。
        .filter(|id| !id.is_empty() && !id.contains(','))
        .collect();
    if ids.is_empty() {
        return None;
    }
    Some(format!("models={}", ids.join(",")))
}

/// Generic provider definitions discovered in CLI files. A separate ownership
/// ledger keeps these routes apart from preset registrations and user routes.
/// Fingerprints stay in memory only; secrets never enter the ledger or logs.
fn sync_sources_at(exe: &Path, force_refresh: bool) -> Vec<String> {
    use sha2::{Digest, Sha256};
    static SYNC: OnceLock<Mutex<std::collections::HashMap<String, Vec<u8>>>> = OnceLock::new();
    // 强制路径（手动面板刷新 / 注册链）才排队等锁；菜单打开这类被动路径遇到
    // 同步进行中就直接让位——按当前路由答，新的靠 catalog drift 事件跟上。
    // 曾经菜单也要排在后台注册链后面等同一把锁（0.5.4 启动卡顿的另一半）。
    let guard = SYNC.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    let fingerprints = if force_refresh {
        guard.lock().ok()
    } else {
        guard.try_lock().ok()
    };
    let Some(mut fingerprints) = fingerprints else {
        if force_refresh {
            return vec![crate::ts!("模型来源同步正忙", "Model source sync is busy")];
        }
        return vec![];
    };
    let Ok(dir) = engine_dir() else { return vec![] };
    let path = dir.join("discovered-providers.json");
    let ledger = load_registered_ledger(&path);
    let discovery = crate::model_sources::discover();
    let mut warnings = vec![];
    let mut kept = vec![];
    let mut changed = false;
    for source in &discovery.sources {
        if source.view.issue.is_some() {
            continue;
        }
        let id = provider_id_slug(&source.view.id);
        let manual = source.manual_entry_id().is_some();
        let model_ids: Vec<String> = source.view.models.iter().map(|m| m.id.clone()).collect();
        let pinned = pinned_models_pair(manual, &model_ids).is_some();
        // 不带 models=：暴露厂商的 live 模型清单（新免费模型自动进目录）。
        // 抓不到列表的中转由旧注册的 picks 兜底，refresh 失败时原样保留。
        // **例外**：手动添加的自定义来源填了模型 ID（见 pinned_models_pair）。
        let endpoint_key = endpoint_key(source);
        let mut pairs = vec![
            format!("{endpoint_key}={}", source.view.endpoint),
            format!("key={}", source.key),
            format!("name={}", source.view.label),
        ];
        for (k, v) in &source.headers {
            pairs.push(format!("header.{k}={v}"));
        }
        pairs.extend(pinned_models_pair(manual, &model_ids));
        // 手动自定义来源始终带 imageSide（0 = 清掉）：用户从 1024 改回关闭时
        // 指纹必须变化，才会让引擎里残留的旧值被 `provider set` 清掉。
        if manual {
            pairs.push(format!("imageSide={}", source.view.image_side.unwrap_or(0)));
        }
        let fingerprint = Sha256::digest(pairs.join("\n")).to_vec();
        if fingerprints.get(&id) == Some(&fingerprint) && ledger.contains(&id) {
            // 钉死清单不走 live 刷新：refresh→models all 会把清单解钉。
            if !pinned {
                maybe_refresh_source_live(exe, &id, force_refresh, &mut changed);
            }
            kept.push(id.clone());
            continue;
        }
        let mut args = vec!["provider", "set", id.as_str()];
        args.extend(pairs.iter().map(String::as_str));
        let result = run_magpie_cli(exe, &args).or_else(|_| {
            let id_pair = format!("id={id}");
            let mut args = vec!["provider", "add", id.as_str(), id_pair.as_str()];
            args.extend(pairs.iter().map(String::as_str));
            run_magpie_cli(exe, &args)
        });
        match result {
            Ok(()) => {
                fingerprints.insert(id.clone(), fingerprint);
                kept.push(id.clone());
                changed = true;
                // 钉死的不解钉；从「填了 ID」改回留空（live）时指纹必变、必到这里，
                // 由 refresh→all 把引擎里残留的旧清单解掉。已在账本里的老来源在被动
                // 扫描下继续遵守 10 分钟退避，不再每次启动/重扫都串行重撞离线端口。
                if !pinned {
                    let should_force = force_refresh || !ledger.contains(&id);
                    maybe_refresh_source_live(exe, &id, should_force, &mut changed);
                }
            }
            // 过旧的种子二进制还没有精简 provider 命令。新种子已经自带，
            // 不必去下上游完整 magpie。
            Err(error) if error.contains("engine seed") => {
                warnings.push(crate::ts!("当前内嵌引擎过旧，还不能登记自定义来源。重新安装本应用出厂引擎即可，不必下载上游完整版", "This embedded engine is too old to register custom sources. Reinstall the factory engine shipped with this app; a full upstream magpie download is not required"));
                if ledger.contains(&id) {
                    kept.push(id.clone());
                }
            }
            Err(_) => {
                warnings.push(crate::ts!(
                    "{label} 来源注册失败，可刷新重试",
                    "{label} source registration failed; refresh to retry",
                    label = source.view.label
                ));
                if ledger.contains(&id) {
                    kept.push(id.clone());
                }
            }
        }
    }
    // On unreadable source files retain old routes for retry; do not interpret
    // a parse failure as the user deliberately removing their provider.
    for id in &ledger {
        if kept.contains(id) {
            continue;
        }
        if !discovery.warnings.is_empty() || run_magpie_cli(exe, &["provider", "rm", id]).is_err() {
            kept.push(id.clone());
        } else {
            fingerprints.remove(id);
            changed = true;
        }
    }
    kept.sort();
    kept.dedup();
    save_registered_ledger(&path, &kept);
    if changed {
        if let Some(cache) = CATALOG.get() {
            if let Ok(mut guard) = cache.lock() {
                *guard = None;
            }
        }
    }
    warnings
}

/// `force_refresh`：true = 手动面板刷新（排队等锁、强制 live 重抓）；
/// false = 菜单打开等被动路径（不排队、按 6h/退避节奏走）。
pub fn sync_discovered_sources(force_refresh: bool) -> Vec<String> {
    if !matches!(status(), EngineStatus::Running { .. }) {
        return vec![];
    }
    let Ok(dir) = engine_dir() else { return vec![] };
    let exe = exe_path(&dir);
    // Reused user installations are not owned by Marionette.
    if matches!(status(), EngineStatus::Running { reused: true, .. }) {
        return vec![crate::ts!("当前复用外部引擎；发现的 CLI 来源需由 Marionette 自带引擎接入", "An external engine is in use; discovered CLI sources require the Marionette-bundled engine")];
    }
    sync_sources_at(&exe, force_refresh)
}

/// 本机已登录的订阅族（`claude` / `codex` / `grok` / `gemini`），给模型共享面板
/// 「订阅共享」四行的已登录 / 未登录用（2026-11-26 修：以前拿发现链的账号去重
/// 清单当信号，那份清单只产出 ChatGPT 一家，另外三行永远写「未检测到本机登录」）。
/// Rust SKU 直接问各账号模块——与合成来源、额度行是同一份只读判断；每次现读
/// 文件，不缓存、不联网、不写凭据。
#[cfg(engine_rust_active)]
pub fn signed_in_families() -> Vec<String> {
    crate::engine_gateway::signed_in_families()
        .iter()
        .map(|family| family.to_string())
        .collect()
}

/// Display-only identities for the four subscription families. Reads the same
/// local login files as routing/quota discovery; no network, token exposure or
/// credential writes are involved.
#[cfg(engine_rust_active)]
pub fn subscription_family_accounts() -> serde_json::Value {
    serde_json::json!({
        "claude": crate::engine_gateway::claude_account::subscription_accounts(),
        "codex": crate::engine_gateway::codex_account::subscription_accounts(),
        "grok": crate::engine_gateway::grok_account::subscription_accounts(),
        "gemini": crate::engine_gateway::antigravity_account::subscription_accounts(),
    })
}

/// 引擎数据目录里的 providers.json（读不到 = None）。
#[cfg(engine_rust_active)]
fn engine_data_providers() -> Option<Vec<crate::engine_gateway::store::Provider>> {
    let dir = engine_dir().ok()?;
    let bytes = std::fs::read(dir.join("data").join("providers.json")).ok()?;
    serde_json::from_slice::<crate::engine_gateway::store::ProvidersFile>(&bytes)
        .ok()
        .map(|file| file.providers)
}

/// 同一个账号被登记成多个引擎 provider 时（预设 key + 从各 CLI 配置发现的同主机同
/// key 副本、或反复发现留下的多份 `source-*`），给重复项一个别名指回代表项——
/// 模型设置左列只显示一个来源（2026-11-27 用户实锤：deepseek / DeepSeek 两行、
/// opencode.ai 三行、zhipu / open.bigmodel.cn 两行，额度还各显示一遍）。
///
/// **只做展示合并**：providers.json 一个都不删，已有会话里 `source-…/model` 的
/// 绑定照旧由引擎解析。账号身份与额度合并同口径：**同一把钥匙 + 同一厂商主机**
/// （路径写法不计，`endpoint_host`）。代表项取「不是发现来源的（无 `source-` 前缀）
/// → 这一来源的模型多的 → id 字典序小的」，结果稳定可复现。
#[cfg(engine_rust_active)]
pub fn provider_account_aliases(
    sources: &[crate::model_sources::Source],
) -> std::collections::BTreeMap<String, String> {
    match engine_data_providers() {
        Some(providers) => provider_account_aliases_for(&providers, sources),
        None => std::collections::BTreeMap::new(),
    }
}

/// [`provider_account_aliases`] 对一份现成 provider 表（真机 oracle / 测试直接调）。
#[cfg(engine_rust_active)]
pub fn provider_account_aliases_for(
    providers: &[crate::engine_gateway::store::Provider],
    sources: &[crate::model_sources::Source],
) -> std::collections::BTreeMap<String, String> {
    let mut out = std::collections::BTreeMap::new();
    let providers = providers.to_vec();
    let hosts = |p: &crate::engine_gateway::store::Provider| -> Vec<String> {
        [&p.chat, &p.responses, &p.anthropic]
            .iter()
            .filter(|url| !url.trim().is_empty())
            .filter_map(|url| crate::model_sources::endpoint_host(url))
            .collect()
    };
    let model_count = |id: &str| {
        sources
            .iter()
            .find(|s| s.view.id == id)
            .map(|s| s.view.models.len())
            .unwrap_or(0)
    };
    let rank = |p: &crate::engine_gateway::store::Provider| {
        (
            p.id.starts_with("source-") as u8,
            usize::MAX - model_count(&p.id),
            p.id.clone(),
        )
    };
    let mut order: Vec<&crate::engine_gateway::store::Provider> = providers
        .iter()
        .filter(|p| !p.key.trim().is_empty())
        .collect();
    order.sort_by_key(|p| rank(p));
    let mut assigned: std::collections::HashSet<String> = std::collections::HashSet::new();
    for p in &order {
        if assigned.contains(&p.id) {
            continue;
        }
        let ph = hosts(p);
        if ph.is_empty() {
            continue;
        }
        let mut dup: Vec<String> = Vec::new();
        for q in &order {
            if q.id == p.id || assigned.contains(&q.id) || q.key != p.key {
                continue;
            }
            let qh = hosts(q);
            if qh.iter().any(|h| ph.contains(h)) {
                dup.push(q.id.clone());
            }
        }
        assigned.insert(p.id.clone());
        for id in dup {
            assigned.insert(id.clone());
            out.insert(format!("engine:{id}"), format!("engine:{}", p.id));
        }
    }
    out
}

/// magpie 回退 SKU：引擎数据不在本进程里，没有可核对的 provider 表。
#[cfg(not(engine_rust_active))]
pub fn provider_account_aliases(
    _sources: &[crate::model_sources::Source],
) -> std::collections::BTreeMap<String, String> {
    std::collections::BTreeMap::new()
}

/// 订阅族的模型清单（模型设置里点开订阅行看的只读 peek）：**无视共享开关**问各
/// 账号模块这一族里有什么模型——共享关着时目录里没有这一族，用户仍要有地方看到
/// 「里面有什么」。不注入、不进菜单；共享闸仍管住对话与菜单。引擎没起也能用
/// （各模块自带缓存/退避，四个族并发问）。magpie 回退 SKU 没有这些账号模块。
#[cfg(engine_rust_active)]
pub fn subscription_family_models() -> serde_json::Value {
    // 用户自建的 claude/codex/grok/antigravity 来源让位（与目录行同一份判断）。
    let providers = engine_providers();
    let (claude, codex, grok, gemini) = std::thread::scope(|scope| {
        let claude = scope.spawn(|| {
            crate::engine_gateway::claude_account::listed_rows_for_inspection(&providers)
        });
        let codex = scope
            .spawn(|| crate::engine_gateway::codex_account::listed_rows_for_inspection(&providers));
        let grok = scope
            .spawn(|| crate::engine_gateway::grok_account::listed_rows_for_inspection(&providers));
        let gemini = scope.spawn(|| {
            crate::engine_gateway::antigravity_account::listed_rows_for_inspection(&providers)
        });
        (
            claude.join().unwrap_or_default(),
            codex.join().unwrap_or_default(),
            grok.join().unwrap_or_default(),
            gemini.join().unwrap_or_default(),
        )
    });
    serde_json::json!({
        "families": {
            "claude": family_rows(claude, "claude"),
            "codex": family_rows(codex, "codex"),
            "grok": family_rows(grok, "grok"),
            "gemini": family_rows(gemini, "antigravity"),
        },
        "note": serde_json::Value::Null,
    })
}

/// 引擎数据目录里的 providers.json（用户自建来源让位判断用；读不到 = 空表）。
#[cfg(engine_rust_active)]
fn engine_providers() -> Vec<crate::engine_gateway::store::Provider> {
    let Ok(dir) = engine_dir() else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(dir.join("data").join("providers.json")) else {
        return Vec::new();
    };
    serde_json::from_slice::<crate::engine_gateway::store::ProvidersFile>(&bytes)
        .map(|file| file.providers)
        .unwrap_or_default()
}

/// 目录行 → 模型设置的订阅清单（前端字段 camelCase）。
#[cfg(engine_rust_active)]
fn family_rows(
    rows: Vec<crate::engine_gateway::catalog::VendorRow>,
    prefix: &str,
) -> serde_json::Value {
    let list: Vec<serde_json::Value> = rows
        .iter()
        .map(|row| {
            let levels: Vec<String> = row
                .raw
                .get("reasoning_levels")
                .and_then(|v| v.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|item| item.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let name = row
                .raw
                .get("display_name")
                .and_then(|v| v.as_str())
                .filter(|name| !name.is_empty())
                .unwrap_or(&row.id);
            serde_json::json!({
                "id": format!("{prefix}/{}", row.id),
                "displayName": name,
                "contextWindow": row.context_window,
                "maxOutput": row.max_output,
                "images": row.images,
                "levels": levels,
            })
        })
        .collect();
    serde_json::Value::Array(list)
}

/// magpie 回退 SKU：账号模块不在本进程里，模型设置里只给一句说明。
#[cfg(not(engine_rust_active))]
pub fn subscription_family_models() -> serde_json::Value {
    serde_json::json!({
        "families": {},
        "note": crate::ts!(
            "当前是 magpie 回退引擎，订阅详情暂不可用；开启共享后在模型目录里查看模型",
            "The magpie fallback engine has no subscription detail; enable sharing and look in the catalog"
        ),
    })
}

/// magpie 回退 SKU：没有进程内账号模块可问，只认得凭据文件里的 ChatGPT 登录
/// （发现链已有的那份判断）；其余三族照旧显示未登录。这个 SKU 只剩一个发布周期。
#[cfg(not(engine_rust_active))]
pub fn signed_in_families() -> Vec<String> {
    if crate::model_sources::codex_signed_in() {
        vec!["codex".to_string()]
    } else {
        Vec::new()
    }
}

#[cfg(not(engine_rust_active))]
pub fn subscription_family_accounts() -> serde_json::Value {
    serde_json::json!({})
}

/// Exact account aliases for menu presentation. Compare resolved credentials
/// in memory, rather than merging unrelated accounts by model name.
pub fn model_source_aliases(
    sources: &[crate::model_sources::Source],
) -> std::collections::BTreeMap<String, String> {
    let mut candidates: Vec<(String, String, String)> = vec![];
    if let Ok(store) = crate::credentials::load_store() {
        for e in store.entries {
            let Some(preset) = e.preset else { continue };
            if magpie_provider_for_preset(&preset).is_some() {
                if let Some(key) = crate::credentials::peek_secret(&e.id) {
                    candidates.push((e.id, preset, key));
                }
            }
        }
    }
    for (provider, key) in crate::credentials::peek_opencode_api_keys() {
        if let Some(preset) = crate::model_bridge::preset_for_opencode_provider(&provider) {
            candidates.push((format!("opencode/{provider}"), preset.id.into(), key));
        }
    }
    let mut chosen: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut aliases = std::collections::BTreeMap::new();
    for (entry, preset, key) in candidates {
        let Some((provider, _)) = magpie_provider_for_preset(&preset) else {
            continue;
        };
        let selected = chosen.entry(provider.into()).or_insert_with(|| key.clone());
        if *selected != key {
            continue;
        }
        let canonical = format!("engine:{provider}");
        aliases.insert(format!("entry:{entry}"), canonical.clone());
        let Some(preset) = crate::model_bridge::find_preset(&preset) else {
            continue;
        };
        for source in sources {
            // Same account = same key on the same vendor host, however each
            // config spells the path (Grok writes `/inference/go/openai/v1`
            // where the preset publishes `/inference/go/v1`).
            let same_host = crate::model_sources::same_vendor_host(
                &source.view.endpoint,
                preset.chat_base,
                preset.anthropic_base,
            );
            if source.key == key && same_host {
                aliases.insert(format!("engine:{}", source.view.id), canonical.clone());
            }
        }
    }
    aliases
}

/// 凭据侧有变化（新增/删除 key-plan、opencode auth.json 更新）后的补注册。
/// 引擎的 enable 流水线只在拉起时注册一次；这个入口让已 Running 的自拉实例
/// 即时补上。复用实例（用户自装 magpie）照旧跳过——不碰别人的引擎状态。
pub fn reregister_key_providers() {
    if !matches!(status(), EngineStatus::Running { reused: false, .. }) {
        return;
    }
    note_engine_needed();
    let Ok(dir) = engine_dir() else { return };
    let exe = exe_path(&dir);
    if !exe.is_file() {
        return;
    }
    spawn_provider_registration(exe);
}

// ─── 订阅配额（`magpie quota --json` → 用量面板；30s 缓存）─────────────────

/// 一条订阅配额（序列化给前端；字段全部宽松——magpie 输出里缺什么都容忍）。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineQuotaWindow {
    pub name: String,
    pub used: Option<f64>,
    pub remaining: Option<f64>,
    pub resets_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineQuotaEntry {
    pub provider: String,
    pub name: String,
    pub user: Option<String>,
    pub plan: Option<String>,
    pub windows: Vec<EngineQuotaWindow>,
    /// key 余额（DeepSeek 等没有窗口、只有一笔钱）。
    pub balance: Option<String>,
    /// 与本行同一把钥匙、已并进来的其它来源 id。
    pub aliases: Vec<String>,
}

fn quota_items(value: &serde_json::Value) -> Option<&Vec<serde_json::Value>> {
    value
        .as_array()
        .or_else(|| value.get("data").and_then(serde_json::Value::as_array))
}

fn json_f64(value: &serde_json::Value, key: &str) -> Option<f64> {
    let n = value.get(key)?;
    n.as_f64()
        .or_else(|| n.as_i64().map(|i| i as f64))
        .or_else(|| n.as_u64().map(|i| i as f64))
}

/// 解析 `magpie quota --json` 或 `GET /v1/magpie/quotas` 的输出
/// （CLI 是裸数组，网关是 `{object:"list",data:[…]}`；坏形状 → 空表，绝不 panic）。
#[cfg(test)]
fn parse_quota_json(text: &str) -> Vec<EngineQuotaEntry> {
    decode_quota_json(text).unwrap_or_default()
}

fn decode_quota_json(text: &str) -> Option<Vec<EngineQuotaEntry>> {
    let value = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let items = quota_items(&value)?;
    let string = |v: &serde_json::Value, key: &str| {
        v.get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
    };
    let mut out = Vec::new();
    for item in items {
        let Some(provider) = string(item, "provider") else {
            continue;
        };
        let windows = item
            .get("windows")
            .and_then(serde_json::Value::as_array)
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| {
                        let name = string(row, "name")?;
                        Some(EngineQuotaWindow {
                            name,
                            used: json_f64(row, "used"),
                            remaining: json_f64(row, "remaining"),
                            resets_at: string(row, "resetsAt"),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(EngineQuotaEntry {
            provider,
            name: string(item, "name").unwrap_or_default(),
            user: string(item, "user"),
            plan: string(item, "plan"),
            windows,
            balance: string(item, "balance"),
            aliases: item
                .get("aliases")
                .and_then(serde_json::Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|id| id.as_str().map(str::to_string))
                .collect(),
        });
    }
    // A valid empty list clears removed accounts. A malformed reply must not.
    (items.is_empty() || !out.is_empty()).then_some(out)
}

mod quota_snapshot;
pub use quota_snapshot::EngineQuotaResponse;
use quota_snapshot::{QuotaHistory, QuotaIssue};

static QUOTA_CACHE: OnceLock<Mutex<QuotaHistory>> = OnceLock::new();

fn quota_cache() -> &'static Mutex<QuotaHistory> {
    QUOTA_CACHE.get_or_init(|| Mutex::new(QuotaHistory::default()))
}

pub(crate) fn cached_delegation_quota() -> Option<(u64, Vec<EngineQuotaEntry>)> {
    quota_cache().lock().ok()?.for_delegation()
}

fn fetch_quota_http(port: u16, force: bool) -> Result<String, (QuotaIssue, String)> {
    #[cfg(test)]
    if test_cli_capture_hook().is_some() {
        return Err((QuotaIssue::Failed, "test seam uses CLI".into()));
    }
    let agent = loopback_agent().map_err(|error| (QuotaIssue::Failed, error))?;
    let url = if force {
        format!("http://127.0.0.1:{port}/v1/magpie/quotas")
    } else {
        format!("http://127.0.0.1:{port}/v1/magpie/quotas?kept=1")
    };
    let timeout = if force {
        QUOTA_LIVE_TIMEOUT
    } else {
        LOOP_HTTP_TIMEOUT
    };
    let response = agent
        .get(&url)
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {}", gateway_token()))
        .timeout(timeout)
        .call()
        .map_err(|e| {
            let issue = if matches!(e, ureq::Error::Status(429, _)) {
                QuotaIssue::RateLimited
            } else {
                QuotaIssue::Failed
            };
            (issue, format!("GET quotas: {e}"))
        })?;
    if response.status() != 200 {
        let issue = if response.status() == 429 { QuotaIssue::RateLimited } else { QuotaIssue::Failed };
        return Err((issue, format!("GET quotas HTTP {}", response.status())));
    }
    response
        .into_string()
        .map_err(|e| (QuotaIssue::Failed, format!("read quotas: {e}")))
}

fn fetch_quota_cli() -> Result<String, String> {
    let dir = engine_dir()?;
    let exe = exe_path(&dir);
    if !exe.is_file() {
        return Err(crate::ts!(
            "magpie.exe 不在引擎目录",
            "magpie.exe is not in the engine directory"
        ));
    }
    run_magpie_cli_capture(&exe, &["quota", "--json"])
}

/// 拉订阅配额。自拉 / 复用实例都走正在跑的网关
/// `GET /v1/magpie/quotas`（`force` 时现场问供应商，否则 `?kept=1` 读缓存）。
/// HTTP 失败才退回 `magpie quota --json`。点刷新传 `force=true` 跳过 30s 缓存。
/// 只有可解析的成功响应才更新时间。取数期间不占缓存锁。
pub fn quota(force: bool) -> EngineQuotaResponse {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    if !force {
        if let Some(cached) = quota_cache().lock().ok().and_then(|cache| cache.recent()) {
            return cached;
        }
    }
    let order = NEXT.fetch_add(1, Ordering::Relaxed);
    let result = load_quota(force);
    let mut cache = quota_cache().lock().unwrap_or_else(|err| err.into_inner());
    cache.finish(order, result, chrono::Utc::now().timestamp_millis())
}

fn load_quota(force: bool) -> Result<Vec<EngineQuotaEntry>, QuotaIssue> {
    let EngineStatus::Running { port, .. } = status() else {
        // 懒启动休眠中（网关没跑）：Rust 内置引擎直接进程内拉取所有已登录
        // 订阅与供应商额度，无需唤醒 HTTP 网关（2026-12-15）。magpie 回退
        // SKU 没有 engine_gateway（quota_entries_direct）→ 旧行为空表。
        #[cfg(not(engine_rust_active))]
        return Err(QuotaIssue::Offline);
        #[cfg(engine_rust_active)]
        {
            if preferred_engine() != EngineChoice::Rust {
                return Err(QuotaIssue::Offline);
            }
            let rows = crate::engine_gateway::quotas::quota_entries_direct(force);
            let text = serde_json::json!({ "object": "list", "data": rows }).to_string();
            let entries = decode_quota_json(&text).ok_or(QuotaIssue::Failed)?;
            if entries.is_empty() {
                return Err(QuotaIssue::Offline);
            }
            crate::debug_log::append(
                "engine",
                "info",
                "",
                &format!("engine quota direct n={}", entries.len()),
                Some(
                    &entries
                        .iter()
                        .map(|e| e.provider.as_str())
                        .collect::<Vec<_>>()
                        .join(","),
                ),
            );
            return Ok(entries);
        }
    };
    let (source, text) = match fetch_quota_http(port, force) {
        Ok(text) => ("http", text),
        Err((issue, http_err)) => match fetch_quota_cli() {
            Ok(text) => ("cli", text),
            Err(cli_err) => {
                crate::debug_log::append(
                    "engine",
                    "warn",
                    "",
                    "engine quota fetch failed",
                    Some(&format!("http={http_err}; cli={cli_err}")),
                );
                return Err(issue);
            }
        },
    };
    let entries = decode_quota_json(&text).ok_or(QuotaIssue::Failed)?;
    crate::debug_log::append(
        "engine",
        "info",
        "",
        &format!("engine quota {source} n={}", entries.len()),
        Some(
            &entries
                .iter()
                .map(|e| e.provider.as_str())
                .collect::<Vec<_>>()
                .join(","),
        ),
    );
    Ok(entries)
}

// ─── 空闲回收（长时间无需求且无引擎绑定 → 停 serve；任何跨用入口自动唤醒）──
//
// 与「常开不可见」的折中：回收条件极保守 —— ①没有任何会话绑着引擎模型，
// ②30 分钟没人查目录 / 同步别名 / 解析注入 / 动过凭据。唤醒是全自动的：
// 模型菜单打开（已安装才唤醒，绝不惊喜下载）、绑定、网关按钮、下次启动。

// ─── 引擎形态偏好（运行时逃生口，2026-11-19）────────────────────────────────
//
// 默认内置 Rust 引擎（编在 exe 里）。用户可以在模型共享面板把引擎切到
// magpie 子进程形态（像以前一样从 GitHub 下载安装、更新），也可以随时切回。
// 偏好是一行纯文本 `rust` / `magpie`，存 `<global>/engine-preference.json`，
// 读失败一律按 rust 处理（fail-open）。magpie SKU 构建（MARIONETTE_ENGINE=
// magpie）不受影响——它没有内置网关可选，行为与从前完全一致。

/// 用户选的引擎形态。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum EngineChoice {
    Rust,
    Magpie,
}

impl EngineChoice {
    pub fn as_str(self) -> &'static str {
        match self {
            EngineChoice::Rust => "rust",
            EngineChoice::Magpie => "magpie",
        }
    }
}

fn preference_file() -> Option<std::path::PathBuf> {
    #[cfg(test)]
    if let Some(path) = test_pref_path_hook() {
        return Some(path);
    }
    crate::app_paths::global_dir()
        .ok()
        .map(|dir| dir.join("engine-preference.json"))
}

/// 测试缝：偏好文件路径 override（并行测试共享进程 env，直接改
/// USERPROFILE 会与 context_inventory 等测试互踩）。
#[cfg(test)]
fn test_pref_path_hook() -> Option<std::path::PathBuf> {
    PREF_TEST_PATH
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or(None)
}

#[cfg(test)]
static PREF_TEST_PATH: std::sync::Mutex<Option<std::path::PathBuf>> = std::sync::Mutex::new(None);

/// 当前偏好（默认 / 读失败 → Rust）。
pub fn preferred_engine() -> EngineChoice {
    let Some(path) = preference_file() else {
        return EngineChoice::Rust;
    };
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().eq_ignore_ascii_case("magpie") => EngineChoice::Magpie,
        _ => EngineChoice::Rust,
    }
}

/// 写偏好（同目录临时文件 + rename，storage 原子写同款形状）。
pub fn set_preferred_engine(choice: EngineChoice) -> Result<(), String> {
    let path = preference_file().ok_or_else(|| "global dir unavailable".to_string())?;
    let tmp = path.with_extension("json.marionette-tmp");
    std::fs::write(&tmp, choice.as_str()).map_err(|e| format!("write preference: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename preference: {e}"))
}

#[cfg_attr(not(engine_rust_active), allow(dead_code))]
fn pref_magpie() -> bool {
    preferred_engine() == EngineChoice::Magpie
}

/// serve / 唤醒路径用：偏好 magpie **且**本机真装着 magpie 才走子进程形态
/// （没装时保持内置网关——否则引擎直接 Absent，聊天断流）。
#[cfg(engine_rust_active)]
fn serve_magpie_runtime() -> bool {
    pref_magpie()
        && engine_dir()
            .map(|dir| is_installed_at(&dir))
            .unwrap_or(false)
}

/// magpie SKU 构建不咨询此函数（自己的 cfg 分支恒走子进程形态）。
#[cfg(not(engine_rust_active))]
#[allow(dead_code)]
fn serve_magpie_runtime() -> bool {
    false
}

/// magpie 安装态（面板展示 + 判定「切过去是否立即可用」）。None = 未安装。
pub fn magpie_install_version() -> Option<String> {
    let dir = engine_dir().ok()?;
    if !is_installed_at(&dir) {
        return None;
    }
    load_manifest_at(&dir).map(|manifest| manifest.version)
}

/// embedded_version 的存在性垫片：rust SKU 构建没有内嵌种子（embedded consts
/// 按 `embedded-engine && !engine_rust_active` 编译），共享的 magpie 检查更新
/// 流程在 rust 构建里取 None。
#[cfg(all(feature = "embedded-engine", not(engine_rust_active)))]
fn embedded_version_opt() -> Option<String> {
    embedded_version().map(|v| v.to_string())
}

#[cfg(not(all(feature = "embedded-engine", not(engine_rust_active))))]
fn embedded_version_opt() -> Option<String> {
    None
}

/// 空闲多久后回收自拉 serve（无绑定 + 无需求）。
const IDLE_RECLAIM_AFTER: Duration = Duration::from_secs(30 * 60);
/// 回收巡检间隔。
const IDLE_CHECK_EVERY: Duration = Duration::from_secs(60);

/// 「有人需要引擎」——目录查询 / 别名同步 / 注入解析 / 注册时机都会打点。
pub fn note_engine_needed() {
    lock_state().last_needed_at = Some(Instant::now());
}

/// 绑定着引擎模型的会话数（只读 model_bridge 的存储文件——直接解析避免
/// engine ↔ model_bridge 循环依赖；形状见 BindingFile）。
fn engine_binding_count_at(path: &Path) -> usize {
    let Ok(text) = std::fs::read_to_string(path) else {
        return 0;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return 0;
    };
    value
        .get("bindings")
        .and_then(serde_json::Value::as_object)
        .map(|bindings| {
            bindings
                .iter()
                .filter(|(id, selection)| {
                    crate::model_bridge::is_listed(id) && selection.get("entryId").and_then(serde_json::Value::as_str)
                        == Some(crate::engine::ENGINE_ENTRY_ID)
                })
                .count()
        })
        .unwrap_or(0)
}

/// pub(crate)（2026-11-06 懒启动）：commands 的 `bridge_list_models` 用同一
/// 信号决定「菜单打开要不要等引擎醒来」——绑定=在用引擎模型，纯浏览不拉。
/// 测试构建先问 seams（真实路径读用户 home，并行测试不可控）。
pub(crate) fn engine_binding_count() -> usize {
    #[cfg(test)]
    if let Some(count) = test_bindings_hook() {
        return count();
    }
    let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    else {
        return 0;
    };
    engine_binding_count_at(&home.join(".marionette").join("bridge-bindings.json"))
}

/// 引擎已安装但处于 Absent（典型：空闲回收后）→ 后台唤醒。幂等；未安装
/// 不动（绝不因菜单打开触发 100MB 下载）。
pub fn wake_if_installed() {
    #[cfg(test)]
    {
        // 测试构建：绝不在单测里真拉引擎（enable 会触碰真实 ~/.marionette）。
        return;
    }
    #[cfg(not(test))]
    {
        if !matches!(status(), EngineStatus::Absent) {
            return;
        }
        // engine-rust：引擎编在 exe 里，「已安装」恒成立——没有 manifest /
        // magpie.exe 可查（查也只会查到旧形态的残件，语义不对）。
        #[cfg(engine_rust_active)]
        {
            // 逃生口语义：偏好 rust（默认）恒可拉内置网关；偏好 magpie 且已
            // 安装 → 拉子进程形态；偏好 magpie 但还没下载 → 不拉（保持
            // Absent，面板引导下载或切回，绝不偷偷用另一个引擎顶包）。
            if !pref_magpie() || serve_magpie_runtime() {
                let _ = enable();
            }
        }
        #[cfg(not(engine_rust_active))]
        {
            let Ok(dir) = engine_dir() else { return };
            if !is_installed_at(&dir) {
                return;
            }
            let _ = enable();
        }
    }
}

/// 菜单级短暂唤醒：已安装才同步等待（未安装立即 false，绝不触发下载）。
pub fn ensure_bridge_ready_if_installed(timeout: Duration) -> bool {
    if bridge_ready() {
        return true;
    }
    #[cfg(test)]
    {
        let _ = timeout;
        return false;
    }
    #[cfg(not(test))]
    {
        // engine-rust：同 wake_if_installed——「已安装」恒成立（编在 exe 里）。
        #[cfg(engine_rust_active)]
        {
            // 逃生口语义同 wake_if_installed：偏好 magpie 未安装时不等内置。
            if !pref_magpie() || serve_magpie_runtime() {
                ensure_bridge_ready(timeout)
            } else {
                false
            }
        }
        #[cfg(not(engine_rust_active))]
        {
            let installed = engine_dir()
                .map(|dir| is_installed_at(&dir))
                .unwrap_or(false);
            installed && ensure_bridge_ready(timeout)
        }
    }
}

/// 手动停止（网关浮层的「停止网关」，2026-10-17）：只停**我们拉起的**
/// serve——复用实例不归 Marionette 管（warn 留痕、状态不动）。绑定不清：
/// 引擎再起（按钮/菜单/启动）时一切照旧；正在用跨用模型的会话会随引擎
/// 一起断流，这是用户显式停止的预期语义。
pub fn stop() {
    let mut state = lock_state();
    match state.status {
        EngineStatus::Running { reused: true, .. } => {
            drop(state);
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "engine stop skipped: reused user install",
                None,
            );
            return;
        }
        EngineStatus::Running { .. } => {}
        _ => return,
    }
    if let Some(child) = state.child.as_mut() {
        child.kill();
    }
    state.child = None;
    state.status = EngineStatus::Absent;
    drop(state);
    if let Some(cache) = CATALOG.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
    crate::debug_log::append("engine", "info", "", "engine stopped by user", None);
    emit_event("engine-state-changed", &EngineStatus::Absent);
}

/// 引擎更新检查结果（浮层「检查更新」）。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineUpdateInfo {
    pub current_version: Option<String>,
    pub embedded_version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    /// 有内嵌种子，且与本机当前版本不同（或尚未安装）时可恢复出厂。
    pub can_restore_factory: bool,
    pub note: Option<String>,
}

fn installed_version_at(dir: &Path) -> Option<String> {
    load_manifest_at(dir).map(|manifest| manifest.version)
}

fn clear_catalog_cache() {
    if let Some(cache) = CATALOG.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
}

/// 停掉我们拉起的 serve，好替换磁盘上的 magpie.exe。复用实例 / 安装中拒绝。
fn stop_owned_for_replace() -> Result<(), String> {
    let mut state = lock_state();
    match &state.status {
        EngineStatus::Running { reused: true, .. } => {
            return Err(crate::ts!(
                "当前复用本机自装的 magpie，无法替换。请先关掉它，再更新本应用引擎。",
                "A locally installed magpie is in use and cannot be replaced. Close it first, then update this app's engine."
            ));
        }
        EngineStatus::Downloading { .. } | EngineStatus::Starting => {
            return Err(crate::ts!(
                "引擎正在安装或启动，请稍后再试",
                "Engine is installing or starting; try again shortly"
            ));
        }
        EngineStatus::Running { .. } => {
            if let Some(child) = state.child.as_mut() {
                child.kill();
            }
            state.child = None;
            state.status = EngineStatus::Absent;
            drop(state);
            clear_catalog_cache();
            emit_event("engine-state-changed", &EngineStatus::Absent);
            crate::debug_log::append(
                "engine",
                "info",
                "",
                "engine stopped for binary replace",
                None,
            );
            Ok(())
        }
        EngineStatus::Absent | EngineStatus::Failed { .. } => Ok(()),
    }
}

/// 查 GitHub latest（稳定版）与本机 / 出厂版本对比。网络失败时仍返回本机信息，`note` 带原因。
/// engine-rust 形态（T12）：引擎编在 exe 里，版本随应用走——不打 GitHub、
/// 不比 magpie latest（比了必然「有更新」，诱导 UI 走 100MB 子进程下载）。
/// 返回形状按前端消费口径定：currentVersion 显示编译进来的网关版本、
/// latest/embedded 置空、两个可用位全 false——更新/恢复按钮不出现，
/// note 置 None（note 会渲染成错误横幅）。
pub fn check_update() -> EngineUpdateInfo {
    #[cfg(engine_rust_active)]
    {
        // 逃生口：偏好 magpie 时恢复「检查更新」的 magpie 语义（含未安装
        // 状态：latest 有值 + update_available=true，面板由此给出下载按钮）。
        if pref_magpie() {
            return check_update_magpie();
        }
        crate::debug_log::append(
            "engine",
            "info",
            "",
            "engine is in-process (rust); magpie update path skipped (check_update)",
            None,
        );
        return EngineUpdateInfo {
            current_version: Some(crate::engine_gateway::ENGINE_VERSION.to_string()),
            embedded_version: None,
            latest_version: None,
            update_available: false,
            can_restore_factory: false,
            note: None,
        };
    }
    #[cfg(not(engine_rust_active))]
    {
        return check_update_magpie();
    }
}

/// magpie 形态的检查更新（magpie SKU 与 rust SKU 的逃生口共用）。
fn check_update_magpie() -> EngineUpdateInfo {
    {
        let dir = engine_dir().ok();
        let current_version = dir.as_ref().and_then(|d| installed_version_at(d));
        let embedded = embedded_version_opt();
        let can_restore_factory = match (&embedded, &current_version) {
            (Some(seed), Some(cur)) => seed != cur,
            (Some(_), None) => true,
            (None, _) => false,
        };
        match resolve_latest_release() {
            Ok(plan) => {
                let latest_version = plan.version;
                let update_available = match &current_version {
                    Some(cur) => crate::agent_update::is_newer(&latest_version, cur),
                    None => true,
                };
                EngineUpdateInfo {
                    current_version,
                    embedded_version: embedded,
                    latest_version: Some(latest_version),
                    update_available,
                    can_restore_factory,
                    note: None,
                }
            }
            Err(error) => EngineUpdateInfo {
                current_version,
                embedded_version: embedded,
                latest_version: None,
                update_available: false,
                can_restore_factory,
                note: Some(error),
            },
        }
    }
}

/// 显式更新：停自拉实例 → 下 latest 稳定 CLI → 落位为新的本机权威 → 再拉起。
/// 后台线程执行；返回 kick-off 快照，UI 跟 `engine-download-progress` / `engine-state-changed`。
/// engine-rust 形态（T12）：没有可下载的子进程引擎——短路径返回当前状态
/// 快照（即最终态，不置 Downloading、不起线程），前端 setEngineState +
/// refreshEngine 收到的是一致的现状，不卡进度也不报错。
pub fn update() -> Result<EngineStatus, String> {
    #[cfg(engine_rust_active)]
    {
        // 逃生口：偏好 magpie 时「更新引擎」就是从 GitHub 下载/更新 magpie
        // 并拉起——与以前完全一致（未安装时这就是安装入口）。
        if pref_magpie() {
            return update_magpie_download();
        }
        crate::debug_log::append(
            "engine",
            "info",
            "",
            "engine is in-process (rust); magpie update path skipped (update)",
            None,
        );
        return Ok(status());
    }
    #[cfg(not(engine_rust_active))]
    {
        return update_magpie_download();
    }
}

/// magpie 的下载/更新流程（停自拉实例 → 下 latest → 落位 → 拉起；后台线程）。
fn update_magpie_download() -> Result<EngineStatus, String> {
    {
        stop_owned_for_replace()?;
        let dir = engine_dir()?;
        let initial = {
            let mut state = lock_state();
            match state.status {
                EngineStatus::Downloading { .. } | EngineStatus::Starting => {
                    return Err(crate::ts!(
                        "引擎正在安装或启动，请稍后再试",
                        "Engine is installing or starting; try again shortly"
                    ));
                }
                _ => {
                    let initial = EngineStatus::Downloading {
                        downloaded: 0,
                        total: 0,
                    };
                    state.status = initial.clone();
                    initial
                }
            }
        };
        emit_event("engine-state-changed", &initial);
        std::thread::Builder::new()
            .name("engine-update".into())
            .spawn(move || {
                if let Err(error) = update_pipeline(&dir) {
                    set_status(EngineStatus::Failed { error });
                }
            })
            .map_err(|e| {
                crate::ts!(
                    "启动引擎更新线程失败: {e}",
                    "Failed to spawn engine update thread: {e}"
                )
            })?;
        Ok(initial)
    }
}

fn update_pipeline(dir: &Path) -> Result<(), String> {
    let plan = resolve_latest_release()?;
    download_and_install(&plan, dir)?;
    crate::debug_log::append(
        "engine",
        "info",
        "",
        &format!("engine updated to local authority version={}", plan.version),
        None,
    );
    enable_pipeline(dir)
}

/// 恢复出厂：用 exe 内嵌种子覆盖本机引擎，再拉起。无内嵌构建不可用。
/// engine-rust 形态（T12）：没有内嵌种子也没有可覆盖的本机安装——出厂态
/// 就是当前 exe。短路径同 update()：记 dev.log、返回当前状态快照（UI 的
/// 恢复按钮本就被 check_update 的 canRestoreFactory=false 藏掉，这里是
/// 兜底，防止任何路径把「恢复」变成报错）。
pub fn restore_factory() -> Result<EngineStatus, String> {
    #[cfg(engine_rust_active)]
    {
        crate::debug_log::append(
            "engine",
            "info",
            "",
            "engine is in-process (rust); magpie update path skipped (restore_factory)",
            None,
        );
        return Ok(status());
    }
    #[cfg(not(engine_rust_active))]
    {
        let (bytes, version) = embedded_artifact();
        if bytes.is_empty() || version.is_empty() {
            return Err(crate::ts!(
                "当前构建没有内嵌引擎，无法恢复出厂",
                "This build has no embedded engine; factory restore is unavailable"
            ));
        }
        let version = version.to_string();
        stop_owned_for_replace()?;
        let dir = engine_dir()?;
        let initial = {
            let mut state = lock_state();
            match state.status {
                EngineStatus::Downloading { .. } | EngineStatus::Starting => {
                    return Err(crate::ts!(
                        "引擎正在安装或启动，请稍后再试",
                        "Engine is installing or starting; try again shortly"
                    ));
                }
                _ => {
                    let initial = EngineStatus::Starting;
                    state.status = initial.clone();
                    initial
                }
            }
        };
        emit_event("engine-state-changed", &initial);
        std::thread::Builder::new()
            .name("engine-restore".into())
            .spawn(move || {
                if let Err(error) = restore_factory_pipeline(bytes, &version, &dir) {
                    set_status(EngineStatus::Failed { error });
                }
            })
            .map_err(|e| {
                crate::ts!(
                    "启动引擎恢复线程失败: {e}",
                    "Failed to spawn engine restore thread: {e}"
                )
            })?;
        Ok(initial)
    }
}

fn restore_factory_pipeline(bytes: &[u8], version: &str, dir: &Path) -> Result<(), String> {
    install_embedded_engine_at(bytes, version, dir)?;
    crate::debug_log::append(
        "engine",
        "info",
        "",
        &format!("engine restored to factory seed version={version}"),
        None,
    );
    enable_pipeline(dir)
}

/// 等引擎就绪（跨用绑定的一键优雅路径，2026-10-17 用户反馈）：就绪立即真；
/// 否则幂等 `enable` 后在窗口内轮询——已装引擎通常 2-5s（内嵌版首启含解压），
/// 超时返回 false 由调用方走原有指引错误。
pub fn ensure_bridge_ready(timeout: Duration) -> bool {
    if bridge_ready() {
        return true;
    }
    #[cfg(test)]
    {
        // 测试构建：seam 没摆出 Running 就直接失败——绝不在单测里真拉引擎
        //（enable 会触碰真实 ~/.marionette）。要测等待行为就先摆 seam。
        let _ = timeout;
        return false;
    }
    #[cfg(not(test))]
    {
        let _ = enable();
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if bridge_ready() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        false
    }
}

/// 回收巡检线程：Running（自拉）期间每分钟看一眼；不满足回收条件就继续，
/// 状态不再是自拉 Running 就退出。在 enable_pipeline 成功后启动。
fn idle_watchdog() {
    loop {
        std::thread::sleep(IDLE_CHECK_EVERY);
        let mut state = lock_state();
        if !matches!(state.status, EngineStatus::Running { reused: false, .. }) {
            return;
        }
        let idle_for = state
            .last_needed_at
            .map(|at| at.elapsed())
            .unwrap_or(Duration::ZERO);
        if idle_for < IDLE_RECLAIM_AFTER || engine_binding_count() > 0 {
            continue;
        }
        if let Some(child) = state.child.as_mut() {
            child.kill();
        }
        state.child = None;
        state.status = EngineStatus::Absent;
        drop(state);
        crate::debug_log::append(
            "engine",
            "info",
            "",
            &format!(
                "engine idle-reclaimed after {}min idle",
                IDLE_RECLAIM_AFTER.as_secs() / 60
            ),
            Some("bindings=0; any cross-use entry auto-wakes it"),
        );
        emit_event("engine-state-changed", &EngineStatus::Absent);
        return;
    }
}

/// 跑一个短命 magpie CLI 命令并捕获 stdout（quota 用；测试缝同 run_magpie_cli）。
/// magpie CLI 单条命令的硬超时。曾经是无超时的阻塞 `output()`：`provider
/// refresh` 要打厂商 /models，端点一慢整条注册链就吊死（0.5.4 实测：会话
/// 就绪被拖到 58–60s，0.5.3 同链路 <3s）。超时即杀子进程，错误当失败处理
/// （refresh 失败保持旧清单，语义不变）。
const MAGPIE_CLI_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// 种子引擎不含完整 CLI（TUI / quota / agent 安装器）。装内嵌种子时落这个
/// 标记，那些命令一眼短路——否则每个都会白起一遍注定失败的子进程。
/// `provider` / `group` / `models` 是种子自带的精简命令，见
/// `seed_cli_passthrough`。GitHub 完整引擎落位时摘标记。旧种子第一次真实
/// CLI 失败（stderr 含 "engine seed"）后自学习补写。
fn cli_absent_marker_path(dir: &Path) -> PathBuf {
    dir.join("cli-absent.marker")
}

fn cli_absent_seed(dir: &Path) -> bool {
    cli_absent_marker_path(dir).exists()
}

fn mark_cli_absent(dir: &Path) {
    let _ = std::fs::write(
        cli_absent_marker_path(dir),
        b"seed engine: no provider CLI\n",
    );
}

fn run_magpie_cli_capture(exe: &Path, args: &[&str]) -> Result<String, String> {
    #[cfg(test)]
    if let Some(hook) = test_cli_capture_hook() {
        return hook(args);
    }
    // engine-rust：同 run_magpie_cli——进程内直调。quota 等完整 CLI 动词
    // 本就不在引擎里（合同 C3/C6：种子态 HTTP-only），Err 语义与旧 CLI 的
    // 拒收一致，调用方（fetch_quota_cli 的兜底路径）按失败处理。
    #[cfg(engine_rust_active)]
    {
        // 逃生口：偏好 magpie 且 exe 真在（注册链拿到的就是 engine 目录的
        // magpie.exe）→ 子进程直跑，与从前一致。
        if pref_magpie() && exe.is_file() {
            return run_magpie_cli_child(exe, args);
        }
        let _ = exe;
        use_engine_data_dir();
        let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        return crate::engine_gateway::cli::run(&owned).map(|_| String::new());
    }
    #[cfg(not(engine_rust_active))]
    {
        return run_magpie_cli_child(exe, args);
    }
}

/// magpie 子进程形态的 CLI 执行（capture 版）。
fn run_magpie_cli_child(exe: &Path, args: &[&str]) -> Result<String, String> {
    {
        let mut command = std::process::Command::new(exe);
        command
            .args(args)
            .env("MAGPIE_NO_STATS", "1")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .current_dir(exe.parent().unwrap_or(Path::new(".")));
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let output = crate::process_util::output_with_kill_timeout(command, MAGPIE_CLI_TIMEOUT)
            .map_err(|e| {
                crate::ts!(
                    "启动 magpie CLI 失败: {e}",
                    "Failed to launch magpie CLI: {e}"
                )
            })?;
        if !output.status.success() {
            // stderr 一起带上——"no provider x" 这类可判别错误靠它（回收对账
            // 视"不存在"为已回收），也是注册失败时唯一有诊断价值的输出。
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            remember_seed_rejection(exe, &stderr);
            return Err(format!(
                "{}{}",
                crate::ts!(
                    "magpie {subcommand} 退出码 {code:?}",
                    "magpie {subcommand} exited with code {code:?}",
                    subcommand = args.first().unwrap_or(&""),
                    code = output.status.code()
                ),
                if stderr.is_empty() {
                    String::new()
                } else {
                    format!(": {stderr}")
                },
            ));
        }
        String::from_utf8(output.stdout).map_err(|e| {
            crate::ts!(
                "magpie 输出不是 UTF-8: {e}",
                "magpie output is not UTF-8: {e}"
            )
        })
    }
}

/// 种子二进制自带的精简命令。其余 CLI（TUI / quota / agent 安装器）仍短路。
fn seed_cli_passthrough(args: &[&str]) -> bool {
    matches!(
        args.first().copied(),
        Some("group") | Some("provider") | Some("models")
    )
}

/// 跑一个短命 magpie CLI 命令（.portable 围栏由 exe 位置决定，无需 env）。
/// 测试构建下先查 CLI 缝（别名组测试记录参数用），有缝就不真的拉子进程。
/// engine-rust 形态：没有子进程——直调 engine_gateway::cli::run（同一
/// config_dir 下的 providers.json，与 serve 线程的网关共享数据），
/// 无 10s 超时（纯函数调用）；错误串与旧 CLI 的 stderr 同文（含
/// "no provider" 等对账判据），注册链其余逻辑不动。
fn run_magpie_cli(exe: &Path, args: &[&str]) -> Result<(), String> {
    #[cfg(test)]
    if let Some(hook) = test_cli_hook() {
        return hook(args);
    }
    #[cfg(engine_rust_active)]
    {
        // 逃生口：同 run_magpie_cli_capture——偏好 magpie 且 exe 在 → 子进程。
        if pref_magpie() && exe.is_file() {
            return run_magpie_cli_passthrough_child(exe, args);
        }
        let _ = exe;
        use_engine_data_dir();
        let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        return crate::engine_gateway::cli::run(&owned);
    }
    #[cfg(not(engine_rust_active))]
    {
        return run_magpie_cli_passthrough_child(exe, args);
    }
}

/// magpie 子进程形态的 CLI 执行（丢弃 stdout 版）。
fn run_magpie_cli_passthrough_child(exe: &Path, args: &[&str]) -> Result<(), String> {
    {
        // 种子短路：标记在就跳过 TUI/quota 等完整 CLI。`provider` / `group` /
        // `models` 是种子自己的精简命令，必须放行——自定义来源登记靠它们。
        if let Some(dir) = exe.parent() {
            if cli_absent_seed(dir) && !seed_cli_passthrough(args) {
                return Err(crate::ts!(
                    "magpie: this command is not in the Marionette engine seed",
                    "magpie: this command is not in the Marionette engine seed"
                ));
            }
        }
        let mut command = std::process::Command::new(exe);
        command
            .args(args)
            .env("MAGPIE_NO_STATS", "1")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .current_dir(exe.parent().unwrap_or(Path::new(".")));
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let output = crate::process_util::output_with_kill_timeout(command, MAGPIE_CLI_TIMEOUT)
            .map_err(|e| {
                crate::ts!(
                    "拉起 magpie CLI 失败: {e}",
                    "Failed to spawn magpie CLI: {e}"
                )
            })?;
        if output.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let trimmed = stderr.trim();
            remember_seed_rejection(exe, trimmed);
            Err(cap_at_char_boundary(trimmed, MAX_LOG_LINE).to_string())
        }
    }
}

/// 自学习：真实 CLI 失败且 stderr 表明是种子引擎拒收时补写标记，让下一轮
/// 起完全跳过子进程（覆盖 marker 机制上线前已部署的存量种子）。
fn remember_seed_rejection(exe: &Path, stderr: &str) {
    if stderr.contains("engine seed") {
        if let Some(dir) = exe.parent() {
            if !cli_absent_seed(dir) {
                mark_cli_absent(dir);
                crate::debug_log::append(
                    "engine",
                    "info",
                    "",
                    "seed engine detected via CLI rejection; TUI/quota CLI will short-circuit",
                    None,
                );
            }
        }
    }
}

// ─── codex 内建名 → 引擎模型的路由组别名（M2 收官）────────────────────────
//
// codex 的 `providers/set` 只换端点（Responses 协议），模型 id 必须保持
// codex 内建名（gpt-5.2-codex…）——引擎的 `provider/model` id 进不去。magpie
// 的路由组补上这一环（2026-10-16 源码核实，internal/provider/group.go）：
// `GroupFor` 对无斜杠的裸名先按组 id 原文小写命中，组 id 即 codex 内建名；
// `pick=` 同时把 routing 钉成 manual，全部流量走那一个成员。`group add` 按
// id 幂等 upsert（同名 id 整组替换），所以会话启动 / 切模型时重跑一遍即可。
// 组名空间全局共享：两个 codex 会话绑同一个内建名时后写者胜（记 warn），
// 旧组只在没有任何会话引用时删除。

/// Marionette 所建路由组的名字前缀（magpie Routing 视图里的可读标识）。
const CODEX_GROUP_PREFIX: &str = "Marionette ";

/// 每个绑了引擎的 codex 会话当前持有的别名：session_id → (组 id, 引擎模型)。
static CODEX_ALIASES: OnceLock<Mutex<std::collections::HashMap<String, (String, String)>>> =
    OnceLock::new();

fn alias_map() -> &'static Mutex<std::collections::HashMap<String, (String, String)>> {
    CODEX_ALIASES.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// Codex encodes effort as `model[effort]`; magpie group ids only want the base.
fn peel_combined_model_id(id: &str) -> &str {
    let id = id.trim();
    if let Some(open) = id.rfind('[') {
        if id.ends_with(']') && open > 0 {
            return &id[..open];
        }
    }
    id
}

/// Magpie member effort suffixes (`provider/model:xhigh`). Keep in lockstep
/// with `third_party/magpie/internal/provider/groupeffort.go` MemberEfforts.
const MEMBER_EFFORTS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];

fn peel_combined_effort(id: &str) -> Option<&str> {
    let id = id.trim();
    let open = id.rfind('[')?;
    if !id.ends_with(']') || open == 0 {
        return None;
    }
    let inner = id[open + 1..id.len() - 1].trim();
    MEMBER_EFFORTS
        .iter()
        .copied()
        .find(|e| e.eq_ignore_ascii_case(inner))
}

fn split_member_effort(id: &str) -> (&str, Option<&str>) {
    let id = id.trim();
    let Some(colon) = id.rfind(':') else {
        return (id, None);
    };
    if colon == 0 {
        return (id, None);
    }
    let suffix = &id[colon + 1..];
    if MEMBER_EFFORTS
        .iter()
        .any(|e| e.eq_ignore_ascii_case(suffix))
    {
        (&id[..colon], Some(suffix))
    } else {
        (id, None)
    }
}

fn split_account_pin(id: &str) -> (&str, Option<&str>) {
    let id = id.trim();
    let Some(hash) = id.rfind('#') else {
        return (id, None);
    };
    let account = id[hash + 1..].trim();
    if hash > 0 && !account.is_empty() && !account.contains('/') {
        (&id[..hash], Some(account))
    } else {
        (id, None)
    }
}

/// Pin `:effort` on a magpie member id. Empty effort leaves the bare model.
pub(crate) fn with_member_effort(engine_model: &str, effort: Option<&str>) -> String {
    let (engine_model, account) = split_account_pin(engine_model);
    let (base, existing) = split_member_effort(engine_model);
    let pinned = match effort.map(str::trim).filter(|s| !s.is_empty()).or(existing) {
        Some(level) => format!("{base}:{level}"),
        None => base.to_string(),
    };
    match account {
        Some(account) => format!("{pinned}#{account}"),
        None => pinned,
    }
}

/// [`with_member_effort`] 的目录感知版（2026-11-13 全量审计批）：模型 id
/// 自身以档位词结尾（ollama tag 如 `deepseek-v4.1-flash:high`）会被
/// `split_member_effort` 误剥、codex 带档位时成员 id 被替换成错误模型
/// （组 served 探针只探组 id，发现不了成员错）。完整 id 在引擎目录里
/// → 后缀是 id 本体，原样返回（放弃 effort 钉缀——两害取轻）；目录
/// 查不到（引擎睡眠/确实没有）→ 维持旧语义。
pub(crate) fn with_member_effort_catalogued(engine_model: &str, effort: Option<&str>) -> String {
    let trimmed = engine_model.trim();
    if trimmed.rfind(':').is_some_and(|i| i > 0) {
        let catalogued = catalog_direct().iter().any(|id| id == trimmed);
        if catalogued {
            return trimmed.to_string();
        }
    }
    with_member_effort(engine_model, effort)
}

/// 组 id 规则对齐 magpie CLI 的校验（小写字母 / 数字 / 点 / 横线）；codex
/// 内建名本身全小写，这里只做防御性归一，不合法的名字直接拒（留痕）。
fn codex_group_id(builtin: &str) -> Option<String> {
    let id = builtin.trim().to_lowercase();
    if id.is_empty() {
        return None;
    }
    id.chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
        .then_some(id)
}

/// Is the routing group for this built-in name actually in place? The pre-prompt
/// gate asks this. Mirrors [`codex_alias_sync`]'s normalization and compares the
/// in-memory ledger that `codex_alias_sync` maintains (CLI writes we did not
/// make (a group made by hand in a reused magpie install, for instance) read as "not in
/// place"; the gate then refuses instead of guessing).
pub(crate) fn codex_alias_in_place(session_id: &str, builtin: &str, engine_model: &str) -> bool {
    let effort = peel_combined_effort(builtin);
    let engine_model = with_member_effort_catalogued(engine_model, effort);
    let Some(group_id) = codex_group_id(peel_combined_model_id(builtin)) else {
        return false;
    };
    let ledger_hit = {
        let map = alias_map()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.get(session_id)
            .is_some_and(|(id, model)| id == &group_id && model == &engine_model)
    };
    if ledger_hit {
        return true;
    }
    // A group this process did not write still counts when the gateway really
    // serves it (reused user install, or the ledger of a previous app run).
    // Stricter than the write-path probe: an unreachable gateway is a NO here,
    // because "cannot tell" must not become "send it natively".
    match engine_v1_url() {
        Some(v1) => codex_alias_served_strict(&v1, &group_id),
        None => false,
    }
}

/// 200 = the gateway serves this group; anything else (404, connection refused,
/// timeout) = not verified. Only [`codex_alias_in_place`] uses this; the write
/// path keeps the fail-open probe.
fn codex_alias_served_strict(v1: &str, group_id: &str) -> bool {
    let Ok(agent) = loopback_agent() else {
        return false;
    };
    let url = format!("{v1}/models/group/{group_id}");
    agent
        .get(&url)
        .set("Authorization", &format!("Bearer {}", gateway_token()))
        .call()
        .is_ok()
}

/// 别名组（以及一切 CLI 状态写入）只对**我们自己拉起**的 serve 有效：
/// reused 实例的状态不在我们的 `engine/data/` 里，CLI 写进去它也读不到。
/// Running 且非 reused → 我们那份 magpie.exe 的路径。
fn owned_serve_exe() -> Option<PathBuf> {
    if !matches!(status(), EngineStatus::Running { reused: false, .. }) {
        return None;
    }
    engine_dir().ok().map(|dir| exe_path(&dir))
}

/// 把 codex 会话当前的内建模型名别名到所选引擎模型。
///
/// - 内容有变 → `group add "Marionette <名>" models=<m> id=<内建名> pick=<m>`；
/// - 会话之前别名过别的内建名（codex 原生切模型）→ 旧组无人引用时 `group rm`；
/// - 引擎没在自拉运行 / 复用实例 → 留痕跳过（绑定侧已保证前者在 spawn 时
///   不发生；复用实例是支持态，用户可在自己的 magpie 里手工建组）。
///
/// CLI 失败一律只记 warn：流量照进引擎，未别名的内建名会在引擎侧 404，
/// dev.log 里有原因可查。
pub fn codex_alias_sync(session_id: &str, builtin: &str, engine_model: &str) {
    note_engine_needed();
    // Codex encodes effort as `gpt-5.6-luna[xhigh]`; magpie group ids reject `[`.
    let effort = peel_combined_effort(builtin);
    let builtin = peel_combined_model_id(builtin);
    let engine_model = with_member_effort_catalogued(engine_model, effort.as_deref());
    let Some(group_id) = codex_group_id(builtin) else {
        crate::debug_log::append(
            "engine",
            "warn",
            session_id,
            "codex alias skipped: built-in name is not a valid group id",
            Some(builtin),
        );
        return;
    };
    // 幂等快速路径：同会话、同内建名、同引擎模型 → 不再拉 CLI。
    {
        let map = alias_map()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if map
            .get(session_id)
            .is_some_and(|(id, model)| id == &group_id && model == &engine_model)
        {
            return;
        }
    }
    let Some(exe) = owned_serve_exe() else {
        let reused = matches!(status(), EngineStatus::Running { reused: true, .. });
        crate::debug_log::append(
            "engine",
            if reused { "warn" } else { "info" },
            session_id,
            if reused {
                "codex alias skipped: engine is a reused user install (create the group in your own magpie if needed)"
            } else {
                "codex alias skipped: engine not running"
            },
            None,
        );
        return;
    };
    let previous = alias_map()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(session_id)
        .cloned();
    let name = format!("{CODEX_GROUP_PREFIX}{group_id}");
    let result = write_codex_alias_group(&exe, &name, &group_id, &engine_model);
    match result {
        Ok(()) => {
            let mut map = alias_map()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            map.insert(
                session_id.to_string(),
                (group_id.clone(), engine_model.to_string()),
            );
            if map.values().filter(|(id, _)| id == &group_id).count() > 1 {
                crate::debug_log::append(
                    "engine",
                    "warn",
                    session_id,
                    "codex alias group shared by multiple sessions; last bind wins",
                    Some(&group_id),
                );
            }
            crate::debug_log::append(
                "engine",
                "info",
                session_id,
                "codex alias group updated",
                Some(&format!("group={group_id} model={engine_model}")),
            );
            // 写进 providers.json ≠ 网关认这个组：用户自建组只由
            // `plugins/groups` 服务，精简引擎漏编它时 CLI 照样写盘成功、
            // 网关却当它不存在，codex 的裸内建名于是落回它自己的源头烧订阅
            // （2026-11-12 实锤：整场会话的 provider 都是 codex）。探针是
            // 零成本的 `GET /v1/models/group/<id>`：200 = 认，404 = 不认。
            if let Some(v1) = engine_v1_url() {
                if !codex_alias_served(&v1, &group_id) {
                    crate::debug_log::append(
                        "engine",
                        "warn",
                        session_id,
                        "codex alias group is written but NOT served by the gateway; this session's requests fall back to the built-in provider (engine build without plugins/groups?)",
                        Some(&format!("group={group_id}")),
                    );
                }
            }
        }
        Err(error) => crate::debug_log::append(
            "engine",
            "warn",
            session_id,
            "codex alias group add failed",
            Some(&error),
        ),
    }
    // 旧别名清理：别的会话还在用就不删（共享名空间）。
    if let Some((old_id, _)) = previous {
        if old_id != group_id {
            drop_codex_alias_group(&old_id);
        }
    }
}

/// `group add` upserts on the seed (SaveGroup). Stock magpie CLI errors if
/// the id already exists — fall back to `group set` so effort re-pins and
/// rebinds still land.
fn write_codex_alias_group(
    exe: &Path,
    name: &str,
    group_id: &str,
    engine_model: &str,
) -> Result<(), String> {
    let models = format!("models={engine_model}");
    let id = format!("id={group_id}");
    let pick = format!("pick={engine_model}");
    match run_magpie_cli(exe, &["group", "add", name, &models, &id, &pick]) {
        Ok(()) => Ok(()),
        Err(error) if group_already_exists(&error) => {
            run_magpie_cli(exe, &["group", "set", group_id, &models, &pick])
                .map_err(|set_err| format!("{error}; group set: {set_err}"))
        }
        Err(error) => Err(error),
    }
}

fn group_already_exists(error: &str) -> bool {
    let e = error.to_ascii_lowercase();
    e.contains("already") || e.contains("there is a group")
}

/// 组写进去了 ≠ 网关承认它（见调用点的长注释）。200 = 认，404 = 不认；
/// 探不动（连不上/别的错）不算失败，别把网络抖动报成产品故障。
fn codex_alias_served(v1: &str, group_id: &str) -> bool {
    let Ok(agent) = loopback_agent() else {
        return true;
    };
    let url = format!("{v1}/models/group/{group_id}");
    match agent
        .get(&url)
        .set("Authorization", &format!("Bearer {}", gateway_token()))
        .call()
    {
        Ok(_) => true,
        Err(ureq::Error::Status(404, _)) => false,
        Err(_) => true,
    }
}

/// 会话解绑 / 会话侧清理入口：移除该会话登记的别名，组在无人引用时删掉。
pub fn codex_alias_clear(session_id: &str) {
    let previous = alias_map()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(session_id);
    let Some((old_id, _)) = previous else {
        return;
    };
    drop_codex_alias_group(&old_id);
}

/// 删一个别名组（先查引用计数；引擎侧删不掉只留痕）。
fn drop_codex_alias_group(group_id: &str) {
    let still_used = alias_map()
        .lock()
        .map(|map| map.values().any(|(id, _)| id == group_id))
        .unwrap_or(true); // 锁坏了宁可漏删也不误删
    if still_used {
        return;
    }
    let Some(exe) = owned_serve_exe() else {
        return;
    };
    match run_magpie_cli(&exe, &["group", "rm", group_id]) {
        Ok(()) => crate::debug_log::append(
            "engine",
            "info",
            "",
            "codex alias group removed",
            Some(group_id),
        ),
        Err(error) => crate::debug_log::append(
            "engine",
            "warn",
            "",
            "codex alias group remove failed",
            Some(&format!("group={group_id}: {error}")),
        ),
    }
}

// ─── enable 流水线（后台线程）───────────────────────────────────────────────

/// 幂等启用：Running / Downloading / Starting → 直接返回当前态；否则登记
/// 初始态并在后台线程跑完「（复用探测 →）内嵌落位或下载 → serve → 健康 →
/// provider 注册 → Running」。失败落 `Failed{error}`（事件 + 日志留档）。
///
/// 便携版（`embedded-engine`）走 Starting：字节已在 exe 里，打开即拉起，
/// 不经过下载态、也不打 GitHub。无内嵌的开发构建仍走 Downloading。
pub fn enable() -> Result<EngineStatus, String> {
    let dir = engine_dir()?;
    let claimed = {
        let mut state = lock_state();
        match state.status {
            EngineStatus::Running { .. }
            | EngineStatus::Downloading { .. }
            | EngineStatus::Starting => None,
            EngineStatus::Absent | EngineStatus::Failed { .. } => {
                // engine-rust：引擎编在 exe 里，没有下载态——直接 Starting。
                #[cfg(engine_rust_active)]
                let initial = EngineStatus::Starting;
                #[cfg(not(engine_rust_active))]
                let initial = if embedded_version().is_some() {
                    EngineStatus::Starting
                } else {
                    EngineStatus::Downloading {
                        downloaded: 0,
                        total: 0,
                    }
                };
                state.status = initial.clone();
                Some(initial)
            }
        }
    };
    let Some(initial) = claimed else {
        return Ok(status());
    };
    emit_event("engine-state-changed", &initial);
    std::thread::Builder::new()
        .name("engine-enable".into())
        .spawn(move || {
            if let Err(error) = enable_pipeline(&dir) {
                set_status(EngineStatus::Failed {
                    error: error.clone(),
                });
            }
        })
        .map_err(|e| {
            crate::ts!(
                "启动引擎后台线程失败: {e}",
                "Failed to spawn engine background thread: {e}"
            )
        })?;
    Ok(initial)
}

/// `place_and_prep` 的结果。
enum PrepOutcome {
    /// 默认端口上有可复用的用户自装实例（已就地转 Running），无需再做任何事。
    Reused,
    /// 本机安装就绪（可能刚落位内嵌种子），可进入 serve。
    Ready,
    /// 本机未安装且 `allow_download=false`（懒启动不惊喜下载，静默跳过）。
    NotInstalled,
}

/// enable_pipeline 的 0–3 步：恢复中断替换、收割孤儿、复用探测、安装落位。
/// `enable_pipeline` 与 `startup_lazy` 共用——懒启动只做到这里（Reused 例外，
/// 白捡的），有引擎绑定才继续 serve。
fn place_and_prep(dir: &Path, allow_download: bool) -> Result<PrepOutcome, String> {
    // 0. replace_engine_exe 两步 rename 之间崩溃会把 magpie.exe 挪走（target
    //    缺位、aside 里躺着旧镜像）。先把旧镜像找回来，避免「内嵌引擎落位后
    //    仍不完整」的必死错误和状态倒退到工厂版本。
    recover_interrupted_replace(dir);
    // 1. 收割上一代孤儿引擎（父进程已死、镜像在我们 engine 目录下的 magpie /
    //    magpie-bun）。Job Object 兜底失效（沙箱收编 / 老版本实例）时它们会
    //    一直占着默认端口，把新实例挤到下一个端口还换不了 exe（2026-10-31
    //    实锤：孤儿跑了近 5 小时）。规则 fail-open，扫失败只记 warn。
    reap_orphan_engines(dir);
    // engine-rust 形态到此为止：引擎编译在 exe 里——没有 magpie.exe 可落位、
    // 不该再从 GitHub 下载 100MB 的子进程形态，也不复用默认端口上的外部
    // magpie（CLI 直调写的是我们自己的 store；复用会造成「网关读别人的
    // 数据、CLI 写自己的」两头分家——默认形态两口径同源于我们 exe 的
    // data 目录，没有这个问题）。孤儿收割照跑：老版本留下的 magpie 进程
    // 占着 3425 会让新端口让位。
    #[cfg(engine_rust_active)]
    {
        // 逃生口：偏好 magpie 时走子进程形态的落位。rust SKU 没有内嵌种子，
        // 缺装时仅 allow_download 才从 GitHub 下载；刻意不复用默认端口上的
        // 外部 magpie（见上面的两头分家注释）。
        if pref_magpie() {
            if !is_installed_at(dir) {
                if !allow_download {
                    return Ok(PrepOutcome::NotInstalled);
                }
                let plan = resolve_latest_release()?;
                download_and_install(&plan, dir)?;
            }
            return Ok(PrepOutcome::Ready);
        }
        // 两个参数都是 magpie 形态（落位/下载）才用的；进程内形态无副作用。
        // 引擎目录仍然要建：engine.rs 自己的两本账本
        // （registered-providers.json / discovered-providers.json）写在这里，
        // 没有目录它们每次落盘都 warn（2026-11-17 T13 实测）。
        let _ = allow_download;
        std::fs::create_dir_all(dir).ok();
        return Ok(PrepOutcome::Ready);
    }
    #[cfg(not(engine_rust_active))]
    {
        // 2. 用户自装实例在默认端口上跑着 → 直接复用（不是我们的进程，不杀）。
        //    但旧实例不能把新构建的版本拖回去：比内嵌还旧就忽略它，自己在下一个
        //    空闲端口起最新引擎（典型场景：上一个实例的 magpie 还占着端口）。
        if let Some(version) = probe_reuse_at(DEFAULT_PORT) {
            if reuse_foreign_engine(version.as_deref(), embedded_version()) {
                crate::debug_log::append(
                    "engine",
                    "info",
                    "",
                    "reusing a user-installed magpie on the default port",
                    Some(&format!("port={DEFAULT_PORT}")),
                );
                set_status(EngineStatus::Running {
                    port: DEFAULT_PORT,
                    version,
                    reused: true,
                });
                return Ok(PrepOutcome::Reused);
            }
            crate::debug_log::append(
                "engine",
                "info",
                "",
                "ignoring an older magpie on the default port; starting our own engine",
                Some(&format!(
                    "port={DEFAULT_PORT} running={} embedded={}",
                    version.as_deref().unwrap_or("?"),
                    embedded_version().unwrap_or("?")
                )),
            );
        }
        // 3. 安装：本机权威在 `engine/`。尚未完整安装、或本机版本比内嵌旧时用
        //    内嵌种子离线落位（升级只前移，不覆盖用户已更新的更新版本）。
        //    便携版种子落位失败即停（不偷偷上网）。无内嵌的开发构建才走 GitHub 下载。
        if needs_embedded_seed(dir) {
            let (bytes, version) = embedded_artifact();
            install_embedded_engine_at(bytes, version, dir)?;
        }
        if !is_installed_at(dir) {
            if embedded_version().is_some() {
                return Err(crate::ts!(
                    "内嵌引擎落位后仍不完整",
                    "Embedded engine still incomplete after placement"
                ));
            }
            if !allow_download {
                // 懒启动（startup_lazy）：没装过就没装过，绝不惊喜下载。
                return Ok(PrepOutcome::NotInstalled);
            }
            let plan = resolve_latest_release()?;
            download_and_install(&plan, dir)?;
        }
        Ok(PrepOutcome::Ready)
    }
}

/// enable_pipeline 的 4–6 步：serve + 健康 + Running + provider 注册 + 桥
/// 端口刷新 + 空闲回收巡检。
fn serve_and_run(dir: &Path) -> Result<(), String> {
    // 4. 拉起 + 等健康。
    set_status(EngineStatus::Starting);
    let exe = exe_path(dir);
    let port = find_free_port_from(DEFAULT_PORT).ok_or_else(|| {
        crate::ts!(
            "从 {DEFAULT_PORT} 起找不到空闲环回端口",
            "No free loopback port found from {DEFAULT_PORT}"
        )
    })?;
    // Bearer 令牌先定（健康检查自己也要带；serve-token.txt 见 ensure_serve_token）。
    let token = ensure_serve_token(dir);
    lock_state().serve_token = Some(token.clone());
    let mut child = spawn_serve(&exe, port, &token)?;
    let deadline = Instant::now() + HEALTH_TIMEOUT;
    loop {
        if engine_healthy_at(port) {
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(crate::ts!(
                    "引擎进程提前退出（code={code}）— 详见 dev.log 的 serve 输出",
                    "Engine process exited early (code={code}) — see serve output in dev.log",
                    code = status
                ));
            }
            Ok(None) => {}
            Err(error) => {
                child.kill();
                return Err(crate::ts!(
                    "引擎进程状态查询失败: {error}",
                    "Failed to query engine process status: {error}"
                ));
            }
        }
        if Instant::now() >= deadline {
            child.kill();
            return Err(crate::ts!(
                "引擎 {HEALTH_TIMEOUT:?} 内未通过健康检查（GET /v1/models）",
                "Engine did not pass the health check (GET /v1/models) within {HEALTH_TIMEOUT:?}"
            ));
        }
        std::thread::sleep(HEALTH_POLL);
    }
    // engine-rust：版本就是编译进来的网关自身（manifest 是 magpie 形态的
    // 产物，进程内形态不存在）；逃生口（偏好 magpie 已安装）读子进程 manifest。
    #[cfg(engine_rust_active)]
    let version = if serve_magpie_runtime() {
        load_manifest_at(dir).map(|manifest| manifest.version)
    } else {
        Some(crate::engine_gateway::ENGINE_VERSION.to_string())
    };
    #[cfg(not(engine_rust_active))]
    let version = load_manifest_at(dir).map(|manifest| manifest.version);
    {
        let mut state = lock_state();
        state.child = Some(child);
    }
    // 5. 引擎先到 Running——ACP spawn 的就绪只等健康检查。key 型 provider
    //    注册 + 来源同步（每 provider 一两条短命 CLI，refresh 还要打厂商
    //    /models）曾经同步串在这里，会话就绪被拖到 58–60s（0.5.4 实测，
    //    0.5.3 同链路 <3s）。挪到后台线程；模型目录随后由 catalog drift /
    //    engine-state-changed 事件跟上，订阅由引擎 discovery 自己发现。
    note_engine_needed();
    set_status(EngineStatus::Running {
        port,
        version: version.clone(),
        reused: false,
    });
    write_serve_state(dir, port, version.as_deref());
    spawn_provider_registration(exe.clone());
    // 6. 桥文件（dsh cordis patch / zcode provider_config）里的引擎 baseURL
    //    立即刷新到新端口——引擎每次重启端口都变，等下一次 spawn 才重写的话，
    //    这期间的菜单/会话看到的是上一代引擎的死地址。
    for (what, refresh) in [
        (
            "pi marionette route",
            crate::model_bridge::refresh_pi_marionette_route as fn() -> Result<bool, String>,
        ),
        (
            "zcode marionette route",
            crate::model_bridge::refresh_zcode_marionette_route as fn() -> Result<bool, String>,
        ),
    ] {
        if let Err(error) = refresh() {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                &format!("{what} refresh after engine start failed"),
                Some(&error),
            );
        }
    }
    // 6. 空闲回收巡检（无绑定 + 30 分钟无需求 → 停 serve；见 idle_watchdog）。
    let _ = std::thread::Builder::new()
        .name("engine-idle-watchdog".into())
        .spawn(idle_watchdog);
    Ok(())
}

fn enable_pipeline(dir: &Path) -> Result<(), String> {
    match place_and_prep(dir, true)? {
        PrepOutcome::Reused => Ok(()),
        PrepOutcome::Ready => serve_and_run(dir),
        // allow_download=true 时不可达：未安装会先走下载分支。
        PrepOutcome::NotInstalled => Ok(()),
    }
}

/// 启动期懒策略（2026-11-06 用户定案：不用模型共享就不启动引擎）。
/// 只做清障 + 落位（便携版首装照旧离线落位；默认端口有现成实例就白捡），
/// **仅当存在引擎模型绑定**（`engine_binding_count()>0`——与 30 分钟空闲
/// 回收同一个信号）才拉起 serve。纯 GPT/codex 用户：引擎零进程、零内存。
/// 显式入口（网关按钮 `engine_enable` / `bridge_bind` / 跨用 agent spawn /
/// council）不经此函数，照旧能拉起。文件 IO（种子解包）在后台线程跑，
/// 不挡启动。绑定数在调用线程先取好——后台线程不再碰全局状态判定。
pub fn startup_lazy() -> Result<(), String> {
    let dir = engine_dir()?;
    let bindings = engine_binding_count();
    std::thread::Builder::new()
        .name("engine-startup-lazy".into())
        .spawn(move || startup_lazy_run(&dir, bindings))
        .map(|_| ())
        .map_err(|e| {
            crate::ts!(
                "启动引擎懒加载线程失败: {e}",
                "Failed to spawn engine lazy-start thread: {e}"
            )
        })
}

/// `startup_lazy` 的线程体（独立出来供测试同步调用）。
fn startup_lazy_run(dir: &Path, bindings: usize) {
    match place_and_prep(dir, false) {
        Ok(PrepOutcome::Reused) => {}
        Ok(PrepOutcome::Ready) => {
            if bindings > 0 {
                // 老用户（有绑定）无感：照常 enable（claim 幂等，
                // prep 二跑是廉价幂等操作）。
                if let Err(error) = enable() {
                    crate::debug_log::append(
                        "engine",
                        "warn",
                        "",
                        "engine lazy start (bindings present) failed",
                        Some(&error),
                    );
                }
            } else {
                crate::debug_log::append(
                    "engine",
                    "info",
                    "",
                    "engine lazy: placed, not started (no engine bindings)",
                    Some("explicit entry points (gateway button / model bind) still start it"),
                );
            }
        }
        Ok(PrepOutcome::NotInstalled) => {
            crate::debug_log::append(
                "engine",
                "info",
                "",
                "engine lazy: not installed; skipping (no surprise downloads)",
                None,
            );
        }
        Err(error) => {
            crate::debug_log::append(
                "engine",
                "warn",
                "",
                "engine startup (lazy) prep failed",
                Some(&error),
            );
        }
    }

    // Stored Grok tables outlive a running agent process. After an engine
    // restart or bearer-token migration, repair every table that already points
    // at loopback before a user sends through a still-selected old model.
    #[cfg(not(test))]
    if matches!(status(), EngineStatus::Running { .. }) {
        crate::model_bridge::refresh_grok_engine_tables();
    }
}

// ─── 对外查询 / 生命周期 ────────────────────────────────────────────────────

/// 状态快照（顺带做子进程存活检查：serve 死了就地转 Failed）。
pub fn status() -> EngineStatus {
    let mut state = lock_state();
    if let EngineStatus::Running { port, .. } = state.status.clone() {
        let dead = state
            .child
            .as_mut()
            .is_some_and(|child| matches!(child.try_wait(), Ok(Some(_))));
        if dead {
            state.child = None;
            state.status = EngineStatus::Failed {
                error: crate::ts!(
                    "引擎进程已退出（端口 {port} 不再服务）",
                    "Engine process has exited (port {port} is no longer serving)"
                ),
            };
            let error = state.status.clone();
            drop(state);
            emit_event("engine-state-changed", &error);
            return error;
        }
    }
    state.status.clone()
}

/// Running 才有值：(port, version)。model_bridge / 注入解析用。
pub fn running_base() -> Option<(u16, Option<String>)> {
    match status() {
        EngineStatus::Running { port, version, .. } => Some((port, version)),
        _ => None,
    }
}

/// 本安装的网关 Bearer 令牌（serve-token.txt；serve_and_run 拉起前就有值，
/// 健康检查要用）。magpie 子进程/复用外部实例/未拉起 → None。
pub fn running_token() -> Option<String> {
    lock_state().serve_token.clone()
}

/// 注入与自用请求实际要带的令牌：engine-rust 自拉形态用本安装令牌；其余
/// （magpie 子进程、复用外部实例、未拉起）回落 ENGINE_TOKEN 字面量——Go
/// 网关回环任意 token 放行，字面量只是占位，不是机密。
pub fn gateway_token() -> String {
    running_token().unwrap_or_else(|| ENGINE_TOKEN.to_string())
}

/// 引擎的 `/v1` 地址（grok owned 表的 `base_url`——chat_completions 后端向
/// base_url 拼 `/chat/completions`）。
pub fn engine_v1_url() -> Option<String> {
    // 注入解析 = 有会话真要用引擎 → 空闲回收的打点（测试构建除外：测试态
    // 没有 watchdog，打了也无妨，但保持纯净）。
    let base = running_base();
    #[cfg(not(test))]
    if base.is_some() {
        note_engine_needed();
    }
    base.map(|(port, _)| format!("http://127.0.0.1:{port}/v1"))
}

/// model_bridge 侧「引擎就绪」的统一判定（伪来源可见性 / 绑定校验 / 注入
/// 解析共用）。生产 = 引擎 Running。测试构建默认 **false**：引擎状态是全局
/// 的，并行测试不能让不相干的桥测试看到彼此的引擎——要测引擎接线的测试用
/// [`test_running`] 显式打开。
pub fn bridge_ready() -> bool {
    #[cfg(test)]
    {
        return seams()
            .map(|guard| guard.as_ref().is_some_and(|seams| seams.bridge_visible))
            .unwrap_or(false);
    }
    #[cfg(not(test))]
    {
        running_base().is_some()
    }
}

/// app 退出路径杀引擎。只杀**我们自己拉起**的 serve（reused 实例是用户的，
/// 不碰）。magpie 全部 tmp+rename 原子写，TerminateProcess 直杀安全（S1）。
pub fn kill_engine() {
    let mut state = lock_state();
    if let Some(mut child) = state.child.take() {
        child.kill();
        crate::debug_log::append(
            "engine",
            "info",
            "",
            "engine serve killed on shutdown",
            None,
        );
        state.status = EngineStatus::Absent;
    }
}

// ─── 模型目录（引擎 id 是 `provider/model` 形态，如 grok/grok-4.7）──────────

struct CatalogEntry {
    fetched_at: Instant,
    models: Vec<crate::model_bridge::CatalogModelRow>,
}

static CATALOG: OnceLock<Mutex<Option<CatalogEntry>>> = OnceLock::new();

fn enrich_catalog_rows(
    rows: &mut [crate::model_bridge::CatalogModelRow],
    cached: &[crate::model_bridge::CatalogModelRow],
) {
    for row in rows {
        let metadata_unknown = row.context_window == 0 && row.max_output == 0;
        if let Some(fallback) = cached.iter().find(|entry| entry.id == row.id) {
            crate::model_bridge::fill_catalog_row_from_fallback_with_flag(
                row,
                fallback.context_window,
                fallback.max_output,
                fallback.images,
                metadata_unknown,
            );
        }
        #[cfg(all(not(test), engine_rust_active))]
        if let Some(preset) = crate::engine_gateway::presets::lookup(&row.id) {
            crate::model_bridge::fill_catalog_row_from_fallback_with_flag(
                row,
                preset.context_window,
                preset.max_output,
                preset.images,
                metadata_unknown,
            );
        }
    }
}

/// 引擎 `/v1/models` 全量（带 TTL 缓存，含每模型窗口/输出上限）。
/// 引擎不在 Running → 空。
pub fn catalog_entries() -> Vec<crate::model_bridge::CatalogModelRow> {
    #[cfg(test)]
    if let Some(models) = test_catalog() {
        return models
            .into_iter()
            .map(|id| crate::model_bridge::CatalogModelRow {
                id,
                context_window: 0,
                max_output: 0,
                images: false,
            })
            .collect();
    }
    note_engine_needed();
    let cache = CATALOG.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.as_ref() {
            let ttl = if entry.models.is_empty() {
                CATALOG_FAIL_TTL
            } else {
                CATALOG_TTL
            };
            if entry.fetched_at.elapsed() < ttl {
                return entry.models.clone();
            }
        }
    }
    let mut models = fetch_catalog();
    if !models.is_empty() {
        let cached = cached_catalog_entries();
        enrich_catalog_rows(&mut models, &cached);
    }
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CatalogEntry {
            fetched_at: Instant::now(),
            models: models.clone(),
        });
    }
    models
}

/// 引擎 `/v1/models` 全量（带 TTL 缓存），只要 id。引擎不在 Running → 空。
pub fn catalog() -> Vec<String> {
    catalog_entries().into_iter().map(|row| row.id).collect()
}

/// 面向用户/agent 的引擎目录：剥掉 `group/` 自动路由组（magpie 的跨来源
/// 路由入口，目录里自标 "routing group"）。2026-10-20 产品决定：菜单只列
/// 具体来源的模型，人直接选 `grok/grok-4.7` 这类；路由组是给程序用的抽象，
/// 进菜单只有困惑（「auto-grok-4-7 完全懂不了」）。想要时仍可用自定义模型
/// 输入 `group/…` id。桥的所有消费点（跨用菜单 / opencode 配置 / dsh 路由 /
/// pi models.json）统一走这里。
/// 2026-11-06 产品决定：`auto/` 路由组**一并隐藏**（用户定案「不再出现任何
/// auto」——`auto/gpt-6-luna` 这类跨渠道路由入口与 `group/` 同罪，菜单/
/// 桥/圆桌全部只留具体来源模型；存量 auto 绑定由 model_bridge 启动清绑）。
///
/// 顺序规矩（2026-10-24 事故加）：按量计费（balance key）来源的条目一律
/// 沉底。引擎目录原样透传时 `auto/deepseek-v4-pro` 顶在首位，成了 zcode
/// personalModelIds/modelOrder 的第一位 = 新会话的静默默认模型，主对话
/// 672 次调用把官方按量余额从 ¥60 烧到 ¥29.6（auto 组在套餐渠道月配额
/// 用尽后落到按量 key）。沉底不是禁用：手动仍可选，只是不再是任何
/// 「第一位」默认（dsh 默认模型兜底 `models[0]` 同享此保护）。
/// 引擎目录的模型 id 清单（不含 `group/` `auto/`）。跨用注入现在一律走
/// `catalog_direct_entries`（窗口/输出上限要一起宣告），这个 id 投影留着
/// 给只认名字的调用点，暂无人用。
pub fn catalog_direct() -> Vec<String> {
    pay_per_use_last(
        catalog()
            .into_iter()
            .filter(|id| !id.starts_with("group/") && !id.starts_with("auto/"))
            .filter(|id| subscription_catalog_visible(id))
            .collect(),
        |id| id.as_str(),
    )
}

/// 同 `catalog_direct`，但带窗口/输出上限——dsh 桥写 `contextWindow`/
/// `maxTokens` 用（llm-pi-ai 对缺声明的模型落 256K 兜底，见
/// model_bridge::CatalogModelRow）。
pub fn catalog_direct_entries() -> Vec<crate::model_bridge::CatalogModelRow> {
    pay_per_use_last(
        catalog_entries()
            .into_iter()
            .filter(|row| !row.id.starts_with("group/") && !row.id.starts_with("auto/"))
            .filter(|row| subscription_catalog_visible(&row.id))
            .collect(),
        |row| row.id.as_str(),
    )
}

// ─── 订阅共享族（2026-11-22 产品定案：四族默认不共享）────────────────────────
//
// claude / codex(gpt) / grok / gemini 四族是引擎从本机 CLI 登录态自动发现的
// 订阅来源；默认**不共享**给其他 agent（不进任何菜单/注入），用户在模型共享
// 面板逐族开启（开启时有账号/条款警告）。deepseek 等按量/套餐来源不在此列，
// 照旧默认可用。额度行（右栏/面板的只读展示）不受此闸影响。
// 过滤点唯一：`catalog_direct*` 与缓存读（照 `auto/` 先例），消费点不再各滤；
// 网关侧另有执行闸（engine_gateway::set_subscription_enabled——关 = 目录不列、
// 拦截器让位，直连 HTTP 也不跑）。

/// 四个订阅共享族（引擎 provider 前缀）。
pub const SUBSCRIPTION_FAMILIES: [&str; 4] = ["claude", "codex", "grok", "gemini"];

/// 偏好缓存：None = 未装载；`{family: true}` = 用户已开启共享。
/// 模型库偏好（model-library.json）的 `subscriptionShares` 键，缺省 = 全关。
static SUBSCRIPTION_SHARES: Mutex<Option<std::collections::HashMap<String, bool>>> =
    Mutex::new(None);

fn lock_shares() -> std::sync::MutexGuard<'static, Option<std::collections::HashMap<String, bool>>>
{
    SUBSCRIPTION_SHARES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 解析偏好 JSON 里的 `subscriptionShares`（坏形状 → 空表 = 全关）。
fn parse_subscription_shares(value: &serde_json::Value) -> std::collections::HashMap<String, bool> {
    let mut out = std::collections::HashMap::new();
    if let Some(map) = value.get("subscriptionShares").and_then(|v| v.as_object()) {
        for (family, flag) in map {
            if SUBSCRIPTION_FAMILIES.contains(&family.as_str()) {
                out.insert(family.clone(), flag.as_bool().unwrap_or(false));
            }
        }
    }
    out
}

/// 装载/刷新偏好缓存并推送网关闸。生产从 model-library.json 读；**测试构建
/// 完全 no-op**（绝不读真实 ~/.marionette、不碰网关闸——同进程的 gateway
/// 单测依赖「未推送 = 全开」默认；状态由 set_subscription_shares_for_tests 布置）。
pub fn reload_subscription_shares() {
    #[cfg(test)]
    {
        return;
    }
    #[allow(unreachable_code)]
    {
        let map = crate::model_sources::load_preferences()
            .ok()
            .map(|value| parse_subscription_shares(&value))
            .unwrap_or_default();
        *lock_shares() = Some(map);
        push_subscription_gate();
    }
}

/// family 是否已开启共享。首次查询惰性装载（开关命令会显式刷新）。
pub fn subscription_share_enabled(family: &str) -> bool {
    if lock_shares().is_none() {
        reload_subscription_shares();
    }
    lock_shares()
        .as_ref()
        .and_then(|map| map.get(family))
        .copied()
        .unwrap_or(false)
}

/// 目录行的引擎来源前缀 → 订阅共享族。gemini 族在引擎里的来源 id 是
/// `antigravity`（Antigravity 的 Google 登录，Code Assist 桥——
/// engine_gateway/antigravity_account.rs），不是 `gemini`：只认 `gemini/` 前缀会
/// 让 antigravity 行绕过这一族的开关（2026-11-26 修）。
pub(crate) fn share_family_of(prefix: &str) -> Option<&'static str> {
    match prefix {
        "claude" => Some("claude"),
        "codex" => Some("codex"),
        "grok" => Some("grok"),
        "gemini" | "antigravity" => Some("gemini"),
        _ => None,
    }
}

/// 目录行是否可见：非订阅族恒真；订阅族要看用户开没开。
fn subscription_catalog_visible(id: &str) -> bool {
    match id.split('/').next().and_then(share_family_of) {
        Some(family) => subscription_share_enabled(family),
        None => true,
    }
}

/// 把「已开启的族」推给网关执行闸（engine_gateway::set_subscription_enabled）。
fn push_subscription_gate() {
    let guard = lock_shares();
    let mut enabled: Vec<String> = Vec::new();
    if let Some(map) = guard.as_ref() {
        for family in SUBSCRIPTION_FAMILIES {
            if map.get(family).copied().unwrap_or(false) {
                enabled.push(family.to_string());
            }
        }
    }
    drop(guard);
    // 网关执行闸只存在于进程内引擎；magpie 子进程形态没有可推的对象（未推送 =
    // 全开，与独立 dev bin / 契约套件同形），菜单侧的过滤照旧生效。
    #[cfg(engine_rust_active)]
    crate::engine_gateway::set_subscription_enabled(enabled);
    #[cfg(not(engine_rust_active))]
    let _ = enabled;
}

/// 模型共享面板的开关命令入口：族名白名单校验 → 写偏好 → 刷新缓存 →
/// 推网关闸（运行中即时生效）。
pub fn set_subscription_share(family: &str, enabled: bool) -> Result<(), String> {
    if !SUBSCRIPTION_FAMILIES.contains(&family) {
        return Err(crate::ts!(
            "未知订阅共享族：{family}",
            "Unknown subscription share family: {family}"
        ));
    }
    let mut preferences = crate::model_sources::load_preferences()?;
    let shares = parse_subscription_shares(&preferences);
    if shares.get(family).copied() == Some(enabled) {
        return Ok(());
    }
    let mut next = serde_json::Map::new();
    for (name, flag) in shares {
        next.insert(name, serde_json::Value::Bool(flag));
    }
    next.insert(family.to_string(), serde_json::Value::Bool(enabled));
    preferences
        .as_object_mut()
        .ok_or_else(|| {
            crate::ts!(
                "模型显示设置格式无效",
                "Invalid model display preferences format"
            )
        })?
        .insert(
            "subscriptionShares".to_string(),
            serde_json::Value::Object(next),
        );
    crate::model_sources::save_preferences(preferences)?;
    reload_subscription_shares();
    Ok(())
}

// ─── 引擎目录磁盘缓存（懒启动配套，2026-11-06）─────────────────────────────
//
// 引擎不在 Running 时目录为空（`fetch_catalog` 只打运行中实例），懒启动 +
// 30 分钟空闲回收后模型菜单的 marionette 组会整组消失/唤醒再插回——既是
// 菜单抖动的最大头，也让「不用模型共享」的用户永远看不到引擎模型。这里
// 把 live 目录非空时落一份 `~/.marionette/engine-catalog.json`，停机时回放。

const CATALOG_CACHE_VERSION: u32 = 1;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogCacheFile {
    version: u32,
    /// Unix millis（紧凑可排序，house style）。
    fetched_at: String,
    rows: Vec<crate::model_bridge::CatalogModelRow>,
}

fn catalog_cache_path() -> Option<std::path::PathBuf> {
    // 测试沙箱：跟 seam 的 engine dir 同处；**没挂 dir 缝就不做任何缓存
    // IO**——绝不读写真实 ~/.marionette（AGENTS 测试红线）。
    #[cfg(test)]
    {
        return test_engine_dir().map(|dir| dir.join("engine-catalog.json"));
    }
    #[allow(unreachable_code)]
    crate::app_paths::global_dir()
        .ok()
        .map(|dir| dir.join("engine-catalog.json"))
}

fn save_catalog_cache(rows: &[crate::model_bridge::CatalogModelRow]) {
    let Some(path) = catalog_cache_path() else {
        return;
    };
    let file = CatalogCacheFile {
        version: CATALOG_CACHE_VERSION,
        fetched_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis().to_string())
            .unwrap_or_else(|_| "0".to_string()),
        rows: rows.to_vec(),
    };
    let Ok(body) = serde_json::to_string(&file) else {
        return;
    };
    // tmp + rename（manifest.json 同款原子写；失败只记 warn——缓存写坏不致命）。
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    if std::fs::write(&temp, body).is_err() {
        return;
    }
    if let Err(error) = std::fs::rename(&temp, &path) {
        crate::debug_log::append(
            "engine",
            "warn",
            "",
            "engine catalog cache rename failed",
            Some(&error.to_string()),
        );
    }
}

/// fail-open：读不到/版本不对/损坏 → 空表（调用方按「没有缓存」处理）。
/// 读侧同样过滤 `auto/`（2026-11-06 产品决定）——旧缓存文件里可能还存着
/// auto 行，读出来前剥掉，下次 live 回写自然换成净化后的目录。
pub fn cached_catalog_entries() -> Vec<crate::model_bridge::CatalogModelRow> {
    let Some(path) = catalog_cache_path() else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(file) = serde_json::from_str::<CatalogCacheFile>(&text) else {
        return Vec::new();
    };
    if file.version != CATALOG_CACHE_VERSION {
        return Vec::new();
    }
    file.rows
        .into_iter()
        .filter(|row| !row.id.starts_with("auto/"))
        .filter(|row| subscription_catalog_visible(&row.id))
        .collect()
}

/// live 目录优先（非空时顺手回写缓存文件）；引擎不在 Running 或 live 尚为空
/// （刚拉起、订阅发现未跟上）时回放缓存。返回 (rows, offline)。
/// 判定走 `bridge_ready()`（生产 = Running；测试 = seam 的 bridge_visible）。
pub fn catalog_direct_or_cached_entries() -> (Vec<crate::model_bridge::CatalogModelRow>, bool) {
    if bridge_ready() {
        let rows = catalog_direct_entries();
        if !rows.is_empty() {
            save_catalog_cache(&rows);
            return (rows, false);
        }
    }
    let mut rows = cached_catalog_entries();
    enrich_catalog_rows(&mut rows, &[]);
    (rows, true)
}

/// 菜单装配用：只投影模型 id。返回 (ids, offline)。
pub fn catalog_direct_or_cached() -> (Vec<String>, bool) {
    let (rows, offline) = catalog_direct_or_cached_entries();
    (rows.into_iter().map(|row| row.id).collect(), offline)
}

/// 引擎目录里每个模型「收不收图」（见 `model_bridge::image_flags_from_rows`）。同
/// `catalog_direct_or_cached`：引擎在跑用 live，停着回放磁盘缓存；绝不为此拉起引擎。
pub fn catalog_image_flags() -> std::collections::HashMap<String, bool> {
    let (rows, _) = catalog_direct_or_cached_entries();
    crate::model_bridge::image_flags_from_rows(&rows)
}

/// 按量计费来源的模型 id：官方 DeepSeek provider 直供条目（`deepseek/…`），
/// 以及可能路由到它的 auto 组条目（`auto/deepseek…`——组内套餐渠道配额
/// 用尽时会落到官方按量 key）。opencode-go 下的 deepseek 是套餐渠道，
/// 不在列。
fn pay_per_use_model(id: &str) -> bool {
    id.starts_with("deepseek/") || id.starts_with("auto/deepseek")
}

/// 稳定分区：按量条目沉底，其余保序。
fn pay_per_use_last<T>(items: Vec<T>, id: impl Fn(&T) -> &str) -> Vec<T> {
    let mut items = items;
    items.sort_by_key(|item| pay_per_use_model(id(item)));
    items
}

fn fetch_catalog() -> Vec<crate::model_bridge::CatalogModelRow> {
    let Some(port) = running_base().map(|(port, _)| port) else {
        return Vec::new();
    };
    let Ok(agent) = loopback_agent() else {
        return Vec::new();
    };
    let Ok(response) = agent
        .get(&format!("http://127.0.0.1:{port}/v1/models"))
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {}", gateway_token()))
        .timeout(LOOP_HTTP_TIMEOUT)
        .call()
    else {
        return Vec::new();
    };
    let Ok(body) = response.into_string() else {
        return Vec::new();
    };
    crate::model_bridge::parse_models_catalog_rows(&body)
}

// ─── 测试缝（全部 #[cfg(test)]；全局状态 → 用串行锁防并行测试互踩）──────────

#[cfg(test)]
type BoxLaunch = std::sync::Arc<dyn Fn(u16) -> Result<(), String> + Send + Sync>;
#[cfg(test)]
type BoxHealth = std::sync::Arc<dyn Fn(u16) -> bool + Send + Sync>;
#[cfg(test)]
type BoxReuse = std::sync::Arc<dyn Fn(u16) -> Option<Option<String>> + Send + Sync>;
#[cfg(test)]
type BoxVoid = std::sync::Arc<dyn Fn() + Send + Sync>;
#[cfg(test)]
type BoxBindings = std::sync::Arc<dyn Fn() -> usize + Send + Sync>;
#[cfg(test)]
pub(crate) type BoxCli = std::sync::Arc<dyn Fn(&[&str]) -> Result<(), String> + Send + Sync>;
#[cfg(test)]
pub(crate) type BoxCliCapture =
    std::sync::Arc<dyn Fn(&[&str]) -> Result<String, String> + Send + Sync>;

#[cfg(test)]
struct Seams {
    dir: Option<PathBuf>,
    launch: Option<BoxLaunch>,
    health: Option<BoxHealth>,
    reuse: Option<BoxReuse>,
    register: Option<BoxVoid>,
    release: Option<Result<ReleasePlan, String>>,
    catalog: Option<Vec<String>>,
    /// 测试直连下载源（绕过用户本机代理，本地假 HTTP 服务才可达）。
    direct_http: bool,
    /// model_bridge 的引擎伪来源在测试里是否可见（见 engine_source_visible）。
    bridge_visible: bool,
    /// magpie CLI 捕获缝（run_magpie_cli 的替代；别名组测试记录参数用）。
    cli: Option<BoxCli>,
    /// 带输出捕获的 CLI 缝（quota 用）。
    cli_capture: Option<BoxCliCapture>,
    /// 引擎绑定数缝（懒启动：startup_lazy / bridge_list_models 的门）。
    bindings: Option<BoxBindings>,
}

#[cfg(test)]
impl Default for Seams {
    fn default() -> Self {
        Self {
            dir: None,
            launch: None,
            health: None,
            reuse: None,
            register: None,
            release: None,
            catalog: None,
            direct_http: false,
            bridge_visible: false,
            cli: None,
            cli_capture: None,
            bindings: None,
        }
    }
}

#[cfg(test)]
static SEAMS: OnceLock<Mutex<Option<Seams>>> = OnceLock::new();

#[cfg(test)]
static TEST_SERIAL: Mutex<()> = Mutex::new(());

/// 测试句柄：Drop 时清缝 + 状态归零，保证全局状态不泄漏到下一个测试。
#[cfg(test)]
pub(crate) struct TestHandle {
    _serial: std::sync::MutexGuard<'static, ()>,
}

#[cfg(test)]
impl Drop for TestHandle {
    fn drop(&mut self) {
        if let Some(slot) = SEAMS.get() {
            if let Ok(mut guard) = slot.lock() {
                *guard = None;
            }
        }
        // 订阅共享偏好缓存一并复位（set_subscription_shares_for_tests 布置）。
        *lock_shares() = None;
        let mut state = lock_state();
        state.status = EngineStatus::Absent;
        state.child = None;
        // serve_token 一并复位：并行的 serve_and_run 测试会把真令牌写进全局
        // STATE，model_bridge 的注入断言（期望回落 "magpie"）会被它污染。
        state.serve_token = None;
        if let Some(cache) = CATALOG.get() {
            if let Ok(mut guard) = cache.lock() {
                *guard = None;
            }
        }
        if let Some(cache) = QUOTA_CACHE.get() {
            if let Ok(mut guard) = cache.lock() {
                *guard = QuotaHistory::default();
            }
        }
        if let Some(map) = CODEX_ALIASES.get() {
            if let Ok(mut guard) = map.lock() {
                guard.clear();
            }
        }
    }
}

/// 安装测试缝（拿到串行锁直到句柄 drop）。仅本模块测试用；跨模块的引擎
/// 接线测试走 [`test_running`]。
#[cfg(test)]
fn install_test_seams(seams: Seams) -> TestHandle {
    let serial = TEST_SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let slot = SEAMS.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(seams);
    }
    TestHandle { _serial: serial }
}

/// 测试用「引擎必然 Absent」守卫：与 [`test_running`] 共享同一把串行锁。
/// 拿到守卫即没有 TestHandle 存活（其 Drop 已把状态归零），断言窗口内
/// `status()` 恒为 Absent——model_bridge 那些断言「引擎未运行」的测试用它
/// 杜绝并行测试的 Running 缝互踩。持锁期间不要调用 `test_running`（同一把
/// 锁，会自死锁）；需要中途切 Running 的测试先 `drop` 守卫。
#[cfg(test)]
pub(crate) fn test_absent_guard() -> std::sync::MutexGuard<'static, ()> {
    TEST_SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 便捷入口：把引擎摆成 Running + 指定目录缓存 + 对 model_bridge 可见
/// （model_bridge 的引擎接线测试用）。
#[cfg(test)]
pub(crate) fn test_running(catalog: Vec<String>) -> TestHandle {
    install_test_running(Seams {
        catalog: Some(catalog),
        bridge_visible: true,
        ..Seams::default()
    })
}

/// 测试专用：直接布置订阅共享偏好缓存（None = 复位回「未装载 = 四族全关」）。
/// 测试构建的 reload_subscription_shares 是 no-op（绝不读真实 model-library.json），
/// 想让目录里的 claude/codex/grok/gemini 行可见就调这个。TestHandle Drop 会复位。
#[cfg(test)]
pub(crate) fn set_subscription_shares_for_tests(shares: Option<&[(&str, bool)]>) {
    *lock_shares() = shares.map(|pairs| {
        pairs
            .iter()
            .filter(|(family, _)| SUBSCRIPTION_FAMILIES.contains(family))
            .map(|(family, flag)| (family.to_string(), *flag))
            .collect()
    });
}

/// [`test_running`] + CLI 捕获缝：别名组接线测试记录 magpie CLI 参数用。
#[cfg(test)]
pub(crate) fn test_running_with_cli(catalog: Vec<String>, cli: BoxCli) -> TestHandle {
    install_test_running(Seams {
        catalog: Some(catalog),
        bridge_visible: true,
        cli: Some(cli),
        ..Seams::default()
    })
}

/// test_running* 的共同落地：装缝 + 把状态摆成自拉 Running。
#[cfg(test)]
fn install_test_running(seams: Seams) -> TestHandle {
    let handle = install_test_seams(seams);
    let mut state = lock_state();
    state.status = EngineStatus::Running {
        port: 39999,
        version: Some("test".to_string()),
        reused: false,
    };
    state.child = None;
    handle
}

#[cfg(test)]
fn seams() -> Option<std::sync::MutexGuard<'static, Option<Seams>>> {
    let slot = SEAMS.get()?;
    slot.lock().ok()
}

#[cfg(test)]
fn test_engine_dir() -> Option<PathBuf> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.dir.clone()))
}

#[cfg(test)]
fn test_launch_hook() -> Option<BoxLaunch> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.launch.clone()))
}

#[cfg(test)]
fn test_health_hook() -> Option<BoxHealth> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.health.clone()))
}

#[cfg(test)]
fn test_reuse_hook() -> Option<BoxReuse> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.reuse.clone()))
}

#[cfg(test)]
fn test_bindings_hook() -> Option<BoxBindings> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.bindings.clone()))
}

#[cfg(test)]
fn test_register_hook() -> Option<BoxVoid> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.register.clone()))
}

#[cfg(test)]
fn test_cli_hook() -> Option<BoxCli> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.cli.clone()))
}

#[cfg(test)]
fn test_cli_capture_hook() -> Option<BoxCliCapture> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.cli_capture.clone()))
}

#[cfg(test)]
fn test_direct_http() -> bool {
    seams()
        .map(|guard| guard.as_ref().is_some_and(|s| s.direct_http))
        .unwrap_or(false)
}

#[cfg(test)]
fn test_release_plan() -> Option<Result<ReleasePlan, String>> {
    seams().and_then(|guard| {
        guard.as_ref().and_then(|s| {
            s.release.as_ref().map(|r| match r {
                Ok(plan) => Ok(plan.clone()),
                Err(error) => Err(error.clone()),
            })
        })
    })
}

#[cfg(test)]
fn test_catalog() -> Option<Vec<String>> {
    seams().and_then(|guard| guard.as_ref().and_then(|s| s.catalog.clone()))
}

// ─── 测试 ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    // ── 引擎形态偏好（逃生口）──

    fn pref_test_home(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "marionette-engine-pref-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn preference_roundtrip_and_failopen() {
        let home = pref_test_home("roundtrip");
        let file = home.join("engine-preference.json");
        *PREF_TEST_PATH.lock().unwrap() = Some(file.clone());
        // 无文件 → 默认 rust
        assert_eq!(preferred_engine(), EngineChoice::Rust);
        // 写坏内容 → 仍 rust（fail-open）
        std::fs::write(&file, "garbage!!").unwrap();
        assert_eq!(preferred_engine(), EngineChoice::Rust);
        // 写 magpie → 读回 magpie；再写回 rust
        set_preferred_engine(EngineChoice::Magpie).unwrap();
        assert_eq!(preferred_engine(), EngineChoice::Magpie);
        set_preferred_engine(EngineChoice::Rust).unwrap();
        assert_eq!(preferred_engine(), EngineChoice::Rust);
        // 大小写 / 空白容忍
        std::fs::write(&file, "  MAGPIE ").unwrap();
        assert_eq!(preferred_engine(), EngineChoice::Magpie);
        *PREF_TEST_PATH.lock().unwrap() = None;
        let _ = std::fs::remove_dir_all(&home);
    }

    use super::*;
    use std::fs;
    use std::net::TcpListener;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "marionette_test_engine_{tag}_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 一个单请求的假 HTTP 服务（端口探测 / 形状校验测试用）。
    fn serve_once(body: &'static str, content_type: &'static str) -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 1024];
                let _ = stream.read(&mut buffer);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(body.as_bytes());
            }
        });
        port
    }

    // ─── catalog ordering ────────────────────────────────────────────────────

    /// 2026-10-31 事故回归：孤儿收割判定。核心红线是 fail-open——只有
    /// 「名字 + 我们 engine 目录下的镜像 + 父进程已死」三证齐全才收。
    #[test]
    fn orphan_engine_reap_decision() {
        let dir = PathBuf::from(r"C:\Users\dev\.marionette\engine");
        fn alive(pids: &[u32]) -> impl Fn(u32) -> bool + '_ {
            move |p: u32| pids.contains(&p)
        }

        // 三证齐全 → 收。
        assert!(is_orphan_engine(
            "magpie.exe",
            r"C:\Users\dev\.marionette\engine\magpie.exe.30852.old",
            1234,
            &dir,
            &alive(&[100]),
        ));
        // bun 同理（镜像在 engine/data/cache/bun 下）。
        assert!(is_orphan_engine(
            "magpie-bun.exe",
            r"C:\Users\dev\.marionette\engine\data\cache\bun\1.4.4\magpie-bun.exe",
            1234,
            &dir,
            &alive(&[100]),
        ));
        // 父进程活着（我们自己的引擎父进程 = 本进程）→ 绝不收。
        assert!(!is_orphan_engine(
            "magpie.exe",
            r"C:\Users\dev\.marionette\engine\magpie.exe",
            1234,
            &dir,
            &alive(&[1234]),
        ));
        // 镜像在别处（用户自装的独立 magpie）→ 不收。
        assert!(!is_orphan_engine(
            "magpie.exe",
            r"D:\tools\magpie\magpie.exe",
            1234,
            &dir,
            &alive(&[100]),
        ));
        // 路径只是前缀相似但不在目录内 → 不收（目录边界带分隔符）。
        assert!(!is_orphan_engine(
            "magpie.exe",
            r"C:\Users\dev\.marionette\engine-other\magpie.exe",
            1234,
            &dir,
            &alive(&[100]),
        ));
        // 大小写不敏感（Windows 路径）。
        assert!(is_orphan_engine(
            "magpie.exe",
            r"c:\users\DEV\.marionette\ENGINE\MAGPIE.EXE",
            1234,
            &dir,
            &alive(&[100]),
        ));
        // 名字不认识 → 不收。
        assert!(!is_orphan_engine(
            "node.exe",
            r"C:\Users\dev\.marionette\engine\magpie.exe",
            1234,
            &dir,
            &alive(&[100]),
        ));
        // 父 PID 为 0（System Idle）→ 亲子关系不明，不收。
        assert!(!is_orphan_engine(
            "magpie.exe",
            r"C:\Users\dev\.marionette\engine\magpie.exe",
            0,
            &dir,
            &alive(&[]),
        ));
    }

    #[test]
    fn pay_per_use_models_sink_to_tail_stably() {
        // 2026-10-24 事故回归：auto/deepseek-v4-pro 顶在引擎目录首位 →
        // zcode personalModelIds/modelOrder 首位 → 新会话默认吃官方按量 key。
        // 按量条目必须沉底，其余条目保持引擎目录原序（稳定分区）。
        let ids = vec![
            "auto/deepseek-v4-pro",
            "auto/glm-5.1",
            "opencode-go/glm-5.3",
            "deepseek/deepseek-flash",
            "zhipu/glm-5.3",
            "opencode-go/deepseek-v4.1-flash",
        ];
        let sorted = pay_per_use_last(ids.into_iter().map(str::to_string).collect(), |id| {
            id.as_str()
        });
        assert_eq!(
            sorted,
            vec![
                "auto/glm-5.1".to_string(),
                "opencode-go/glm-5.3".to_string(),
                "zhipu/glm-5.3".to_string(),
                "opencode-go/deepseek-v4.1-flash".to_string(),
                "auto/deepseek-v4-pro".to_string(),
                "deepseek/deepseek-flash".to_string(),
            ]
        );
    }

    // ─── manifest ───────────────────────────────────────────────────────────

    #[test]
    fn manifest_roundtrips_and_corrupt_archives_instead_of_trusting() {
        let dir = temp_dir("manifest");
        assert_eq!(load_manifest_at(&dir), None, "没有文件 → 未安装");

        let manifest = EngineManifest {
            version: "0.1.1267".into(),
            sha256: sha256_hex(b"fake-exe").to_ascii_uppercase(),
            installed_at: "1".into(),
        };
        save_manifest_at(&dir, &manifest).unwrap();
        assert_eq!(load_manifest_at(&dir).unwrap().version, "0.1.1267");
        // sha 大小写不敏感（SHA256SUMS 可能是大写）。
        assert_eq!(
            load_manifest_at(&dir).unwrap().sha256,
            sha256_hex(b"fake-exe")
        );

        // 损坏 → 留档 + None（绝不当有效）。
        fs::write(manifest_path(&dir), "{\"version\":\"x\",\"sha256\":\"").unwrap();
        assert_eq!(load_manifest_at(&dir), None, "坏 JSON → 未安装");
        let archives: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with("manifest.corrupt-"))
            .collect();
        assert_eq!(archives.len(), 1, "应恰好留档一份: {archives:?}");

        // 缺字段的半截 manifest 同样不算数。
        fs::write(
            manifest_path(&dir),
            serde_json::to_string(&serde_json::json!({"version": "1", "sha256": ""})).unwrap(),
        )
        .unwrap();
        assert_eq!(load_manifest_at(&dir), None);

        fs::remove_dir_all(&dir).ok();
    }

    /// 在位校验：exe 字节与 manifest 的 sha 对得上才算安装（篡改即重下信号）。
    #[test]
    fn installed_check_verifies_exe_bytes_against_manifest() {
        let dir = temp_dir("installed");
        let bytes = b"this is definitely a magpie exe (fake)";
        fs::write(exe_path(&dir), bytes).unwrap();
        assert!(!is_installed_at(&dir), "没有 manifest → 不算安装");

        save_manifest_at(
            &dir,
            &EngineManifest {
                version: "v-test".into(),
                sha256: sha256_hex(bytes),
                installed_at: "1".into(),
            },
        )
        .unwrap();
        assert!(is_installed_at(&dir), "sha 对上 → 已安装");

        // 篡改一个字节 → 校验失败 → 视为未安装（下次启用重新下载）。
        fs::write(exe_path(&dir), b"this is definitely a magpie exE (fake)").unwrap();
        assert!(!is_installed_at(&dir));

        fs::remove_dir_all(&dir).ok();
    }

    /// 内嵌引擎落位安装：字节原样写盘 + `.portable` + manifest 记真实 sha
    /// （与下载路径共用 `is_installed_at` 的校验语义）；篡改即失效。
    #[test]
    fn embedded_install_roundtrips_and_verifies() {
        let dir = temp_dir("embedded");
        let payload = b"fake embedded magpie exe payload 0123456789";

        install_embedded_engine_at(payload, "0.1.9999", &dir).unwrap();
        assert_eq!(fs::read(exe_path(&dir)).unwrap(), payload);
        assert!(dir.join(".portable").exists(), "围栏标记必须一并落位");
        let manifest = load_manifest_at(&dir).unwrap();
        assert_eq!(manifest.version, "0.1.9999");
        assert_eq!(manifest.sha256, sha256_hex(payload));
        assert!(
            is_installed_at(&dir),
            "sha 对上 → 已安装（与下载路径同语义）"
        );

        // 种子判定：已完整安装 → 不重落位（即使用户版版本号 ≠ 内嵌）。
        assert!(
            !needs_embedded_seed(&dir),
            "已装好的本机引擎是权威，内嵌不得盖回"
        );

        // 篡改一个字节 → 校验失败 → 需要种子（有内嵌时）或下载路径。
        let mut tampered = payload.to_vec();
        tampered[0] ^= 0xff;
        fs::write(exe_path(&dir), tampered).unwrap();
        assert!(!is_installed_at(&dir));
        #[cfg(feature = "embedded-engine")]
        assert!(needs_embedded_seed(&dir), "损坏后才允许内嵌种子重落位");
        #[cfg(not(feature = "embedded-engine"))]
        assert!(!needs_embedded_seed(&dir), "无内嵌构建不走种子");

        fs::remove_dir_all(&dir).ok();
    }

    /// 目标被占用（Windows 上就是上一个实例还在跑的 magpie.exe，rename 报
    /// os error 5）时的备用路径：旧文件让位、新文件落位。用同名目录模拟第一次
    /// rename 失败（目录不会被文件 rename 覆盖）。
    #[test]
    fn replace_engine_exe_moves_a_blocked_target_aside() {
        let dir = temp_dir("replace-blocked");
        fs::create_dir_all(exe_path(&dir)).unwrap();
        let temp = dir.join("magpie.exe.123.extract");
        fs::write(&temp, b"new magpie payload").unwrap();

        replace_engine_exe(&temp, &dir).unwrap();
        assert_eq!(fs::read(exe_path(&dir)).unwrap(), b"new magpie payload");
        assert!(!temp.exists(), "临时文件必须已改名为正式 exe");

        let aside: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".old"))
            .collect();
        assert_eq!(aside.len(), 1, "旧文件应被挪到 .old 留档");

        fs::remove_dir_all(&dir).ok();
    }

    /// 默认构建不带内嵌引擎：解压分支永不触发，下载路径保持原样。
    #[cfg(not(feature = "embedded-engine"))]
    #[test]
    fn default_build_has_no_embedded_engine() {
        assert_eq!(embedded_version(), None);
        let dir = temp_dir("noembed");
        assert!(!needs_embedded_seed(&dir), "无内嵌构建恒不触发解压");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn needs_embedded_seed_only_when_missing_or_corrupt() {
        let dir = temp_dir("seed-policy");
        #[cfg(feature = "embedded-engine")]
        assert!(needs_embedded_seed(&dir), "空目录需要种子");
        #[cfg(not(feature = "embedded-engine"))]
        assert!(!needs_embedded_seed(&dir));

        // 用户自己更新到比内嵌更新的版本 → 粘住，不倒退。
        let payload = b"sticky user-updated magpie binary";
        install_embedded_engine_at(payload, "9.9.9", &dir).unwrap();
        assert!(!needs_embedded_seed(&dir), "更新版本的用户引擎粘住");
        fs::remove_dir_all(&dir).ok();
    }

    /// 种子只向前：本机旧版本被内嵌升级（重编后打开即最新），
    /// 用户从 GitHub 更新的更新版本保留。
    #[test]
    fn seed_moves_forward_but_never_downgrades() {
        assert!(seed_is_newer_than("0.1.1339", None), "没装 → 落位");
        assert!(
            seed_is_newer_than("0.1.1339", Some("0.1.1278")),
            "本机旧版本 → 升级到内嵌"
        );
        assert!(
            !seed_is_newer_than("0.1.1339", Some("0.1.1339")),
            "同版本 → 不动"
        );
        assert!(
            !seed_is_newer_than("0.1.1339", Some("0.1.1345")),
            "用户更新的版本 → 不倒推"
        );
        assert!(
            seed_is_newer_than("0.1.1339", Some("0.1.1339-beta.1")),
            "同号正式版高于预发布"
        );
    }

    /// 默认端口上别人家的 magpie：同版本或更新 → 复用；更旧 → 忽略，自己起。
    #[test]
    fn reuse_only_keeps_a_same_or_newer_foreign_engine() {
        assert!(
            reuse_foreign_engine(Some("v0.1.1339"), Some("0.1.1339")),
            "同版本 → 复用"
        );
        assert!(
            reuse_foreign_engine(Some("v0.1.1345"), Some("0.1.1339")),
            "更新的实例 → 复用"
        );
        assert!(
            !reuse_foreign_engine(Some("v0.1.1278"), Some("0.1.1339")),
            "旧实例 → 忽略（否则新构建显示旧版本）"
        );
        assert!(
            reuse_foreign_engine(None, Some("0.1.1339")),
            "版本未知 → 保持老语义复用"
        );
        assert!(
            reuse_foreign_engine(Some("v0.1.1278"), None),
            "无内嵌构建（开发态）→ 复用"
        );
    }

    /// 真实内嵌构建：本机装着旧引擎（0.1.1278）时必须前移，重编后打开即最新。
    #[cfg(feature = "embedded-engine")]
    #[test]
    fn embedded_seed_upgrades_an_older_installed_engine() {
        let dir = temp_dir("seed-upgrade");
        install_embedded_engine_at(b"old but intact magpie exe", "0.1.1278", &dir).unwrap();
        assert!(is_installed_at(&dir), "旧引擎本身是完整安装");
        assert!(
            needs_embedded_seed(&dir),
            "内嵌 {} 应升级 0.1.1278",
            embedded_version().unwrap()
        );
        fs::remove_dir_all(&dir).ok();
    }

    // ─── SHA256SUMS / 日志截断 ───────────────────────────────────────────────

    #[test]
    fn parses_sha256sums_entry_in_both_separator_forms() {
        let sha = "a".repeat(64);
        let text = format!(
            "{}  other-asset.tar.gz\n{} *{}\n{}  {}\n",
            "b".repeat(64),
            sha,
            ASSET_NAME,
            "c".repeat(64),
            ASSET_NAME
        );
        assert_eq!(
            parse_sums_entry(&text, ASSET_NAME).as_deref(),
            Some(sha.as_str())
        );
        // 大小写不敏感；缺资产 / 非 hex → None。
        assert_eq!(parse_sums_entry(&text, "magpie-cli-darwin-arm64"), None);
        assert_eq!(
            parse_sums_entry(&format!("zzz  {ASSET_NAME}"), ASSET_NAME),
            None
        );
        assert_eq!(parse_sums_entry("", ASSET_NAME), None);
    }

    #[test]
    fn log_lines_cap_at_char_boundary() {
        let cjk = "喜".repeat(80); // 3 bytes/char
        let capped = cap_at_char_boundary(&cjk, MAX_LOG_LINE);
        assert!(capped.len() <= MAX_LOG_LINE);
        assert!(capped.chars().all(|c| c == '喜'), "不能切出半个字符");
        let short = "abc";
        assert_eq!(cap_at_char_boundary(short, MAX_LOG_LINE), short);
    }

    // ─── 端口探测（真环回 + 假 HTTP 服务）────────────────────────────────────

    #[test]
    fn port_probe_detects_magpie_and_ignores_foreign_bodies() {
        let _seams = install_test_seams(Seams::default());
        // body 含 "magpie"（真网关的 info 端点形状）→ 复用 + 抠到 version。
        let port = serve_once(
            r#"{"name":"magpie","version":"0.1.1267"}"#,
            "application/json",
        );
        let version = probe_reuse_at(port).expect("应判定为 magpie 实例");
        assert_eq!(version.as_deref(), Some("0.1.1267"));

        // body 不含 "magpie"（3425 被别的服务占了）→ 不复用。
        let foreign = serve_once("<html>hello from some other app</html>", "text/html");
        assert!(probe_reuse_at(foreign).is_none());

        // 没人听 → 不复用。
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let closed = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(probe_reuse_at(closed).is_none());
    }

    #[test]
    fn free_port_scan_skips_bound_ports() {
        let _seams = install_test_seams(Seams::default());
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let bound = listener.local_addr().unwrap().port();
        // 从被占端口起扫 → 必须跳过它。
        let found = find_free_port_from(bound).expect("应找到空闲端口");
        assert_ne!(found, bound);
        // 找到的端口真的可以 bind。
        assert!(TcpListener::bind(("127.0.0.1", found)).is_ok());
    }

    // ─── 状态机（fake 拉起，不起真进程）─────────────────────────────────────

    /// 等状态进入终态（Running / Failed），超时 panic（防挂死测试）。
    fn wait_for_terminal(deadline_secs: u64) -> EngineStatus {
        let deadline = Instant::now() + Duration::from_secs(deadline_secs);
        loop {
            let snapshot = status();
            if matches!(
                snapshot,
                EngineStatus::Running { .. } | EngineStatus::Failed { .. }
            ) {
                return snapshot;
            }
            assert!(Instant::now() < deadline, "引擎状态卡在 {snapshot:?}");
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    /// 已安装（假 exe + 对得上的 sha）+ fake 拉起 + fake 健康 → enable 幂等地
    /// 到达 Running；重复 enable 不再拉起（launch 计数恒 1）。
    // 子进程形态专属（下载/落位/Downloading 态）：engine-rust 没有这条路径。
    #[cfg(not(engine_rust_active))]
    #[test]
    fn enable_reaches_running_and_is_idempotent() {
        let dir = temp_dir("idempotent");
        let bytes = b"fake magpie exe bytes for state machine test";
        fs::write(exe_path(&dir), bytes).unwrap();
        fs::write(dir.join(".portable"), b"").unwrap();
        save_manifest_at(
            &dir,
            &EngineManifest {
                version: "9.9.9".into(),
                sha256: sha256_hex(bytes),
                installed_at: "1".into(),
            },
        )
        .unwrap();
        let launches = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let launches_for_hook = launches.clone();
        let _seams = install_test_seams(Seams {
            dir: Some(dir.clone()),
            // 复用探测 mock 成「3425 上没有 magpie」，测试不依赖本机环境。
            reuse: Some(std::sync::Arc::new(|_| None)),
            launch: Some(std::sync::Arc::new(move |_port| {
                launches_for_hook.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })),
            health: Some(std::sync::Arc::new(|_| true)),
            register: Some(std::sync::Arc::new(|| {})),
            ..Seams::default()
        });

        let initial = enable().unwrap();
        assert!(matches!(initial, EngineStatus::Downloading { .. }));
        let reached = wait_for_terminal(5);
        let EngineStatus::Running {
            port,
            version,
            reused,
        } = reached
        else {
            panic!("应到达 Running，实际 {reached:?}");
        };
        assert!(!reused);
        assert_eq!(version.as_deref(), Some("9.9.9"));
        assert!(port >= DEFAULT_PORT);

        // 幂等：Running 时再 enable 不重复拉起。
        let again = enable().unwrap();
        assert!(matches!(again, EngineStatus::Running { .. }));
        assert_eq!(
            launches.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "重复 enable 不能再拉起 serve"
        );

        fs::remove_dir_all(&dir).ok();
    }

    /// 已安装引擎目录（假 exe + 对得上的 sha）——懒启动测试的公共夹具。
    fn installed_engine_dir(tag: &str) -> PathBuf {
        let dir = temp_dir(tag);
        let bytes = b"fake magpie exe bytes for lazy-start test";
        fs::write(exe_path(&dir), bytes).unwrap();
        fs::write(dir.join(".portable"), b"").unwrap();
        save_manifest_at(
            &dir,
            &EngineManifest {
                version: "9.9.9".into(),
                sha256: sha256_hex(bytes),
                installed_at: "1".into(),
            },
        )
        .unwrap();
        dir
    }

    /// 懒启动（2026-11-06）：无引擎绑定时启动期只落位/清障，绝不拉 serve。
    #[test]
    fn startup_lazy_without_bindings_places_but_never_serves() {
        let dir = installed_engine_dir("lazy-nobind");
        let launches = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hook = launches.clone();
        let _seams = install_test_seams(Seams {
            dir: Some(dir.clone()),
            reuse: Some(std::sync::Arc::new(|_| None)),
            launch: Some(std::sync::Arc::new(move |_port| {
                hook.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })),
            health: Some(std::sync::Arc::new(|_| true)),
            register: Some(std::sync::Arc::new(|| {})),
            ..Seams::default()
        });
        // 同步跑线程体（bindings=0）：状态留在 Absent，serve 从未被拉起。
        startup_lazy_run(&dir, 0);
        assert!(
            matches!(status(), EngineStatus::Absent),
            "无绑定时不能进入 serve 态: {:?}",
            status()
        );
        assert_eq!(
            launches.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "无绑定时不能 spawn serve"
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// 懒启动：有引擎绑定（老用户）时照常拉起——无感升级。
    #[test]
    fn startup_lazy_with_bindings_serves() {
        let dir = installed_engine_dir("lazy-bind");
        let _seams = install_test_seams(Seams {
            dir: Some(dir.clone()),
            reuse: Some(std::sync::Arc::new(|_| None)),
            launch: Some(std::sync::Arc::new(|_port| Ok(()))),
            health: Some(std::sync::Arc::new(|_| true)),
            register: Some(std::sync::Arc::new(|| {})),
            ..Seams::default()
        });
        startup_lazy_run(&dir, 1);
        let reached = wait_for_terminal(5);
        assert!(
            matches!(reached, EngineStatus::Running { .. }),
            "有绑定时应到 Running，实际 {reached:?}"
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// 目录磁盘缓存（懒启动配套）：live 非空时落盘；引擎停着时回放同一份
    /// id 清单（offline=true）——菜单的 marionette 组不随引擎睡眠消失。
    #[test]
    fn catalog_cache_round_trip_and_offline_replay() {
        let dir = temp_dir("catalog-cache");
        let _live = install_test_seams(Seams {
            dir: Some(dir.clone()),
            bridge_visible: true,
            catalog: Some(vec!["vendor/grok-4.7".into(), "glm/glm-5.3".into()]),
            ..Seams::default()
        });
        let (live_ids, offline) = catalog_direct_or_cached();
        assert!(!offline);
        assert_eq!(live_ids, vec!["vendor/grok-4.7", "glm/glm-5.3"]);
        assert!(
            dir.join("engine-catalog.json").exists(),
            "live 非空时应回写缓存文件"
        );
        drop(_live);
        // 引擎睡了（bridge_visible=false / 无 catalog 缝）：回放缓存。
        let _sleeping = install_test_seams(Seams {
            dir: Some(dir.clone()),
            ..Seams::default()
        });
        let (cached_ids, offline) = catalog_direct_or_cached();
        assert!(offline, "引擎不在时应标记离线目录");
        assert_eq!(cached_ids, live_ids, "离线回放的 id 清单应与 live 一致");
        fs::remove_dir_all(&dir).ok();
    }

    /// 产品决定（2026-11-06）：`auto/` 路由组与 `group/` 一并从引擎目录
    /// 隐藏；旧缓存文件里残留的 auto 行在读侧剥掉。
    #[test]
    fn catalog_direct_hides_auto_routing_groups() {
        let dir = temp_dir("no-auto");
        let _live = install_test_seams(Seams {
            dir: Some(dir.clone()),
            bridge_visible: true,
            // 注意行族用中性 vendor 名（alpha/beta）：claude/codex/grok/gemini
            // 前缀会先撞上订阅共享默认关过滤（见下一测试），两个特性各测各的。
            catalog: Some(vec![
                "auto/gpt-6-luna".into(),
                "auto/deepseek-v4-pro".into(),
                "group/auto-grok-4-7".into(),
                "alpha/gpt-6-luna".into(),
                "beta/grok-4.7".into(),
            ]),
            ..Seams::default()
        });
        let ids = catalog_direct();
        assert_eq!(ids, vec!["alpha/gpt-6-luna", "beta/grok-4.7"]);
        // live 回写缓存时也不带 auto。
        let (via_cache, offline) = catalog_direct_or_cached();
        assert!(!offline);
        assert_eq!(via_cache, ids);
        drop(_live);

        // 读侧：旧缓存文件里手工塞回一行 auto，读出来必须剥掉。
        let cache_body = serde_json::json!({
            "version": 1,
            "fetchedAt": "1",
            "rows": [
                { "id": "auto/gpt-6-luna", "contextWindow": 0, "maxOutput": 0, "images": false },
                { "id": "beta/grok-4.7", "contextWindow": 0, "maxOutput": 0, "images": false },
            ],
        });
        fs::write(dir.join("engine-catalog.json"), cache_body.to_string()).unwrap();
        let _sleeping = install_test_seams(Seams {
            dir: Some(dir.clone()),
            ..Seams::default()
        });
        let cached = cached_catalog_entries();
        assert_eq!(
            cached.into_iter().map(|row| row.id).collect::<Vec<_>>(),
            vec!["beta/grok-4.7".to_string()]
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// 订阅共享族（2026-11-22 产品定案）：四族默认不进 catalog_direct*（live
    /// 与缓存读两侧都剥），开启后放行；deepseek 等非订阅族不受影响。
    #[test]
    fn subscription_families_hidden_until_enabled() {
        let dir = temp_dir("sub-share");
        let _live = install_test_seams(Seams {
            dir: Some(dir.clone()),
            bridge_visible: true,
            catalog: Some(vec![
                "claude/claude-opus-5-5".into(),
                "codex/gpt-6-luna".into(),
                "grok/grok-4.7".into(),
                "gemini/gemini-3-pro".into(),
                "antigravity/gemini-3.1-pro-high".into(),
                "deepseek/deepseek-chat".into(),
                "glm/glm-5.3".into(),
            ]),
            ..Seams::default()
        });
        // 未装载偏好（= 用户没开过）→ 四族全剥，其余照旧（deepseek 照
        // pay_per_use_last 沉底）。
        let ids = catalog_direct();
        assert_eq!(ids, vec!["glm/glm-5.3", "deepseek/deepseek-chat"]);
        // live 回写缓存（or_cached 落盘）也不带族行；引擎停着回放同样剥。
        let (live_again, offline) = catalog_direct_or_cached();
        assert!(!offline);
        assert_eq!(live_again, ids);
        drop(_live);
        let _sleeping = install_test_seams(Seams {
            dir: Some(dir.clone()),
            ..Seams::default()
        });
        let (cached_ids, offline) = catalog_direct_or_cached();
        assert!(offline);
        assert_eq!(cached_ids, vec!["glm/glm-5.3", "deepseek/deepseek-chat"]);
        // 旧缓存文件里残留的族行（上一版写下的），读出来也必须剥。
        let cache_body = serde_json::json!({
            "version": 1,
            "fetchedAt": "1",
            "rows": [
                { "id": "claude/claude-opus-5-5", "contextWindow": 0, "maxOutput": 0, "images": false },
                { "id": "deepseek/deepseek-chat", "contextWindow": 0, "maxOutput": 0, "images": false },
            ],
        });
        fs::write(dir.join("engine-catalog.json"), cache_body.to_string()).unwrap();
        let cached = cached_catalog_entries();
        assert_eq!(
            cached.into_iter().map(|row| row.id).collect::<Vec<_>>(),
            vec!["deepseek/deepseek-chat".to_string()]
        );
        // 用户开启 claude + grok + gemini → 这三族回来（live 侧）。gemini 族在引擎里
        // 的来源 id 是 antigravity（Code Assist 桥）：关着时必须跟 gemini/ 一样被剥
        // （2026-11-26 前只认 gemini/ 前缀，antigravity 行绕过了这一族的开关）。
        drop(_sleeping);
        let _enabled = install_test_seams(Seams {
            dir: Some(dir.clone()),
            bridge_visible: true,
            catalog: Some(vec![
                "claude/claude-opus-5-5".into(),
                "codex/gpt-6-luna".into(),
                "grok/grok-4.7".into(),
                "antigravity/gemini-3.1-pro-high".into(),
                "deepseek/deepseek-chat".into(),
            ]),
            ..Seams::default()
        });
        set_subscription_shares_for_tests(Some(&[
            ("claude", true),
            ("grok", true),
            ("gemini", true),
        ]));
        let ids = catalog_direct();
        assert_eq!(
            ids,
            vec![
                "claude/claude-opus-5-5",
                "grok/grok-4.7",
                "antigravity/gemini-3.1-pro-high",
                "deepseek/deepseek-chat"
            ]
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// 引擎来源前缀 → 共享族：四个族名各归自己，antigravity 归 gemini（Antigravity 的
    /// Google 登录就是这一族），别的来源不是族。
    #[test]
    fn share_family_maps_the_antigravity_source_to_gemini() {
        for family in SUBSCRIPTION_FAMILIES {
            assert_eq!(share_family_of(family), Some(family));
        }
        assert_eq!(share_family_of("antigravity"), Some("gemini"));
        for other in ["deepseek", "zcode", "group", "auto", "", "claude-code"] {
            assert_eq!(share_family_of(other), None, "{other}");
        }
    }

    /// 订阅族的只读清单（模型设置里的订阅详情）：没登录任何一族时四个族都是空表、
    /// note 为空——命令要能在浏览器/桌面两端都安全回答，不 panic、不联网。
    #[cfg(engine_rust_active)]
    #[test]
    fn subscription_family_models_is_an_empty_map_when_nothing_is_signed_in() {
        let _guard = crate::engine_gateway::TEST_SANDBOX_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                // 四个模块的测试缝类型各异，逐个复位（mod.rs 的登录态测试同款）。
                *crate::engine_gateway::codex_account::TEST_SEAM
                    .lock()
                    .unwrap_or_else(|p| p.into_inner()) = None;
                *crate::engine_gateway::grok_account::TEST_SEAM
                    .lock()
                    .unwrap_or_else(|p| p.into_inner()) = None;
                *crate::engine_gateway::claude_account::TEST_SEAM
                    .lock()
                    .unwrap_or_else(|p| p.into_inner()) = None;
                *crate::engine_gateway::antigravity_account::TEST_SEAM
                    .lock()
                    .unwrap_or_else(|p| p.into_inner()) = None;
            }
        }
        let _reset = Reset;
        let body = subscription_family_models();
        for family in ["claude", "codex", "grok", "gemini"] {
            assert_eq!(body["families"][family], serde_json::json!([]), "{family}");
        }
        assert!(body["note"].is_null());
    }

    /// 同一把钥匙、同一个厂商主机被登记成两个 provider（预设 + 从 CLI 配置发现的
    /// 副本）：重复项给别名指回代表项，模型设置左列只显示一个来源。只读展示合并，
    /// providers.json 一个都不删。
    #[cfg(engine_rust_active)]
    #[test]
    fn provider_account_aliases_point_duplicates_at_the_preset_provider() {
        let dir = temp_dir("provider-alias");
        let _seams = install_test_seams(Seams {
            dir: Some(dir.clone()),
            ..Seams::default()
        });
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::write(
            dir.join("data").join("providers.json"),
            serde_json::json!({ "providers": [
                { "id": "deepseek", "name": "DeepSeek", "key": "sk-same", "chat": "https://api.deepseek.com/v1" },
                { "id": "source-aaa", "name": "deepseek.com", "key": "sk-same", "chat": "https://api.deepseek.com/v1" },
                { "id": "source-bbb", "name": "opencode.ai", "key": "sk-other", "chat": "https://opencode.ai/inference/go/v1" },
                { "id": "source-ccc", "name": "opencode.ai", "key": "sk-other", "anthropic": "https://opencode.ai/inference/go" },
                { "id": "other", "name": "Other", "key": "sk-else", "chat": "https://example.com/v1" },
            ]})
            .to_string(),
        )
        .unwrap();
        let aliases = provider_account_aliases(&[]);
        assert_eq!(
            aliases.get("engine:source-aaa").map(String::as_str),
            Some("engine:deepseek")
        );
        // 两个都带 `source-` 前缀、模型一样多 → id 字典序小的当代表；另一份指回来
        assert_eq!(
            aliases.get("engine:source-ccc").map(String::as_str),
            Some("engine:source-bbb")
        );
        assert!(!aliases.contains_key("engine:other"));
        assert!(!aliases.contains_key("engine:deepseek"));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 无网络（release 解析被 mock 成失败）→ 干净落 Failed 并留档，无残留
    /// 临时文件、状态不再 Downloading。
    // 子进程形态专属（下载/落位/Downloading 态）：engine-rust 没有这条路径。
    #[cfg(not(engine_rust_active))]
    #[test]
    fn enable_fails_cleanly_when_release_unreachable() {
        let dir = temp_dir("offline");
        let _seams = install_test_seams(Seams {
            dir: Some(dir.clone()),
            reuse: Some(std::sync::Arc::new(|_| None)),
            release: Some(Err("mock: 网络不可达".to_string())),
            ..Seams::default()
        });
        let initial = enable().unwrap();
        assert!(matches!(initial, EngineStatus::Downloading { .. }));
        let failed = wait_for_terminal(5);
        let EngineStatus::Failed { error } = &failed else {
            panic!("应 Failed，实际 {failed:?}");
        };
        assert!(error.contains("网络不可达"), "unexpected: {error}");
        // 干净失败：目录里没有下载残留。
        assert!(
            fs::read_dir(&dir).unwrap().next().is_none(),
            "失败路径不能留下载残留: {:?}",
            fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .map(|e| e.file_name())
                .collect::<Vec<_>>()
        );

        // Failed → 再 enable 可以重试（重新 claim）。
        let retry = enable().unwrap();
        assert!(matches!(retry, EngineStatus::Downloading { .. }));
        wait_for_terminal(5);
        fs::remove_dir_all(&dir).ok();
    }

    /// 下载校验失败路径（假 exe 字节 + 期望错 sha）：校验失败 → 删除重来一次
    /// → 仍失败 → Err。用本地 HTTP 服务当下载源 + 正确的 SHA256SUMS 语义。
    #[test]
    fn sha_mismatch_deletes_and_retries_then_fails() {
        let dir = temp_dir("shafail");
        // 下载走真实代码路径（含代理 agent）→ 测试缝切直连。
        let _seams = install_test_seams(Seams {
            direct_http: true,
            ..Seams::default()
        });
        let payload: &'static [u8] = Box::leak(vec![0x4d; 2 * 1024 * 1024].into_boxed_slice());
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            // 两次下载尝试各服务一次（Content-Length 让 total 有值）。
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buffer = [0u8; 1024];
                    let _ = stream.read(&mut buffer);
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(payload);
                }
            }
        });
        let plan = ReleasePlan {
            version: "0.0.0-test".into(),
            asset_url: format!("http://127.0.0.1:{port}/magpie.exe"),
            // 故意错的期望值 → 每次 sha 校验必失败。
            sha256: sha256_hex(b"not-the-real-bytes"),
        };
        let error = download_and_install(&plan, &dir).unwrap_err();
        assert!(error.contains("SHA256"), "unexpected: {error}");
        // 删除重来：目录里没有 magpie.exe / 残留临时文件。
        assert!(!exe_path(&dir).exists(), "校验失败的 exe 不能落位");
        let leftovers: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert!(leftovers.is_empty(), "失败路径要删干净: {leftovers:?}");
        fs::remove_dir_all(&dir).ok();
    }

    /// 健康检查的形状校验：200 + 合法目录 JSON → 健康；200 + HTML / 非 JSON →
    /// 不健康（B4.4：不能只看状态码）。
    #[test]
    fn health_check_requires_catalog_shape_not_just_200() {
        let _seams = install_test_seams(Seams::default());
        let good = serve_once(
            r#"{"object":"list","data":[{"id":"grok/grok-4.7"}]}"#,
            "application/json",
        );
        assert!(engine_healthy_at(good));
        let empty = serve_once(r#"{"object":"list","data":[]}"#, "application/json");
        assert!(engine_healthy_at(empty), "空目录（无订阅）也是健康");
        let html = serve_once(
            "<html><body>Cloudflare challenge</body></html>",
            "text/html",
        );
        assert!(!engine_healthy_at(html), "200 + HTML 不是引擎");
        let envelope = serve_once(r#"{"code":1000,"message":"denied"}"#, "application/json");
        assert!(!engine_healthy_at(envelope), "200 + 信封不是目录");
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let closed = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!engine_healthy_at(closed));
    }

    /// provider 名映射锚定（magpie presets.go 2026-10-16 核实）。
    #[test]
    fn magpie_provider_names_are_pinned() {
        assert_eq!(
            magpie_provider_for_preset("deepseek"),
            Some(("deepseek", ""))
        );
        assert_eq!(magpie_provider_for_preset("kimi"), Some(("moonshot", "")));
        // glm 的 key 是 Coding Plan key：不带 region=coding 会落到按量端点。
        assert_eq!(
            magpie_provider_for_preset("glm"),
            Some(("zhipu", "region=coding"))
        );
        assert_eq!(
            magpie_provider_for_preset("openrouter"),
            Some(("openrouter", ""))
        );
        assert_eq!(magpie_provider_for_preset("xai"), Some(("xai", "")));
        assert_eq!(
            magpie_provider_for_preset("opencode-go"),
            Some(("opencode-go", ""))
        );
        assert_eq!(magpie_provider_for_preset("unknown"), None);
    }

    /// 注册计划：key-plan 优先于同 provider 的扫描引用；未映射的引用跳过；
    /// glm 携带 region=coding 附加参数。
    #[test]
    fn registration_plan_prefers_key_plans_and_skips_unmapped() {
        let plan = registration_plan(
            &[("opencode-go".to_string(), "store-key".to_string())],
            &[
                ("opencode-go".to_string(), "ref-key".to_string()), // 同名：引用让位
                ("deepseek".to_string(), "ds-key".to_string()),     // 独立引用：保留
                ("anthropic".to_string(), "oauth-key".to_string()), // OAuth 引用：不注册
            ],
        );
        let names: Vec<&str> = plan.iter().map(|(n, _, _)| *n).collect();
        assert_eq!(names, vec!["opencode-go", "deepseek"]);
        assert_eq!(plan[0].1, "store-key");
        assert_eq!(plan[1].1, "ds-key");

        let glm = registration_plan(&[("glm".to_string(), "g".to_string())], &[]);
        assert_eq!(glm[0].0, "zhipu");
        assert_eq!(glm[0].2, "region=coding");
    }

    #[test]
    fn seed_cli_passthrough_allows_provider_group_and_models() {
        assert!(seed_cli_passthrough(&["provider", "add"]));
        assert!(seed_cli_passthrough(&["provider", "set", "x", "key=k"]));
        assert!(seed_cli_passthrough(&["group", "add"]));
        assert!(seed_cli_passthrough(&["models"]));
        assert!(!seed_cli_passthrough(&["quota"]));
        assert!(!seed_cli_passthrough(&["serve"]));
        assert!(!seed_cli_passthrough(&[]));
    }

    /// 自定义来源的模型清单（2026-11-26）：只有手动来源 + 非空清单才钉；空清单
    /// 绝不发 `models=`（引擎读成「一个都不暴露」）；发现来源一律 live。
    #[test]
    fn manual_source_models_are_pinned_and_everything_else_stays_live() {
        let ids = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // 发现来源即使带着模型清单也 live（中转上新模型自动进目录）。
        assert_eq!(pinned_models_pair(false, &ids(&["a", "b"])), None);
        // 手动来源留空 = live。
        assert_eq!(pinned_models_pair(true, &ids(&[])), None);
        assert_eq!(pinned_models_pair(true, &ids(&["  ", ""])), None);
        // 手动来源填了 ID = 钉死（保序、去空白；旧数据里的逗号条目被丢掉而不是撑破注册对）。
        assert_eq!(
            pinned_models_pair(true, &ids(&["a", " b "])),
            Some("models=a,b".to_string())
        );
        assert_eq!(pinned_models_pair(true, &ids(&["a,b"])), None);
    }

    /// 注册对账：账本减去本次计划 = 引擎侧应回收的名字；计划里的不动。
    #[test]
    fn reconcile_removals_only_reclaims_ledger_names_missing_from_the_plan() {
        let ledger = vec![
            "opencode-go".to_string(),
            "deepseek".to_string(),
            "moonshot".to_string(),
        ];
        let plan = vec!["opencode-go", "xai"];
        assert_eq!(
            reconcile_removals(&ledger, &plan),
            vec!["deepseek", "moonshot"]
        );
        // 空计划 → 全回收（用户删光了 key）。
        assert_eq!(reconcile_removals(&ledger, &[]), ledger);
        // 空账本 → 无事可做。
        assert!(reconcile_removals(&[], &plan).is_empty());
    }

    /// 账本读写 roundtrip；损坏文件按空账本处理（绝不动引擎状态）。
    /// 2026-10-31 起 save 落盘前去重+排序（register 的 kept_ledger 会每轮
    /// +1 条同名重复，实测 opencode-go 累积 41 份）——roundtrip 断言跟着
    /// 改成排序序，并补一条去重断言。
    #[test]
    fn registered_ledger_roundtrips_and_tolerates_corruption() {
        let dir = temp_dir("ledger");
        let path = dir.join("registered-providers.json");
        assert!(load_registered_ledger(&path).is_empty(), "缺文件 → 空账本");
        save_registered_ledger(
            &path,
            &[
                "opencode-go".to_string(),
                "deepseek".to_string(),
                "opencode-go".to_string(),
                "opencode-go".to_string(),
            ],
        );
        assert_eq!(
            load_registered_ledger(&path),
            vec!["deepseek".to_string(), "opencode-go".to_string()],
            "重复条目落盘时合并（历史脏账本下一次保存自愈）"
        );
        std::fs::write(&path, "{not json").unwrap();
        assert!(load_registered_ledger(&path).is_empty(), "坏文件 → 空账本");
        assert!(
            !path.with_extension("json.tmp").exists(),
            "临时文件已 rename 走"
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// `magpie quota --json` 解析：实机形状（2026-10-17 实测）→ 条目与窗口；
    /// 缺字段容忍、坏形状 → 空表。
    #[test]
    fn quota_json_parses_the_measured_shape_and_tolerates_junk() {
        let json = r#"[
  {"provider":"grok","name":"Grok (SuperGrok)","kind":"subscription",
   "user":"user@example.com",
   "windows":[{"name":"7 days","used":68,"remaining":32,
               "resetsAt":"2026-10-17T12:09:03.3069Z","holdsWhy":"log"}],
   "readAt":"2026-10-17T00:10:27.7158835+09:00"},
  {"provider":"codex","name":"Codex","plan":"free",
   "windows":[{"name":"30 days","used":0,"remaining":100}]}
]"#;
        let entries = parse_quota_json(json);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].provider, "grok");
        assert_eq!(entries[0].user.as_deref(), Some("user@example.com"));
        assert_eq!(entries[0].plan, None);
        assert_eq!(entries[0].windows[0].used, Some(68.0));
        assert_eq!(entries[0].windows[0].remaining, Some(32.0));
        assert!(entries[0].windows[0].resets_at.is_some());
        // 第二条无 user、无 resetsAt —— 全部容忍。
        assert_eq!(entries[1].user, None);
        assert_eq!(entries[1].plan.as_deref(), Some("free"));
        assert_eq!(entries[1].windows[0].resets_at, None);

        assert!(parse_quota_json("not json").is_empty());
        assert!(parse_quota_json("{}").is_empty());
        assert!(
            parse_quota_json(r#"[{"windows":[]}]"#).is_empty(),
            "无 provider 的条目跳过"
        );

        // 网关 GET /v1/magpie/quotas 包一层 {object,data}（2026-10-18 实测）。
        let wrapped = r#"{"object":"list","data":[
          {"provider":"grok","name":"Grok (SuperGrok)","kind":"subscription",
           "user":"user@example.com",
           "windows":[{"name":"7 days","used":0,"remaining":100,
                       "resetsAt":"2026-10-24T12:09:03.306Z"}]},
          {"provider":"deepseek","name":"DeepSeek","kind":"balance","balance":"12.50",
           "windows":[]}
        ]}"#;
        let wrapped_entries = parse_quota_json(wrapped);
        assert_eq!(wrapped_entries.len(), 2);
        assert_eq!(wrapped_entries[0].windows[0].used, Some(0.0));
        assert_eq!(wrapped_entries[1].balance.as_deref(), Some("12.50"));
        assert!(wrapped_entries[1].windows.is_empty());
        assert!(wrapped_entries[1].aliases.is_empty());

        let merged = parse_quota_json(
            r#"[{"provider":"opencode-go","windows":[],"aliases":["source-a","source-b"]}]"#,
        );
        assert_eq!(merged[0].aliases, vec!["source-a", "source-b"]);
    }

    /// serve-token.txt（2026-11-22 安全批）：首跑铸造 48-hex 落盘，二跑复读
    /// 同一枚（引擎回收再唤醒不换令牌），坏文件（截断/非 hex）重铸。
    /// 只在 Rust SKU 下成立——回退 SKU 的 `ensure_serve_token` 给的是占位。
    #[cfg(engine_rust_active)]
    #[test]
    fn serve_token_is_persistent_and_revalidated() {
        let dir = temp_dir("serve-token");
        let first = ensure_serve_token(&dir);
        assert_eq!(first.len(), 48, "48 hex chars");
        assert!(first.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(
            fs::read_to_string(dir.join("serve-token.txt"))
                .unwrap()
                .trim(),
            first,
            "minted token must be persisted"
        );
        assert_eq!(
            ensure_serve_token(&dir),
            first,
            "second run reuses the same token"
        );
        fs::write(dir.join("serve-token.txt"), "not-hex-short").unwrap();
        let second = ensure_serve_token(&dir);
        assert_eq!(second.len(), 48);
        assert_ne!(second, first, "corrupt token file is re-minted");
        // 状态访问器：None 回落 ENGINE_TOKEN（magpie 形态/未拉起）。
        assert_eq!(gateway_token(), ENGINE_TOKEN);
        let _ = fs::remove_dir_all(&dir);
    }

    /// npm 装出来的三件套（sh / .cmd / exe）+ 带空格和中文的路径：给网关的必须是 exe。
    #[cfg(all(engine_rust_active, target_os = "windows"))]
    #[test]
    fn gateway_resolver_skips_the_sh_shim() {
        let root = std::env::temp_dir().join(format!("marionette-shim-{}", std::process::id()));
        let dir = root.join("John Smith 张三");
        let bin = dir.join(r"node_modules\@anthropic-ai\claude-code\bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("claude.exe"), b"stub").unwrap();
        std::fs::write(dir.join("claude"), "#!/bin/sh\n").unwrap();
        std::fs::write(
            dir.join("claude.cmd"),
            "@ECHO off\r\n\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"   %*\r\n",
        )
        .unwrap();

        for entry in ["claude", "claude.cmd"] {
            let (program, prefix) =
                resolve_for_gateway(dir.join(entry).to_str().unwrap()).expect("resolved");
            assert!(
                program.ends_with(r"claude-code\bin\claude.exe"),
                "{entry} -> {program}"
            );
            assert!(program.contains("John Smith 张三"), "{program}");
            assert!(prefix.is_empty());
        }

        // 解不出 exe 的包装脚本：交脚本本身，不交 cmd /S /C。
        std::fs::write(dir.join("wrapped.cmd"), "@echo hi\r\n").unwrap();
        let (program, prefix) =
            resolve_for_gateway(dir.join("wrapped.cmd").to_str().unwrap()).expect("resolved");
        assert!(program.ends_with("wrapped.cmd"), "{program}");
        assert!(prefix.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 引擎绑定计数（空闲回收的「有人在用」判据）：只数 entryId=engine 的；
    /// 坏文件/缺文件按 0（宁可不回收也不误杀）。
    #[test]
    fn engine_binding_count_reads_only_engine_selections() {
        let dir = temp_dir("bindcount");
        let path = dir.join("bridge-bindings.json");
        assert_eq!(engine_binding_count_at(&path), 0, "缺文件 → 0");

        std::fs::write(
            &path,
            r#"{"version":1,"bindings":{
                 "s1":{"entryId":"engine","modelId":"grok/grok-4.7"},
                 "s2":{"entryId":"engine","modelId":"opencode-go/glm-5.3"},
                 "s3":{"entryId":"opencode-go","modelId":"glm-5.3"},
                 "s4":{"entryId":"opencode/deepseek","modelId":"deepseek-v4-pro"}
               }}"#,
        )
        .unwrap();
        assert_eq!(engine_binding_count_at(&path), 2);

        std::fs::write(&path, "{corrupt").unwrap();
        assert_eq!(
            engine_binding_count_at(&path),
            0,
            "坏文件 → 0（不误判有人在用）"
        );

        fs::remove_dir_all(&dir).ok();
    }

    /// 手动停止：自拉 Running → Absent；非 Running 时幂等 no-op。
    #[test]
    fn manual_stop_clears_running_state() {
        let _engine = crate::engine::test_running(vec!["grok/grok-4.7".to_string()]);
        assert!(matches!(
            crate::engine::status(),
            EngineStatus::Running { .. }
        ));
        stop();
        assert!(matches!(crate::engine::status(), EngineStatus::Absent));
        stop();
        assert!(matches!(crate::engine::status(), EngineStatus::Absent));
    }

    // ─── codex 内建名 → 路由组别名（M2 收官；CLI 由测试缝记录）──────────────

    /// CLI 录制器：每次 magpie CLI 调用的参数 + 一个可选的应答注入。
    struct CliRecorder {
        calls: std::sync::Arc<std::sync::Mutex<Vec<Vec<String>>>>,
        _engine: TestHandle,
    }

    impl CliRecorder {
        /// 引擎摆成自拉 Running + CLI 缝记录所有调用（默认全部成功）。
        fn install(catalog: Vec<String>) -> Self {
            let calls: std::sync::Arc<std::sync::Mutex<Vec<Vec<String>>>> =
                std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
            let recorder = calls.clone();
            let engine = test_running_with_cli(
                catalog,
                std::sync::Arc::new(move |args| {
                    recorder
                        .lock()
                        .unwrap()
                        .push(args.iter().map(|s| s.to_string()).collect());
                    Ok(())
                }),
            );
            Self {
                calls,
                _engine: engine,
            }
        }

        fn calls(&self) -> Vec<Vec<String>> {
            self.calls.lock().unwrap().clone()
        }
    }

    /// 组处方逐字段锚定（magpie groups_cli.go 2026-10-16 核实）：
    /// `group add "Marionette <内建名>" models=<引擎模型> id=<内建名> pick=<引擎模型>`
    /// —— id 命中 GroupFor 的裸名首查，pick 自带 manual 路由；幂等重放零 CLI。
    #[test]
    fn codex_alias_group_add_uses_the_prescribed_shape() {
        let cli = CliRecorder::install(Vec::new());
        codex_alias_sync("s1", "gpt-5.2-codex", "grok/grok-4.7");
        assert_eq!(
            cli.calls(),
            vec![vec![
                "group",
                "add",
                "Marionette gpt-5.2-codex",
                "models=grok/grok-4.7",
                "id=gpt-5.2-codex",
                "pick=grok/grok-4.7",
            ]]
        );
        // 同会话同内建名同模型：快速路径，不再拉 CLI。
        codex_alias_sync("s1", "gpt-5.2-codex", "grok/grok-4.7");
        assert_eq!(cli.calls().len(), 1);
        // 同名不同引擎模型（换绑）：重跑 add（pick 换人）。
        codex_alias_sync("s1", "gpt-5.2-codex", "kimi/k2.6");
        assert_eq!(cli.calls().len(), 2);
    }

    #[test]
    fn codex_alias_peels_effort_suffix_before_group_id() {
        assert_eq!(
            peel_combined_model_id("gpt-5.6-luna[xhigh]"),
            "gpt-5.6-luna"
        );
        assert_eq!(codex_group_id("gpt-5.6-luna[xhigh]"), None);
        assert_eq!(codex_group_id("gpt-5.6-luna"), Some("gpt-5.6-luna".into()));
        let cli = CliRecorder::install(Vec::new());
        codex_alias_sync("s1", "gpt-5.6-luna[xhigh]", "codex/gpt-6.1-terra");
        let add = &cli.calls()[0];
        assert!(add.iter().any(|a| a == "id=gpt-5.6-luna"), "{add:?}");
        assert!(
            add.iter().any(|a| a == "pick=codex/gpt-6.1-terra:xhigh"),
            "share pick must pin Codex effort on the magpie member: {add:?}"
        );
        assert!(add.iter().any(|a| a == "models=codex/gpt-6.1-terra:xhigh"));
    }

    /// The pre-prompt gate only believes in groups this process actually wrote:
    /// a stale/absent entry must read as "not in place" so the send is refused
    /// instead of falling back to the built-in provider.
    #[test]
    fn codex_alias_in_place_tracks_the_synced_group() {
        let _cli = CliRecorder::install(Vec::new());
        assert!(!codex_alias_in_place(
            "alias-gate-s1",
            "gpt-5.2-codex",
            "deepseek/deepseek-v4.1"
        ));
        codex_alias_sync("alias-gate-s1", "gpt-5.2-codex", "deepseek/deepseek-v4.1");
        assert!(codex_alias_in_place(
            "alias-gate-s1",
            "gpt-5.2-codex",
            "deepseek/deepseek-v4.1"
        ));
        // The effort suffix is peeled for the group id and kept on the member,
        // so a mismatch there must not count as "in place".
        assert!(!codex_alias_in_place(
            "alias-gate-s1",
            "gpt-5.2-codex[xhigh]",
            "deepseek/deepseek-v4.1"
        ));
        codex_alias_sync(
            "alias-gate-s1",
            "gpt-5.2-codex[xhigh]",
            "deepseek/deepseek-v4.1",
        );
        assert!(codex_alias_in_place(
            "alias-gate-s1",
            "gpt-5.2-codex[xhigh]",
            "deepseek/deepseek-v4.1"
        ));
        codex_alias_clear("alias-gate-s1");
        assert!(!codex_alias_in_place(
            "alias-gate-s1",
            "gpt-5.2-codex[xhigh]",
            "deepseek/deepseek-v4.1"
        ));
    }

    #[test]
    fn with_member_effort_keeps_account_pin_last() {
        assert_eq!(
            with_member_effort("codex/gpt-6.1-terra#team@example.com", Some("xhigh")),
            "codex/gpt-6.1-terra:xhigh#team@example.com"
        );
        assert_eq!(
            with_member_effort("codex/gpt-6.1-terra:high#team@example.com", Some("max")),
            "codex/gpt-6.1-terra:max#team@example.com"
        );
    }

    #[test]
    fn with_member_effort_pins_and_replaces() {
        assert_eq!(
            with_member_effort("codex/gpt-6.1-terra", Some("xhigh")),
            "codex/gpt-6.1-terra:xhigh"
        );
        assert_eq!(
            with_member_effort("codex/gpt-6.1-terra:high", Some("max")),
            "codex/gpt-6.1-terra:max"
        );
        assert_eq!(
            with_member_effort("codex/gpt-6.1-terra:xhigh", None),
            "codex/gpt-6.1-terra:xhigh"
        );
        assert_eq!(
            with_member_effort("openrouter/deepseek-r1:free", Some("high")),
            "openrouter/deepseek-r1:free:high"
        );
    }

    /// 模型 id 自身以档位词结尾（ollama tag `xxx:high`）：目录里有这个
    /// 完整 id → 后缀是 id 本体，不被误剥误换（2026-11-13 全量审计批）；
    /// 目录没有 → 维持旧语义（剥换钉缀）。
    #[test]
    fn with_member_effort_catalogued_protects_tag_suffix() {
        let _engine = test_running(vec!["source-x/deepseek-v4.1-flash:high".to_string()]);
        assert_eq!(
            with_member_effort_catalogued("source-x/deepseek-v4.1-flash:high", Some("max")),
            "source-x/deepseek-v4.1-flash:high",
            "目录里的完整 tag id 原样保留，档位钉缀放弃"
        );
        assert_eq!(
            with_member_effort_catalogued("codex/gpt-6.1-terra", Some("xhigh")),
            "codex/gpt-6.1-terra:xhigh",
            "无撞车 id 照常钉缀"
        );
    }

    #[test]
    fn codex_alias_add_falls_back_to_set_when_group_exists() {
        let calls: std::sync::Arc<std::sync::Mutex<Vec<Vec<String>>>> =
            std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorder = calls.clone();
        let _engine = test_running_with_cli(
            Vec::new(),
            std::sync::Arc::new(move |args| {
                recorder
                    .lock()
                    .unwrap()
                    .push(args.iter().map(|s| s.to_string()).collect());
                if args.first().copied() == Some("group") && args.get(1).copied() == Some("add") {
                    return Err("there is a group gpt-5.6-luna already".into());
                }
                Ok(())
            }),
        );
        codex_alias_sync("s1", "gpt-5.6-luna", "codex/gpt-6.1-terra:xhigh");
        let got = calls.lock().unwrap().clone();
        assert_eq!(got[0][..2], ["group".to_string(), "add".to_string()]);
        assert_eq!(
            got[1],
            vec![
                "group".to_string(),
                "set".to_string(),
                "gpt-5.6-luna".to_string(),
                "models=codex/gpt-6.1-terra:xhigh".to_string(),
                "pick=codex/gpt-6.1-terra:xhigh".to_string(),
            ]
        );
    }

    /// codex 原生切模型：新内建名建组，旧组无人引用即删（模型名不再 404）。
    #[test]
    fn codex_alias_switch_removes_the_old_group() {
        let cli = CliRecorder::install(Vec::new());
        codex_alias_sync("s1", "gpt-5.2-codex", "grok/grok-4.7");
        codex_alias_sync("s1", "gpt-5.1-codex", "grok/grok-4.7");
        let calls = cli.calls();
        assert_eq!(calls[0][..2], ["group".to_string(), "add".to_string()]);
        assert_eq!(calls[1][..2], ["group".to_string(), "add".to_string()]);
        assert_eq!(
            calls[2],
            vec![
                "group".to_string(),
                "rm".to_string(),
                "gpt-5.2-codex".to_string()
            ]
        );
    }

    /// 共享名空间：两个会话别名同一个内建名 → 先解绑的保留组（后者还在
    /// 用），最后一个解绑才删。
    #[test]
    fn codex_alias_clear_respects_shared_groups() {
        let cli = CliRecorder::install(Vec::new());
        codex_alias_sync("s1", "gpt-5.2-codex", "grok/grok-4.7");
        codex_alias_sync("s2", "gpt-5.2-codex", "kimi/k2.6");
        assert_eq!(cli.calls().len(), 2, "两次 add，无删除");
        codex_alias_clear("s1");
        assert_eq!(cli.calls().len(), 2, "s2 还在用同名组，s1 解绑不能删");
        codex_alias_clear("s2");
        let calls = cli.calls();
        assert_eq!(
            calls[2],
            vec![
                "group".to_string(),
                "rm".to_string(),
                "gpt-5.2-codex".to_string()
            ],
            "最后一个引用者解绑时删组"
        );
        // 无登记的会话清别名：no-op。
        codex_alias_clear("s-unknown");
        assert_eq!(cli.calls().len(), 3);
    }

    /// 复用实例 / 引擎没跑：别名静默跳过（组写不进别人的状态；留痕走
    /// debug_log，不进 CLI）。
    #[test]
    fn codex_alias_skipped_on_reused_or_stopped_engine() {
        let cli = CliRecorder::install(Vec::new());
        // 引擎自拉 Running（CLIRecorder 装的）→ 正常；然后改成 reused。
        codex_alias_sync("s1", "gpt-5.2-codex", "grok/grok-4.7");
        assert_eq!(cli.calls().len(), 1);
        {
            let mut state = lock_state();
            state.status = EngineStatus::Running {
                port: 3425,
                version: None,
                reused: true,
            };
        }
        codex_alias_sync("s2", "gpt-5.1-codex", "grok/grok-4.7");
        assert_eq!(cli.calls().len(), 1, "reused 实例不能写组");
        {
            let mut state = lock_state();
            state.status = EngineStatus::Absent;
        }
        codex_alias_sync("s3", "gpt-5.1-codex", "grok/grok-4.7");
        assert_eq!(cli.calls().len(), 1, "引擎没跑同样跳过");
    }

    /// 组 id 规则对齐 magpie CLI 校验：大写防御性归一，空名 / 非法字符拒绝
    /// （不拉 CLI、不进表）。
    #[test]
    fn codex_alias_validates_group_ids() {
        let cli = CliRecorder::install(Vec::new());
        // 大写内建名：归一成小写后建组（codex 实际全小写，防御路径）。
        codex_alias_sync("s1", "GPT-5.2-CODEX", "grok/grok-4.7");
        assert!(cli.calls()[0].contains(&"id=gpt-5.2-codex".to_string()));
        // 非法字符（空格 / 斜杠）与空名：拒绝。
        codex_alias_sync("s2", "gpt 5", "m");
        codex_alias_sync("s3", "provider/model", "m");
        codex_alias_sync("s4", "  ", "m");
        assert_eq!(cli.calls().len(), 1);
    }
}
