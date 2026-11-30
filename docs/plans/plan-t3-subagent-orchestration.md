# T3 对齐的子代理编排 v2

> Status: core P0-P2 implemented, with P3 partially implemented (2026-11-30).
> 前置事实：[T3 Code 子代理与委派机制调研](../research/research-t3code-subagents.md)。
> 目标：让 Marionette 支持“一个强协调者 + 多个便宜执行者”的可控并行，优先把额度花在真正干活的 provider 上。

## 1. 产品结论

并发不是主要问题。用户需要的是一个 Opus 协调者同时派 10 个 DeepSeek 去搜索、评审或实现；
真正需要控制的是每个子任务的固定上下文、父线程唤醒次数、状态查询和结果回传。

目标形态：

```text
Opus 父线程
  ├─ 10 个 DeepSeek/OpenCode Go 子线程，并行执行
  ├─ 子线程只在需要时读取父任务包
  ├─ 完成后最终结果合并
  ├─ 父线程收 1–2 次批量回执，不逐个子轮询
  └─ 写文件的子线程各自使用 worktree
```

### 成功标准

1. 用户可以主动开 10 个以上子线程，不被统一低并发上限挡住。
2. 子线程默认看不到完整父对话，只拿到自包含 task。
3. 完成事件合并投递；父线程通常只增加 1–2 次回合。
4. `task_status` 只返回轻量结果，不重复完整 goal。
5. 父模型按需读取子线程，默认不自动拉完整事件流。
6. 每个子任务可选择 provider、model、effort、worktree 和权限模式。
7. Claude/OpenCode Go/付费 API 的额度按来源分别可见、可设策略。
8. 子任务失败、取消、卡住和等待用户都有一致状态。

## 2. 不做什么

- 不把所有子代理强行压到 2 个。
- 不把“步数”当成唯一预算；步数只是模型调用次数的粗略代理。
- 不默认把完整父对话复制给每个子代理。
- 不让子代理通过参数扩大父线程权限。
- 不在子代理里重新实现一套 agent runtime。
- 不自动把大型 transcript 塞回父模型；详情必须显式读取。

## 3. 目标架构

### 3.1 两条快路径

```mermaid
flowchart LR
  P[父 ACP 会话] --> D{是否需要跨 provider 或独立模型/设置/checkout}
  D -->|否| N[Provider 原生前台子代理]
  D -->|是| T[Host delegated child task]
  T --> C[独立 child session]
  C --> W[Completion queue]
  W -->|批量 ≤16KB| P
  N -->|工具结果直接回到父回合| P
```

#### 原生快路径

适用于：同一 provider、同一模型、无需额外设置、当前回合需要结果。

- Claude：原生 `Agent`，前台运行，不使用后台原生 Agent。
- Codex：原生 `spawn_agent` 后等待。
- 宿主只负责事件观测、权限和 UI，不把原生子代理重新包装成 Host 子线程。
- 原生子代理的审批冒泡到父线程，UI 标出来源。

这一条路的收益是复用 provider 自己的进程、prompt cache、工具上下文和原生子代理生命周期。

#### Host 委派路径

适用于：跨 provider、点名其他模型、需要不同 effort/权限、需要 worktree、需要后台持续运行。

- 新建 `agent-worker` 会话，带 lineage。
- 子会话 prompt 只包含自包含 task，不复制父对话历史。
- 子会话可选择 provider instance、模型、effort、权限和工作目录。
- 结果先进入 child thread 和 completion queue，再由 Host 批量唤醒父线程。

Marionette 当前已经有 Host 委派的基础；本方案主要补齐 target、worktree、回传预算和批量投递。

### 3.2 任务状态

统一状态：

```text
proposed → starting → running
                    ├─ waiting_user
                    ├─ completed
                    ├─ failed
                    ├─ cancelled
                    └─ interrupted
```

在任务状态之外增加两个派生维度：

- `workState`: `working | waiting_for_children | result_available`
- `deliveryState`: `pending | claimed | delivered | acknowledged | disposed`

父线程只要还有未投递的终态子任务，就显示“等子代理”，而不是误判为空闲。

### 3.3 父 Harness 与子目标的支持边界

架构上，任何能收到 Marionette 派活工具的正常 ACP 会话都可以做父 Harness。目标侧按
`provider instance + model + options` 选择，不以“agent 名字”作为唯一身份。

