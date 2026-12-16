//! 流侧回复循环守卫（Go `internal/gateway/loop_guard.go` + `loop_notice.go` 的移植）。
//!
//! 按协议读流式增量里的 reasoning / text（以及工具参数的空白空转 `BlankRun`），
//! 切成 unit（行/句）；最近 `LOOP_WINDOW` 个 unit 里不同内容 ≤ `LOOP_DISTINCT`
//! 即判循环；另有 exact cycle 与 run-on 循环分支。命中后向流尾追加该协议的
//! 错误帧（Go `holdWriter.cutLoop` → `streamError`）并结束流。
//!
//! httpd 在 `Reply::Stream` 写出前按 path 判协议包一层 [`GuardStream`]：
//! 无循环时字节严格原样透传（不重编码、不改变分块），命中时才写错误帧。

use std::io::{self, Read};

use serde_json::{json, Value};

use super::effort::Proto;

// Go loop_guard.go:44-59
const LOOP_WINDOW: usize = 256;
const LOOP_WINDOW_MASK: usize = LOOP_WINDOW - 1;
const LOOP_DISTINCT: usize = 24;
const UNIT_MOST: usize = 4096;
const UNIT_KEPT: usize = 256;
const PENDING_MOST: usize = 1 << 20;
const ARGS_BLANK_MOST: usize = 1 << 15;
const RUN_ON_UNITS: usize = 2;
const RUN_ON_DISTINCT: usize = 8;
const FNV_OFFSET64: u64 = 14695981039346656037;
const FNV_PRIME64: u64 = 1099511628211;

/// 命中信息（Go `loopTrip`，loop_guard.go:87）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct LoopTrip {
    pub(crate) reasoning: bool,
    pub(crate) units: Vec<String>,
    pub(crate) window: usize,
    pub(crate) run_on: bool,
    pub(crate) cycle: usize,
    pub(crate) blank: bool,
}

/// 守卫本体（Go `loopGuard`，loop_guard.go:34）。
pub(crate) struct LoopGuard {
    pending: Vec<u8>,
    think: UnitRun,
    text: UnitRun,
    args: BlankRun,
    /// 已经开口（文本/调用）；Go 只用于 reloop 判定，这里保留同字段。
    spoke: bool,
}

impl Default for LoopGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl LoopGuard {
    pub(crate) fn new() -> Self {
        LoopGuard {
            pending: Vec::new(),
            think: UnitRun::new(),
            text: UnitRun::new(),
            args: BlankRun::default(),
            spoke: false,
        }
    }

    /// Go `feed`（loop_guard.go:189）：喂下一块原始流字节，命中返回 trip。
    pub(crate) fn feed(&mut self, b: &[u8]) -> Option<LoopTrip> {
        let data: Vec<u8> = if self.pending.is_empty() {
            b.to_vec()
        } else {
            let mut v = std::mem::take(&mut self.pending);
            v.extend_from_slice(b);
            v
        };
        let mut off = 0usize;
        let mut trip = None;
        while let Some(end) = event_end(&data[off..]) {
            let ev = &data[off..off + end];
            let (think, text, args, raw_args) = event_says(ev);
            off += end;
            if !args.is_empty() && self.args.add(&args, !raw_args) {
                trip = Some(LoopTrip {
                    blank: true,
                    window: self.args.n,
                    ..Default::default()
                });
                break;
            }
            if !think.is_empty() {
                if let Some(mut t) = self.think.add(&think) {
                    t.reasoning = true;
                    trip = Some(t);
                    break;
                }
            }
            if !self.spoke && !text.is_empty() {
                self.spoke = true;
            }
            if !text.is_empty() {
                if let Some(t) = self.text.add(&text) {
                    trip = Some(t);
                    break;
                }
            }
        }
        let rest = &data[off..];
        if rest.len() > PENDING_MOST {
            self.pending.clear();
        } else {
            self.pending = rest.to_vec();
        }
        trip
    }

    #[cfg(test)]
    fn spoke(&self) -> bool {
        self.spoke
    }
}

// =====================================================================
// 空白参数空转（Go loop_guard.go:114-186）
// =====================================================================

#[derive(Default)]
struct BlankRun {
    n: usize,
    esc: bool,
    u: usize,
    hex: u32,
}

fn hex_digit(c: u8) -> i32 {
    match c {
        b'0'..=b'9' => (c - b'0') as i32,
        b'a'..=b'f' => (c - b'a') as i32 + 10,
        b'A'..=b'F' => (c - b'A') as i32 + 10,
        _ => -1,
    }
}

impl BlankRun {
    /// Go `blankRun.add`（loop_guard.go:129）：`js` 表示参数是 JSON 文本，
    /// 其空白来自 `\n`/`\t`/`\r`/`\u0020` 转义。
    fn add(&mut self, s: &str, js: bool) -> bool {
        for &c in s.as_bytes() {
            if self.u > 0 {
                let v = hex_digit(c);
                if v < 0 {
                    self.u = 0;
                    self.n = 0;
                    continue;
                }
                self.hex = (self.hex << 4) | (v as u32);
                self.u += 1;
                if self.u <= 4 {
                    continue;
                }
                self.u = 0;
                match self.hex {
                    0x20 | 0x09 | 0x0a | 0x0d => self.n += 1,
                    _ => self.n = 0,
                }
            } else if self.esc {
                self.esc = false;
                match c {
                    b'n' | b't' | b'r' => self.n += 1,
                    b'u' => {
                        self.u = 1;
                        self.hex = 0;
                        continue;
                    }
                    _ => self.n = 0,
                }
            } else if js && c == b'\\' {
                self.esc = true;
                continue;
            } else if matches!(c, b' ' | b'\t' | b'\n' | b'\r') {
                self.n += 1;
            } else {
                self.n = 0;
            }
            if self.n >= ARGS_BLANK_MOST {
                return true;
            }
        }
        false
    }
}

// =====================================================================
// SSE 事件解析（Go eventEnd / eventPartsBytes / eventSays）
// =====================================================================

/// Go `eventEnd`（fallback.go:5012）：第一整个事件的结束偏移。
fn event_end(b: &[u8]) -> Option<usize> {
    let mut i = 0usize;
    while i + 1 < b.len() {
        if b[i] == b'\n' {
            if b[i + 1] == b'\n' {
                return Some(i + 2);
            }
            if b[i + 1] == b'\r' && i + 2 < b.len() && b[i + 2] == b'\n' {
                return Some(i + 3);
            }
        }
        i += 1;
    }
    None
}

fn trim_ascii_space(mut s: &[u8]) -> &[u8] {
    while let Some((first, rest)) = s.split_first() {
        if first.is_ascii_whitespace() {
            s = rest;
        } else {
            break;
        }
    }
    while let Some((last, rest)) = s.split_last() {
        if last.is_ascii_whitespace() {
            s = rest;
        } else {
            break;
        }
    }
    s
}

/// Go `eventPartsBytes`（ttft.go:675）：data 行内容直接拼接（不加换行）。
fn event_data_bytes(ev: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut rest = ev;
    while !rest.is_empty() {
        let (mut line, next) = match rest.iter().position(|&b| b == b'\n') {
            Some(i) => (&rest[..i], &rest[i + 1..]),
            None => (rest, &rest[rest.len()..]),
        };
        rest = next;
        while line.last() == Some(&b'\r') {
            line = &line[..line.len() - 1];
        }
        if line.starts_with(b"data:") {
            let part = trim_ascii_space(&line[5..]);
            if !part.is_empty() {
                out.extend_from_slice(part);
            }
        }
    }
    out
}

fn s(opt: Option<&Value>) -> String {
    opt.and_then(|v| v.as_str()).unwrap_or("").to_string()
}

fn add_part(buf: &mut String, s: &str) {
    if !s.is_empty() {
        buf.push_str(s);
    }
}

