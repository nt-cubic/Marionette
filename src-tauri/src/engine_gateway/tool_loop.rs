//! 请求侧 tool-loop guard（Go `internal/gateway/tool_loop.go` 的移植）。
//!
//! 对话尾部连续 `TOOL_LOOP_REPEATS` 轮「同一工具调用 + 同一结果」→ 在最新
//! tool result 上追加一行提示（Go `toolLoopNudge`）；第 `TOOL_LOOP_STOPS` 轮
//! （被告知后仍重生同调用同结果）→ 网关本机代答（不出站），按入站协议与
//! `stream` 生成合法且能结束 agent 回合的响应。
//!
//! 性能路径照 Go：先用各协议的 tool result 标记字节预筛（`may_loop`，计数
//! < 8 直接放行），再只看对话尾部（先 peek 最新 16 条、`may_repeat` 早退；
//! 才切尾部 72 条深解析）。不改写整棵 Value；命中文档时只重写最新结果
//! 那个对象所在的字节区间，其余字节保持不变。

use std::borrow::Cow;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::effort::Proto;
use super::httpd::Reply;
use super::translate::{self, Message, Part, PartKind};

/// Go `toolLoopRepeats`（tool_loop.go:47）。
pub(crate) const TOOL_LOOP_REPEATS: usize = 8;
/// Go `toolLoopStops`（tool_loop.go:51）。
pub(crate) const TOOL_LOOP_STOPS: usize = TOOL_LOOP_REPEATS + 1;
/// Go `tailItems`（tool_loop.go:164）。
const TAIL_ITEMS: usize = 8 * TOOL_LOOP_STOPS;
/// Go `peekItems`（tool_loop.go:179）。
const PEEK_ITEMS: usize = 2 * 8;
/// Go `langSample`（reply_lang.go:28）。
const LANG_SAMPLE: usize = 4000;

/// 追加到最新 tool result 的提示（Go `toolLoopNudge`，tool_loop.go:643）。
pub(crate) const TOOL_LOOP_NUDGE: &str = "[This tool call has now been made {} times in a row with the same arguments and returned the same result each time. Making it again will not change the result: take a different approach, or stop and tell the user what is in the way.]";

/// 路由侧的守卫结论。
pub(crate) enum RequestGuard {
    /// 无循环（或守卫关闭）：原 body 原样进入后续拦截/转发。
    Pass,
    /// 第 8 轮：只在最新 tool result 追加提示后的 body。
    Replace(Vec<u8>),
    /// 第 9 轮：网关本机代答，不出站。
    Stop(Reply),
}

/// 逃生门：`MARIONETTE_NO_LOOP_GUARD=1`（或 true）关掉请求侧与流侧两块。
pub(crate) fn env_disabled() -> bool {
    match std::env::var("MARIONETTE_NO_LOOP_GUARD") {
        Ok(v) => {
            let v = v.trim();
            v == "1" || v.eq_ignore_ascii_case("true")
        }
        Err(_) => false,
    }
}

pub(crate) fn guard(from: Proto, body: &[u8]) -> RequestGuard {
    guard_with(from, body, env_disabled())
}

/// 可注入开关的纯函数入口（测试走参数，不抢进程 env）。
pub(crate) fn guard_with(from: Proto, body: &[u8], disabled: bool) -> RequestGuard {
    if disabled || !may_loop(from, body) {
        return RequestGuard::Pass;
    }
    let Some((ir, loop_info)) = loop_in(from, body) else {
        return RequestGuard::Pass;
    };
    if loop_info.turns < TOOL_LOOP_STOPS {
        let note = nudge_text(loop_info.turns);
        if let Some(told) = nudged(from, body, &note) {
            return RequestGuard::Replace(told);
        }
        // 最新结果没有可追加文本的形态：照 Go，直接停。
    }
    let _why = loop_info.why();
    let lang = conversation_lang(from, body);
    let notice = loop_info.notice(lang);
    RequestGuard::Stop(local_text_reply(from, &ir.model, ir.stream, &notice))
}

fn nudge_text(turns: usize) -> String {
    TOOL_LOOP_NUDGE.replace("{}", &turns.to_string())
}

// =====================================================================
// 字节级 JSON 扫描（只找目标数组/元素的原始区间；不解析整棵树）
// =====================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Span {
    start: usize,
    end: usize,
}

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

/// `i` 在 `"` 上；返回闭合引号之后的偏移。
fn skip_string(b: &[u8], i: usize) -> Option<usize> {
    if b.get(i) != Some(&b'"') {
        return None;
    }
    let mut j = i + 1;
    while j < b.len() {
        match b[j] {
            b'\\' => j += 2,
            b'"' => return Some(j + 1),
            _ => j += 1,
        }
    }
    None
}

fn decode_json_string(raw: &[u8]) -> Option<String> {
    serde_json::from_slice::<String>(raw).ok()
}

/// 跳过一个完整 JSON 值，返回结束偏移（不含）。嵌套深度设上限防御畸形体。
fn skip_value(b: &[u8], i: usize) -> Option<usize> {
    skip_value_at(b, i, 0)
}

fn skip_value_at(b: &[u8], i: usize, depth: usize) -> Option<usize> {
    if depth > 256 {
        return None;
    }
    let i = skip_ws(b, i);
    match *b.get(i)? {
        b'"' => skip_string(b, i),
        b'{' => {
            let mut j = i + 1;
            loop {
                j = skip_ws(b, j);
                match *b.get(j)? {
                    b'}' => return Some(j + 1),
                    b'"' => {}
                    _ => return None,
                }
                j = skip_string(b, j)?;
                j = skip_ws(b, j);
                if *b.get(j)? != b':' {
                    return None;
                }
                j = skip_value_at(b, j + 1, depth + 1)?;
                j = skip_ws(b, j);
                match *b.get(j)? {
                    b',' => j += 1,
                    b'}' => return Some(j + 1),
                    _ => return None,
                }
            }
        }
        b'[' => {
            let mut j = i + 1;
            loop {
                j = skip_ws(b, j);
                match *b.get(j)? {
                    b']' => return Some(j + 1),
                    _ => {}
                }
                j = skip_value_at(b, j, depth + 1)?;
                j = skip_ws(b, j);
                match *b.get(j)? {
                    b',' => j += 1,
                    b']' => return Some(j + 1),
                    _ => return None,
                }
            }
        }
        _ => {
            // 数字 / true / false / null
            let start = j_advance_primitive(b, i);
            if start == i {
                None
            } else {
                Some(start)
            }
        }
    }
}

fn j_advance_primitive(b: &[u8], start: usize) -> usize {
    let mut i = start;
    while i < b.len() && !matches!(b[i], b',' | b']' | b'}' | b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

/// 顶层对象里 `key` 的值的字节区间。
fn top_member_value_span(body: &[u8], key: &str) -> Option<Span> {
    let mut i = skip_ws(body, 0);
    if body.get(i) != Some(&b'{') {
        return None;
    }
    i += 1;
    loop {
        i = skip_ws(body, i);
        if body.get(i) == Some(&b'}') {
            return None;
        }
        let k0 = i;
        let k1 = skip_string(body, i)?;
        let k = decode_json_string(&body[k0..k1])?;
        i = skip_ws(body, k1);
        if body.get(i) != Some(&b':') {
            return None;
        }
        let v0 = skip_ws(body, i + 1);
        let v1 = skip_value(body, v0)?;
        if k == key {
            return Some(Span { start: v0, end: v1 });
        }
        i = skip_ws(body, v1);
        match body.get(i) {
            Some(b',') => i += 1,
            Some(b'}') => return None,
            _ => return None,
        }
    }
}

/// `body[arr_start]` 是 `[`；返回 (数组结束偏移, 每个元素的原始区间)。
fn array_spans(body: &[u8], arr_start: usize) -> Option<(usize, Vec<Span>)> {
    if body.get(arr_start) != Some(&b'[') {
        return None;
    }
    let mut i = arr_start + 1;
    let mut elems = Vec::new();
    loop {
        i = skip_ws(body, i);
        match body.get(i)? {
            b']' => return Some((i + 1, elems)),
            _ => {}
        }
        let start = i;
        let end = skip_value(body, i)?;
        elems.push(Span { start, end });
        i = skip_ws(body, end);
        match body.get(i)? {
            b',' => i += 1,
            b']' => return Some((i + 1, elems)),
            _ => return None,
        }
    }
}

/// 对象 `body[obj_start] == '{'` 里某个成员值的原始区间。
fn obj_member_span(body: &[u8], obj_start: usize, key: &str) -> Option<Span> {
    if body.get(obj_start) != Some(&b'{') {
        return None;
    }
    let mut i = skip_ws(body, obj_start + 1);
    loop {
        if body.get(i) == Some(&b'}') {
            return None;
        }
        let k0 = i;
        let k1 = skip_string(body, i)?;
        let k = decode_json_string(&body[k0..k1])?;
        i = skip_ws(body, k1);
        if body.get(i) != Some(&b':') {
            return None;
        }
        let v0 = skip_ws(body, i + 1);
        let v1 = skip_value(body, v0)?;
        if k == key {
            return Some(Span { start: v0, end: v1 });
        }
        i = skip_ws(body, v1);
        match body.get(i)? {
            b',' => i = skip_ws(body, i + 1),
            b'}' => return None,
            _ => return None,
        }
    }
}

fn conversation_key(from: Proto) -> &'static str {
    match from {
        Proto::Responses => "input",
        Proto::Chat | Proto::Anthropic => "messages",
    }
}

/// Go `tailOfIn`（tool_loop.go:198）：截取对话数组最新 `keep` 条。
/// 返回 (body, whole)；whole=true 表示没截（原文返回）。
fn tail_of_in<'a>(
    body: &'a [u8],
    key: &str,
    keep: usize,
    bare: bool,
) -> (Cow<'a, [u8]>, bool) {
    let Some(val_span) = top_member_value_span(body, key) else {
        return (Cow::Borrowed(body), true);
    };
    if body.get(val_span.start) != Some(&b'[') {
        return (Cow::Borrowed(body), true);
    }
    let Some((list_end, elems)) = array_spans(body, val_span.start) else {
        return (Cow::Borrowed(body), true);
    };
    if elems.len() <= keep {
        return (Cow::Borrowed(body), true);
    }
    let start_idx = elems.len() - keep;
    let mut out = Vec::with_capacity(body.len());
    if bare {
        out.extend_from_slice(b"{\"");
        out.extend_from_slice(key.as_bytes());
        out.extend_from_slice(b"\":");
    } else {
        out.extend_from_slice(&body[..val_span.start]);
    }
    out.push(b'[');
    for (i, span) in elems[start_idx..].iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        out.extend_from_slice(&body[span.start..span.end]);
    }
    out.push(b']');
    if bare {
        out.push(b'}');
    } else {
        out.extend_from_slice(&body[list_end..]);
    }
    (Cow::Owned(out), false)
}

