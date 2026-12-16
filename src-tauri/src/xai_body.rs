//! xAI 自有 API（api.x.ai）请求整形 + Grok 工具 schema pattern 转写。
//!
//! 上游出处：
//! - `internal/gateway/xai_body.go:44` `xaiBody`：host 仅 `api.x.ai` 生效
//!   （`VendorHost()=="api.x.ai"`，不用于 `cli-chat-proxy.grok.com` 也不用于
//!   其它中转；`gateway.go:3118` count_tokens、`gateway.go:9516` forwardOnce、
//!   `gateway.go:11481` 翻译体都走它）。
//!   - `toolsRequiredFilled`（xai_body.go:206）：遍历工具 schema 的每个对象
//!     节点，`required` 缺失或为 null → 补 `[]`（非对象节点上的 `required:null`
//!     删掉）；找 schema 的三种形态：`input_schema`（Anthropic）、
//!     `parameters`（Responses）、`function.parameters`（Chat）。
//!   - Responses：`withoutNullReasoningContent`（xai_body.go:101）——input 里
//!     `type:"reasoning"` 且 `content:null` 的项删掉 `content`（#3392）。
//!   - Anthropic：`systemTurnsFolded(withoutStop(...))`（xai_body.go:70/136）
//!     ——`messages` 里的 `role:"system"` 回合按内容折进顶层 `system`
//!     （顶层字符串转 text block、数组展开；折入项字符串转 text block、块原样），
//!     并删非空 `stop_sequences`。
//!   - Chat：`withoutStop`——删非空 `stop`。
//!   - 空列表/空串/null 的 stop 原样保留；没有改动时返回原字节（Cow::Borrowed）。
//! - `internal/gateway/grok_schema.go:24` `grokToolPatterns` / `:40`
//!   `ecmaClassForRust`：host==api.x.ai 或 body 的模型裸名以 `grok` 开头
//!   （任意来源/中转；`grokModel` 见 grok_integral.go:38）时，把工具 schema
//!   `pattern` 的 ECMA 字符类转写成 Rust regex 认的形式（字符类里的 `[`、
//!   `&&`/`--`/`~~` 的第二个字符转义；转义对原样放行，类外不动；#2317）。
//!   转写是幂等的，重复整形不会二次转义。
//!
//! 出站点在 `engine_gateway/{chat,messages,responses}.rs` 各自的 send 与
//! `grok_dialect.rs` 的转发出口；`engine_gateway/grok_account.rs` 的订阅路径
//! 复用 [`ecma_class_for_rust`] / [`fix_tool_patterns`] 共享实现。

use std::borrow::Cow;

use serde_json::{json, Map, Value};

/// 出站请求的协议形态（Go `provider.Protocol` 的三个线协议）。
/// `--no-default-features` SKU 不编译 engine_gateway，Responses 变体只在
/// engine-rust 形态被构造；保留变体让两 SKU 共用同一份整形实现。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum XaiProto {
    Chat,
    Anthropic,
    #[allow(dead_code)]
    Responses,
}

fn body_has(body: &[u8], needle: &str) -> bool {
    let needle = needle.as_bytes();
    !needle.is_empty() && body.windows(needle.len()).any(|w| w == needle)
}

/// URL 主机名（小写、无端口/用户信息），同 `engine_gateway::chat::host_of`。
fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let authority = rest.split('/').next().unwrap_or("");
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    authority
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// Go `grokModel`（grok_integral.go:38）：去掉最后一个 `/` 前的路由/厂商前缀，
/// 小写后以 `grok` 开头即 Grok 模型。
fn grok_model(id: &str) -> bool {
    let bare = id.rsplit('/').next().unwrap_or(id);
    bare.to_ascii_lowercase().starts_with("grok")
}

fn model_is_grok(body: &[u8]) -> bool {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return false;
    };
    v.get("model")
        .and_then(Value::as_str)
        .is_some_and(grok_model)
}