| 父侧 | 子目标 | 路径 |
|---|---|---|
| Codex / GPT | OpenCode Go 的 DeepSeek、DeepSeek Harness、模型桥里的 DeepSeek | Host 跨 provider 委派 |
| Claude | OpenCode Go 的 DeepSeek、Codex/GPT、Grok | Host 跨 provider 委派 |
| Grok | Claude、Codex/GPT、DeepSeek、OpenCode 模型 | Host 跨 provider 委派 |
| OpenCode | 自身 provider 的模型 | 优先原生前台子代理 |
| OpenCode | GPT、Claude、Grok、其它 OpenCode 来源 | Host 跨 provider 委派 |
| Pi / ZCode / Antigravity / 已支持的自定义 ACP Agent | 目录和桥接允许的其它 Harness/model | 工具面可见时走 Host 委派 |
| Chief 会话 | 任意已授权项目中的目标 Harness/model | 走 Chief 自己的 `task_start` 控制面 |
| `agent-worker` / `chief-worker` | 其它 Harness | 默认拒绝；仅显式 `coordinator` 任务可继续派活 |

组合能否执行由以下条件共同决定：

1. 父 Harness 能把 Marionette MCP 工具暴露给模型。
2. 目标 Harness 已安装、启用，并完成登录或凭据配置。
3. 目标模型在它自己的目录里，或 Marionette 的模型桥明确支持这组 Harness/model。
4. 子权限不高于父权限；写任务需要 worktree 或显式允许写入。
5. 计费来源必须归到目标 provider instance。

这不是“所有模型在任意 Harness 中都能运行”的笛卡尔积。比如模型目录里存在，但目标 Harness 不接受该模型写法，
或桥接表没有覆盖该组合时，Host 必须返回真实可选清单并让任务失败，不能静默换成默认模型。

## 4. 工具协议

### 4.1 `marionette_delegate_task`

保留 `goal`，增加可选 target 和运行参数：

```json
{
  "goal": "调查 src/lib 里所有会话恢复入口；只读，返回文件列表和风险点",
  "title": "会话恢复入口调查",
  "target": {
    "providerInstanceId": "opencode-go",
    "model": "deepseek-v4.1-flash",
    "options": [{ "id": "effort", "value": "low" }]
  },
  "isolation": "shared",
  "mode": "async",
  "clientRequestId": "session-restore-map",
  "role": "research"
}
```

字段约定：

| 字段 | 规则 |
|---|---|
| `goal` | 子代理可见的唯一任务说明；默认不复制父历史 |
| `target` | provider instance、模型和 provider options；省略时继承父设置或走路由默认 |
| `isolation` | `shared` 或 `worktree`；写文件任务建议显式 worktree |
| `mode` | 默认 `async`；`wait` 只用于当前回合依赖结果 |
| `timeoutMs` | 仅 `wait` 模式；上限 45 秒，超时不取消子任务 |
| `clientRequestId` | 幂等键；同一个请求重试不能重复建任务 |
| `role` | `implementation`、`research`、`review`、`design`、`test`、`general` |

### 4.2 轻量返回卡

`delegate_task`、`task_status`、`task_cancel` 的模型可见结果不应该包含：

- 完整 goal；
- outputSchema；
- 完整 structured output；
- 完整事件流；
- 子线程的全部工具输入。

建议返回：

```json
{
  "taskId": "task_...",
  "childSessionId": "session_...",
  "status": "running",
  "workState": "working",
  "providerInstanceId": "opencode-go",
  "model": "deepseek-v4.1-flash",
  "next": "完成会自动唤醒；当前回合可以结束"
}
```

`task_status` 在终态返回最终 assistant summary 和必要的错误/等待原因；完整结果由显式读取工具或 UI 取得。

### 4.3 转录读取

保留 UI 使用的完整 child transcript，但模型侧工具改成有界、分页、增量：

- 默认最近 10 条；
- 单次总字符上限 12,000；
- 支持 `beforeCursor` / `afterCursor`；
- 没有新事件时返回 `unchanged: true`，不重复正文；
- 不把 transcript 自动并入 completion wake。

### 4.4 完成回传

Host 汇总同一父线程的一批终态任务：

- 一批内联结果总预算：16,000 bytes；
- 超预算的任务只带标题、状态和 taskId；
- 父代理通过 `task_status` 或显式 thread read 取剩余结果；
- 先进入 `claimed`，实际写入父线程后进入 `delivered`；
- 父代理读取后进入 `acknowledged`；
- 取消、归档或失效的结果进入 `disposed`；
- 已读结果不能被重启重放成第二条完成事件。

## 5. 运行与存储改动

