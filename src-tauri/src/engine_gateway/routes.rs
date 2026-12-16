//! 路由（合同 C2/C3/C4/C5 的 HTTP 面）。
use std::borrow::Cow;

use serde_json::Value;

use super::effort::Proto;
use super::httpd::{Reply, Request};

/// 请求侧 tool-loop guard 的统一挂点（Go `serveAgent` 的 toolLoopGuard，
/// middleware.go:49）：bodyprep 之后、任何 intercept/翻译/转发之前。
/// 第 8 轮返回追加提示后的新请求；第 9 轮直接返回网关本地代答 Reply。
fn apply_tool_loop<'a>(proto: Proto, request: &'a Request) -> Result<Cow<'a, Request>, Reply> {
    match super::tool_loop::guard(proto, &request.body) {
        super::tool_loop::RequestGuard::Pass => Ok(Cow::Borrowed(request)),
        super::tool_loop::RequestGuard::Replace(body) => Ok(Cow::Owned(Request {
            method: request.method.clone(),
            path: request.path.clone(),
            headers: request.headers.clone(),
            body,
        })),
        super::tool_loop::RequestGuard::Stop(reply) => Err(reply),
    }
}

/// `/v1/models` 行构造（model_bridge.rs parse_models_catalog_rows 读的
/// 字段一个都不能少：id / context_window / max_output_tokens /
/// modalities.input）。
fn model_row(provider_id: &str, row: &super::catalog::VendorRow) -> Value {
    let mut object = serde_json::json!({
        "id": format!("{}/{}", provider_id, row.id),
        "object": "model",
        "type": "model",
        "created": 0,
        "created_at": "2025-01-01T00:00:00Z",
        "owned_by": provider_id,
        "display_name": row.raw.get("display_name").cloned().unwrap_or(Value::String(row.id.clone())),
        "context_window": row.context_window,
        "context_length": row.context_window,
        "max_input_tokens": row.context_window,
        "max_output_tokens": row.max_output,
    });
    // 厂商原行里的 reasoning_levels 等描述字段透传（不在 object 里的才补）。
    if let (Some(dst), Some(src)) = (object.as_object_mut(), row.raw.as_object()) {
        for (k, v) in src {
            if !dst.contains_key(k) && k != "id" {
                dst.insert(k.clone(), v.clone());
            }
        }
    }
    let mut input = vec!["text"];
    if row.images && !input.contains(&"image") {
        input.push("image");
    }
    object.as_object_mut().expect("object literal").insert(
        "modalities".into(),
        serde_json::json!({ "input": input, "output": ["text"] }),
    );
    object
}

// 成员强度后缀（`…:max`）的请求改写不在这里做：失败转移让一个请求可能依次
// 打几个成员，每个成员带自己的固定强度——chat/responses/messages 处理器按候选
// 各调 `groups::body_for`（Go `withEffort` 同语义，模型后缀由 groups 剥掉）。

/// 入站 Accept（Go 4652b31c1 agentAccept 的路由侧半边）：直通透传体要带
/// agent 自己的 Accept 问厂商；缺省/空串保持引擎默认 `application/json`。
fn accept_of(request: &Request) -> &str {
    request
        .header("accept")
        .filter(|a| !a.trim().is_empty())
        .unwrap_or("application/json")
}

/// 全部来源的目录行（来源 id, 行）：`/v1/models` 与 `/v1/codex/models` 共用。
/// 先拍一份来源快照再放锁：目录要联网抓厂商，持 store 锁等网络会让所有 chat
/// 请求（resolve 要同一把锁）陪着等（2026-10-31 storage 锁事故同款）。
fn catalog_rows(
    gateway: &super::Gateway,
) -> Result<Vec<(String, super::catalog::VendorRow)>, Reply> {
    let providers: Vec<super::store::Provider> = match gateway.store.lock() {
        Ok(s) => s.providers().to_vec(),
        Err(_) => return Err(Reply::error(500, "store poisoned")),
    };
    // Codex 订阅账号的 codex/* 行与其它来源并发抓（自带 10s 超时 +
    // 失败退避，慢/挂都不拖别人）。
    let (mut rows, codex_rows, grok_rows, claude_rows, antigravity_rows) =
        std::thread::scope(|scope| {
            let codex = scope.spawn(|| super::codex_account::listed_rows(&providers));
            let grok = scope.spawn(|| super::grok_account::listed_rows(&providers));
            let claude = scope.spawn(|| super::claude_account::listed_rows(&providers));
            let antigravity = scope.spawn(|| super::antigravity_account::listed_rows(&providers));
            gateway.catalog.prewarm(&providers);
            let mut rows = Vec::new();
            for provider in &providers {
                for row in gateway.catalog.listed(provider) {
                    rows.push((provider.id.clone(), row));
                }
            }
            (
                rows,
                codex.join().unwrap_or_default(),
                grok.join().unwrap_or_default(),
                claude.join().unwrap_or_default(),
                antigravity.join().unwrap_or_default(),
            )
        });
    for row in codex_rows {
        rows.push((super::codex_account::CODEX_ID.to_string(), row));
    }
    for row in grok_rows {
        rows.push((super::grok_account::GROK_ID.to_string(), row));
    }
    for row in claude_rows {
        rows.push((super::claude_account::CLAUDE_ID.to_string(), row));
    }
    for row in antigravity_rows {
        rows.push((super::antigravity_account::AGY_ID.to_string(), row));
    }
    Ok(rows)
}

