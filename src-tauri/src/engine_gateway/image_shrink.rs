//! 图片按长边缩放（上游 `internal/gateway/image_shrink.go:1-239` 的 Rust 版）。
//!
//! 上游语义：来源给了 `imageSide`（`internal/provider/provider.go:312-319`；
//! `concurrency.go:272-287` 夹在 256..=8192，0/缺省 = 关）时，一次请求**整条
//! 历史**里的每张内联图都缩到该长边并重编码成尽量小的字节；URL 图、读不了
//! 的图、本来就不超边且 ≤64KB 的图、重编码不会更小的图一律原样。改的只有每张
//! 图的数据（以及该图自己的 media_type），其余字节原封不动以保 prompt cache
//! （`image_shrink.go:94-109`）。
//!
//! 规则对照（Go 精确口径）：
//! - 尺寸闸门：`image_shrink.go:173-190`——base64 长于 `codexImageMaxBytes`
//!   (320MiB) 不解；解不开 / 头读不出 / 像素+输入字节超 `codexImageMaxBytes`
//!   （`codex_images.go:347-386` 的解码炸弹防护）跳过；`max(w,h) <= side &&
//!   raw.len() <= shrinkLeast(64KB)` 跳过；缩到 `max(w,h) <= side` 时按长边
//!   等比取整（`math.Round` 同款，至少 1px），Triangle 滤镜（`codex_images.go:573`）。
//! - 编码取舍：`image_shrink.go:201-222`——JPEG 输入只试 JPEG q85；其它先试
//!   PNG，不透明再试 JPEG q85，取严格小于原图里最小的那个；新的 mime 必须与
//!   实际编码一致。
//! - 改哪里：Chat / Responses 的 data URL 整串替换（mime 在 data URL 里）；
//!   Anthropic 的 `source.data` 替换，mime 变了还要改 `source.media_type`
//!   （`image_shrink.go:81-89`）；media_type 缺席/非字符串又需要改格式时整张
//!   图跳过（「无处写新格式」）。
//!
//! 与上游的差异（本仓库依赖红线，`Cargo.toml` 的 `image` 只开 jpeg/png/webp）：
//! - **GIF 原样放行**：`image` crate 没有 gif feature（加 feature 会动 Cargo 面），
//!   不解码也不取首帧（上游 `gif.Decode`）；注释与测试钉住这条。
//! - **Gemini inlineData / Code Assist 不支持**：Rust 引擎没有这两条入站
//!   （上游 `image_shrink.go:145-155` 的分支不搬）。
//! - 上游 `fitWorkers` 4 并发与 `fitBudget` 批预算不搬：逐图串行，每次只持有
//!   一张解码图；单图上界就是上游的 `codexImageMaxBytes`。
//! - 缓存键 `sha256(side LE + 原图 base64)`（任务口径「原图 + side」），容量
//!   64MiB / 256 条 LRU（上游 `codex_images.go:420-517` 是 256MiB / 8192 条并
//!   按闲置 1h 回收）；未命中才解码重编码，负结果（原样）也缓存。
//!
//! 挂载点（默认关，关态字节不变）：`chat.rs::prepare_outbound`（Chat 形状，
//! 覆盖直通/翻译/续答）、`messages.rs::forward_direct`（Anthropic 直通）、
//! `responses.rs::passthrough`（Responses 直通）；重发/续答都从这三处产出的
//! 出站体派生。订阅拦截路径（codex/claude/grok/antigravity 账号拦截）不经这
//! 三点，故意不在本批范围。

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use image::ImageDecoder as _;

use super::effort::Proto;

/// 上游 `shrinkLeast = 64 << 10`（`image_shrink.go:37`）：不超边且不超过它的图
/// 原样发（重写省不了多少）。
const SHRINK_LEAST: usize = 64 << 10;
/// 上游 `codexImageMaxBytes = 320 << 20`（`codex_images.go:347`）：一张内联图
/// 的 base64 长 / 解码驻留之和的上限，超了原样发。
const CODEX_IMAGE_MAX_BYTES: u64 = 320 << 20;
/// 上游 `ImageSideLeast / ImageSideMost`（`concurrency.go:272-280`）。
const IMAGE_SIDE_LEAST: u32 = 256;
const IMAGE_SIDE_MOST: u32 = 8192;
/// 进程内 LRU 缓存上限（任务口径：64MiB / 256 条）。
const CACHE_BUDGET: usize = 64 << 20;
const CACHE_MOST: usize = 256;

/// 上游 `NormalImageSide`（`concurrency.go:282-287`）：0 = 关，其余夹到
/// 256..=8192。
pub(crate) fn normal_image_side(n: u32) -> u32 {
    if n == 0 {
        0
    } else {
        n.clamp(IMAGE_SIDE_LEAST, IMAGE_SIDE_MOST)
    }
}

