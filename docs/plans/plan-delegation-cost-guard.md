# 派活成本事故报告与护栏方案（2026-11-30）

> 范围：Marionette 内所有 agent 的会话与派活（Claude Code / Codex / Grok / OpenCode …）。
> 代码基线：`888c3f2a`（v0.9.3）。文中 `file:line` 均指这个版本。
> 数据来源：`~/.marionette/usage/ledger.json` 与三家 agent 自己的本地会话记录（按 `message.id` 去重）。

## 0. 给领导的一页

- **事实**：一天 3 个 Claude 会话、238 次模型调用、约 **3920 万**上下文 token。其中一次 delegate 任务在 Claude Code 内部跑了 **107 步 / 26 分钟**，单独占 **2370 万（约 60%）**。
- **直接原因**：delegate 默认**没有步数/预算上限**；worker 是"一步一张截图、每次带全上下文"的长循环；宿主没有在"开始变贵"时来找你。
- **不是模型贵，是调用次数 × 上下文**。同一个任务 30–60 步收手，量约为 1/6 到 1/3。
- **建议**：把规则收进 Marionette **一个地方**（Rust 策略 + 一个执行点），默认 60 步提醒、到线带交接停下、完成/超预算弹桌面通知；**不再**往记忆和各 agent 配置文件里抄规则。
- **需要你只决定两件事**：默认硬线是否接受；软提醒后 15 分钟没回应是否自动收手（见 §8）。

## 1. 发生了什么

| 会话 | 角色 | 模型 | 时间 | 模型调用 | 上下文 token | 输出 token | 备注 |
|---|---|---|---|---:|---:|---:|---|
| worker1 | 执行 | Sonnet 5.5 | 14:00–14:26 | **107** | **23.72M** | 162,121 | 128 次工具调用、24 张图、起手 47,395 |
| worker2 | 执行 | Sonnet 5.5 | 14:56–15:11 | 66 | 8.17M | 67,049 | 同任务后续 |
| main | 主控 | Opus 5.5 | 13:54–15:12 | 65 | 7.28M | 47,021 | 拆分、返工 brief、验收 |
| **合计** | | | | **238** | **39.2M** | **276k** | 5 小时配额掉得异常快 |

- worker1 平均上下文 **221,651**、峰值 **341,773**；98% 以上是 cache read（不是新输入，但**每次调用都按整段上下文计费/计权重**）。
- Marionette 台账里这个任务只有 **1 个 turn**（`turns=1`），token 总数与 107 次调用完全对得上——**账本记的是回合，不是步**。
- 任务书约 3,914 字符（≈1k token），规格书 16KB（≈4k token）；**它们不是主因**（见 §2.5）。

## 2. 为什么会这样（按贡献排序）

### 2.1 默认没有预算（产品选择，已过时）

- `maxRuntimeMinutes` 是**可选**参数，工具描述原文：`Omit for no total runtime limit`（`src-tauri/src/delegation.rs:305`）；守则里也写着 `There is no default wall-clock limit`（`delegation.rs:168`）。这次主控没有传。
- 宿主现有的兜底只有**卡死**：Running 且 **20 分钟没有任何事件**才中止（`chief/broker.rs:419-420`）。这次 worker 一直在动，兜底不会触发。
- 传了 `maxRuntimeMinutes` 也不是"收手"：到点直接 `cancel_turn` + `Failed(timeout)`（`broker.rs:1887-1928`），**没有交接**，已做的活可能丢。
- Chief 员工有 `max_turns_per_task`（默认 30，`chief/staff.rs:93`）和 `max_model_calls_per_task`，但**只对员工任务生效**（`broker.rs:2584`），AI 派活这条路不走。

### 2.2 现有"模型调用"预算量错了对象

- `worker_reported_model_calls` 数的是 **usage 账本行数**（`broker.rs:400`），一个回合只有 1 行。
- `turn_count` 也只在"再发一条消息"时 +1（`delegation.rs:1411`）。
- 所以哪怕把员工的 `max_model_calls_per_task` 套过来，对"一个回合内部跑 107 次"也**完全无效**。
- 真正可观测的是 **工具调用事件**（tee 每步都能看到）；当前只在回合结束时统计（`broker.rs:2324`、`2342`）。

### 2.3 成本结构是"步数 × 上下文"