/// Go `eventSays`（loop_guard.go:293）：一个事件说了什么（reasoning / text /
/// 工具参数 / 参数是否原样自定义输入）。
fn event_says(ev: &[u8]) -> (String, String, String, bool) {
    let has_delta = contains_bytes(ev, b"delta");
    let has_cand = contains_bytes(ev, b"candidates");
    if !has_delta && !has_cand {
        return (String::new(), String::new(), String::new(), false);
    }
    let data = event_data_bytes(ev);
    let raw = trim_ascii_space(&data);
    if raw.len() < 2 || raw[0] != b'{' {
        return (String::new(), String::new(), String::new(), false);
    }
    let Ok(v) = serde_json::from_slice::<Value>(raw) else {
        return (String::new(), String::new(), String::new(), false);
    };
    let typ = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match typ {
        "content_block_delta" => {
            let Some(d) = v.get("delta").and_then(|d| d.as_object()) else {
                return (String::new(), String::new(), String::new(), false);
            };
            let dt = d.get("type").and_then(|t| t.as_str()).unwrap_or("");
            return match dt {
                "text_delta" => (String::new(), s(d.get("text")), String::new(), false),
                "thinking_delta" => (s(d.get("thinking")), String::new(), String::new(), false),
                "input_json_delta" => {
                    (String::new(), String::new(), s(d.get("partial_json")), false)
                }
                _ => (String::new(), String::new(), String::new(), false),
            };
        }
        "response.output_text.delta" => {
            return (String::new(), s(v.get("delta")), String::new(), false);
        }
        "response.reasoning_text.delta" | "response.reasoning_summary_text.delta" => {
            return (s(v.get("delta")), String::new(), String::new(), false);
        }
        "response.function_call_arguments.delta" => {
            return (String::new(), String::new(), s(v.get("delta")), false);
        }
        "response.custom_tool_call_input.delta" => {
            return (String::new(), String::new(), s(v.get("delta")), true);
        }
        "" => {}
        _ => return (String::new(), String::new(), String::new(), false),
    }
    // Chat Completions / Gemini（type 为空或未给）
    let mut think = String::new();
    let mut text = String::new();
    let mut args = String::new();
    if let Some(choices) = v.get("choices").and_then(|c| c.as_array()) {
        for el in choices {
            let Some(delta) = el.get("delta").and_then(|d| d.as_object()) else {
                continue;
            };
            if let Some(calls) = delta.get("tool_calls").and_then(|c| c.as_array()) {
                for c in calls {
                    if let Some(f) = c.get("function") {
                        if let Some(a) = f.get("arguments").and_then(|x| x.as_str()) {
                            args.push_str(a);
                        }
                    }
                }
            }
            let rc = s(delta.get("reasoning_content"));
            let r = s(delta.get("reasoning"));
            let rt = s(delta.get("reasoning_text"));
            let th = if !rc.is_empty() {
                rc
            } else if !r.is_empty() {
                r
            } else {
                rt
            };
            add_part(&mut think, &th);
            add_part(&mut text, &s(delta.get("content")));
        }
    }
    if let Some(cands) = v.get("candidates").and_then(|c| c.as_array()) {
        for el in cands {
            let Some(parts) = el
                .pointer("/content/parts")
                .and_then(|p| p.as_array())
            else {
                continue;
            };
            for p in parts {
                let txt = p.get("text").and_then(|t| t.as_str()).unwrap_or("");
                let thought = p.get("thought").and_then(|t| t.as_bool()) == Some(true);
                if thought {
                    add_part(&mut think, txt);
                } else {
                    add_part(&mut text, txt);
                }
            }
        }
    }
    (think, text, args, false)
}

fn contains_bytes(hay: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    hay.windows(needle.len()).any(|w| w == needle)
}

// =====================================================================
// unit 切分与窗口（Go unitRun / unitCycle）
// =====================================================================

struct UnitCount {
    n: usize,
    text: String,
    at: usize,
}

struct UnitCycle {
    ring: [u64; LOOP_WINDOW],
    words: [bool; LOOP_WINDOW],
    n: usize,
}

impl UnitCycle {
    fn new() -> Self {
        UnitCycle {
            ring: [0u64; LOOP_WINDOW],
            words: [false; LOOP_WINDOW],
            n: 0,
        }
    }

    /// Go `unitCycle.addBytes`（loop_guard.go:727）。
    fn add_bytes(&mut self, raw: &[u8], word: bool) {
        let trimmed = trim_space_bytes(raw);
        if trimmed.is_empty() {
            return;
        }
        let slot = self.n & LOOP_WINDOW_MASK;
        self.ring[slot] = fnv64a_bytes(trimmed);
        self.words[slot] = word;
        self.n += 1;
    }

    /// Go `unitCycle.period`（loop_guard.go:737）。
    fn period(&self) -> Option<(usize, usize)> {
        if self.n < LOOP_WINDOW / 2 {
            return None;
        }
        let last = (self.n - 1) & LOOP_WINDOW_MASK;
        let head = self.ring[last];
        let max_p = (LOOP_WINDOW / 4).min(self.n / 4);
        for p in 1..=max_p {
            if self.ring[back(last, p)] != head {
                continue;
            }
            let window = (LOOP_WINDOW / 2).max(4 * p);
            let limit = window - p;
            let mut i = 1usize;
            while i < limit {
                if self.ring[back(last, i)] != self.ring[back(last, i + p)] {
                    break;
                }
                i += 1;
            }
            if i == limit {
                let mut words = 0usize;
                for j in 0..window {
                    if self.words[back(last, j)] {
                        words += 1;
                    }
                }
                if words >= window / 2 {
                    return Some((p, window));
                }
            }
        }
        None
    }
}

fn back(last: usize, off: usize) -> usize {
    (last + LOOP_WINDOW - (off % LOOP_WINDOW)) & LOOP_WINDOW_MASK
}

struct UnitRun {
    cur: String,
    stop: bool,
    lettered: bool,
    ring: [u64; LOOP_WINDOW],
    n: usize,
    counts: std::collections::HashMap<u64, UnitCount>,
    cycle: UnitCycle,
    run_on: usize,
}

impl UnitRun {
    fn new() -> Self {
        UnitRun {
            cur: String::new(),
            stop: false,
            lettered: false,
            ring: [0u64; LOOP_WINDOW],
            n: 0,
            counts: std::collections::HashMap::new(),
            cycle: UnitCycle::new(),
            run_on: 0,
        }
    }

    fn reset_cur_owned(&mut self, mut raw: String) {
        if raw.capacity() > UNIT_MOST * 2 {
            self.cur = String::new();
        } else {
            raw.clear();
            self.cur = raw;
        }
    }

    /// Go `unitRun.add`（loop_guard.go:506）。
    fn add(&mut self, s: &str) -> Option<LoopTrip> {
        let mut i = 0usize;
        let bytes = s.as_bytes();
        while i < bytes.len() {
            let b = bytes[i];
            if b < 0x80 {
                i += 1;
                if b == b'\n'
                    || (self.stop && matches!(b, b' ' | b'\t' | b'\r' | 0x0b | 0x0c))
                {
                    if let Some(t) = self.end_unit() {
                        return Some(t);
                    }
                    continue;
                }
                self.cur.push(b as char);
                match b {
                    b'.' | b'!' | b'?' => {
                        self.stop = self.lettered;
                    }
                    _ => {
                        self.stop = false;
                        if !self.lettered && b.is_ascii_alphabetic() {
                            self.lettered = true;
                        }
                    }
                }
            } else {
                let c = s[i..].chars().next().unwrap();
                i += c.len_utf8();
                if self.stop && c.is_whitespace() {
                    if let Some(t) = self.end_unit() {
                        return Some(t);
                    }
                    continue;
                }
                self.cur.push(c);
                match c {
                    '。' | '！' | '？' => {
                        if let Some(t) = self.end_unit() {
                            return Some(t);
                        }
                        continue;
                    }
                    _ => {
                        self.stop = false;
                        self.lettered = self.lettered || c.is_alphabetic();
                    }
                }
            }
            if self.cur.len() >= UNIT_MOST {
                if let Some(words) = run_on_words(&self.cur) {
                    self.run_on += 1;
                    if self.run_on >= RUN_ON_UNITS {
                        return Some(LoopTrip {
                            reasoning: false,
                            units: words,
                            window: self.run_on * UNIT_MOST,
                            run_on: true,
                            cycle: 0,
                            blank: false,
                        });
                    }
                } else {
                    self.run_on = 0;
                }
                if let Some(t) = self.end_unit() {
                    return Some(t);
                }
            }
        }
        None
    }

    /// Go `unitRun.end`（loop_guard.go:575）。
    fn end_unit(&mut self) -> Option<LoopTrip> {
        let raw = std::mem::take(&mut self.cur);
        if raw.len() < UNIT_MOST {
            if raw.len() < UNIT_MOST / 8 {
                self.run_on = 0;
            } else if run_on_words(&raw).is_none() {
                self.run_on = 0;
            }
        }
        self.stop = false;
        self.lettered = false;
        let sum = unit_key_hash_bytes(&raw);
        self.cycle.add_bytes(raw.as_bytes(), sum.is_some());
        let Some(sum) = sum else {
            self.reset_cur_owned(raw);
            return None;
        };
        let slot = self.n & LOOP_WINDOW_MASK;
        if self.n >= LOOP_WINDOW {
            let old = self.ring[slot];
            if let Some(c) = self.counts.get_mut(&old) {
                c.n -= 1;
                if c.n == 0 {
                    self.counts.remove(&old);
                }
            }
        }
        self.ring[slot] = sum;
        if !self.counts.contains_key(&sum) {
            let trimmed = raw.trim();
            let text = if trimmed.chars().count() > 40 {
                let head: String = trimmed.chars().take(40).collect();
                format!("{head}…")
            } else {
                trimmed.to_string()
            };
            let at = self.n;
            self.counts.insert(
                sum,
                UnitCount {
                    n: 0,
                    text,
                    at,
                },
            );
        }
        self.reset_cur_owned(raw);
        if let Some(c) = self.counts.get_mut(&sum) {
            c.n += 1;
        }
        self.n += 1;
        if self.counts.len() > LOOP_DISTINCT {
            if let Some((period, window)) = self.cycle.period() {
                return Some(LoopTrip {
                    reasoning: false,
                    units: Vec::new(),
                    window,
                    run_on: false,
                    cycle: period,
                    blank: false,
                });
            }
            return None;
        }
        if self.n < LOOP_WINDOW {
            return None;
        }
        let mut all: Vec<&UnitCount> = self.counts.values().collect();
        all.sort_by(|a, b| b.n.cmp(&a.n).then(a.at.cmp(&b.at)));
        let units = all.iter().map(|c| c.text.clone()).collect();
        Some(LoopTrip {
            reasoning: false,
            units,
            window: LOOP_WINDOW,
            run_on: false,
            cycle: 0,
            blank: false,
        })
    }
}

