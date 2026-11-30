# T3 Code 子代理与委派机制调研

> 调研日期：2026-11-30。
> 源码版本：`pingdotgg/t3code@66cc44d75b95b76933443b6864054a5354d52c27`。
> 范围：T3 Code 的原生子代理、Host 委派、上下文传递、结果回传、并发和额度影响。

## 结论

T3 Code 没有把“低并发”作为主要成本控制手段。`delegate_task` 的 schema 没有并发数、
最大步数、token 或成本字段；源码中也没有找到“每个父线程最多 N 个 delegated task”的
全局闸门。它允许一个父线程同时派出多个独立子线程。

真正控制用量的是四个边界：

1. 同 provider 的任务优先使用原生前台子代理，避免额外开 Host 子会话。
2. 跨 provider 的任务只把 `task` 交给子线程，不复制父对话历史。
3. 完成结果只回传最终 assistant 输出，并合并、限长；父代理默认不拉完整事件流。
4. 模型目录、工具 schema 和 prompt cache 都按“长期会话成本”设计。

因此，“Opus 指挥 10 个 DeepSeek”在 T3 架构里是正常用法。实际模型调用和额度主要消耗在
DeepSeek/OpenCode Go 一侧；Opus 只承担拆任务、验收和有限次数的父线程唤醒。

## 两类子代理

T3 把子代理分成两条路径，见 [Subagents and delegation][docs-subagents]。

| 类型 | 启动方式 | 交互能力 | 审批归属 |
|---|---|---|---|
| T3-delegated subagent | Agent 调用 `delegate_task` | 独立线程，有自己的 composer | 子线程；同时向父线程投影 |
| Provider-native subagent | Claude、Codex、Cursor、Antigravity、fx、Pi 等内部启动 | 只读观察 | 冒泡到父线程并带子代理名称 |

### 同 provider 优先原生前台

T3 注入给父代理的调度守则明确要求：

- 子代理使用同一 provider、同一模型，且不需要额外设置时，优先使用原生工具。
- Claude 使用原生 `Agent`，并传 `run_in_background:false`。
- Codex 使用 `spawn_agent`，然后等待。
- 跨 provider、用户指定模型/设置、独立 checkout 或按名指定 `delegate_task` 时，才走 Host
  委派。
- 后台工作使用 `delegate_task`，禁止把原生 Agent 放到后台。

出处：[orchestrationInstructions.ts][t3-instructions]。

这样做的收益是：原生子代理仍处于 provider 自己的会话和缓存体系里；前台调用在当前父回合
内直接拿到结果，不需要为每个完成事件再启动一次父线程回合。

### 跨 provider 使用 `delegate_task`

`delegate_task` 的核心形态：

- `task` 必填；T3 允许最多 120,000 字符。
- `target` 可选，包含 `providerInstanceId`、`driverKind`、`model`、`options` 和 linked
  environment。
- `isolation` 可选 `shared` 或 `worktree`。`worktree` 从父提交创建独立 checkout，适合每个
  子任务单独出 PR。
- 默认 `mode:"async"`；只有当前回合确实需要结果时才用 `wait`。`wait` 最长 45 秒，超时不
  取消子任务。
- `clientRequestId` 是幂等键；相同请求重试不会重复建子线程。
- 子任务权限取父线程的 runtime/interaction mode，不能比父更宽。

Schema 见 [orchestratorMcp.ts][t3-contract]，工具说明见 [tools.ts][t3-tools]。

工具说明明确写着：

> Start one child agent with only `task`. No parent history.

Host 创建子线程时，发送给子线程的首条消息就是 `taskPrompt(input)`；没有附加父对话内容。
相关实现见 [OrchestratorMcpService.ts][t3-service] 和 [Orchestrator.ts][t3-orchestrator]。

### 子代理是否还能继续开子代理

T3 没有在 `delegate_task` 源码里实现“深度只能为 1”的技术硬闸。它通过注入守则表达：

> As a subagent or child, do the work yourself. Start no subagents unless your task says to.

也就是说，默认不允许子代理继续扇出；如果任务明确要求它当协调者，可以继续派活。这和
Marionette 当前“worker 绝对不能递归”的硬闸不同。

## 结果如何回到父线程

