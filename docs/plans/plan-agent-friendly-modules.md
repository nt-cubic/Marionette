# 方案：按「agent 改得安全」重新切分超大文件（2026-12-17）

目标不是文件越小越好，而是**改一件事要知道的约束都在同一处、并且有能跑的检查**。
一件事的状态 + 规则 + 回归脚本放进一个模块，对外只露少数函数；`App.tsx` 只接线。
样例：`src/app/useConversationLinks.tsx` + `src-tauri/src/links.rs`（状态、规则、文案、
回归 `verify-session-links.mts` 都在一处，App 只传依赖）。

不做的事：切成一堆互相引用的小文件；为了「分层」加没有用处的抽象；
搬家和改行为混在同一步。

## 1. 测量（第 1 步结论摘要）

完整数据在本方案的配套会话笔记里（每个 ref/state 的读写位置表）；这里只留做决定用的数。

| 文件 | 行数 | useRef / useState / effect | fix 提交（总 / 近 30 天） |
|---|---|---|---|
| src/app/App.tsx | 14297 | 126 / 118 / 81 | 66 / 25 |
| src/components/SessionView.tsx | 5861 | 52 / 44 / 41 | 34 / 15 |
| src/components/Composer.tsx | 5752 | 40 / 53 / 55 | 25 / 14 |
| src-tauri/src/acp.rs | 9583 | 14 static，48 处 Mutex | 34 / 10 |
| src-tauri/src/commands.rs | 4789 | 153 个命令（薄包装） | 25 / 8 |
| AGENTS.md | 243 KB，65 节 | 每个会话整份加载 | — |

**git 里反复出 bug 的区域**（按频次）：
1. 回合状态 / 对话永远「运行中」：App.tsx 的 ACP 监听 effect、发送、取消、再次进入、探针回合。
2. 模型/档位偏好在发送与重启之间丢失：performSend、Composer 芯片、acp.rs 的 effort/config。
3. 对话流滚动与跟随：SessionView（近一个月 7 次以上）。
4. 投递、补收、恢复：App.tsx 投递段 + acp.rs 的 emit 层。
5. 标签与分屏：App.tsx + SessionTabs。
6. 额度与用量：探针回合、quota/status_update。

**典型的「约束看不见」**：`sessionsRef` 原先只在渲染时同步（`xRef.current = x`，App.tsx 里有 90 处这种
写法），窗口恢复时一批事件读到旧状态；同一组「回合开始」的三行记账（清首字时间、记发送时间、清 Grok 累计）
在 performSend、handleEditResend、后端发起回合三处各抄一份；`deleteSession` 是所有按会话 ref 的唯一清理点，
新 ref 漏进去就泄漏。

## 2. 目标模块表

### 2.1 前端（`src/app/`）

| # | 模块 | 归属的状态 | 归属的约束（从哪搬来） | 检查 |
|---|---|---|---|---|
| F1 | `acp/acpInbox.ts` | 收件箱、50ms 批处理、seq 缺口补收、historyHold、恢复补账窗口、可见性 | AGENTS.md「投递持久性」「恢复补账」的前端半边 | 新 `verify-acp-inbox.mts`（seq 判定纯函数）+ durability e2e S1–S7 |
| F2 | `acp/turnBook.ts` | 每会话回合记账：首字/发送/结束时间、Grok 累计、ctx 新鲜、压缩数、取消（ignored/watchdog/suppressed）、silent/probe 回合、回合槽等待、ledger 上次时间、finalize promise | 「回合开始三件套」只有一处；回合边界做什么；探针回合不算回合 | 新 `verify-turn-book.mts` + `verify-agent-reentry.mts` + e2e |
| F3 | `acp/handleAcpEvent.ts` | 无自有状态：ACP 事件 → 界面的分派（回合边界、回合结束记账与盖戳、进程退出、错误卡、用量、模式芯片） | AGENTS.md「再次进入对话」「Agent 进程空闲自退」「AI 自主派活 UI 事件」等前端规则写在各分支旁 | tsc（依赖缺一个就红）+ e2e |
| F4 | `usePromptCards.ts` | permissionPrompt / askPrompt / planApproval / planApprovalBusy、Esc 行为、答复函数、ACP 的 prompt/timeout/resolved 处理 | 问答卡五条红线的前端部分 | `verify-permission-plan.mts`（改路径）+ e2e |
| F5 | （评估后定）发送队列 `useSendQueue` | pendingSends / flushingSend / drainQueuedSend / scheduledSends | 「用户 prompt 接管生命周期」「发送即落盘」 | e2e S7 |
| — | `App.tsx` | 只剩接线：取依赖、调各模块、渲染 | — | tsc + verify-all |

每个持有按会话状态的模块都对外给一个 `forget(sessionId)`，`deleteSession` 只调它们——新状态
加在模块里就自动被清理，不再依赖记得改 `deleteSession`。

### 2.2 SessionView / Composer