/// 上游 `imagesShrunk(p, to, body)`（`image_shrink.go:41-110`）：`side` 为 0
/// 或体里没有图片标记时直接 None（零拷贝/零改动）。有改动返回整份新体，其余
/// 字节逐字保持原样；没有可改的图（无图 / 图都跳过 / 重编码不变小）返回
/// None。
fn shrink_body(body: &[u8], proto: Proto, side: u32) -> Option<Vec<u8>> {
    let side = normal_image_side(side);
    if side == 0 {
        return None;
    }
    // 上游同一道字节级预检：`!bodyHas(body, "base64") && !bodyHas(body, "nline")`
    // （image_shrink.go:42）。我们的三种入站没有 inlineData，这里保留同形闸门。
    if !body_has(body, b"base64") && !body_has(body, b"nline") {
        return None;
    }
    let path = match proto {
        Proto::Responses => "input",
        Proto::Chat | Proto::Anthropic => "messages",
    };
    let mut parser = JsonParser { body, at: 0 };
    let items = match parser.parse_history_items(path) {
        Ok(Some(items)) => items,
        // 解析失败 / 没有历史数组：原样返回（Go 的 gjson 对非法 JSON 同样得
        // 不到 part，零改动）。
        _ => return None,
    };
    let mut edits: Vec<Edit> = Vec::new();
    for item in &items {
        // 上游 historyParts 的 all=true（image_shrink.go:57）：最新用户消息里
        // 的图也缩（注释：体量上限拒收要整条历史的图都小下去）。
        walk(proto, body, side, item, 0, &mut edits);
    }
    if edits.is_empty() {
        return None;
    }
    apply_edits(body, edits)
}

/// 出站准备点的挂点：查该来源的 `imageSide`（`Provider.image_side`），>0 时
/// 对 `body` 做 [`shrink_body`]。拿不到来源 / 未设置 / 关态返回 None，调用方
/// 原样用旧字节。
pub(crate) fn shrink_for_provider(
    gw: &super::Gateway,
    provider_id: &str,
    proto: Proto,
    body: &[u8],
) -> Option<Vec<u8>> {
    let side = {
        let store = gw.store.lock().unwrap_or_else(|p| p.into_inner());
        store
            .find(provider_id)
            .and_then(|p| p.image_side)
            .unwrap_or(0)
    };
    if side == 0 {
        return None;
    }
    shrink_body(body, proto, side)
}

fn body_has(body: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && body.len() >= needle.len()
        && body.windows(needle.len()).any(|w| w == needle)
}

// ---------------------------------------------------------------------------
// 字节区间 JSON 扫描（对应 Go gjson 的 Index/Raw 语义）
// ---------------------------------------------------------------------------
//
// 上游靠 gjson 的 Result.Index/Raw 拿到每个 JSON 字符串在原始 body 里的精确
// 区间，只替换这些区间、其余字节逐字保留（prompt cache）。serde_json::Value
// 没有字节偏移，所以这里写一个小扫描器：只建历史数组（messages/input）的树，
// 其余顶层字段跳读，每个节点记住原文 start..end。

struct JsonNode {
    /// 值在 body 里的原始字节区间 `[start, end)`；字符串含首尾引号。
    start: usize,
    end: usize,
    kind: JsonKind,
}

enum JsonKind {
    Object(Vec<(String, JsonNode)>),
    Array(Vec<JsonNode>),
    String,
    Scalar,
}

impl JsonNode {
    fn as_object(&self) -> Option<&[(String, JsonNode)]> {
        match &self.kind {
            JsonKind::Object(members) => Some(members),
            _ => None,
        }
    }

    fn member(&self, key: &str) -> Option<&JsonNode> {
        self.as_object()?
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }
}

struct JsonParser<'a> {
    body: &'a [u8],
    at: usize,
}