T3 不让父代理轮询，也不把子线程的完整事件流自动塞回父上下文。

### 运行时指令

运行中的 `delegate_task` 结果带有固定的 `next`：

> Completion wakes this thread. Do not wait on it or poll it. Continue other work, and end
> your turn when none is left.

`task_status` 的工具说明也明确要求：运行中的任务不要查，等完成唤醒。

### 完成回执有长度上限

父线程唤醒正文由 `delegatedCompletionWakeDetail()` 生成：

- 一批任务共享一个 16,000-byte 内联预算。
- 能放进预算的结果直接附在唤醒正文中。
- 超出的任务只回一句“使用 `task_status` 读取结果”。
- `task_status` 返回最终 assistant summary、状态、模型和 child thread 信息；不返回 task
  prompt，也不返回完整工具流。

出处：[Orchestrator.ts][t3-inline-budget]。

这避免了一个常见放大链：

```text
父代理轮询
  → status 重复返回完整 task 和 goal
  → 父上下文变大
  → 每个后续回合再次发送更大的父上下文
```

### 完成事件会合并，并防止重复投递

当某个父线程的 completion wake 还在排队时，后来完成的兄弟任务会追加到同一条 wake，而
不是为每个任务各启动一个父回合。投递过程使用以下状态：

- `pending`
- `claimed`
- `delivered`
- `acknowledged`
- `disposed`

实现位于 [Orchestrator.ts][t3-delivery]。

这保证：

- 批量完成的 10 个子任务通常只产生 1 条父唤醒。
- 完成时间跨过当前 wake 时，才可能产生下一批唤醒。
- 已经读过的结果不会因为重启或重试再次唤醒父线程。

## 工具目录与模型目录成本

T3 对“每次新建会话都要重新发送的工具 schema”做了两件事。

### 1. 大型模型目录只给短表

OpenCode、Cursor、Pi 等可能包含几百个模型。T3 默认只列 8 个，并按以下规则排序：

- 原生自定义模型。
- 当前父线程正在使用的模型。
- 用户收藏。
- 用户设置的 model order。

剩余模型通过 `orchestrator_capabilities.search` 按需搜索。Codex、Claude、Grok、Muse 等小
目录才完整列出。实现见 [OrchestratorMcpService.ts][t3-capabilities]。

### 2. 延迟工具 schema

T3 的 MCP server 支持 `tool_search` / `tool_call`，provider session 可以只看到小型常驻
工具面，而不是把所有可选工具的完整 schema 放进每一轮上下文。实现见
[McpHttpServer.ts][t3-tool-search]。

## Claude 子线程的 prompt cache

Claude delegated task 是独立 SDK session。T3 会读取 Claude 的
`subagentPromptCacheTtl` 设置，并把对应的 `CLAUDE_CODE_PROMPT_CACHE_TTL` 应用到 delegated
Claude child；显式环境变量仍优先。实现见 [ClaudeAdapterV2.ts][t3-claude-cache]。

这主要帮助“Claude 父线程 → Claude 子线程”的模式。跨 provider 到 DeepSeek 时，缓存与
计费由目标 provider 负责。

## 独立的 context handoff 预算

T3 的 thread/model handoff 另有一套历史预算：

- 默认最多 16,000 tokens。
- 硬上限 64,000 tokens。
- 估算时最多按每 token 4 bytes 计算，并预留模型上下文窗口中的工作空间。

实现见 [handoffBudget.ts][t3-handoff-budget]。

这不是 `delegate_task` 的父历史压缩机制；委派本身不传父历史。它适用于跨 provider 继续
同一线程、fork、side chat 和历史导入等路径。

## 并发与 fan-out

调研中没有发现 T3 对 `delegate_task` 设置全局并发硬上限。

- `create_threads` 的 `maxBatchThreads: 20` 是一次批量创建顶层线程的上限，不是子代理并发上限。
- Provider 自己可能限制原生子代理数量；这是 provider 能力，不是 T3 的通用委派闸门。
- Host 负责权限、worktree、停止级联、完成投递和结果长度，而不是用低并发代替这些边界。

## 对 Marionette 的直接启示

T3 与 Marionette 已经相同的部分：