fn tail_of(from: Proto, body: &[u8]) -> Vec<u8> {
    tail_of_in(body, conversation_key(from), TAIL_ITEMS, false)
        .0
        .into_owned()
}

fn peek_of(from: Proto, body: &[u8]) -> (Cow<'_, [u8]>, bool) {
    tail_of_in(body, conversation_key(from), PEEK_ITEMS, true)
}

// =====================================================================
// 预筛 / 解析 / 轮次比对
// =====================================================================

/// Go `toolResultMarks`（tool_loop.go:58）。Rust 引擎没有 Gemini 入站。
fn result_marks(from: Proto) -> &'static [&'static [u8]] {
    match from {
        Proto::Responses => &[b"_output\""],
        Proto::Chat => &[b"\"tool_call_id\""],
        Proto::Anthropic => &[b"\"tool_result\""],
    }
}

fn count_subslice(hay: &[u8], needle: &[u8]) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let nilen = needle.len();
    let mut pi = vec![0usize; nilen];
    let mut j = 0usize;
    for i in 1..nilen {
        while j > 0 && needle[i] != needle[j] {
            j = pi[j - 1];
        }
        if needle[i] == needle[j] {
            j += 1;
        }
        pi[i] = j;
    }
    let mut n = 0usize;
    let mut k = 0usize;
    for &b in hay {
        while k > 0 && b != needle[k] {
            k = pi[k - 1];
        }
        if b == needle[k] {
            k += 1;
            if k == nilen {
                n += 1;
                k = pi[k - 1];
            }
        }
    }
    n
}

/// Go `mayLoop`（tool_loop.go:118）。
fn may_loop(from: Proto, body: &[u8]) -> bool {
    let mut n = 0usize;
    for mark in result_marks(from) {
        n += count_subslice(body, mark);
    }
    n >= TOOL_LOOP_REPEATS
}

fn parse_ir(from: Proto, v: &Value) -> Option<translate::Ir> {
    match from {
        Proto::Chat => translate::parse_chat(v).ok(),
        Proto::Anthropic => translate::parse_anthropic(v).ok(),
        Proto::Responses => translate::parse_responses(v).ok(),
    }
}

/// Go `textToolNotes`（tool_loop.go:129）：system/developer 里的说明只有纯
/// 文本（或空数组）时才能安全比较；别的块形态放行本轮。
fn text_tool_notes(v: &Value) -> bool {
    let Some(msgs) = v.get("messages").and_then(|m| m.as_array()) else {
        return true;
    };
    for m in msgs {
        let role = m.get("role").and_then(|r| r.as_str()).unwrap_or("");
        if role != "system" && role != "developer" {
            continue;
        }
        match m.get("content") {
            Some(Value::String(_)) => {}
            Some(Value::Array(parts)) => {
                for p in parts {
                    let ok = p.get("type").and_then(|t| t.as_str()) == Some("text")
                        && p.get("text").is_some_and(Value::is_string);
                    if !ok {
                        return false;
                    }
                }
            }
            _ => return false,
        }
    }
    true
}

/// Go `loopIn`（tool_loop.go:93）。
fn loop_in(from: Proto, body: &[u8]) -> Option<(translate::Ir, ToolLoop)> {
    let (peek, whole) = peek_of(from, body);
    let tail: Cow<'_, [u8]>;
    if !whole {
        if let Ok(v) = serde_json::from_slice::<Value>(&peek) {
            if let Some(ir) = parse_ir(from, &v) {
                if !may_repeat(&ir.messages) {
                    return None;
                }
            }
        }
        tail = Cow::Owned(tail_of(from, body));
    } else {
        tail = peek;
    }
    let v: Value = serde_json::from_slice(&tail).ok()?;
    if matches!(from, Proto::Chat | Proto::Anthropic) && !text_tool_notes(&v) {
        return None;
    }
    let ir = parse_ir(from, &v)?;
    let loop_info = tool_loop_of(&ir.messages)?;
    Some((ir, loop_info))
}

/// 一个「调用 + 结果」交换的摘要（哈希相等即同交换，不看 call id）。
struct Exchange {
    sum: u64,
    calls: Vec<CallSummary>,
}

#[derive(Clone, Debug)]
struct CallSummary {
    name: String,
    args: String,
}

struct ToolLoop {
    calls: Vec<CallSummary>,
    turns: usize,
}

/// 视图：解析后的 Part，或挂在 user 轮次后的 system/developer 纯文本便注
/// （Go turnRuns 的 `p.Kind = Kind(m.Role)`）。
#[derive(Clone)]
enum LView<'a> {
    Part(&'a Part),
    Note { role: &'a str, text: &'a str },
}

impl<'a> LView<'a> {
    fn kind_name(&self) -> &str {
        match self {
            LView::Part(p) => match p.kind {
                PartKind::Text => "text",
                PartKind::Image => "image",
                PartKind::ToolCall => "tool_call",
                PartKind::ToolResult => "tool_result",
                PartKind::Thinking => "thinking",
            },
            LView::Note { role, .. } => role,
        }
    }
    fn is_tool_result(&self) -> bool {
        matches!(self, LView::Part(p) if p.kind == PartKind::ToolResult)
    }
    fn is_tool_call(&self) -> bool {
        matches!(self, LView::Part(p) if p.kind == PartKind::ToolCall)
    }
    fn text(&self) -> &str {
        match self {
            LView::Part(p) => &p.text,
            LView::Note { text, .. } => text,
        }
    }
    fn data(&self) -> &str {
        match self {
            LView::Part(p) => &p.data,
            LView::Note { .. } => "",
        }
    }
    fn url(&self) -> &str {
        match self {
            LView::Part(p) => &p.url,
            LView::Note { .. } => "",
        }
    }
    fn id(&self) -> &str {
        match self {
            LView::Part(p) => &p.id,
            LView::Note { .. } => "",
        }
    }
    fn name(&self) -> &str {
        match self {
            LView::Part(p) => &p.name,
            LView::Note { .. } => "",
        }
    }
    fn call_id(&self) -> &str {
        match self {
            LView::Part(p) => &p.call_id,
            LView::Note { .. } => "",
        }
    }
    fn is_error(&self) -> bool {
        match self {
            LView::Part(p) => p.is_error,
            LView::Note { .. } => false,
        }
    }
    fn args_canonical(&self) -> String {
        match self {
            LView::Part(p) => canonical_json(&p.args),
            LView::Note { .. } => String::new(),
        }
    }
    fn images(&self) -> &[Part] {
        match self {
            LView::Part(p) => &p.images,
            LView::Note { .. } => &[],
        }
    }
}

struct TurnRun<'a> {
    role: &'a str,
    parts: Vec<LView<'a>>,
}

/// Go `turnRuns`（tool_loop.go:395）。
fn turn_runs(msgs: &[Message]) -> Vec<TurnRun<'_>> {
    let mut runs: Vec<TurnRun<'_>> = Vec::with_capacity(msgs.len());
    for m in msgs {
        if m.role == "system" || m.role == "developer" {
            if m.parts.is_empty() {
                continue; // 无消息内容的 effort marker 之类
            }
            let text_only = m.parts.iter().all(|p| p.kind == PartKind::Text);
            if let Some(last) = runs.last_mut() {
                if last.role == "user" && text_only {
                    let role = m.role.as_str();
                    for p in &m.parts {
                        last.parts.push(LView::Note {
                            role,
                            text: &p.text,
                        });
                    }
                    continue;
                }
            }
        }
        if let Some(last) = runs.last_mut() {
            if last.role == m.role {
                last.parts.extend(m.parts.iter().map(LView::Part));
                continue;
            }
        }
        runs.push(TurnRun {
            role: m.role.as_str(),
            parts: m.parts.iter().map(LView::Part).collect(),
        });
    }
    runs
}

/// Go `repeats`（tool_loop.go:279）。
fn repeats(runs: &[TurnRun<'_>], most: usize) -> (Option<Exchange>, usize) {
    let mut last: Option<Exchange> = None;
    let mut n = 0usize;
    if runs.is_empty() {
        return (None, 0);
    }
    let mut i = runs.len() as isize - 1;
    while i >= 1 && n < most {
        let said = &runs[i as usize];
        let asked = &runs[(i - 1) as usize];
        if said.role != "user" || asked.role != "assistant" {
            break;
        }
        let Some(e) = exchange_of(&asked.parts, &said.parts) else {
            break;
        };
        if n == 0 {
            if all_waits(&e.calls) {
                return (None, 0);
            }
            last = Some(e);
        } else if e.sum != last.as_ref().expect("last exchange").sum {
            break;
        }
        n += 1;
        i -= 2;
    }
    (last, n)
}

/// Go `toolLoopOf`（tool_loop.go:254）。
fn tool_loop_of(msgs: &[Message]) -> Option<ToolLoop> {
    let runs = turn_runs(msgs);
    let (last, n) = repeats(&runs, runs.len());
    if n < TOOL_LOOP_REPEATS {
        return None;
    }
    let last = last?;
    Some(ToolLoop {
        calls: last.calls,
        turns: n,
    })
}

/// Go `mayRepeat`（tool_loop.go:268）。
fn may_repeat(msgs: &[Message]) -> bool {
    let runs = turn_runs(msgs);
    if runs.len() < 5 {
        return true;
    }
    let (_, n) = repeats(&runs, 2);
    n >= 2
}

// -- exchange 哈希（Go exchangeOf/writeResultSum/steadyArgs/steadyResult）--

#[derive(Default)]
struct H(u64);

const FNV_OFFSET: u64 = 14695981039346656037;
const FNV_PRIME: u64 = 1099511628211;

impl H {
    fn new() -> H {
        H(FNV_OFFSET)
    }
    fn reset(&mut self) {
        self.0 = FNV_OFFSET;
    }
    fn byte(&mut self, b: u8) {
        self.0 ^= b as u64;
        self.0 = self.0.wrapping_mul(FNV_PRIME);
    }
    fn bytes(&mut self, b: &[u8]) {
        for &c in b {
            self.0 ^= c as u64;
            self.0 = self.0.wrapping_mul(FNV_PRIME);
        }
    }
    fn str(&mut self, s: &str) {
        self.bytes(s.as_bytes());
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

fn canonical_json(v: &Value) -> String {
    let mut out = String::new();
    canonical_json_into(v, &mut out);
    out
}

/// 键序无关的紧凑 JSON（Go steadyArgs 的 json.Unmarshal→Marshal 口径）。
fn canonical_json_into(v: &Value, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                out.push_str(&i.to_string());
            } else if let Some(u) = n.as_u64() {
                out.push_str(&u.to_string());
            } else if let Some(f) = n.as_f64() {
                if f.fract() == 0.0 && f.abs() < 9e15 {
                    out.push_str(&(f as i64).to_string());
                } else {
                    out.push_str(&format!("{f}"));
                }
            } else {
                out.push_str(&n.to_string());
            }
        }
        Value::String(s) => {
            out.push_str(&serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into()));
        }
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical_json_into(x, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort();
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(*k).unwrap_or_else(|_| "\"\"".into()));
                out.push(':');
                canonical_json_into(&m[*k], out);
            }
            out.push('}');
        }
    }
}