### 5.1 `Task`

新增字段：

```text
target_provider_instance_id
target_agent_id
target_model
target_options
workspace_mode: shared | worktree
workspace_path
budget: { max_model_calls, max_runtime_minutes, max_cost_usd }
delivery_state
result_bytes
completion_generation
```

已有任务没有这些字段时按 `shared`、空 target、无独立预算兼容读取。

### 5.2 Child session

- 保持现有 lineage；
- `origin="agent-worker"`；
- 记录 target provider/model/effort；
- 记录实际 worktree；
- 结束后释放进程；
- child event 只用于 UI、审计和显式读取，不自动复制给父模型。

### 5.3 Worktree

写入型子任务在 spawn 前：

1. 解析父项目根和父当前提交；
2. 创建独立 branch/worktree；
3. 以 worktree 作为 child session cwd；
4. 完成后显示 diff；
5. 用户确认后合入，或回滚；
6. 默认不自动合并、不自动 push、不发布。

只读研究和评审继续共享 checkout，避免无意义的 worktree 准备成本。

## 6. 额度策略

### 6.1 先分额度来源，再谈限制

同一个“agent”不等于同一个计费池。策略必须挂在来源上：

| 来源类型 | 默认策略 |
|---|---|
| Claude 订阅 | 优先原生前台；应用 subagent prompt-cache TTL；限制无意义轮询；保守的回传预算 |
| OpenCode Go 包月池 | 允许高并发；按实际 DeepSeek 子任务线性消耗；不设人为低并发 |
| 按量 API | 必填或继承明确的 token/成本上限；超限由 Host 停止并回执 |
| 未知额度来源 | 允许，但 UI 显示“额度未知”；首次批量任务给预估提醒 |

全局“最多 2 个”会误伤包月池，不能作为默认策略。

### 6.2 三层预算

1. **单子任务预算**：模型调用数、运行时间、可选成本上限。
2. **单父任务池**：同时活跃子任务数、预计成本、最大并行度，可按来源配置。
3. **全局日/小时预算**：所有 provider 的总额度提示与急停。

预算由 Host 执行，不能只写在 prompt 里。

### 6.3 推荐的默认值

默认值要避免“第一次试 10 个就烧掉半额度”，但并发和任务步数不应被统一压低：

| 项目 | 默认 | 说明 |
|---|---:|---|
| 同时活跃子任务 | 不限 | 按来源显示软上限和当前数量；用户可主动设上限 |
| 单任务墙钟 | 不限 | 保留 20 分钟无进展卡死检测；用户可按任务加总时限 |
| 单任务模型调用 | 不限 | OpenCode Go 等包月池不设人为步数；付费 API 可按来源配置硬成本线 |
| 完成回传 | 16 KB | 超出改用 status/read |
| Transcript 单次 | 12 KB | 默认 10 条 |
| 自动重试 | 最多 3 次 | 重试不重复建任务；每次只用短续跑提示 |

Claude 订阅父代理默认建议开启“每小时成本告警”，但不自动停止并行；OpenCode Go 子代理默认允许批量并行。

## 7. UI 与用户感受

### 7.1 父线程

- 派活后立即显示“已派出 N 个子代理”。
- 父线程状态保持 `waiting_for_children`，不显示“已完成”。
- 子代理完成后显示一张“批量完成”卡，而不是 N 张重复状态卡。
- 卡片显示 provider/model/worktree，避免把 OpenCode Go 和 Claude 额度混在一起。

### 7.2 子线程

- 点击卡片打开 child thread。
- 子线程顶部显示 lineage、provider/model、effort、worktree。
- 有独立 composer；用户可继续追问、插话、停止。
- 原生 provider subagent 保持只读观察，提示用户去父线程继续对话。

### 7.3 额度和预算

- 卡片显示本次任务的预估/实际 token、模型调用和费用来源。
- Usage 页面按 provider instance 分开显示，不把 Claude 和 OpenCode Go 合成一个“subagent”总额。
- 达到预算时明确显示原因、已完成部分和下一步，而不是静默消失。

## 8. 改前 / 改后对照

表中的方向是设计预期；上线前必须用同一组任务和同一 provider 做 A/B 实测。

