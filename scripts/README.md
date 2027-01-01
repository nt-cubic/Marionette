# scripts — 代码验证脚本

改完代码后的自检脚本，都在仓库根目录下运行。部分 `.mts` 引用了无扩展名的 TypeScript 模块，使用 `tsx` 运行。

**聚合入口：`npm run verify`**（`scripts/verify-all.mjs`）跑全部离线脚本
（`.mts` 自动经 `npx tsx` 起动，`.mjs` 直接 node）；需要活体环境的
`check-ui.mjs`（CDP 窗口）、`verify-model-source-engine.mjs`（引擎二进制）、
`verify-durability-e2e.mjs`（真隔离实例）、`shoot-readme.mjs`（驱动真实浏览器，且会重拍并
覆盖 `docs/screenshots/` 下受版本管理的截图——只在确实要更新 README 配图时手动跑）、
`patch-zcode-acp-personal-models.mjs`（改全局安装）、`upstream-watch.mts`（联网克隆或更新参考仓库）不在此列。

### 桌面端专项回归

完整命令见下表。复查项目列表可用 `node scripts/verify-durability-e2e.mjs --only S22,S23,S24,S34,S35`。测试服务会构建带控制通道的前端。若接着生成可分发程序，先清除 `VITE_MARIONETTE_E2E` 再运行 `npm run build`，重新嵌入正常前端。

| 场景 | 覆盖的操作 |
|---|---|
| S8–S11 | 窗口唤醒、复核反馈、拆分对照、子代理折叠与运行提示 |
| S12–S17 | 移出项目并重启、停止后处理草稿、队列重试、确认恢复与空闲进程释放 |
| S18–S24 | 转录或索引读写受阻、摘录预览、员工恢复、外部记录刷新、离线项目与标签恢复 |
| S25 | 子代理达到预算，暂停并交接，用户同意后仅续做一次 |
| S26–S27 | 分组预设、工作目录、权限、记忆隔离、员工职责保存与首次指令比对、保存后全局改只读、指定分组派活 |
| S28 | 来源失效、运行中的模型绑定变更、附件不完整。检查拒绝时的接收数和明确修正后的一次投递 |
| S29–S30 | 后台权限通知连续响应与冷启动发送后立刻最小化 |
| S31 | 悬停提问目录、点击定位和搜索，全程保留输入焦点与草稿 |
| S32 | 1,800 条事件中打开代码、图片和工具记录，再读前一页、定位提问并返回末尾 |
| S33 | 跨对话搜索 3,400 条事件，处理过期结果，返回原对话，定位远处片段、虚拟窗口外及上一页的提问 |
| S34 | 独立进程替换会话索引 100 次、模拟回焦与溢出、最小化恢复、损坏保留、输入位置与帧时延 |
| S35 | 拒绝归属冲突并说明项目名，复查外部新增和移除后保留当前选择 |
| S36 | 两个模拟 Agent 展示同一份报告，36 张画布折叠、筛选、切换主题、滚出视口再返回，检查内外滚动位置、草稿和选择隔离 |
| S37 | 载入以前的后台启动与取消记录，新一轮只派出一个子代理，检查计数、退出和重载后旧结果 |
| S38 | 在提问和授权中让模拟 Agent 退出，检查主窗和浮窗撤掉旧操作、保留上文、下次复用请求编号仍能回答 |
| S39 | 手动压缩进度与摘要流、只有前值的自动压缩、缺数和失败，重载后保留原回答及摘要 |
| S40 | 只回传力度、权限名为 mode、切换工作模式、拒绝未知权限、候选模型从 2 项缩到 1 项再清空 |
| S41 | MCP 首轮协商拒绝、无工具重试一次、显示未接入的名称，手动重连后清除提示，只有重连后首条消息携带本地记录 |
| S42 | 45 轮本地记录重新打开，核对恢复说明、第 6 到 45 轮问答的顺序、第二次发送不再重放和原文件内容 |
| S43 | 两次无消息编号的相同答复，点第一条分叉后切换 Agent。核对分支与交接的范围、发送时机和原文不变 |
| S44 | 测试目录下临时阻止单个会话打开投递日志，页面离开后完成 1,300 次工具调用，磁盘先恢复，验证游标之后的记录连续且消息与调用各出现一次 |
| S45 | 同样的故障，页面先恢复。必须在写入仍受阻时尝试补收，恢复后重新核对整个回合，不跳过尚在排队的事件 |
| S46 | 独占锁住本地转录，点击重试仍失败。分别从标题栏和退出命令取消退出，解锁后保存并重开，核对旧消息、新问答、草稿和发送次数 |
| S47 | 独立窗口保存失败时关闭应留在原处。主窗口驻留托盘后从独立窗口调用退出，检查主窗口恢复并可取消。解锁后关窗，回到主窗口核对两轮问答 |
| S48 | 加载 1,628 条历史中的末页，锁文件并发送，重试时仍无法读回开头。解锁后重试，验证全部历史消息的编号、正文、顺序和新问答 |
| S49 | 在两个同名 Git 工作树、一个同名普通目录和独立聊天间切换。核对标题栏、侧栏、草稿归属、Agent 启动目录与样本文件实际位置 |
| S50 | 回复只写入一部分时强制结束隔离实例，启动新进程。核对上次中断提醒、保留的回复和草稿。手动发送草稿后，新一轮从更小的序号开始，旧消息仍各出现一次 |
| S51 | 历史文件可读但禁止改写，检查遗留工具状态的修正失败会提示。文件解锁后重试保存，重开仍保留原有记录与修正后的状态 |
| S52 | 目录跨三页读取 828 条提问。首次读取失败后在原地重试，未读到开头时显示时间，带着搜索词继续加载并跳到第 7 条，核对编号、输入焦点、草稿和原文件 |
| S53 | 两个对话先后发出问题，切回各标签分别回答。再同时发出两次审批，核对四份回复的归属与数量 |
| S54 | 主窗口和独立窗口都最小化时，点通知只恢复独立窗口。合回后停在设置页，点第二条通知回到原对话，两次都核对多选答案 |
| S55 | 两个标签各保留一份对话引用，连续粘贴两段长文本与一张图片。重启后比对文件、引用原文、顺序与归属。改写等长文件后再粘贴，检查草稿保留且没有发送 |
| S56 | 两个不同进程使用相同 Agent 会话号。关掉一个，另一条安静的命令继续。点任务里的停止，等待退出的 Agent 继续完成回答 |
| S57 | 外部目录的本机授权只传给所属项目。验证同名项目、同目录聊天、多个进程、撤回取消、在途请求与重启 |
| S58 | 两个同名项目的同名记忆文件、离线与停用、跨 Agent 交接、员工草稿冲突、旧窗口与同名新员工 |
| S59 | 移出项目前的只读预览、取消、并发新建子会话、目录改动、执行中和离线检查 |
| S60 | 两次本地诊断分别生成三个文件，验证虚构敏感字段已过滤、保留有效错误、未触发 Agent 对话 |
| S61 | 中文和带空格的文件夹启动、两个进程同时交接文件和目录、最小化恢复、无效参数、重复和误发送检查 |
| S62 | 在项目 A 的测试终端启动本机 HTTP 服务，切到 B 验证旧提醒不会越过会话，最小化时停止服务并检查恢复后不能打开失效地址 |