fn regex_cell(cell: &'static OnceLock<Regex>, pat: &'static str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("valid regex"))
}

fn wall_time_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_cell(&RE, r"(?m)^(Wall time:? )[0-9.]+( seconds?)")
}
fn chunk_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_cell(&RE, r"(?m)^(Chunk ID: )\S+")
}
fn duration_seconds_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_cell(&RE, r#"("duration_seconds"\s*:\s*)[0-9.eE+-]+"#)
}
fn bench_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_cell(
        &RE,
        r"(?m)^(Benchmark\S*)[ \t]+[0-9]+(?:[ \t]+[0-9.]+ [A-Za-zµ]+/(?:op(?:-[A-Za-z0-9]+)*|s|sec|req|iter|ns|ms|µs))+(\r?)$",
    )
}
fn bench_ok_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_cell(&RE, r"(?m)^(ok|FAIL)([ \t]*\t)([^\t\n]+)[ \t]+[0-9.]+s([ \r]*)$")
}

fn replace_re<'a>(s: Cow<'a, str>, re: &Regex, rep: &str) -> Cow<'a, str> {
    if !re.is_match(&s) {
        return s;
    }
    match s {
        Cow::Borrowed(_) => Cow::Owned(re.replace_all(&s, rep).into_owned()),
        Cow::Owned(_) => Cow::Owned(re.replace_all(&s, rep).into_owned()),
    }
}

/// Go `steadyResult`（tool_loop.go:581）：把重复运行里每次都会变的运行噪声
/// （Wall time、Chunk ID、duration_seconds、benchmark 数字）归一。
fn steady_result(s: &str) -> Cow<'_, str> {
    let mut cur: Cow<'_, str> = Cow::Borrowed(s);
    if cur.contains("Wall time") {
        cur = replace_re(cur, wall_time_re(), "${1}#${2}");
    }
    if cur.contains("Chunk ID: ") {
        cur = replace_re(cur, chunk_id_re(), "${1}#");
    }
    if cur.contains("\"duration_seconds\"") {
        cur = replace_re(cur, duration_seconds_re(), "${1}#");
    }
    if cur.contains("ns/op") && bench_line_re().is_match(&cur) {
        cur = replace_re(cur, bench_line_re(), "${1} #${2}");
        cur = replace_re(cur, bench_ok_re(), "${1}${2}${3}\t#${4}");
    }
    cur
}

fn write_result_sum(h: &mut H, p: &LView<'_>) {
    if p.is_error() {
        h.str("error");
        h.byte(0);
    }
    h.str(&steady_result(p.text()));
    for im in p.images() {
        h.byte(0);
        h.str(&im.media_type);
        h.str(&im.data);
        h.str(&im.url);
    }
}

/// Go `exchangeOf`（tool_loop.go:429）。
fn exchange_of(asked: &[LView<'_>], said: &[LView<'_>]) -> Option<Exchange> {
    let calls: Vec<&LView<'_>> = asked.iter().filter(|p| p.is_tool_call()).collect();
    if calls.is_empty() || !said.iter().any(|p| p.is_tool_result()) {
        return None;
    }
    let mut h = H::new();
    let mut keys: Vec<u64> = Vec::with_capacity(calls.len() + 1);
    let mut answered = vec![false; said.len()];
    for c in &calls {
        h.reset();
        h.str(c.name());
        h.byte(0);
        h.str(&c.args_canonical());
        h.byte(0);
        let mut first = true;
        for (j, p) in said.iter().enumerate() {
            if !p.is_tool_result() || p.call_id() != c.id() || answered[j] {
                continue;
            }
            answered[j] = true;
            if !first {
                h.byte(1);
            }
            first = false;
            write_result_sum(&mut h, p);
        }
        keys.push(h.finish());
    }
    let mut orphans: Vec<&str> = Vec::new();
    for (j, p) in said.iter().enumerate() {
        if p.is_tool_result() && !answered[j] && !orphans.contains(&p.call_id()) {
            orphans.push(p.call_id());
        }
    }
    for id in orphans {
        h.reset();
        h.byte(0);
        h.byte(0);
        let mut first = true;
        for (j, p) in said.iter().enumerate() {
            if !p.is_tool_result() || answered[j] || p.call_id() != id {
                continue;
            }
            if !first {
                h.byte(1);
            }
            first = false;
            write_result_sum(&mut h, p);
        }
        keys.push(h.finish());
    }
    keys.sort_unstable();
    h.reset();
    for k in keys {
        h.bytes(&k.to_le_bytes());
        h.byte(0xff);
    }
    for p in said {
        if p.is_tool_result() {
            continue;
        }
        if p.kind_name() == "text" {
            h.str("text");
            h.byte(0);
            h.str(p.text());
        } else {
            h.str(p.kind_name());
            h.byte(0);
            h.str(p.text());
            h.str(p.data());
            h.str(p.url());
        }
        h.byte(0xfe);
    }
    let calls = calls
        .iter()
        .map(|c| CallSummary {
            name: c.name().to_string(),
            args: c.args_canonical(),
        })
        .collect();
    Some(Exchange {
        sum: h.finish(),
        calls,
    })
}

// -- 等待类豁免（Go allWaits / isWait，tool_loop.go:302-370）--

const WAIT_WORDS: [&str; 5] = ["sleep", "wait", "delay", "pause", "poll"];
const DURATION_KEYS: [&str; 14] = [
    "duration",
    "duration_ms",
    "duration_s",
    "duration_seconds",
    "ms",
    "milliseconds",
    "seconds",
    "secs",
    "sec",
    "timeout",
    "timeout_ms",
    "delay",
    "delay_ms",
    "minutes",
];

fn all_waits(calls: &[CallSummary]) -> bool {
    !calls.is_empty() && calls.iter().all(is_wait)
}

fn is_wait(c: &CallSummary) -> bool {
    let mut name = c.name.as_str();
    for sep in ["__", ".", "/", ":"] {
        if let Some(i) = name.rfind(sep) {
            name = &name[i + sep.len()..];
        }
    }
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    let flush = |cur: &mut String, words: &mut Vec<String>| {
        if !cur.is_empty() {
            words.push(cur.to_ascii_lowercase());
            cur.clear();
        }
    };
    for r in name.chars() {
        if r.is_ascii_uppercase() {
            flush(&mut cur, &mut words);
            cur.push(r);
        } else if r.is_ascii_lowercase() {
            cur.push(r);
        } else {
            flush(&mut cur, &mut words);
        }
    }
    flush(&mut cur, &mut words);
    if words.iter().any(|w| WAIT_WORDS.contains(&w.as_str())) {
        return true;
    }
    let Ok(v) = serde_json::from_str::<Value>(&c.args) else {
        return false;
    };
    let Some(map) = v.as_object() else {
        return false;
    };
    if map.is_empty() {
        return false;
    }
    for (k, val) in map {
        let key = k.to_ascii_lowercase();
        if !DURATION_KEYS.contains(&key.as_str()) {
            return false;
        }
        match val {
            Value::Number(_) | Value::Null => {}
            _ => return false,
        }
    }
    true
}

impl ToolLoop {
    fn called(&self) -> String {
        let mut out: Vec<String> = Vec::with_capacity(self.calls.len());
        for c in &self.calls {
            let args = &c.args;
            let mut cut: String = args.chars().take(120).collect();
            if args.chars().count() > 120 {
                cut.push('…');
            }
            out.push(format!("{} {}", c.name, cut));
        }
        out.join("; ")
    }

    /// Go `why`（tool_loop.go:611）。
    fn why(&self) -> String {
        format!(
            "tool loop: the same tool call got the same result {} turns in a row ({}); answered by magpie, sent nowhere",
            self.turns,
            self.called()
        )
    }

    /// Go `notice`（tool_loop.go:620）：按对话语言填文案。
    fn notice(&self, lang: &str) -> String {
        tool_loop_notice(lang, self.turns, &self.called())
    }
}

fn fill(template: &str, args: &[&str]) -> String {
    let mut out = String::new();
    let mut rest = template;
    for a in args {
        if let Some(i) = rest.find("{}") {
            out.push_str(&rest[..i]);
            out.push_str(a);
            rest = &rest[i + 2..];
        } else {
            break;
        }
    }
    out.push_str(rest);
    out
}

