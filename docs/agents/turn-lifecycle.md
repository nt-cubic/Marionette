# 回合生命周期：再次进入、空闲自退、子代理卡、交付卡

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src/app/acp/turnBook.ts、src/app/App.tsx 的 turn/complete 处理、src/lib/agentReentry.ts、src/lib/turnDelivery.ts、SubtaskCard、右栏任务区（TasksSection / AgentsSection）。

本页各节：

- 子代理卡、常驻条、被叫醒的主代理（2026-12-16）
- 再次进入对话（agent re-entry，2026-10-25）
- 交付卡 / 每轮改动追踪（2026-10-23 修）
- 背景子代理误判（2026-12-14 修）
- Agent 进程空闲自退的 UX（2026-11-13 批三）

## 子代理卡、常驻条、被叫醒的主代理（2026-12-16）

- **卡是记录，条是实况。** 对话流里的子代理卡（`SubtaskCard.tsx`）照 Reply 卡的骨架：谁 + 「子代理」+ 状态、
  任务标题、完整回答、底部一行（模型 · 档位 │ 耗时 · 次数 · N 步失败）。**运行中卡高固定**，别把过程流塞回卡里；
  「此刻在做什么」在右栏任务区及输入框边缘的折叠入口查看。卡的样式写在组件自己的 css，
  不进 `transcript.css`；组件 css 先于 app.css 加载，卡的根选择器要写 `.event-card.event-card--subtask`。
- **输入框上沿只留一个进度入口**。`SessionWorkers` 按父会话聚合任务，不逐个常驻。展开后查看进度，停止前二次确认并校验父会话、任务和子会话标识。右栏仍可单独操作。AI 派活 → `onStopAgentDelegate`，`@` 子代理 → `onStopDelegate`
  （`cancelAcpSession` + 收尾成 cancelled）；原生子代理（Task 工具）在 agent 进程里，没有单独的停止，停主回合即可。
- **运行计数与历史回放**　`liveSubagents.ts` 按工具事件对象区分实时更新、读盘回放和已退出进程。磁盘里的后台启动回执不会单独触发运行计数。若原进程可能仍在工作，自动回收仍避开该会话。确认退出后释放保护。收到新的工具事件后，哪怕复用同一工具 ID，也独立判断。退出与回放标记只存在内存中，见桌面 S37。
- **子代理入口的焦点**　展开时保留编辑器当前选区。停止回执只允许关闭发起确认的那一层。验证用 `node scripts/ui/session-workers.mjs` 和 `node scripts/ui/desktop-shell.mjs`。
- **次数与失败数由 `workerResult.ts` 从后端文字里拆**（「完成，但有 N 个工具步骤失败——请核对。」「工具调用 N 次（失败 M）」）。
  改 `broker.rs::finish_completed` 的这两句 = 两边一起改。不知道次数就不写，别写 0。
- **子代理的结果 = 它最后一次工具调用之后的完整回答**（`summarize_worker_events`，上限 4000 字，从头保留）；
  失败判词才用末尾 400 字（`with_worker_tail`）。别改回「全部文字取尾巴」，那会从半句话开始。
- **后端自己发的 prompt 一律走 `send_host_prompt`**：写入前先排一条 `turn/start`，前端据此进入运行中
  （`hostTurnStartedRef`，做的事与 `performSend` 一致），由正常的 `turn/complete` 收尾。直接调 `send_prompt`
  = 主代理在跑、界面却显示空闲。
- **`tool_call` 永远是一次新的派发，不是子会话的状态**：`applyAcpPartToEvents` 的「并进唯一运行中的子代理卡」
  只对非 `tool_call` 生效。去掉这条，并行子代理从第二个起都要等干完才出现。
- 回归：`verify-subtask-cards.mts` + `verify-durability-e2e.mjs --only S8`（叫醒）+ `--feel --only F7`（并行子代理）。

## 再次进入对话（agent re-entry，2026-10-25）

Agent 在 `turn/complete` 之后自己续跑（后台指令回来触发新模型调用，无 client prompt）：
zcode-acp-server 0.76.2 实测（session-1792813095629）prompt 应答返回后 54s 出现 `bg_*`
tool 完成 + 新的 agent message，**没有 turnState、没有 turn/complete**——旧版这张 Reply 卡永不
封口、会话不再显示为运行中。支持对所有 ACP 走**同一条线**（不按 agent 特化）：

- 判定在 `src/lib/agentReentry.ts` + `App.tsx` 转录事件分支：会话 `waiting` 且距离上次回合边界
  ≥ `REENTRY_GRACE_MS`（2.5s，滤掉与 prompt 应答赛跑的迟到回声）时，assistant/thought 分块
  或**新开始的工具调用**（`showsAgentWorking`：只认 `tool_call`，状态更新和嵌套子代理的流不算）武装 re-entry（状态置回 `running`，Working 条/侧栏脉冲/实时轨迹图全回来）；武装后任何转录分块
  （含 tool）刷新安静计时。
- 收尾两条路：适配器真发了 `turn/complete`（有些会发）→ 正常回合收尾路径接管（边界块先解除武装）；
  没发的（zcode 这类）→ 静默 `REENTRY_IDLE_MS`（6 分钟，高于 activityHealth 的 5 分钟「quiet」线）
  后 `sealAgentSegmentForIdle` 封尾卡（Reply 补 durationMs、Thought 补 endedAt，与 turn/complete
  同口径：中段卡保持 open）+ 状态回 `waiting` + 桌面通知/未读。之后再来分块就再武装新段。