| # | 模块 | 内容 | 检查 |
|---|---|---|---|
| S1 | `components/SessionTabs.tsx` | 标签条（现在 SessionView.tsx 280–1885，与对话流无关） | `verify-tab-groups.mts`、`verify-tab-menu.mts`（改路径） |
| S2 | `components/TranscriptView.tsx` | 对话流主体（现在名为 `CleanPlaceholder`，2557 行，名不副实）连同它的小组件 | `verify-transcript-scroll.mts`、`--feel` e2e |
| S3 | `components/transcript/useTranscriptFollow.ts` | 滚动/跟随引擎：stick/follow/bottomJump/pinnedScrollTop/spare 一组 15 个 ref 及 jumpToBottom、onListScroll、followFrame、pinToBottom | AGENTS.md「对话手感」里跟随/滚动的红线搬到文件头 | `verify-transcript-scroll.mts` + `--feel --only F6,F8` |
| C1 | Composer 能力芯片 | caps / model / mode / effort / permission / alwaysApprove / bridge 选择 | `verify-composer-prefs.mts`、`verify-bridge-routing.mts`、`verify-capability-drift.mts` |

Composer 是一个 4960 行的函数，组 A（编辑器 DOM 同步）和组 B（能力芯片）都与 draft/caps 交织；
按「先搬独立块、后动交织块」的顺序，C1 放在最后、视前面几块的成本再定。

### 2.3 Rust

| # | 模块 | 内容 | 检查 |
|---|---|---|---|
| R1 | `acp/tests.rs` | acp.rs 中间夹着的 67 个测试（5684–7953） | `check.bat test` |
| R2 | `acp/emit.rs` | UI 投递层：EMITTERS、STREAM_INTEREST、DETACHED_VISIBLE/PARENT_OF、emit_acp_event、ReplayRing/SESSION_SEQS、emit_turn_complete、流水线看门狗（7954–9583） | `cargo test acp_journal` + e2e |
| R3 | `acp/config.rs` | 配置/档位/模型目录纯函数（3389–4245：config_option_params、BridgeEffortGate、effort_for_model、advertised_*） | `cargo test speed_ boolean_config_option bridged_effort` |
| R4 | `commands/*.rs` | 按领域分文件（council、engine、bridge/model、telegram、memory、…），`commands.rs` 只留 `mod` + 少量共用 | `check.bat check` 两个 SKU |

**量了但不拆**：`telegram_remote.rs`（21 提交 / 5 fix）、`chief/broker.rs`（23 / 6）变动少；
`model_bridge.rs`（18 fix）、`engine.rs`（24 fix）的 fix 是各 agent 的注入规则本身，切文件不会让
这些规则更集中，反而把「同一 agent 的注入」拆到两处——不拆，只把 AGENTS.md 对应主题移到文件头/主题文档。

### 2.4 AGENTS.md

- 总文件只留：项目一句话、常用命令、全局红线（不分主题都要遵守的）、**索引表「改哪里之前必读哪个」**。
- 每个 `##` 主题整节搬到 `docs/agents/<topic>.md`（不改写、不丢字）；只属于一个模块的红线另在模块文件头留一行指针。
- 判断过时的节：先对代码核对，确认过时才删，并在收尾报告里列清单。
- 同步 `README`、`docs/README.md`、`docs/CURRENT.md` 的指向。

## 3. 顺序与每步的检查

每一块都是「纯搬家」一步、「收拢重复/改接口」另一步，不混。每块做完：

- 前端：`npx tsc --noEmit` + `node scripts/verify-all.mjs`；动到事件/回合/发送/落盘的再跑
  `node scripts/verify-durability-e2e.mjs`（先 `.\check.bat build --features engine-rust --bin marionette`）。
- Rust：`.\check.bat test --features engine-rust --bin marionette` + `.\check.bat check --no-default-features`。
- 读源码文本的校验脚本因搬家失败时改它的路径，不删断言。
- 过了才进下一块；每块存快照 `refs/backup/module-split-<n>`（临时 GIT_INDEX_FILE + write-tree + commit-tree + update-ref），不在分支上提交。

顺序（按「共用 ref 最多、bug 最多」优先）：

1. F1 投递收件箱（纯搬家，机制自成一体）
2. F2 回合记账（先搬 ref 进对象、再收拢三处重复）
3. F3 ACP 事件分派搬出 App
4. F4 审批卡
5. S1 SessionTabs、S2 TranscriptView 改名搬家、S3 跟随引擎
6. R1 → R2 → R3 → R4
7. F5 / C1（视成本）
8. AGENTS.md 整理 + 文档指向
9. 收尾报告：每个文件前后行数、共用 ref 数、AGENTS.md 前后大小、跑过的检查、没验证的部分

## 4. 风险与对策

- **闭包依赖漏传**：模块拿到的是显式 deps 对象，tsc 会抓到缺的名字；行为相关的读法（读 ref 还是读 state）原样保留。
- **effect 依赖数组变化**：搬走的 effect 保留原依赖列表；不借机「修」依赖。
- **e2e 端口冲突**：固定 5173/9337，同一时间只跑一份；只停自己启动的进程。
- **`verify-browser-refs.mts` 偶发失败**：遇到就保留完整输出，不当作本次改动的问题直接重跑掩盖。