impl<'a> JsonParser<'a> {
    fn skip_ws(&mut self) {
        while matches!(
            self.body.get(self.at),
            Some(b' ' | b'\t' | b'\n' | b'\r')
        ) {
            self.at += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.body.get(self.at).copied()
    }

    fn bump(&mut self) -> Result<u8, ()> {
        let b = self.body.get(self.at).copied().ok_or(())?;
        self.at += 1;
        Ok(b)
    }

    fn expect(&mut self, want: u8) -> Result<(), ()> {
        self.skip_ws();
        if self.peek() == Some(want) {
            self.at += 1;
            Ok(())
        } else {
            Err(())
        }
    }

    /// 字符串字面量（含引号）在 body 里的区间。只按字节扫：UTF-8 多字节字符
    /// 的续字节都 ≥0x80，不会和 `"`/`\` 撞。
    fn parse_string_raw(&mut self) -> Result<(usize, usize), ()> {
        self.skip_ws();
        if self.peek() != Some(b'"') {
            return Err(());
        }
        let start = self.at;
        self.at += 1;
        while self.at < self.body.len() {
            match self.body[self.at] {
                b'\\' => {
                    self.at = self.at.saturating_add(2);
                }
                b'"' => {
                    self.at += 1;
                    return Ok((start, self.at));
                }
                _ => self.at += 1,
            }
        }
        Err(())
    }

    fn parse_key(&mut self) -> Result<String, ()> {
        let (start, end) = self.parse_string_raw()?;
        decode_json_string(self.body, start, end)
            .map(Cow::into_owned)
            .ok_or(())
    }

    /// 读顶层对象，只把 `path` 字段（第一次出现，同 gjson.Get）解析成数组项；
    /// 其它字段跳读。
    fn parse_history_items(&mut self, path: &str) -> Result<Option<Vec<JsonNode>>, ()> {
        self.skip_ws();
        self.expect(b'{')?;
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.at += 1;
            return Ok(None);
        }
        let mut seen = false;
        let mut out = None;
        loop {
            self.skip_ws();
            let key = self.parse_key()?;
            self.expect(b':')?;
            self.skip_ws();
            if !seen && key == path {
                seen = true;
                let value = self.parse_value(1)?;
                if let JsonKind::Array(items) = value.kind {
                    out = Some(items);
                }
            } else {
                self.skip_value(1)?;
            }
            self.skip_ws();
            match self.bump()? {
                b',' => continue,
                b'}' => break,
                _ => return Err(()),
            }
        }
        Ok(out)
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonNode, ()> {
        if depth > 128 {
            return Err(());
        }
        self.skip_ws();
        let start = self.at;
        match self.peek().ok_or(())? {
            b'{' => {
                self.at += 1;
                let mut members = Vec::new();
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.at += 1;
                    return Ok(JsonNode {
                        start,
                        end: self.at,
                        kind: JsonKind::Object(members),
                    });
                }
                loop {
                    self.skip_ws();
                    let key = self.parse_key()?;
                    self.expect(b':')?;
                    self.skip_ws();
                    let value = self.parse_value(depth + 1)?;
                    members.push((key, value));
                    self.skip_ws();
                    match self.bump()? {
                        b',' => continue,
                        b'}' => break,
                        _ => return Err(()),
                    }
                }
                Ok(JsonNode {
                    start,
                    end: self.at,
                    kind: JsonKind::Object(members),
                })
            }
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.at += 1;
                    return Ok(JsonNode {
                        start,
                        end: self.at,
                        kind: JsonKind::Array(items),
                    });
                }
                loop {
                    self.skip_ws();
                    items.push(self.parse_value(depth + 1)?);
                    self.skip_ws();
                    match self.bump()? {
                        b',' => continue,
                        b']' => break,
                        _ => return Err(()),
                    }
                }
                Ok(JsonNode {
                    start,
                    end: self.at,
                    kind: JsonKind::Array(items),
                })
            }
            b'"' => {
                let (_, end) = self.parse_string_raw()?;
                Ok(JsonNode {
                    start,
                    end,
                    kind: JsonKind::String,
                })
            }
            b't' => {
                self.literal(b"true")?;
                Ok(JsonNode {
                    start,
                    end: self.at,
                    kind: JsonKind::Scalar,
                })
            }
            b'f' => {
                self.literal(b"false")?;
                Ok(JsonNode {
                    start,
                    end: self.at,
                    kind: JsonKind::Scalar,
                })
            }
            b'n' => {
                self.literal(b"null")?;
                Ok(JsonNode {
                    start,
                    end: self.at,
                    kind: JsonKind::Scalar,
                })
            }
            b'-' | b'0'..=b'9' => {
                self.number()?;
                Ok(JsonNode {
                    start,
                    end: self.at,
                    kind: JsonKind::Scalar,
                })
            }
            _ => Err(()),
        }
    }

    fn skip_value(&mut self, depth: usize) -> Result<(), ()> {
        if depth > 128 {
            return Err(());
        }
        self.skip_ws();
        match self.peek().ok_or(())? {
            b'"' => {
                self.parse_string_raw()?;
                Ok(())
            }
            b'{' => {
                self.at += 1;
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.at += 1;
                    return Ok(());
                }
                loop {
                    self.skip_ws();
                    self.parse_string_raw()?;
                    self.expect(b':')?;
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.bump()? {
                        b',' => continue,
                        b'}' => return Ok(()),
                        _ => return Err(()),
                    }
                }
            }
            b'[' => {
                self.at += 1;
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.at += 1;
                    return Ok(());
                }
                loop {
                    self.skip_ws();
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.bump()? {
                        b',' => continue,
                        b']' => return Ok(()),
                        _ => return Err(()),
                    }
                }
            }
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            b'-' | b'0'..=b'9' => self.number(),
            _ => Err(()),
        }
    }

    fn literal(&mut self, word: &[u8]) -> Result<(), ()> {
        if self.body.get(self.at..self.at + word.len()) == Some(word) {
            self.at += word.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn number(&mut self) -> Result<(), ()> {
        let start = self.at;
        while matches!(
            self.body.get(self.at),
            Some(b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')
        ) {
            self.at += 1;
        }
        if self.at == start {
            Err(())
        } else {
            Ok(())
        }
    }
}

/// JSON 字符串区间 → 译码后的文本。无转义时零拷贝借用（data URL / base64 的
/// 常见形状）；带转义才走 serde_json。
fn decode_json_string(body: &[u8], start: usize, end: usize) -> Option<Cow<'_, str>> {
    if end <= start + 1 || body.get(start) != Some(&b'"') || body.get(end - 1) != Some(&b'"') {
        return None;
    }
    let inner = &body[start + 1..end - 1];
    if !inner.contains(&b'\\') {
        std::str::from_utf8(inner).ok().map(Cow::Borrowed)
    } else {
        serde_json::from_slice::<String>(&body[start..end])
            .ok()
            .map(Cow::Owned)
    }
}

fn node_string<'a>(body: &'a [u8], node: &JsonNode) -> Option<Cow<'a, str>> {
    if !matches!(node.kind, JsonKind::String) {
        return None;
    }
    decode_json_string(body, node.start, node.end)
}

// ---------------------------------------------------------------------------
// 找图 / 改区间（image_shrink.go:41-164）
// ---------------------------------------------------------------------------

struct Edit {
    at: usize,
    end: usize,
    with: String,
}

