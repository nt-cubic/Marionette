//! 组路由（账本 T5）——把 agent 请求里的模型 id 解析成出站目标：
//! `group/<id>`、裸组名、`provider/model` 三形态。
//! Go 参照（只读）：magpie `internal/provider/group.go` 的 GroupFor /
//! routes / Picked / groupsIn、`groupmatch.go`、`groupweight.go`、
//! `grouprename`（Former），网关 `fallback.go` 的 `retryable`，以及种子补丁
//! `tools/magpie-seed/marionette_peel.go` 的 peelAgentModelMark（合同 C7）。
//!
//! 两层：
//! - **纯函数层**（[`plan_with`]）：asked → 有序候选表 [`Candidate`]。routing
//!   取值（providers.json `routing`，Go `Group.Routing`）：
//!   `manual`（只发 pick，无 pick 取首成员）、`weight`（按 `weights` 平滑
//!   加权轮转取首发，其余按列表序做后备）、`rotate`（轮转起点）、其余全部
//!   按列表序（`""`=Smart、`order`、`usage`/`pace`/`free`/`fast`/`cheap`/
//!   `drain`/`expiring`、插件路由 `<plugin>/<name>`）——后几种在 Go 里要读
//!   额度/测速/价格，Rust 引擎没有这些数据源，诚实降级成列表序，失败转移照常。
//!   `off` 成员跳过；`match` 的 glob（`openrouter/*:free`，大小写不敏感、`*` 可
//!   跨 `/`）在已命名成员之后按目录序补成员；嵌套 `group/<id>` 递归展开（Go
//!   maxNest=8，环在闭合处剪掉，`disabled` 的嵌套组跳过）；`former`（改名
//!   谱系）旧 id 仍认。`re:` 正则成员不支持（不引 regex crate）。
//! - **驱动层**（[`drive`] / [`plan_for`] / [`retryable`]）：成员出错（连接失败 /
//!   Go `retryable` 同口径的状态）时换下一个成员。**只在应答头阶段换**——
//!   流式 2xx 一旦把 Stream 交出去就是最终答案，已发出的字节绝不回头。
//!
//! 与 Go 版刻意收敛的差异：Smart/usage/pace/free/fast/cheap/drain/expiring 无
//! 额度数据（见上）；休息记忆只有进程内分级（chat.rs 的 rest 表：按
//! resets_at/Retry-After 休息到那时、过载短休、其余 60s——Go restingUntil
//! 家族的子集，不落盘、无逐次退避）；无
//! FirstToken/Patience 等待；无 rules/classifier/auto 派生组；无 Placed 排序；
//! `Within` 继承（空 routing 的嵌套组沿用外层池化路由）不做——嵌套组按自己的
//! routing 走。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use super::httpd::Reply;
use super::store::{Group, Provider};

/// magpie `GroupPrefix` 同款：组 id 在请求里的前缀形态。
pub const GROUP_PREFIX: &str = "group/";

/// 嵌套组最深层数（Go `maxNest`）。
pub const MAX_NEST: usize = 8;

/// Codex ACP 方括号 effort 的合法集。照抄 Go 侧 provider.MemberEfforts
/// 全表（七档，含 none/minimal）——translate.rs 的
/// peel_agent_model_mark 同表；两处必须一起改。
const EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// 剥掉 agent 自报模型 id 上的「标记后缀」：Claude Code 给 1M 窗口模型
/// 加的 `[1m]`，与 Codex ACP 编码 reasoning effort 的 `[xhigh]` 之类。
/// 为什么：组与来源表里存的是裸名，不剥就对不上（种子补丁
/// marionette_peel.go 的 peelAgentModelMark，锚点见合同 C7——stock magpie
/// 只剥 `[1m]`，Codex 2.x 的 effort 后缀会 404 共享别名）。
///
/// 语义（与 Go 版逐条对齐）：先 trim 空白；剥一个字面 `[1m]`（大小写
/// 敏感，同 Go TrimSuffix）；再看**最后一个** `[..]`——内容小写比较在
/// effort 集合内才剥，且 `[` 不能在首位（`[xhigh]` 整串不是标记，得留
/// 给「来源 id 为空」的判定去拒）。只剥一层：`m[1m][xhigh]` 剥完剩
/// `m[1m]`，非 effort 后缀原样保留。
pub fn peel_mark(id: &str) -> &str {
    let id = id.trim();
    let id = id.strip_suffix("[1m]").unwrap_or(id);
    if let Some(at) = id.rfind('[') {
        if at > 0 && id.ends_with(']') {
            let inner = id[at + 1..id.len() - 1].to_ascii_lowercase();
            if EFFORTS.contains(&inner.as_str()) {
                return &id[..at];
            }
        }
    }
    id
}

/// asked id 的分类：直通 `provider/model`，还是落在某个组上。
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    Provider {
        provider: String,
        model: String,
    },
    /// `group` 是组的规范 id；`member` 是该组 manual/列表序下的首发成员——
    /// 可能是 `provider/model`，也可能是待展开的嵌套 `group/<id>`。
    Group {
        group: String,
        member: String,
    },
}

/// 一个出站候选：已剥标记/后缀的 `provider/model` + 成员语法带来的附加信息。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Candidate {
    pub provider: String,
    /// 厂商认的裸模型名（`:effort`/`:fast`/`#account` 已剥）。
    pub model: String,
    /// 成员固定强度（单档）或可选档位（多档）；空 = 跟 agent。
    pub levels: Vec<String>,
    /// 成员的原始写法（日志/去重/权重键）。
    pub member: String,
    /// `:fast` 标记（codex 订阅账号用）。
    pub fast: bool,
    /// `#account` 钉死的账号（codex 订阅多账号用；其它来源忽略）。
    pub account: Option<String>,
}

// ---------------------------------------------------------------------------
// providers.json 里 Go-only 字段的读口（走 `extra`，不进 Rust 结构体：写回时
// flatten 原样保留，手写成怪值也不会让整份文件解析失败）
// ---------------------------------------------------------------------------

fn extra_strs(g: &Group, key: &str) -> Vec<String> {
    g.extra
        .get(key)
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn extra_bool(g: &Group, key: &str) -> bool {
    g.extra.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

/// 成员权重（Go `MemberWeight`：`max(w, 1)`，没写算 1）。
fn weight_of(g: &Group, member: &str) -> i64 {
    g.extra
        .get("weights")
        .and_then(|w| w.get(member))
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(1)
        .max(1)
}

// ---------------------------------------------------------------------------
// 组查找
// ---------------------------------------------------------------------------

/// 组当前发往的成员（Go `Picked()` 同语义）：pick 仍在 members 里就用
/// pick；不在（手改 providers.json 漂移）回落首成员；组空 → None。
fn picked_member(group: &Group) -> Option<&str> {
    if group.members.iter().any(|m| m == &group.pick) {
        return Some(group.pick.as_str());
    }
    group.members.first().map(String::as_str)
}

/// 按 id 或 name 找组；都没中再认改名前的旧 id（Go `Former`：改名后旧 id
/// 仍路由到它，**直到别的组占了这个 id**——所以 id/name 精确命中永远先于
/// former 谱系）。
fn find_group<'a>(groups: &'a [Group], id: &str) -> Option<&'a Group> {
    groups
        .iter()
        .find(|g| g.id == id || g.name == id)
        .or_else(|| groups.iter().find(|g| g.former.iter().any(|f| f == id)))
}

/// 把 asked 分类成 Route（不做嵌套展开与 provider 存在性校验）。
pub fn route(groups: &[Group], asked: &str) -> Option<Route> {
    // 先剥标记：`group/fast[xhigh]`、` DS Flash[1m] ` 都得先回到裸名才
    // 查得中表。
    let id = peel_mark(asked);
    if let Some(gid) = id.strip_prefix(GROUP_PREFIX) {
        // `group/` 后为空（裸 "group/"）不算组。
        if gid.is_empty() {
            return None;
        }
        let g = find_group(groups, gid)?;
        return Some(Route::Group {
            group: g.id.clone(),
            member: head_member(g)?.to_string(),
        });
    }
    if !id.contains('/') {
        // 裸 id：是组 id/name 就走组；带斜杠的永远不可能是裸名形态。
        // （Go GroupFor 对含 '/' 的 id 同样直接拒绝组匹配。）
        let g = find_group(groups, id)?;
        return Some(Route::Group {
            group: g.id.clone(),
            member: head_member(g)?.to_string(),
        });
    }
    // `provider/model` 直通：首段是来源 id，其余整体是模型名——
    // openrouter 的 "openrouter/openai/gpt-…" 也是首段切开后剩下的全归
    // 模型（与 chat.rs 旧版 split_once 行为一致）。
    let (provider, model) = id.split_once('/')?;
    if provider.is_empty() || model.is_empty() {
        return None;
    }
    Some(Route::Provider {
        provider: provider.to_string(),
        model: model.to_string(),
    })
}

/// 静态首发成员（不推进轮转状态）：manual → pick；其余 → 首个未 off 成员。
fn head_member(g: &Group) -> Option<&str> {
    if g.routing == "manual" {
        return picked_member(g);
    }
    let off = extra_strs(g, "off");
    g.members
        .iter()
        .map(String::as_str)
        .find(|m| !off.iter().any(|o| o == m))
}

// ---------------------------------------------------------------------------
// match glob
// ---------------------------------------------------------------------------

/// Go compilePattern 的 glob 半边：`*` = 任意一串字符（含 `/`），其余按字面，
/// 整串匹配，大小写不敏感。`re:` 前缀（正则）不支持 → 永不命中。
fn glob_match(pattern: &str, text: &str) -> bool {
    let pattern = pattern.trim().trim_start_matches("magpie/");
    if pattern.starts_with("re:") || !pattern.contains('*') {
        return false;
    }
    let pat = pattern.to_lowercase();
    let text = text.to_lowercase();
    let parts: Vec<&str> = pat.split('*').collect();
    let first = parts[0];
    let last = parts[parts.len() - 1];
    if !text.starts_with(first) {
        return false;
    }
    let mut at = first.len();
    for mid in &parts[1..parts.len() - 1] {
        match text[at..].find(mid) {
            Some(i) => at += i + mid.len(),
            None => return false,
        }
    }
    text.len() >= at + last.len() && text[at..].ends_with(last)
}

// ---------------------------------------------------------------------------
// 路由状态（rotate / weight 的轮转点）
// ---------------------------------------------------------------------------

#[derive(Default)]
struct RouteState {
    /// rotate：已发出多少次请求。
    turn: u64,
    /// weight：平滑加权轮转（nginx smooth WRR）的 current_weight，按成员原文。
    current: HashMap<String, i64>,
}

