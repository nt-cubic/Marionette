//! 跨 agent 共享记忆 — Marionette 的基础功能（2026-10-19 起）。
//!
//! 保留历史全局 memory.json；项目、分组与新导入的 Claude 项目记忆写到独立
//! 的私有 scoped.toml，老版本无法把它们误当成全局记忆。首个正常请求按身份、
//! 预算和相关性取舍。员工自己的工作记忆由 chief 单独管理。
//!
//! 启动同步：打开应用 / 拉记忆面板时，自动把各家引擎的**用户级**全局记忆
//! 收成可勾选条目：全局指令文件（`~/.claude/CLAUDE.md`、`~/.zcode/AGENTS.md`
//! 等）+ agent 自攒的自动记忆（Claude `~/.claude/projects/*/memory/`、
//! Grok `~/.grok/memory-v2/`、Codex `~/.codex/memories/`）。路径考证见
//! `docs/research/research-agent-memory-locations.md`；阵容对齐 agent_registry（gemini
//! 已下架；dsh/pi 无全局记忆文件；hermes 2026-11-09 全量移除）。项目级 AGENTS.md/CLAUDE.md 不收：
//! 各引擎在会话里原生就读项目文件。
//!
//! 蒸馏：先在本机预览用户消息和助手回复。用户确认后只提交编辑后的文字给
//! 本机网关中选定的模型，草稿另行确认后落库（source=session）。
//! 用 ureq（见 http_client.rs；Cargo.toml 禁 reqwest/tokio）。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) mod distill;
mod packing;
mod scopes;
mod search;
pub(crate) use packing::MemoryCard;

