# scripts — 代码验证脚本

改完代码后的自检脚本，都在仓库根目录下运行。Node 24 自带 type stripping，
`.mts` 可以直接 `node` 跑；用 `npx tsx` 也可以。

**聚合入口：`npm run verify`**（`scripts/verify-all.mjs`）跑全部离线脚本
（`.mts` 自动经 `npx tsx` 起动，`.mjs` 直接 node）；需要活体环境的
`check-ui.mjs`（CDP 窗口）、`verify-model-source-engine.mjs`（引擎二进制）、
`verify-durability-e2e.mjs`（真隔离实例）、`shoot-readme.mjs`（驱动真实浏览器，且会重拍并
覆盖 `docs/screenshots/` 下受版本管理的截图——只在确实要更新 README 配图时手动跑）、
`patch-zcode-acp-personal-models.mjs`（改全局安装）不在此列。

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
| `verify-durability-e2e.mjs` | `node scripts/verify-durability-e2e.mjs [--exe <Marionette.exe>] [--only S1,S2] [--skip-build] [--keep] [--no-journal] [--probe]` | 投递持久性场景，跑**真隔离实例**（`%TEMP%\marionette-e2e-durability`，USERPROFILE / WebView2 目录都换掉，实例的 dev.log 不落在里面就中止）+ 假 agent（`scripts/e2e/fake-acp-agent.mjs`，stdio JSON-RPC，不花额度）+ 页内控制通道（`src/e2e/harness.ts`，只在 `VITE_MARIONETTE_E2E=1` 的构建里存在；正式产物不含）。断言读磁盘上的转录与会话索引。S1 回合在最小化（网页挂起）期间结束并报告网页是排队还是丢弃；S2 回合中途页面重载；S3 撕出小窗用完合并回来；S4 2600 个分块的长挂起；S5 页面不在时跑完 6000 条事件的回合，回来后补收必须够得着比内存环（2048）更早的事件；S6 后台对话在页面重载后继续流，历史不能被吃掉；S7 页面在发出提问的那一瞬重载，提问自己必须已经在盘上。每个回合都查提问行：回复回来了而上面没有问题，按丢失算。`--no-journal`（`MARIONETTE_DISABLE_ACP_JOURNAL=1`）是 S5 的反向验证：只剩环里的尾巴（1022/3000 个工具调用）。要 `cargo build` 过的 debug 版；需要 5173 / 9337 两个端口空闲，跑之前先停掉 `tauri dev`。**`--feel`** 换成对话手感的尺子（`--only F1,F5`、`--baseline before`、`--save <名>`、`--trace`、`--no-minify`、`--skip-build`）：同一段 4800 字 + 20 次工具调用的回复，按四种到达节奏（100ms 批 / 32ms 细流 / 300ms 粗块 / token 突发）各跑一回合，量发送到上屏的帧数、可见文字的更新频率/步长/停顿、跟随到底时悬空的帧、帧率与长任务；F5 边读边流（先停在顶部、再上翻 420px，量顶部那行被拽了几像素），F6 用过的长对话里的第二轮。数字**只报告不设硬线**（硬断言只有「整条回复落盘」「窗口可见」），存 `%TEMP%\marionette-e2e-feel\{last,<名>,trace-*}.json`，`--baseline` 逐格对比。跑之前别改源码（构建期读到半截文件会得到坏包）；`--trace` 的失败回合轨迹落 `trace-<标记>-failed.json`。**`--scroll`** 是滚动的尺子（C1 冷启动上翻 / C2 下翻 / C3 快速上翻，夹具 `scripts/e2e/scroll-bench-fixture.mjs`：60 轮对话 + 20 张全尺寸截图）：量掉帧、长任务和 `slip`（画面上的行移动了滚动解释不了的距离，即内容自己跳） |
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
| `inventory-zh.mts` | `npx tsx scripts/inventory-zh.mts [--rust] [--lines] [--check]` | i18n 盘点：列出（注释以外）还有中文的源码文件与行号。`--rust` 扫 `src-tauri/src`，`--lines` 给全量行号，`--check` 前端白名单外非零即退出 1。注意：正则密集文件可能误报（正则里的引号会骗过注释剥离器），Rust 侧 `ts!` 调用点按设计保留中文 |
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
| `fork-smoke.mts` | `npx tsx scripts/fork-smoke.mts` | 分叉的切点与拷贝：按 message id（退化为文本）定位那条回复，子任务/交接卡片不带过去，事件原对象不被改 |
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
| `verify-transcript-scroll.mts` | `npx tsx scripts/verify-transcript-scroll.mts` | 对话 tab 滚动：贴底/历史位置快照、切回时恢复、滚轮朝上 hold-off 不被 80px 回贴、虚拟列表上方行高补偿（按行的真实位置判断，不按可能过期的前缀和）、测量批次不丢（重算起点只在被消费时清零）、应用自己的钉不算读者离开、行高缓存跨 tab 还在 |
| `verify-session-order.mts` | `npx tsx scripts/verify-session-order.mts` | 侧栏折叠预览：置顶行和「刚完成、还没点进去」的对话不会掉进 Show more |
| `verify-session-deletion.mts` | `npx tsx scripts/verify-session-deletion.mts` | 删除对话时关闭其分屏与子代理标签，保留分叉、其他对话和 surface；覆盖旧委托关系、任务账本和空窗格 |
| `verify-agent-errors.mts` | `npx tsx scripts/verify-agent-errors.mts` | 错误分类：Grok `auth_transient` 不当成需要登录、OpenCode 按当前模型渠道给提示、426 仍走更新 |
| `verify-background-tasks.mts` | `npx tsx scripts/verify-background-tasks.mts` | 后台任务面板聚合：需要你置顶、跑动中次之、已结束沉底；完成/失败委托不进列表、结束终端保留退出码；key 跨重建稳定；空输入不渲染 |
| `verify-delegate-kit.mts` | `npx tsx scripts/verify-delegate-kit.mts` | AI 自主派活（第一期拆门）：agent-delegate 行状态映射（waiting_user→需要你）/终态 10 分钟退场/点击 worker 优先；fe-delegate 片段对键集与 {agent}{title} 占位符；agent-worker 归后端驱动家族（挂起/压制豁免 + tee 回填）；父对话卡片规则 lib/delegateCards.ts（task.progress 不是卡——额度午休不得被画成失败、运行卡/结果卡各只落一次、failed/cancelled 的 error 留空只显示本地化状态、有存档点才带回滚依据，2026-11-23） |
| `verify-split-workspace.mts` | `npx tsx scripts/verify-split-workspace.mts` | 分屏树：拆/并/关标签、上下拆、1\|1\|1 均分、1\|2 / 2×2、第 5 叶降级、命中测试、撕窗领养进格、屏幕坐标换算；surface 窗格标签（2026-11-18）：tab 编解码、openSessionIds/visible 只数会话、纯 surface 树合法不触发占位、恢复闸门丢 browser 保 memo/document；浏览器页签（2026-12-08）：`browser:<pageId>` kind、`activate:false` 静默加页、`closeTabs` 批量关闭与占位聊天判据 |
| `verify-shelf-family.mts` | `npx tsx scripts/verify-shelf-family.mts` | 侧栏主从对话：缩进归属、默认展开与折叠、成环与父对话不在时的去处 |
| `verify-session-links.mts` | `npx tsx scripts/verify-session-links.mts` | 对话互看的前端半边：谁能看谁（不成环）、粘贴来源识别、转来的卡片过转录往返 |
| `verify-tab-groups.mts` | `npx tsx scripts/verify-tab-groups.mts` | 项目标签组：按项目/聊天/其他归组、组顺序稳定与拖动优先、组内顺序、折叠/键盘顺序、LRU 自动折叠；浏览器固定组（2026-12-08）：`group:browser` 组头/顺序/可折叠，无项目库时 session/document 走 headless flat 组、浏览器组仍有组头 |
| `verify-composer-compact-toolbar.mts` | `npx tsx scripts/verify-composer-compact-toolbar.mts` | 输入框过窄时底栏芯片收成贴边同款 hub：composer 自身 ≤580px（贴边始终）、≥640px 摊开；容器查询第一帧就收、JS 回差拖分屏条不闪 |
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