| 场景 | 当前 | 改动后 | Claude 额度 | OpenCode Go / DeepSeek 额度 | 用户体验 |
|---|---|---|---|---|---|
| Claude 父 Agent 派 5 个同 provider 小任务 | 每个 worker 新建进程，重新带固定上下文 | 优先原生前台子代理；共享 prompt cache | 明显下降 | 不变 | 更接近原生子代理，等待和审批更连贯 |
| Opus 派 10 个 DeepSeek 做只读调研 | 10 个独立 worker + 逐条 HOST EVENT | 10 个 child thread，完成结果批量回传 | 下降 | 按 10 个子任务线性增加 | 一次看到所有结果，父线程少被吵醒 |
| 父模型反复查 10 个子任务状态 | 每次重复完整 goal 和 task card | `task_status` 只返回摘要；无变化返回轻量状态 | 明显下降 | 不变 | 不再因为“看一眼进度”烧掉大段上下文 |
| 读取长 transcript | 最多 200 条，每条约 1200 字 | 默认 10 条、总量 12KB、分页/增量 | 下降 | 不变 | 详情仍可按需查看，默认更安静 |
| 10 个子任务同时完成 | 可能产生多条父唤醒 | 队列内合并，通常 1–2 条唤醒，单批 16KB | 下降 | 不变 | 父线程一次汇总，避免排队回执 |
| DeepSeek 写入同一仓库 | 共用父 cwd，可能冲突 | 写任务各自 worktree；读任务共享 checkout | 修复型回合下降 | 按实际代码量增加 | diff、回滚和接管更清楚 |
| 额度限流后重试 | 重发完整 goal | 幂等续跑；必要时短提示，不重复建任务 | 下降 | 下降 | 不会出现重复 worker 和重复账单 |
| 打开模型清单 | 最多 300 个模型 | 大目录默认 8 个 + search | 父上下文下降 | 不变 | 选择更简洁，仍可搜索全部模型 |
| 同时开 10 个以上子代理 | 默认无限，缺乏额度投影 | 并发仍可开；按来源显示预算和告警 | 可控 | 按实际子任务增加 | 用户知道在花哪个池，而不是被硬挡 |

### 8.1 预期额度结构变化

```text
当前常见结构：
  Claude：规划 + 子代理固定上下文 + 多次父唤醒 + 轮询回灌
  OpenCode Go：实际工作

目标结构：
  Claude：规划 + 验收 + 1–2 次批量唤醒
  OpenCode Go：实际工作 + 子线程上下文
```

因此，**Claude 订阅额度主要下降，OpenCode Go 额度不一定下降**。如果用户开 10 个 DeepSeek，
OpenCode Go 的使用量本来就应接近实际工作量；变化是它不再顺带拖累 Claude 父线程。

## 9. 分阶段实施

### P0：先止损，不改并发模型

目标：即使暂时不重构派活，也先停止状态查询和完成回执放大上下文。

- 新增模型可见的 compact task card。
- `delegate_task` / `task_status` 不再返回完整 goal。
- completion wake 批量合并，内联总预算 16KB。
- `delegate_transcript` 默认 10 条、总字符 12KB、分页/增量。
- 状态没有变化时不重复正文。
- 重试不再重发完整 goal；同一 requestId 幂等。

### P1：T3 风格 target 与 native-first

- 增加 provider instance/model/options target。
- 同 provider/model/no-extra-settings 走原生前台。
- 跨 provider 走 Host delegated child。
- 增加 `mode: async|wait` 和 45 秒 wait 上限。
- 子代理默认只做自己的任务，不再递归派活；如用户明确要协调者，再单独开启。

### P2：worktree 与权限

- 增加 `isolation: shared|worktree`。
- child session 使用 worktree cwd。
- worktree 显示 diff、合入和回滚入口。
- 继承父 runtime/interaction permission，不允许子代理上调。
- 父线程停止时级联停止子任务。

### P3：额度策略与体验

- 按 provider instance/来源显示 token、模型调用、成本。
- 增加每任务预算和每小时预算提示。
- 增加“10 个子代理正在使用 OpenCode Go”的批量状态卡。
- 完成汇总与 Usage 页面打通。
- 默认策略可按 provider 修改。

### P4：可选递归协调者

- 只有任务明确标记 `role:"coordinator"` 或用户显式授权时，子代理才能继续派活。
- 递归层数、总子任务数和总预算由 Host 统计。
- 默认仍禁止无界递归。

## 10. 代码落点