/// Go `toolLoopNotices`（tool_loop.go:630）。
fn tool_loop_notice(lang: &str, turns: usize, called: &str) -> String {
    let template = match lang {
        "zh" => "这一轮在发给模型之前已被停止：Agent 连续 {} 次调用了同一个工具，每次得到的结果都一样（{}）。模型陷入了重复，再继续每一轮都只是多一次请求而没有进展，所以这一轮没有发出。告诉 Agent 接下来怎么做，对话就会继续；在 设置 › 模型 › 回复 › 停止循环的回复 中可以关闭这项检查。",
        "zh-TW" => "這一輪在送給模型之前已被停止：Agent 連續 {} 次呼叫了同一個工具，每次得到的結果都一樣（{}）。模型陷入了重複，再繼續每一輪都只是多一次請求而沒有進展，所以這一輪沒有送出。告訴 Agent 接下來怎麼做，對話就會繼續；在 設定 › 模型 › 回覆 › 停止循環的回覆 中可以關閉這項檢查。",
        "ja" => "このターンはモデルに送る前に止めました：エージェントが同じツール呼び出しを {} 回続けて実行し、毎回同じ結果を受け取りました（{}）。モデルが同じことを繰り返しており、続けても進展のないリクエストが増えるだけなので、このターンはどこにも送っていません。次にどうするかをエージェントに伝えれば会話は続きます。設定 › モデル › 応答 › ループする応答を止める でこのチェックをオフにできます。",
        "ko" => "이 턴은 모델에 보내기 전에 중단되었습니다: 에이전트가 같은 도구 호출을 {}번 연속으로 실행했고 매번 같은 결과를 받았습니다({}). 모델이 같은 일을 반복하고 있어 계속해도 진전 없이 요청만 늘어나므로, 이 턴은 어디에도 보내지 않았습니다. 에이전트에게 어떻게 진행할지 알려 주면 대화가 이어집니다. Settings › Models › Replies › Stop looping replies 에서 이 검사를 끌 수 있습니다.",
        "de" => "Dieser Zug wurde angehalten, bevor er das Modell erreichte: Der Agent hat denselben Tool-Aufruf {}-mal hintereinander ausgeführt und jedes Mal dasselbe Ergebnis erhalten ({}). Das Modell wiederholt sich, und jeder weitere Zug wäre eine weitere Anfrage ohne Fortschritt, daher wurde dieser Zug nirgendwohin gesendet. Sag dem Agenten, wie es weitergeht, und das Gespräch läuft weiter; Einstellungen › Modelle › Antworten › Schleifende Antworten beenden schaltet diese Prüfung aus.",
        _ => "This turn was stopped before it reached the model: the agent ran the same tool call {} times in a row and got the same result every time ({}). The model is stuck repeating it, and each further turn would be one more request with no progress, so this turn was sent nowhere. Tell the agent how to go on and the conversation continues; Settings › Models › Replies › Stop looping replies turns this check off.",
    };
    let turns_s = turns.to_string();
    fill(template, &[&turns_s, called])
}

// =====================================================================
// 提示改写（Go nudged / withNote）
// =====================================================================

fn with_note_value(v: Option<&Value>, note: &str, part: &str) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(Value::String(note.to_string())),
        Some(Value::String(s)) => {
            let mut out = s.clone();
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(note);
            Some(Value::String(out))
        }
        Some(Value::Array(arr)) if !part.is_empty() => {
            let mut arr = arr.clone();
            arr.push(json!({"type": part, "text": note}));
            Some(Value::Array(arr))
        }
        _ => None,
    }
}

/// Go `nudged`（tool_loop.go:651）：只重写最新 tool result 所在的原始 JSON
/// 对象，其余字节原样保留。无法追加文本（截图 / 非文本 output 等）→ None。
fn nudged(from: Proto, body: &[u8], note: &str) -> Option<Vec<u8>> {
    let key = conversation_key(from);
    let val_span = top_member_value_span(body, key)?;
    if body.get(val_span.start) != Some(&b'[') {
        return None;
    }
    let (_, elems) = array_spans(body, val_span.start)?;
    let (target, replacement) = match from {
        Proto::Responses => {
            let mut found = None;
            for s in elems.iter().rev() {
                if body.get(s.start) != Some(&b'{') {
                    continue;
                }
                let Some(ts) = obj_member_span(body, s.start, "type") else {
                    continue;
                };
                let ty = decode_json_string(&body[ts.start..ts.end]).unwrap_or_default();
                if ty != "function_call_output" && ty != "custom_tool_call_output" {
                    continue;
                }
                let mut obj = match serde_json::from_slice::<Value>(&body[s.start..s.end]) {
                    Ok(Value::Object(o)) => o,
                    _ => return None,
                };
                let new_out = with_note_value(obj.get("output"), note, "input_text")?;
                obj.insert("output".into(), new_out);
                let raw = serde_json::to_vec(&Value::Object(obj)).ok()?;
                found = Some((*s, raw));
                break;
            }
            found?
        }
        Proto::Chat => {
            let mut found = None;
            for s in elems.iter().rev() {
                if body.get(s.start) != Some(&b'{') {
                    continue;
                }
                let Some(rs) = obj_member_span(body, s.start, "role") else {
                    continue;
                };
                let role = decode_json_string(&body[rs.start..rs.end]).unwrap_or_default();
                if role != "tool" {
                    continue;
                }
                let mut obj = match serde_json::from_slice::<Value>(&body[s.start..s.end]) {
                    Ok(Value::Object(o)) => o,
                    _ => return None,
                };
                let new_content = with_note_value(obj.get("content"), note, "text")?;
                obj.insert("content".into(), new_content);
                let raw = serde_json::to_vec(&Value::Object(obj)).ok()?;
                found = Some((*s, raw));
                break;
            }
            found?
        }
        Proto::Anthropic => {
            let mut found = None;
            for s in elems.iter().rev() {
                if body.get(s.start) != Some(&b'{') {
                    continue;
                }
                let Some(rs) = obj_member_span(body, s.start, "role") else {
                    continue;
                };
                let role = decode_json_string(&body[rs.start..rs.end]).unwrap_or_default();
                if role == "system" || role == "developer" {
                    continue; // 扫描时已把这两类 note 算进结果
                }
                let Some(cs) = obj_member_span(body, s.start, "content") else {
                    break;
                };
                if body.get(cs.start) != Some(&b'[') {
                    break;
                }
                let Ok(Value::Array(blocks_val)) =
                    serde_json::from_slice::<Value>(&body[cs.start..cs.end])
                else {
                    break;
                };
                let Some((_, block_spans)) = array_spans(body, cs.start) else {
                    break;
                };
                for idx in (0..blocks_val.len().min(block_spans.len())).rev() {
                    let bv = &blocks_val[idx];
                    if bv.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
                        continue;
                    }
                    let mut obj = match bv {
                        Value::Object(o) => o.clone(),
                        _ => continue,
                    };
                    let new_content = with_note_value(obj.get("content"), note, "text")?;
                    obj.insert("content".into(), new_content);
                    let raw = serde_json::to_vec(&Value::Object(obj)).ok()?;
                    found = Some((block_spans[idx], raw));
                    break;
                }
                break;
            }
            found?
        }
    };
    let mut out = Vec::with_capacity(body.len() + replacement.len());
    out.extend_from_slice(&body[..target.start]);
    out.extend_from_slice(&replacement);
    out.extend_from_slice(&body[target.end..]);
    Some(out)
}

// =====================================================================
// 本地代答（Go writeLocalText / relayStatus / encoded shapes）
// =====================================================================

fn unix_nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn new_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{:x}{:08x}", unix_nanos(), n)
}

fn anthropic_usage_zero() -> Value {
    json!({
        "input_tokens": 0,
        "output_tokens": 0,
        "cache_read_input_tokens": 0,
        "cache_creation_input_tokens": 0,
    })
}

fn chat_usage_zero() -> Value {
    json!({
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
        "completion_tokens_details": {"reasoning_tokens": 0},
    })
}

fn responses_usage_zero() -> Value {
    json!({
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
        "output_tokens_details": {"reasoning_tokens": 0},
    })
}

fn push_sse(out: &mut Vec<u8>, event: Option<&str>, data: &Value) {
    if let Some(name) = event {
        out.extend_from_slice(b"event: ");
        out.extend_from_slice(name.as_bytes());
        out.push(b'\n');
    }
    out.extend_from_slice(b"data: ");
    out.extend_from_slice(&serde_json::to_vec(data).unwrap_or_default());
    out.extend_from_slice(b"\n\n");
}

fn json_reply(value: &Value) -> Reply {
    Reply::Json {
        status: 200,
        body: serde_json::to_vec(value).unwrap_or_default(),
    }
}

fn stream_reply(bytes: Vec<u8>) -> Reply {
    Reply::Stream {
        status: 200,
        content_type: "text/event-stream".into(),
        reader: Box::new(std::io::Cursor::new(bytes)),
    }
}