fn route_state() -> &'static Mutex<HashMap<String, RouteState>> {
    static STATE: OnceLock<Mutex<HashMap<String, RouteState>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 平滑加权轮转选一个下标：`3,1` 依次 a,a,b,a（Go 注释同口径）。
/// `advance=false` 只看不推进（旧入口 resolve_with 用，别让一次请求里
/// 多处解析把轮转点推歪）。
fn wrr_pick(group_id: &str, members: &[String], weights: &[i64], advance: bool) -> usize {
    let Ok(mut all) = route_state().lock() else {
        return 0;
    };
    let state = all.entry(group_id.to_string()).or_default();
    let mut cur: HashMap<String, i64> = members
        .iter()
        .map(|m| (m.clone(), state.current.get(m).copied().unwrap_or(0)))
        .collect();
    let total: i64 = weights.iter().sum();
    let mut best = 0usize;
    let mut best_w = i64::MIN;
    for (i, m) in members.iter().enumerate() {
        let c = cur.entry(m.clone()).or_insert(0);
        *c += weights[i];
        if *c > best_w {
            best_w = *c;
            best = i;
        }
    }
    if let Some(c) = cur.get_mut(&members[best]) {
        *c -= total;
    }
    if advance {
        state.current = cur;
    }
    best
}

fn rotate_pick(group_id: &str, len: usize, advance: bool) -> usize {
    let Ok(mut all) = route_state().lock() else {
        return 0;
    };
    let state = all.entry(group_id.to_string()).or_default();
    let at = (state.turn % len as u64) as usize;
    if advance {
        state.turn += 1;
    }
    at
}

// ---------------------------------------------------------------------------
// 计划
// ---------------------------------------------------------------------------

/// plan 所需的外部事实（均为闭包：纯函数层不碰网络/目录）。
pub struct PlanCtx<'a> {
    /// 整串 `provider/model` 是不是该来源本来就有的模型（成员后缀拆分用）。
    pub has_model: &'a dyn Fn(&str) -> bool,
    /// 目录里所有 `provider/model`（只在某个组带 `match` 时才调用——可能联网）。
    pub catalog_ids: &'a dyn Fn() -> Vec<String>,
}

/// 组此刻的成员 id 序列（成员原文，含后缀与嵌套 `group/..`），已按 routing
/// 排好首发顺序。manual = 只有 pick。
fn ordered_members(ctx: &PlanCtx, g: &Group, advance: bool) -> Vec<String> {
    let mut list: Vec<String> = if g.routing == "manual" {
        picked_member(g)
            .map(|p| vec![p.to_string()])
            .unwrap_or_default()
    } else {
        let off = extra_strs(g, "off");
        g.members
            .iter()
            .filter(|m| !off.iter().any(|o| o == *m))
            .cloned()
            .collect()
    };
    // match：已命名成员之后，按目录序补上命中的模型（Go withMatches）。
    let patterns = extra_strs(g, "match");
    if !patterns.is_empty() && g.routing != "manual" {
        let named: Vec<String> = g
            .members
            .iter()
            .map(|m| super::effort::parse_member(m, ctx.has_model).model)
            .collect();
        let off = extra_strs(g, "off");
        for id in (ctx.catalog_ids)() {
            if named.iter().any(|n| n == &id)
                || list.iter().any(|m| m == &id)
                || off.iter().any(|o| o == &id)
            {
                continue;
            }
            if patterns.iter().any(|p| glob_match(p, &id)) {
                list.push(id);
            }
        }
    }
    if list.len() < 2 {
        return list;
    }
    let first = match g.routing.as_str() {
        "weight" => {
            let weights: Vec<i64> = list.iter().map(|m| weight_of(g, m)).collect();
            wrr_pick(&g.id, &list, &weights, advance)
        }
        "rotate" => rotate_pick(&g.id, list.len(), advance),
        _ => 0,
    };
    if first > 0 {
        let head = list.remove(first);
        list.insert(0, head);
    }
    list
}

fn expand_group(
    ctx: &PlanCtx,
    groups: &[Group],
    g: &Group,
    depth: usize,
    visited: &mut Vec<String>,
    advance: bool,
    out: &mut Vec<Candidate>,
) {
    for member in ordered_members(ctx, g, advance) {
        let member = member.trim().to_string();
        if let Some(gid) = member.strip_prefix(GROUP_PREFIX) {
            // 嵌套：深度封顶；环在闭合处剪掉；关掉的组被跳过（Go 同款）。
            if depth + 1 > MAX_NEST || gid.is_empty() {
                continue;
            }
            let Some(inner) = find_group(groups, gid) else {
                continue;
            };
            if extra_bool(inner, "disabled") || visited.iter().any(|v| v == &inner.id) {
                continue;
            }
            visited.push(inner.id.clone());
            expand_group(ctx, groups, inner, depth + 1, visited, advance, out);
            visited.pop();
            continue;
        }
        let parsed = super::effort::parse_member(&member, ctx.has_model);
        let Some((p, m)) = parsed.model.split_once('/') else {
            continue;
        };
        if p.is_empty() || m.is_empty() {
            continue;
        }
        let cand = Candidate {
            provider: p.to_string(),
            model: m.to_string(),
            levels: parsed.levels,
            member: member.clone(),
            fast: parsed.fast,
            account: parsed.account,
        };
        let dup = out.iter().any(|c| {
            c.provider == cand.provider
                && c.model == cand.model
                && c.levels == cand.levels
                && c.account == cand.account
        });
        if !dup {
            out.push(cand);
        }
    }
}

/// 核心：asked → 有序候选表。`advance` = 是否推进 rotate/weight 的轮转点
/// （真正出站的那一次才推进）。`providers` 过滤由调用方决定（候选里 provider
/// 不存在的成员在这里**不**滤，[`plan_with`] 再滤）。
fn plan_raw(groups: &[Group], asked: &str, ctx: &PlanCtx, advance: bool) -> Vec<Candidate> {
    let id = peel_mark(asked);
    let group = if let Some(gid) = id.strip_prefix(GROUP_PREFIX) {
        if gid.is_empty() {
            return Vec::new();
        }
        find_group(groups, gid)
    } else if !id.contains('/') {
        find_group(groups, id)
    } else {
        let Some((p, m)) = id.split_once('/') else {
            return Vec::new();
        };
        if p.is_empty() || m.is_empty() {
            return Vec::new();
        }
        return vec![Candidate {
            provider: p.to_string(),
            model: m.to_string(),
            member: id.to_string(),
            ..Default::default()
        }];
    };
    let Some(g) = group else { return Vec::new() };
    // 顶层被关掉的组：请求被挡回（Go：turned away with a word）。
    if extra_bool(g, "disabled") {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut visited = vec![g.id.clone()];
    expand_group(ctx, groups, g, 0, &mut visited, advance, &mut out);
    out
}

/// 出站用候选表：provider 不存在的成员跳过（Go 的成员解析失败同款），
/// `extra["off"]==true` 的来源也跳过（Go Provider.Off `json:"off"`，agents_off
/// 语义：关掉的来源钥匙/设置留着，但组、后备与点名请求都不再去它——我们
/// 的界面不写这字段，这是 providers.json 手改用户的互通承诺），推进轮转
/// 状态。空 = 无处可发（调用方 404）。
pub fn plan_with(
    groups: &[Group],
    providers: &[Provider],
    asked: &str,
    ctx: &PlanCtx,
) -> Vec<Candidate> {
    plan_raw(groups, asked, ctx, true)
        .into_iter()
        .filter(|c| {
            providers.iter().any(|p| {
                p.id == c.provider && !p.extra.get("off").and_then(|v| v.as_bool()).unwrap_or(false)
            })
        })
        .collect()
}

/// 把 asked（模型/组/别名，可带 `[1m]`/`[effort]` 标记）解析成
/// `(provider_id, bare_model)`——**首发**候选，不推进轮转。
pub fn resolve(groups: &[Group], providers: &[Provider], asked: &str) -> Option<(String, String)> {
    resolve_with(groups, providers, asked, &|_| false).map(|(p, m, _)| (p, m))
}

/// [`resolve`] + 成员后缀语法（effort.rs）：组成员 `provider/model:max#acct`
/// 剥成裸模型 + 强度档。`has_model(whole_id)` 回答整串是不是该来源本来就有
/// 的模型（`qwen:7b`、`…:free` 不能被当强度剥）。直通 `provider/model` 形态
/// 不拆后缀——只有组成员才带强度语法。
///
/// 语义：只看**首发**候选（不做失败转移、不推进 rotate/weight）；首发的来源
/// 不存在 → None（codex_account::intercept 靠这个判「真实来源接不住」）。
/// 带 `match` 的组此处不展开目录（无 catalog 闭包），只算已命名成员。
pub fn resolve_with(
    groups: &[Group],
    providers: &[Provider],
    asked: &str,
    has_model: &dyn Fn(&str) -> bool,
) -> Option<(String, String, Vec<String>)> {
    let no_ids = || Vec::new();
    let ctx = PlanCtx {
        has_model,
        catalog_ids: &no_ids,
    };
    let head = plan_raw(groups, asked, &ctx, false).into_iter().next()?;
    if !providers.iter().any(|p| p.id == head.provider) {
        return None;
    }
    Some((head.provider, head.model, head.levels))
}

// ---------------------------------------------------------------------------
// 驱动层：失败转移
// ---------------------------------------------------------------------------

/// 一次成员尝试的结果。
pub enum Attempt {
    /// 终局（成功，或不该换成员的失败）。
    Done(Reply),
    /// 该成员失败得值得换下一个（Go `retryable`）；Reply 是它的错误应答，
    /// 若已是最后一个成员就原样交给 agent。
    Retry(Reply),
}

/// 依次尝试候选，直到某个给出终局。**只在应答头阶段换成员**——`f` 返回
/// `Done(Reply::Stream)` 即交出流，之后不可能再换（字节已经上路）。
pub fn drive(cands: &[Candidate], mut f: impl FnMut(&Candidate) -> Attempt) -> Reply {
    let mut last: Option<Reply> = None;
    for cand in cands {
        match f(cand) {
            Attempt::Done(reply) => return reply,
            Attempt::Retry(reply) => last = Some(reply),
        }
    }
    last.unwrap_or_else(|| Reply::error(404, "no member to send to"))
}

/// Go `retryable`（fallback.go:2665 现版）的口径：换个成员可能做得更好的
/// 失败——厂商忙/欠费/挂了，或这把钥匙/这个来源服务不了——**不是请求本身
/// 的错**。会话超窗（tooLong）在每个成员上一样长，不换（agent 该去压缩）。
/// 2026-12-16 大扩：451 任意体、modelRetired、EdgeBlocked（405 防火墙页）、
/// restrictedSaid（ZCode 3012 / WorkBuddy 11140 受限账号提示，任意 4xx）、
/// imageLimitRefused（图片尺寸/张数上限措辞）、failCredit（4xx 里积分/余额
/// 措辞但无 quota 词）、claudeOffWords（账号被停用）、refusedWords（厂商拒
/// prompt）、upstreamFailedWords（中转说上游拒了）、reasoningBackRefused
/// （要求回传 reasoning）、bodyArrivalTimeout（体没按时到达）；400/422 分支
/// 在原 quota/model 词之上补 shapeWords/unsaidWords/regionWords/zhipuImageRef。
/// 词表全部手写等价（不引 regex crate），取词与 Go wordsOf 同口径
/// （bodycap::error_words，含 `\uXXXX` 解码半边）。
pub fn retryable(status: u16, body: &[u8]) -> bool {
    if status < 400 {
        return false;
    }
    if super::bodycap::window_full(status, body) {
        return false;
    }
    if body_arrival_timeout(status, body) {
        return true;
    }
    match status {
        401 | 402 | 403 | 404 | 408 | 429 => return true,
        s if s >= 500 => return true,
        // 451 任意体（legalRefused，e95bab751）：厂商不服务这个内容/地区，
        // 换个成员可能行。
        451 => return true,
        _ => {}
    }
    let m = super::bodycap::error_words(body);
    // modelRetired（fallback.go:2301）：模型退役措辞 + 无 quota 词 → 换人。
    if matches!(status, 400 | 404 | 410 | 422) && model_retired(&m) && !quota_words(&m) {
        return true;
    }
    // provider.EdgeBlocked（notapi.go:1658）：405 防火墙页等——地址被挡，
    // 换个来源走别的路。
    if edge_blocked(&m) {
        return true;
    }
    // restrictedSaid（routing.go:978）：受限账号提示（magpie/插件自己话或
    // 厂商自家 11140/3012 措辞），任意 4xx。
    if restricted_said(&m) {
        return true;
    }
    // imageLimitRefused（fallback.go:2377，cff339b99）：图片尺寸/张数上限。
    if image_limit_refused(status, &m) {
        return true;
    }
    let four_xx = status < 500;
    // failCredit（f3cfb5d91）：4xx 里积分/余额措辞但无 quota 词——另一个
    // 账号可能有余额。
    if four_xx && credit_refused(&m) {
        return true;
    }
    // claudeOffWords（routing.go:1010）：账号被停用（组织 disabled / on
    // hold），与请求无关。
    if four_xx && claude_off_words(&m) {
        return true;
    }
    // refusedWords（fallback.go:2347）：厂商拒这个客户端/prompt（任意 4xx）。
    if four_xx && refused_words(&m) {
        return true;
    }
    if status == 400 || status == 422 {
        return quota_or_model_words(&m)
            || shape_words(&m)
            || unsaid_words(&m)
            || region_words(&m)
            || zhipu_image_refusal(&m)
            || upstream_failed_words(&m)
            || reasoning_back_refused(&m);
    }
    false
}

/// 既有 400/422 的 quota/模型词表（保留原文，未动语义）。
fn quota_or_model_words(m: &str) -> bool {
    const WORDS: [&str; 18] = [
        "quota",
        "insufficient",
        "balance",
        "credit",
        "billing",
        "余额",
        "额度",
        "欠费",
        "model_not_found",
        "model not found",
        "does not exist",
        "not supported",
        "unknown model",
        "invalid model",
        "no such model",
        "model is not available",
        "not available in",
        "unsupported model",
    ];
    WORDS.iter().any(|w| m.contains(w))
}

/// Go provider.QuotaWords 的判别子集（modelRetired 的守卫用；对不上
/// quota_or_model_words 的全部形状没关系——守卫宁可漏判也不误拦换人）。
fn quota_words(m: &str) -> bool {
    ["quota", "额度", "用量", "usage limit", "rate limit", "使用上限"]
        .iter()
        .any(|w| m.contains(w))
}

/// Go creditWords（routing.go:389）的判别子集 + f3cfb5d91 的积分措辞；
/// failCredit 的口径是「有 credit 词且没有 quota 词」。
fn credit_refused(m: &str) -> bool {
    if quota_words(m) {
        return false;
    }
    [
        "insufficient balance",
        "insufficient credit",
        "insufficient fund",
        "balance",
        "credit",
        "billing",
        "payment",
        "arrear",
        "overdue",
        "suspended",
        "余额",
        "欠费",
        "充值",
        "积分已不足",
        "可用积分已不足",
    ]
    .iter()
    .any(|w| m.contains(w))
}

/// Go bodyArrivalTimeout（fallback.go:3100，f90e23b7b）：Command Code 的
/// 上传超时——400 + 精确的 code/message 对。
fn body_arrival_timeout(status: u16, body: &[u8]) -> bool {
    if status != 400 {
        return false;
    }
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            let e = v.get("error")?;
            Some(
                e.get("code").and_then(|c| c.as_str()) == Some("invalid_request")
                    && e.get("message").and_then(|c| c.as_str())
                        == Some("The request body did not arrive in time."),
            )
        })
        .unwrap_or(false)
}

