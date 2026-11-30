# T3 Code 与 Marionette 主子代理路由

2026-11-30 · 源码调研与设计草案 · Marionette `888c3f2a` / T3 Code `a6c4d640`

## Marionette 首批实现

Ctrl K →「子代理路由」可按优先级排列 Agent 和白名单内的模型，禁用 Agent 或共享模型来源，并控制 Host 自动选择时是否接纳额度未知或过期的目标。规则保存在本地配置。主代理经 `marionette_agents_list` 发现目标，经 `marionette_models_list` 查看逐模型资格和计费来源。该设置作用于普通会话和员工会话通过 Marionette 发起的任务。

点名时校验指定 Agent 和模型。省略目标时按可派规则、项目默认和优先顺序选取。宿主在新建、启动、恢复和继续任务时校验可派规则。回执保留选择依据、绑定的共享来源和 worker 自报的模型。共享额度读取已有快照，显示时间、窗口或余额。原生订阅和无法唯一归属的账户显示未知。DeepSeek → Claude 和真实账号额度仍待端到端验证。

T3 Code 让主代理先读当前项目可用的 provider 实例和模型，再由主代理选目标，最后由 Host 校验并起子会话。用户可以在请求中 `@` 模型。源码里的模型隐藏与排序会改变发现结果，执行时有另一套校验。Marionette 已能从一个 ACP Agent 派到另一个，最值得补的是一份统一候选清单和一套 Host 执行的可派策略。额度用来解释候选是否可用，自动优先级由用户决定。

## T3 Code 如何把子代理找出来

| 环节 | 实现 | 值得借的点 |
| --- | --- | --- |
| 用户表达 | 正常说「交给某模型」，也可 `@` 模型以消歧。主线程继续用原模型 | 固定会话和指定子任务目标是两件独立操作 |
| 主代理获得工具 | 各 provider adapter 把编排规则交给 Agent。源码区分原生子代理与 `delegate_task`，跨 provider、后台、独立 worktree 或额外设置走 Host 委派。ACP 有首轮提示注入、延迟工具发现，以及工具未暴露时的传输后备 | 首轮说明什么时候需要发现、什么时候调用，先让支持的 Agent 稳定看到工具 |
| 候选发现 | 指令要求首次派工前调一次 `orchestrator_capabilities`，出错或用户换目标再重查。返回父会话继承项、实例、能力约束、模型及选项。安装、启用、认证、V2 adapter 和当前项目设置影响资格，目录也可能依工作目录变化 | 一次回答「这里有哪些能派、可以用什么模型、为什么不可派」 |
| 目标解析 | `target` 可显式给 `providerInstanceId`、`model`、`options`。只给 driver 时在该 driver 的健康候选里优先父实例，再按列表找项目已启用实例。两者都不写时继承父实例。同实例省略模型继承父模型，其他实例取该实例目录首个模型 | 对目标缺省值写清规则，明示目标失败时让用户知道原因 |
| Host 下发 | 已告知的实例和模型还要做执行检查。模型清单非空时校验公开 ID 或别名，清单为空允许尝试交给 provider。子任务权限受父级限制。`shared` 默认、`worktree` 可选，工作树从父 commit 开出 | 发现用于决策，真正的许可、工作区边界和权限在执行端再判 |
| 回执与界面 | 默认 `async`，回 `taskId`、子会话与下一步。`wait` 仅用于当前回合依赖结果，最长 45 秒，问题或审批会结束等待。Host 交还完成结果，父级可看到审批，用户能打开可交互的 Host 子会话；原生子代理跟踪能力取决于 provider | 主会话收回执、任务卡可打开、状态看得懂，避免频繁问子代理状态 |

上表依据 [T3 用户手册](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/docs/user/subagents.md)、[编排注入指令](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/packages/provider-core/src/server/orchestrationInstructions.ts)、[MCP 数据契约](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/packages/contracts/src/orchestratorMcp.ts)、[能力发现与路由服务](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/apps/server/src/mcp/OrchestratorMcpService.ts)及[结果送达测试源码](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/apps/server/src/orchestration-v2/DelegatedCompletionDelivery.test.ts)。

### 用户提出的三个要素