后台命令可运行 `node scripts/ui/workbench.mjs command-status` 和 `node scripts/verify-durability-e2e.mjs --only S56 --shots <目录>`。前者检查读取失败、迟到结果和重复停止。后者在隔离实例中运行本地 Node 样本，正常退出与用户停止分别核对。

草稿可运行 `node scripts/ui/workbench.mjs draft-paste` 和 `node scripts/verify-durability-e2e.mjs --only S55 --shots <目录>`。前者模拟逆序完成、切换、失败和复制重试。后者向隔离实例分发粘贴和图片拖入事件，使用实际文件读写，不接触系统剪贴板。

通知与提问可运行 `node scripts/verify-durability-e2e.mjs --only S29,S38,S53,S54 --shots <目录>`。
S29 和 S54 通过 Windows UI Automation 操作隔离实例的浮窗，匹配测试进程及样本标签，不使用全局鼠标。

保存专项可用 `node scripts/verify-durability-e2e.mjs --only S46,S47,S48,S50,S51 --shots <目录>`。仅锁定隔离目录下生成的样本。S47 验证托盘菜单与退出命令共用的原生处理函数，未模拟鼠标点击系统托盘。

重连专项可用 `node scripts/verify-durability-e2e.mjs --only S41,S42 --shots <目录>`。模拟进程只记录工具名称是否匹配、历史窗口的校验结果，测试用伪造的回显标记检查恢复后的对话。另用 `node scripts/verify-history-window.mts` 检查 40 轮边界、长内容、6,000 次工具调用、跨对话隔离和交接。用 `node scripts/verify-app-update-checks.mts` 检查离线启动、上次更新失败、手动检查与后台检查并发，不访问发布服务。

长对话专项可用 `node scripts/verify-durability-e2e.mjs --only S31,S32,S33 --shots <目录>`。
`--feel --only F9 --trace` 检查持续输出期间展开历史工具卡、回到最新以及恢复跟随。
`--scroll` 中的跳行和空白帧会令测试失败，帧耗时另记在报告中。

### 工作台浏览器回归

`node scripts/ui/workbench.mjs` 用本地 Vite 服务和独立的无头浏览器运行全部场景。命令后可指定一组场景，如 `node scripts/ui/workbench.mjs setup guide agents images relay layout`。
需已安装项目依赖和可解析的 `playwright-core`。后者可放在项目外的测试目录，用 `NODE_PATH` 指向该目录的 `node_modules`。默认使用 Windows 的 Edge，可设置 `MARIONETTE_UI_BROWSER` 指定 Chromium 可执行文件，`MARIONETTE_UI_SHOTS` 指定截图目录。

脚本只允许访问本地测试服务。安装、文件写入、发送、授权和失败由模拟接口驱动，浏览器有单独的存储。实际 CLI 安装、窗口休眠及恢复、系统剪贴板和 WebView2 渲染仍需在隔离的桌面实例中验证。

下列专项可以单独运行，沿用上面的浏览器设置。

问答与审批可运行 `node scripts/ui/workbench.mjs prompt-race prompt-files prompt-drafts prompt-escape prompt-retry permissions`。检查乱序与过期、附件并发补发、切换标签后草稿、Esc 的作用范围、失败重试和权限选项的语义。另用 `node scripts/ui/attention-popup.mjs` 检查通知窗口复用、切换外观、长选项和键盘操作。

设置页可运行 `node scripts/ui/workbench.mjs settings-tour settings-search settings-sharing settings-power`。覆盖中英文、两套外观的日夜导航、键盘搜索和窄窗滚动。电脑共享与防休眠使用模拟结果，验证读取失败、系统拒绝、超时及过期回复，不申请控制电脑或修改系统电源设置。

命令与模型可运行 `node scripts/ui/workbench.mjs commands catalog-large catalog-retry model-picker`。检查命令来源与执行目标、350 个模型中最后一项的绑定、缓存过期后 8 秒超时、重试与旧请求晚到。发送耗时只计到模拟接口收到请求。

工具栏往返可用 `node scripts/ui/workbench.mjs dock-return`。进入统计、模型共享、权限菜单和 Agent 管理，分别检查柔和与经典的草稿、当前 Agent 和长对话滚动位置。

图片与输入框可运行 `node scripts/ui/workbench.mjs image-input images attachment-ownership`。分别模拟 Agent、原生模型、共享目录明确限制图片，旧版本没有声明和已知支持图片。检查草稿提示、移除、跨对话粘贴和实际发送目标。这里使用模拟接口，不代表服务商接收了图片。