/// Go retiredWords（fallback.go:2290）：`"ModelDeprecated"` / model_deprecated /
/// `model.{0,80}(has been|was|is now|is) (deprecated|retired|discontinued|
/// decommissioned|sunset)`。substring 语义与 Go 正则一致（无 \b）。
fn model_retired(m: &str) -> bool {
    if m.contains("modeldeprecated") || m.contains("model_deprecated") {
        return true;
    }
    const VERBS: [&str; 4] = ["has been", "was", "is now", "is"];
    const STATES: [&str; 5] = [
        "deprecated",
        "retired",
        "discontinued",
        "decommissioned",
        "sunset",
    ];
    let mut from = 0;
    while let Some(pos) = m[from..].find("model") {
        let at = from + pos + "model".len();
        let limit = (at + 80).min(m.len());
        for verb in VERBS {
            let mut v = at;
            while v <= limit {
                if m[v..].starts_with(verb) {
                    let gap = v + verb.len();
                    if m.as_bytes().get(gap) == Some(&b' ') {
                        let s = gap + 1;
                        if STATES.iter().any(|st| m[s..].starts_with(st)) {
                            return true;
                        }
                    }
                }
                v += 1;
            }
        }
        from = at;
    }
    false
}

/// Go provider.EdgeBlocked（notapi.go:1658）+ BlockedHint 判别片段：
/// 防火墙/边缘拦截页（Alibaba Cloud 405、Cloudflare、error code: 1005-1009/
/// 1010-1012/1020）。
fn edge_blocked(m: &str) -> bool {
    if m.contains("request has been blocked")
        || m.contains("errors.aliyun.com")
        || m.contains("you have been blocked")
        || m.contains("used cloudflare to restrict access")
        || m.contains("the provider's network firewall blocked requests from this ip")
    {
        return true;
    }
    // error code: 10(0[5-9]|1[0-2]|20)\b
    let mut from = 0;
    while let Some(pos) = m[from..].find("error code: 10") {
        let at = from + pos + "error code: 10".len();
        let hit = matches!(
            (m.as_bytes().get(at), m.as_bytes().get(at + 1)),
            (Some(b'0'), Some(b'5'..=b'9')) | (Some(b'1'), Some(b'0'..=b'2')) | (Some(b'2'), Some(b'0'))
        );
        if hit {
            let end = at + 2;
            let boundary = m[end..]
                .chars()
                .next()
                .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
            if boundary {
                return true;
            }
        }
        from = at;
    }
    false
}

/// Go restrictedSaid（routing.go:978）：magpie/插件自己话的受限账号提示
/// （WB/ZCode 3012/Copilot ToS hint 的判别片段——中转链里上游 Go magpie
/// 写下的话我们也要认得）+ WorkBuddy 自家 11140 displayMsg 措辞（中英）。
fn restricted_said(m: &str) -> bool {
    [
        "restricted this account for unusual activity",
        "risk control blocked this account",
        "unusual activity (code 3012)",
        "account has been restricted due to unusual activity",
        "账号存在异常行为",
        "帳號存在異常行為",
        "copilot requests away under its terms of service",
    ]
    .iter()
    .any(|w| m.contains(w))
}

/// Go claudeOffWords（routing.go:1010）：Anthropic 账号停用措辞（撇号三种
/// 形态都认）。
fn claude_off_words(m: &str) -> bool {
    if m.contains("this organization has been disabled")
        || m.contains("organization has disabled claude subscription access")
        || m.contains("oauth authentication is currently not allowed for this organization")
    {
        return true;
    }
    // can(' | ’ | not) 三种撇号/否定形态（Go claudeOffWords 的 (?:'|\x{2019}|no)t）。
    for joiner in ["can't", "can’t", "cannot"] {
        if m.contains(&format!("account is on hold and {joiner} use claude")) {
            return true;
        }
        for tail in ["replies", "responses"] {
            if m.contains(&format!("account {joiner} receive {tail} from claude")) {
                return true;
            }
        }
    }
    false
}

/// Go refusedWords（fallback.go:2347）：厂商拒这个客户端/prompt。
fn refused_words(m: &str) -> bool {
    m.contains("unapproved channel")
        || m.contains("illegal api invocation")
        || m.contains("system prompt carries another agent's identity line")
}

/// Go upstreamFailedWords（codex_backend.go:4644，#4632）：中转说上游拒了。
fn upstream_failed_words(m: &str) -> bool {
    m.contains("upstream request failed")
}

/// Go regionWords（fallback.go:2504）：地区不支持。
fn region_words(m: &str) -> bool {
    m.contains("user location is not supported for the api use")
        || m.contains("unsupported_country_region_territory")
        || m.contains("country, region or territory not supported")
        || m.contains("country,region or territory not supported")
}

/// Go zhipuImageRefusal（webp.go:35，#4732）：GLM 读不了的图。
fn zhipu_image_refusal(m: &str) -> bool {
    m.contains("必须传入file_id、file_url、file_data至少之一")
        || m.contains("图片输入格式")
        || m.contains("[1210][")
        || m.contains("[1214][")
}