pub fn route(request: &Request, gateway: &super::Gateway) -> Reply {
    // CLI/外部进程写的 providers.json 立即可见（magpie heldFresh 语义）。
    let read_blocked = {
        let mut store = match gateway.store.lock() {
            Ok(store) => store,
            Err(_) => return Reply::error(500, "providers store is unavailable"),
        };
        store.reload();
        store.read_blocked().map(str::to_string)
    };
    if let Some(reason) = read_blocked {
        // Do not answer from the fail-open empty table: the UI must show a
        // configuration problem instead of making every source look deleted.
        return Reply::error(503, &format!("providers.json is read-only: {reason}"));
    }
    let path = request.path.split('?').next().unwrap_or("");
    match (request.method.as_str(), path) {
        ("GET", "/v1/models") => {
            let rows = match catalog_rows(gateway) {
                Ok(r) => r,
                Err(reply) => return reply,
            };
            let data: Vec<Value> = rows.iter().map(|(pid, row)| model_row(pid, row)).collect();
            Reply::json(200, &serde_json::json!({ "object": "list", "data": data }))
        }
        ("GET", "/v1/codex/models") => {
            // Codex 自己形状的目录（model_catalog_url 读它；/v1/models 对 Codex 不可读）。
            let rows = match catalog_rows(gateway) {
                Ok(r) => r,
                Err(reply) => return reply,
            };
            let version = request
                .path
                .split_once('?')
                .and_then(|(_, q)| q.split('&').find_map(|kv| kv.strip_prefix("client_version=")))
                .unwrap_or("");
            let (body, left_out) = super::codex_catalog::build(&rows, version);
            if left_out > 0 {
                super::httpd::note_header("X-Magpie-Left-Out", &left_out.to_string());
            }
            Reply::Json { status: 200, body }
        }
        ("GET", "/v1/magpie/quotas") => {
            // C3：无参 = force（现场问供应商）；?kept=1 = 读 60s 缓存。
            let kept = request
                .path
                .split_once('?')
                .map(|(_, query)| query.split('&').any(|pair| pair == "kept=1"))
                .unwrap_or(false);
            Reply::json(
                200,
                &serde_json::json!({
                    "object": "list",
                    "data": super::quotas::quota_entries(gateway, !kept),
                }),
            )
        }
        ("POST", "/v1/chat/completions") | ("POST", "/chat/completions") => {
            // 入站体预处理（bodyprep.rs，Go base64_input.go + body_text.go）：
            // Go 里 textBody 在读体出口（request_bounds.go:284）、stdBase64Body
            // 在 serve() 最前（gateway.go:2544），都在任何路由/翻译/bodycap
            // 之前。Rust 的读体在 httpd.rs `handle`、路由入口在这里——所以
            // 接在 route() 拿到体之后、进任何处理器（含 codex/grok 拦截：
            // 它们也要解析并转发这个体）之前。体没变时零拷贝借回原请求。
            // Err（redact 开态扫不了的体）= fails-closed 拒发 503（Go
            // maskStatus 非拦截分支，internal/gateway/redact.go:229）。
            let req = match super::bodyprep::try_prepared_request(request, super::effort::Proto::Chat) {
                Ok(req) => req,
                Err(e) => return Reply::error(503, &e),
            };
            let req = match apply_tool_loop(Proto::Chat, &req) {
                Ok(g) => g,
                Err(reply) => return reply,
            };
            let request = &*req;
            if let Some(reply) = super::codex_account::intercept(gateway, request, super::effort::Proto::Chat) {
                return reply;
            }
            if let Some(reply) = super::grok_account::intercept(gateway, request, super::effort::Proto::Chat) {
                return reply;
            }
            // Antigravity（Gemini 订阅）的 Code Assist 桥：三个入站协议都接。
            if let Some(reply) = super::antigravity_account::intercept(gateway, request, super::effort::Proto::Chat) {
                return reply;
            }
            let body = &request.body;
            super::chat::forward(gateway, &request.headers, &body)
        }
        ("POST", "/v1/responses") | ("POST", "/responses") => {
            // codex 的母语端点（T4）：直通优先，翻译路径复用 chat 全链。
            // Codex 订阅账号（合成来源 codex）接不住真实来源的请求先在这里处理。
            let req = match super::bodyprep::try_prepared_request(request, super::effort::Proto::Responses) {
                Ok(req) => req,
                Err(e) => return Reply::error(503, &e),
            };
            let req = match apply_tool_loop(Proto::Responses, &req) {
                Ok(g) => g,
                Err(reply) => return reply,
            };
            let request = &*req;
            if let Some(reply) = super::codex_account::intercept(gateway, request, super::effort::Proto::Responses) {
                return reply;
            }
            if let Some(reply) = super::grok_account::intercept(gateway, request, super::effort::Proto::Responses) {
                return reply;
            }
            // Antigravity（Gemini 订阅）的 Code Assist 桥：三个入站协议都接。
            if let Some(reply) = super::antigravity_account::intercept(gateway, request, super::effort::Proto::Responses) {
                return reply;
            }
            let body = &request.body;
            super::responses::handle_with_accept(gateway, accept_of(request), &body)
        }
        ("POST", "/v1/responses/compact") | ("POST", "/responses/compact") => {
            // OpenAI 的一元压缩（Go responses_compact.go，d4ac6cbfb 世代）：
            // 直通 relay 到来源的 responses 基址，或翻译路径跑一次摘要。
            // bodyprep 与 /v1/responses 同口径；订阅拦截不挂——Go 的
            // responsesCompact 走 serveAgent 的账号分支，这里只落通用来源。
            let req = match super::bodyprep::try_prepared_request(request, super::effort::Proto::Responses) {
                Ok(req) => req,
                Err(e) => return Reply::error(503, &e),
            };
            let request = &*req;
            super::responses::compact(gateway, accept_of(request), &request.body)
        }
        ("POST", "/v1/messages/count_tokens") | ("POST", "/messages/count_tokens") => {
            // Go countTokens：厂商有 anthropic 基址就转它的计数，不支持/没有就本地粗估。
            // 计数前同样跑 bodyprep（Go 在这里显式调 stdBase64Body，gateway.go:2112，
            // 注释：按将要发送的形态计数）——转发给厂商计数的体必须与真发的同形态。
            let req = match super::bodyprep::try_prepared_request(request, super::effort::Proto::Anthropic) {
                Ok(req) => req,
                Err(e) => return Reply::error(503, &e),
            };
            let request = &*req;
            super::messages::count_tokens(gateway, accept_of(request), &request.body)
        }
        ("POST", "/v1/messages") | ("POST", "/messages") => {
            // anthropic Messages 端点（T3）：直通优先 + chat 翻译路径。
            let req = match super::bodyprep::try_prepared_request(request, super::effort::Proto::Anthropic) {
                Ok(req) => req,
                Err(e) => return Reply::error(503, &e),
            };
            let req = match apply_tool_loop(Proto::Anthropic, &req) {
                Ok(g) => g,
                Err(reply) => return reply,
            };
            let request = &*req;
            if let Some(reply) = super::codex_account::intercept(gateway, request, super::effort::Proto::Anthropic) {
                return reply;
            }
            if let Some(reply) = super::grok_account::intercept(gateway, request, super::effort::Proto::Anthropic) {
                return reply;
            }
            // Antigravity（Gemini 订阅）的 Code Assist 桥：三个入站协议都接。
            if let Some(reply) = super::antigravity_account::intercept(gateway, request, super::effort::Proto::Anthropic) {
                return reply;
            }
            // Claude 订阅桥（anthropic 原生入站——chat/responses 入站是桥的
            // 差距项，见 claude_account.rs 头注；不在这两个臂挂）。
            if let Some(reply) = super::claude_account::intercept(gateway, request, super::effort::Proto::Anthropic) {
                return reply;
            }
            let body = &request.body;
            super::messages::handle_with_accept(gateway, accept_of(request), &body)
        }
        (method, path) if method == "GET" && path.starts_with("/v1/models/group/") => {
            // C4 组宣告探针：组在 → 200（列成员行），不在 → 404。
            let id = path.trim_start_matches("/v1/models/group/");
            let store = match gateway.store.lock() {
                Ok(s) => s,
                Err(_) => return Reply::error(500, "store poisoned"),
            };
            match store.group(id) {
                Some(group) => {
                    let rows: Vec<Value> = group
                        .members
                        .iter()
                        .map(|m| serde_json::json!({ "id": m, "object": "model", "type": "model" }))
                        .collect();
                    Reply::json(200, &serde_json::json!({ "object": "list", "data": rows }))
                }
                None => Reply::error(404, &format!("no group: {id}")),
            }
        }
        _ => Reply::error(
            404,
            "magpie serves /v1/models, /v1/codex/models, /v1/chat/completions, /v1/responses (+ /compact), /v1/messages (+ /count_tokens) and /v1/magpie/quotas",
        ),
    }
}