1. **主代理读额度。** T3 的能力返回有 `constraints` 和 `canRunChildTask` 等字段，所核对的目标解析与这些返回字段不含余额、订阅窗口或额度评分。T3 有独立的用量体验。Marionette 可把已绑定账户的额度状态加入候选行，仍由 Host 判定配额是否可用。 [T3 能力返回契约](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/packages/contracts/src/orchestratorMcp.ts)、[仓库既有对标](t3code-feature-audit.md)
2. **提供商和模型开关。** T3 有实例启用和项目实例设置。模型的隐藏配置进入 `listCapabilityModels`，`requireAdvertisedModel` 则读实际目录，发现阶段的隐藏不能当作执行层禁派。Marionette 建议保留独立的「允许成为子代理」设置，并在显式点名和自动分配时都执行。 [T3 服务源码](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/apps/server/src/mcp/OrchestratorMcpService.ts)
3. **排序。** T3 的 `modelOrder` 给能力清单排序，收藏、自定义、继承中模型等影响清单露出。缺省跨实例选模型用该实例目录首项。源码里能确认列表偏好，尚无证据支持会按剩余额度或给定的跨 provider 优先级自动派工。Marionette 可让用户把可派目标排优先级，只在未点名目标时使用。 [T3 服务源码](https://github.com/pingdotgg/t3code/blob/a6c4d64014b1ff4f700d2e1cbebe40f47638abdb/apps/server/src/mcp/OrchestratorMcpService.ts)

## Marionette 现状与 DeepSeek 派 Claude 的可能路径

| 入口 | 候选和默认 | 已有门禁 |
| --- | --- | --- |
| 普通对话 `marionette_delegate_task` | `marionette_agents_list` 返回 Agent ID、名称和启用信息。`marionette_models_list` 读取运行中会话广告的模型，冷 Agent 退回可用的桥接写法。显式 `agentId` 优先，省略取启用列表首项。未填模型时会先尝试继承父会话的引擎模型，父会话使用原生模型时才不继承 | 全局派活注入开关、父会话与子 worker 身份、权限约束、请求幂等。实际 Agent 能拒绝模型 |
| 员工 `marionette_task_start` | `marionette_agents_list(projectId)` 额外返回项目是否允许，模型工具读引擎目录。显式 Agent、项目默认 Agent、启用列表首项依次解析，之后校验允许名单。模型走显式选择或项目默认 | 员工暂停、后台、项目权限、`allowedAgents`、job 审批与预算。若第一项不在允许名单里，当前逻辑可能直接拒绝，未在这里遍历名单寻找下一项 |
| 用量面板 | Rust 已有 provider usage 探测、engine quota 与来源去重。前端有额度窗口、余额、快照过期标记和来源别名 | 未发现这些数据进入上述两套派工候选排序。普通派活已有遇到额度错误后的恢复逻辑，和启动前选目标属于两个阶段 |

普通派活工具说明里简写了「省略模型用 Agent 默认」，实际存在父会话引擎模型继承。统一发现时要把真实默认模型和计费来源一起写出来。 [普通派活及模型解析](../../src-tauri/src/delegation.rs)、[员工候选及派工](../../src-tauri/src/chief/broker.rs)、[员工项目策略](../../src-tauri/src/chief/policy.rs)、[额度查询](../../src-tauri/src/engine_gateway/quotas.rs)、[用量 API](../../src/lib/api.ts)

朋友描述的行为有三条可验证路径。主代理可能在目录中看到 Claude Code 后显式指定 `claude-code`，省略字段时也可能命中启用列表首项，员工会话还可能命中项目默认 Agent。若父会话是 DeepSeek 引擎模型，Claude Code 充当执行 Agent 时仍可能接到继承的 DeepSeek 模型，取决于桥接可用性。要确认该次案例，需对照主代理工具入参、任务账本中实际 `agentId`／`model`、启动记录和计费来源。单看卡片的「Claude」只能识别执行 Agent。 [普通派活](../../src-tauri/src/delegation.rs)、[模型桥](../../src-tauri/src/model_bridge.rs)、[员工项目策略](../../src-tauri/src/chief/policy.rs)

## 建议设计

### 候选清单与执行校验

- **一行对应实际可以启动的组合。** 记录执行 Agent、模型真实 ID、计费来源 ID、模型来自 Agent 自身或共享引擎、项目是否允许、能力和当前原因。稳定 ID 区分 Claude Code、Claude 模型和 Claude 订阅账户。共享订阅在多个 Agent 出现时仍指向同一个额度来源。原生 Agent 取不到精确模型清单时可以展示「Agent 默认」候选。严格模型限制下，只有可核对实际模型的候选能放行。
- **统一只读发现。** 为普通派活和 Chief 提供同一份 Host 候选视图，把各自授权范围作为输入。支持按 Agent、模型、用途筛选，包含可派候选和必要的不可派理由。首轮可提供少量可用项和搜索。用户已经精确点名时允许单次派发，由 Host 返回纠正建议。复用现有目录与缓存，避免逐家冷启动登录或频繁探额度。
- **执行时重判。** 显式点名也检查启用、权限、允许列表、模型可用性和共享通道。已知封顶且有可信重置时间时给出可恢复阻塞。用量过期或未知要显式返回，不默认成额度耗尽。方案可约定自动路由优先已知可用，未知项仅当用户允许时才加入自动候选。省略模型但有硬模型限制时需要能确定最终模型。已选目标在排队、恢复和执行前校验，发现权限变更时向用户说明。

### 用户设置与优先级

设置可从现有 Agent／模型页打开「子代理」区。两级开关分别管 provider 实例／执行 Agent 和该实例下的模型，员工项目的既有授权继续生效。共享来源若跨多个执行 Agent，给它统一的授权开关并显示落到哪些路径。新策略迁移时保留已有可派范围，提供可见的「未配置优先级」，用户可逐条限制。在严格限制已启用的作用域里，新发现或未能验证的模型需经授权后加入。

自动路由先过滤硬门禁和任务要求，再用当前可信额度排除暂不可用项，之后按用户排列的候选选首个匹配。第一版可用一张全局名单加项目收窄，角色专属顺序在复盘中确有需要时再加。顺序可拖动并提供键盘「上移／下移」。暂未配置时保持兼容顺序，但在候选与归因里显示该选择来自原有默认。用户显式点名始终优先，目标被禁用、额度不足或模型不可用时，回报原因及可用备选，由用户决定是否改派。

```text
可作为子代理                           未指定目标时按此顺序
1  DeepSeek Harness  ·  DeepSeek Flash  ·  可用
2  Codex             ·  已选模型         ·  可用
3  Claude Code       ·  Claude Sonnet    ·  额度未知，需确认
   Claude Code       ·  Claude Opus      ·  禁止委派
```

任务回执显示「DeepSeek 发起 → Claude Code 执行 · Claude Sonnet · 使用 Claude 订阅」，并带 `用户指定`、`项目默认` 或 `优先级第 2 项`。如果切换涉及新计费来源或更高权限，按已有审批或先询问再建新任务。保留 `requestId` 幂等、只传自足目标、原生子代理的标记和现有任务回执。宿主控制范围内的委派可以强制执行候选规则，CLI 自带原生子代理的约束能力取决于对应 adapter 与工具控制面。

### 额度能看到什么

向模型提供候选所用账户的最小配额摘要。包括来源 ID、采样时间、各窗口的已用比例和重置时间，或供应商实际给出的带币种余额，以及 `可用 / 紧张 / 耗尽 / 过期 / 未知`。用户侧用量页可展示所有已接入来源，主代理从候选接口只看与当前任务授权相关的来源。统一使用应用现有用量源与桥接来源映射。短窗、周窗与金额各自展示，近似用量和实报额度注明来源，异种单位之间不做统一百分比排名。

例：DeepSeek 主会话请求独立审查，项目允许 Codex 和 Claude Sonnet，省略目标时 Codex 排在前面。Codex 的短窗已满，Claude Sonnet 已授权且额度可用，自动策略可选 Claude 并给出理由。若用户明确要求 Codex，显示重置时间及可选目标，由用户决定是否改派。若 Claude 出现在模型共享桥和原生 Agent 两处，二者共用额度时应一起受到封顶影响。

## 落地顺序与验证

| 阶段 | 内容 | 验收样例 |
| --- | --- | --- |
| P0 | 对照现行工具入参与回执，补计费来源和默认解释，定义统一候选视图及稳定身份 | DeepSeek 主会话能发现 Claude 能力。温／冷 Agent、显式／继承／桥接模型均能从回执说清实际选择 |
| P1 | 在两条 Host 派活链路接硬策略，做来源、Agent 和模型开关及可达默认顺序 | 禁止 Sonnet 后，显式点名、别名、桥接或缺省都无法起该目标。员工只看到获准项目，策略改变后旧队列显示等待处理。普通手动选模型有独立使用权限 |
| P2 | 合并缓存额度与可用性理由，并接排序、回执与错误恢复 | 测充足、短窗满、未知、过期、多个模型同账、余额类 quota，以及并发时重试不重复派工。拿同一任务分别验证指定目标和自动选择 |

真机验证用 DeepSeek Harness 主会话及一套已登录的 Claude Code／Codex，分别跑普通代理与员工入口。对照工具参数、任务账本、实际模型和账单来源，再用只读与写入审批场景验证权限继承。当前对 T3 Code 的结论来自固定快照的源码和文档，朋友描述的具体回合尚待运行记录确认。员工界面如何承载任务与阻塞见 [员工模式体验升级方案](../plans/plan-staff-experience.md)。