- 固定开销：起手 **47k**（Claude Code 系统提示 + 工具/MCP schema）× 107 ≈ **5.1M**，占 21%。
- 自我放大：14:06 有一段 **24,099 token 的 thinking**，之后每次调用都重读它；按后续约 70 次估算 ≈ **1.7M**。
- 工具结果：128 次调用（Bash 95 / Read 25 / Write 7 / Edit 1），每次结果都留在上下文里。
- 结果：平均每次 221k，峰值 341k。**步数越多，每一步越贵**，不是线性。

### 2.4 观察面是"回合"，不是"步"

- 用量账本在 `turn/complete` 才落盘；那 26 分钟里，用量页看不到任何新增。
- `task_card` 只回 `turnCount` 和 `costUsd`（`broker.rs:803-804`），**没有工具调用数、token、上下文**。
- 完成时 `notify()` 只发 Telegram（`broker.rs:590`），**没有桌面通知**；前端只把卡片追加进对话（`src/app/App.tsx:10453+`）。
- 所以"不知情"不是你没看，是**结构上没有东西可看、也没有东西来叫你**。

### 2.5 任务形状放大了循环（但不是根因）

- 一次性"做到完"、16KB 规格书、视觉迭代（截图→看→改→再截图），没有停止条件；worker 没有理由停。
- 记忆卡只有 1.4k 字符、只在首条 prompt 注入一次；任务书 3.9KB。**两者加起来不到 2k token**，解释不了 2370 万。

## 3. 原则

1. **一个策略，一个执行点，一个通知面。** 你所有调用都在 Marionette 里，宿主是唯一能统一管住的地方。
2. **规则不复制。** 记忆只放偏好，项目文件只放项目事实；成本策略写在 Rust 里，由它生成工具描述里的一行。不要每家 agent 各抄一份。
3. **领导只处理"大"事。** 平时不打扰；到检查点来一次；完成来一次。
4. **不静默杀。** 到线先要 20 行交接，再停；卡片给"继续 / 收手"。
5. **默认值是检查点，不是天花板。** 每个任务都能覆盖；长活分段续跑，不靠模型自觉。

## 4. 方案

### P0-1 策略对象（单一事实源）

在 Rust 里新增 `DelegationPolicy`（`delegation.rs` 或 `chief/staff.rs` 同层）：

```text
soft_tool_calls:  60      // 到这儿只提醒，不打断
hard_tool_calls:  90      // 到这儿收手
soft_minutes:     15
hard_minutes:     40
grace_minutes:    15      // 软提醒后多久没回应就自动收手
on_hard:          handoff // handoff | ask | stop
```

- 默认值写在代码里；用户可在 `~/.marionette/delegation-policy.json` 覆盖（后续再做 UI）。
- 每个任务可用 `maxToolCalls` / `maxRuntimeMinutes` 覆盖（前者是新增 schema 字段，1–500）。
- **工具描述只加一行**，由策略生成：`Host budget: warn at 60 tool calls / 15 min, stop with handoff at 90 / 40 min; pass maxToolCalls or maxRuntimeMinutes to change.`
- 删掉 11-30 加进共享记忆的那条成本规则（它是重复，且模型可以选择性忽略）。

### P0-2 实时步数计数（一个执行点）

- tee 的 observe 钩子（所有事件必经）维护每个 worker 的两个原子量：`tool_calls`、`last_event_ms`。
- `watch_worker_loop` 现有 2 秒 tick 里读它（`broker.rs:1887+`），不新增线程、不重放事件。
- 软线：发 `task.budget_warn` 事件 + 桌面通知，**不打断**。
- 硬线（或软提醒后 `grace_minutes` 没回应）：`cancel_turn` → 发一条交接 prompt（"用 20 行写：已完成 / 已改文件 / 当前参数 / 下一步 / 未决问题，然后结束"）→ 等 60 秒 → `finalize_task(WaitingUser, stop_reason="budget")`，交接内容进 `last_summary`。
- 卡片两个按钮：**继续（再给 30 步）**、**收手**。继续 = 调高该任务阈值并重发"接着做"。
- 直聊会话：只提醒、不自动停（你人在，自己判断）。

### P1-1 让成本可见

- `task_card` 增加：`toolCalls`、`elapsedMs`、`tokens`（回合结束时从 usage 账本读）、`contextPeak`（agent 报了才有）、`budget`（soft/hard/used/state）。
- 卡片上常驻一行：`42 步 · 12 分钟 · 8.4M ctx`；超软线变色。
- 旧的 `costUsd` 保留，但**订阅制 agent 往往报 0**，不能当唯一依据。