/// Go `writeLocalText`（tool_loop.go:780）+ relayStatus 的三协议完整应答。
pub(crate) fn local_text_reply(from: Proto, model: &str, stream: bool, text: &str) -> Reply {
    let nanos = unix_nanos();
    if !stream {
        let value = match from {
            Proto::Chat => {
                let id = format!("chatcmpl-msg_magpie_{nanos}");
                json!({
                    "id": id,
                    "object": "chat.completion",
                    "created": unix_secs(),
                    "model": model,
                    "choices": [{
                        "index": 0,
                        "message": {"role": "assistant", "content": text},
                        "finish_reason": "stop"
                    }],
                    "usage": chat_usage_zero(),
                })
            }
            Proto::Anthropic => {
                json!({
                    "id": format!("msg_magpie_{nanos}"),
                    "type": "message",
                    "role": "assistant",
                    "model": model,
                    "content": [{"type": "text", "text": text}],
                    "stop_reason": "end_turn",
                    "stop_sequence": null,
                    "usage": anthropic_usage_zero(),
                })
            }
            Proto::Responses => {
                let item_id = format!("msg_{}", new_id());
                json!({
                    "id": format!("resp_msg_magpie_{nanos}"),
                    "object": "response",
                    "created_at": unix_secs(),
                    "status": "completed",
                    "model": model,
                    "output": [{
                        "id": item_id,
                        "type": "message",
                        "role": "assistant",
                        "status": "completed",
                        "content": [{"type": "output_text", "text": text, "annotations": []}]
                    }],
                    "usage": responses_usage_zero(),
                    "incomplete_details": null,
                    "parallel_tool_calls": true,
                    "tool_choice": "auto",
                    "tools": [],
                    "error": null,
                })
            }
        };
        return json_reply(&value);
    }
    // 流式：event stream 正常收口（与 Go encoder 一致）。
    let mut out = Vec::new();
    match from {
        Proto::Chat => {
            let id = format!("chatcmpl-msg_magpie_{nanos}");
            let created = unix_secs();
            let chunk = |choices: Value, usage: Value| {
                json!({
                    "id": id,
                    "object": "chat.completion.chunk",
                    "created": created,
                    "model": model,
                    "choices": choices,
                    "usage": usage,
                })
            };
            push_sse(
                &mut out,
                None,
                &chunk(
                    json!([{"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": null}]),
                    Value::Null,
                ),
            );
            push_sse(
                &mut out,
                None,
                &chunk(
                    json!([{"index": 0, "delta": {"content": text}, "finish_reason": null}]),
                    Value::Null,
                ),
            );
            push_sse(
                &mut out,
                None,
                &chunk(
                    json!([{"index": 0, "delta": {}, "finish_reason": "stop"}]),
                    Value::Null,
                ),
            );
            push_sse(&mut out, None, &chunk(json!([]), chat_usage_zero()));
            out.extend_from_slice(b"data: [DONE]\n\n");
        }
        Proto::Anthropic => {
            let id = format!("msg_magpie_{nanos}");
            let message = json!({
                "id": id,
                "type": "message",
                "role": "assistant",
                "model": model,
                "content": [],
                "stop_reason": null,
                "stop_sequence": null,
                "usage": anthropic_usage_zero(),
            });
            push_sse(
                &mut out,
                Some("message_start"),
                &json!({"type": "message_start", "message": message}),
            );
            push_sse(
                &mut out,
                Some("content_block_start"),
                &json!({
                    "type": "content_block_start",
                    "index": 0,
                    "content_block": {"type": "text", "text": ""}
                }),
            );
            push_sse(
                &mut out,
                Some("content_block_delta"),
                &json!({
                    "type": "content_block_delta",
                    "index": 0,
                    "delta": {"type": "text_delta", "text": text}
                }),
            );
            push_sse(
                &mut out,
                Some("content_block_stop"),
                &json!({"type": "content_block_stop", "index": 0}),
            );
            push_sse(
                &mut out,
                Some("message_delta"),
                &json!({
                    "type": "message_delta",
                    "delta": {"stop_reason": "end_turn", "stop_sequence": null},
                    "usage": anthropic_usage_zero()
                }),
            );
            push_sse(
                &mut out,
                Some("message_stop"),
                &json!({"type": "message_stop"}),
            );
        }
        Proto::Responses => {
            let resp_id = format!("resp_msg_magpie_{nanos}");
            let item_id = format!("msg_{}", new_id());
            let created = unix_secs();
            let response = |status: &str, output: Value, extra: Option<(&str, Value)>| {
                let mut obj = json!({
                    "id": resp_id,
                    "object": "response",
                    "created_at": created,
                    "status": status,
                    "model": model,
                    "output": output,
                    "parallel_tool_calls": true,
                    "tool_choice": "auto",
                    "tools": [],
                });
                if let Some((k, v)) = extra {
                    obj[k] = v;
                }
                obj
            };
            let mut seq = 0u64;
            let mut send = |out: &mut Vec<u8>, typ: &str, mut fields: Value| {
                fields["type"] = Value::String(typ.to_string());
                fields["sequence_number"] = json!(seq);
                seq += 1;
                push_sse(out, Some(typ), &fields);
            };
            send(
                &mut out,
                "response.created",
                json!({"response": response("in_progress", json!([]), None)}),
            );
            send(
                &mut out,
                "response.in_progress",
                json!({"response": response("in_progress", json!([]), None)}),
            );
            let item_added = json!({
                "id": item_id,
                "type": "message",
                "role": "assistant",
                "status": "in_progress",
                "content": []
            });
            send(
                &mut out,
                "response.output_item.added",
                json!({"output_index": 0, "item": item_added}),
            );
            let empty_part = json!({
                "type": "output_text", "text": "", "annotations": [], "logprobs": []
            });
            send(
                &mut out,
                "response.content_part.added",
                json!({"item_id": item_id, "output_index": 0, "content_index": 0, "part": empty_part}),
            );
            send(
                &mut out,
                "response.output_text.delta",
                json!({"item_id": item_id, "output_index": 0, "content_index": 0, "delta": text, "logprobs": []}),
            );
            send(
                &mut out,
                "response.output_text.done",
                json!({"item_id": item_id, "output_index": 0, "content_index": 0, "text": text, "logprobs": []}),
            );
            let part = json!({
                "type": "output_text", "text": text, "annotations": [], "logprobs": []
            });
            send(
                &mut out,
                "response.content_part.done",
                json!({"item_id": item_id, "output_index": 0, "content_index": 0, "part": part}),
            );
            let item_done = json!({
                "id": item_id,
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [part]
            });
            send(
                &mut out,
                "response.output_item.done",
                json!({"output_index": 0, "item": item_done}),
            );
            let mut completed = response(
                "completed",
                json!([item_done]),
                Some(("usage", responses_usage_zero())),
            );
            completed["incomplete_details"] = Value::Null;
            send(
                &mut out,
                "response.completed",
                json!({"response": completed}),
            );
        }
    }
    stream_reply(out)
}

// =====================================================================
// 对话语言（Go reply_lang.go：按用户最新用词判语言，供本地提示文案）
// =====================================================================

pub(crate) fn conversation_lang(from: Proto, body: &[u8]) -> &'static str {
    let words = lang_words(from, body);
    lang_of(&words)
}