/// Go shapeWords（fallback.go:2415）。
fn shape_words(m: &str) -> bool {
    if m.contains("failed to deserialize")
        || m.contains("does not match any of the expected tags")
        || m.contains("unknown_parameter")
        || m.contains("extra inputs are not permitted")
        || m.contains("extra fields are not permitted")
        || m.contains("additional properties are not allowed")
        || m.contains("schema exceeds the maximum nesting depth")
        || m.contains("schema exceeds the maximum depth")
        || m.contains("schema specified other fields alongside any_of")
        || m.contains("schema specified other fields alongside anyof")
        || m.contains("inferhub.001001005.400")
    {
        return true;
    }
    // unknown (item |content |input )?(type|variant|field|parameter)
    for pre in ["", "item ", "content ", "input "] {
        for kind in ["type", "variant", "field", "parameter"] {
            if m.contains(&format!("unknown {pre}{kind}")) {
                return true;
            }
        }
    }
    // unrecognized (request argument|field|parameter)
    for kind in ["request argument", "field", "parameter"] {
        if m.contains(&format!("unrecognized {kind}")) {
            return true;
        }
    }
    // schema[^"]{0,60}nesting depth
    if gap_then(m, "schema", 60, "nesting depth", |c| c != '"') {
        return true;
    }
    // function_declarations\[\d+\].parameters
    let mut from = 0;
    while let Some(pos) = m[from..].find("function_declarations[") {
        let at = from + pos + "function_declarations[".len();
        let mut d = at;
        while m.as_bytes().get(d).is_some_and(|b| b.is_ascii_digit()) {
            d += 1;
        }
        if d > at && m[d..].starts_with("].parameters") {
            return true;
        }
        from = at;
    }
    false
}

/// Go unsaidWords（fallback.go:2432，#2313）：Command Code 只给 trace_id 的
/// 拒答——行首（或引号/冒号后）`invalid request error trace_id: <hex16+>`。
fn unsaid_words(m: &str) -> bool {
    let needle = "invalid request error trace_id: ";
    let mut from = 0;
    while let Some(pos) = m[from..].find(needle) {
        let at = from + pos;
        // 前缀：串首、`"`、`\"` 或 `: `
        let head_ok = at == 0
            || m[..at].ends_with("\\\"")
            || m[..at].ends_with('"')
            || m[..at].ends_with(": ");
        if head_ok {
            let mut h = at + needle.len();
            while m.as_bytes().get(h).is_some_and(|b| b.is_ascii_hexdigit()) {
                h += 1;
            }
            if h >= at + needle.len() + 16 {
                // 结尾（Go `(\\?"|\s*$)`）：串尾、`"`、`\"`，或其后只剩空白。
                let tail_ok = match m[h..].chars().next() {
                    None => true,
                    Some('"') | Some('\\') => true,
                    _ => m[h..].chars().all(|c| c.is_whitespace()),
                };
                if tail_ok {
                    return true;
                }
            }
        }
        from = at + 1;
    }
    false
}

/// Go thinkingBackRefusal + reasoningBackWords（thinking_back.go）。
fn reasoning_back_refused(m: &str) -> bool {
    if m.contains("in the thinking mode must be passed back")
        && (m.contains("content[].thinking") || m.contains("reasoning_content"))
    {
        return true;
    }
    // \breasoning_content\b[^"]{0,40}\b(is missing|required|must be passed|…)
    let mut from = 0;
    while let Some(pos) = m[from..].find("reasoning_content") {
        let at = from + pos + "reasoning_content".len();
        for tail in ["is missing", "is required", "must be passed", "must be provided", "must be included"] {
            if bounded_from(m, at, 40, tail, |c| c != '"') {
                return true;
            }
        }
        from = at;
    }
    // \b(missing|required)\b[^"]{0,80}\breasoning_content\b
    for head in ["missing", "required"] {
        let mut f = 0;
        while let Some(pos) = m[f..].find(head) {
            let at = f + pos + head.len();
            if word_boundary(m, f + pos, at)
                && bounded_from(m, at, 80, "reasoning_content", |c| c != '"')
            {
                return true;
            }
            f = at;
        }
    }
    false
}

/// 图片词（imageLimitRefused 的名词表，Go `(?:images?|pictures?|photos?)\b`）。
const IMAGE_NOUNS: [&str; 6] = ["image", "images", "picture", "pictures", "photo", "photos"];

/// Go imageLimitRefused（fallback.go:2377）：图片尺寸/张数上限，400/413/422
/// 且不是窗口满。
fn image_limit_refused(status: u16, m: &str) -> bool {
    if !matches!(status, 400 | 413 | 422) || super::bodycap::window_full(status, m.as_bytes()) {
        return false;
    }
    image_size_limit(m) || image_count_limit(m)
}