/// `imageWithText(kind, v, "") != ""`（`body_cap.go:440-478`）的判定子集：
/// 只看 type 字段（image_shrink.go:131-160 的 shrinkJob 之前，historyParts
/// 已按这里先筛过一遍）。
fn is_image_block(proto: Proto, body: &[u8], node: &JsonNode) -> bool {
    if node.as_object().is_none() {
        return false;
    }
    let ty = node
        .member("type")
        .and_then(|n| node_string(body, n));
    match proto {
        Proto::Chat => matches!(ty.as_deref(), Some("image_url") | Some("input_image")),
        Proto::Responses => ty.as_deref() == Some("input_image"),
        Proto::Anthropic => ty.as_deref() == Some("image"),
    }
}

/// 上游 historyParts 的递归：每个历史项里找图块（含 tool_result /
/// function_call_output 的内嵌数组），深度上限 6，命中图块后不再往里钻
/// （body_cap.go:524-555）。
fn walk(
    proto: Proto,
    body: &[u8],
    side: u32,
    node: &JsonNode,
    depth: usize,
    edits: &mut Vec<Edit>,
) {
    if depth > 6 {
        return;
    }
    match &node.kind {
        JsonKind::Object(_) => {
            if is_image_block(proto, body, node) {
                process_block(proto, body, side, node, edits);
                return;
            }
            if let JsonKind::Object(members) = &node.kind {
                for (_, value) in members {
                    walk(proto, body, side, value, depth + 1, edits);
                }
            }
        }
        JsonKind::Array(items) => {
            for item in items {
                walk(proto, body, side, item, depth + 1, edits);
            }
        }
        _ => {}
    }
}

/// 上游 shrinkJob + imagesShrunk 的改区间段（image_shrink.go:68-90、123-164）：
/// 取出图块里的数据，refit，然后往 `edits` 里加「数据区间（以及 anthropic
/// 分离的 media_type 区间）」。
fn process_block(
    proto: Proto,
    body: &[u8],
    side: u32,
    node: &JsonNode,
    edits: &mut Vec<Edit>,
) {
    match proto {
        Proto::Chat | Proto::Responses => {
            // Go shrinkJob：image_url 可以是裸串，也可以是 {url: "..."}。
            let Some(field) = node.member("image_url") else {
                return;
            };
            let url_node = if matches!(field.kind, JsonKind::String) {
                field
            } else if field.as_object().is_some() {
                let Some(inner) = field.member("url") else {
                    return;
                };
                if !matches!(inner.kind, JsonKind::String) {
                    return;
                }
                inner
            } else {
                return;
            };
            let Some(url) = node_string(body, url_node) else {
                return;
            };
            if !url.starts_with("data:") {
                return; // URL 图原样（image_shrink.go:135-138）
            }
            let Some(comma) = url.find(',') else {
                return;
            };
            // 上游 fitAll（codex_images.go:217-221）：`;base64` 必须紧贴逗号前。
            let head = &url[..comma];
            if !head.ends_with(";base64") {
                return;
            }
            let b64 = &url[comma + 1..];
            let Outcome::Changed { mime, b64: new_b64 } = refit_cached(b64, side) else {
                return;
            };
            edits.push(Edit {
                at: url_node.start,
                end: url_node.end,
                with: format!("\"data:{mime};base64,{new_b64}\""),
            });
        }
        Proto::Anthropic => {
            let Some(src) = node.member("source") else {
                return;
            };
            if src.as_object().is_none() {
                return;
            }
            if src.member("type").and_then(|n| node_string(body, n)).as_deref() != Some("base64") {
                return; // url/其它 source：原样
            }
            let Some(data_node) = src.member("data") else {
                return;
            };
            let Some(data) = node_string(body, data_node) else {
                return;
            };
            // 上游：media_type 存在但不是字符串 → 当作没有（image_shrink.go:159-161）。
            let mime_node = src
                .member("media_type")
                .filter(|n| matches!(n.kind, JsonKind::String));
            let declared_mime = mime_node
                .and_then(|n| node_string(body, n))
                .unwrap_or(Cow::Borrowed(""));
            let Outcome::Changed { mime, b64: new_b64 } = refit_cached(&data, side) else {
                return;
            };
            if mime != declared_mime.as_ref() {
                // 上游 imagesShrunk:84-86：新格式没地方写 mime 就整张跳过。
                let Some(mnode) = mime_node else {
                    return;
                };
                edits.push(Edit {
                    at: mnode.start,
                    end: mnode.end,
                    with: format!("\"{mime}\""),
                });
            }
            edits.push(Edit {
                at: data_node.start,
                end: data_node.end,
                with: format!("\"{new_b64}\""),
            });
        }
    }
}

/// 上游 imagesShrunk:91-109：按区间从前到后拼回，区间外字节逐字照抄。
fn apply_edits(body: &[u8], mut edits: Vec<Edit>) -> Option<Vec<u8>> {
    edits.sort_by_key(|e| e.at);
    let mut out = Vec::with_capacity(body.len());
    let mut last = 0usize;
    let mut applied = 0usize;
    for edit in edits {
        if edit.at < last || edit.end < edit.at || edit.end > body.len() {
            continue; // 重叠/越界：丢这条（Go 的 `if e.at < last { continue }`）
        }
        out.extend_from_slice(&body[last..edit.at]);
        out.extend_from_slice(edit.with.as_bytes());
        last = edit.end;
        applied += 1;
    }
    if applied == 0 {
        return None;
    }
    out.extend_from_slice(&body[last..]);
    Some(out)
}

// ---------------------------------------------------------------------------
// 解码 / 缩放 / 重编码（image_shrink.go:166-239）
// ---------------------------------------------------------------------------

