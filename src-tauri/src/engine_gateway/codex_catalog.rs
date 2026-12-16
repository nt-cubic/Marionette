//! `GET /v1/codex/models`——Codex 自己形状的模型目录（Go `codex_catalog.go`，
//! 审计 #6）。`/v1/models` 是 OpenAI 的列表，Codex 读不了；Codex 把某个来源
//! 配成 `model_catalog_url` 时读的是这个：`{"models":[ModelInfo…]}`。
//!
//! 与 Go 的差距（有意，见各处注释）：Go 的 `codexcat.Entries` 还会从用户本机
//! Codex 的官方缓存里挑「同名模型的官方 prompt / model_messages / 服务档」、按
//! 设置里的「压缩阈值」调 `auto_compact_token_limit`、对 DeepSeek 模型套
//! `shell_command` 等专属项——这些依赖 magpie 的 settings 与 Codex 缓存，Rust
//! 引擎没有对应物。这里只出 Go「通用条目」那条路径的字段（`Entries` 里没有
//! 官方缓存命中、也没有厂商自带 Codex 元数据的模型走的 `model{…}` 字面量）：
//! Codex 要求的字段全带，prompt 用 vendored `codex_prompt.md`（Codex 对未知
//! 模型的默认 prompt，Go `codexcat.Prompt` 同一份文件）。
//!
//! 体积护栏同 Go：Codex 0.166 之前对 `model_catalog_url` 的应答只读 1MiB，超了
//! 整张表加载失败（选择器里一个 magpie 模型都没有）——`?client_version=` < 0.166
//! 或缺省时从尾部丢条目并在 `X-Magpie-Left-Out` 头里报数；≥0.166 整表返回。
use serde_json::{json, Value};

use super::catalog::VendorRow;

/// Codex 对未知模型的默认 prompt（与 Go `codexcat.Prompt` 同一份 vendored 文件）。
const PROMPT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../third_party/magpie/internal/codexcat/codex_prompt.md"
));

/// Codex 读 model_catalog_url 的字节上限（codex-rs MAX_MODEL_CATALOG_BYTES）。
const CATALOG_MOST: usize = 1 << 20;

/// Codex 的 ReasoningEffort 词表（其余厂商私有档位词 Codex 反序列化会失败，
/// 整表加载挂掉——不能原样透传）。
const CODEX_EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// Go `codexReadsWholeCatalog`：`?client_version=` 为 0.166 及以后 → 整表读。
pub fn reads_whole_catalog(client_version: &str) -> bool {
    let mut parts = client_version.trim().split('.');
    let major = parts.next().and_then(|p| p.parse::<u64>().ok());
    let minor = parts
        .next()
        .and_then(|p| p.split(['-', '+']).next())
        .and_then(|p| p.parse::<u64>().ok());
    match (major, minor) {
        (Some(major), Some(minor)) => major > 0 || minor >= 166,
        _ => false,
    }
}