// =====================================================================
// 测试：请求侧 tool-loop guard 的路由层接入（假厂商计请求数）
// =====================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine_gateway::tool_loop::test_support::{codex_read, tool_turns};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    struct Sandbox {
        dir: std::path::PathBuf,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn sandbox(providers_json: &str) -> (super::super::Gateway, Sandbox) {
        let lock = super::super::TEST_SANDBOX_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "marionette-engine-routes-{}-{}",
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(dir.join("magpie")).expect("temp config dir");
        std::fs::write(dir.join("magpie").join("providers.json"), providers_json)
            .expect("providers.json");
        let prior_xdg = std::env::var("XDG_CONFIG_HOME").ok();
        std::env::set_var("XDG_CONFIG_HOME", &dir);
        let gateway = super::super::Gateway::open().expect("gateway");
        match &prior_xdg {
            Some(p) => std::env::set_var("XDG_CONFIG_HOME", p),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        (
            gateway,
            Sandbox {
                dir,
                _lock: lock,
            },
        )
    }

    struct FakeVendor {
        base: String,
        asked: Arc<AtomicUsize>,
        last: Arc<Mutex<String>>,
    }

    /// 本地假厂商（同 messages.rs 的 FakeVendor）：读完整请求记档，按入站
    /// 是否 `stream:true` 回 chat JSON / chat SSE；计被请求次数。
    fn fake_vendor() -> FakeVendor {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind fake vendor");
        let port = listener.local_addr().expect("port").port();
        let asked = Arc::new(AtomicUsize::new(0));
        let last = Arc::new(Mutex::new(String::new()));
        let asked_t = asked.clone();
        let last_t = last.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let mut reader = BufReader::new(match stream.try_clone() {
                    Ok(s) => s,
                    Err(_) => continue,
                });
                let mut start = String::new();
                if reader.read_line(&mut start).unwrap_or(0) == 0 {
                    continue;
                }
                let mut length = 0usize;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        break;
                    }
                    let trimmed = line.trim_end();
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = trimmed.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            length = v.trim().parse().unwrap_or(0);
                        }
                    }
                }
                let mut body = vec![0u8; length];
                if length > 0 {
                    let _ = reader.read_exact(&mut body);
                }
                let body_str = String::from_utf8_lossy(&body).into_owned();
                asked_t.fetch_add(1, Ordering::SeqCst);
                *last_t.lock().unwrap_or_else(|p| p.into_inner()) = body_str.clone();
                let stream_wanted = body_str.contains("\"stream\":true");
                let (content_type, reply): (&str, String) = if stream_wanted {
                    (
                        "text/event-stream",
                        concat!(
                            "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"model\":\"deepseek-v4-pro\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"read it\"}}]}\n\n",
                            "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"model\":\"deepseek-v4-pro\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":2,\"total_tokens\":12}}\n\n",
                            "data: [DONE]\n\n"
                        )
                        .to_string(),
                    )
                } else {
                    (
                        "application/json",
                        r#"{"id":"c1","object":"chat.completion","model":"deepseek-v4-pro","choices":[{"index":0,"message":{"role":"assistant","content":"read it"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}"#.to_string(),
                    )
                };
                let mut stream = stream;
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    content_type,
                    reply.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(reply.as_bytes());
                let _ = stream.flush();
            }
        });
        FakeVendor {
            base: format!("http://127.0.0.1:{port}"),
            asked,
            last,
        }
    }

    fn req(path: &str, body: String) -> Request {
        Request {
            method: "POST".into(),
            path: path.into(),
            headers: vec![("content-type".into(), "application/json".into())],
            body: body.into_bytes(),
        }
    }

    fn reply_bytes(reply: Reply) -> (u16, String, Vec<u8>) {
        match reply {
            Reply::Json { status, body } => (status, "application/json".into(), body),
            Reply::Stream {
                status,
                content_type,
                mut reader,
            } => {
                let mut body = Vec::new();
                reader.read_to_end(&mut body).expect("read stream");
                (status, content_type, body)
            }
        }
    }

    #[test]
    fn routes_tool_loop_ninth_turn_is_answered_locally_without_vendor() {
        for proto in [Proto::Chat, Proto::Responses, Proto::Anthropic] {
            for stream in [false, true] {
                let vendor = fake_vendor();
                let providers = format!(
                    r#"{{"providers":[{{"id":"wb","name":"WorkBuddy","key":"k","chat":"{}/v1"}}]}}"#,
                    vendor.base
                );
                let (gateway, _sandbox) = sandbox(&providers);
                let path = match proto {
                    Proto::Chat => "/v1/chat/completions",
                    Proto::Responses => "/v1/responses",
                    Proto::Anthropic => "/v1/messages",
                };
                let body = tool_turns(proto, crate::engine_gateway::tool_loop::TOOL_LOOP_STOPS, &codex_read, stream, &[]);
                let reply = super::route(&req(path, body), &gateway);
                let (status, content_type, bytes) = reply_bytes(reply);
                assert_eq!(status, 200, "{proto:?}/{stream}");
                assert_eq!(
                    vendor.asked.load(Ordering::SeqCst),
                    0,
                    "{proto:?}/{stream}: vendor was asked for a looping turn"
                );
                if stream {
                    assert!(content_type.contains("event-stream"));
                }
                let text = String::from_utf8(bytes).unwrap();
                assert!(text.contains("This turn was stopped"), "{proto:?}/{stream}: {text}");
                let done = match (proto, stream) {
                    (Proto::Chat, true) => "data: [DONE]",
                    (Proto::Chat, false) => "\"finish_reason\":\"stop\"",
                    (Proto::Responses, true) => "\"type\":\"response.completed\"",
                    (Proto::Responses, false) => "\"status\":\"completed\"",
                    (Proto::Anthropic, true) => "\"type\":\"message_stop\"",
                    (Proto::Anthropic, false) => "\"stop_reason\":\"end_turn\"",
                };
                assert!(text.contains(done), "{proto:?}/{stream} missing {done}: {text}");
            }
        }
    }

    #[test]
    fn routes_tool_loop_eighth_turn_nudges_body_and_reaches_vendor() {
        let nudge = crate::engine_gateway::tool_loop::TOOL_LOOP_NUDGE
            .replace("{}", &crate::engine_gateway::tool_loop::TOOL_LOOP_REPEATS.to_string());
        for proto in [Proto::Chat, Proto::Responses, Proto::Anthropic] {
            let vendor = fake_vendor();
            let providers = format!(
                r#"{{"providers":[{{"id":"wb","name":"WorkBuddy","key":"k","chat":"{}/v1"}}]}}"#,
                vendor.base
            );
            let (gateway, _sandbox) = sandbox(&providers);
            let path = match proto {
                Proto::Chat => "/v1/chat/completions",
                Proto::Responses => "/v1/responses",
                Proto::Anthropic => "/v1/messages",
            };
            let body = tool_turns(proto, crate::engine_gateway::tool_loop::TOOL_LOOP_REPEATS, &codex_read, false, &[]);
            let reply = super::route(&req(path, body), &gateway);
            let (status, _, bytes) = reply_bytes(reply);
            assert_eq!(status, 200, "{proto:?}");
            assert_eq!(vendor.asked.load(Ordering::SeqCst), 1, "{proto:?}");
            let sent = vendor.last.lock().unwrap_or_else(|p| p.into_inner()).clone();
            assert_eq!(sent.matches(&nudge).count(), 1, "{proto:?}: {sent}");
            assert!(sent.contains("sed -n 1,200p src/parser.rs"), "{proto:?}: {sent}");
            // 翻译/直通后的应答里仍是厂商的文本
            assert!(String::from_utf8_lossy(&bytes).contains("read it"), "{proto:?}");
        }
    }
}