## 5. 执行记录

### 2026-12-17 第一轮

| 块 | 结果 | 行数 | 检查 | 快照 |
|---|---|---|---|---|
| F1 收件箱 | `src/app/acp/acpInbox.ts`（App 的 ACP effect 里 305 行批处理原样搬出）；第二步把 seq 判定抽成纯函数 `seqStep` | 342 | tsc、verify-all 90/90、e2e 10/10；新 `verify-acp-inbox.mts`（13 项） | module-split-1 |
| F2 回合记账 | `src/app/acp/turnBook.ts`：16 个 turn ref 收进一个 `TurnBook`（App 用 `turns.x`），4 个模块级回合辅助函数一起搬；`useSessionRails` 改收 `turnStartedAt` 记录本身 | 206 | tsc、verify-all、e2e 10/10；新 `verify-turn-book.mts`（12 项，逐格检查 `forgetTurn`） | module-split-2 |
| F2 行为修正（单独一步） | `forgetTurn(turns, id)`：`deleteSession` 以前只清 3 格，其余 13 格（含再次进入计时器、取消看门狗）泄漏；现在全清 | — | 同上 | module-split-2 |
| F4 审批卡 | `src/app/usePromptCards.ts`：6 个 state、5 个答复函数、ACP 的 permission/question/plan 六种事件处理（`applyPromptEvent`）、换进程时收卡（`dropPromptCardsForSession`） | 555 | tsc、verify-all、e2e | module-split-2 |
| S1 标签条 | `src/components/SessionTabs.tsx`（SessionView 里 1650 行原样搬出，SessionView 继续 re-export） | 1689 | verify-tab-groups / verify-memo-box 改读新路径 | module-split-2 |
| S2 对话流主体 | `src/components/TranscriptView.tsx`：`CleanPlaceholder` 改名 `TranscriptView` 连同它的小组件搬出；SessionView 只剩外壳 | 3822 | verify-worker-dock 改读新路径；verify-transcript-scroll / activity-cluster | module-split-3 |
| R1+R2 | `acp_tests.rs`（67 个测试）、`acp_emit.rs`（UI 投递层），`#[path]` 子模块；DeepSeek 子代理执行，逐行比对确认纯搬家 | 2255 / 1644 | check 两个 SKU 0 warning、test 1726 通过 | module-split-2 |
| R3 | `acp_config.rs`（配置项 / 档位 / 模型目录纯函数）；DeepSeek 子代理执行，逐行比对确认纯搬家 | 787 | 同上 | module-split-3 |
| R4 | `commands.rs` 拆成入口 + `commands_{agents,sessions,acp,workspace,models,council}.rs`，`pub use` 再导出，main.rs 的 `generate_handler!` 不动；153 个命令数目核对；DeepSeek 子代理执行 | 889 + 3930 | 同上；verify-pasted-text-fold 改读 `commands_acp.rs` | module-split-2 |
| AGENTS.md | 243 KB → 23 KB：58 节原样搬进 `docs/agents/` 13 页（脚本断言每节恰好出现一次），主文件留常用命令、全局红线、索引、排查入口、i18n、视觉语言 | — | 无删除；README / docs/README / CURRENT 同步 | module-split-3 |

**搬家暴露的旧盲点**：`verify-no-console-windows.mjs` 只扫每个文件测试模块之前的代码，acp.rs 的投递层、commands.rs 的圆桌命令原来都在测试模块之后、从没被扫过。拆开后被扫到，`run_codex_catalog_probe` 的两处被报误报（它在辅助函数里设 `creation_flags`），把该辅助函数加进识别名单，断言没删。

**评估后这一轮不做（理由）**：

- **F3 `handleAcpEvent` 整体搬出**：它读 App 作用域里约 60 个名字（setter、ref、回调）。整体搬走就得造一个 60 键的 deps 对象——正是要避免的无用抽象层；它自己的状态（收件箱、回合记账、审批卡）已经各自搬走了。剩下的分支各属不同关注点（用量、模式芯片、标题、子代理），应随各关注点的模块逐个带走，而不是整块挪。
- **F2 合并三处「回合开始」重置**：`performSend` 里 `delete startedAt` 与 `sentAt = now` 之间隔着 await，合成一个函数会改变时序；留作单独的行为改动，需要 e2e 专门覆盖再做。
- **S3 跟随引擎抽成 hook**：15 个 ref 与虚拟窗口、渲染期状态交织，滚动是 bug 高发区，`--feel` 只覆盖部分场景。TranscriptView 已是单独文件、文件头指向红线，先到这里。
- **C1 Composer 能力芯片、F5 发送队列**：Composer 是一个 4960 行的函数，芯片与草稿交织；发送队列与 `performSend` 的 await 链交织。成本高于这一轮的收益，留下一轮。
- **不拆**：`telegram_remote.rs`、`chief/broker.rs`、`model_bridge.rs`、`engine.rs`（理由见 2.3）。