// =====================================================================
// 哈希 / unit 键 / runOnWords（Go loop_guard.go:665-1055）
// =====================================================================

fn fnv64a_bytes(b: &[u8]) -> u64 {
    let mut h = FNV_OFFSET64;
    for &c in b {
        h ^= c as u64;
        h = h.wrapping_mul(FNV_PRIME64);
    }
    h
}

fn trim_space_bytes(b: &[u8]) -> &[u8] {
    let s = match std::str::from_utf8(b) {
        Ok(s) => s,
        Err(_) => return b,
    };
    let trimmed = s.trim();
    let start = s.len() - s.trim_start().len();
    &b[start..start + trimmed.len()]
}

fn is_ascii_unit_trim(c: u8) -> bool {
    matches!(
        c,
        b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c | b'.' | b'!' | b'?' | b',' | b';' | b':'
    )
}

fn is_unit_tail_char(c: char) -> bool {
    matches!(
        c,
        '.' | '!' | '?' | '。' | '！' | '？' | ',' | '，' | ';' | '；' | ':' | '：' | '…'
    ) || c.is_whitespace()
}

/// Go `unitKeyHashBytes`（loop_guard.go:944）。
fn unit_key_hash_bytes(raw: &str) -> Option<u64> {
    let s0 = raw.trim();
    let bytes = s0.as_bytes();
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1] < 0x80 && is_ascii_unit_trim(bytes[end - 1]) {
        end -= 1;
    }
    let mut s = &s0[..end];
    if s.as_bytes().last().is_some_and(|b| *b >= 0x80) {
        s = s.trim_end_matches(is_unit_tail_char);
    }
    if s.is_ascii() {
        let (mut letters, mut digits, mut found_word) = (false, false, false);
        for &c in s.as_bytes() {
            if c.is_ascii_alphabetic() {
                letters = true;
            } else if c.is_ascii_digit() {
                digits = true;
            } else if c != b'_' {
                if letters && !digits {
                    found_word = true;
                }
                letters = false;
                digits = false;
            }
        }
        if !found_word && !(letters && !digits) {
            return None;
        }
        let limit = s.len().min(UNIT_KEPT);
        let mut h = FNV_OFFSET64;
        for &raw_c in &s.as_bytes()[..limit] {
            let c = if raw_c.is_ascii_uppercase() {
                raw_c + (b'a' - b'A')
            } else {
                raw_c
            };
            h ^= c as u64;
            h = h.wrapping_mul(FNV_PRIME64);
        }
        return Some(h);
    }
    let lower = unit_key_lower(s)?;
    Some(fnv64a_bytes(&lower))
}

/// Go `unitKey`（loop_guard.go:999）：返回小写、截到 `UNIT_KEPT` 字节的键，
/// 无词返回 None。
fn unit_key_lower(raw: &str) -> Option<Vec<u8>> {
    let s = raw.trim();
    let s = s.trim_end_matches(is_unit_tail_char);
    if !has_word(s) {
        return None;
    }
    let lower = simple_lower(s);
    let bytes = lower.as_bytes();
    let limit = bytes.len().min(UNIT_KEPT);
    Some(bytes[..limit].to_vec())
}

/// Go `hasWord`（loop_guard.go:1016）：有一段没有数字的字母（`_` 不打断）。
fn has_word(s: &str) -> bool {
    let (mut letters, mut digits) = (false, false);
    for c in s.chars() {
        if c.is_ascii_alphabetic() {
            letters = true;
            continue;
        }
        if c.is_ascii_digit() {
            digits = true;
            continue;
        }
        if c == '_' {
            continue;
        }
        if c.is_alphabetic() {
            letters = true;
            continue;
        }
        if c.is_numeric() {
            digits = true;
            continue;
        }
        if letters && !digits {
            return true;
        }
        letters = false;
        digits = false;
    }
    letters && !digits
}

/// Go `strings.ToLower` / `unicode.ToLower` 的简单逐字符小写（不做全量特殊
/// 大小写展开，İ -> i 而不是 i + combining dot）。
fn simple_lower(s: &str) -> String {
    s.chars()
        .map(|c| c.to_lowercase().next().unwrap_or(c))
        .collect()
}

fn is_word_rune(c: char) -> bool {
    c.is_alphabetic() || c.is_numeric() || c == '_'
}

fn is_rune_start(b: u8) -> bool {
    b & 0xC0 != 0x80
}

/// Go `minBytePeriod`（loop_guard.go:773）：KMP 前缀函数求最小字节周期。
fn min_byte_period(s: &[u8]) -> usize {
    let n = s.len();
    if n <= 1 {
        return n;
    }
    let mut pi = vec![0usize; n];
    let mut j = 0usize;
    for i in 1..n {
        let b = s[i];
        while j > 0 && b != s[j] {
            j = pi[j - 1];
        }
        if b == s[j] {
            j += 1;
        }
        pi[i] = j;
    }
    n - j
}

/// Go `runOnWords`（loop_guard.go:818）。
fn run_on_words(s: &str) -> Option<Vec<String>> {
    if !has_word(s) {
        return None;
    }
    if s.len() >= 4 {
        let p = min_byte_period(s.as_bytes());
        if p > 0 && 4 * p <= s.len() {
            let bytes = s.as_bytes();
            let mut start = 0usize;
            while start < p && !is_rune_start(bytes[start]) {
                start += 1;
            }
            let mut pe = (start + p).min(s.len());
            while pe < s.len() && !is_rune_start(bytes[pe]) {
                pe += 1;
            }
            if p > 64 {
                let round = s[start..pe].trim();
                let runes: Vec<char> = round.chars().collect();
                if runes.len() > 40 {
                    let head: String = runes[..40].iter().collect();
                    return Some(vec![format!("{head}…")]);
                }
                return Some(vec![round.to_string()]);
            }
            let mut end = (start + 3 * p).min(s.len());
            while end < s.len() && !is_rune_start(bytes[end]) {
                end += 1;
            }
            return Some(vec![s[start..end].trim().to_string()]);
        }
    }
    let mut seen: Vec<(String, usize)> = Vec::with_capacity(RUN_ON_DISTINCT);
    let mut words = 0usize;
    let mut i = 0usize;
    while i < s.len() {
        let c = s[i..].chars().next().unwrap();
        let size = c.len_utf8();
        if !is_word_rune(c) {
            i += size;
            continue;
        }
        let mut j = i + size;
        while j < s.len() {
            let c2 = s[j..].chars().next().unwrap();
            if !is_word_rune(c2) {
                break;
            }
            j += c2.len_utf8();
        }
        let w = &s[i..j];
        i = j;
        words += 1;
        let lower = simple_lower(w);
        let mut k = 0usize;
        while k < seen.len() && seen[k].0 != lower {
            k += 1;
        }
        if k == seen.len() {
            if seen.len() == RUN_ON_DISTINCT {
                return None;
            }
            seen.push((lower, 0));
        }
        seen[k].1 += 1;
    }
    if words * 32 < s.len() {
        return None;
    }
    for k in 1..seen.len() {
        let mut j = k;
        while j > 0 && seen[j].1 > seen[j - 1].1 {
            seen.swap(j, j - 1);
            j -= 1;
        }
    }
    Some(seen.into_iter().map(|(w, _)| w).collect())
}

// =====================================================================
// 命中文案（Go loop_notice.go）
// =====================================================================

fn go_quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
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

struct LoopNotice {
    prefix: &'static str,
    reasoning: &'static str,
    text: &'static str,
    lines: &'static str,
    run_on: &'static str,
    cycle: &'static str,
    next: &'static str,
    colon: &'static str,
    semi: &'static str,
    blank: &'static str,
}