/// 厂商 `/models` 行的 `service_tiers` → tier id 列表（Go `tiersOf` 同款
/// 容错读：字符串或 `{id}` 对象都认，去重、丢弃空 id；怪值整段忽略）。
/// 这是 service_tiers 的唯一来源——models.dev 目录数据（presets.rs）没有
/// tiers 字段，本引擎的目录来源不带速度档元数据，所以「用户设置 / Fast
/// offered / Codex 自家缓存命名」那半边（Go b84aab8f1 的 settings 部分）
/// 没有对应物，不落在这里。
fn tier_ids_of(raw: &Value) -> Vec<String> {
    let Some(list) = raw.get("service_tiers").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for item in list {
        let id = item
            .as_str()
            .map(str::to_string)
            .or_else(|| {
                item.get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .filter(|id| !id.is_empty());
        if let Some(id) = id {
            if !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

/// tier id → Codex 目录形状 `{id,name,description}`（Go `namedTiers` 的
/// 内建命名部分：`priority` 按 Codex 自家目录写作 Fast，`ultrafast` 首字母
/// 大写，其余按 id 自命名）。
fn named_tier(id: &str) -> Value {
    match id {
        "priority" => json!({
            "id": "priority", "name": "Fast",
            "description": "1.5x speed, increased usage"
        }),
        "ultrafast" => json!({ "id": "ultrafast", "name": "Ultrafast", "description": "" }),
        _ => json!({ "id": id, "name": id, "description": "" }),
    }
}

/// 一个来源模型 → Codex ModelInfo 条目（Go `Entries` 通用分支）。
fn entry(provider_id: &str, row: &VendorRow, priority: usize) -> Value {
    let id = format!("{provider_id}/{}", row.id);
    let name = row
        .raw
        .get("display_name")
        .and_then(|d| d.as_str())
        .filter(|d| !d.trim().is_empty())
        .unwrap_or(&row.id)
        .to_string();
    let mut efforts: Vec<String> = Vec::new();
    for key in [
        "reasoning_levels",
        "supported_reasoning_levels",
        "reasoning_efforts",
        "efforts",
    ] {
        if let Some(list) = row.raw.get(key).and_then(|v| v.as_array()) {
            for item in list {
                let word = item
                    .as_str()
                    .map(String::from)
                    .or_else(|| {
                        item.get("effort")
                            .and_then(|x| x.as_str())
                            .map(String::from)
                    })
                    .or_else(|| item.get("id").and_then(|x| x.as_str()).map(String::from));
                if let Some(w) = word {
                    let w = w.to_ascii_lowercase();
                    if CODEX_EFFORTS.contains(&w.as_str()) && !efforts.contains(&w) {
                        efforts.push(w);
                    }
                }
            }
            if !efforts.is_empty() {
                break;
            }
        }
    }
    let default_effort = if efforts.iter().any(|e| e == "medium") {
        Value::String("medium".into())
    } else {
        efforts
            .first()
            .map(|e| Value::String(e.clone()))
            .unwrap_or(Value::Null)
    };
    let mut modalities = vec!["text"];
    let description = if row.images {
        modalities.push("image");
        format!("{name} via magpie")
    } else {
        // 与 Go 同款：Codex 自己对粘贴的图说「该模型不收图」，说明里指路
        format!("{name} (text only) via magpie")
    };
    // service_tiers（Go #1234 的 tiersOf 转述 + 826e0fb31 的 legacy Fast）：
    // 厂商行自带就用（恒空是旧病）；带 priority 的条目同时写 legacy
    // `additional_speed_tiers:["fast"]`——Lody 一类老 app-server 客户端只读
    // 速度名不读 service_tiers，没这行它们的 Fast 开关不亮。没有 tiers 的
    // 条目保持空表（字段必须在场，Codex 反序列化要求），也不写 legacy 字段
    //（Go omitempty 语义：没有 priority 就不宣告 Fast）。
    let tier_ids = tier_ids_of(&row.raw);
    let tiers: Vec<Value> = tier_ids.iter().map(|id| named_tier(id)).collect();
    let mut e = json!({
        "slug": id,
        "display_name": name,
        "description": description,
        "base_instructions": PROMPT,
        "default_reasoning_level": default_effort,
        "supported_reasoning_levels": efforts
            .iter()
            .map(|e| json!({ "effort": e, "description": "" }))
            .collect::<Vec<_>>(),
        "shell_type": "unified_exec",
        "visibility": "list",
        "supported_in_api": true,
        "priority": priority,
        "support_verbosity": false,
        "default_verbosity": null,
        "apply_patch_tool_type": "freeform",
        "truncation_policy": { "mode": "tokens", "limit": 10000 },
        "experimental_supported_tools": [],
        "input_modalities": modalities,
        "effective_context_window_percent": 95,
        "service_tiers": tiers,
        "supports_search_tool": true,
        "supports_parallel_tool_calls": true,
        // Codex 0.144 之前的必填项：缺了整张表加载失败（Go 注释 #1450）
        "supports_reasoning_summaries": !efforts.is_empty(),
    });
    if tier_ids.iter().any(|id| id == "priority") {
        e["additional_speed_tiers"] = json!(["fast"]);
    }
    if row.context_window > 0 {
        e["context_window"] = json!(row.context_window);
    }
    e
}

/// 整张目录应答体 + 被丢的条目数。`rows` = (来源 id, 目录行)，按给定顺序出。
pub fn build(rows: &[(String, VendorRow)], client_version: &str) -> (Vec<u8>, usize) {
    let most = if reads_whole_catalog(client_version) {
        usize::MAX
    } else {
        CATALOG_MOST
    };
    let head = b"{\"models\":[";
    let tail = b"]}\n";
    let mut body: Vec<u8> = head.to_vec();
    let (mut kept, mut left_out) = (0usize, 0usize);
    for (i, (provider_id, row)) in rows.iter().enumerate() {
        let raw = serde_json::to_vec(&entry(provider_id, row, i + 1)).unwrap_or_default();
        if raw.is_empty() || body.len().saturating_add(1 + raw.len() + tail.len()) > most {
            left_out += 1;
            continue;
        }
        if kept > 0 {
            body.push(b',');
        }
        body.extend_from_slice(&raw);
        kept += 1;
    }
    body.extend_from_slice(tail);
    (body, left_out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, window: u64, images: bool, raw: Value) -> VendorRow {
        VendorRow {
            id: id.into(),
            context_window: window,
            max_output: 0,
            images,
            raw,
        }
    }

    #[test]
    fn client_version_gate() {
        assert!(reads_whole_catalog("0.166.0"));
        assert!(reads_whole_catalog("0.170.2"));
        assert!(reads_whole_catalog("1.0.0"));
        assert!(!reads_whole_catalog("0.165.9"));
        assert!(!reads_whole_catalog(""));
        assert!(!reads_whole_catalog("garbage"));
    }

    #[test]
    fn entry_has_every_field_codex_requires() {
        let r = row(
            "deepseek-v4",
            1_000_000,
            false,
            json!({
                "display_name": "DeepSeek V4",
                "reasoning_levels": ["low", "high", "max", "ultra", "persistent"]
            }),
        );
        let e = entry("ds", &r, 3);
        assert_eq!(e["slug"], "ds/deepseek-v4");
        assert_eq!(e["display_name"], "DeepSeek V4");
        assert_eq!(e["context_window"], 1_000_000);
        assert_eq!(e["priority"], 3);
        // max is part of the current Codex engine-routing vocabulary; Codex-only
        // ultra/persistent do not map to engine member efforts and are dropped.
        assert_eq!(e["supported_reasoning_levels"].as_array().unwrap().len(), 3);
        assert_eq!(e["default_reasoning_level"], "low");
        assert_eq!(e["supports_reasoning_summaries"], true);
        assert_eq!(e["input_modalities"], json!(["text"]));
        assert!(e["description"].as_str().unwrap().contains("text only"));
        assert!(e["base_instructions"].as_str().unwrap().len() > 1000);
        for key in [
            "shell_type",
            "visibility",
            "supported_in_api",
            "apply_patch_tool_type",
            "truncation_policy",
            "experimental_supported_tools",
            "service_tiers",
            "supports_search_tool",
            "supports_parallel_tool_calls",
            "support_verbosity",
            "effective_context_window_percent",
        ] {
            assert!(e.get(key).is_some(), "missing {key}");
        }
        // 能看图 + 无档位
        let r = row("vision", 0, true, json!({}));
        let e = entry("p", &r, 1);
        assert_eq!(e["input_modalities"], json!(["text", "image"]));
        assert!(e.get("context_window").is_none());
        assert_eq!(e["default_reasoning_level"], Value::Null);
        assert_eq!(e["supports_reasoning_summaries"], false);
    }

    #[test]
    fn old_codex_gets_a_catalog_under_1mib_and_new_codex_gets_all() {
        let rows: Vec<(String, VendorRow)> = (0..80)
            .map(|i| {
                (
                    "p".to_string(),
                    row(&format!("m{i}"), 128_000, true, json!({})),
                )
            })
            .collect();
        // 每条带 ~21KB prompt：80 条 > 1MiB
        let (old, left) = build(&rows, "0.150.0");
        assert!(old.len() <= CATALOG_MOST, "{}", old.len());
        assert!(left > 0);
        let v: Value = serde_json::from_slice(&old).expect("valid json");
        assert_eq!(v["models"].as_array().unwrap().len() + left, 80);
        let (new, left) = build(&rows, "0.166.0");
        assert_eq!(left, 0);
        assert!(new.len() > CATALOG_MOST);
        let v: Value = serde_json::from_slice(&new).unwrap();
        assert_eq!(v["models"].as_array().unwrap().len(), 80);
        // 缺省 client_version 按老 Codex 对待
        assert!(build(&rows, "").1 > 0);
    }

    #[test]
    fn empty_catalog_is_an_empty_list() {
        let (body, left) = build(&[], "");
        assert_eq!(body, b"{\"models\":[]}\n".to_vec());
        assert_eq!(left, 0);
    }

    /// service_tiers 转述（Go tiersOf + namedTiers + 826e0fb31）：厂商行的
    /// 字符串/对象两种形状都认；priority 按 Codex 自家目录命名 Fast 且同时
    /// 写 legacy additional_speed_tiers（Lody 的 Fast 开关）；没有 tiers 的
    /// 条目保持空表、不宣告 Fast。
    #[test]
    fn service_tiers_transcribed_with_legacy_fast() {
        // 字符串形状 + priority → 命名 Fast + legacy fast。
        let r = row(
            "gpt-6-sol",
            0,
            false,
            json!({ "service_tiers": ["priority"] }),
        );
        let e = entry("sub", &r, 1);
        assert_eq!(
            e["service_tiers"],
            json!([{ "id": "priority", "name": "Fast", "description": "1.5x speed, increased usage" }])
        );
        assert_eq!(e["additional_speed_tiers"], json!(["fast"]));

        // 对象形状（{id,…}）：id 之外的厂商字段不透传，按 namedTiers 命名；
        // priority + ultrafast 并存时两个都在、legacy 仍只有 fast。
        let r = row(
            "gpt-6-astra",
            0,
            false,
            json!({ "service_tiers": [
                { "id": "priority", "name": "厂商自定义名" },
                { "id": "ultrafast" },
                "flex"
            ]}),
        );
        let e = entry("sub", &r, 2);
        assert_eq!(
            e["service_tiers"],
            json!([
                { "id": "priority", "name": "Fast", "description": "1.5x speed, increased usage" },
                { "id": "ultrafast", "name": "Ultrafast", "description": "" },
                { "id": "flex", "name": "flex", "description": "" }
            ])
        );
        assert_eq!(e["additional_speed_tiers"], json!(["fast"]));

        // 没有 priority（只有 flex / ultrafast）：有 service_tiers 但不宣告
        // legacy Fast（Go：a group without priority advertises no legacy Fast）。
        let r = row(
            "glm-5.3",
            0,
            false,
            json!({ "service_tiers": ["ultrafast"] }),
        );
        let e = entry("sub", &r, 3);
        assert_eq!(e["service_tiers"].as_array().unwrap().len(), 1);
        assert!(e.get("additional_speed_tiers").is_none());

        // 厂商没给：空表（字段在场，Codex 反序列化要求），没有 legacy 字段。
        let r = row("plain", 0, false, json!({}));
        let e = entry("sub", &r, 4);
        assert_eq!(e["service_tiers"], json!([]));
        assert!(e.get("additional_speed_tiers").is_none());
        // 厂商给了空数组 / 怪值：同「没给」。
        let r = row(
            "empty",
            0,
            false,
            json!({ "service_tiers": [] }),
        );
        assert_eq!(entry("sub", &r, 5)["service_tiers"], json!([]));
        let r = row(
            "odd",
            0,
            false,
            json!({ "service_tiers": "priority" }),
        );
        assert_eq!(entry("sub", &r, 6)["service_tiers"], json!([]));
        // 空id / 重复 id：丢弃 / 去重。
        let ids = tier_ids_of(&json!({ "service_tiers": ["", {"id": ""}, "flex", "flex"] }));
        assert_eq!(ids, vec!["flex".to_string()]);
    }
}