static ENTRY_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Previous {
    pub title: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous: Option<Previous>,
    pub id: String,
    /// manual | claude | claude-auto | codex | codex-mem | grok | opencode | zcode | session
    pub source: String,
    pub title: String,
    pub text: String,
    pub enabled: bool,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_mtime_ms: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStore {
    pub version: u32,
    pub enabled: bool,
    pub entries: Vec<MemoryEntry>,
}

impl MemoryStore {
    pub fn fresh() -> Self {
        Self {
            version: 1,
            enabled: true,
            entries: Vec::new(),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn next_entry_id() -> String {
    format!(
        "m{}-{}",
        now_ms(),
        ENTRY_COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

pub fn mark_updated(entry: &mut MemoryEntry) {
    entry.updated_at_ms = now_ms().max(entry.updated_at_ms.saturating_add(1));
}

pub fn new_entry(
    source: &str,
    title: &str,
    text: &str,
    origin_path: Option<String>,
    origin_mtime_ms: Option<u64>,
) -> MemoryEntry {
    let now = now_ms();
    MemoryEntry {
        id: next_entry_id(),
        project_id: None,
        space_id: None,
        previous: None,
        pinned: false,
        source: source.to_string(),
        title: title.trim().to_string(),
        text: text.trim_end().to_string(),
        enabled: true,
        created_at_ms: now,
        updated_at_ms: now,
        origin_path,
        origin_mtime_ms,
    }
}

// ── 存取（真实家目录的薄封装；测试用 *_at 纯函数） ─────────────────────

fn store_path() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(
        PathBuf::from(home)
            .join(".marionette")
            .join("memory")
            .join("memory.json"),
    )
}

// Memory edits, toggles, auto-imports and concurrent windows must each
// start from the latest successful version. No network work under this lock.
static MEMORY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn load_at(path: &Path) -> Result<MemoryStore, String> {
    let read_error = |e: std::io::Error| crate::ts!(
        "读取共享记忆失败，保留了原文件。{e}",
        "Could not read shared memory. The file was left intact. {e}"
    );
    let parse = |bytes: &[u8]| -> Result<MemoryStore, String> {
        let store: MemoryStore = serde_json::from_slice(bytes).map_err(|e| crate::ts!(
            "共享记忆格式有误，保留了原文件。{e}",
            "Invalid shared memory file. The original was left intact. {e}"
        ))?;
        if store.version != 1 {
            return Err(crate::ts!("暂不支持这份记忆文件的版本", "Unsupported shared memory version"));
        }
        Ok(store)
    };
    Ok(crate::storage::read_private_record(path, parse, read_error)?
        .unwrap_or_else(MemoryStore::fresh))
}

fn save_at(path: &Path, store: &MemoryStore) -> Result<(), String> {
    let body = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    crate::storage::write_private_record(path, &body).map_err(|error| crate::ts!(
        "未能保存共享记忆，保留了原文件。{error}",
        "Could not save shared memory. The original was left intact. {error}"
    ))
}

fn memory_path() -> Result<PathBuf, String> {
    store_path().ok_or_else(|| crate::ts!(
        "无法定位用户目录（USERPROFILE/HOME 均缺失）",
        "Could not locate the user directory (neither USERPROFILE nor HOME is set)"
    ))
}

fn change_at<T>(
    path: &Path,
    change: impl FnOnce(&mut MemoryStore) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = MEMORY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut store = load_at(path)?;
    let value = change(&mut store)?;
    save_at(path, &store)?;
    Ok(value)
}

pub fn change<T>(id: &str, change: impl FnOnce(&mut MemoryStore) -> Result<T, String>) -> Result<T, String> {
    let path = memory_path()?;
    if scopes::local_id(id) {
        scopes::change(&path, change)
    } else {
        change_at(&path, change)
    }
}

impl MemoryEntry {
    pub fn set_scope(&mut self, project: Option<String>, space: Option<String>) {
        if project.is_some() {
            let level = if space.is_some() { "space" } else { "project" };
            self.id = format!("scoped-{level}-{}", self.id);
        }
        self.project_id = project;
        self.space_id = space;
    }

    pub fn revise(&mut self, title: String, text: String) -> Result<(), String> {
        if text.trim().is_empty() {
            return Err(crate::ts!("请填写记忆内容。", "Enter a memory first."));
        }
        let title = title.trim().to_string();
        let text = text.trim_end().to_string();
        if self.title != title || self.text != text {
            self.previous = Some(Previous {
                title: std::mem::replace(&mut self.title, title),
                text: std::mem::replace(&mut self.text, text),
            });
            mark_updated(self);
        }
        Ok(())
    }

    pub fn restore(&mut self) -> Result<(), String> {
        let old = self.previous.take().ok_or_else(|| crate::ts!("没有可恢复的版本。", "No previous version is available."))?;
        self.revise(old.title, old.text)
    }
}

// ── 记忆卡 ─────────────────────────────────────────────────────────────

fn source_label(source: &str) -> &str {
    match source {
        "manual" => "手动",
        "claude" => "Claude",
        "claude-auto" => "Claude 自动记忆",
        "codex" => "Codex",
        "codex-mem" => "Codex 记忆",
        "grok" => "Grok",
        "opencode" => "OpenCode",
        "zcode" => "ZCode",
        "session" => "会话蒸馏",
        other => other,
    }
}

#[cfg(test)]
fn compose_card_from(store: &MemoryStore) -> Option<String> {
    packing::pack(&store.entries, packing::DEFAULT_BUDGET).text
}

pub(crate) fn compose_card(context: &crate::spaces::SessionContext, query: &str) -> MemoryCard {
    let Ok(store) = load_synced() else { return MemoryCard { unreadable: true, ..Default::default() } };
    search::select(&store.entries, context.project.as_deref(), context.space.as_ref(), query)
}

pub fn load_synced() -> Result<MemoryStore, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let hits = home.as_deref().map(scan_imports_at).unwrap_or_default();
    let path = memory_path()?;
    let projects = path.parent().and_then(Path::parent)
        .and_then(|dir| fs::read(dir.join("projects.json")).ok())
        .and_then(|bytes| serde_json::from_slice::<Vec<crate::models::Project>>(&bytes).ok())
        .unwrap_or_default();
    scopes::merge(&path, &hits, &projects)
}

// ── 收编各家全局记忆 ────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSource {
    pub source: String,
    pub title: String,
    pub path: String,
    pub exists: bool,
    pub bytes: u64,
    pub mtime_ms: u64,
    pub excerpt: String,
}

/// 单文件/单目录目标：候选路径按序探测，第一个有真实内容的生效
/// （grok：v2 topics 目录 → v1 单文件回退；codex：MEMORY.md → summary 回退）。
struct ImportSpec {
    source: &'static str,
    title: &'static str,
    rel_paths: &'static [&'static str],
}

/// Import section titles are user-visible; the const table carries zh (const
/// contexts can't call ts!), so localize at the copy points (2026-10-30 i18n).
fn import_title(title: &str) -> String {
    match title {
        "Codex 记忆" => crate::ts!("Codex 记忆", "Codex memory"),
        other => other.to_string(),
    }
}

const IMPORT_SPECS: &[ImportSpec] = &[
    ImportSpec {
        source: "claude",
        title: "Claude",
        rel_paths: &[".claude/CLAUDE.md"],
    },
    ImportSpec {
        source: "codex",
        title: "Codex",
        rel_paths: &[".codex/AGENTS.md"],
    },
    ImportSpec {
        source: "codex-mem",
        title: "Codex 记忆",
        rel_paths: &[
            ".codex/memories/MEMORY.md",
            ".codex/memories/memory_summary.md",
        ],
    },
    ImportSpec {
        source: "grok",
        title: "Grok",
        rel_paths: &[".grok/memory-v2/global/topics", ".grok/memory/MEMORY.md"],
    },
    ImportSpec {
        source: "opencode",
        title: "OpenCode",
        rel_paths: &[".config/opencode/AGENTS.md"],
    },
    ImportSpec {
        source: "zcode",
        title: "ZCode",
        rel_paths: &[".zcode/AGENTS.md"],
    },
];

/// 探测命中：text 已读全（这些文件都小，同步直接文本比对，不依赖 mtime
/// 粒度——目录里增删文件不再漏刷）。
struct ScanHit {
    source: &'static str,
    title: String,
    path: String,
    stable_id: String,
    bytes: u64,
    mtime_ms: u64,
    text: String,
}

/// 模板骨架不算内容：去掉标题/引用/HTML 注释行后仍空的文本跳过
/// （grok v1 空模板、没写过的指令文件都是这种）。
fn has_real_content(text: &str) -> bool {
    text.lines().any(|l| {
        let t = l.trim();
        !t.is_empty() && !t.starts_with('#') && !t.starts_with('>') && !t.starts_with("<!--")
    })
}

fn path_mtime(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 目录里全部 *.md 按文件名排序拼接（grok v2 的 topics/、claude 无索引的
/// memory/ 都是这种形态）。空目录 / 全空文件 → None。
fn concat_markdown_dir(dir: &Path) -> Option<String> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map_or(false, |x| x == "md"))
        .collect();
    if files.is_empty() {
        return None;
    }
    files.sort();
    let mut parts = Vec::new();
    for p in &files {
        if let Ok(t) = fs::read_to_string(p) {
            if !t.trim().is_empty() {
                parts.push(t.trim_end().to_string());
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n\n"))
    }
}

/// 候选路径逐个探测：目录 → 拼 *.md，文件 → 读全文；第一个有真实内容的赢。
fn read_first_content(home: &Path, rels: &[&str]) -> Option<(PathBuf, u64, u64, String)> {
    for rel in rels {
        let path = home.join(rel);
        let text = match fs::metadata(&path) {
            Ok(meta) if meta.is_dir() => concat_markdown_dir(&path),
            Ok(meta) if meta.is_file() => fs::read_to_string(&path).ok(),
            _ => None,
        };
        if let Some(text) = text.filter(|t| has_real_content(t)) {
            let bytes = text.len() as u64;
            let mtime = path_mtime(&path);
            return Some((path, bytes, mtime, text));
        }
    }
    None
}

/// `D--Projects-Unity-Jingzhe` → `Projects-Unity-Jingzhe`（去盘符前缀与首尾横线）。
fn pretty_project_slug(slug: &str) -> String {
    let trimmed = slug.trim_matches('-');
    let bytes = trimmed.as_bytes();
    let stripped =
        if bytes.len() >= 3 && bytes[1] == b'-' && bytes[2] == b'-' && bytes[0].is_ascii() {
            &trimmed[3..]
        } else {
            trimmed
        };
    stripped.trim_matches('-').to_string()
}

/// Claude 自动记忆：`~/.claude/projects/<repo-slug>/memory/`，每项目一条。
/// 有 MEMORY.md 索引用索引，否则把目录下全部 *.md 拼起来（实测普遍无索引）。
fn scan_claude_auto(home: &Path) -> Vec<ScanHit> {
    let projects = match fs::read_dir(home.join(".claude").join("projects")) {
        Ok(rd) => rd,
        Err(_) => return Vec::new(),
    };
    let mut hits = Vec::new();
    for entry in projects.filter_map(|e| e.ok()) {
        let slug_dir = entry.path();
        if !slug_dir.is_dir() {
            continue;
        }
        let slug = entry.file_name().to_string_lossy().to_string();
        let memory_dir = slug_dir.join("memory");
        if !memory_dir.is_dir() {
            continue;
        }
        let index = memory_dir.join("MEMORY.md");
        let text = if index.is_file() {
            fs::read_to_string(&index).ok()
        } else {
            concat_markdown_dir(&memory_dir)
        };
        let Some(text) = text.filter(|t| has_real_content(t)) else {
            continue;
        };
        hits.push(ScanHit {
            source: "claude-auto",
            title: crate::ts!(
                "Claude 记忆 · {}",
                "Claude memory · {}",
                pretty_project_slug(&slug)
            ),
            path: memory_dir.display().to_string(),
            stable_id: format!("import-claude-auto-{slug}"),
            bytes: text.len() as u64,
            mtime_ms: path_mtime(&memory_dir),
            text,
        });
    }
    hits.sort_by(|a, b| a.title.cmp(&b.title));
    hits
}

fn scan_imports_at(home: &Path) -> Vec<ScanHit> {
    let mut hits: Vec<ScanHit> = IMPORT_SPECS
        .iter()
        .filter_map(|spec| {
            read_first_content(home, spec.rel_paths).map(|(path, bytes, mtime_ms, text)| ScanHit {
                source: spec.source,
                title: import_title(spec.title),
                path: path.display().to_string(),
                stable_id: format!("import-{}", spec.source),
                bytes,
                mtime_ms,
                text,
            })
        })
        .collect();
    hits.extend(scan_claude_auto(home));
    hits
}

fn excerpt_of(text: &str) -> String {
    text.lines()
        .find(|l| !l.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_default()
        .chars()
        .take(80)
        .collect()
}

/// 预览行：每个固定源一行（未命中 exists=false、path 显示首选探测路径），
/// claude-auto 的命中行插在全局 CLAUDE.md 之后。
fn preview_rows(home: &Path, hits: &[ScanHit]) -> Vec<ImportSource> {
    let mut out = Vec::new();
    for spec in IMPORT_SPECS {
        let hit = hits.iter().find(|h| h.source == spec.source);
        out.push(ImportSource {
            source: spec.source.to_string(),
            title: import_title(spec.title),
            path: hit
                .map(|h| h.path.clone())
                .unwrap_or_else(|| home.join(spec.rel_paths[0]).display().to_string()),
            exists: hit.is_some(),
            bytes: hit.map(|h| h.bytes).unwrap_or(0),
            mtime_ms: hit.map(|h| h.mtime_ms).unwrap_or(0),
            excerpt: hit.map(|h| excerpt_of(&h.text)).unwrap_or_default(),
        });
        if spec.source == "claude" {
            out.extend(
                hits.iter()
                    .filter(|h| h.source == "claude-auto")
                    .map(|h| ImportSource {
                        source: h.source.to_string(),
                        title: h.title.clone(),
                        path: h.path.clone(),
                        exists: true,
                        bytes: h.bytes,
                        mtime_ms: h.mtime_ms,
                        excerpt: excerpt_of(&h.text),
                    }),
            );
        }
    }
    out
}

fn import_sources_at(home: &Path) -> Vec<ImportSource> {
    preview_rows(home, &scan_imports_at(home))
}

pub fn import_sources() -> Vec<ImportSource> {
    match std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        Some(home) => import_sources_at(&PathBuf::from(home)),
        None => Vec::new(),
    }
}

/// 静默同步各家全局记忆。启动面板 / 注入记忆卡前调用。
#[cfg(test)]
fn sync_at(path: &Path, hits: &[ScanHit]) -> Result<MemoryStore, String> {
    scopes::merge(path, hits, &[])
}

fn refresh<'a>(store: &mut MemoryStore, hits: impl IntoIterator<Item = &'a ScanHit>) -> bool {
    let mut dirty = false;
    for hit in hits {
        let text = hit.text.trim_end();
        // 稳定 id 优先；旧版曾用随机 id 写入，按 source + origin_path 认回。
        let existing = store.entries.iter_mut().find(|e| {
            e.id == hit.stable_id
                || (e.source == hit.source && e.origin_path.as_deref() == Some(hit.path.as_str()))
        });
        match existing {
            Some(entry) => {
                if entry.id != hit.stable_id {
                    entry.id = hit.stable_id.clone();
                    dirty = true;
                }
                if entry.title != hit.title {
                    entry.title = hit.title.clone();
                    dirty = true;
                }
                if entry.text != text {
                    entry.text = text.to_string();
                    entry.origin_path = Some(hit.path.clone());
                    entry.origin_mtime_ms = Some(hit.mtime_ms);
                    entry.updated_at_ms = now_ms();
                    dirty = true;
                }
            }
            None => {
                let mut entry = new_entry(
                    hit.source,
                    &hit.title,
                    text,
                    Some(hit.path.clone()),
                    Some(hit.mtime_ms),
                );
                entry.id = hit.stable_id.clone();
                store.entries.push(entry);
                dirty = true;
            }
        }
    }
    // Claude 自动记忆的项目目录没了（改名 / 清理）→ 对应导入条目跟着撤。
    dirty
}

// ── 会话蒸馏 ────────────────────────────────────────────────────────────

/// Keep at most forty visible messages. Never include agent thoughts,
/// command output, or event metadata in an outbound excerpt.
pub fn transcript_digest(path: &Path) -> Option<String> {
    use std::io::{BufRead, BufReader};
    let file = fs::File::open(path).ok()?;
    let mut picked = std::collections::VecDeque::with_capacity(40);
    for line in BufReader::new(file).lines() {
        let line = line.ok()?;
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let role = match v.get("type").and_then(|t| t.as_str()) {
            Some("user_message") => "用户",
            Some("assistant_message") => "助手",
            _ => continue,
        };
        let text = v.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
        if text.is_empty() {
            continue;
        }
        let mut chars = text.chars();
        let mut head: String = chars.by_ref().take(400).collect();
        if chars.next().is_some() {
            head.push('…');
        }
        if picked.len() >= 40 {
            picked.pop_front();
        }
        picked.push_back(format!("[{role}] {head}\n"));
    }
    (!picked.is_empty()).then(|| picked.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join(crate::chief::types::short_id(&format!("marionette-memory-test-{tag}")));
        let _ = fs::create_dir_all(&dir);
        dir.join("memory.json")
    }

    #[test]
    fn card_skips_disabled_and_empty() {
        let mut store = MemoryStore::fresh();
        assert!(compose_card_from(&store).is_none());
        store
            .entries
            .push(new_entry("manual", "偏好", "用中文回复", None, None));
        assert!(compose_card_from(&store).is_some());
        // 全局开关不再挡注入；只看条目勾选。
        store.enabled = false;
        assert!(compose_card_from(&store).is_some());
        let mut quiet = new_entry("manual", "空", "   ", None, None);
        quiet.enabled = false;
        store.entries.push(quiet);
        let card = compose_card_from(&store).unwrap();
        assert!(card.contains("用中文回复"));
        assert!(!card.contains("空"));
    }

    #[test]
    fn import_uses_stable_id_and_is_idempotent() {
        let home = temp_path("import-stable");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".claude")).unwrap();
        let claude = home.join(".claude").join("CLAUDE.md");
        fs::write(&claude, "用户喜欢 pnpm").unwrap();

        let sources = import_sources_at(&home);
        assert!(sources[0].exists);
        let mut store = MemoryStore::fresh();
        let src = &sources[0];
        let stable_id = format!("import-{}", src.source);
        let mut entry = new_entry(
            &src.source,
            &src.title,
            "用户喜欢 pnpm",
            Some(src.path.clone()),
            Some(src.mtime_ms),
        );
        entry.id = stable_id.clone();
        store.entries.push(entry);
        assert_eq!(store.entries[0].id, "import-claude");
        assert_eq!(store.entries.len(), 1);
    }

    #[test]
    fn card_skips_long_entries_and_keeps_later_short_ones() {
        let mut store = MemoryStore::fresh();
        let long = "很".repeat(4000);
        store
            .entries
            .push(new_entry("manual", "长", &long, None, None));
        store
            .entries
            .push(new_entry("manual", "第二条", "短", None, None));
        let card = compose_card_from(&store).unwrap();
        assert!(!card.contains(&long));
        assert!(card.contains("第二条"));
        assert!(card.contains("短"));
    }

    #[test]
    fn first_save_recovers_only_a_complete_memory_file_and_never_replaces_a_primary() {
        let path = temp_path("first-save");
        let stage = path.with_extension("json.tmp");
        let mut good = MemoryStore::fresh();
        good.entries.push(new_entry("manual", "t", "before", None, None));
        fs::write(&stage, serde_json::to_vec(&good).unwrap()).unwrap();
        assert_eq!(load_at(&path).unwrap().entries[0].text, "before");
        assert!(path.is_file() && !stage.exists());
        fs::write(&stage, b"{").unwrap();
        assert_eq!(load_at(&path).unwrap().entries[0].text, "before");
        fs::remove_file(&path).unwrap();
        assert!(change_at(&path, |_| Ok(())).is_err());
        assert_eq!(fs::read_to_string(&stage).unwrap(), "{");
        assert!(!path.exists());
    }

    #[test]
    fn save_load_roundtrip_and_corrupt_recovery() {
        let path = temp_path("roundtrip");
        let mut store = MemoryStore::fresh();
        store
            .entries
            .push(new_entry("manual", "t", "hello", None, None));
        save_at(&path, &store).unwrap();
        let back = load_at(&path).unwrap();
        assert_eq!(back.entries.len(), 1);
        assert_eq!(back.entries[0].text, "hello");
        fs::write(&path, "{{not json").unwrap();
        assert!(load_at(&path).is_err());
        assert!(change_at(&path, |_| Ok(())).is_err());
        assert!(sync_at(&path, &[]).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{{not json");
    }

    #[test]
    fn import_is_stable_and_idempotent() {
        let home = temp_path("import-home");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(home.join(".claude").join("CLAUDE.md"), "用户喜欢 pnpm").unwrap();
        let sources = import_sources_at(&home);
        assert_eq!(sources.len(), IMPORT_SPECS.len());
        assert!(sources[0].exists);
        assert_eq!(sources[0].excerpt, "用户喜欢 pnpm");
        let stable_id = format!("import-{}", sources[0].source);
        assert!(stable_id.starts_with("import-claude"));
    }

    #[test]
    fn scan_collects_auto_grok_zcode_and_skips_templates() {
        let home = temp_path("scan-rich");
        let _ = fs::remove_dir_all(&home);
        // claude-auto：项目记忆目录（无 MEMORY.md 索引 → 拼全部 *.md）
        let mem = home.join(".claude/projects/D--Projects-Demo/memory");
        fs::create_dir_all(&mem).unwrap();
        fs::write(mem.join("stack.md"), "# 技术栈\n\nUnity + React").unwrap();
        fs::write(mem.join("style.md"), "回复要简短").unwrap();
        // grok v2 topics 命中时 v1 空模板不参与
        let topics = home.join(".grok/memory-v2/global/topics");
        fs::create_dir_all(&topics).unwrap();
        fs::write(topics.join("preferences.md"), "偏好中文").unwrap();
        fs::create_dir_all(home.join(".grok/memory")).unwrap();
        fs::write(
            home.join(".grok/memory/MEMORY.md"),
            "# Global Memory\n\n> managed\n\n## Preferences\n\n<!-- add -->\n",
        )
        .unwrap();
        // zcode
        fs::create_dir_all(home.join(".zcode")).unwrap();
        fs::write(home.join(".zcode/AGENTS.md"), "全局规则").unwrap();

        let hits = scan_imports_at(&home);
        let ids: Vec<&str> = hits.iter().map(|h| h.stable_id.as_str()).collect();
        assert!(ids.contains(&"import-claude-auto-D--Projects-Demo"));
        assert!(ids.contains(&"import-grok"));
        assert!(ids.contains(&"import-zcode"));
        let grok = hits.iter().find(|h| h.source == "grok").unwrap();
        assert!(grok.text.contains("偏好中文"));
        let auto = hits.iter().find(|h| h.source == "claude-auto").unwrap();
        assert!(auto.text.contains("Unity + React") && auto.text.contains("回复要简短"));
        assert_eq!(auto.title, "Claude 记忆 · Projects-Demo");

        // 预览行：固定源全列（miss 的 exists=false）+ claude-auto 命中行。
        let rows = import_sources_at(&home);
        assert_eq!(rows.len(), IMPORT_SPECS.len() + 1);
        assert!(rows.iter().find(|r| r.source == "zcode").unwrap().exists);
        assert!(!rows.iter().find(|r| r.source == "codex").unwrap().exists);
    }

    #[test]
    fn grok_falls_back_to_v1_when_v2_absent() {
        let home = temp_path("grok-fallback");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".grok/memory")).unwrap();
        fs::write(
            home.join(".grok/memory/MEMORY.md"),
            "# Global Memory\n\n真实偏好：pnpm",
        )
        .unwrap();
        let hits = scan_imports_at(&home);
        let grok = hits.iter().find(|h| h.source == "grok").unwrap();
        assert!(grok.text.contains("真实偏好"));
        assert!(
            grok.path.ends_with("memory\\MEMORY.md") || grok.path.ends_with("memory/MEMORY.md")
        );
    }

    #[test]
    fn template_only_files_count_as_miss() {
        let home = temp_path("template-only");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".claude")).unwrap();
        // 纯标题/注释骨架的 CLAUDE.md 不算有内容。
        fs::write(home.join(".claude/CLAUDE.md"), "# 规则\n\n<!-- 待补 -->\n").unwrap();
        let hits = scan_imports_at(&home);
        assert!(!hits.iter().any(|h| h.source == "claude"));
        let rows = import_sources_at(&home);
        assert!(!rows.iter().find(|r| r.source == "claude").unwrap().exists);
    }

    #[test]
    fn pretty_slug_strips_drive_prefix() {
        assert_eq!(
            pretty_project_slug("D--Projects-Unity-Jingzhe"),
            "Projects-Unity-Jingzhe"
        );
        assert_eq!(pretty_project_slug("-C--Users-user-"), "Users-user");
        assert_eq!(pretty_project_slug("项目目录"), "项目目录");
    }

    #[test]
    fn interleaved_memory_changes_stay_on_disk() {
        let path = temp_path("serialized");
        save_at(&path, &MemoryStore::fresh()).unwrap();
        std::thread::scope(|scope| {
            for i in 0..8 {
                let path = &path;
                scope.spawn(move || {
                    change_at(path, |store| {
                        store.entries.push(new_entry("manual", &i.to_string(), "text", None, None));
                        Ok(())
                    }).unwrap();
                });
            }
        });
        assert_eq!(load_at(&path).unwrap().entries.len(), 8);
        assert!(!path.with_extension("json.bak").exists());
    }

    #[test]
    fn digest_picks_dialogue_tail_only() {
        let path = temp_path("digest");
        let mut body = String::new();
        for i in 0..60 {
            body.push_str(&format!(
                "{{\"type\":\"user_message\",\"text\":\"消息 {i}\"}}\n"
            ));
        }
        body.push_str("{\"type\":\"tool_call\",\"text\":\"noise\"}\n");
        body.push_str("{\"type\":\"thought\",\"text\":\"private-analysis\"}\n");
        fs::write(&path, body).unwrap();
        let digest = transcript_digest(&path).unwrap();
        assert!(!digest.contains("private-analysis"));
        assert!(!digest.contains("noise"));
        // 尾部 40 条：0..=19 被裁掉，20..=59 保留。
        assert!(!digest.contains("[用户] 消息 0\n"));
        assert!(!digest.contains("[用户] 消息 19\n"));
        assert!(digest.contains("[用户] 消息 20\n"));
        assert!(digest.contains("[用户] 消息 59\n"));
        assert_eq!(digest.lines().count(), 40);
    }
}