- 跨 agent 子任务使用独立会话。
- worker 默认看不到父对话。
- 父线程异步等待 `[HOST EVENT]`。
- 子权限不得高于父权限。
- 任务有幂等 ID、取消和状态。

主要差距：

| 项目 | T3 Code | Marionette 当前 |
|---|---|---|
| 同 provider 路径 | 优先原生前台子代理 | 没有明确的 native-first 策略 |
| 并发控制 | 不设通用低并发上限 | 默认无限，方向本身一致 |
| 跨 provider 目标 | provider instance + model + options | agent + model，尚无统一 target |
| 独立 checkout | `worktree` 可按子任务创建 | worker 共享父项目目录 |
| 完成回传 | 合并，16KB 内联预算 | 每个任务完整 task card，可能多次父回合 |
| 状态查询 | 最终 summary，轻量 | 重复包含完整 goal / structured output |
| 完整转录 | 分页 thread read，显式读取 | `delegate_transcript` 最多 200 条，每条约 1200 字 |
| 轮询 | `next` + delivery 状态机 | 主要依赖守则文字 |
| 大模型目录 | 默认 8 条 + search | 最多 300 条 |
| Claude 缓存 | 应用 subagent prompt cache TTL | 尚未按子代理身份应用 |
| worktree | 支持 | 未支持 |
| 递归规则 | 默认守则禁止，任务明确可允许 | 技术硬闸禁止 |

## 对“Opus 指挥 10 个 DeepSeek”的判断

该方案符合 T3 的调度模型：

- Opus 作为协调者，负责拆解、合并、验收。
- 10 个 DeepSeek 是 app-owned delegated tasks。
- 每个任务使用 `target.providerInstanceId = opencode-go` 或对应来源，指定 DeepSeek 模型和
  effort。
- 只读搜索/评审任务共享父 checkout。
- 写入任务使用独立 worktree。
- 父线程 dispatch 后结束回合；结果批量唤醒。
- Claude 额度只用于 Opus 的规划、验收和有限次数唤醒；子任务额度落在 OpenCode Go。

## 源码索引

| 主题 | 源码 |
|---|---|
| 两类子代理用户说明 | [docs/user/subagents.md][docs-subagents] |
| 原生优先、禁止后台原生 Agent | [orchestrationInstructions.ts][t3-instructions] |
| `delegate_task` 工具说明 | [tools.ts][t3-tools] |
| delegate schema、wait 和 worktree | [orchestratorMcp.ts][t3-contract] |
| target 校验、spawn、completionWake | [OrchestratorMcpService.ts][t3-service] |
| 子线程创建和 task-only prompt | [Orchestrator.ts][t3-orchestrator] |
| 16KB 内联回传 | [Orchestrator.ts][t3-inline-budget] |
| completion delivery 状态机 | [Orchestrator.ts][t3-delivery] |
| 短模型目录 | [OrchestratorMcpService.ts][t3-capabilities] |
| 延迟工具 schema | [McpHttpServer.ts][t3-tool-search] |
| Claude subagent cache TTL | [ClaudeAdapterV2.ts][t3-claude-cache] |
| handoff token 预算 | [handoffBudget.ts][t3-handoff-budget] |

[docs-subagents]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/docs/user/subagents.md
[t3-instructions]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/packages/provider-core/src/server/orchestrationInstructions.ts#L10-L18
[t3-tools]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/mcp/toolkits/orchestrator/tools.ts#L92-L110
[t3-contract]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/packages/contracts/src/orchestratorMcp.ts#L172-L259
[t3-service]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/mcp/OrchestratorMcpService.ts#L2970-L3163
[t3-orchestrator]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/orchestration-v2/Orchestrator.ts#L10248-L10513
[t3-inline-budget]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/orchestration-v2/Orchestrator.ts#L995-L1019
[t3-delivery]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/orchestration-v2/Orchestrator.ts#L15559-L15738
[t3-capabilities]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/mcp/OrchestratorMcpService.ts#L316-L371
[t3-tool-search]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/mcp/McpHttpServer.ts#L1690-L1810
[t3-claude-cache]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts#L2440-L2465
[t3-handoff-budget]: https://github.com/pingdotgg/t3code/blob/66cc44d75b95b76933443b6864054a5354d52c27/packages/provider-core/src/server/handoffBudget.ts#L9-L70