#[derive(Clone)]
enum Outcome {
    /// 原样发（读不了 / 闸门没过 / 重编码不变小）。
    Unchanged,
    Changed { mime: &'static str, b64: String },
}

/// 测试 seam：真正走进解码/重编码的次数（缓存命中不计）。只在 `#[cfg(test)]`
/// 暴露；生产代码里只是一个 `Relaxed` 原子加。
static REFITS: AtomicU64 = AtomicU64::new(0);

#[cfg(test)]
pub(crate) fn refit_count() -> u64 {
    REFITS.load(Ordering::Relaxed)
}

struct CacheItem {
    outcome: Outcome,
    weight: usize,
    used: u64,
}

struct Cache {
    map: HashMap<[u8; 32], CacheItem>,
    bytes: usize,
    clock: u64,
}

fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Cache {
        map: HashMap::new(),
        bytes: 0,
        clock: 0,
    }))
}

#[cfg(test)]
fn clear_cache_for_tests() {
    let mut cache = cache().lock().unwrap_or_else(|p| p.into_inner());
    cache.map.clear();
    cache.bytes = 0;
    cache.clock = 0;
}

fn cache_key(b64: &str, side: u32) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(side.to_le_bytes());
    hasher.update(b64.as_bytes());
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

fn cache_get(key: &[u8; 32]) -> Option<Outcome> {
    let mut cache = cache().lock().unwrap_or_else(|p| p.into_inner());
    cache.clock = cache.clock.wrapping_add(1);
    let now = cache.clock;
    let item = cache.map.get_mut(key)?;
    item.used = now;
    Some(item.outcome.clone())
}

fn cache_put(key: [u8; 32], outcome: Outcome) {
    let weight = match &outcome {
        Outcome::Changed { b64, .. } => b64.len(),
        Outcome::Unchanged => 0,
    };
    if weight > CACHE_BUDGET {
        return;
    }
    let mut cache = cache().lock().unwrap_or_else(|p| p.into_inner());
    cache.clock = cache.clock.wrapping_add(1);
    let now = cache.clock;
    if let Some(existing) = cache.map.get_mut(&key) {
        let old_weight = existing.weight;
        existing.outcome = outcome;
        existing.weight = weight;
        existing.used = now;
        cache.bytes = cache
            .bytes
            .saturating_sub(old_weight)
            .saturating_add(weight);
        return;
    }
    while cache.bytes.saturating_add(weight) > CACHE_BUDGET || cache.map.len() >= CACHE_MOST {
        let Some(oldest) = cache
            .map
            .iter()
            .min_by_key(|(_, item)| item.used)
            .map(|(key, _)| *key)
        else {
            break;
        };
        if let Some(removed) = cache.map.remove(&oldest) {
            cache.bytes = cache.bytes.saturating_sub(removed.weight);
        }
    }
    cache.map.insert(
        key,
        CacheItem {
            outcome,
            weight,
            used: now,
        },
    );
    cache.bytes = cache.bytes.saturating_add(weight);
}

fn refit_cached(b64: &str, side: u32) -> Outcome {
    // 超过上限的图连 hash 都不做（image_shrink.go:173）。
    if b64.len() as u64 > CODEX_IMAGE_MAX_BYTES {
        return Outcome::Unchanged;
    }
    let key = cache_key(b64, side);
    if let Some(hit) = cache_get(&key) {
        return hit;
    }
    let outcome = shrink_refit(b64, side);
    cache_put(key, outcome.clone());
    outcome
}

/// 解码驻留估算的每像素字节（对应 `codex_images.go:357-386` 的 imageHolds）：
/// 灰度 1/2 字节，其余至少 4 字节，16-bit 彩色按 8 字节（防解码炸弹）。
fn holds_bytes_per_pixel(ct: image::ColorType) -> u64 {
    match ct {
        image::ColorType::L8 => 1,
        image::ColorType::L16 => 2,
        other => {
            let actual = u64::from(other.bytes_per_pixel());
            actual.max(4)
        }
    }
}

