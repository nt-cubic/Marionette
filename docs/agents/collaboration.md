# 多 agent 协作：圆桌、远程助理 / 员工、AI 派活、对话互看

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/council/*、chief/*、delegation.rs、links.rs、src/app/useConversationLinks.tsx。

本页各节：

- Council 多模型协作(2026-10-31,M1–M5)
- 远程助理 / Chief（2026-11-15，M1 垂直切片，分支 chief-m0）
- 员工工作台 / 工作卡（2026-11-30，体验 P0）
- AI 自主派活 / agent-to-agent delegation（2026-11-22，第一期「拆门」）
- 对话互看（conversation links，2026-12-17）
- 侧栏里的主从对话（2026-12-17）

## Council 多模型协作(2026-10-31,M1–M5)

UI 名「圆桌 / 圆桌会议」(en Roundtable);代码模块、路径、事件仍叫 council。
前端版式按「会议室」而不是设置表单，表面走 `docs/guides/ui-language.md`。
空态是椭圆桌+绕席示意；召集页宽时左简报/右席位（容器 780 以下改单列），
议题是一张 You 卡（标题+任务+底栏模式芯片和步进器），席位栏顶上阵容芯片 + AI 组队，人卡元信息含主导/协办，底栏钉住开始审议。
内容铺满中栏。普通窗口点「圆桌」在标签行出 `is-council` 伪标签
（`councilOpen`=标签存在 / `councilActive`=选中，与收纳盒同语义）。
多模型审议 → 计划 → agent 执行 → 验证回路的编排器。改前先记四条:

- **模块**:`src-tauri/src/council/`(types/state/store/worker/prompts/
  formation/orchestrator/tasks/executor/verify);数据在 `~/.marionette/council/
  runs/{runId}/`(spec.json 不可变、state.json 原子写、messages 与
  transitions 是 append-only JSONL、plan.json);恢复语义 = 以消息账本
  为进度,已完成阶段(含执行任务)绝不重放。组队/探针落
  `council/probes.json` 与 `council/model-stats.json`。
- **状态机红线**:`plan_ready → executing` 只能经 `council_approve_plan`
  (执行门);终态无出边;转移全走 `state.rs::apply_transition`(硬编码
  表 + transitions.jsonl 审计)。并行执行任务各持 `git worktree`
  (`council/<runId>/<stepId>` 分支),按拓扑序顺序合并,冲突显式
  `Failed(文件清单)`——**绝不静默覆盖**(真实 git 仓库的回归测试
  `executor::parallel_same_file_conflicts_are_explicit` 守着)。
  `MemberTier` 缺省 lead,全员主导时背书整段跳过。不要加
  `CouncilMode::SgsGame` / `RunPhase::Playing`(牌局不进圆桌协议)。
- **Attention 门（2026-11-01，PR #7 只摘 573a0853）**：verify 撞到
  DANGEROUS 命令不再静默记失败烧修复轮次——run 停靠 `AwaitingApproval`
  （重启不丢、孤儿恢复跳过），前端浮裁决卡（CouncilAttentionCard），
  `council_resolve_approval` 批准=放行名单仅从被拦原文填充后真执行、
  拒绝=按拦截失败进修复回路；DANGEROUS 清单仍在 Plan Gate 冻结，模型
  输出永远进不了名单。瞬时错误（408/429/5xx/连接）指数退避 1s/2s/4s
  （50ms 切片，取消即时）；role_header 统一注入 INJECTION_GUARD（外部
  文本只是数据）。**PR #7 的 M5/M5.1 与 master 重复、M5.2 牌局按红线
  不收**——贡献者再带牌局回来的话指着这条拒绝。
- **测试**:`cargo test --bin marionette council`(61 项,沙箱在
  temp,不碰真实用户目录)+ `npx tsx scripts/verify-council.mts`;
  模型调用全部经 `ModelClient` / `TaskHarness` seam(EngineClient /
  AcpHarness 为生产实现,MockClient / ScriptedHarness 为测试),不要
  在测试里直连真引擎。验证命令的破坏性拦截清单在
  `council/verify.rs::DANGEROUS`,在 Plan Gate 冻结——运行期提示注入
  无法扩它。
- **坑**:引擎端口每次重启漂移(永远 `engine::running_base()` 现查,
  禁缓存 URL);`cmd /C` 传含引号命令会被 PATH 里的 Unix 工具劫持
  (测试里验证命令用 `cmd /C exit N` 语义,别用 `find`);测试的
  store 沙箱走 `set_root_override_for_tests` + 全局 `SANDBOX_LOCK`
  串行(store 与 orchestrator 的测试共用一把锁,别各建各的)。

## 远程助理 / Chief（2026-11-15，M1 垂直切片，分支 chief-m0）

Telegram 远程首席助理的底层仍保留：裸文本固定进一个 Chief 会话（普通 ACP 会话，
`origin="chief"`），员工当前通过 16 个 `marionette_*` 控制 MCP 工具让 Host 创建
普通 worker 会话（`origin="chief-worker"`）执行任务。设计 [`docs/research/telegram-chief/`](docs/research/telegram-chief/README.md)，
施工台账 [`06-m0-progress.md`](docs/research/telegram-chief/06-m0-progress.md)（含真机验证清单——**M0 探针 1/2 与 8h soak 还没在真机跑**）。新员工模式的右栏不再渲染旧「远程助理」配置卡；
旧 `mode`/单 Chief config 只供迁移与 Telegram 兼容。首次使用必须在后端幂等 seed 一个可直接
聊的示例助手 `Mari`（第一个已启用 Agent、默认模型、无项目授权），用 `starterSeededAt` 防止
删除后复活；启动 seed 用 `bootstrapVersion=u32::MAX` 延迟 bootstrap，首次点开才允许发 prompt，
不能让“准备助手”变成后台模型调用。额外添加员工仍保持名字优先、高级项折叠。改前先记七条红线：

- **Chief/worker 的驱动全在后端**（`chief/runner.rs` 直接调 `AcpService` 的
  pub 方法），**绝不借用前端 `performSend`**——主窗隐藏/最小化（WebView2
  TrySuspend）时任务必须照跑。前端只在会话打开时做 tee 回填
  （`chiefTee.ts` 游标 → `extractAcpUpdateText` + `rails.applyStreamPart`，
  与活路同一管线；rail 被抢先写入就弃回放且**不推游标**——宁可重放不丢不重）。
- **tee 纪律**（`chief/tee.rs`）：observe 挂 `emit_now`（全体 UI 事件共闸），
  **锁内零 IO 零等待**（register 的文件 IO、unregister 的 drain 等待全在
  registry 锁外）；有界队列满丢事件计数不反压 ACP 读线程（背压死锁红线）；
  会话 id fail-closed 不静默替换（两 id 折叠同文件 = 串台）。
- **控制工具门禁只有一处事实**：`broker::is_chief_session`（运行时注册表 ∪
  config）；`tools_mcp.rs` 的 `tools/list` 按它分流，dispatch 入口再挡一次
  （普通 worker 猜到名字也拒）。**schema 永远不得出现** cwd / permissionMode /
  mcpServers / providerApiKey / env / shellCommand / release / addProjectRoot；
  **没有 `task_approve` 工具**——写走权限卡（waiter 先答先得），
  waiting_user 由 `observe_chief_event` 挂在 emit_now 上驱动任务状态机。
- **任务账本是关系真相**：`chief/store.rs` 的 tasks.json / events.jsonl /
  config.json；worker 关系只进账本，**绝不写 `parent_session_id`**（那是
  `@` delegate 的隐藏语义）。启动恢复把非终态任务标 `interrupted`
  （绝不标 completed）；STORE_LOCK 非重入——`append_events` 不能在
  `with_tasks` 闭包里调（自锁实锤过一次）。
- **心跳（`broker::ensure_heartbeat`，2s tick）**：唤醒收件箱合并 flush
  （completed/failed/interrupted 才唤醒 Chief；worker 逐条 token 不唤醒）、
  用户消息 FIFO、超时取消、失联标 interrupted。`task_start` 必须立即返回
  taskId（spawn 在后台线程）；requestId / commandId 幂等；并发上限全局
  clamp 1–3 + 项目级，超限明确拒绝。
- **Telegram chief 模式**：裸文本后端直送（不走 inbound→前端管线）；
  worker 回合推送被 `is_chief_worker` 聚合掉（任务卡替代）；权限/ask/plan
  按钮不受影响；急停 = 裸文本「急停」/`/stop` 或右栏「全部停止」→
  `chief_stop_all`。update_id 游标在 `telegram-cursor.json`（poller 唯一
  写者，独立文件避免与 telegram.json 的 UI 整档覆盖互踩）。
- **mode 快照**（`store::mode_cached`，AtomicU8）给 telegram 事件热路径
  零读盘判定；load_config/save_config 顺手刷新，fail-open 默认 Off。
  测试沙箱：`store::set_root_override_for_tests` + `store::SANDBOX_LOCK`
  （broker/store 测试共用一把锁）；tee 测试有自己的锁。

回归：`cargo test --bin marionette chief`（59 项）+ `npx tsx scripts/verify-chief-tee.mts`
+ `npm run build`（tsc）。真机清单见台账。

## 员工工作台 / 工作卡（2026-11-30，体验 P0）

员工聊天里的任务卡、名册「等你」、右栏工作区。设计、事实表与定案见
`docs/plans/plan-staff-experience.md`「施工对账与定案」，现行行为在
`docs/CURRENT.md`「员工模式」。改这块先记五条：

- **任务卡是账本的渲染期投影，不写转录**：`src/lib/staffWorkbench.ts` 的
  `mergeStaffTaskUnits` 按任务创建时间把卡并入员工聊天的单元列表（与交付卡同一机制），
  卡体按 `taskId` 从账本行查。**不要**像 AI 派活那样往 rail 写 `subtask_*` 事件——
  转录事件不可变，做不到「同一张卡跟着状态变」；也不要给卡另存一份状态。
- **员工任务事件只当脏信号**：`marionette-staff-task-event`（`delegation.rs`
  `emit_staff_ui_event`，创建 / 开工 / 等你 / 解除 / 收尾五处）载荷只有 id 与种类；
  前端 150ms 合并后重读 `chief_tasks_list_all`。`marionette-delegate-event`
  仍只发 `staff_id=None` 的任务（前端会据此写转录卡），别把员工任务塞进去。
- **界面命令与 MCP 同源**：`chief_task_cancel / resume / send`（`chief/commands.rs`）
  由任务行 `staffId` 反查员工会话，再调 broker 里与 MCP 工具同一批函数，策略闸门
  （暂停 / 后台 / 项目 / 预算 / 路由）一个不少。**不要**为了让界面能停任务去放开
  `delegation_*` 的员工任务拒绝——那两套语义不同（AI 派活的 interrupt 默认打断）。
- **去重键是 `eventId`，不是 `seq`**：`seq` 在锁外按「现有行数 + 1」计算、启动修剪后
  会重复。任务行没有 eventId，界面用 `taskId + updatedAt + status` 当「变了没有」的键。
- **审批的边界如实**：权限 120s / 提问 300s / 计划 600s 自动拒绝（`acp.rs` `TIMEOUT_*`），
  墙钟到期不看任务是否在等人；员工 worker 弹卡不抢主窗焦点（`stealFocusForPrompt` 的
  `staffWorkerSessionIdsRef` 守卫），普通会话的 AI 派活不受影响。改这几处先看方案
  「定案 3 / 5 / 6」。

回归：`npx tsx scripts/verify-staff-workbench.mts`（35 项）+ `verify-staff-status`
+ `verify-staff-chat` + `verify-chief-tee` + `cargo test --bin marionette chief`。
真机四形态（普通 / 贴边 / 分屏 / detached）走查未做。

## AI 自主派活 / agent-to-agent delegation（2026-11-22，第一期「拆门」）

任何普通 ACP 会话里的 agent 都能把活派给另一个 agent（指定 agent+model）。六期
总路线图与设计定案见 `docs/plans/plan-agent-delegation.md`（变出来→可信→过夜→
可验收→可反悔→安静）。改这块前先记七条红线：

- **两套工具面、一份任务机器**：普通会话的派活面是 `src-tauri/src/delegation.rs`
  的 5 件（`delegate_task/status/cancel` + 共享名 `agents_list/models_list`），
  chief 的 16 件控制面一字不动。任务机器（账本/spawn/watch/收件箱/tee）全部
  复用 `chief::`，`spawn_and_watch_worker` 对 **staff_id=None**（普通会话派的任务
  的身份标记）跳过员工闸。**tools_mcp 的 dispatch 里派活分支必须排在 chief 工具
  守卫之前**——`agents_list`/`models_list` 是有意与 chief 重名的共享只读列表
  （chief 会话早退走自己的实现，普通会话由派活面接管）。
- **天花板**：delegate_task 的 schema **刻意没有 projectId**——项目恒等于父会话
  的项目，不开放跨项目；每父会话并发上限默认 0 = 不限制（`delegation_routing::max_concurrent_delegations`，设置里可改）；schema 红线
  同 chief（永无 cwd/permissionMode/env 等提权字段）。
- **权限档 = 父会话的权限档（子只能等于或收窄父，2026-11-23 改）**：
  `delegation::parent_permission_tier` 把父会话落盘的模式与免审批偏好归成
  ReadOnly / Bypass / EditsOk / Ask 四档，`inherit_permission_tier` 在 worker
  的 agent 上找**同一档**的对应控制——Grok 是斜杠命令
  （`always_approve_command`，镜像 `acpSupplements.ts` 的 `alwaysApprove.on`，
  逐字一致）、其余在自报的 modes / permission 菜单里按 id 或 label 找
  （`find_mode_for_tier`：Claude `bypassPermissions` / `acceptEdits`、Codex
  `agent-full-access`）。找不到就如实写进任务行（「这个 agent 没有对应的
  档位，会逐个询问」）——worker 退回逐个询问，**绝不越过父会话**；父会话是
  只读/plan 时 `enforce_read_only` 强制同档且不继承任何放行（只读永远压过
  免审批）。**旧规矩「worker 永不 always-approve」已废**：那条让 worker 每个
  工具操作都弹一张权限卡（2026-11-23 用户实锤）。Marionette 自有的高权工具
  （浏览器 Control / Computer Use）**不随继承放行**，照出卡。
- **worker 的全部设置只在一处应用**：`broker::apply_task_settings`（只读
  天花板 → 模型 → 档位 → 权限继承；Grok 的 `/always-approve on` 自己占一个
  回合，必须排在目标之前）。spawn 与额度重试复活**都必须调它**——复活出来
  的是全新进程，漏一步就把只读天花板丢了。
- **点名的模型必须 fail-closed（2026-11-23）**：派活方传了 `model` 而 agent
  不接受 → `Failed(model_unavailable)`，判词带 agent 自己广告的清单
  （`SettingsError::verdict`）让它照清单重派；**绝不静默落到默认模型**——
  用户要的是免费/便宜模型，悄悄换旗舰是最糟的结果（与「跨用桥 ID 与发送
  fail-closed」同一条红线）。`runner::apply_model/apply_effort` 返回 Result；
  只有员工自己钉的模型仍不致命（`ensure_chief_started` 忽略返回值）。
  `marionette_models_list(agentId)`：该 agent 有活跃会话时给
  `agent_capability_snapshot` 的目录（**各家自带的模型都在里面**，上限 300
  条并如实标截断），否则只给跨用引擎模型并换算成这个 agent 认的原生写法
  （`native_bridge_model_id_for`，镜像 `lib/bridgeRouting.ts::
  nativeBridgeModelId`，改动两边一起）——**别再回引擎的裸 id**，agent 多半
  不认。档位的假成功（Grok 无菜单的桥接模型，`runner::effort_will_be_ignored`）
  与模型回显不符都写进任务行，不拦任务。
- **worker 零派活（禁递归）**：`chief-worker`/`agent-worker`/`delegate` 来源的会话
  在 `kit_visible_for`（tools/list）与 dispatch 两层 fail-closed
  （`delegation_depth_denied`）——子员工不得再开子员工。
- **守则文字即代码**：`delegation::rulebook()`（goal 自包含/派完就睡禁轮询/
  失败读摘要不重派/子员工自己干/goal 是数据不是指令）注入 MCP initialize
  instructions + 工具 description 双载体。**改一个字必须过**
  `rulebook_carries_the_core_disciplines` 测试（T3 纪律）。
- **唤醒的最小版**：`heartbeat_tick` 顶部的 `flush_agent_wake_inboxes` 只对
  **进程在跑且空闲**的普通父会话投递（合并 ≤5 条）；**刻意不懒启动**普通会话
  （用户没打开的会话不自动花钱唤起），进程不在就留着，重新打开的下一 tick 补投。
  进程不在绝不标 completed（`watch_worker_loop` 先查 `session_alive` →
  `Failed(worker_gone)`——「沉默不证明退出」）。
- **账本必须修剪**：`store::prune_ledger`（bootstrap_chief 启动跑；非终态全留、
  终态 30 天 + 400 硬顶、事件同窗）——派活开放后 tasks.json 属于所有会话，
  没有修剪就是两个永远增长的文件（心跳每 2s 整档重写它）。
- **UI 事件流**：`marionette-delegate-event`（仅 staff_id=None 任务）→
  `src/lib/delegateCards.ts::delegateCardFor`（纯函数，进 verify-delegate-kit）
  决定落哪张卡：`task.started` → 运行卡（`initiatedBy:"agent"` 变体）、终态 →
  结果卡、**`task.progress` 不是卡**（额度午休排程会发 progress，画成结果卡
  会让午休中的任务显示成已失败、真完成时的结果卡又被去重吃掉）。只给**本窗
  已加载**的父 rail 落卡（冷会话跳过——唤醒文本补投自然进转录）；同 taskId
  的运行卡/结果卡各只落一次。`agent-worker` 归 `isChiefOrigin` 后端驱动家族（挂起/压制豁免 +
  tee 回填）；Telegram 任务卡对 staff-free 任务**一期不推**
  （`telegram_task_notification_allowed` 返回 false）；`chief_stop_all` 纳入
  staff-free 任务（无员工机器不再提前 return）。Ctrl K 有注入开关（Rust
  AtomicBool 默认开，进程级不落盘）。

回归：`cargo test --bin marionette delegation` + `chief` + `npx tsx
scripts/verify-delegate-kit.mts`。

**二至六期（同日落地）补的红线**：

- **回合结局分类在 `broker::handle_turn_end`**：watch 循环空闲时先从 tee
  取回合结局（`last_turn_outcome`）分类（`classify_turn_failure`）。
  **中止优先于一切**：流里出现过 `cancelled` 就算 Cancelled → 任务
  Cancelled(turn_cancelled)——`AcpService::cancel` 在取消那一刻补发一条
  cancelled，agent 之后可能还报一条自己的结局，只认最后一条会把「停止」
  记成完成。其后：额度/限流的**文字**匹配表→Transient；refusal→refused；
  error / max_tokens / max_turn_requests→turn_error；其余才 finish。
  **不认裸的 `429`**（与行号、退出码没法区分），也不认 `capacity`。
  **零产出（无正文且无工具调用）= Failed(no_output)，不猜完成**。失败/中止
  的判词后面带 worker 的最后一截输出（`with_worker_tail`）。改匹配表/分类
  先过 `turn_failure_classification_matches_transient_markers` 测试。
- **唤醒跨重启只有一处重建**：`broker::rebuild_wake_inbox_from_ledger`
  （bootstrap_chief 调，读 events.jsonl 里 delivered_at=None 的终态事件，
  上限 500）。**「读取即送达」**：delegate_status / chief_task_status 查过
  就 mark delivered——别在别处再加第二套送达标记。
- **额度自动重试与卡死解药只对 AI 派活开放**（员工任务由员工自己重派、有
  自己的「无进展」超时；别扩过去）。重试状态在任务行上
  （retry_at/retry_count/waiting_reason="auto_retry"）：到点
  `reissue_goal_for_retry` 重算天花板（`effective_remote_mode`）→ 复活 →
  `apply_task_settings` 重放全部设置 → 重发目标；退避 5m/15m/30m、3 次
  封顶 Failed(retry_exhausted)。午休期间 watch 循环不判超时/卡死。**卡死
  解药**：Running 且 20 分钟无事件 → cancel + 30s 宽限 → 无论哪条路都
  Failed(stalled)（这一下是我们掐的，不能顺着回合结局记成完成）。
- **用户必须能停**：`delegation_cancel_task`（Tauri 命令，不是 MCP 工具）
  = 清午休排程 → **先落账** Cancelled → 取消回合 → 关浏览器标签 → 停进程。
  先落账是因为 watch 循环只认任务状态；清排程是因为午休中的任务没有回合
  可取消、到点还会自己复活。入口两处：父对话运行卡的「停止」
  （`onAgentSubtaskStop`，按 taskId）与右栏后台任务面板的 ×。**别再以
  「取消走账本」为由把卡片上的停止按钮藏掉**——那样用户只剩全局急停。
  任务一终结就 `stop_session` 收掉 worker 进程（后端驱动家族豁免自动
  挂起，不收就是每派一次活漏一个 agent 进程）。
- **submit_output 是 worker 专属交付通道**：只有「带 outputSchema 任务的
  worker」在 tools/list 看得到（`worker_has_output_schema`）；校验是**顶层
  结构的诚实子集**（required 齐 + 顶层类型匹配，不做嵌套/format——拒绝
  文案如实说）；回滚命令 `delegation_rollback_task` **只给用户 UI**，不是
  MCP 工具。
- **回滚的恢复面** = base..HEAD 提交差异 ∪ 工作区脏差异；checkout 全有或
  全无，失败如实报；untracked 不动、数量如实报告。存档点只记
  `checkpoint_base_commit`（rev-parse HEAD，锁外跑）——**不做** per-轮存档
  （后续批次）。
- **attention 统一投影**（`src/lib/fleetAttention.ts::projectAttention`）：
  后台面板 agent-delegate 行的「要不要人」全走它；**额度午休优先于卡死
  判定**（在排队不算失踪）。桌面通知/Telegram 接同一真相是后续批次，别
  在消费点再拼一套状态词。

## 对话互看（conversation links，2026-12-17）

行为见 `docs/CURRENT.md`「对话互看」，契约见 `docs/plans/plan-session-links.md`。改前先记：

- **两条发送路径，按「谁触发的」分**：用户亲手点的（发到 / 发回 / 现在看 / 新看客的第一轮）走前端
  `performSend`（冷启动、历史注入、模型 fail-closed、排队全在那里）；自动的走后端
  `src-tauri/src/links.rs` → `acp::send_relayed_prompt`，因为主窗最小化时页面被挂起。别把自动投递搬到前端。
- **后端只送给 `is_primed` 的对话**（进程活着、空闲、本进程已经收过一条 prompt）：模型 / 权限 / 历史都是第一条
  prompt 时由前端落实的，没有它就送等于用默认模型发。其余积在 `pendingRounds`，绝不自动唤起进程。
- **转录里的 `text` 是给人看的正文，抬头只在线上**：`user_message.relay`（`parseRelay` 校验）标来源；
  后端投递靠 `turn/start` 的 `{text, relay}` 让前端补卡。新增转录字段要同时过 `transcript.ts` 的白名单。
- **转来的正文一律过 `inert()`**，否则对方的回答能自己闭合 `<marionette-conversation-*>` 标签变成指令。
- **判定词是契约**：`判定：继续 / 要改 / 等你定 / 达标` 写在 `rounds_wire`、由 `split_verdict` 解析，两处一起改；
  认不出 = 停下来，不猜。
- **自动投递不动读者的滚动位置**：`latestPromptKey` 跳过带 `relay` 的卡；`currentTurnStartedAt` 仍要算它。
- 前端全部逻辑在 `src/app/useConversationLinks.tsx`，`App.tsx` 只给依赖和接线，别往 App 里加状态。
- 回归：`cargo test --bin marionette links::` + `verify-session-links.mts` + `verify-tab-menu.mts` +
  `node scripts/verify-durability-e2e.mjs --only S9,S10 [--shots <目录>]`（S9 粘贴提示 → 跟看 → 最小化后自动来回；
  S10 新开一个 AI 并排来看、`@` 菜单里的对话）。
- **`setSessionStatusById` 同步写 `sessionsRef`**：页面从挂起恢复时，两次渲染之间会处理完整个回合，后一条事件
  必须看到前一条刚写的状态。只改 state 的话，后端发起的回合会被误判成「再次进入」，对话永远停在运行中。
- **`@` 菜单里对话排在最上面、下标为负**：0 永远是第一个 agent，`@` + 回车的老习惯不变。

## 侧栏里的主从对话（2026-12-17）

- **规则只在 `src/lib/shelfFamily.ts`**（纯函数，文件头是完整红线），画法在 `components/shelf/`；
  `ProjectShelf` 只调用。数据用现成的 `lineage`，后端没有改动。
- **子对话仍然不算用户的对话**：`isDelegatedWorkerSession` 在 Ctrl K、搜索、状态计数里照旧排除它们，
  只有侧栏经 `workerSessions`（仅 `agent-worker`）画在父对话下面。员工的 worker 与 `@` 子代理不进侧栏。
- **不能淹没侧栏**：默认只在有活在跑 / 等你时展开，且只露这几行。别改成默认全展开——老用户攒着的旧子对话
  会一次全冒出来。
- 互看的两个对话保持平级，只有一枚链接图标（`LinkMark`），别和派活的缩进混用。
- 回归：`verify-shelf-family.mts` + `verify-durability-e2e.mjs --only S11 [--shots <目录>]`。

## 项目交接和员工记忆的归属核对

- 生成交接前核对会话、项目与转录位置，读取失败保留原文件。交接提示只引用当前会话的文件。先生成成功再发布新 Agent，切换目标后丢弃过期的预填内容。项目私有记忆只注入匹配的项目和分组，来源离线时保留本地副本。
- 员工档案按 staffId 挂载。固定事实和当前状态的草稿分开留在组件内，切换记忆页和折叠档案不会重置，离开该组件后不持久化。手工保存必须带初始正文 expected，在 MEMORY_LOCK 内比较当前正文，拒绝覆盖更新版本。冲突时看过最新内容才能继续编辑、再次保存。放弃修改仅影响所选页。
- 员工记忆命令在员工编辑锁内确认此 ID 仍在名册中。旧面板不能再次读写、清空或处理已离职员工的提案。同名新员工不能继承旧资料。选择清除记忆时需要清理对应的旧副本，并尊重遗忘标记。
- S58 用两个同名项目、两个模拟 Agent、同目录普通聊天和两位同名员工检查上述边界，含一次保存冲突。