/// Go imageSizeLimitWords（fallback.go:2352）四分支的有界扫描等价。
fn image_size_limit(m: &str) -> bool {
    // 1) 图片 ≤40 (larger than|too large|exceeds|exceeded|exceed|over) ≤30 数字+单位
    for noun in IMAGE_NOUNS {
        let mut from = 0;
        while let Some(pos) = m[from..].find(noun) {
            let at = from + pos + noun.len();
            if word_boundary(m, from + pos, at) {
                for verb in ["larger than", "too large", "exceeds", "exceeded", "exceed", "over"] {
                    if let Some(vend) = np_at(m, at, 40, verb) {
                        if let Some(nstart) = np_any(m, vend, 30) {
                            if size_unit_at(m, nstart) {
                                return true;
                            }
                        }
                    }
                }
            }
            from = at;
        }
    }
    // 2) (maximum|max) ≤30 图片 ≤25 (size|payload)
    for head in ["maximum", "max"] {
        let mut from = 0;
        while let Some(pos) = m[from..].find(head) {
            let at = from + pos + head.len();
            if word_boundary(m, from + pos, at) {
                for (nstart, nend) in np_word_positions(m, at, 30, &IMAGE_NOUNS) {
                    let _ = nstart;
                    if np_at(m, nend, 25, "size").is_some()
                        || np_at(m, nend, 25, "payload").is_some()
                    {
                        return true;
                    }
                }
            }
            from = at;
        }
    }
    // 3+4) 图片 ≤25 (size|payload|file size) ≤35 (limit|max|maximum) / ≤25 动词 ≤25 数字
    for noun in IMAGE_NOUNS {
        let mut from = 0;
        while let Some(pos) = m[from..].find(noun) {
            let at = from + pos + noun.len();
            if !word_boundary(m, from + pos, at) {
                from = at;
                continue;
            }
            for unit in ["size", "payload", "file size"] {
                if let Some(uend) = np_at(m, at, 25, unit) {
                    for tail in ["limit", "max", "maximum"] {
                        if np_at(m, uend, 35, tail).is_some() {
                            return true;
                        }
                    }
                    for verb in ["exceeds", "exceeded", "exceed", "over"] {
                        if let Some(vend) = np_at(m, uend, 25, verb) {
                            if let Some(nstart) = np_any(m, vend, 25) {
                                if size_unit_at(m, nstart) {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            from = at;
        }
    }
    false
}

/// Go imageCountLimitWords（fallback.go:2370，#10284）的分支等价。
fn image_count_limit(m: &str) -> bool {
    // 1) too many (new |total )?图片
    for mid in ["", "new ", "total "] {
        for noun in IMAGE_NOUNS {
            if m.contains(&format!("too many {mid}{noun}")) {
                return true;
            }
        }
    }
    // 2) (at most|up to|no more than|more than|over|exceeds|exceeded|exceed|max of|max|maximum) \d+ (\s+[a-z]+){0,3} 图片
    for head in [
        "at most",
        "up to",
        "no more than",
        "more than",
        "over",
        "exceeds",
        "exceeded",
        "exceed",
        "max of",
        "max",
        "maximum",
    ] {
        let mut from = 0;
        while let Some(pos) = m[from..].find(head) {
            let at = from + pos + head.len();
            if m.as_bytes().get(at) == Some(&b' ') {
                let mut d = at + 1;
                while m.as_bytes().get(d).is_some_and(|b| b.is_ascii_digit()) {
                    d += 1;
                }
                if d > at + 1 {
                    // \s+([a-z]+\s+){0,3} 图片：跳空白，至多三段小写词再跳空白
                    let mut w = d;
                    let skip_ws = |w: &mut usize| {
                        while matches!(m.as_bytes().get(*w), Some(b' ' | b'\t')) {
                            *w += 1;
                        }
                    };
                    skip_ws(&mut w);
                    for _ in 0..4 {
                        if IMAGE_NOUNS.iter().any(|n| m[w..].starts_with(n)) {
                            return true;
                        }
                        let start = w;
                        while m.as_bytes().get(w).is_some_and(|b| b.is_ascii_lowercase()) {
                            w += 1;
                        }
                        if w == start {
                            break;
                        }
                        skip_ws(&mut w);
                    }
                }
            }
            from = at;
        }
    }
    // 3) (maximum|max) (number of )?图片 (per …|count|limit|is|allowed|supported)
    for head in ["maximum", "max"] {
        for mid in ["", "number of "] {
            for noun in IMAGE_NOUNS {
                let stem = format!("{head} {mid}{noun} ");
                let mut from = 0;
                while let Some(pos) = m[from..].find(&stem) {
                    let at = from + pos + stem.len();
                    for tail in [
                        "per request",
                        "per message",
                        "per turn",
                        "per prompt",
                        "count",
                        "limit",
                        "is",
                        "allowed",
                        "supported",
                    ] {
                        if m[at..].starts_with(tail) {
                            return true;
                        }
                    }
                    from = at;
                }
            }
        }
    }
    // 4/5/6) 图片 ≤30 (count|number) ≤25 (limit|max…) / 图片 ≤30 动词 ≤25 max ≤20 (count|number|limit)
    for noun in IMAGE_NOUNS {
        let mut from = 0;
        while let Some(pos) = m[from..].find(noun) {
            let at = from + pos + noun.len();
            if word_boundary(m, from + pos, at) {
                for unit in ["count", "number"] {
                    if let Some(uend) = np_at(m, at, 30, unit) {
                        for tail in ["limit", "max", "maximum", "exceeds", "exceeded", "exceed", "over"] {
                            if np_at(m, uend, 25, tail).is_some() {
                                return true;
                            }
                        }
                    }
                }
                for verb in ["exceeds", "exceeded", "exceed", "over"] {
                    if let Some(vend) = np_at(m, at, 30, verb) {
                        if let Some(mend) = np_at(m, vend, 25, "max").or_else(|| np_at(m, vend, 25, "maximum")) {
                            for tail in ["count", "number", "limit"] {
                                if np_at(m, mend, 20, tail).is_some() {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            from = at;
        }
    }
    // 6b) (number|count) of 图片 ≤30 (exceeds|…|too high|too large|too many)
    for head in ["number", "count"] {
        for noun in IMAGE_NOUNS {
            let stem = format!("{head} of {noun}");
            let mut from = 0;
            while let Some(pos) = m[from..].find(&stem) {
                let at = from + pos + stem.len();
                for tail in [
                    "exceeds",
                    "exceeded",
                    "exceed",
                    "over",
                    "limit",
                    "max",
                    "maximum",
                    "too high",
                    "too large",
                    "too many",
                ] {
                    if np_at(m, at, 30, tail).is_some() {
                        return true;
                    }
                }
                from = at;
            }
        }
    }
    // 7) 中文：图片(数量|个数|张数) ≤20 (超过|超出|过多|最多|上限|限制)；最多 ≤12 数字 张?图片
    for unit in ["数量", "个数", "张数"] {
        let stem = format!("图片{unit}");
        let mut from = 0;
        while let Some(pos) = m[from..].find(&stem) {
            let at = from + pos + stem.len();
            for tail in ["超过", "超出", "过多", "最多", "上限", "限制"] {
                if cn_gap_then(m, at, 20, tail) {
                    return true;
                }
            }
            from = at;
        }
    }
    {
        let mut from = 0;
        while let Some(pos) = m[from..].find("最多") {
            let at = from + pos + "最多".len();
            let mut c = at;
            let mut used = 0;
            while used <= 12 {
                if m[c..].starts_with("图片") {
                    return true;
                }
                if m[c..].starts_with("张图片") {
                    return true;
                }
                match m[c..].chars().next() {
                    Some(ch) if !"。！？.!?\r\n".contains(ch) => {
                        c += ch.len_utf8();
                        used += 1;
                    }
                    _ => break,
                }
            }
            from = at;
        }
    }
    false
}

// ---------------------------------------------------------------------------
// 词表小工具
// ---------------------------------------------------------------------------

/// `head` 串内位置 `[start, end)` 前后都是词边界（词 = [0-9a-z_]）。
fn word_boundary(m: &str, start: usize, end: usize) -> bool {
    let before = m[..start]
        .chars()
        .next_back()
        .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
    let after = m[end..]
        .chars()
        .next()
        .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
    before && after
}

/// 从 `at` 起，跳过至多 `gap` 个满足 `ok` 的字符后 `needle` 起头（Go
/// `head[^X]{0,gap}needle` 的等价；每一步字符要么继续跳要么停）。
fn bounded_from(m: &str, at: usize, gap: usize, needle: &str, ok: impl Fn(char) -> bool) -> bool {
    let mut cursor = at;
    let mut used = 0usize;
    loop {
        if m[cursor..].starts_with(needle) {
            return true;
        }
        if used >= gap {
            return false;
        }
        match m[cursor..].chars().next() {
            Some(ch) if ok(ch) => {
                cursor += ch.len_utf8();
                used += 1;
            }
            _ => return false,
        }
    }
}

/// `gap_then` 的泛化（head 已定位，只查后半段）。词表内部用
/// [`bounded_from`]，这个别名留给 `schema[^"]{0,60}nesting depth` 一类。
fn gap_then(m: &str, head: &str, gap: usize, tail: &str, ok: impl Fn(char) -> bool + Copy) -> bool {
    let mut from = 0;
    while let Some(pos) = m[from..].find(head) {
        if bounded_from(m, from + pos + head.len(), gap, tail, ok) {
            return true;
        }
        from = from + pos + 1;
    }
    false
}

/// Go `[^.!?\r\n]{0,gap}`：跳过至多 `gap` 个非句读字符后 `needle` 起头，
/// 命中返回 needle 结尾的下标。
fn np_at(m: &str, at: usize, gap: usize, needle: &str) -> Option<usize> {
    let mut cursor = at;
    let mut used = 0usize;
    loop {
        if m[cursor..].starts_with(needle) {
            return Some(cursor + needle.len());
        }
        if used >= gap {
            return None;
        }
        match m[cursor..].chars().next() {
            Some(ch) if !".!?\r\n".contains(ch) => {
                cursor += ch.len_utf8();
                used += 1;
            }
            _ => return None,
        }
    }
}

/// [`np_at`] 的多词版：gap 内每个 `words` 起头位置（start, end），按位置序。
fn np_word_positions(m: &str, at: usize, gap: usize, words: &[&str]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut cursor = at;
    let mut used = 0usize;
    loop {
        for w in words {
            if m[cursor..].starts_with(w) {
                out.push((cursor, cursor + w.len()));
            }
        }
        if used >= gap {
            return out;
        }
        match m[cursor..].chars().next() {
            Some(ch) if !".!?\r\n".contains(ch) => {
                cursor += ch.len_utf8();
                used += 1;
            }
            _ => return out,
        }
    }
}

/// 从 `at` 起（≤gap 非句读内）出现的第一个 ASCII 数字位置。
fn np_any(m: &str, at: usize, gap: usize) -> Option<usize> {
    let mut cursor = at;
    let mut used = 0usize;
    loop {
        if m.as_bytes().get(cursor).is_some_and(|b| b.is_ascii_digit()) {
            return Some(cursor);
        }
        if used >= gap {
            return None;
        }
        match m[cursor..].chars().next() {
            Some(ch) if !".!?\r\n".contains(ch) => {
                cursor += ch.len_utf8();
                used += 1;
            }
            _ => return None,
        }
    }
}

/// `\d+(\.\d+)?\s*(bytes?|b|[kmgt]i?b|kilobytes?|megabytes?|gigabytes?)\b`
/// 在数字起点 `at` 处。
fn size_unit_at(m: &str, at: usize) -> bool {
    let mut d = at;
    while m.as_bytes().get(d).is_some_and(|b| b.is_ascii_digit()) {
        d += 1;
    }
    if d == at {
        return false;
    }
    if m.as_bytes().get(d) == Some(&b'.') && m.as_bytes().get(d + 1).is_some_and(|b| b.is_ascii_digit()) {
        d += 1;
        while m.as_bytes().get(d).is_some_and(|b| b.is_ascii_digit()) {
            d += 1;
        }
    }
    while matches!(m.as_bytes().get(d), Some(b' ' | b'\t')) {
        d += 1;
    }
    const UNITS: [&str; 13] = [
        "kilobytes", "megabytes", "gigabytes", "kib", "mib", "gib", "tib", "kb", "mb", "gb", "tb", "bytes", "b",
    ];
    for unit in UNITS {
        if m[d..].starts_with(unit) {
            let end = d + unit.len();
            let boundary = m[end..]
                .chars()
                .next()
                .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
            if boundary {
                return true;
            }
        }
    }
    false
}

/// 中文有界扫描：`at` 起跳过至多 `gap` 个非句读字符后 `tail` 起头。
fn cn_gap_then(m: &str, at: usize, gap: usize, tail: &str) -> bool {
    let mut cursor = at;
    let mut used = 0usize;
    loop {
        if m[cursor..].starts_with(tail) {
            return true;
        }
        if used >= gap {
            return false;
        }
        match m[cursor..].chars().next() {
            Some(ch) if !"。！？.!?\r\n".contains(ch) => {
                cursor += ch.len_utf8();
                used += 1;
            }
            _ => return false,
        }
    }
}

/// 网关层入口：从 store 快照 groups/providers（锁内只克隆，锁外解析，目录
/// 联网也在锁外），算出出站候选表。**休息中的候选被跳过；全在休息则无视
/// 照发**（Go restingUntil 查询的同款兜底）——2026-12-16 起这条也罩住
/// responses/messages 翻译路径的 `groups::drive`（chat.rs:1795-1798 注释
/// 自述的欠账收口：此前只有 chat 直通循环查休息表）。
pub fn plan_for(gw: &super::Gateway, asked: &str) -> Vec<Candidate> {
    let (groups, providers) = {
        let Ok(store) = gw.store.lock() else {
            return Vec::new();
        };
        (store.groups().to_vec(), store.providers().to_vec())
    };
    let known = |id: &str| gw.catalog.knows(&providers, id);
    let ids = || -> Vec<String> {
        providers
            .iter()
            .flat_map(|p| {
                gw.catalog
                    .listed(p)
                    .into_iter()
                    .map(move |row| format!("{}/{}", p.id, row.id))
            })
            .collect()
    };
    let cands = plan_with(
        &groups,
        &providers,
        asked,
        &PlanCtx {
            has_model: &known,
            catalog_ids: &ids,
        },
    );
    let live: Vec<Candidate> = cands
        .iter()
        .filter(|c| !super::chat::resting(&c.provider, &c.model))
        .cloned()
        .collect();
    if live.is_empty() {
        cands
    } else {
        live
    }
}

/// 按候选的成员强度改写请求体（Go `withEffort`）：每个候选各算各的——
/// 失败转移到下一个成员时它带的是自己的固定强度，不是首发成员的。
pub fn body_for(
    gw: &super::Gateway,
    proto: super::effort::Proto,
    cand: &Candidate,
    body: &[u8],
) -> Vec<u8> {
    if cand.levels.is_empty() {
        return body.to_vec();
    }
    let model_levels = gw.catalog.levels_of(&cand.provider, &cand.model);
    super::effort::apply(proto, body, &cand.levels, &model_levels).unwrap_or_else(|| body.to_vec())
}

#[cfg(test)]
mod tests {
    use super::super::store::{Group, Provider, ProvidersFile};
    use super::*;
    use serde_json::json;

    fn grp(id: &str, members: &[&str]) -> Group {
        Group {
            id: id.to_string(),
            name: id.to_string(),
            members: members.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        }
    }

    fn grp_named(id: &str, name: &str, members: &[&str]) -> Group {
        Group {
            name: name.to_string(),
            ..grp(id, members)
        }
    }

    fn with_extra(mut g: Group, key: &str, value: serde_json::Value) -> Group {
        g.extra.insert(key.to_string(), value);
        g
    }

    fn prv(id: &str) -> Provider {
        Provider {
            id: id.to_string(),
            name: id.to_string(),
            ..Default::default()
        }
    }

    fn no_model(_: &str) -> bool {
        false
    }

    /// 测试用 ctx：目录里有给定的 id 列表。
    fn plan(
        groups: &[Group],
        providers: &[Provider],
        asked: &str,
        ids: &[&str],
    ) -> Vec<(String, String)> {
        let owned: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
        let listing = || owned.clone();
        let ctx = PlanCtx {
            has_model: &no_model,
            catalog_ids: &listing,
        };
        plan_with(groups, providers, asked, &ctx)
            .into_iter()
            .map(|c| (c.provider, c.model))
            .collect()
    }

    fn pm(p: &str, m: &str) -> (String, String) {
        (p.to_string(), m.to_string())
    }

    #[test]
    fn passthrough() {
        let ps = [prv("openai")];
        assert_eq!(
            resolve(&[], &ps, "openai/gpt-6"),
            Some(("openai".into(), "gpt-6".into()))
        );
        // 多段斜杠：首段是来源，其余整体是模型名（openrouter 形态）。
        assert_eq!(
            resolve(&[], &ps, "openai/org/gpt-x"),
            Some(("openai".into(), "org/gpt-x".into()))
        );
        // 来源不存在 → None（模型存在性不查，但来源要确认）。
        assert_eq!(resolve(&[], &ps, "nope/m"), None);
        assert_eq!(resolve(&[], &[], "openai/gpt-6"), None);
    }

    #[test]
    fn group_by_id() {
        let gs = [grp("fast", &["p1/m1", "p2/m2"])];
        let ps = [prv("p1"), prv("p2")];
        // 前缀形态与裸 id 形态都命中；无 pick 取首成员。
        assert_eq!(
            resolve(&gs, &ps, "group/fast"),
            Some(("p1".into(), "m1".into()))
        );
        assert_eq!(resolve(&gs, &ps, "fast"), Some(("p1".into(), "m1".into())));
        // 未知组 → None。
        assert_eq!(resolve(&gs, &ps, "group/other"), None);
    }

    #[test]
    fn group_by_name() {
        let gs = [grp_named("ds", "DS Flash", &["p1/m1", "p2/m2"])];
        let ps = [prv("p1"), prv("p2")];
        // agent 把组名直接填进模型字段（ZCode 模型栏）的形态。
        assert_eq!(
            resolve(&gs, &ps, "DS Flash"),
            Some(("p1".into(), "m1".into()))
        );
        // group/<name> 也认（store.group() 同款 id-or-name 谓词）。
        assert_eq!(
            resolve(&gs, &ps, "group/DS Flash"),
            Some(("p1".into(), "m1".into()))
        );
    }

    #[test]
    fn manual_pick_wins_and_smart_ignores_it() {
        let ps = [prv("p1"), prv("p2")];
        let mut g = grp("g", &["p1/m1", "p2/m2"]);
        g.pick = "p2/m2".into();
        // 没写 routing = Smart：pick 只是留着给以后切 manual（Go 语义），
        // 列表序 + 失败转移。
        assert_eq!(
            plan(&[g.clone()], &ps, "group/g", &[]),
            vec![pm("p1", "m1"), pm("p2", "m2")]
        );
        // manual：只发 pick，没有后备。
        g.routing = "manual".into();
        assert_eq!(
            plan(&[g.clone()], &ps, "group/g", &[]),
            vec![pm("p2", "m2")]
        );
        assert_eq!(
            resolve(&[g], &ps, "group/g"),
            Some(("p2".into(), "m2".into()))
        );
        // pick 漂移（不在 members，手改文件才会出现）→ 回落首成员，
        // Go Picked() 同款。
        let mut bad = grp("b", &["p1/m1"]);
        bad.routing = "manual".into();
        bad.pick = "gone/m".into();
        assert_eq!(
            resolve(&[bad], &ps, "group/b"),
            Some(("p1".into(), "m1".into()))
        );
    }

    #[test]
    fn ordered_group_lists_every_member_in_order() {
        let ps = [prv("p1"), prv("p2"), prv("p3")];
        let mut g = grp("g", &["p1/a", "p2/b", "p3/c"]);
        g.routing = "order".into();
        assert_eq!(
            plan(&[g], &ps, "g", &[]),
            vec![pm("p1", "a"), pm("p2", "b"), pm("p3", "c")]
        );
        // 来源不存在的成员被跳过，不卡住整条链。
        let g = grp("h", &["gone/x", "p2/b"]);
        assert_eq!(plan(&[g], &ps, "h", &[]), vec![pm("p2", "b")]);
    }

    #[test]
    fn off_members_are_skipped_but_manual_pick_is_not_filtered() {
        let ps = [prv("p1"), prv("p2")];
        let g = with_extra(grp("g", &["p1/a", "p2/b"]), "off", json!(["p1/a"]));
        assert_eq!(plan(&[g], &ps, "g", &[]), vec![pm("p2", "b")]);
    }

    #[test]
    fn weighted_group_is_smooth_and_proportional() {
        let ps = [prv("p1"), prv("p2")];
        let mut g = grp("wgt-test", &["p1/a", "p2/b"]);
        g.routing = "weight".into();
        let g = with_extra(g, "weights", json!({ "p1/a": 3 }));
        let gs = [g];
        let heads: Vec<String> = (0..8)
            .map(|_| plan(&gs, &ps, "wgt-test", &[])[0].0.clone())
            .collect();
        // 3:1 → 8 次里 6 个 p1、2 个 p2，且 p2 不连发（平滑）。
        assert_eq!(heads.iter().filter(|h| *h == "p1").count(), 6);
        assert_eq!(heads.iter().filter(|h| *h == "p2").count(), 2);
        assert!(!heads.windows(2).any(|w| w[0] == "p2" && w[1] == "p2"));
        // 首发之外，另一个成员仍在后备里。
        assert_eq!(plan(&gs, &ps, "wgt-test", &[]).len(), 2);
        // 只看不推进的旧入口不动轮转点。
        let before = resolve(&gs, &ps, "wgt-test");
        let after = resolve(&gs, &ps, "wgt-test");
        assert_eq!(before, after);
    }

    #[test]
    fn rotate_group_moves_the_start() {
        let ps = [prv("p1"), prv("p2"), prv("p3")];
        let mut g = grp("rot-test", &["p1/a", "p2/b", "p3/c"]);
        g.routing = "rotate".into();
        let gs = [g];
        let heads: Vec<String> = (0..4)
            .map(|_| plan(&gs, &ps, "rot-test", &[])[0].0.clone())
            .collect();
        assert_eq!(heads, vec!["p1", "p2", "p3", "p1"]);
    }

    #[test]
    fn nested_groups_expand_in_order_up_to_max_nest() {
        let ps = [prv("p1"), prv("p2")];
        // 外组：先内组（自己的两个成员），再 p1/z。
        let gs = [
            grp("outer", &["group/inner", "p1/z"]),
            grp("inner", &["p2/m2", "p2/m3"]),
        ];
        assert_eq!(
            plan(&gs, &ps, "group/outer", &[]),
            vec![pm("p2", "m2"), pm("p2", "m3"), pm("p1", "z")]
        );
        // 多层（Go maxNest=8，旧版只展一层）。
        let deep = [
            grp("a", &["group/b"]),
            grp("b", &["group/c"]),
            grp("c", &["p2/m2"]),
        ];
        assert_eq!(
            resolve(&deep, &ps, "group/a"),
            Some(("p2".into(), "m2".into()))
        );
        // 超过 8 层：被截断，不死循环。
        let mut chain: Vec<Group> = (0..12)
            .map(|i| grp(&format!("n{i}"), &[&format!("group/n{}", i + 1)]))
            .collect();
        chain.push(grp("n12", &["p2/deep"]));
        assert!(plan(&chain, &ps, "group/n0", &[]).is_empty());
        // 8 层以内可达。
        let mut ok: Vec<Group> = (0..8)
            .map(|i| grp(&format!("k{i}"), &[&format!("group/k{}", i + 1)]))
            .collect();
        ok.push(grp("k8", &["p2/deep"]));
        assert_eq!(plan(&ok, &ps, "group/k0", &[]), vec![pm("p2", "deep")]);
    }

    #[test]
    fn cycle_cuts_off() {
        let ps = [prv("p1"), prv("p2")];
        // a 引 b 引 a：不死循环，闭合处剪掉 → 无候选。
        let gs = [grp("a", &["group/b"]), grp("b", &["group/a"])];
        assert_eq!(resolve(&gs, &ps, "group/a"), None);
        assert_eq!(resolve(&gs, &ps, "group/b"), None);
        // 自引：只剪掉自引那一条，其余成员照常。
        let self_ref = [grp("s", &["group/s", "p1/m1"])];
        assert_eq!(
            resolve(&self_ref, &ps, "group/s"),
            Some(("p1".into(), "m1".into()))
        );
        // 环里夹着真成员：环不挡路。
        let mixed = [
            grp("x", &["group/y", "p1/m1"]),
            grp("y", &["group/x", "p2/m2"]),
        ];
        assert_eq!(
            plan(&mixed, &ps, "group/x", &[]),
            vec![pm("p2", "m2"), pm("p1", "m1")]
        );
    }

    #[test]
    fn disabled_group_is_refused_and_skipped_when_nested() {
        let ps = [prv("p1"), prv("p2")];
        let off = with_extra(grp("off", &["p1/a"]), "disabled", json!(true));
        let outer = grp("outer", &["group/off", "p2/b"]);
        let gs = [off, outer];
        assert!(plan(&gs, &ps, "group/off", &[]).is_empty());
        assert_eq!(plan(&gs, &ps, "group/outer", &[]), vec![pm("p2", "b")]);
    }

    #[test]
    fn match_glob_adds_catalog_models_after_named() {
        let ps = [prv("openrouter"), prv("p1")];
        let g = with_extra(
            grp("free", &["p1/own"]),
            "match",
            json!(["openrouter/*:free"]),
        );
        let ids = [
            "openrouter/a:free",
            "openrouter/b:paid",
            "openrouter/c:FREE",
            "p1/own",
        ];
        assert_eq!(
            plan(&[g], &ps, "group/free", &ids),
            vec![
                pm("p1", "own"),
                pm("openrouter", "a:free"),
                pm("openrouter", "c:FREE")
            ]
        );
        // 已命名成员不被 match 再加一次；re: 正则暂不支持（不命中）。
        let g = with_extra(
            grp("g", &["openrouter/a:free"]),
            "match",
            json!(["openrouter/*", "re:.*"]),
        );
        let got = plan(&[g], &ps, "group/g", &["openrouter/a:free", "openrouter/z"]);
        assert_eq!(got, vec![pm("openrouter", "a:free"), pm("openrouter", "z")]);
        // 没写 match 的组不会去碰目录。
        let boom = || -> Vec<String> { panic!("catalog must not be asked") };
        let ctx = PlanCtx {
            has_model: &no_model,
            catalog_ids: &boom,
        };
        let _ = plan_with(&[grp("plain", &["p1/x"])], &ps, "plain", &ctx);
    }

    #[test]
    fn glob_semantics() {
        assert!(glob_match(
            "openrouter/*:free",
            "openrouter/meta/llama:free"
        ));
        assert!(glob_match("*-free", "x/y-FREE"));
        assert!(glob_match("a*b*c", "aXXbYYc"));
        assert!(!glob_match("a*b*c", "aXXcYYb"));
        assert!(!glob_match("openrouter/*:free", "openrouter/x:paid"));
        assert!(!glob_match("no-star", "no-star"));
    }

    #[test]
    fn former_names_still_route() {
        let ps = [prv("p1")];
        let mut renamed = grp("new-id", &["p1/m"]);
        renamed.former = vec!["old-id".into()];
        let gs = [renamed];
        assert_eq!(
            resolve(&gs, &ps, "group/old-id"),
            Some(("p1".into(), "m".into()))
        );
        assert_eq!(resolve(&gs, &ps, "old-id"), Some(("p1".into(), "m".into())));
        // 别的组占了这个 id 之后，旧名归新主人（精确命中先于谱系）。
        let gs = [gs[0].clone(), grp("old-id", &["p1/other"])];
        assert_eq!(
            resolve(&gs, &ps, "old-id"),
            Some(("p1".into(), "other".into()))
        );
    }

    #[test]
    fn peel_marks() {
        assert_eq!(peel_mark(" m[1m] "), "m");
        assert_eq!(peel_mark("m[xhigh]"), "m");
        // effort 大小写不敏感。
        assert_eq!(peel_mark("m[XHigh]"), "m");
        assert_eq!(peel_mark("m[MAX]"), "m");
        // 七档全表（上游 MemberEfforts 含 none/minimal——translate.rs 同表）。
        assert_eq!(peel_mark("m[none]"), "m");
        assert_eq!(peel_mark("m[minimal]"), "m");
        // 未知后缀不剥；[1m] 本身大小写敏感（Go TrimSuffix 同款）。
        assert_eq!(peel_mark("m[banana]"), "m[banana]");
        assert_eq!(peel_mark("m[1M]"), "m[1M]");
        // 整串方括号（首位）不是标记。
        assert_eq!(peel_mark("[xhigh]"), "[xhigh]");
        // 只剥最后一个、且只剥一层。
        assert_eq!(peel_mark("m[1m][xhigh]"), "m[1m]");
        assert_eq!(peel_mark("m[a][high]"), "m[a]");
        // 没闭合 / 没方括号 / 空串。
        assert_eq!(peel_mark("m[x"), "m[x");
        assert_eq!(peel_mark("m"), "m");
        assert_eq!(peel_mark(""), "");
        // 多字节正文不踩 char boundary。
        assert_eq!(peel_mark("模型[high]"), "模型");
    }

    #[test]
    fn peel_then_group() {
        let gs = [grp_named("ds-flash", "DS Flash", &["p1/m1"])];
        let ps = [prv("p1")];
        assert_eq!(
            resolve(&gs, &ps, "group/ds-flash[xhigh]"),
            Some(("p1".into(), "m1".into()))
        );
        assert_eq!(
            resolve(&gs, &ps, " DS Flash[1m] "),
            Some(("p1".into(), "m1".into()))
        );
        // 直通形态同样先剥。
        assert_eq!(
            resolve(&gs, &ps, "p1/m1[1m]"),
            Some(("p1".into(), "m1".into()))
        );
    }

    #[test]
    fn member_effort_suffix_is_stripped_not_sent_to_vendor() {
        // 用户机上真实存在的 codex 别名组形态：成员末尾 `:max` / `:xhigh`
        // 是固定强度，厂商只该看到裸模型（ollama 的 `:1017` tag 保留）。
        let ps = [prv("source-73800e7663517058"), prv("codex")];
        let gs = [
            grp(
                "gpt-6.1-terra",
                &["source-73800e7663517058/deepseek-v4.1-flash:1017:max"],
            ),
            grp("gpt-6.1-sol", &["codex/gpt-6-luna:xhigh"]),
        ];
        let got = resolve_with(&gs, &ps, "gpt-6.1-terra", &|_| false).unwrap();
        assert_eq!(
            got,
            (
                "source-73800e7663517058".into(),
                "deepseek-v4.1-flash:1017".into(),
                vec!["max".to_string()]
            )
        );
        // 旧入口同样不再把强度发给厂商
        assert_eq!(
            resolve(&gs, &ps, "gpt-6.1-sol"),
            Some(("codex".into(), "gpt-6-luna".into()))
        );
        // 整串是来源已知模型 → 不拆
        let known = |id: &str| id == "codex/gpt-6-luna:xhigh";
        assert_eq!(
            resolve_with(&gs, &ps, "gpt-6.1-sol", &known).unwrap().1,
            "gpt-6-luna:xhigh"
        );
    }

    #[test]
    fn candidate_keeps_fast_and_account_for_codex() {
        let ps = [prv("codex")];
        let gs = [grp("g", &["codex/gpt-6:high:fast#work"])];
        let ctx = PlanCtx {
            has_model: &no_model,
            catalog_ids: &|| Vec::new(),
        };
        let c = &plan_with(&gs, &ps, "g", &ctx)[0];
        assert_eq!(c.model, "gpt-6");
        assert_eq!(c.levels, vec!["high"]);
        assert!(c.fast);
        assert_eq!(c.account.as_deref(), Some("work"));
    }

    #[test]
    fn edges() {
        let ps = [prv("p1")];
        // 空成员组 / 空串 / 裸 "group/" / provider/model 空段。
        assert_eq!(resolve(&[grp("empty", &[])], &ps, "group/empty"), None);
        assert_eq!(resolve(&[], &ps, ""), None);
        assert_eq!(resolve(&[], &ps, "group/"), None);
        assert_eq!(resolve(&[], &ps, "p1/"), None);
        assert_eq!(resolve(&[], &ps, "/m"), None);
        // 组成员指向不存在的来源 → None。
        assert_eq!(resolve(&[grp("g", &["dead/m"])], &ps, "group/g"), None);
    }

    fn cand(p: &str) -> Candidate {
        Candidate {
            provider: p.into(),
            model: "m".into(),
            ..Default::default()
        }
    }

    fn reply_status(r: &Reply) -> u16 {
        match r {
            Reply::Json { status, .. } | Reply::Stream { status, .. } => *status,
        }
    }

    #[test]
    fn drive_fails_over_until_done_and_returns_last_error() {
        let cands = [cand("a"), cand("b"), cand("c")];
        let mut asked = Vec::new();
        let r = drive(&cands, |c| {
            asked.push(c.provider.clone());
            if c.provider == "c" {
                Attempt::Done(Reply::json(200, &json!({"ok": true})))
            } else {
                Attempt::Retry(Reply::error(503, "down"))
            }
        });
        assert_eq!(asked, vec!["a", "b", "c"]);
        assert_eq!(reply_status(&r), 200);
        // 全挂：最后一个成员的错误交给 agent。
        let r = drive(&cands, |c| {
            Attempt::Retry(Reply::error(
                if c.provider == "c" { 502 } else { 503 },
                "down",
            ))
        });
        assert_eq!(reply_status(&r), 502);
        // 终局即停：不再问后面的成员。
        let mut n = 0;
        let _ = drive(&cands, |_| {
            n += 1;
            Attempt::Done(Reply::error(400, "bad request"))
        });
        assert_eq!(n, 1);
        assert_eq!(reply_status(&drive(&[], |_| unreachable!())), 404);
    }

    #[test]
    fn retryable_matches_go_status_classes() {
        for s in [401u16, 402, 403, 404, 408, 429, 500, 502, 503, 529] {
            assert!(retryable(s, br#"{"error":"x"}"#), "{s} should fail over");
        }
        for s in [200u16, 201, 400, 405, 409, 413, 422] {
            assert!(
                !retryable(s, br#"{"error":"bad parameter"}"#),
                "{s} should not fail over"
            );
        }
        // 400/422 只有措辞说明「这个成员不行」才换。
        assert!(retryable(
            400,
            br#"{"error":{"message":"You exceeded your current quota"}}"#
        ));
        assert!(retryable(
            400,
            br#"{"error":{"message":"The model `x` does not exist"}}"#
        ));
        assert!(retryable(422, br#"{"detail":"model_not_found"}"#));
        // 会话超窗在每个成员上一样长：不换。
        assert!(!retryable(
            400,
            b"This model's maximum context length is 8192 tokens"
        ));
        assert!(!retryable(400, b"prompt is too long"));
    }

    // ----- 2026-12-16 retryable 词表大扩（Go fallback.go:2665 现版家族） -----

    #[test]
    fn status_451_fails_over_on_any_body() {
        // e95bab751：451 任意体（legalRefused）。
        assert!(retryable(451, b""));
        assert!(retryable(451, br#"{"error":"censorship_blocked"}"#));
        assert!(retryable(451, b"<html>blocked</html>"));
    }

    #[test]
    fn body_arrival_timeout_is_retryable() {
        // f90e23b7b：Command Code 的上传超时（code/message 精确对）。
        assert!(retryable(
            400,
            br#"{"error":{"code":"invalid_request","message":"The request body did not arrive in time."}}"#
        ));
        // 消息不同 / 状态不同都不算。
        assert!(!retryable(
            400,
            br#"{"error":{"code":"invalid_request","message":"The request body arrived late."}}"#
        ));
        assert!(!retryable(
            422,
            br#"{"error":{"code":"invalid_request","message":"The request body did not arrive in time."}}"#
        ));
    }

    #[test]
    fn retired_models_fail_over() {
        // Go retiredWords：OpenCode Zen 410 / OpenAI deprecated。
        assert!(retryable(
            410,
            br#"{"type":"error","error":{"type":"ModelDeprecated","message":"Model exo-free has been deprecated."}}"#
        ));
        assert!(retryable(
            400,
            b"The model `gpt-4-turbo-2024` has been deprecated."
        ));
        assert!(retryable(404, b"model x was retired"));
        assert!(retryable(422, b"model y is now discontinued"));
        assert!(retryable(400, b"model_z is sunset"));
        // 带 quota 词的不算退役（Go：Not when it also says quota or credit）——
        // 词表层直接断言（retryable 的 400 分支随后仍会被 quota 词换人）。
        let words = super::super::bodycap::error_words(b"model quota model has been deprecated");
        assert!(model_retired(&words));
        assert!(!model_retired(&super::super::bodycap::error_words(b"quota only, no retired talk")));
        // 退役词不在 400/404/410/422 上不触发（409 保持不换）。
        assert!(!retryable(409, b"model has been deprecated"));
    }

    #[test]
    fn edge_blocked_firewall_pages_fail_over() {
        // provider.EdgeBlocked：405 防火墙页（Alibaba Cloud）、Cloudflare、
        // error code: 1005-1009/1010-1012/1020。
        assert!(retryable(405, b"request has been blocked due to unusual activity"));
        assert!(retryable(403, br#"see https://errors.aliyun.com"#));
        assert!(retryable(403, b"you have been blocked"));
        assert!(retryable(503, b"used cloudflare to restrict access"));
        assert!(retryable(405, b"error code: 1006, visit the url"));
        assert!(retryable(405, b"error code: 1020"));
        // 边界：1004 / 1013 / 1021 不在表里。
        assert!(!retryable(405, b"error code: 1004"));
        assert!(!retryable(405, b"error code: 1013"));
        assert!(!retryable(405, b"error code: 1021"));
        // 1020x 有边界要求。
        assert!(!retryable(405, b"error code: 10200"));
    }

    #[test]
    fn restricted_accounts_fail_over_on_any_4xx() {
        // 36b76f775 / routing.go:978：ZCode 3012、WorkBuddy 11140。
        assert!(retryable(
            405,
            b"ZCode's risk control blocked this account for unusual activity (code 3012)"
        ));
        assert!(retryable(
            400,
            br#"{"error":{"message":"Your account has been restricted due to unusual activity","code":11140}}"#
        ));
        assert!(retryable(403, "账号存在异常行为，请联系客服".as_bytes()));
    }

    #[test]
    fn image_limit_refusals_fail_over() {
        // cff339b99 / #7870 / #10284：图片尺寸与张数上限（400/413/422）。
        assert!(retryable(413, b"images larger than 10 MB are not accepted"));
        assert!(retryable(
            400,
            b"maximum allowed image size is 3.5 MB"
        ));
        assert!(retryable(
            400,
            b"The maximum image size is 20 MB per image"
        ));
        assert!(retryable(
            422,
            b"image payload limit exceeded for this member"
        ));
        assert!(retryable(400, b"too many images in the request"));
        assert!(retryable(
            400,
            b"You can send at most 16 new images per request"
        ));
        assert!(retryable(
            429,
            b"maximum number of images per request is 16"
        ));
        assert!(retryable(400, "图片数量超过上限".as_bytes()));
        assert!(retryable(400, "最多 16 张图片".as_bytes()));
        // 窗口满的图片措辞不算（tooLong 优先）。
        assert!(!retryable(
            400,
            b"prompt is too long; the images exceed the context"
        ));
    }

    #[test]
    fn credit_refusals_without_quota_words_fail_over_on_4xx() {
        // f3cfb5d91（#4095）：400 里积分措辞但无 quota 词——另一个账号有余额。
        assert!(retryable(
            400,
            "您的可用积分已不足，请通过「充值」通道补充积分".as_bytes()
        ));
        assert!(retryable(403, b"insufficient credit balance"));
        // 有 quota 词的不是 credit（Go failQuota 走 429/自身的路）。
        assert!(!retryable(
            405,
            b"quota exceeded and credit balance is low"
        ));
    }

    #[test]
    fn claude_off_accounts_fail_over() {
        // routing.go:1010（Ramon317317）：400 的组织停用也要换人。
        assert!(retryable(
            400,
            br#"{"type":"error","error":{"type":"invalid_request_error","message":"This organization has been disabled."}}"#
        ));
        assert!(retryable(
            403,
            b"Your account is on hold and can't use Claude Code."
        ));
        assert!(retryable(
            403,
            "Your account can’t receive replies from Claude right now".as_bytes()
        ));
        assert!(retryable(
            403,
            b"account cannot receive responses from Claude"
        ));
        assert!(!retryable(400, b"organization has moved"));
    }

    #[test]
    fn refused_prompt_words_fail_over_on_any_4xx() {
        // fallback.go:2347（plugins#1094 的 406 / WorkBuddy 400）。
        assert!(retryable(
            406,
            b"AutoClaw refuses chats: system prompt carries another agent's identity line"
        ));
        assert!(retryable(400, b"Illegal API invocation from an unapproved channel"));
    }

    #[test]
    fn shape_words_fail_over_on_400_422() {
        // fallback.go:2415（#350 xAI / OpenAI / OpenCode Go / pydantic）。
        assert!(retryable(
            422,
            b"Failed to deserialize the JSON body: unknown item type"
        ));
        assert!(retryable(400, b"Unknown parameter: 'verbosity'."));
        assert!(retryable(400, b"unrecognized request argument supplied"));
        assert!(retryable(422, b"Input tag 'reasoning' found using 'type' does not match any of the expected tags"));
        assert!(retryable(400, b"JSON schema exceeds the maximum nesting depth of 10 levels"));
        assert!(retryable(400, b"tool schema nesting depth is over the cap"));
        assert!(retryable(400, b"extra inputs are not permitted"));
        assert!(retryable(400, b"InferHub.001001005.400 stop must be a string"));
    }

    #[test]
    fn unsaid_trace_id_refusals_fail_over() {
        // #2313：Command Code 只给 trace_id 的 400。
        assert!(retryable(
            400,
            br#"{"message":"invalid request error trace_id: 0123456789abcdef0123","type":"invalid_request_error"}"#
        ));
        assert!(retryable(
            422,
            b"Command Code: invalid request error trace_id: 0123456789abcdef"
        ));
        // hex 不足 16 位不算。
        assert!(!retryable(400, b"invalid request error trace_id: 0123456789abcde"));
        // 行中夹着不算（前缀必须是串首/引号/冒号）。
        assert!(!retryable(400, b"x invalid request error trace_id: 0123456789abcdef0123"));
    }

    #[test]
    fn region_words_and_zhipu_images_fail_over() {
        // regionWords（#1621）与 zhipuImageRefusal（#4732）。
        assert!(retryable(
            400,
            b"User location is not supported for the API use."
        ));
        assert!(retryable(403, b"unsupported_country_region_territory"));
        assert!(retryable(
            400,
            b"Service to country, region or territory not supported"
        ));
        assert!(retryable(400, "必须传入file_id、file_url、file_data至少之一".as_bytes()));
        assert!(retryable(400, "图片输入格式不正确".as_bytes()));
        assert!(retryable(400, "[1210][图片过大]".as_bytes()));
    }

    #[test]
    fn upstream_failed_and_reasoning_back_fail_over() {
        // #4632 的中转措辞 + thinking_back.go（Beam / DeepSeek）。
        assert!(retryable(
            400,
            br#"{"error":{"message":"sub2api: Upstream request failed","type":"upstream_error"}}"#
        ));
        assert!(retryable(
            400,
            b"Missing required parameter: 'messages[1].reasoning_content'"
        ));
        assert!(retryable(
            400,
            b"The `content[].thinking` in the thinking mode must be passed back to the API"
        ));
        // missing 离 reasoning_content 太远不算。
        assert!(!retryable(
            400,
            b"missing something else entirely, and no reasoning word in range of it here"
        ));
    }

    #[test]
    fn off_providers_are_skipped_from_candidates() {
        // Go Provider.Off（json:"off"）：关掉的来源不去，点名也不去。
        let mut off = prv("p1");
        off.extra.insert("off".into(), serde_json::Value::Bool(true));
        let ps = [off, prv("p2")];
        let gs = [grp("g", &["p1/a", "p2/b"])];
        assert_eq!(plan(&gs, &ps, "g", &[]), vec![pm("p2", "b")]);
        // 点名直通同样不去。
        assert_eq!(plan(&gs, &ps, "p1/a", &[]), Vec::<(String, String)>::new());
        // 全 off → 无候选（调用方 404）。
        let mut only = prv("p1");
        only.extra.insert("off".into(), serde_json::Value::Bool(true));
        assert!(plan(&[], &[only], "p1/a", &[]).is_empty());
        // 假值（字符串 "true"）不算。
        let mut fake = prv("p3");
        fake.extra.insert("off".into(), serde_json::Value::String("true".into()));
        assert_eq!(plan(&[], &[fake], "p3/a", &[]), vec![pm("p3", "a")]);
    }

    #[test]
    fn rich_group_round_trips_through_store_types() {
        // Go 写的、带一堆 Rust 不认识字段的组：读一遍再写回，字段一个不丢
        // （Rust 写盘绝不能毁掉 Go-only 字段）。
        let raw = json!({
            "providers": [{ "id": "p1", "name": "P1", "key": "k", "chat": "http://x/v1", "someGoField": {"a": 1} }],
            "groups": [{
                "id": "rich",
                "name": "Rich",
                "note": "mine",
                "members": ["p1/a:high", "group/other", "p1/b#acct"],
                "former": ["old"],
                "match": ["p1/*:free"],
                "matched": ["p1/z:free"],
                "placed": ["p1/a:high"],
                "routing": "weight",
                "affinity": "session",
                "routedAt": "2026-11-01T00:00:00Z",
                "sink": true,
                "noSink": false,
                "firstToken": 12,
                "patience": 30,
                "off": ["p1/b#acct"],
                "pick": "p1/a:high",
                "rules": [{ "when": "x", "use": "p1/a:high" }],
                "classifier": "p1/c",
                "intentSure": 0.5,
                "effort": "auto",
                "context": 100000,
                "compact": 80000,
                "levels": ["low", "high"],
                "fast": ["p1/a:high"],
                "ultra": [],
                "weights": { "p1/a:high": 3 },
                "effortMaps": { "p1/a:high": { "high": "xhigh" } },
                "family": "f",
                "unlists": true,
                "accounts": ["p1/abc"],
                "keys": ["k1"],
                "redact": "on",
                "hidden": false,
                "seen": ["p1/a"],
                "disabled": false,
                "futureField": [1, 2, 3]
            }],
            "order": ["p1"],
            "groupOrder": ["rich"],
            "noAutoGroups": true
        });
        let file: ProvidersFile = serde_json::from_value(raw.clone()).unwrap();
        let back = serde_json::to_value(&file).unwrap();
        let g_in = &raw["groups"][0];
        let g_out = &back["groups"][0];
        for (k, v) in g_in.as_object().unwrap() {
            // Rust 对 omitempty 空串/空数组省略与 Go 同语义；空数组 ultra 属 extra 原样保留。
            assert_eq!(g_out.get(k), Some(v), "group field {k} lost or changed");
        }
        for k in ["order", "groupOrder", "noAutoGroups"] {
            assert_eq!(back.get(k), raw.get(k), "top-level {k} lost");
        }
        assert_eq!(
            back["providers"][0]["someGoField"],
            raw["providers"][0]["someGoField"]
        );
        // 同一份组也能被路由层读懂：权重/off 来自 extra。
        let ps = [prv("p1")];
        let ctx = PlanCtx {
            has_model: &no_model,
            catalog_ids: &|| Vec::new(),
        };
        let cands = plan_with(&file.groups, &ps, "rich", &ctx);
        // b 被 off；group/other 不存在被跳过；只剩 a（强度 high）。
        assert_eq!(cands.len(), 1);
        assert_eq!(
            (cands[0].model.as_str(), cands[0].levels.clone()),
            ("a", vec!["high".to_string()])
        );
    }

    #[test]
    fn group_missing_name_does_not_break_the_file() {
        // Go 老文件里组缺 name 不该让整份 providers.json 解析失败
        // （读失败 fail-open 成空表 = 全部来源消失）。
        let raw = json!({ "providers": [], "groups": [{ "id": "g", "members": ["p/m"] }] });
        let file: ProvidersFile = serde_json::from_value(raw).unwrap();
        assert_eq!(file.groups[0].id, "g");
    }
}