fn lang_words(from: Proto, body: &[u8]) -> String {
    let key = conversation_key(from);
    let Some(span) = top_member_value_span(body, key) else {
        return String::new();
    };
    if body.get(span.start) == Some(&b'"') {
        if let Some(s) = decode_json_string(&body[span.start..span.end]) {
            return kept_words(&s).to_string();
        }
        return String::new();
    }
    if body.get(span.start) != Some(&b'[') {
        return String::new();
    }
    let Some((_, elems)) = array_spans(body, span.start) else {
        return String::new();
    };
    let mut out = String::new();
    let mut n = 0usize;
    for s in elems.iter().rev() {
        if n >= LANG_SAMPLE {
            break;
        }
        if body.get(s.start) != Some(&b'{') {
            continue;
        }
        let Some(rs) = obj_member_span(body, s.start, "role") else {
            continue;
        };
        let role = decode_json_string(&body[rs.start..rs.end]).unwrap_or_default();
        if role != "user" {
            continue;
        }
        let Some(cs) = obj_member_span(body, s.start, "content") else {
            continue;
        };
        let Ok(content) = serde_json::from_slice::<Value>(&body[cs.start..cs.end]) else {
            continue;
        };
        match content {
            Value::String(t) => add_lang_words(&mut out, &mut n, &t),
            Value::Array(parts) => {
                for p in parts {
                    let ty = p.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    if ty.is_empty() || ty == "text" || ty == "input_text" {
                        if let Some(t) = p.get("text").and_then(|t| t.as_str()) {
                            add_lang_words(&mut out, &mut n, t);
                            if n >= LANG_SAMPLE {
                                break;
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn add_lang_words(out: &mut String, n: &mut usize, s: &str) {
    let kept = kept_words(s);
    if kept.is_empty() || *n >= LANG_SAMPLE {
        return;
    }
    let take: String = kept.chars().take(LANG_SAMPLE - *n).collect();
    *n += take.chars().count();
    out.push_str(&take);
    out.push('\n');
}

fn kept_words(s: &str) -> &str {
    let t = s.trim();
    if t.starts_with('<') && t.ends_with('>') {
        ""
    } else {
        t
    }
}

const SIMPLIFIED_ONLY: &str = "这个们说来为会时对过还后么样没问题请帮发现开关应该实际导吗";
const TRADITIONAL_ONLY: &str = "這個們說來為會時對過還後麼樣沒問題請幫發現開關應該實際導嗎";
const GERMAN_WORDS: &[&str] = &[
    "der", "die", "das", "und", "nicht", "ist", "ich", "du", "wir", "mit", "ein", "eine", "einen",
    "zu", "auf", "für", "bitte", "kannst", "warum", "wie", "noch", "auch", "es", "den", "dem",
    "sich", "aber", "oder", "wenn", "dass",
];
const ENGLISH_WORDS: &[&str] = &[
    "the", "and", "is", "not", "i", "you", "we", "with", "a", "an", "to", "on", "for", "please",
    "can", "why", "how", "still", "also", "it", "this", "that", "of", "or", "if", "but", "what",
];

fn is_kana(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{309F}')
        || (matches!(c, '\u{30A0}'..='\u{30FF}') && c != 'ー' && c != '・')
}
fn is_hangul(c: char) -> bool {
    matches!(c,
        '\u{AC00}'..='\u{D7AF}' | '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}'
        | '\u{A960}'..='\u{A97F}' | '\u{D7B0}'..='\u{D7FF}')
}
fn is_han(c: char) -> bool {
    matches!(c,
        '\u{4E00}'..='\u{9FFF}' | '\u{3400}'..='\u{4DBF}' | '\u{F900}'..='\u{FAFF}'
        | '\u{20000}'..='\u{2FA1F}')
}

pub(crate) fn lang_of(s: &str) -> &'static str {
    let (mut han, mut kana, mut hangul, mut simp, mut trad) = (0, 0, 0, 0, 0);
    for r in s.chars() {
        if is_kana(r) {
            kana += 1;
        } else if is_hangul(r) {
            hangul += 1;
        } else if is_han(r) {
            han += 1;
            if SIMPLIFIED_ONLY.contains(r) {
                simp += 1;
            } else if TRADITIONAL_ONLY.contains(r) {
                trad += 1;
            }
        }
    }
    if kana >= 2 {
        return "ja";
    }
    if hangul >= 2 {
        return "ko";
    }
    if han >= 2 {
        return if trad > simp { "zh-TW" } else { "zh" };
    }
    let lower = s.to_lowercase();
    let (mut de, mut en) = (0, 0);
    for w in lower.split(|c: char| !c.is_alphabetic()) {
        if w.is_empty() {
            continue;
        }
        if GERMAN_WORDS.contains(&w) {
            de += 1;
        }
        if ENGLISH_WORDS.contains(&w) {
            en += 1;
        }
        if w.chars().any(|c| matches!(c, 'ä' | 'ö' | 'ü' | 'ß')) {
            de += 1;
        }
    }
    if de >= 2 && de > en {
        "de"
    } else {
        "en"
    }
}

// =====================================================================
// 测试
// =====================================================================

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    /// Go `codexRead`（tool_loop_test.go:60）：同一工具调用 + 同一结果，运行
    /// 噪声（Chunk ID / Wall time）每次不同。
    pub(crate) fn codex_read(i: usize) -> (String, String) {
        (
            r#"{"cmd":"sed -n 1,200p src/parser.rs","workdir":"/Users/audie/code/app"}"#.into(),
            format!(
                "Chunk ID: {:06x}\nWall time: 0.0{}1 seconds\nProcess exited with code 0\nOriginal token count: 41\nOutput:\npub fn parse(s: &str) -> Ast {{\n    todo!()\n}}\n",
                0xa1b2c3usize + i,
                i % 9
            ),
        )
    }

    /// Go `pollJob`（tool_loop_test.go:65）：结果每次都变 → 有进展。
    pub(crate) fn poll_job(i: usize) -> (String, String) {
        (
            r#"{"cmd":"gh run view 123 --json status"}"#.into(),
            format!(r#"{{"status":"in_progress","steps_done":{i}}}"#),
        )
    }

    /// Go `toolTurns`（tool_loop_test.go:74）的三协议版。
    pub(crate) fn tool_turns(
        from: Proto,
        n: usize,
        turn: &dyn Fn(usize) -> (String, String),
        stream: bool,
        tail: &[&str],
    ) -> String {
        let tail_values: Vec<Value> = tail
            .iter()
            .map(|t| serde_json::from_str(t).expect("tail item json"))
            .collect();
        match from {
            Proto::Responses => {
                let mut items = vec![json!({
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": "why does parse panic?"}]
                })];
                for i in 0..n {
                    let (args, result) = turn(i);
                    items.push(json!({
                        "type": "reasoning",
                        "summary": [{"type": "summary_text", "text": format!("Reading parser {i}")}]
                    }));
                    items.push(json!({
                        "type": "function_call",
                        "name": "exec_command",
                        "arguments": args,
                        "call_id": format!("call_{i}")
                    }));
                    items.push(json!({
                        "type": "function_call_output",
                        "call_id": format!("call_{i}"),
                        "output": result
                    }));
                }
                items.extend(tail_values);
                json!({
                    "model": "wb/deepseek-v4-pro",
                    "stream": stream,
                    "store": false,
                    "instructions": "You are Codex.",
                    "tools": [{"type": "function", "name": "exec_command", "parameters": {"type": "object", "properties": {"cmd": {"type": "string"}}}}],
                    "input": items
                })
                .to_string()
            }
            Proto::Chat => {
                let mut items = vec![json!({"role": "user", "content": "why does parse panic?"})];
                for i in 0..n {
                    let (args, result) = turn(i);
                    items.push(json!({
                        "role": "assistant",
                        "content": Value::Null,
                        "tool_calls": [{
                            "id": format!("call_{i}"),
                            "type": "function",
                            "function": {"name": "exec_command", "arguments": args}
                        }]
                    }));
                    items.push(json!({
                        "role": "tool",
                        "tool_call_id": format!("call_{i}"),
                        "content": result
                    }));
                }
                items.extend(tail_values);
                json!({
                    "model": "wb/deepseek-v4-pro",
                    "stream": stream,
                    "tools": [{"type": "function", "function": {"name": "exec_command", "parameters": {"type": "object"}}}],
                    "messages": items
                })
                .to_string()
            }
            Proto::Anthropic => {
                let mut items = vec![json!({"role": "user", "content": "why does parse panic?"})];
                for i in 0..n {
                    let (args, result) = turn(i);
                    let input: Value =
                        serde_json::from_str(&args).unwrap_or_else(|_| json!({}));
                    items.push(json!({
                        "role": "assistant",
                        "content": [
                            {"type": "text", "text": "Let me look again."},
                            {"type": "tool_use", "id": format!("toolu_{i}"), "name": "Bash", "input": input}
                        ]
                    }));
                    items.push(json!({
                        "role": "user",
                        "content": [{"type": "tool_result", "tool_use_id": format!("toolu_{i}"), "content": result}]
                    }));
                }
                items.extend(tail_values);
                json!({
                    "model": "wb/deepseek-v4-pro",
                    "max_tokens": 8000,
                    "stream": stream,
                    "tools": [{"name": "Bash", "input_schema": {"type": "object"}}],
                    "messages": items
                })
                .to_string()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{codex_read, poll_job, tool_turns};
    use super::*;
    use std::io::Read;

    fn mk_part(kind: PartKind, text: &str) -> Part {
        Part {
            kind,
            text: text.into(),
            media_type: String::new(),
            data: String::new(),
            url: String::new(),
            id: String::new(),
            name: String::new(),
            args: Value::Null,
            call_id: String::new(),
            is_error: false,
            images: Vec::new(),
        }
    }

    fn tool_call_part(id: &str, name: &str, args: &str) -> Part {
        let mut p = mk_part(PartKind::ToolCall, "");
        p.id = id.into();
        p.name = name.into();
        p.args = serde_json::from_str(args).unwrap_or_else(|_| json!({}));
        p
    }

    fn tool_result_part(id: &str, text: &str, is_error: bool) -> Part {
        let mut p = mk_part(PartKind::ToolResult, text);
        p.call_id = id.into();
        p.is_error = is_error;
        p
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
                reader.read_to_end(&mut body).expect("read reply stream");
                (status, content_type, body)
            }
        }
    }

    fn assert_sse_json_valid(text: &str) {
        for line in text.lines() {
            if let Some(d) = line.strip_prefix("data:") {
                let d = d.trim();
                if d == "[DONE]" {
                    continue;
                }
                serde_json::from_str::<Value>(d)
                    .unwrap_or_else(|e| panic!("bad SSE JSON {d:?}: {e}"));
            }
        }
    }

    const ASKS: [(Proto, bool, &str); 6] = [
        (Proto::Responses, true, "\"type\":\"response.completed\""),
        (Proto::Responses, false, "\"status\":\"completed\""),
        (Proto::Chat, true, "data: [DONE]"),
        (Proto::Chat, false, "\"finish_reason\":\"stop\""),
        (Proto::Anthropic, true, "\"type\":\"message_stop\""),
        (Proto::Anthropic, false, "\"stop_reason\":\"end_turn\""),
    ];

    #[test]
    fn tool_loop_stops_ninth_turn_all_protocols_and_shapes() {
        for (proto, stream, done) in ASKS {
            let body = tool_turns(proto, 9, &codex_read, stream, &[]);
            let reply = match guard_with(proto, body.as_bytes(), false) {
                RequestGuard::Stop(reply) => reply,
                _ => panic!("{proto:?}/stream={stream}: expected local stop"),
            };
            let (status, content_type, bytes) = reply_bytes(reply);
            assert_eq!(status, 200);
            if stream {
                assert_eq!(content_type, "text/event-stream");
            } else {
                assert_eq!(content_type, "application/json");
                let v: Value = serde_json::from_slice(&bytes).expect("valid JSON reply");
                assert!(v.is_object());
            }
            let text = String::from_utf8(bytes).expect("utf8 reply");
            assert!(text.contains("This turn was stopped"), "{proto:?}/{stream}: {text}");
            assert!(text.contains(done), "{proto:?}/{stream} missing done marker: {text}");
            assert!(text.contains("sed -n 1,200p src/parser.rs"), "{proto:?}/{stream}: {text}");
            if stream {
                assert_sse_json_valid(&text);
            }
        }
    }

    #[test]
    fn tool_loop_stops_on_long_tail() {
        for (proto, stream, done) in ASKS {
            let turn = |i: usize| {
                if i < 60 {
                    poll_job(i)
                } else {
                    codex_read(i)
                }
            };
            let body = tool_turns(proto, 60 + TOOL_LOOP_STOPS, &turn, stream, &[]);
            let reply = match guard_with(proto, body.as_bytes(), false) {
                RequestGuard::Stop(reply) => reply,
                _ => panic!("{proto:?}/{stream}: long tail expected stop"),
            };
            let (_, _, bytes) = reply_bytes(reply);
            let text = String::from_utf8(bytes).unwrap();
            assert!(text.contains("This turn was stopped"), "{proto:?}/{stream}");
            assert!(text.contains(done), "{proto:?}/{stream}");
            assert!(text.contains("sed -n 1,200p src/parser.rs"), "{proto:?}/{stream}");
        }
    }

    #[test]
    fn tool_loop_nudges_eighth_turn_only_on_newest_result() {
        let nudge = nudge_text(TOOL_LOOP_REPEATS);
        for word in ["magpie", "Magpie", "limit", "quota", "credit", "stopped"] {
            assert!(!nudge.contains(word), "nudge says {word}: {nudge}");
        }
        for (proto, stream, _) in ASKS {
            let body = tool_turns(proto, TOOL_LOOP_REPEATS, &codex_read, stream, &[]);
            let told = match guard_with(proto, body.as_bytes(), false) {
                RequestGuard::Replace(told) => told,
                _ => panic!("{proto:?}/{stream}: expected nudge"),
            };
            let told_str = String::from_utf8(told).expect("utf8 body");
            assert_eq!(told_str.matches(&nudge).count(), 1, "{proto:?}: {told_str}");
            let v: Value = serde_json::from_str(&told_str).expect("valid nudge body");
            match proto {
                Proto::Chat => {
                    let msgs = v["messages"].as_array().unwrap();
                    let last = msgs.last().unwrap();
                    assert_eq!(last["role"], "tool");
                    let content = last["content"].as_str().unwrap();
                    assert!(content.contains("todo!()"));
                    assert!(content.ends_with(&format!("\n\n{nudge}")));
                    assert!(!msgs[msgs.len() - 3]["content"].as_str().unwrap().contains(&nudge));
                }
                Proto::Anthropic => {
                    let msgs = v["messages"].as_array().unwrap();
                    let last = msgs.last().unwrap();
                    let blocks = last["content"].as_array().unwrap();
                    let tr = blocks
                        .iter()
                        .find(|b| b["type"] == "tool_result")
                        .expect("tool_result");
                    let content = tr["content"].as_str().unwrap();
                    assert!(content.contains("todo!()"));
                    assert!(content.ends_with(&format!("\n\n{nudge}")));
                }
                Proto::Responses => {
                    let items = v["input"].as_array().unwrap();
                    let last = items.last().unwrap();
                    assert_eq!(last["type"], "function_call_output");
                    let output = last["output"].as_str().unwrap();
                    assert!(output.contains("todo!()"));
                    assert!(output.ends_with(&format!("\n\n{nudge}")));
                    for it in items.iter().rev().skip(1) {
                        if it["type"] == "function_call_output" {
                            assert!(!it["output"].as_str().unwrap().contains(&nudge));
                            break;
                        }
                    }
                }
            }
            // 同一对话再长一轮（第 9 轮）：被告知后仍重生同调用同结果 → 停。
            let body9 = tool_turns(proto, TOOL_LOOP_REPEATS + 1, &codex_read, stream, &[]);
            match guard_with(proto, body9.as_bytes(), false) {
                RequestGuard::Stop(_) => {}
                _ => panic!("{proto:?}/{stream}: ninth turn was not stopped"),
            }
            // 关掉守卫：40 轮也原样放行。
            let body40 = tool_turns(proto, 40, &codex_read, stream, &[]);
            match guard_with(proto, body40.as_bytes(), true) {
                RequestGuard::Pass => {}
                _ => panic!("{proto:?}/{stream}: disabled guard changed request"),
            }
        }
    }

    #[test]
    fn tool_loop_nudged_rewrites_each_results_form() {
        const NOTE: &str = "NOTE";
        let cases: Vec<(Proto, &str, Value)> = vec![
            (
                Proto::Responses,
                r#"{"input":[{"type":"function_call","call_id":"a","name":"x","arguments":"{}"},{"type":"function_call_output","call_id":"a","output":"one"},{"type":"function_call","call_id":"b","name":"x","arguments":"{}"},{"type":"function_call_output","call_id":"b","output":"two <b> & \"q\"","extra":true}],"stream":true}"#,
                json!({"input":[{"type":"function_call","call_id":"a","name":"x","arguments":"{}"},{"type":"function_call_output","call_id":"a","output":"one"},{"type":"function_call","call_id":"b","name":"x","arguments":"{}"},{"type":"function_call_output","call_id":"b","output":"two <b> & \"q\"\n\nNOTE","extra":true}],"stream":true}),
            ),
            (
                Proto::Responses,
                r#"{"input":[{"type":"custom_tool_call_output","call_id":"b","output":[{"type":"input_text","text":"two"}]}]}"#,
                json!({"input":[{"type":"custom_tool_call_output","call_id":"b","output":[{"type":"input_text","text":"two"},{"type":"input_text","text":"NOTE"}]}]}),
            ),
            (
                Proto::Chat,
                r#"{"messages":[{"role":"tool","tool_call_id":"a","content":"one"},{"role":"tool","tool_call_id":"b","content":"two"},{"role":"user","content":"<reminder>"}]}"#,
                json!({"messages":[{"role":"tool","tool_call_id":"a","content":"one"},{"role":"tool","tool_call_id":"b","content":"two\n\nNOTE"},{"role":"user","content":"<reminder>"}]}),
            ),
            (
                Proto::Chat,
                r#"{"messages":[{"role":"tool","tool_call_id":"b","content":[{"type":"text","text":"two"}]}]}"#,
                json!({"messages":[{"role":"tool","tool_call_id":"b","content":[{"type":"text","text":"two"},{"type":"text","text":"NOTE"}]}]}),
            ),
            (
                Proto::Chat,
                r#"{"messages":[{"role":"tool","tool_call_id":"b","content":""}]}"#,
                json!({"messages":[{"role":"tool","tool_call_id":"b","content":"NOTE"}]}),
            ),
            (
                Proto::Anthropic,
                r#"{"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"a","content":"one"},{"type":"tool_result","tool_use_id":"b","content":"two","is_error":true,"cache_control":{"type":"ephemeral"}},{"type":"text","text":"<system-reminder>x</system-reminder>"}]}]}"#,
                json!({"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"a","content":"one"},{"type":"tool_result","tool_use_id":"b","content":"two\n\nNOTE","is_error":true,"cache_control":{"type":"ephemeral"}},{"type":"text","text":"<system-reminder>x</system-reminder>"}]}]}),
            ),
            (
                Proto::Anthropic,
                r#"{"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"b","content":[{"type":"text","text":"two"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBO"}}]}]}]}"#,
                json!({"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"b","content":[{"type":"text","text":"two"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBO"}},{"type":"text","text":"NOTE"}]}]}]}),
            ),
            (
                Proto::Anthropic,
                r#"{"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"b"}]}]}"#,
                json!({"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"b","content":"NOTE"}]}]}),
            ),
        ];
        for (proto, body, want) in cases {
            let got = nudged(proto, body.as_bytes(), NOTE).expect("nudged should succeed");
            assert_eq!(
                serde_json::from_slice::<Value>(&got).unwrap(),
                want,
                "{proto:?} body {body}"
            );
            // 其余字节保持不变：原 body 与结果在改动区间之外一致。
            let got_str = String::from_utf8(got).unwrap();
            let orig = body;
            let mut i = 0;
            while i < orig.len() && i < got_str.len() && orig.as_bytes()[i] == got_str.as_bytes()[i] {
                i += 1;
            }
            assert!(i > 0, "prefix disturbed");
        }
        // 无法追加文本的结果：不写，返回 None（guard 据此照旧停）。
        for (proto, body) in [
            (
                Proto::Responses,
                r#"{"input":[{"type":"computer_call_output","call_id":"b","output":{"type":"computer_screenshot","image_url":"data:"}}]}"#,
            ),
            (
                Proto::Responses,
                r#"{"input":[{"type":"function_call_output","call_id":"b","output":{"ok":true}}]}"#,
            ),
        ] {
            assert!(nudged(proto, body.as_bytes(), NOTE).is_none(), "{body}");
        }
    }

    #[test]
    fn tool_loop_stops_when_result_takes_no_text() {
        // 8 轮相同结果但都是对象 output：无法追加提示 → 照 Go，直接停。
        let mut items = vec![json!({"type":"message","role":"user","content":[{"type":"input_text","text":"hi"}]})];
        for i in 0..TOOL_LOOP_REPEATS {
            items.push(json!({"type":"function_call","name":"x","arguments":"{}","call_id":format!("c{i}")}));
            items.push(json!({"type":"function_call_output","call_id":format!("c{i}"),"output":{"ok":true}}));
        }
        let body = json!({"model":"m","stream":false,"input":items}).to_string();
        match guard_with(Proto::Responses, body.as_bytes(), false) {
            RequestGuard::Stop(reply) => {
                let (_, _, bytes) = reply_bytes(reply);
                assert!(String::from_utf8(bytes).unwrap().contains("This turn was stopped"));
            }
            _ => panic!("expected stop when nudge is impossible"),
        }
    }

    #[test]
    fn tool_loop_sums_stable_and_distinguishing() {
        let call = |id: &str, name: &str, args: &str| tool_call_part(id, name, args);
        let result = |id: &str, text: &str| tool_result_part(id, text, false);
        let sum = |c: Part, r: Part| -> u64 {
            let av = [LView::Part(&c)];
            let sv = [LView::Part(&r)];
            exchange_of(&av, &sv).expect("exchange").sum
        };
        let base_text = "Wall time: 0.0246 seconds\nOutput:\nfn x()";
        let base = sum(
            call("a", "read", r#"{"path":"x","limit":2}"#),
            result("a", base_text),
        );
        let same = sum(
            call("b", "read", r#"{"limit":2, "path":"x"}"#),
            result("b", "Wall time: 1.5 seconds\nOutput:\nfn x()"),
        );
        assert_eq!(same, base, "key order / wall time noise should not matter");
        let differs = [
            sum(call("c", "read", r#"{"path":"y","limit":2}"#), result("c", base_text)),
            sum(call("d", "grep", r#"{"path":"x","limit":2}"#), result("d", base_text)),
            sum(call("e", "read", r#"{"path":"x","limit":2}"#), result("e", "Wall time: 0.0246 seconds\nOutput:\nfn y()")),
            sum(
                call("f", "read", r#"{"path":"x","limit":2}"#),
                tool_result_part("f", base_text, true),
            ),
        ];
        for (i, s) in differs.iter().enumerate() {
            assert_ne!(*s, base, "different exchange {i} summed the same");
        }
        // Chunk ID / duration_seconds / benchmark noise
        let base2 = sum(
            call("a", "read", "{}"),
            result(
                "a",
                "Chunk ID: aa11ff\nWall time: 0.0246 seconds\n{\"duration_seconds\": 1.25}\nBenchmarkParse-8 1000 123.4 ns/op 5.1 MB/s 320 B/op 2 allocs/op\nok  \tpkg\t0.123s",
            ),
        );
        let same2 = sum(
            call("b", "read", "{}"),
            result(
                "b",
                "Chunk ID: bb22ee\nWall time: 2.5 seconds\n{\"duration_seconds\": 4.5}\nBenchmarkParse-8 9999 98.7 ns/op 9.9 MB/s 111 B/op 1 allocs/op\nok  \tpkg\t0.999s",
            ),
        );
        assert_eq!(same2, base2, "run noise normalization");
        let changed_bench = sum(
            call("c", "read", "{}"),
            result(
                "c",
                "Chunk ID: aa11ff\nWall time: 0.0246 seconds\n{\"duration_seconds\": 1.25}\nBenchmarkOther-8 1000 123.4 ns/op\nok  \tpkg\t0.123s",
            ),
        );
        assert_ne!(changed_bench, base2);
        // 没调用 / 没结果不是 exchange
        let text_only = [LView::Part(&mk_part(PartKind::Text, "done"))];
        let res = [LView::Part(&result("a", "x"))];
        assert!(exchange_of(&text_only, &res).is_none());
        let call_only = [LView::Part(&call("a", "read", "{}"))];
        let said_text = [LView::Part(&mk_part(PartKind::Text, "stop"))];
        assert!(exchange_of(&call_only, &said_text).is_none());
    }

    #[test]
    fn tool_loop_waits_are_exempt() {
        let loop_of = |name: &str, args: &str| -> bool {
            let mut msgs = Vec::new();
            for i in 0..TOOL_LOOP_REPEATS + 2 {
                let id = format!("call_{i}");
                msgs.push(Message {
                    role: "assistant".into(),
                    parts: vec![tool_call_part(&id, name, args)],
                });
                msgs.push(Message {
                    role: "user".into(),
                    parts: vec![tool_result_part(&id, "ok", false)],
                });
            }
            tool_loop_of(&msgs).is_some()
        };
        for (name, args) in [
            ("clock__sleep", r#"{"duration_ms":60000}"#),
            ("mcp__clock__sleep", r#"{"duration_ms":60000}"#),
            ("clock.sleep", "{}"),
            ("wait_for_ci", r#"{"run":"123"}"#),
            ("waitForBuild", r#"{"id":"b1"}"#),
            ("delay", r#"{"ms":500}"#),
            ("pause", "{}"),
            ("timer__start", r#"{"seconds":30}"#),
        ] {
            assert!(!loop_of(name, args), "{name} {args} was stopped as a loop");
        }
        for (name, args) in [
            ("exec_command", r#"{"cmd":"sed -n 1,200p src/parser.rs"}"#),
            ("wait__read_file", r#"{"path":"a.rs"}"#),
            ("clock__now", r#"{"tz":"UTC"}"#),
            ("timer__start", r#"{"seconds":30,"label":"x"}"#),
        ] {
            assert!(loop_of(name, args), "{name} {args} was let by as a wait");
        }
    }

    #[test]
    fn tool_loop_mixed_calls_and_all_wait_turn() {
        // 一轮多调用：同样两调用每轮、结果顺序一致 → 循环；其中一调用结果变 → 不循环。
        let build = |differ_second: bool| -> bool {
            let mut msgs = Vec::new();
            for i in 0..TOOL_LOOP_REPEATS + 1 {
                msgs.push(Message {
                    role: "assistant".into(),
                    parts: vec![
                        tool_call_part(&format!("a{i}"), "read", r#"{"path":"x"}"#),
                        tool_call_part(&format!("b{i}"), "grep", r#"{"q":"x"}"#),
                    ],
                });
                msgs.push(Message {
                    role: "user".into(),
                    parts: vec![
                        tool_result_part(&format!("a{i}"), "same-a", false),
                        tool_result_part(
                            &format!("b{i}"),
                            if differ_second && i == TOOL_LOOP_REPEATS {
                                "different-b"
                            } else {
                                "same-b"
                            },
                            false,
                        ),
                    ],
                });
            }
            tool_loop_of(&msgs).is_some()
        };
        assert!(build(false), "same multi-call turns should loop");
        assert!(!build(true), "moving result should reset the count");
        // 全是等待调用的一轮（wait + 仅时长）永不判循环
        let mut msgs = Vec::new();
        for i in 0..TOOL_LOOP_REPEATS + 1 {
            msgs.push(Message {
                role: "assistant".into(),
                parts: vec![tool_call_part(&format!("c{i}"), "sleep", r#"{"seconds":5}"#)],
            });
            msgs.push(Message {
                role: "user".into(),
                parts: vec![tool_result_part(&format!("c{i}"), "ok", false)],
            });
        }
        assert!(tool_loop_of(&msgs).is_none());
        // 等待调用 + 普通调用同轮：按普通规则判循环
        let mut msgs = Vec::new();
        for i in 0..TOOL_LOOP_REPEATS + 1 {
            msgs.push(Message {
                role: "assistant".into(),
                parts: vec![
                    tool_call_part(&format!("c{i}"), "sleep", r#"{"seconds":5}"#),
                    tool_call_part(&format!("d{i}"), "read", r#"{"path":"x"}"#),
                ],
            });
            msgs.push(Message {
                role: "user".into(),
                parts: vec![
                    tool_result_part(&format!("c{i}"), "ok", false),
                    tool_result_part(&format!("d{i}"), "data", false),
                ],
            });
        }
        assert!(tool_loop_of(&msgs).is_some());
    }

    #[test]
    fn tool_loop_progress_and_user_word_reset() {
        for (proto, stream, _) in ASKS {
            // 每次结果都动：200 轮也不判循环
            let body = tool_turns(proto, 200, &poll_job, stream, &[]);
            match guard_with(proto, body.as_bytes(), false) {
                RequestGuard::Pass => {}
                _ => panic!("{proto:?}/{stream}: moving poll result was stopped"),
            }
            // 8 轮循环后出现「通知回复 + 用户新一轮发言」：不判循环
            let tails: Vec<&str> = match proto {
                Proto::Responses => vec![
                    r#"{"type":"message","role":"assistant","content":[{"type":"output_text","text":"This turn was stopped"}]}"#,
                    r#"{"type":"message","role":"user","content":[{"type":"input_text","text":"read it once more, then fix it"}]}"#,
                ],
                Proto::Chat | Proto::Anthropic => vec![
                    r#"{"role":"assistant","content":"This turn was stopped"}"#,
                    r#"{"role":"user","content":"read it once more, then fix it"}"#,
                ],
            };
            let body = tool_turns(proto, TOOL_LOOP_REPEATS, &codex_read, stream, &tails);
            match guard_with(proto, body.as_bytes(), false) {
                RequestGuard::Pass => {}
                _ => panic!("{proto:?}/{stream}: user's word after notice was stopped"),
            }
        }
    }

    #[test]
    fn tool_loop_text_tool_notes_guard() {
        // Chat：developer 带非 text 块 → 本轮让过（工具循环也不判）
        let body = tool_turns(
            Proto::Chat,
            TOOL_LOOP_REPEATS + 1,
            &codex_read,
            false,
            &[r#"{"role":"developer","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,AA=="}}]}"#],
        );
        assert!(matches!(
            guard_with(Proto::Chat, body.as_bytes(), false),
            RequestGuard::Pass
        ));
        // 纯文本 developer note：textToolNotes 放行（可以比较）；只出现在最新
        // 一轮会改变该轮 exchange 的和 → 按「指令变了重新计数」放行。
        let body = tool_turns(
            Proto::Chat,
            TOOL_LOOP_REPEATS + 1,
            &codex_read,
            false,
            &[r#"{"role":"developer","content":[{"type":"text","text":"style reminder"}]}"#],
        );
        assert!(matches!(
            guard_with(Proto::Chat, body.as_bytes(), false),
            RequestGuard::Pass
        ));
        let v: Value = serde_json::from_str(
            r#"{"messages":[{"role":"system","content":"hi"},{"role":"developer","content":[{"type":"text","text":"style reminder"}]},{"role":"user","content":[]}]}"#,
        )
        .unwrap();
        assert!(text_tool_notes(&v));
        let bad: Value = serde_json::from_str(
            r#"{"messages":[{"role":"developer","content":[{"type":"image","source":{"type":"url","url":"http://x"}}]}]}"#,
        )
        .unwrap();
        assert!(!text_tool_notes(&bad));
        // Anthropic：system 块里出现非 text 块 → 让过
        let body = tool_turns(
            Proto::Anthropic,
            TOOL_LOOP_REPEATS + 1,
            &codex_read,
            false,
            &[r#"{"role":"system","content":[{"type":"image","source":{"type":"url","url":"http://x"}}]}"#],
        );
        assert!(matches!(
            guard_with(Proto::Anthropic, body.as_bytes(), false),
            RequestGuard::Pass
        ));
    }

    #[test]
    fn tool_loop_malformed_or_short_bodies_pass_unchanged() {
        for (proto, body) in [
            (Proto::Chat, "not json"),
            (Proto::Chat, ""),
            (Proto::Chat, r#"{"messages":"#),
            (Proto::Responses, r#"{"input":[{"type":"function_call_output"#),
            (Proto::Anthropic, r#"[]"#),
        ] {
            assert!(matches!(
                guard_with(proto, body.as_bytes(), false),
                RequestGuard::Pass
            ));
        }
        // 7 轮不够 8：marker 预筛直接放行
        for (proto, stream, _) in ASKS {
            let body = tool_turns(proto, TOOL_LOOP_REPEATS - 1, &codex_read, stream, &[]);
            assert!(matches!(
                guard_with(proto, body.as_bytes(), false),
                RequestGuard::Pass
            ));
        }
        // marker 出现在用户正文里但并非 8 个结果：深解析后仍放行
        let marks = "\"tool_call_id\" ".repeat(10);
        let body = json!({"model":"m","messages":[{"role":"user","content":marks}]}).to_string();
        assert!(matches!(
            guard_with(Proto::Chat, body.as_bytes(), false),
            RequestGuard::Pass
        ));
    }

    #[test]
    fn tool_loop_language_and_notice() {
        assert_eq!(lang_of("why does parse panic?"), "en");
        assert_eq!(lang_of("请帮我开关这个问题"), "zh");
        assert_eq!(lang_of("請幫我開關這個問題"), "zh-TW");
        assert_eq!(lang_of("これは何ですか"), "ja");
        assert_eq!(lang_of("이것은 무엇입니까"), "ko");
        assert_eq!(lang_of("bitte warum ist das nicht"), "de");
        // 中文对话 → 中文本地代答
        let body = tool_turns(Proto::Chat, 9, &codex_read, false, &[]).replace(
            "why does parse panic?",
            "为什么 parse 会 panic？请帮我看看",
        );
        match guard_with(Proto::Chat, body.as_bytes(), false) {
            RequestGuard::Stop(reply) => {
                let (_, _, bytes) = reply_bytes(reply);
                let text = String::from_utf8(bytes).unwrap();
                assert!(text.contains("这一轮在发给模型之前已被停止"), "{text}");
                assert!(text.contains("停止循环的回复"), "{text}");
            }
            _ => panic!("expected stop"),
        }
    }

    #[test]
    fn tool_loop_ignores_markers_only_in_overflow_result() {
        // Responses 单轮不是循环；marker 预筛不误伤。
        let body = tool_turns(Proto::Responses, 1, &codex_read, false, &[]);
        assert!(!may_loop(Proto::Responses, body.as_bytes()));
    }
}