const NOTICE_EN: LoopNotice = LoopNotice {
    prefix: "This reply was stopped",
    reasoning: "reasoning",
    text: "text",
    lines: "the model's {} was stuck in a loop, its last {} lines and sentences all among the same {} ({})",
    run_on: "the model's {} was stuck in a loop, its last {} characters the same over and over without a break ({})",
    cycle: "the model's {} was stuck in a loop, its last {} lines and sentences repeating the same block of {}, at least four times",
    next: "Ask again, or set Settings › Models › Replies › Stop looping replies off",
    colon: ": ",
    semi: ". ",
    blank: "the model's tool call was stuck writing blank space, its last {} characters spaces, tabs and newlines and nothing else",
};
const NOTICE_ZH: LoopNotice = LoopNotice {
    prefix: "这条回复已停止",
    reasoning: "推理",
    text: "正文",
    lines: "模型的{}陷入了循环，最近 {} 行和句子都在重复同样的 {} 种内容（{}）",
    run_on: "模型的{}陷入了循环，最近 {} 个字符一直不间断地重复相同内容（{}）",
    cycle: "模型的{}陷入了循环，最近 {} 行和句子在重复同一段 {} 行的内容，至少四遍",
    next: "请重新提问，或在 设置 › 模型 › 回复 › 停止循环的回复 中关闭这项检查",
    colon: "：",
    semi: "；",
    blank: "模型的工具调用陷入了循环，最近 {} 个字符全是空格、制表符和换行，没有别的内容",
};
const NOTICE_ZHTW: LoopNotice = LoopNotice {
    prefix: "這則回覆已停止",
    reasoning: "推理",
    text: "正文",
    lines: "模型的{}陷入了循環，最近 {} 行和句子都在重複同樣的 {} 種內容（{}）",
    run_on: "模型的{}陷入了循環，最近 {} 個字元一直不間斷地重複相同內容（{}）",
    cycle: "模型的{}陷入了循環，最近 {} 行和句子在重複同一段 {} 行的內容，至少四遍",
    next: "請重新提問，或在 設定 › 模型 › 回覆 › 停止循環的回覆 中關閉這項檢查",
    colon: "：",
    semi: "；",
    blank: "模型的工具呼叫陷入了循環，最近 {} 個字元全是空格、定位字元和換行，沒有別的內容",
};
const NOTICE_JA: LoopNotice = LoopNotice {
    prefix: "この応答を停止しました",
    reasoning: "推論",
    text: "本文",
    lines: "モデルの{}がループし、直近の {} 行と文が同じ {} 種類の内容を繰り返しています（{}）",
    run_on: "モデルの{}がループし、直近の {} 文字が途切れず同じ内容を繰り返しています（{}）",
    cycle: "モデルの{}がループし、直近の {} 行と文が同じ {} 行のまとまりを少なくとも4回繰り返しています",
    next: "もう一度依頼するか、設定 › モデル › 応答 › ループする応答を止める をオフにしてください",
    colon: "：",
    semi: "。",
    blank: "モデルのツール呼び出しがループし、直近の {} 文字が空白、タブ、改行だけになっています",
};
const NOTICE_KO: LoopNotice = LoopNotice {
    prefix: "이 응답을 중단했습니다",
    reasoning: "추론",
    text: "본문",
    lines: "모델의 {}이 반복에 빠져 최근 {}개 줄과 문장이 같은 {}가지 내용만 반복했습니다({})",
    run_on: "모델의 {}이 반복에 빠져 최근 {}개 문자가 끊임없이 같은 내용만 반복했습니다({})",
    cycle: "모델의 {}이 반복에 빠져 최근 {}개 줄과 문장이 같은 {}줄 묶음을 네 번 이상 반복했습니다",
    next: "다시 요청하거나 Settings › Models › Replies › Stop looping replies 를 꺼 주세요",
    colon: ": ",
    semi: ". ",
    blank: "모델의 도구 호출이 반복에 빠져 최근 {}개 문자가 공백, 탭, 줄바꿈뿐이었습니다",
};
const NOTICE_DE: LoopNotice = LoopNotice {
    prefix: "Diese Antwort wurde angehalten",
    reasoning: "Denkvorgang",
    text: "Text",
    lines: "das Modell war im {} in einer Schleife, die letzten {} Zeilen und Sätze wiederholten dieselben {} Inhalte ({})",
    run_on: "das Modell war im {} in einer Schleife, die letzten {} Zeichen wiederholten sich ohne Unterbrechung ({})",
    cycle: "das Modell war im {} in einer Schleife, die letzten {} Zeilen und Sätze wiederholten mindestens viermal denselben Block aus {}",
    next: "Frag erneut oder schalte Einstellungen › Modelle › Antworten › Schleifende Antworten beenden aus",
    colon: ": ",
    semi: ". ",
    blank: "das Modell schrieb in einem Tool-Aufruf nur noch Leerraum, die letzten {} Zeichen nichts als Leerzeichen, Tabs und Zeilenumbrüche",
};

fn loop_notice(lang: &str) -> &'static LoopNotice {
    match lang {
        "zh" => &NOTICE_ZH,
        "zh-TW" => &NOTICE_ZHTW,
        "ja" => &NOTICE_JA,
        "ko" => &NOTICE_KO,
        "de" => &NOTICE_DE,
        _ => &NOTICE_EN,
    }
}

impl LoopTrip {
    /// Go `loopTrip.message`（loop_notice.go:82）。
    pub(crate) fn message(&self, lang: &str) -> String {
        let n = loop_notice(lang);
        let what = if self.reasoning { n.reasoning } else { n.text };
        let mut quoted: Vec<String> = Vec::new();
        for (i, u) in self.units.iter().enumerate() {
            if i == 6 {
                quoted.push("…".to_string());
                break;
            }
            quoted.push(go_quote(u));
        }
        let quoted = quoted.join(" ");
        let window = self.window.to_string();
        let distinct = self.units.len().to_string();
        let why = if self.blank {
            fill(n.blank, &[&window])
        } else if self.cycle > 0 {
            let c = self.cycle.to_string();
            fill(n.cycle, &[what, &window, &c])
        } else if self.run_on {
            fill(n.run_on, &[what, &window, &quoted])
        } else {
            fill(n.lines, &[what, &window, &distinct, &quoted])
        };
        format!("{}{}{}{}{}", n.prefix, n.colon, why, n.semi, n.next)
    }
}

// =====================================================================
// 流包装（httpd Reply::Stream 单点挂载）
// =====================================================================

/// path（去 query）→ 入站协议；只认三条对话端点。
pub(crate) fn stream_proto(path: &str) -> Option<Proto> {
    let p = path.split('?').next().unwrap_or(path);
    match p {
        "/v1/chat/completions" | "/chat/completions" => Some(Proto::Chat),
        "/v1/responses" | "/responses" => Some(Proto::Responses),
        "/v1/messages" | "/messages" => Some(Proto::Anthropic),
        _ => None,
    }
}

/// 只做「透传 + 旁路检测」的 reader：无循环时字节严格原样返回；命中后在
/// 命中块之后追加 `stream_error_frames`（Go cutLoop）并 EOF。
pub(crate) struct GuardStream<R: Read> {
    inner: R,
    guard: LoopGuard,
    proto: Proto,
    lang: String,
    tail: Vec<u8>,
    tail_pos: usize,
    finished: bool,
}

impl<R: Read> GuardStream<R> {
    pub(crate) fn new(inner: R, proto: Proto, lang: impl Into<String>) -> Self {
        GuardStream {
            inner,
            guard: LoopGuard::new(),
            proto,
            lang: lang.into(),
            tail: Vec::new(),
            tail_pos: 0,
            finished: false,
        }
    }
}

impl<R: Read> Read for GuardStream<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.tail_pos < self.tail.len() {
            let n = (self.tail.len() - self.tail_pos).min(buf.len());
            buf[..n].copy_from_slice(&self.tail[self.tail_pos..self.tail_pos + n]);
            self.tail_pos += n;
            if self.tail_pos == self.tail.len() {
                self.tail.clear();
                self.tail_pos = 0;
                if self.finished {
                    return Ok(n);
                }
            }
            return Ok(n);
        }
        if self.finished {
            return Ok(0);
        }
        let n = self.inner.read(buf)?;
        if n == 0 {
            self.finished = true;
            return Ok(0);
        }
        if let Some(trip) = self.guard.feed(&buf[..n]) {
            let msg = says_passing(502, &trip.message(&self.lang));
            let mut frame = Vec::new();
            if buf[..n].last() == Some(&b'\n') {
                frame.push(b'\n');
            } else {
                frame.extend_from_slice(b"\n\n");
            }
            frame.extend_from_slice(&stream_error_frames(self.proto, 502, &msg));
            self.tail = frame;
            self.tail_pos = 0;
            self.finished = true;
            return Ok(n);
        }
        Ok(n)
    }
}

/// 包装任意 `Box<dyn Read + Send>`。
pub(crate) fn wrap_reader(
    reader: Box<dyn Read + Send>,
    proto: Proto,
    lang: impl Into<String>,
) -> Box<dyn Read + Send> {
    Box::new(GuardStream::new(reader, proto, lang))
}

// ---- stream error frames（Go streamError + chat/anthropic/responses encoder）----

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}{:08x}", nanos, n)
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn push_sse(out: &mut Vec<u8>, name: Option<&str>, data: &Value) {
    if let Some(name) = name {
        out.extend_from_slice(b"event: ");
        out.extend_from_slice(name.as_bytes());
        out.push(b'\n');
    }
    out.extend_from_slice(b"data: ");
    out.extend_from_slice(&serde_json::to_vec(data).unwrap_or_default());
    out.extend_from_slice(b"\n\n");
}

/// Go `errorTypeFor`（gateway.go:15048 附近）。
fn error_type_for(status: u16) -> &'static str {
    match status {
        400 => "invalid_request_error",
        401 => "authentication_error",
        403 => "permission_error",
        404 => "not_found_error",
        413 => "request_too_large",
        429 => "rate_limit_error",
        529 => "overloaded_error",
        _ => "api_error",
    }
}

fn passing_said(msg: &str) -> bool {
    let lower = msg.to_lowercase();
    for w in [
        "timed out",
        "timedout",
        "rate limit",
        "rate_limit",
        "too many requests",
        "overloaded",
        "service unavailable",
        "service_unavailable",
        "server error",
        "internal error",
        "connection error",
        "connection refused",
        "connection reset",
        "retry your request",
        "try your request again",
    ] {
        if lower.contains(w) {
            return true;
        }
    }
    for tok in lower.split(|c: char| !c.is_ascii_alphanumeric()) {
        if matches!(tok, "429" | "500" | "502" | "503" | "504") {
            return true;
        }
    }
    false
}