员工工作区可运行 `node scripts/ui/workbench.mjs hire hire-scope hire-setup staff-progress`。检查职责、项目范围、输入法合成事件、退出草稿、任务归属、进度去重、回复跳转和迟到的发送回执。

| 命令 | 核对内容 |
|---|---|
| `node scripts/ui/desktop-shell.mjs` | 经典日间和柔和夜间。用鼠标和键盘切换项目、设置及子任务，核对阅读位置与草稿，检查跨项目和跨会话隔离 |
| `node scripts/ui/attention-popup.mjs` | 连续审批、提交失败、重试和乱序响应 |
| `node scripts/ui/conversation-canvas.mjs` | 结构化画布的搜索、筛选、选择、预填、双语和错误回退 |


| 脚本 | 跑法 | 检查什么 |
|---|---|---|
| `verify-model-library.mjs` | `node scripts/verify-model-library.mjs` | 原生/共享模型按真实来源合并、不同账号同名模型保留、provider 与模型隐藏/排序/搜索、凭据扫描返回格式兼容 |
| `verify-bridge-routing.mts` | `npx tsx scripts/verify-bridge-routing.mts` | 跨用模型路由：绑定裸 id → agent 原生 `marionette…` wire id；OpenCode 落回 OpenRouter/缺 provider 时芯片判 stale，缓存态不误报，Claude/Codex 间接注入不误判 |
| `verify-model-source-engine.mjs` | `node scripts/verify-model-source-engine.mjs [magpie.exe]` | 临时隔离目录与本机假接口，验证已安装引擎的自定义 provider 添加、带 tag 的模型、换钥匙、模型更新、删除；仅用假 key |
| `verify-engine-contract.mts` | `npx tsx scripts/verify-engine-contract.mts <engine.exe>` | 进程内 Rust 引擎与 Magpie 回退共用的唯一合同尺：C1–C6 + D1–D10（三协议流式/工具/thinking/压缩/Origin/错误/断流/组转移/整数工具参数） |
| `verify-rust-sku-e2e.mjs` | `node scripts/verify-rust-sku-e2e.mjs` | 隔离 profile + CDP 9223 驱动真实 Tauri 注册链，验证进程内网关状态、来源写盘、模型目录、Chat/SSE、额度命令；不要混 `--lang` |
| `t13-real-key-reconcile.mjs` | `node scripts/t13-real-key-reconcile.mjs` | 使用隔离目录和用户已配置的真实来源做只读/最小生成对账；不打印 key，不碰真实 usage 台账 |
| `upstream-watch.mts` | `npx tsx scripts/upstream-watch.mts` | 研究克隆的 Magpie 上游 diff → 合同区分级 digest；只提示需要哪些行为移植，不自动合并代码 |
| `caps-smoke.mts` | `node scripts/caps-smoke.mts` | Composer 的能力合并：live `session/new` 数据优先、兜底表只在 live 为空时生效、档位标签不重复轴名、未知 agent 直通 |
| `smoke-stream-merge.mts` | `npx tsx scripts/smoke-stream-merge.mts` | 流式合并：Grok Reply 逐 token、Codex Thought 不丢标点、多会话交错不串台；notice/retry 作为独立通知卡进入对话流并通过 JSONL 往返；OpenCode v2 子代理流进 Task 卡不进 Reply；OpenCode write 从 `rawInput.content` 合成 diff 并在 success note 后保留；逐字数字 `1000` 与重复字不丢；Grok `spawn_subagent` + `_x.ai/session/update` 收进并行子代理卡 |
| `verify-memo-box.mts` | `npx tsx scripts/verify-memo-box.mts` | 收纳盒：origin `memo` 的 Chat 会话拆进侧栏「收纳盒」栏目、10-22 方案的 `~/.marionette/inbox` 幽灵项目在加载口被过滤（正/反斜杠、尾斜杠）、memoPrompt dialog/doc 预填契约、文字拖放通道（页内拖拽源 tracker 让路、单列帖子流（`groupMemosByDay` / 顶上写一条 / 四种卡，不再是 40px 文件行）、图片卡按横竖比 contain 完整显示；同时钉住单格完整 tab page、真实多格才用每格标签栏、surface 标签不串格、常驻复选框多选、单一更多菜单和窄格底栏不溢出 |
| `verify-frame-probe.mts` | `npx tsx scripts/verify-frame-probe.mts` | 帧活性探测（`lib/frameProbe.ts`，手动时钟）：帧回来/超时才上报、同一时刻只有一个 ping、作废 ping 的迟到帧不算数、隐藏时作废不上报、周期 20s 而超时 10s（每个周期都能给出结论）；判定与 GPU 重启在 Rust 侧（`cargo test --bin marionette webview_recovery`） |
| `verify-prompt-preparation.mts` | `npx tsx scripts/verify-prompt-preparation.mts` | 编辑器先返回、多个会话同时发送，以及取消或拒绝后释放挂起保护。Windows 原生复测用下行 S30。 |
| `ui/workbench.mjs` | `node scripts/ui/workbench.mjs navigation navigation-narrow project-menu history-preview jump paged-history locate setup attachment-ownership` | 柔和和经典的日夜导航、项目选择、消息目录、首次进入设置与异步附件归属。用 `MARIONETTE_UI_PORT` 指定可用回环端口，`MARIONETTE_UI_SCALE=1.5` 复查 150% 显示比例。并行运行多个工作台进程时，分别设置独立的 `MARIONETTE_UI_CACHE_DIR`，避免依赖预构建互相覆盖。 |
| `ui/diagnostic-export.mjs` | `node scripts/ui/diagnostic-export.mjs` | 隔离浏览器测试，验证诊断快照范围和取消保存。 |
| `verify-durability-e2e.mjs` | `node scripts/verify-durability-e2e.mjs [--exe <Marionette.exe>] [--only S1,S2] [--skip-build] [--keep] [--no-journal] [--probe]` | `--only S31 --shots <目录>` 复测九条对话历史、悬停、定位和草稿，按窗口物理尺寸拍图。`--only S29,S30` 可复测复用的通知窗口与冷启动发送后立即最小化。S29 用 Windows UI Automation 只选择隔离实例的测试拒绝项和单选答案。投递持久性场景跑**真隔离实例**（`%TEMP%\marionette-e2e-durability`，USERPROFILE / WebView2 目录都换掉，实例的 dev.log 不落在里面就中止）+ 假 agent（`scripts/e2e/fake-acp-agent.mjs`，stdio JSON-RPC，不花额度）+ 页内控制通道（`src/e2e/harness.ts`，只在 `VITE_MARIONETTE_E2E=1` 的构建里存在；正式产物不含）。断言读磁盘上的转录与会话索引。S1 回合在最小化（网页挂起）期间结束并报告网页是排队还是丢弃；S2 回合中途页面重载；S3 撕出小窗用完合并回来；S4 2600 个分块的长挂起；S5 页面不在时跑完 6000 条事件的回合，回来后补收必须够得着比内存环（2048）更早的事件；S6 后台对话在页面重载后继续流，历史不能被吃掉；S7 页面在发出提问的那一瞬重载，提问自己必须已经在盘上。每个回合都查提问行：回复回来了而上面没有问题，按丢失算。`--no-journal`（`MARIONETTE_DISABLE_ACP_JOURNAL=1`）是 S5 的反向验证：只剩环里的尾巴（1022/3000 个工具调用）。要 `cargo build` 过的 debug 版；需要 5173 / 9337 两个端口空闲，跑之前先停掉 `tauri dev`。**`--feel`** 换成对话手感的尺子（`--only F1,F5`、`--baseline before`、`--save <名>`、`--trace`、`--no-minify`、`--skip-build`）：同一段 4800 字 + 20 次工具调用的回复，按四种到达节奏（100ms 批 / 32ms 细流 / 300ms 粗块 / token 突发）各跑一回合，量发送到上屏的帧数、可见文字的更新频率/步长/停顿、跟随到底时悬空的帧、帧率与长任务；F5 边读边流（先停在顶部、再上翻 420px，量顶部那行被拽了几像素），F6 用过的长对话里的第二轮。数字**只报告不设硬线**（硬断言只有「整条回复落盘」「窗口可见」），存 `%TEMP%\marionette-e2e-feel\{last,<名>,trace-*}.json`，`--baseline` 逐格对比。跑之前别改源码（构建期读到半截文件会得到坏包）；`--trace` 的失败回合轨迹落 `trace-<标记>-failed.json`。**`--scroll`** 是滚动的尺子（C1 冷启动上翻 / C2 下翻 / C3 快速上翻，夹具 `scripts/e2e/scroll-bench-fixture.mjs`：60 轮对话 + 20 张全尺寸截图）：量掉帧、长任务和 `slip`（画面上的行移动了滚动解释不了的距离，即内容自己跳） |
| `verify-no-console-windows.mjs` | `node scripts/verify-no-console-windows.mjs` | 静态检查：Rust 里每一处启动子进程都必须带 `CREATE_NO_WINDOW`（或走 `process_util::hide_console`），否则正式版会弹出命令行窗口 |
| `verify-agent-reentry.mts` | `npx tsx scripts/verify-agent-reentry.mts` | 再次进入对话（post-turn 续跑）：waiting+优雅期才武装、迟到回声/运行中/无回合边界不武装；安静收尾只封本会话尾卡（Reply→durationMs、Thought→endedAt），已封卡与他窗事件不动；zcode 真实形状回放不被粘进前一张卡 |
| `verify-acp-inbox.mts` | `npx tsx scripts/verify-acp-inbox.mts` | ACP 收件箱（`src/app/acp/acpInbox.ts`）：seq 判定（基线 / 下一条 / 重复 / 跳号补收一次 / 再跳认了）+ 源码红线（historyHold、卸载先排空、满页要下一页、App 不自建监听） |
| `verify-turn-book.mts` | `npx tsx scripts/verify-turn-book.mts` | 回合记账（`src/app/acp/turnBook.ts`）：`forgetTurn` 逐格清空且只清本会话、回合槽唤醒与超时、只有 turn/complete 结束回合、App 不再私藏 turn ref |
| `verify-staff-status.mts` | `npx tsx scripts/verify-staff-status.mts` | 员工模式纯逻辑：waiting_user > failed/interrupted > running > thinking > idle、终态保留与 stale、任务/承诺计数、channel-neutral 通知优先级与勿扰/冷却/小时额度、项目权限 round-trip、员工行 due commitment 徽标 |
| `verify-staff-chat.mts` | `npx tsx scripts/verify-staff-chat.mts` | 员工聊天投影逻辑：chief 会话仅保留用户、员工、决策以及警告/错误事件。 thought、tool call、activity、model 和 token 元数据保持隐藏。 输入状态和身份解析具有回归覆盖率。 |
| `verify-staff-workbench.mts` | `npx tsx scripts/verify-staff-workbench.mts` | 员工工作台投影：阶段映射（只有真实终态才是交付/失败）、三组选择器（审批>提问>卡死>中断>失败、等待最久在前、失败不受 5 分钟保留期约束）、按员工归属、交付路径只认结构化 `touchedFiles`、动作集、任务卡按创建时间并入聊天流且重放只出一张、回执键、已读时刻单调、名册「等你/未读/时间」、fe-chief 中英键与占位符对齐 |
| `verify-chief-tee.mts` | `npx tsx scripts/verify-chief-tee.mts` | chief tee：游标过滤、maxSeq、`isChiefOrigin`、用户回声合并（增量/累计/缩水守卫）、flush 时机、未覆盖事件与转录最大时间 |
| `verify-exit-meaning.mts` | `npx tsx scripts/verify-exit-meaning.mts` | 命令退出码人话（移植 codeg exit-meaning）：grep/rg exit 1 无匹配、test 不成立、diff 有差异、which/ls 未找到、git grep/diff/rev-parse 分命令答案、127/126/124 命名失败、128+n 信号名；保守面（管道取尾段、`&& echo` 回退、cd setup、set -e/子壳/替换/后台/heredoc 放弃、shell 抱怨行不冒充答案）；i18n 详情文案 |
| `verify-pasted-files.mts` | `npx tsx scripts/verify-pasted-files.mts` | 粘贴文件按真实路径附加（移植 codeg pasted-file-paths）：webview File（名字+大小）与 OS 剪贴板 CF_HDROP 条目配对、目录按名配对、同名不同文件夹一对一不串、配不上的保持顺序进 rest、中文文件名 |
| `verify-inline-dollar.mts` | `npx tsx scripts/verify-inline-dollar.mts` | 守卫式单美元行内公式（移植 codeg inline-dollar-math）：紧贴同行 TeX 形态（`$x^2$`/`$E=mc^2$`/`$f(x)$`/字母符号）改写为 `$$` 行内；货币对/shell 展开/代码与原始 HTML/display 围栏/裸金额/跨行/未闭流式片段保持字面；幂等；scan 把围栏外候选当数学提示 |
| `inventory-zh.mts` | `npx tsx scripts/inventory-zh.mts [--rust] [--lines] [--check] [--raw]` | 前端按 TypeScript 语法树收集字符串、模板及 JSX 文本，跳过注释和正则。默认豁免已登记的解析常量、模型提示与预览数据等。`--raw` 可复核这些豁免，`--lines` 展开全部行号，`--check` 命中前端问题时退出 1。`--rust` 单独盘点 Rust，含 `ts!` 中文原文。 |
| `verify-locale-inventory.mts` | `npx tsx scripts/verify-locale-inventory.mts` | 嵌套模板、注释、转义、JSX 属性、中文检测规则和文件内豁免范围 |
| `verify-capability-cache.mts` | `npx tsx scripts/verify-capability-cache.mts` | 逐模型检查推理档位、连续值边界和速度档位，覆盖跨模型重开、过期、版本变化、旧缓存与损坏值 |
| `verify-credential-scan.mts` | `npx tsx scripts/verify-credential-scan.mts` | 只有配置目录时不声明已登录，区分未发现、读取受限和已确认的模型来源 |
| `verify-project-spaces.mts` | `npx tsx scripts/verify-project-spaces.mts` | 分组排序、折叠状态与忙碌提示、父子会话归属、归档与临时项目可见性 |
| `verify-subagent-observability.mts` | `npx tsx scripts/verify-subagent-observability.mts` | 从已登记的 ACP 样本追踪委派过程，核对工具调用、更新、子代理步骤和主会话汇总 |
| `check-locale-fragments.mjs` | `node scripts/check-locale-fragments.mjs src/locales/parts/<batch>.zh.ts …` | i18n 片段对齐快检：每个 en 片段的键必须与对应 zh 片段完全一致（缺键/多键/重复键报错）；权威校验仍是一把梭 `npx tsc --noEmit` |
| `usage-smoke.mts` | `npx tsx scripts/usage-smoke.mts` | usage 面板解析，断言用的是真实 adapter 抓到的报文 |
| `verify-quota-fallback.mts` | `npx tsx scripts/verify-quota-fallback.mts` | 额度面板 own-family 兜底、Antigravity 模型分组与本地重置时间、窗口和余额展示 |
| `verify-quota-dedupe.mts` | `npx tsx scripts/verify-quota-dedupe.mts` | 额度面板「同一家族只出一份」：codex-acp 2.16+ `quota/status_update`（pools[].meters[]，ISO-8601 window）解析、探针 rate 行按家族路由进 byFamily（不再冒充当前 agent 的自有订阅）、旧存储 rate_limit provider 行自愈清除、原生 vs 引擎按槽位+时间戳去重（codex 会话与旁系会话） |
| `verify-claude-usage-meta.mts` | `npx tsx scripts/verify-claude-usage-meta.mts` | Claude `_claude/rateLimit` 三种载荷形状：unifiedWindows-only（claude-agent-acp 0.109.x 常态，顶层 utilization 缺席）、顶层+unified 并存、顶层-only 旧形状；合并序「有百分比的行不被无百分比的行顶掉」；claude-code 会话的右栏 own 订阅主块 |
| `verify-usage-refresh.mts` | `npx tsx scripts/verify-usage-refresh.mts` | 冷会话刷新额度前先启动 ACP；正在运行的回合延后探针 |
| `title-smoke.mts` | `npx tsx scripts/title-smoke.mts` | 会话标题：拒绝 Marionette 自己注入的 prompt 抬头被当成标题，修复时从转录里取用户真正打的第一句 |
| `suspend-smoke.mts` | `npx tsx scripts/suspend-smoke.mts` | 挂起规则两套：手动 ⏸ 按钮对**任何还持有进程**的会话都可按（starting / running / waiting / error，running 时按下去直接中断），只有已挂起的不画按钮；而 2 小时空闲自动挂起仍只碰「热但空闲且没有待办」的会话（子代理/后台命令/定时发送算在运作） |
| `verify-live-subagents.mts` | `npx tsx scripts/verify-live-subagents.mts` | 嵌套子代理仍在跑：OpenCode/Claude `in_progress` Task、Grok「Subagent started in background」完成桩、ZCode `[background]`、Codex collab `spawnAgent` 及活跃 `wait` 的全部 receiverThreadIds、通用 spawn 动词 `delegate_task`；`create_goal` / 已完成 wait 不算 |
| `verify-subagent-adapters.mts` | `npx tsx scripts/verify-subagent-adapters.mts` | 各 agent 走私方式都能认成独立子代理卡：ZCode 标题是任务描述 + `_meta.claudeCode.toolName`、Codex collab `rawInput` / 无 spawn 的 `_meta.codex.subagent`、通用 spawn 动词 `delegate_task`；wait/close/goal 排除 |
| `fork-smoke.mts` | `npx tsx scripts/fork-smoke.mts` | 分叉的切点与拷贝：按点击的回复定位，翻页后复核时间、内容、会话和可用的消息 ID，歧义时拒绝，子任务/交接卡片不带过去，事件原对象不被改 |
| `image-path-smoke.mts` | `npx tsx scripts/image-path-smoke.mts` | 对话里图片的路径：相对路径按会话工作目录拼成绝对路径，`file://` 去协议，绝对路径原样（用的是真实转录里的路径） |
| `verify-image-crop.mts` | `npx tsx scripts/verify-image-crop.mts` | 图片附件默认裁剪框：全图起点、四边/四角拖动、最小尺寸与越界限制、标注随裁剪重映射 |
| `verify-image-annotate.mts` | `npx tsx scripts/verify-image-annotate.mts` | 添加图片时的标注窗口：设置开关缺省开且写盘后广播给所有 Composer、关闭后不再自动弹出（点缩略图仍可开）；窗口内回车 = 完成，评论输入框与可用按钮保留自己的回车 |
| `verify-usage-row-layout.mts` | `npx tsx scripts/verify-usage-row-layout.mts` | usage 行布局：不再渲染 Last turn / Session total |
| `verify-text-pipeline.mjs` | `npm run verify:text` | 文本 / 展示管线的冒烟检查（只依赖 `markdownText.ts`，不需要整棵 import 图） |
| `verify-rich-markdown.mts` | `npx tsx scripts/verify-rich-markdown.mts` | 富文本管线：纯字符串扫描决定 katex/shiki/mermaid/spec 是否加载（bash `$$` 不当公式、单 `$` 永远字面、首 token 路由、```` 围栏状态机）、LaTeX `\[..\]`→`$$..$$` 改写不动围栏内、```spec 卡片 schema 三道防护（JSON 容错/原型污染/深度+尺寸上限）与各 type 形状校验 |
| `verify-markdown-blocks.mts` | `npx tsx scripts/verify-markdown-blocks.mts` | 按顶层块渲染（`lib/markdownBlocks.ts`）：逐块渲染 == 整篇渲染，在流的每一个切点都成立；追加文本不改已定的块；文末空行要等下一行到了才算边界；链接引用定义收集一次、只有定义的块不产出；脚注定义让全文并成一块 |
| `verify-stream-pacer.mts` | `npx tsx scripts/verify-stream-pacer.mts` | 流式节拍器（`lib/streamPacer.ts`，手动 60Hz 时钟）：四种到达节奏下可见文字成流（每秒更新、步长、停顿、积压上限）、回合末排空、停帧即放、瞬时/替换/首个词、切口规则（词边界、代理对、裸标记、表格逐行、不回退） |
| `verify-stream-tail.mts` | `npx tsx scripts/verify-stream-tail.mts` | 流式尾部（移植 rune `close_tail`/reveal）：未闭合的强调/删除线/行内代码/链接补闭合、末尾纯标记与任务框等待、`|` 行成表前不显示、**每个字符切点都是完成文本的前缀且不出现标记符**、揭示单位（英文按词/中文按字素、fresh 边界、代码不包、空白不动）、真实 remark→rehype 管线里的源码偏移 |
| `verify-reveal-catch-up.mts` | `npx tsx scripts/verify-reveal-catch-up.mts` | 恢复补账窗口（`lib/revealCatchUp.ts`）：最小化回来后的旧文本整批落定、硬上限、只缩短不延长的关闭时机（持续输出不会一直压着演出）、空闲结束与重新开启 |
| `verify-prompt-enhance.mts` | `npx tsx scripts/verify-prompt-enhance.mts` | 「增强提示词」契约：设置归一（无来源时清掉模型）、输入上限与 Rust 常量一致、camelCase 视图、假定/TBD 标记仍在、草稿围栏与注入中和、**WorkBuddy 原文不得进产品**、空/超长草稿与无桌面运行时的返回值语义 |
| `verify-browser-pick.mts` | `npx tsx scripts/verify-browser-pick.mts` | 浏览器元素批注的数据层：不可信页面声明、URL/query/hash/path 脱敏、多页面分组、元素/框选块、ref 与截图顺序、页面文本单行净化、标签拼装、页面输入屏障/可信事件/24 条上限的静态契约、双语词典对齐 |
| `verify-browser-overlay.mts` | `npx tsx scripts/verify-browser-overlay.mts` | 原生浏览器遮挡判断：模态弹窗、相交菜单、隐藏浮层及多个浮层关闭 |
| `verify-browser-link.mts` | `npx tsx scripts/verify-browser-link.mts` | 浏览器链接路由：主窗口进应用内浏览器、无宿主时回退系统浏览器，file/javascript 不被当作浏览器链接 |
| `verify-subtask-cards.mts` | `npx tsx scripts/verify-subtask-cards.mts` | 子代理卡：运行中卡高固定、输入框上方无子代理条、并行子代理开始即出卡、结果与次数的拆分。 |
| `verify-workspace-surface.mts` | `npx tsx scripts/verify-workspace-surface.mts` | Surface 标签 lib 层：`document:` 与 `browser:<pageId>` tab id 编解码、fresh browser page 只有 `display:"workspace"` 才抢工作区。旧的并排 SurfaceWorkspace / 宽度换算助手已删除，布局与拖拽语义由 `verify-split-workspace` 钉 |
| `verify-dev-server.mts` | `npx tsx scripts/verify-dev-server.mts` | 开发服务器发现：ANSI 去除、loopback/通配地址归一化、公网与 LAN 拒绝、尾标点清理、同 origin 去重、多服务识别、默认只通知 |
| `verify-browser-prefs.mts` | `npx tsx scripts/verify-browser-prefs.mts` | Agent tab 空闲清理偏好：默认 10 分钟、允许值、非法值回落，以及 10 → 30 → 60 → never 循环 |
| `verify-activity-cluster.mts` | `npx tsx scripts/verify-activity-cluster.mts` | 活动折叠：thought+tool 同一集群、同类连续分组、结束后摘要为 `1 think, 2 read, 3 edit`、live 时跟当前工具；原地滚动（`lib/rollText.ts`）：计数只滚变化的那几位、状态词只滚变化的那段、滚出+留下 == 旧行/新行、最短停留 |
| `verify-transcript-export.mts` | `npx tsx scripts/verify-transcript-export.mts` | 对话 Markdown 导出：主干发言、thought/tool 进 `<details>`、连续 `file_change` 合成交付表、Windows 文件名净化、空 thought 不产出空折叠块 |
| `verify-conversation-find.mts` | `npx tsx scripts/verify-conversation-find.mts` | 对话内查找：主干卡可搜（你/回复/计划/提问/交接/子代理/改动，重命名旧路径与选项/选中项参与）、thought/tool 返回 null（折叠簇内 v1 不搜）、大小写不敏感子串、查询 trim、命中下标升序、空查询/无命中 |
| `verify-usage-ledger.mts` | `npx tsx scripts/verify-usage-ledger.mts` | 跨会话 Token 台账 + 牌价折算：按本地日落账（input/output/cached/cacheCreation/reasoning/turns/流式时长）、agent 与 model 拆分、小时桶、全 null turnStats 不记、180 天修剪边界、今天/近 7 天/近 30 天 + 上一周期聚合、按助手/模型排名（>limit 折叠其它）、逐日序列与小时×星期折叠、models.dev 目录解析/厂商优先/命名空间剥离匹配（`marionette\`、`marionette::`、`vendor/`）/按桶计价与未计价覆盖率、en 词典直查（占位符 `{count}`）、**CSV 导出**（long format 表头/日合计行含 ms/模型行按四桶降序且 reasoning·ms 留空/无记录日不出行/逗号引号转义/文件名后缀） |

| `verify-turn-delivery.mts` | `npx tsx scripts/verify-turn-delivery.mts` | 交付卡折叠文案「N 个文件已更改」、git truth 与 tool edit 并集、git numstat 覆盖工具统计、**本轮归属规则**（起点就脏的文件需本轮工具碰过、无 HEAD 不丢文件、路径归一） |
| `verify-transcript-scroll.mts` | `npx tsx scripts/verify-transcript-scroll.mts` | 对话 tab 滚动：贴底/历史位置快照、切回时恢复、滚轮朝上 hold-off 不被 80px 回贴、虚拟列表上方行高补偿（按行的真实位置判断，不按可能过期的前缀和）、测量批次不丢（重算起点只在被消费时清零）、应用自己的钉不算读者离开、行高缓存跨 tab 还在。还会复查跨页工具组、行高缓存迁移及不同缩放与帧率下滑到末尾。 |
| `verify-session-order.mts` | `npx tsx scripts/verify-session-order.mts` | 侧栏折叠预览：置顶行和「刚完成、还没点进去」的对话不会掉进 Show more |
| `verify-session-deletion.mts` | `npx tsx scripts/verify-session-deletion.mts` | 删除对话时关闭其分屏与子代理标签，保留分叉、其他对话和 surface；覆盖旧委托关系、任务账本和空窗格 |
| `verify-agent-errors.mts` | `npx tsx scripts/verify-agent-errors.mts` | 错误分类：Grok `auth_transient` 不当成需要登录、OpenCode 按当前模型渠道给提示、426 仍走更新 |
| `verify-background-tasks.mts` | `npx tsx scripts/verify-background-tasks.mts` | 后台任务面板聚合：需要你置顶、跑动中次之、已结束沉底；完成/失败委托不进列表、结束终端保留退出码；key 跨重建稳定；空输入不渲染 |
| `verify-delegate-kit.mts` | `npx tsx scripts/verify-delegate-kit.mts` | AI 自主派活（第一期拆门）：agent-delegate 行状态映射（waiting_user→需要你）/终态 10 分钟退场/点击 worker 优先；fe-delegate 片段对键集与 {agent}{title} 占位符；agent-worker 归后端驱动家族（挂起/压制豁免 + tee 回填）；父对话卡片规则 lib/delegateCards.ts（task.progress 不是卡——额度午休不得被画成失败、运行卡/结果卡各只落一次、failed/cancelled 的 error 留空只显示本地化状态、有存档点才带回滚依据，2026-11-23） |
| `verify-split-workspace.mts` | `npx tsx scripts/verify-split-workspace.mts` | 分屏树：拆/并/关标签、上下拆、1\|1\|1 均分、1\|2 / 2×2、第 5 叶降级、命中测试、撕窗领养进格、屏幕坐标换算；surface 窗格标签（2026-11-18）：tab 编解码、openSessionIds/visible 只数会话、纯 surface 树合法不触发占位、恢复闸门丢 browser 保 memo/document；浏览器页签（2026-12-08）：`browser:<pageId>` kind、`activate:false` 静默加页、`closeTabs` 批量关闭与占位聊天判据 |
| `verify-shelf-family.mts` | `npx tsx scripts/verify-shelf-family.mts` | 侧栏主从对话：缩进归属、默认展开与折叠、成环与父对话不在时的去处 |
| `verify-session-links.mts` | `npx tsx scripts/verify-session-links.mts` | 对话互看的前端半边：谁能看谁（不成环）、粘贴来源识别、转来的卡片过转录往返 |
| `verify-tab-groups.mts` | `npx tsx scripts/verify-tab-groups.mts` | 项目标签组：按项目/聊天/其他归组、组顺序稳定与拖动优先、组内顺序、折叠/键盘顺序、LRU 自动折叠；浏览器固定组（2026-12-08）：`group:browser` 组头/顺序/可折叠，无项目库时 session/document 走 headless flat 组、浏览器组仍有组头 |
| `verify-composer-compact-toolbar.mts` | `npx tsx scripts/verify-composer-compact-toolbar.mts` | 输入框过窄时底栏芯片收成贴边同款 hub：composer 自身 ≤580px 收起、≥600px 摊开；容器查询第一帧就收、JS 回差拖分屏条不闪 |
| `verify-composer-prefs.mts` | `npx tsx scripts/verify-composer-prefs.mts` | 磁盘偏好回放的作业寿命：caps/sessionPrefs 身份变化不得取消正在跑的恢复链（Grok `/always-approve` 是最后一步）；只有切对话、卸载、agent 进程死掉才作废；always-approve 回放仍在链内 |
| `verify-capability-drift.mts` | `npx tsx scripts/verify-capability-drift.mts` | 偏好漂移检测：account: 前缀的模型偏好（zcode 账号枚举按 spawn 凭据浮动）不因「本 spawn 目录里没有」被清空；普通模型 id 沿用清空行为；`isAccountPrefTransientlyMissing` 是发送链 fail-closed 的唯一判定 |
| `verify-ui-restore.mts` | `npx tsx scripts/verify-ui-restore.mts` | 冷启动恢复：旧扁平快照迁成单格、两格树还原、扣掉仍在撕窗的会话、撕窗 URL 忽略树；Document/Memo surface 恢复，旧 Browser URL/活动项与浏览器页签（`browser:<pageId>`）永久忽略 |
| `verify-acp-render-budget.mts` | `npx tsx scripts/verify-acp-render-budget.mts` | 渲染预算：paintSet 含 @-delegate 子会话、隐藏标签 thought 走 shadow、tool 不 defer、activate 时 flush |
| `verify-permission-plan.mts` | `npx tsx scripts/verify-permission-plan.mts` | Claude Code ExitPlanMode：从权限请求的 `{plan}` JSON 里拆出 markdown，普通改文件权限不误判 |
| `verify-interaction-stream.mts` | `npx tsx scripts/verify-interaction-stream.mts` | Plan/Ask 进对话流：独立卡片、transcript 往返、composer 按会话收起 |
| `verify-plan-mojibake.mts` | `npx tsx scripts/verify-plan-mojibake.mts` | ACP plan 条目的乱码还原（UTF-8 被当 Latin-1/CP1252 解码，Grok Build 的 plan 条目实测就是这形态）：两种往返、英文/欧洲文字/本来就是中文的不动；**先还原再 `trim()`**（`传`/`删` 的末字节是 0xA0，先 trim 会切掉修不回来）、空白字段照旧顺延到下一个 |
| `verify-tool-mojibake.mts` | `npx tsx scripts/verify-tool-mojibake.mts` | 工具卡文字的同类还原（Grok Build 把模型的工具**入参**——标题、`rawInput`、要写入的正文——按 Latin-1 逐字节回显，工具**输出**与磁盘文件都是对的）：标题 / 入参 / 路径 / Write 的 diff 块 / Edit 的 old-new / `rawOutput` 回显；**必须在 200 字截断之前**（先截断的话，补上的 `…` 会把切开的半个字补成另一个字）。不误伤面：命令输出与读回的文件内容（哪怕磁盘上就是乱码）、如实 agent 的干净写入、混有真中文的字符串、`__proto__` 自有键；`repairUtf8MojibakeValue` 的结构共享与 `onlyKeys`。另打印纯 ASCII 240KB 正文的单次耗时（只报告不断言） |
| `shoot-readme.mjs` | `node scripts/shoot-readme.mjs [--only main,split] [--out dir]` | 用无头 Edge 从预览场景（`?scene=ref`，需先起 `npx vite --port 5199`）拍 README / 网站截图，1440×900 @2x 的 WebP 写进 `docs/screenshots`；每张图用全新 profile，不会互相串状态 |
| `check-ui.mjs` | `node scripts/check-ui.mjs` | 通过 CDP 检查运行中的界面；需要先有一个开着 `--remote-debugging-port=9222` 的窗口 |
| `patch-zcode-acp-personal-models.mjs` | `node scripts/patch-zcode-acp-personal-models.mjs [--dry-run]` | 给已安装的 `zcode-acp-server` 打补丁：个人层 provider 没有 `providerModelRules` 时回退到 `personalModelIds` / 内置模板 `builtinModelIds`，并给这些模型接上模板的上下文窗口（否则 ACP 菜单里该 provider 一条模型都没有、用量表读 `used / 0`）。**`npm i -g zcode-acp-server` 后要重跑**；分段幂等，旧版补丁会就地升级 |
| `verify-prompt-draft-history.mts` | `npx tsx scripts/verify-prompt-draft-history.mts` | 1B/1C/4C：草稿持久化（64 KiB 上限按 UTF-8 计数、图片/引用芯片清洗、空草稿清理、占位会话不落盘）、提示词历史（最新在前、去重移动至前、200 条上限、↑↓ 游标钳制、中英文大小写不敏感过滤、从转录补录）、快捷键改绑（修饰键归一化、组合录制、冲突点名、弱组合拒绝、恢复默认）、停止时未答提示词的回收判定 |
| `verify-session-nav.mts` | `npx tsx scripts/verify-session-nav.mts` | 会话菜单与导航：需要你排序/循环、提示词跳转不环绕、消息摘要按字符截断、跳转列表过滤与键盘游标、关最后一个标签 0.5 秒保护、手动未读的 localStorage 增删与修剪、静音读法 |

Rust 侧的自检在 `src-tauri\`：`cargo test --bin marionette`（这个 crate 是 bin-only，`--lib` 不适用）。