### P1-2 完成通知

- 终态事件与 `budget_warn` 都在前端触发 `scheduleDesktopNotify`（复用现有 `src/lib/desktopNotify.ts`）。
- 遵守既有红线：**不用 `requestUserAttention(null)`**，只闪任务栏 + 标题/进度条。
- 窗口在前台时只落卡片，不弹打扰。

### P1-3 降低固定成本

- worker 默认不挂 browser / computer 这类大 schema 工具组（按任务声明再挂）——这是 47k 里的可裁剪部分。
- `effort` 不传时，worker 默认 **medium**（agent 支持才生效）；主控要高质量再显式升。
- 这两条是策略，不再写成"请模型遵守"的文案。

### P2 上下文滚续（后续）

- 回合结束时若 `tokens > 200k`，卡片提示"换一个新 worker + 交接"，不要在回合中途抢上下文（ACP 不保证实时读数）。
- 用量页加"形状"：调用次数、平均/峰值上下文；`calls > 50 且 avg > 100k` 标黄。数据可从已有的原生会话回填拿。

## 5. 默认值建议

| 场景 | 软线（只提醒） | 硬线（带交接停） | 没回应时 |
|---|---|---|---|
| delegate worker | 60 次工具调用 / 15 分钟 | 90 次 / 40 分钟 | 软线后 15 分钟自动走硬线 |
| 直聊会话 | 60 次 / 单回合 20M token | 不自动停 | — |
| 员工（Chief） | 沿用现有 staff 策略 | 沿用 | 不改 |

按这次实测的上下文曲线估算：60 步收手约 **8M**（实际 23.7M 的 1/3），40 步约 4M（1/6）。**真正的节省来自你在 60 步那次提醒上的决定**，硬线只是没人回应时的保险。

## 6. 不做什么

- **不**把规则写进共享记忆、`AGENTS.md`、每家 agent 自己的配置文件——N 份、会漂移、模型可以不读。
- **不**用 `turn_count` / usage 账本行数当模型调用数——它们是 1。
- **不**默认设 20 步/10 分钟这种低限额——正常任务会被误伤。
- **不**在回合中途静默杀 worker——必须先要交接。
- **不**依赖 worker 自己"有成本意识"——107 步已经证明了。

## 7. 验收

- 单测：喂 60 个 `tool_call` 事件 → 只发 warn；喂 91 个 → 中止 + 交接 + `WaitingUser(budget)`；卡片字段齐全。
- 回归：`npx tsx scripts/verify-delegate-kit.mts`、`cargo test --bin marionette delegation chief`。
- 重放本次任务（同一 goal + 规格书，Sonnet）：期望 ≤90 步、≤12M，且在 60 步时收到一次提醒。
- 真机：窗口切后台，派一个 70 步任务 → 60 步时任务栏闪 + 通知；点"继续"能接着跑；点"收手"能拿到交接。

## 8. 需要你定的

1. 默认硬线 **90 步 / 40 分钟**（可覆盖）能不能接受？还是只想"提醒、永不自动停"？
2. 软提醒后 **15 分钟**没回应，自动收手（带交接）——可以吗？
3. 直聊会话在 **60 步 / 20M** 时只提醒、不停——可以吗？
4. 删掉 11-30 加的那条共享记忆规则（改由宿主统一执行）——可以吗？

## 9. 附录

- 数据：`~/.marionette/usage/ledger.json`（session-1796014805732 为 worker1，`turns=1`、`cacheRead=23,391,312`）；`~/.claude/projects/D--Projects-Unity-Jingzhe/68c7e4e0-…jsonl`（107 次调用，按 `message.id` 去重）。
- 关键代码：
  - `src-tauri/src/delegation.rs:305`（`maxRuntimeMinutes` 可选）、`:168`（守则原文）、`:1091`（传给 watch）
  - `src-tauri/src/chief/broker.rs:419`（20 分钟卡死）、`:1887`（截止时间 → `Failed(timeout)`）、`:400`（"模型调用"=账本行）、`:783`（task_card）、`:2324`（结束时才统计工具调用）、`:3081`（每事件刷新活跃时间）、`:590`（只发 Telegram）
  - `src-tauri/src/chief/staff.rs:93`（员工默认预算，AI 派活不走）
  - `src/app/App.tsx:10453`（只落卡片，无桌面通知）
- 复现脚本（本机分析用）：`D:\Temp\opencode\claude-usage*.mjs`（去重、分布、上下文跳变、步数）。