/// 上游 shrinkRefit（`image_shrink.go:172-223`）：解码、按长边缩放、按格式
/// 规则重编码、取严格更小的那个。返回 `Unchanged` 时保持原图字节。
fn shrink_refit(b64: &str, side: u32) -> Outcome {
    if b64.len() as u64 > CODEX_IMAGE_MAX_BYTES {
        return Outcome::Unchanged;
    }
    let Ok(raw) = STANDARD.decode(b64) else {
        return Outcome::Unchanged;
    };
    let Ok(format) = image::guess_format(&raw) else {
        return Outcome::Unchanged;
    };
    // GIF：image crate 没开 gif feature（见模块头），原样放行；其它非
    // png/jpeg/webp 同样跳过（上游 DecodeConfig 也只认这几家）。
    match format {
        image::ImageFormat::Png | image::ImageFormat::Jpeg | image::ImageFormat::WebP => {}
        _ => return Outcome::Unchanged,
    }
    let Ok(dec) = image::ImageReader::with_format(Cursor::new(raw.as_slice()), format).into_decoder()
    else {
        return Outcome::Unchanged;
    };
    let (w0, h0) = dec.dimensions();
    if w0 == 0 || h0 == 0 {
        return Outcome::Unchanged;
    }
    let holds = {
        let pixels = u64::from(w0).saturating_mul(u64::from(h0));
        if pixels == 0 {
            return Outcome::Unchanged;
        }
        let bpp = holds_bytes_per_pixel(dec.color_type());
        let Some(holds) = pixels.checked_mul(bpp) else {
            return Outcome::Unchanged;
        };
        if holds > CODEX_IMAGE_MAX_BYTES {
            return Outcome::Unchanged;
        }
        holds
    };
    if (raw.len() as u64).saturating_add(holds) > CODEX_IMAGE_MAX_BYTES {
        return Outcome::Unchanged;
    }
    if w0.max(h0) <= side && raw.len() <= SHRINK_LEAST {
        return Outcome::Unchanged;
    }
    REFITS.fetch_add(1, Ordering::Relaxed);
    let Ok(mut src) = image::DynamicImage::from_decoder(dec) else {
        return Outcome::Unchanged;
    };
    if src.width().max(src.height()) > side {
        // 上游 image_shrink.go:196-200：scale = side / max(w,h)（<1），
        // 宽高各自 math.Round 且至少 1。
        let w = src.width();
        let h = src.height();
        let scale = side as f64 / f64::from(w.max(h));
        let nw = ((f64::from(w) * scale).round() as i64).max(1) as u32;
        let nh = ((f64::from(h) * scale).round() as i64).max(1) as u32;
        src = image::DynamicImage::ImageRgba8(image::imageops::resize(
            &src,
            nw,
            nh,
            image::imageops::FilterType::Triangle,
        ));
    }
    let is_jpeg = format == image::ImageFormat::Jpeg;
    let mut opaque = is_jpeg;
    if !opaque {
        if !src.color().has_alpha() {
            opaque = true;
        } else {
            opaque = src.to_rgba8().pixels().all(|p| p.0[3] == 255);
        }
    }
    let mut best: Option<(&'static str, Vec<u8>)> = None;
    if !is_jpeg {
        let mut out = Vec::new();
        if src
            .write_to(Cursor::new(&mut out), image::ImageFormat::Png)
            .is_ok()
            && out.len() < raw.len()
        {
            best = Some(("image/png", out));
        }
    }
    if opaque {
        let mut out = Vec::new();
        let rgb = src.to_rgb8();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85);
        if encoder.encode_image(&rgb).is_ok() {
            if out.len() < raw.len() && best.as_ref().map_or(true, |(_, prev)| out.len() < prev.len())
            {
                best = Some(("image/jpeg", out));
            }
        }
    }
    let Some((mime, bytes)) = best else {
        return Outcome::Unchanged;
    };
    Outcome::Changed {
        mime,
        b64: STANDARD.encode(bytes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::ImageEncoder as _;
    use std::sync::Mutex;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn lock() -> std::sync::MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// 噪声足够的「截图」（宽高与像素都随 seed 不同；上游 image_shrink_test.go
    /// 的 shrinkShot 同款），返回编码后的字节。
    fn shot(format: &str, w: u32, h: u32, seed: u32) -> Vec<u8> {
        let mut img = image::RgbaImage::new(w, h);
        let mut x = seed.wrapping_mul(2654435761).wrapping_add(1);
        for (i, px) in img.pixels_mut().enumerate() {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            let p = i as u32;
            px.0[0] = ((p % w * 255 / w) as u8) ^ ((x & 0x1f) as u8);
            px.0[1] = ((p / w * 255 / h) as u8) ^ (((x >> 8) & 0x1f) as u8);
            px.0[2] = (x >> 16) as u8;
            px.0[3] = 255;
        }
        let mut out = Vec::new();
        if format == "jpeg" {
            let rgb = image::DynamicImage::ImageRgba8(img).to_rgb8();
            let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95);
            encoder.write_image(rgb.as_raw(), w, h, image::ExtendedColorType::Rgb8).unwrap();
        } else {
            image::DynamicImage::ImageRgba8(img)
                .write_to(Cursor::new(&mut out), image::ImageFormat::Png)
                .unwrap();
        }
        out
    }

    fn b64(bytes: &[u8]) -> String {
        STANDARD.encode(bytes)
    }

    /// 从输出里取出每张图的数据与 mime（按协议），验证可解码。
    fn seen(proto: Proto, body: &str) -> (Vec<String>, Vec<String>) {
        let v: serde_json::Value = serde_json::from_str(body).unwrap();
        let mut data = Vec::new();
        let mut mimes = Vec::new();
        fn walk(v: &serde_json::Value, proto: Proto, data: &mut Vec<String>, mimes: &mut Vec<String>) {
            match v {
                serde_json::Value::Object(map) => {
                    if matches!(proto, Proto::Chat | Proto::Responses) {
                        if let Some(u) = map.get("image_url") {
                            let url = u
                                .as_str()
                                .or_else(|| u.get("url").and_then(|x| x.as_str()))
                                .unwrap_or("");
                            if let Some(rest) = url.strip_prefix("data:") {
                                if let Some((mime, b64)) = rest.split_once(";base64,") {
                                    data.push(b64.to_string());
                                    mimes.push(mime.to_string());
                                }
                            }
                            return;
                        }
                    }
                    if proto == Proto::Anthropic
                        && map.get("type").and_then(|t| t.as_str()) == Some("image")
                    {
                        if let Some(src) = map.get("source") {
                            if src.get("type").and_then(|t| t.as_str()) == Some("base64") {
                                data.push(src["data"].as_str().unwrap_or("").to_string());
                                mimes.push(src["media_type"].as_str().unwrap_or("").to_string());
                            }
                        }
                        return;
                    }
                    for child in map.values() {
                        walk(child, proto, data, mimes);
                    }
                }
                serde_json::Value::Array(items) => {
                    for child in items {
                        walk(child, proto, data, mimes);
                    }
                }
                _ => {}
            }
        }
        walk(&v, proto, &mut data, &mut mimes);
        (data, mimes)
    }

    fn image_dims_and_format(b64_data: &str) -> ((u32, u32), &'static str) {
        let raw = STANDARD.decode(b64_data).unwrap();
        let format = image::guess_format(&raw).unwrap();
        let (w, h) = image::ImageReader::with_format(Cursor::new(raw.as_slice()), format)
            .into_dimensions()
            .unwrap();
        let name = match format {
            image::ImageFormat::Png => "png",
            image::ImageFormat::Jpeg => "jpeg",
            image::ImageFormat::WebP => "webp",
            other => panic!("unexpected format {other:?}"),
        };
        ((w, h), name)
    }

    #[test]
    fn normal_image_side_clamps_like_go() {
        assert_eq!(normal_image_side(0), 0);
        assert_eq!(normal_image_side(1), 256);
        assert_eq!(normal_image_side(255), 256);
        assert_eq!(normal_image_side(1024), 1024);
        assert_eq!(normal_image_side(8192), 8192);
        assert_eq!(normal_image_side(99999), 8192);
    }

    #[test]
    fn chat_and_responses_images_shrink_across_the_whole_history() {
        let _g = lock();
        clear_cache_for_tests();
        let png = b64(&shot("png", 1400, 900, 1));
        let jpeg = b64(&shot("jpeg", 1600, 1200, 2));

        // Chat：早一轮的 PNG（image_url 对象形状）+ 最新一轮的 JPEG（裸串形状）。
        let chat_body = format!(
            r#"{{"model":"m","stream":true,"metadata":{{"keep":"yes"}},"messages":[
                {{"role":"user","content":[{{"type":"text","text":"the first screen"}},{{"type":"image_url","image_url":{{"url":"data:image/png;base64,{png}","detail":"high"}}}}]}},
                {{"role":"assistant","content":"seen it"}},
                {{"role":"user","content":[{{"type":"text","text":"and this photo"}},{{"type":"image_url","image_url":"data:image/jpeg;base64,{jpeg}"}}]}}]}}"#
        );
        let out = shrink_body(chat_body.as_bytes(), Proto::Chat, 1024).expect("chat shrunk");
        let out_str = String::from_utf8(out.clone()).unwrap();
        let (got, mimes) = seen(Proto::Chat, &out_str);
        assert_eq!(got.len(), 2, "two images sent");
        for (i, came) in [&png, &jpeg].iter().enumerate() {
            let ((w, h), format) = image_dims_and_format(&got[i]);
            assert!(w.max(h) <= 1024, "image {i} sent at {w}x{h}");
            assert!(got[i].len() < came.len(), "image {i} not smaller");
            assert_eq!(mimes[i], format!("image/{format}"), "image {i} mime");
        }
        // 区间外逐字节一致：把新 data URL 换回旧的，应与原体完全相同。
        let restored = out_str
            .replace(
                &format!("data:{};base64,{}", mimes[0], got[0]),
                &format!("data:image/png;base64,{png}"),
            )
            .replace(
                &format!("data:{};base64,{}", mimes[1], got[1]),
                &format!("data:image/jpeg;base64,{jpeg}"),
            );
        assert_eq!(restored, chat_body, "bytes outside the image data changed");

        // Responses：content 里的 input_image + function_call_output.output 数组里的图。
        let resp_body = format!(
            r#"{{"model":"m","input":[{{"type":"message","role":"user","content":[{{"type":"input_text","text":"look"}},{{"type":"input_image","image_url":"https://example.com/a.png"}},{{"type":"input_image","image_url":"data:image/jpeg;base64,{jpeg}","detail":"high"}}]}},{{"type":"function_call_output","call_id":"c","output":[{{"type":"input_image","image_url":"data:image/jpeg;base64,{jpeg}"}}]}}],"store":false}}"#
        );
        let out = shrink_body(resp_body.as_bytes(), Proto::Responses, 768).expect("responses shrunk");
        let out_str = String::from_utf8(out).unwrap();
        let (got, mimes) = seen(Proto::Responses, &out_str);
        assert_eq!(got.len(), 2);
        for (i, came) in [&jpeg, &jpeg].iter().enumerate() {
            let ((w, h), format) = image_dims_and_format(&got[i]);
            assert!(w.max(h) <= 768, "image {i} sent at {w}x{h}");
            assert!(got[i].len() < came.len());
            assert_eq!(mimes[i], format!("image/{format}"));
        }
        let restore = out_str.replace(
            &format!("data:{};base64,{}", mimes[0], got[0]),
            &format!("data:image/jpeg;base64,{jpeg}"),
        );
        assert_eq!(restore, resp_body, "rest of the Responses body changed");
    }

    #[test]
    fn anthropic_shrinks_nested_tool_result_and_fixes_media_type() {
        let _g = lock();
        clear_cache_for_tests();
        let jpeg = b64(&shot("jpeg", 1600, 1200, 3));
        // 不透明大 PNG：很可能会重写成 JPEG，media_type 必须跟着改。
        let png = b64(&shot("png", 1200, 900, 4));
        let body = format!(
            r#"{{"model":"m","max_tokens":8,"messages":[{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"t","content":[{{"type":"image","source":{{"type":"base64","media_type":"image/jpeg","data":"{jpeg}"}}}}]}},{{"type":"image","source":{{"type":"base64","media_type":"image/png","data":"{png}"}}}},{{"type":"image","source":{{"type":"url","url":"https://example.com/a.png"}}}}]}}]}}"#
        );
        let out = shrink_body(body.as_bytes(), Proto::Anthropic, 1024).expect("anthropic shrunk");
        let out_str = String::from_utf8(out).unwrap();
        let (got, mimes) = seen(Proto::Anthropic, &out_str);
        assert_eq!(got.len(), 2, "URL image stays, two base64 images shrink");
        for (i, came) in [&jpeg, &png].iter().enumerate() {
            let ((w, h), format) = image_dims_and_format(&got[i]);
            assert!(w.max(h) <= 1024, "image {i} sent at {w}x{h}");
            assert!(got[i].len() < came.len());
            assert_eq!(mimes[i], format!("image/{format}"), "media_type follows output");
        }
        let restore = out_str
            .replace(
                &format!("\"media_type\":\"{}\",\"data\":\"{}\"", mimes[0], got[0]),
                &format!("\"media_type\":\"image/jpeg\",\"data\":\"{jpeg}\""),
            )
            .replace(
                &format!("\"media_type\":\"{}\",\"data\":\"{}\"", mimes[1], got[1]),
                &format!("\"media_type\":\"image/png\",\"data\":\"{png}\""),
            );
        assert_eq!(restore, body, "bytes outside the Anthropic image data changed");
    }

    #[test]
    fn url_images_small_images_and_zero_side_are_byte_for_byte_unchanged() {
        let _g = lock();
        clear_cache_for_tests();
        let jpeg = b64(&shot("jpeg", 1600, 1200, 5));
        let tiny = b64(&shot("png", 40, 30, 6));
        let tiny_uri = format!("data:image/png;base64,{tiny}");
        let url_uri = "https://example.com/a.png";
        let body = format!(
            r#"{{"model":"m","messages":[{{"role":"user","content":[{{"type":"image_url","image_url":{{"url":"{url_uri}"}}}},{{"type":"image_url","image_url":"{tiny_uri}"}}]}}]}}"#
        );
        // side=0 / 未设：字节完全不变（None）。
        assert!(shrink_body(body.as_bytes(), Proto::Chat, 0).is_none());
        assert!(shrink_body(body.as_bytes(), Proto::Chat, 1024).is_none());

        // 大小图同体：大图缩，URL 图与小图字节原样。
        let mixed = format!(
            r#"{{"model":"m","messages":[{{"role":"user","content":[{{"type":"image_url","image_url":"{url_uri}"}},{{"type":"image_url","image_url":"{tiny_uri}"}},{{"type":"image_url","image_url":"data:image/jpeg;base64,{jpeg}"}}]}}]}}"#
        );
        let out = shrink_body(mixed.as_bytes(), Proto::Chat, 1024).unwrap();
        let out_str = String::from_utf8(out).unwrap();
        assert!(out_str.contains(url_uri), "URL image untouched");
        assert!(out_str.contains(&tiny_uri), "small image byte-for-byte untouched");
        assert!(!out_str.contains(&jpeg), "big image replaced");
    }

    #[test]
    fn incompressible_png_never_grows_and_gif_passes_through() {
        let _g = lock();
        clear_cache_for_tests();
        // 纯噪声 + 一个透明像素：只能试 PNG，重编码不会更小 → 原样（None）。
        let mut img = image::RgbaImage::new(600, 400);
        let mut x = 7u32;
        for px in img.pixels_mut() {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            for ch in 0..4 {
                px.0[ch] = (x >> (ch * 8)) as u8;
            }
        }
        img.put_pixel(0, 0, image::Rgba([0, 0, 0, 0]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        assert!(png.len() > SHRINK_LEAST, "noise png should exceed shrinkLeast");
        let body = format!(
            r#"{{"model":"m","messages":[{{"role":"user","content":[{{"type":"image_url","image_url":"data:image/png;base64,{}"}}]}}]}}"#,
            b64(&png)
        );
        assert!(
            shrink_body(body.as_bytes(), Proto::Chat, 1024).is_none(),
            "an image that cannot come out smaller goes as it came"
        );

        // GIF 无解码 feature：原样放行。
        let gif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
        let gif_body = format!(
            r#"{{"model":"m","messages":[{{"role":"user","content":[{{"type":"image_url","image_url":"data:image/gif;base64,{gif}"}}]}}]}}"#
        );
        assert!(shrink_body(gif_body.as_bytes(), Proto::Chat, 1024).is_none());
    }

    #[test]
    fn second_identical_image_hits_the_cache_without_refitting() {
        let _g = lock();
        clear_cache_for_tests();
        let jpeg = b64(&shot("jpeg", 1600, 1200, 7));
        let body = format!(
            r#"{{"model":"m","messages":[{{"role":"user","content":[{{"type":"image_url","image_url":"data:image/jpeg;base64,{jpeg}"}}]}}]}}"#
        );
        let before = refit_count();
        let first = shrink_body(body.as_bytes(), Proto::Chat, 1024).expect("first shrink");
        let after_first = refit_count();
        assert_eq!(after_first, before + 1, "first pass refits once");
        let second = shrink_body(body.as_bytes(), Proto::Chat, 1024).expect("second shrink");
        assert_eq!(refit_count(), after_first, "cached image is not refitted");
        assert_eq!(first, second, "same input → same output");
    }
}