- **用户 prompt 一律接管生命周期**：`performSend` / edit-resend 开头就解除武装（否则安静计时可能
  在活回合中途放掉 composer）。冷启动恢复的会话（`turnEndedAtRef` 无记录）永不武装。
- **新 ACP 会话没有旧回合续跑**：切 Agent 立刻 disarm 并清 `turns.endedAt`；
  `ensureAcpReady` 每次真正 `startAcpSession` 前也再清一次。codex-acp 在 `session/new`
  期间把 MCP 启动诊断发成 `tool_call`（`toolCallId=mcp_startup.*` / 标题
  `mcp__…__startup`）——那是适配器初始化，不是模型开工，`showsAgentWorking` 也不认它。
- 回归：`npx tsx scripts/verify-agent-reentry.mts`。

## 交付卡 / 每轮改动追踪（2026-10-23 修）

**别再用 `git status` 或逐文件 `git diff` 指纹当「本轮改了什么」——口径不一致会造假。**

- 本仓库实测：`git status -uall` 报 224~227 条，`git diff HEAD` 真实内容差异只有 52 条
  （`third_party/magpie/**` 这些 `text=auto`/CRLF 文件 stat-dirty 但 diff 0 行）。旧实现「status 列文件 +
  diff 算指纹」于是给 186 个文件留空指纹；再加上基线 `catch { return [] }` 把失败当成「基线是空的」，
  交付卡就成了「整库改动」展示器。
- 现行实现：`git_service::begin_workspace_snapshot` / `end_workspace_snapshot` / `discard_workspace_snapshot`
  —— turn 起止各拍一棵 worktree 内容树（私有 `GIT_INDEX_FILE` + 私有 object dir + alternates），
  `diff-tree -r -M --name-status/--numstat` 出真 `+/-`。**性能要害：私有 index 必须先复制用户
  `.git/index` 当 stat 缓存（0.6–1.2s）；裸 `read-tree`+`add --all` 要 8.6s。** 别写回用户 index。
- 归属规则在 `src/lib/turnDelivery.ts::selectTurnWorkspaceChanges`：起点干净→结束脏无条件算；
  **起点就脏的必须被本轮 edit/write 工具碰过才算**（否则同工作区的另一场对话会串进本卡）。
- **fail closed**：基线失败 / 不是 git 仓库 → 不发布任何 git 真相，卡片只留工具账本。
- 口径与实测数据另见 `docs/CURRENT.md`「交付卡（每轮改动的口径）」；回归用例
  `npx tsx scripts/verify-turn-delivery.mts` + `cargo test --bin marionette git_service`。

## 背景子代理误判（2026-12-14 修）

**症状**：读/改 `src/lib/acpTranscript.ts`（或任何含 `Subagent started in background` /
`subagent_id:` 字样的文件）时，工具卡被标成「Subagent」并永远停在 `in_progress`；右栏后台
也会出现幽灵子代理。

**根因**：`parseBackgroundSubagentStart` 被直接喂了**任意工具输出**。这个文件的本体就包含
触发器句子和 `subagent_id: ${…}` 模板，读完自己的源码就把自己判成后台子代理，
`toolStatus` 又被强行改成 `in_progress`。

**修法**：① 公告文本只在工具**本身就像 spawn** 时才解析（`recoverSubagentToolName` /
`isSubagentTool` 先行）；② `parseBackgroundSubagentStart` 只看开头 600 字符、且触发器必须
出现在前两行；③ `parseTranscriptEvents` 加载时修复旧账：`toolName=spawn_subagent` 且
`input` 以 `subagent_id: ${` 开头的行去掉 toolName，有 detail 的从 in_progress 落回
completed。回归在 `scripts/verify-codex-speed-goal.mts`（含真公告正例）。

## Agent 进程空闲自退的 UX（2026-11-13 批三）

**事实**（dev.log 实锤，session-1794539788312）：codex 最后一轮 12:35 正常
`turn/complete`，12:43 进程自己退出（stdout EOF）——中间 8 分钟 Marionette
**什么都没做**（无挂起/无 stop/无 trim 杀），watchdog 心跳全程健康。codex
空闲数分钟自退是**上游行为**，Marionette 不拦（点输入框/发消息自动重拉）。

**修的是 UX**：此前这个良性退出会三连轰炸——红色 `SessionNoticeStrip`
（composer 上方悬浮半透明条，用户反馈「明明正常结束了的，莫名其妙自己
报错」）+ 桌面通知 + 会话标 exited。现在（App.tsx process/ended 处理器）：

- **判定 `benignIdleExit`**：退出时会话状态是 `waiting`（上一轮已收尾）=
  空闲自退；`running`/`starting`（跑一半死）才算硬崩。
- 良性：对话流里落一张**中性系统卡**（`**会话空闲，Agent 进程已收起**` +
  重拉说明，`app.agentIdleExited`；转录系统卡的既有模式 = assistant_message
  粗体标题，同压缩通知），**不打桌面通知、不出悬浮条**。
- 硬崩：同卡但错误文案（`app.agentExited`）+ 桌面通知照旧。
- `SessionNoticeStrip`/`sessionNotices` 机制保留给其它生产者（重试/模型
  回退）；session/ready 清 notice 的旧逻辑不动。