/// Go `saysPassing`（gateway.go:14913）：在已开始的流里，5xx 让 agent 可重试。
fn says_passing(status: u16, msg: &str) -> String {
    if (status != 408 && status != 429 && status < 500) || passing_said(msg) {
        msg.to_string()
    } else {
        format!("{msg} ({status}: you can retry your request)")
    }
}

/// Go `streamError`（gateway.go:14804）+ 各协议 encoder 的 KError 帧。
/// 状态恒为 502、model 为空（照 cutLoop：`streamError(w, proto, "", 502, msg)`）。
fn stream_error_frames(proto: Proto, status: u16, msg: &str) -> Vec<u8> {
    let mut out = Vec::new();
    match proto {
        Proto::Chat => {
            let id = format!("chatcmpl-{}", new_id());
            let start = json!({
                "id": id,
                "object": "chat.completion.chunk",
                "created": unix_secs(),
                "model": "",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": null}],
                "usage": null
            });
            push_sse(&mut out, None, &start);
            let mut failed = serde_json::Map::new();
            failed.insert("message".into(), Value::String(msg.to_string()));
            failed.insert(
                "type".into(),
                Value::String(error_type_for(status).to_string()),
            );
            push_sse(&mut out, None, &json!({"error": Value::Object(failed)}));
        }
        Proto::Anthropic => {
            let id = format!("msg_{}", new_id());
            let message = json!({
                "id": id,
                "type": "message",
                "role": "assistant",
                "model": "",
                "content": [],
                "stop_reason": null,
                "stop_sequence": null,
                "usage": {
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_read_input_tokens": 0,
                    "cache_creation_input_tokens": 0
                }
            });
            push_sse(
                &mut out,
                Some("message_start"),
                &json!({"type": "message_start", "message": message}),
            );
            let mut failed = serde_json::Map::new();
            failed.insert("message".into(), Value::String(msg.to_string()));
            failed.insert(
                "type".into(),
                Value::String(error_type_for(status).to_string()),
            );
            push_sse(
                &mut out,
                Some("error"),
                &json!({"type": "error", "error": Value::Object(failed)}),
            );
        }
        Proto::Responses => {
            let id = format!("resp_{}", new_id());
            let created = unix_secs();
            let base = |status: &str, error: Option<Value>| -> Value {
                let mut o = json!({
                    "id": id,
                    "object": "response",
                    "created_at": created,
                    "status": status,
                    "model": "",
                    "output": [],
                    "parallel_tool_calls": true,
                    "tool_choice": "auto",
                    "tools": []
                });
                if let Some(e) = error {
                    o["error"] = e;
                }
                o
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
                json!({"response": base("in_progress", None)}),
            );
            send(
                &mut out,
                "response.in_progress",
                json!({"response": base("in_progress", None)}),
            );
            let error = json!({
                "code": "server_error",
                "message": msg
            });
            send(
                &mut out,
                "response.failed",
                json!({"response": base("failed", Some(error))}),
            );
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::httpd::Reply;
    use serde_json::json;

    fn chat_event(field: &str, text: &str) -> String {
        let mut delta = serde_json::Map::new();
        delta.insert(field.to_string(), Value::String(text.to_string()));
        let v = json!({
            "id": "c1",
            "object": "chat.completion.chunk",
            "model": "deepseek-v4-max",
            "choices": [{"index": 0, "delta": Value::Object(delta)}]
        });
        format!("data: {}\n\n", serde_json::to_string(&v).unwrap())
    }

    fn deepseek_loop() -> &'static [&'static str] {
        &[
            "Now.", "Writing.", "Go.", "Let me write.", "OK.", "Here.", "Produce.",
            "Now.", "Writing.", "Final.", "Go.", "Let me write.", "OK.", "Producing.",
            "Now.", "Writing.", "Go.", "Let me write.", "OK.", "Here.", "Produce.",
            "Now.", "Writing.", "Final.", "Go.", "Let me write.", "OK.", "Producing.",
        ]
    }

    const REASONING_BEFORE: &str = "The user wants the config loader to accept both YAML and TOML. Let me look at how parse() picks the format today: it switches on the extension, and an unknown one falls through to JSON.\nSo I need a case for \".toml\" and a decoder for it. The repo already depends on BurntSushi/toml for the plugin manifests, so no new dependency.\nEdge cases: an uppercase extension (\".TOML\"), a file with no extension, and a TOML file that fails to parse should report the line number.\nI'll write the change now.\n";

    fn loop_text(n: usize) -> String {
        let lines = deepseek_loop();
        let mut b = String::new();
        for i in 0..n {
            b.push_str(lines[i % lines.len()]);
            b.push_str("\n\n");
        }
        b
    }

    /// Go `pieces`（loop_guard_test.go:46）：随机 1..7 字符的块，不切坏 UTF-8。
    fn pieces(s: &str, seed: u64) -> Vec<String> {
        let mut rng = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let mut out = Vec::new();
        let mut rest = s;
        while !rest.is_empty() {
            rng = rng
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let mut n = 1 + (rng >> 33) as usize % 7;
            n = n.min(rest.len());
            while n < rest.len() && !is_rune_start(rest.as_bytes()[n]) {
                n += 1;
            }
            out.push(rest[..n].to_string());
            rest = &rest[n..];
        }
        out
    }

    fn feed_all(g: &mut LoopGuard, field: &str, text: &str, seed: u64) -> Option<LoopTrip> {
        for c in pieces(text, seed) {
            if let Some(t) = g.feed(chat_event(field, &c).as_bytes()) {
                return Some(t);
            }
        }
        None
    }

    #[test]
    fn loop_guard_finds_reporters_loop() {
        let mut g = LoopGuard::new();
        assert!(feed_all(&mut g, "reasoning_content", REASONING_BEFORE, 7).is_none());

        let mut g = LoopGuard::new();
        let lines = deepseek_loop();
        let mut found = None;
        let mut found_at = 0usize;
        for i in 0..2000 {
            let ev = chat_event("reasoning_content", &format!("{}\n\n", lines[i % lines.len()]));
            if let Some(t) = g.feed(ev.as_bytes()) {
                found = Some(t);
                found_at = i;
                break;
            }
        }
        let trip = found.expect("no loop found in 2000 reporter lines");
        assert!(found_at <= LOOP_WINDOW + 4, "found only after {found_at}");
        assert!(trip.reasoning);
        assert!(trip.units.len() <= LOOP_DISTINCT);
        assert!(
            trip.units.first().map(String::as_str) == Some("Now.")
                || trip.units.first().map(String::as_str) == Some("Writing.")
        );
        let msg = trip.message("en");
        for w in [
            "\"Now.\"",
            "\"Writing.\"",
            "reasoning",
            "loop",
            "Stop looping replies",
        ] {
            assert!(msg.contains(w), "message {msg:?} missing {w}");
        }

        // 文本形态：随机切块、压成一行、中文
        let texts = [
            ("pieces", loop_text(600)),
            ("one line", loop_text(600).replace("\n\n", " ")),
            (
                "chinese",
                "好。现在写。开始。让我写。好的。这里。输出。现在写。最终。开始。".repeat(60),
            ),
        ];
        for (name, text) in texts {
            let mut g = LoopGuard::new();
            let trip = feed_all(&mut g, "content", &text, 7).expect("text loop not found");
            assert!(!trip.reasoning, "{name}: reported as reasoning");
        }
    }

    #[test]
    fn loop_guard_finds_run_on_loop() {
        for (name, lp) in [
            ("spaced", "mcp "),
            ("commas", "mcp, MCP, "),
            ("no space", "mcp"),
            ("a few words", "call the mcp tool then call the mcp "),
            ("chinese", "重复说mcp"),
        ] {
            for field in ["reasoning_content", "content"] {
                let mut g = LoopGuard::new();
                let before = "Let me look at the MCP servers configured for this project and pick the one that lists files";
                let reps = 20000 / lp.len();
                let text = format!("{before} {}", lp.repeat(reps));
                let trip = feed_all(&mut g, field, &text, 7)
                    .unwrap_or_else(|| panic!("{name} as {field}: no loop"));
                assert!(trip.run_on, "{name} as {field}: {trip:?}");
                assert_eq!(trip.reasoning, field == "reasoning_content");
                let msg = trip.message("en");
                assert!(msg.contains("mcp"), "{name}: {msg}");
                assert!(msg.contains("without a break"), "{name}: {msg}");
                assert!(msg.contains("Stop looping replies"), "{name}: {msg}");
                assert!(trip.window <= 3 * UNIT_MOST, "{name}: window {}", trip.window);
            }
        }
        // 长行里依然能找到
        let mut g = LoopGuard::new();
        let text = format!("{}\n", "mcp ".repeat(1500)).repeat(4);
        assert!(feed_all(&mut g, "content", &text, 7).is_some());
    }

    #[test]
    fn loop_guard_finds_long_run_on_loop() {
        let long_round = "the next step reads the settings, writes the cache and asks the server for its list, ".repeat(11);
        for (name, lp) in [
            ("english", "and then I will check the config file again before I edit the loader so that "),
            ("chinese", "我需要再仔细检查一下这个配置文件的内容，然后再修改它，"),
            ("long", long_round.as_str()),
        ] {
            assert!(lp.len() > 64);
            for field in ["reasoning_content", "content"] {
                let mut g = LoopGuard::new();
                let text = format!(
                    "{} {}",
                    REASONING_BEFORE,
                    lp.repeat(200000 / lp.len())
                );
                let trip = feed_all(&mut g, field, &text, 7)
                    .unwrap_or_else(|| panic!("{name} as {field}: no loop"));
                assert!(trip.run_on, "{name} as {field}: {trip:?}");
                assert_eq!(trip.reasoning, field == "reasoning_content");
                assert!(trip.window <= 3 * UNIT_MOST, "{name}: window {}", trip.window);
                let msg = trip.message("en");
                assert!(msg.contains("without a break"), "{name}: {msg}");
                assert!(msg.len() <= 600, "{name}: message too long {}", msg.len());
            }
        }
    }

    #[test]
    fn loop_guard_reads_every_protocol() {
        let event_for = |name: &str, s: &str| -> String {
            let quoted = serde_json::to_string(s).unwrap();
            match name {
                "anthropic thinking" => format!(
                    "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"thinking_delta\",\"thinking\":{quoted}}}}}\n\n"
                ),
                "anthropic text" => format!(
                    "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":1,\"delta\":{{\"type\":\"text_delta\",\"text\":{quoted}}}}}\n\n"
                ),
                "responses reasoning" => format!(
                    "event: response.reasoning_summary_text.delta\ndata: {{\"type\":\"response.reasoning_summary_text.delta\",\"item_id\":\"rs_1\",\"output_index\":0,\"summary_index\":0,\"delta\":{quoted}}}\n\n"
                ),
                "responses reasoning text" => format!(
                    "data: {{\"type\":\"response.reasoning_text.delta\",\"item_id\":\"rs_1\",\"output_index\":0,\"content_index\":0,\"delta\":{quoted}}}\r\n\r\n"
                ),
                "responses text" => format!(
                    "event: response.output_text.delta\ndata: {{\"type\":\"response.output_text.delta\",\"item_id\":\"msg_1\",\"output_index\":1,\"content_index\":0,\"delta\":{quoted}}}\n\n"
                ),
                "chat reasoning" => chat_event("reasoning", s),
                "chat reasoning_content" => chat_event("reasoning_content", s),
                "chat content" => chat_event("content", s),
                "gemini thought" => format!(
                    "data: {{\"candidates\":[{{\"content\":{{\"role\":\"model\",\"parts\":[{{\"text\":{quoted},\"thought\":true}}]}}}}]}}\r\n\r\n"
                ),
                "gemini text" => format!(
                    "data: {{\"candidates\":[{{\"content\":{{\"role\":\"model\",\"parts\":[{{\"text\":{quoted}}}]}}}}]}}\n\n"
                ),
                _ => unreachable!(),
            }
        };
        for name in [
            "anthropic thinking",
            "anthropic text",
            "responses reasoning",
            "responses reasoning text",
            "responses text",
            "chat reasoning",
            "chat reasoning_content",
            "chat content",
            "gemini thought",
            "gemini text",
        ] {
            let mut g = LoopGuard::new();
            let mut found = false;
            for c in pieces(&loop_text(400), 3) {
                let ev = event_for(name, &c);
                if let Some(trip) = g.feed(ev.as_bytes()) {
                    found = true;
                    let want_reasoning = name.contains("thinking")
                        || name.contains("reasoning")
                        || name.contains("thought");
                    assert_eq!(trip.reasoning, want_reasoning, "{name}");
                    break;
                }
            }
            assert!(found, "{name}: loop not found");
        }
        // 工具调用参数里的文本不按正文/推理读（写重复行的文件不算循环）
        let mut g = LoopGuard::new();
        for c in pieces(&loop_text(800), 5) {
            let q = serde_json::to_string(&c).unwrap();
            for ev in [
                format!("data: {{\"type\":\"content_block_delta\",\"index\":2,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":{q}}}}}\n\n"),
                format!("data: {{\"type\":\"response.function_call_arguments.delta\",\"delta\":{q}}}\n\n"),
                format!("data: {{\"choices\":[{{\"index\":0,\"delta\":{{\"tool_calls\":[{{\"index\":0,\"function\":{{\"arguments\":{q}}}}}]}}}}]}}\n\n"),
            ] {
                assert!(g.feed(ev.as_bytes()).is_none(), "call arguments read as loop");
            }
        }
    }

    #[test]
    fn loop_guard_leaves_ordinary_replies_alone() {
        let mut texts: Vec<(String, String)> = Vec::new();
        // 源码 / 表格 / 列表 / 日志 / CSV / hex / 规则 / base64 / JSON 记录
        let mut code = String::new();
        for i in 0..600 {
            code.push_str(&format!(
                "fn parse_{i}(input: &str) -> usize {{ let n = input.len() + {i}; if n > {} {{ return n; }} // cell {i}\n",
                i * 3
            ));
        }
        let mut table = String::from("| id | name | value | status |\n| --- | --- | --- | --- |\n");
        for i in 0..600 {
            table.push_str(&format!("| {i} | item_{i} | {} | ok |\n", i * 7 % 97));
        }
        let mut list = String::new();
        let mut log = String::new();
        let mut csv = String::new();
        let mut hex = String::new();
        let mut rules = String::new();
        for i in 0..2000 {
            list.push_str(&format!("{}. Check the item and mark it done.\n", i + 1));
            log.push_str(&format!(
                "2026-10-09T08:00:{:02}Z INFO gateway: POST /v1/messages 200 in {}ms\n",
                i % 60,
                80 + i % 400
            ));
            csv.push_str(&format!("{},ok,ok,true,{}\n", i, i * 7 % 13));
            hex.push_str("    0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00,\n");
            rules.push_str("}\n  }\n---\n| --- | --- |\n\n");
        }
        let mut records = String::from("[");
        for i in 0..2000 {
            records.push_str(&format!("{{\"id\":{i},\"type\":\"file\",\"done\":false}},"));
        }
        records.push(']');
        let raw: Vec<u8> = (0..60000u32)
            .map(|i| (i.wrapping_mul(2654435761) >> 13) as u8)
            .collect();
        let base64_plain = base64_encode(&raw);
        let mut base64_lines = base64_plain.clone();
        let mut at = 76;
        while at < base64_lines.len() {
            base64_lines.insert(at, '\n');
            at += 77;
        }
        texts.push(("code".into(), code.clone()));
        texts.push(("table".into(), table.clone()));
        texts.push(("list".into(), list.clone()));
        texts.push(("log".into(), log.clone()));
        texts.push(("csv".into(), csv.clone()));
        texts.push(("hex".into(), hex.clone()));
        texts.push(("rules".into(), rules.clone()));
        texts.push(("base64".into(), base64_plain));
        texts.push(("base64 lines".into(), base64_lines));
        texts.push(("json records".into(), records.clone()));
        // 无换行（长段落 / 压缩代码）
        let one_line = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        for (name, text) in [
            ("code on one line", one_line(&code)),
            ("table on one line", one_line(&table)),
            ("list on one line", one_line(&list)),
            ("log on one line", one_line(&log)),
            ("csv on one line", one_line(&csv)),
            ("rules on one line", one_line(&rules)),
            ("json records on one line", one_line(&records)),
        ] {
            texts.push((name.into(), text));
        }
        for (name, text) in texts {
            for field in ["reasoning_content", "content"] {
                let mut g = LoopGuard::new();
                let mut tripped = None;
                let mut rest = text.as_str();
                while !rest.is_empty() {
                    let mut n = 200.min(rest.len());
                    while n < rest.len() && !rest.is_char_boundary(n) {
                        n += 1;
                    }
                    if let Some(t) = g.feed(chat_event(field, &rest[..n]).as_bytes()) {
                        tripped = Some(t);
                        break;
                    }
                    rest = &rest[n..];
                }
                assert!(tripped.is_none(), "{name} as {field}: {tripped:?}");
            }
        }
    }

    fn base64_encode(bytes: &[u8]) -> String {
        const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = *chunk.get(1).unwrap_or(&0) as u32;
            let b2 = *chunk.get(2).unwrap_or(&0) as u32;
            let n = (b0 << 16) | (b1 << 8) | b2;
            out.push(T[((n >> 18) & 63) as usize] as char);
            out.push(T[((n >> 12) & 63) as usize] as char);
            out.push(if chunk.len() > 1 {
                T[((n >> 6) & 63) as usize] as char
            } else {
                '='
            });
            out.push(if chunk.len() > 2 {
                T[(n & 63) as usize] as char
            } else {
                '='
            });
        }
        out
    }

    fn long_cycle_block(n: usize) -> String {
        let mut b = String::new();
        for i in 0..n {
            b.push_str(&format!("Check the boundary for module {i}. "));
            if i % 5 == 4 {
                b.push('\n');
            }
        }
        b
    }

    #[test]
    fn loop_guard_finds_long_exact_cycles() {
        for period in [1usize, 2, 25, 45, 64] {
            for field in ["reasoning_content", "content"] {
                let mut g = LoopGuard::new();
                assert!(feed_all(&mut g, field, &long_cycle_block(100), 7).is_none());
                let reps = 20.max(LOOP_WINDOW / period + 1);
                let text = long_cycle_block(period).repeat(reps);
                let trip = feed_all(&mut g, field, &text, 7)
                    .unwrap_or_else(|| panic!("{period}/{field}: cycle not found"));
                assert_eq!(trip.window, (LOOP_WINDOW / 2).max(4 * period), "{period}/{field}");
                assert_eq!(trip.reasoning, field == "reasoning_content");
                let msg = trip.message("en");
                assert!(msg.contains("stuck in a loop"));
                assert!(msg.contains(&format!("block of {period}")), "{msg}");
                assert!(
                    g.think.n + g.text.n <= 100 + LOOP_WINDOW + 5,
                    "{period}/{field}: did not stop within one full window"
                );
            }
        }
    }

    #[test]
    fn loop_guard_finds_short_cycle_before_prelude_ages_out() {
        let block = "Inspect the parser\nCompare the state\n100 200\nTrace the input\nRead the output\n300 400\nCheck the boundary\nVerify the result\nPlan the next step\n";
        for field in ["reasoning_content", "content"] {
            let mut g = LoopGuard::new();
            assert!(feed_all(&mut g, field, &long_cycle_block(100), 7).is_none());
            let trip = feed_all(&mut g, field, &block.repeat(26), 7)
                .unwrap_or_else(|| panic!("{field}: short cycle not found"));
            assert_eq!(trip.window, 128, "{field}");
            assert!(trip.message("en").contains("block of 9"), "{field}");
        }
    }

    #[test]
    fn loop_guard_long_cycle_keeps_progress() {
        let mut changed = String::new();
        let mut long_prefix = String::new();
        let mut numeric_rows = String::new();
        let mut quoted = String::new();
        let mut code = String::new();
        let mut case_changes = String::new();
        for round in 0..20 {
            for i in 0..45 {
                changed.push_str(&format!("Check module {i} during pass {round}.\n"));
                long_prefix.push_str(&format!(
                    "Module {i} {} result {round}\n",
                    "shared prefix ".repeat(30)
                ));
                numeric_rows.push_str(&format!("Table header for module {i}\n{round} {i}\n"));
                code.push_str(&format!(
                    "case {}: return transform_{i}(input);\n",
                    round * 45 + i
                ));
            }
            quoted.push_str(&long_cycle_block(45));
            quoted.push_str(&format!("The result of pass {round} is available.\n"));
            let block = long_cycle_block(45);
            if round % 2 != 0 {
                case_changes.push_str(&block.to_uppercase());
            } else {
                case_changes.push_str(&block);
            }
        }
        for (name, input) in [
            ("changing results", changed),
            ("changes after the shortened key", long_prefix),
            ("changing numeric-only rows", numeric_rows),
            ("repeated quote with progress", quoted),
            ("generated code", code),
            ("three exact copies", long_cycle_block(45).repeat(3)),
            ("case changes between copies", case_changes),
        ] {
            for field in ["reasoning_content", "content"] {
                let mut g = LoopGuard::new();
                let mut tripped = None;
                let mut rest = input.as_str();
                while !rest.is_empty() {
                    let mut n = 300.min(rest.len());
                    while n < rest.len() && !rest.is_char_boundary(n) {
                        n += 1;
                    }
                    if let Some(t) = g.feed(chat_event(field, &rest[..n]).as_bytes()) {
                        tripped = Some(t);
                        break;
                    }
                    rest = &rest[n..];
                }
                assert!(tripped.is_none(), "{name} as {field}: {tripped:?}");
            }
        }
    }

    #[test]
    fn loop_guard_exact_cycle_requires_words() {
        for words in [0usize, 31, 32] {
            let mut block = String::new();
            for i in 0..64 {
                if i < words {
                    block.push_str(&format!("Inspect module {i}\n"));
                } else {
                    block.push_str(&format!("{i} {}\n", i + 100));
                }
            }
            let mut g = LoopGuard::new();
            assert!(feed_all(&mut g, "content", &long_cycle_block(100), 7).is_none());
            let trip = feed_all(&mut g, "content", &block.repeat(20), 7);
            let want = words == 32;
            assert_eq!(trip.is_some(), want, "word count {words}: {trip:?}");
        }
    }

    #[test]
    fn loop_guard_event_says_reads_protocols() {
        let cases = [
            ("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello there.\"}}\n\n", "", "Hello there.", ""),
            ("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Let me think。\"}}\n\n", "Let me think。", "", ""),
            ("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\"}}\n\n", "", "", "{\"path\":"),
            ("event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"item_id\":\"m1\",\"output_index\":0,\"content_index\":0,\"delta\":\"words\"}\n\n", "", "words", ""),
            ("event: response.reasoning_summary_text.delta\ndata: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"why\"}\n\n", "why", "", ""),
            ("event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"delta\":\"{\\\"a\\\"\"}\n\n", "", "", "{\"a\""),
        ];
        for (ev, think, text, args) in cases {
            let (th, tx, ar, raw) = event_says(ev.as_bytes());
            assert_eq!((th.as_str(), tx.as_str(), ar.as_str(), raw), (think, text, args, false), "{ev}");
        }
        // custom tool input: 原样参数（js=false）
        let (_, _, args, raw) = event_says(b"data: {\"type\":\"response.custom_tool_call_input.delta\",\"delta\":\"raw\\n\"}\n\n");
        assert_eq!((args.as_str(), raw), ("raw\n", true));
    }

    #[test]
    fn loop_guard_blank_arguments() {
        let codemode_start = "const files = await tools.read({ path: \"src/index.ts\" });\nreturn files;\n";
        let blank_piece = |i: usize| -> String {
            let sp = " ".repeat(1 + i % 23);
            if i % 5 == 0 {
                format!("{sp}\n")
            } else if i % 7 == 0 {
                format!("{sp}\t")
            } else {
                sp
            }
        };
        #[derive(Clone, Copy)]
        enum Kind {
            ResponsesFunction,
            ResponsesCustom,
            Anthropic,
            Chat,
        }
        let kind_name = |k: Kind| match k {
            Kind::ResponsesFunction => "responses function",
            Kind::ResponsesCustom => "responses custom",
            Kind::Anthropic => "anthropic",
            Kind::Chat => "chat",
        };
        let json_args = |k: Kind| !matches!(k, Kind::ResponsesCustom);
        let event_for = |k: Kind, piece: &str| -> String {
            let q = serde_json::to_string(piece).unwrap();
            match k {
                Kind::ResponsesFunction => format!(
                    "event: response.function_call_arguments.delta\ndata: {{\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc_1\",\"output_index\":1,\"delta\":{q},\"obfuscation\":\"\"}}\n\n"
                ),
                Kind::ResponsesCustom => format!(
                    "event: response.custom_tool_call_input.delta\ndata: {{\"type\":\"response.custom_tool_call_input.delta\",\"item_id\":\"ctc_1\",\"output_index\":1,\"delta\":{q}}}\n\n"
                ),
                Kind::Anthropic => format!(
                    "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":1,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":{q}}}}}\n\n"
                ),
                Kind::Chat => format!(
                    "data: {{\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{{\"index\":0,\"delta\":{{\"tool_calls\":[{{\"index\":0,\"function\":{{\"arguments\":{q}}}}}]}}}}]}}\n\n"
                ),
            }
        };
        let args_text = |k: Kind, code: &str| -> String {
            if !json_args(k) {
                return code.to_string();
            }
            let q = serde_json::to_string(code).unwrap();
            format!("{{\"code\":{}", &q[..q.len() - 1])
        };
        for kind in [
            Kind::ResponsesFunction,
            Kind::ResponsesCustom,
            Kind::Anthropic,
            Kind::Chat,
        ] {
            for outside in [false, true] {
                if outside && !json_args(kind) {
                    continue;
                }
                let mut g = LoopGuard::new();
                let mut lead = args_text(kind, codemode_start);
                if outside {
                    lead = format!("{{\"code\":{}", serde_json::to_string(codemode_start).unwrap());
                }
                assert!(
                    g.feed(event_for(kind, &lead).as_bytes()).is_none(),
                    "{}: code alone tripped",
                    kind_name(kind)
                );
                let mut blank = 0usize;
                let mut found = None;
                for i in 0..usize::MAX {
                    if blank >= 4 * ARGS_BLANK_MOST {
                        break;
                    }
                    let p = blank_piece(i);
                    blank += p.len();
                    let code = if json_args(kind) && !outside {
                        let q = serde_json::to_string(&p).unwrap();
                        q[1..q.len() - 1].to_string()
                    } else {
                        p
                    };
                    if let Some(t) = g.feed(event_for(kind, &code).as_bytes()) {
                        found = Some(t);
                        break;
                    }
                    if i > 1_000_000 {
                        break;
                    }
                }
                let trip = found.unwrap_or_else(|| {
                    panic!("{} outside={outside}: blank not found", kind_name(kind))
                });
                assert!(trip.blank, "{}: {trip:?}", kind_name(kind));
                assert!(!trip.reasoning);
                assert!(
                    trip.window >= ARGS_BLANK_MOST
                        && blank >= ARGS_BLANK_MOST - 1
                        && blank <= ARGS_BLANK_MOST + 64,
                    "{} outside={outside}: trip {trip:?} after {blank}",
                    kind_name(kind)
                );
            }
        }
        // 真实调用参数不误报
        let cases = [
            ("indented code", format!("{}\n", "\t".repeat(12) + "x := f(y)").repeat(4000)),
            ("blank lines", format!("header\n{}\nfooter", "\n".repeat(ARGS_BLANK_MOST / 2))),
            ("spaces", format!("{}\n", " ".repeat(189) + "|").repeat(400)),
            ("escaped n", "\\n".repeat(ARGS_BLANK_MOST)),
            ("backslashes", "\\".repeat(2 * ARGS_BLANK_MOST)),
            (
                "just under",
                format!("{}x{}", " ".repeat(ARGS_BLANK_MOST - 1), " ".repeat(ARGS_BLANK_MOST - 1)),
            ),
        ];
        for kind in [
            Kind::ResponsesFunction,
            Kind::ResponsesCustom,
            Kind::Anthropic,
            Kind::Chat,
        ] {
            for (what, code) in &cases {
                let mut g = LoopGuard::new();
                let text = args_text(kind, code);
                for p in pieces(&text, 11) {
                    assert!(
                        g.feed(event_for(kind, &p).as_bytes()).is_none(),
                        "{}, {what}: tripped",
                        kind_name(kind)
                    );
                }
            }
        }
        for field in ["content", "reasoning_content"] {
            let mut g = LoopGuard::new();
            for _ in 0..(2 * ARGS_BLANK_MOST / 8) {
                let ev = chat_event(field, &" ".repeat(8));
                assert!(
                    g.feed(ev.as_bytes()).is_none(),
                    "blank {field} read as call args"
                );
            }
        }
    }

    #[test]
    fn loop_guard_blank_notice_all_languages() {
        let t = LoopTrip {
            blank: true,
            window: ARGS_BLANK_MOST,
            ..Default::default()
        };
        for lang in ["en", "zh", "zh-TW", "ja", "ko", "de"] {
            let msg = t.message(lang);
            assert!(msg.contains("32768"), "{lang}: {msg}");
            assert!(!msg.contains("%!"), "{lang}: {msg}");
        }
    }

    #[test]
    fn loop_guard_cross_chunk_splits_and_utf8() {
        // 1 字节/7 字节切块（含多字节 UTF-8 在块中间）：仍能找到循环
        let mut stream = String::new();
        for i in 0..600 {
            let line = if i % 2 == 0 {
                "Now I will write 文件 the file. "
            } else {
                "Writing 文件 now. "
            };
            stream.push_str(&chat_event("content", line));
        }
        let bytes = stream.as_bytes();
        for step in [1usize, 7, 64, 1000, bytes.len()] {
            let mut g = LoopGuard::new();
            let mut tripped = false;
            let mut i = 0;
            while i < bytes.len() && !tripped {
                let end = (i + step).min(bytes.len());
                tripped = g.feed(&bytes[i..end]).is_some();
                i = end;
            }
            assert!(tripped, "fed {step} bytes at a time: loop not found");
        }
    }

    #[test]
    fn loop_guard_wrapper_passthrough_and_cut_frames() {
        // 非循环 SSE 原样透传，即使逐字节切块 + 多字节 UTF-8
        let normal = format!(
            "{}data: {{\"choices\":[{{\"index\":0,\"delta\":{{\"content\":\"你好，代码如下：\\nfn main() {{}}\\n表格 a | b\"}},\"finish_reason\":null}}]}}\n\ndata: [DONE]\n\n",
            chat_event("reasoning_content", "Let me think about the plan.")
        );
        let wrapped = wrap_reader(
            Box::new(ChunkedReader::new(normal.as_bytes().to_vec(), 3)),
            Proto::Chat,
            "en",
        );
        let mut out = Vec::new();
        let mut r = wrapped;
        let mut buf = [0u8; 5];
        loop {
            let n = r.read(&mut buf).unwrap();
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
        }
        assert_eq!(out, normal.as_bytes(), "non-loop SSE bytes must be identical");

        // 三协议命中：追加合法错误帧且不再有正常收尾
        for proto in [Proto::Chat, Proto::Responses, Proto::Anthropic] {
            let looped = match proto {
                Proto::Chat => loop_text_sse(),
                Proto::Responses => loop_responses_sse(),
                Proto::Anthropic => loop_anthropic_sse(),
            };
            let wrapped = wrap_reader(
                Box::new(ChunkedReader::new(looped.clone().into_bytes(), 512)),
                proto,
                "en",
            );
            let mut r = wrapped;
            let mut out = Vec::new();
            r.read_to_end(&mut out).unwrap();
            let text = String::from_utf8(out).expect("utf8 cut stream");
            assert!(
                text.starts_with(&looped[..looped.len().min(128)]),
                "{proto:?}: prefix altered"
            );
            assert!(text.contains("stuck in a loop"), "{proto:?}: {text}");
            assert!(text.contains("502: you can retry your request"), "{proto:?}");
            match proto {
                Proto::Chat => {
                    assert!(text.contains("\"error\":{\"message\":\"This reply was stopped"), "{text}");
                    assert!(!text.contains("data: [DONE]"), "{text}");
                }
                Proto::Responses => {
                    assert!(text.contains("\"type\":\"response.failed\""), "{text}");
                    assert!(!text.contains("\"type\":\"response.completed\""), "{text}");
                }
                Proto::Anthropic => {
                    assert!(text.contains("event: error\n"), "{text}");
                    assert!(text.contains("\"type\":\"error\""), "{text}");
                    assert!(!text.contains("\"type\":\"message_stop\""), "{text}");
                }
            }
            // 错误帧本身必须是一行独立、合法的 SSE data 事件（上游块可能
            // 在任意字节处断开，留下一条截断的原始行，照 Go TestLoopCutMidLine）
            let error_line = text
                .lines()
                .find(|l| l.starts_with("data:") && l.contains("This reply was stopped"))
                .unwrap_or_else(|| panic!("{proto:?}: error data line missing:
{text}"));
            let data = error_line.trim_start_matches("data:").trim();
            serde_json::from_str::<Value>(data)
                .unwrap_or_else(|e| panic!("{proto:?}: invalid error frame {data:?}: {e}"));
        }
        // 禁用（参数）时循环输入也原样透传
        let reply = Reply::Stream {
            status: 200,
            content_type: "text/event-stream".into(),
            reader: Box::new(std::io::Cursor::new(looped_for(Proto::Chat).into_bytes())),
        };
        let reply = super::super::httpd::test_wrap_loop_guard_for_tests(
            "/v1/chat/completions",
            br#"{"messages":[{"role":"user","content":"hi"}]}"#,
            reply,
            true,
        );
        let Reply::Stream { mut reader, .. } = reply else {
            panic!("expected stream")
        };
        let mut out = Vec::new();
        reader.read_to_end(&mut out).unwrap();
        assert_eq!(out, looped_for(Proto::Chat).into_bytes());
    }

    fn loop_text_sse() -> String {
        let mut s = String::new();
        for l in deepseek_loop().iter().cycle().take(300) {
            s.push_str(&chat_event("reasoning_content", &format!("{l}\n\n")));
        }
        s.push_str("data: [DONE]\n\n");
        s
    }
    fn looped_for(proto: Proto) -> String {
        match proto {
            Proto::Chat => loop_text_sse(),
            Proto::Responses => loop_responses_sse(),
            Proto::Anthropic => loop_anthropic_sse(),
        }
    }
    fn loop_responses_sse() -> String {
        let mut s = String::new();
        for l in deepseek_loop().iter().cycle().take(300) {
            let v = json!({
                "type": "response.reasoning_summary_text.delta",
                "item_id": "rs_1",
                "output_index": 0,
                "summary_index": 0,
                "delta": format!("{l}\n\n")
            });
            s.push_str(&format!("event: response.reasoning_summary_text.delta\ndata: {}\n\n", v));
        }
        s.push_str("event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n");
        s
    }
    fn loop_anthropic_sse() -> String {
        let mut s = String::new();
        for l in deepseek_loop().iter().cycle().take(300) {
            let v = json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "thinking_delta", "thinking": format!("{l}\n\n")}
            });
            s.push_str(&format!("event: content_block_delta\ndata: {}\n\n", v));
        }
        s.push_str("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n");
        s
    }

    struct ChunkedReader {
        data: Vec<u8>,
        pos: usize,
        step: usize,
    }
    impl ChunkedReader {
        fn new(data: Vec<u8>, step: usize) -> Self {
            ChunkedReader { data, pos: 0, step }
        }
    }
    impl Read for ChunkedReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.pos >= self.data.len() {
                return Ok(0);
            }
            let n = self.step.min(buf.len()).min(self.data.len() - self.pos);
            buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
            self.pos += n;
            Ok(n)
        }
    }

    #[test]
    fn loop_guard_stream_proto_paths() {
        assert_eq!(stream_proto("/v1/chat/completions"), Some(Proto::Chat));
        assert_eq!(stream_proto("/v1/responses?x=1"), Some(Proto::Responses));
        assert_eq!(stream_proto("/v1/messages"), Some(Proto::Anthropic));
        assert_eq!(stream_proto("/v1/messages/count_tokens"), None);
        assert_eq!(stream_proto("/v1/models"), None);
    }
}