| 层 | 文件 | 改动 |
|---|---|---|
| MCP schema | `src-tauri/src/delegation.rs` | target、compact card、status/read、wait、budget |
| 路由 | `src-tauri/src/delegation_routing.rs` | provider instance、模型、来源和额度策略 |
| 任务模型 | `src-tauri/src/chief/types.rs` | target、workspace、delivery、budget |
| worker 生命周期 | `src-tauri/src/chief/broker.rs` | worktree、completion batching、短重试、进程释放 |
| ACP | `src-tauri/src/acp.rs` | child cwd、Claude cache TTL、原生事件观察 |
| 前端 | `src/app/App.tsx`、`src/components/SessionView.tsx` | 批量回执、child thread、worktree 标识 |
| 路由 UI | `src/components/DelegationRoutingDialog.tsx` | provider/source、模型、并发和预算策略 |
| 回归 | `scripts/verify-delegate-kit.mts`、Cargo tests | compact card、batch delivery、worktree、budget |

### 关键兼容原则

- 旧请求只传 `goal` 时继续工作。
- 旧任务账本缺少新字段时按默认值读取。
- UI 仍可读取完整 transcript；模型默认只能拿到有界摘要。
- `agent-worker` 不能看到派活工具；`coordinator` 能力必须显式开启。

### Implementation status and deviations (2026-11-30)

- P0 is implemented: model-facing task cards omit goal, output schema and full structured output; completions coalesce in batches of up to 10 with a 16KB inline budget; transcript defaults to 10 events, paginates, and includes the task card in the 12KB total.
- P1 is implemented: nested `target.agentId/model/providerInstanceId/options`, legacy aliases, `async|wait` (45-second wait cap; timeout does not cancel), roles, worktree selection, and native-first guidance are wired.
- P2 is implemented for cwd and branch: `isolation=worktree` creates `marionette/<taskId>` from the parent checkout and starts the child there. The existing task card and git rollback path remain the review/undo surface; automatic merge is intentionally absent.
- P3 is partial: the default active-child cap is 0 (unlimited) and is counted per parent. Per-agent model-call and reported-USD budgets are enforced, and routing UI exposes concurrency and budgets. Hourly budgets, a usage rollup, and a provider-level batch status card are not implemented.
- Same-provider foreground work should use the harness-native subagent. This is prompt guidance because Marionette cannot force an external harness to select a native tool. Cross-provider/harness work, explicit settings, worktree tasks and background work use Host delegation.
- `providerInstanceId` drives presentation and billing attribution. Execution still depends on the target harness catalog and the shared model bridge. `target.options` currently consumes `effort`; other short options are retained in the task ledger and must be treated as unsupported, never as already applied.
- P4 is not implemented: workers still cannot recursively delegate by default.

## 11. 验收与试点

### 自动化验收

- [x] `delegate_task` 返回值不包含完整 goal。
- [x] 运行中 `task_status` 响应小于 4KB。
- [x] transcript 默认返回总字符不超过 12KB。 (the 12KB limit includes the task card and supports `afterCursor`)
- [x] 10 个任务同时完成时，父线程最多收到 2 次 completion wake（允许测试时钟下固定条件）。
- [x] 同一 `clientRequestId` 重试只创建一个 task。
- [x] worktree 任务的 child cwd 不等于父 cwd，结束后可按父提交回滚。 (unit test covers distinct cwd and `marionette/<taskId>` branch)
- [x] child 不能提升 runtime/interaction 权限。
- [x] 未知 provider/model/options 报出真实可选清单，不静默回落。 (models return the real catalog; unsupported options are retained and surfaced as unsupported)

### 真机试点

用同一项目跑两组相同任务：

1. Opus 父线程 + 5 个 DeepSeek 只读调研；
2. Opus 父线程 + 10 个 DeepSeek 搜索/评审，其中 2 个写 worktree。

记录：

- Claude input/output tokens；
- OpenCode Go input/output tokens；
- 每任务模型调用数；
- 父线程 wake 次数；
- 首次可见结果时间；
- 用户手动介入次数；
- 重复任务和重复回执数。

本机已有基线可参考：4 个很小的 Claude 委派任务，goal 仅 59–198 字，却各记录约
75,850–78,204 input tokens。这个基线说明必须验证“固定上下文”而不只是看任务文本长度。

## 12. 上线顺序

1. 先上 P0 的轻量回传和 transcript 上限；不需要改变现有路由。
2. 再上 P1 target/native-first；用同一个 Opus + DeepSeek 场景压测。
3. 再上 P2 worktree；先把只读并行跑稳，再开放并行写入。
4. 最后上 P3 预算和 Usage 投影，避免先做 UI 而没有真实账本数据。

P0 完成后，即使并发仍是默认无限，也已经能显著减少“看状态、收完成、读转录”造成的父上下文放大。