/// 出站整形总入口：先按 Go `forwardOnce` 顺序做 Grok pattern 转写
/// （grok_schema.go:24），再对 `api.x.ai` 做 `xaiBody`（xai_body.go:44）。
/// 没有可改的内容时返回借用的原字节（字节级不变）。
pub(crate) fn shape_outbound<'a>(
    proto: XaiProto,
    url: &str,
    body: &'a [u8],
) -> Cow<'a, [u8]> {
    let host = host_of(url);
    let after_patterns = if body_has(body, "\"pattern\"")
        && (host == "api.x.ai" || model_is_grok(body))
    {
        transcribe_tool_patterns(body)
    } else {
        Cow::Borrowed(body)
    };
    if host != "api.x.ai" {
        return after_patterns;
    }
    match xai_shape(proto, after_patterns.as_ref()) {
        Some(out) => Cow::Owned(out),
        None => after_patterns,
    }
}

// ─── Grok tool pattern 转写（grok_schema.go:24 / :40）───────────────────────

/// Go `ecmaClassForRust`（grok_schema.go:40）：字符类里的 `[` 转义成 `\[`，
/// `&&`/`--`/`~~` 的第二个字符前加 `\`（Rust regex 把前者当嵌套类、后者当集合
/// 运算，ECMA 语义里它们只是普通字符）；转义对原样放行，类外字符不动。
pub(crate) fn ecma_class_for_rust(pat: &str) -> String {
    let src = pat.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(src.len() + 8);
    let mut class = false;
    let mut i = 0;
    while i < src.len() {
        let c = src[i];
        if c == b'\\' && i + 1 < src.len() {
            out.push(c);
            out.push(src[i + 1]);
            i += 2;
            continue;
        }
        if !class && c == b'[' {
            class = true;
        } else if class && c == b']' {
            class = false;
        } else if class && c == b'[' {
            out.extend_from_slice(b"\\[");
            i += 1;
            continue;
        } else if class
            && (c == b'&' || c == b'-' || c == b'~')
            && i + 1 < src.len()
            && src[i + 1] == c
        {
            out.push(c);
            out.push(b'\\');
            out.push(c);
            i += 2;
            continue;
        }
        out.push(c);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

/// Go `collectPatterns`（deepseek_schema.go:72）的遍历形状：只在 schema 语境
/// 里改 `"pattern"` 字符串；`properties`/`$defs`/… 的每个值、`items`/`anyOf`/…
/// 整值递归；非 schema 语境里 `input_schema`/`parameters` 进 schema、`function`
/// 保持非 schema（chat 形状的嵌套）。返回是否改了东西。
pub(crate) fn fix_tool_patterns(node: &mut Value) -> bool {
    fn walk(node: &mut Value, in_schema: bool) -> bool {
        let mut dirty = false;
        match node {
            Value::Object(m) => {
                for (k, val) in m.iter_mut() {
                    if in_schema {
                        if k == "pattern" {
                            if let Value::String(s) = val {
                                let fixed = ecma_class_for_rust(s);
                                if fixed != *s {
                                    *val = Value::String(fixed);
                                    dirty = true;
                                }
                            }
                        }
                        match k.as_str() {
                            "properties" | "$defs" | "definitions" | "dependentSchemas"
                            | "patternProperties" => {
                                if let Value::Object(pm) = val {
                                    for (_, sv) in pm.iter_mut() {
                                        dirty |= walk(sv, true);
                                    }
                                }
                            }
                            "items"
                            | "additionalProperties"
                            | "contains"
                            | "propertyNames"
                            | "not"
                            | "if"
                            | "then"
                            | "else"
                            | "allOf"
                            | "anyOf"
                            | "oneOf"
                            | "prefixItems"
                            | "unevaluatedProperties"
                            | "unevaluatedItems"
                            | "contentSchema" => {
                                dirty |= walk(val, true);
                            }
                            _ => {}
                        }
                    } else {
                        match k.as_str() {
                            "input_schema" | "parameters" => dirty |= walk(val, true),
                            "function" => dirty |= walk(val, false),
                            _ => {}
                        }
                    }
                }
            }
            Value::Array(a) => {
                for it in a.iter_mut() {
                    dirty |= walk(it, in_schema);
                }
            }
            _ => {}
        }
        dirty
    }
    walk(node, false)
}

/// 对 body 顶层 `tools` 做 Go `grokToolPatterns` 的 pattern 转写；有改动才重新
/// 序列化。没有 `tools`/没有转义变化时原字节不动。
fn transcribe_tool_patterns(body: &[u8]) -> Cow<'_, [u8]> {
    if !body_has(body, "\"pattern\"") {
        return Cow::Borrowed(body);
    }
    let Ok(mut v) = serde_json::from_slice::<Value>(body) else {
        return Cow::Borrowed(body);
    };
    let dirty = v
        .get_mut("tools")
        .is_some_and(|tools| fix_tool_patterns(tools));
    if !dirty {
        return Cow::Borrowed(body);
    }
    match serde_json::to_vec(&v) {
        Ok(out) => Cow::Owned(out),
        Err(_) => Cow::Borrowed(body),
    }
}

// ─── xAI 自有 API 整形（xai_body.go:44）──────────────────────────────────────

const SUBSCHEMA_KEYS: [&str; 15] = [
    "items",
    "prefixItems",
    "additionalItems",
    "additionalProperties",
    "unevaluatedItems",
    "unevaluatedProperties",
    "contains",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
    "anyOf",
    "oneOf",
    "allOf",
];

const SUBSCHEMA_MAP_KEYS: [&str; 5] = [
    "properties",
    "patternProperties",
    "$defs",
    "definitions",
    "dependentSchemas",
];

/// Go `fillRequired`（xai_body.go:261）：给 schema 的每个对象节点补 `required:[]`
/// 或删掉非对象节点上的 `required:null`；返回是否有改动。
fn fill_required(v: &mut Value) -> bool {
    let Some(s) = v.as_object_mut() else {
        return false;
    };
    let mut dirty = false;
    let missing = match s.get("required") {
        None | Some(Value::Null) => true,
        _ => false,
    };
    if missing {
        if of_type_object(s) {
            s.insert("required".into(), Value::Array(Vec::new()));
            dirty = true;
        } else if s.contains_key("required") {
            s.remove("required");
            dirty = true;
        }
    }
    for k in SUBSCHEMA_KEYS {
        let Some(child) = s.get_mut(k) else {
            continue;
        };
        match child {
            Value::Object(_) => dirty |= fill_required(child),
            Value::Array(items) => {
                for e in items.iter_mut() {
                    dirty |= fill_required(e);
                }
            }
            _ => {}
        }
    }
    for k in SUBSCHEMA_MAP_KEYS {
        if let Some(Value::Object(m)) = s.get_mut(k) {
            for e in m.values_mut() {
                dirty |= fill_required(e);
            }
        }
    }
    dirty
}

/// Go `ofTypeObject`（xai_body.go:297）：`type:"object"` 或类型列表里有 `object`。
fn of_type_object(s: &Map<String, Value>) -> bool {
    match s.get("type") {
        Some(Value::String(t)) => t == "object",
        Some(Value::Array(types)) => types.iter().any(|e| e.as_str() == Some("object")),
        _ => false,
    }
}

/// Go `toolsRequiredFilled`（xai_body.go:206）：三种工具形态的 schema 都补 required。
/// Go 只重写 tools 数组本身；这里解析整 body，只有 dirty 才序列化（无改动原字节保留）。
fn tools_required_filled(map: &mut Map<String, Value>) -> bool {
    let Some(Value::Array(tools)) = map.get_mut("tools") else {
        return false;
    };
    let mut dirty = false;
    for t in tools.iter_mut() {
        let Some(tm) = t.as_object_mut() else {
            continue;
        };
        for k in ["parameters", "input_schema"] {
            if let Some(schema) = tm.get_mut(k) {
                dirty |= fill_required(schema);
            }
        }
        if let Some(fm) = tm.get_mut("function").and_then(Value::as_object_mut) {
            if let Some(schema) = fm.get_mut("parameters") {
                dirty |= fill_required(schema);
            }
        }
    }
    dirty
}

/// Go `withoutStop`（xai_body.go:70）：删掉非空 stop / stop_sequences。
/// 缺失、null、空数组、空字符串都原样保留。
fn without_stop(map: &mut Map<String, Value>, key: &str) -> bool {
    let Some(value) = map.get(key) else {
        return false;
    };
    if value.is_null() {
        return false;
    }
    if value.as_array().is_some_and(|a| a.is_empty()) {
        return false;
    }
    if value.as_str().is_some_and(str::is_empty) {
        return false;
    }
    map.remove(key);
    true
}

/// Go `withoutNullReasoningContent`（xai_body.go:101）：input 里 reasoning 项的
/// `content:null` 删掉（encrypted_content 保留）。
fn without_null_reasoning_content(map: &mut Map<String, Value>) -> bool {
    let Some(Value::Array(input)) = map.get_mut("input") else {
        return false;
    };
    let mut dirty = false;
    for it in input.iter_mut() {
        let Some(im) = it.as_object_mut() else {
            continue;
        };
        if im.get("type").and_then(Value::as_str) != Some("reasoning") {
            continue;
        }
        if im.get("content").is_some_and(Value::is_null) {
            im.remove("content");
            dirty = true;
        }
    }
    dirty
}

/// Go `systemTurnsFolded`（xai_body.go:136）：`messages` 里的 system 回合折进
/// 顶层 `system`（原 system 在前，随后各 system 回合的文本/块），并从 messages 移除。
fn system_turns_folded(map: &mut Map<String, Value>) -> bool {
    let has_system_turn = matches!(
        map.get("messages"),
        Some(Value::Array(msgs))
            if msgs
                .iter()
                .any(|m| m.get("role").and_then(Value::as_str) == Some("system"))
    );
    if !has_system_turn {
        return false;
    }
    let Some(Value::Array(msgs)) = map.remove("messages") else {
        return false;
    };
    let mut kept: Vec<Value> = Vec::with_capacity(msgs.len());
    let mut folded: Vec<Value> = Vec::new();
    for m in msgs {
        if m.get("role").and_then(Value::as_str) != Some("system") {
            kept.push(m);
            continue;
        }
        match m.get("content") {
            Some(Value::String(s)) => folded.push(Value::String(s.clone())),
            Some(Value::Array(blocks)) => folded.extend(blocks.iter().cloned()),
            _ => {}
        }
    }
    let mut blocks: Vec<Value> = Vec::new();
    match map.get("system") {
        Some(Value::String(s)) => {
            if !s.is_empty() {
                blocks.push(json!({ "type": "text", "text": s }));
            }
        }
        Some(Value::Array(existing)) => blocks.extend(existing.iter().cloned()),
        _ => {}
    }
    for f in folded {
        match f {
            Value::String(s) => {
                if !s.is_empty() {
                    blocks.push(json!({ "type": "text", "text": s }));
                }
            }
            other => blocks.push(other),
        }
    }
    if blocks.is_empty() {
        map.remove("system");
    } else {
        map.insert("system".into(), Value::Array(blocks));
    }
    map.insert("messages".into(), Value::Array(kept));
    true
}

/// Go `xaiBody`（xai_body.go:44）的 host 内整形；没有改动返回 None。
fn xai_shape(proto: XaiProto, body: &[u8]) -> Option<Vec<u8>> {
    let mut v: Value = serde_json::from_slice(body).ok()?;
    let map = v.as_object_mut()?;
    let mut dirty = tools_required_filled(map);
    match proto {
        XaiProto::Responses => {
            dirty |= without_null_reasoning_content(map);
        }
        XaiProto::Anthropic => {
            // Go: systemTurnsFolded(withoutStop(proto, body)) — stop 先删，再折 system。
            dirty |= without_stop(map, "stop_sequences");
            dirty |= system_turns_folded(map);
        }
        XaiProto::Chat => {
            dirty |= without_stop(map, "stop");
        }
    }
    if !dirty {
        return None;
    }
    serde_json::to_vec(&v).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── host 门控与字节不变 ──────────────────────────────────────────────

    #[test]
    fn non_xai_host_is_byte_identical() {
        let body = br#"{"model":"m","stop":["</block>"],"tools":[{"type":"function","name":"f","parameters":{"type":"object","properties":{}}}]}"#;
        let out = shape_outbound(
            XaiProto::Chat,
            "https://relay.example/v1/chat/completions",
            body,
        );
        assert!(matches!(out, Cow::Borrowed(_)));
        assert_eq!(out.as_ref(), body);
    }

    #[test]
    fn xai_host_clean_body_is_byte_identical() {
        let body = br#"{"model":"grok-4.7","tools":[{"type":"function","name":"Bash","parameters":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}],"input":[{"type":"reasoning","id":"rs_1","encrypted_content":"gAABblob"}]}"#;
        let out = shape_outbound(
            XaiProto::Responses,
            "https://api.x.ai/v1/responses",
            body,
        );
        assert!(matches!(out, Cow::Borrowed(_)));
        assert_eq!(out.as_ref(), body);
    }

    #[test]
    fn malformed_json_is_untouched() {
        let body = b"not json";
        assert_eq!(
            shape_outbound(XaiProto::Chat, "https://api.x.ai/v1/chat/completions", body)
                .as_ref(),
            body
        );
    }

    // ── toolsRequiredFilled（xai_body.go:206）───────────────────────────

    #[test]
    fn required_filled_in_all_three_tool_shapes() {
        let chat = br#"{"model":"m","tools":[{"type":"function","function":{"name":"Bash","parameters":{"type":"object","properties":{"command":{"type":"string"}},"required":null}}}],"messages":[]}"#;
        let out = shape_outbound(
            XaiProto::Chat,
            "https://api.x.ai/v1/chat/completions",
            chat,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["tools"][0]["function"]["parameters"]["required"], json!([]));

        let anthropic = br#"{"model":"m","tools":[{"name":"Bash","input_schema":{"type":"object","properties":{"command":{"type":"string"}}}}],"messages":[]}"#;
        let out = shape_outbound(
            XaiProto::Anthropic,
            "https://api.x.ai/v1/messages",
            anthropic,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["tools"][0]["input_schema"]["required"], json!([]));

        let responses = br#"{"model":"m","tools":[{"type":"function","name":"exec_command","parameters":{"type":"object","properties":{"cmd":{"type":"string"}}}}],"input":[]}"#;
        let out = shape_outbound(
            XaiProto::Responses,
            "https://api.x.ai/v1/responses",
            responses,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["tools"][0]["parameters"]["required"], json!([]));
    }

    #[test]
    fn required_filled_nested_and_null_on_non_object_dropped() {
        let body = json!({
            "model": "m",
            "tools": [{
                "type": "function",
                "name": "t",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "nested": {
                            "type": "object",
                            "properties": {"a": {"type": "string"}},
                            "required": null
                        },
                        "union": {
                            "anyOf": [
                                {"type": "object", "properties": {"id": {"type": "string"}}},
                                {"type": "string", "required": null}
                            ]
                        },
                        "tuple": {
                            "type": "object",
                            "items": [
                                {"type": "object", "properties": {"first": {"type": "string"}}}
                            ]
                        },
                        "multi": {"type": ["object", "null"]}
                    },
                    "required": null
                }
            }]
        });
        let raw = serde_json::to_vec(&body).unwrap();
        let out = shape_outbound(XaiProto::Responses, "https://api.x.ai/v1/responses", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        let p = &v["tools"][0]["parameters"];
        assert_eq!(p["required"], json!([]));
        assert_eq!(p["properties"]["nested"]["required"], json!([]));
        assert_eq!(p["properties"]["union"]["anyOf"][0]["required"], json!([]));
        assert!(p["properties"]["union"]["anyOf"][1].get("required").is_none());
        assert_eq!(
            p["properties"]["tuple"]["items"][0]["required"],
            json!([])
        );
        assert_eq!(p["properties"]["multi"]["required"], json!([]));
    }

    #[test]
    fn real_required_arrays_are_kept() {
        let body = br#"{"model":"fake/grok-4.7","tools":[{"type":"function","function":{"name":"Bash","parameters":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}}],"messages":[]}"#;
        let out = shape_outbound(
            XaiProto::Chat,
            "https://api.x.ai/v1/chat/completions",
            body,
        );
        assert!(matches!(out, Cow::Borrowed(_)));
        assert_eq!(out.as_ref(), body);
    }

    // ── Responses / Anthropic / Chat 专项 ────────────────────────────────

    #[test]
    fn responses_strips_null_reasoning_content_only() {
        let body = br#"{"model":"m","input":[{"type":"reasoning","id":"rs_1","summary":[{"type":"summary_text","text":"why"}],"content":null,"encrypted_content":"gAABblob"},{"type":"message","role":"user","content":"hi"},{"type":"reasoning","id":"rs_2","content":[{"type":"reasoning_text","text":"kept"}]}]}"#;
        let out = shape_outbound(
            XaiProto::Responses,
            "https://api.x.ai/v1/responses",
            body,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert!(v["input"][0].get("content").is_none());
        assert_eq!(v["input"][0]["encrypted_content"], "gAABblob");
        assert_eq!(v["input"][0]["id"], "rs_1");
        assert_eq!(v["input"][2]["content"][0]["text"], "kept");
    }

    #[test]
    fn anthropic_folds_system_turns_and_strips_stop_sequences() {
        let body = json!({
            "model": "m",
            "max_tokens": 100,
            "system": "top prompt",
            "stop_sequences": ["</block>"],
            "messages": [
                {"role": "user", "content": [{"type": "text", "text": "hello"}]},
                {"role": "system", "content": [{"type": "text", "text": "# Environment", "cache_control": {"type": "ephemeral"}}]},
                {"role": "assistant", "content": "ok"}
            ]
        });
        let raw = serde_json::to_vec(&body).unwrap();
        let out = shape_outbound(XaiProto::Anthropic, "https://api.x.ai/v1/messages", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert!(v.get("stop_sequences").is_none());
        let msgs = v["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 2);
        assert!(msgs.iter().all(|m| m["role"] != "system"));
        let sys = v["system"].as_array().unwrap();
        assert_eq!(sys.len(), 2);
        assert_eq!(sys[0], json!({"type": "text", "text": "top prompt"}));
        assert_eq!(sys[1]["text"], "# Environment");
        assert_eq!(sys[1]["cache_control"]["type"], "ephemeral");
    }

    #[test]
    fn anthropic_system_string_turn_and_empty_system() {
        let body = json!({
            "model": "m",
            "system": [{"type": "text", "text": "existing"}],
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "system", "content": "mid"}
            ]
        });
        let raw = serde_json::to_vec(&body).unwrap();
        let out = shape_outbound(XaiProto::Anthropic, "https://api.x.ai/v1/messages", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(
            v["system"],
            json!([
                {"type": "text", "text": "existing"},
                {"type": "text", "text": "mid"}
            ])
        );
        // 没有任何顶层 system 时，折入项新建顶层 system
        let body = json!({
            "model": "m",
            "messages": [{"role": "system", "content": "only"}]
        });
        let raw = serde_json::to_vec(&body).unwrap();
        let out = shape_outbound(XaiProto::Anthropic, "https://api.x.ai/v1/messages", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(
            v["system"],
            json!([{"type": "text", "text": "only"}])
        );
    }

    #[test]
    fn stop_removed_only_when_non_empty() {
        for (body, expect_keep) in [
            (json!({"model":"m","stop":["x"]}), false),
            (json!({"model":"m","stop":"x"}), false),
            (json!({"model":"m","stop":[]}), true),
            (json!({"model":"m","stop":""}), true),
            (json!({"model":"m","stop":null}), true),
        ] {
            let raw = serde_json::to_vec(&body).unwrap();
            let out = shape_outbound(
                XaiProto::Chat,
                "https://api.x.ai/v1/chat/completions",
                &raw,
            );
            let v: Value = serde_json::from_slice(&out).unwrap();
            assert_eq!(v.get("stop").is_some(), expect_keep, "body {body}");
        }
        let body = json!({"model":"m","stop_sequences":["</block>"]});
        let raw = serde_json::to_vec(&body).unwrap();
        let out = shape_outbound(XaiProto::Anthropic, "https://api.x.ai/v1/messages", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert!(v.get("stop_sequences").is_none());
    }

    #[test]
    fn xai_chat_does_not_touch_stop_sequences_and_vice_versa() {
        let chat = json!({"model":"m","stop_sequences":["x"],"stop":["y"]});
        let raw = serde_json::to_vec(&chat).unwrap();
        let out = shape_outbound(XaiProto::Chat, "https://api.x.ai/v1/chat/completions", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert!(v.get("stop").is_none());
        assert_eq!(v["stop_sequences"], json!(["x"]));
        let anthropic = json!({"model":"m","stop_sequences":["x"],"stop":["y"]});
        let raw = serde_json::to_vec(&anthropic).unwrap();
        let out = shape_outbound(XaiProto::Anthropic, "https://api.x.ai/v1/messages", &raw);
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert!(v.get("stop_sequences").is_none());
        assert_eq!(v["stop"], json!(["y"]));
    }

    // ── grok pattern 转写（grok_schema.go:24 / :40）─────────────────────

    #[test]
    fn ecma_class_for_rust_escapes_class_syntax() {
        assert_eq!(ecma_class_for_rust("^[^\\s[\\]]+$"), "^[^\\s\\[\\]]+$");
        assert_eq!(ecma_class_for_rust("[a&&b]"), "[a&\\&b]");
        assert_eq!(ecma_class_for_rust("[a--b]"), "[a-\\-b]");
        assert_eq!(ecma_class_for_rust("[a~~b]"), "[a~\\~b]");
        assert_eq!(ecma_class_for_rust("ab[c]"), "ab[c]");
        assert_eq!(ecma_class_for_rust("[a\\[b]"), "[a\\[b]");
        assert_eq!(ecma_class_for_rust("[a\\]b]"), "[a\\]b]");
        assert_eq!(ecma_class_for_rust("[\\&&]"), "[\\&&]");
        // 幂等
        let once = ecma_class_for_rust("[a&&b[x]--c[[]");
        assert_eq!(ecma_class_for_rust(&once), once);
    }

    #[test]
    fn pattern_transcribed_on_api_xai_and_relay_grok_models() {
        let body = json!({
            "model": "xai/grok-4.6",
            "messages": [{"role": "user", "content": "hi"}],
            "tools": [{
                "type": "function",
                "function": {
                    "name": "brk",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "cls": {"type": "string", "pattern": "^[^\\s[\\]]+$"},
                            "amp": {"type": "string", "pattern": "[a&&b]"},
                            "nested": {"anyOf": [{"type": "string", "pattern": "[x[]"}]},
                            "items": {"type": "array", "items": {"type": "string", "pattern": "[y[]"}},
                            "defs": {"$defs": {"d": {"type": "string", "pattern": "[z[]"}}}
                        }
                    }
                }
            }]
        });
        let raw = serde_json::to_vec(&body).unwrap();

        // 1) api.x.ai host（模型名不是 grok 也转）
        let mut xai_body = body.clone();
        xai_body["model"] = json!("m");
        let xai_raw = serde_json::to_vec(&xai_body).unwrap();
        let out = shape_outbound(
            XaiProto::Chat,
            "https://api.x.ai/v1/chat/completions",
            &xai_raw,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        let p = &v["tools"][0]["function"]["parameters"]["properties"];
        assert_eq!(p["cls"]["pattern"], "^[^\\s\\[\\]]+$");
        assert_eq!(p["amp"]["pattern"], "[a&\\&b]");
        assert_eq!(p["nested"]["anyOf"][0]["pattern"], "[x\\[]");
        assert_eq!(p["items"]["items"]["pattern"], "[y\\[]");
        assert_eq!(p["defs"]["$defs"]["d"]["pattern"], "[z\\[]");

        // 2) 中转 host，模型裸名 grok 开头（含前缀也识别）
        let out = shape_outbound(
            XaiProto::Chat,
            "https://relay.example/v1/chat/completions",
            &raw,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(
            v["tools"][0]["function"]["parameters"]["properties"]["cls"]["pattern"],
            "^[^\\s\\[\\]]+$"
        );

        // 3) 非 grok 模型 + 非 xai host：字节不变
        let mut other_body = body.clone();
        other_body["model"] = json!("relay/gpt-5");
        let other_raw = serde_json::to_vec(&other_body).unwrap();
        let out = shape_outbound(
            XaiProto::Chat,
            "https://relay.example/v1/chat/completions",
            &other_raw,
        );
        assert!(matches!(out, Cow::Borrowed(_)));
        assert_eq!(out.as_ref(), other_raw);
    }

    #[test]
    fn pattern_transcription_is_idempotent() {
        let body = json!({
            "model": "grok-4.6",
            "tools": [{"type": "function", "function": {
                "name": "f",
                "parameters": {"type": "object", "properties": {
                    "p": {"type": "string", "pattern": "^[^\\s[\\]]+$"}
                }}
            }}]
        });
        let raw = serde_json::to_vec(&body).unwrap();
        let once = shape_outbound(
            XaiProto::Chat,
            "https://relay.example/v1/chat/completions",
            &raw,
        )
        .into_owned();
        let twice = shape_outbound(
            XaiProto::Chat,
            "https://relay.example/v1/chat/completions",
            &once,
        );
        assert_eq!(twice.as_ref(), once.as_slice());
        let v: Value = serde_json::from_slice(&twice).unwrap();
        assert_eq!(
            v["tools"][0]["function"]["parameters"]["properties"]["p"]["pattern"],
            "^[^\\s\\[\\]]+$"
        );
    }

    #[test]
    fn pattern_walker_skips_data_and_tools_schema_contexts() {
        let body = json!({
            "model": "grok-4.6",
            "tools": [
                {"type": "function", "function": {"name": "f",
                    "parameters": {"type": "object", "properties": {
                        "p": {"type": "string", "pattern": "[a&&b]", "default": "[x[y]", "examples": ["[q[]"]}
                    }}}},
                {"type": "function", "name": "anth", "input_schema": {"type": "object", "properties": {
                    "q": {"type": "string", "pattern": "[c--d]"}
                }}}
            ]
        });
        let raw = serde_json::to_vec(&body).unwrap();
        let out = shape_outbound(
            XaiProto::Chat,
            "https://relay.example/v1/chat/completions",
            &raw,
        );
        let v: Value = serde_json::from_slice(&out).unwrap();
        let p = &v["tools"][0]["function"]["parameters"]["properties"]["p"];
        assert_eq!(p["pattern"], "[a&\\&b]");
        assert_eq!(p["default"], "[x[y]");
        assert_eq!(p["examples"][0], "[q[]");
        assert_eq!(
            v["tools"][1]["input_schema"]["properties"]["q"]["pattern"],
            "[c-\\-d]"
        );
    }
}
