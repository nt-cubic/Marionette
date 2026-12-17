# AGENTS.md — Marionette

Marionette 是一个 Windows 本地多 Agent CLI 图形壳（Tauri 2 + React + ACP）。
只负责启动/展示/切换/记录 agent，不实现 agent runtime。

## 常用命令

- 启动开发版：`npm run tauri dev`（或 `start-marionette.bat`；默认 `engine-rust` 进程内引擎）
- 构建便携版：`tools\build-portable.bat`（默认 `engine-rust`，产物 `release\<版本号>\Marionette.exe`，按版本分目录，运行中的旧版不会挡住新构建。**同版本号在跑时** canonical 被锁 → 自动降级写成 `release\<版本号>\Marionette (N).exe` 并算成功，`current-build.txt`/快捷方式不动（发布只认 canonical `Marionette.exe`，别拿 `(N)` 去发））。一个发布周期的回退：`MARIONETTE_ENGINE=magpie` 构建 embedded magpie；此时才走 `import-magpie.ps1`/`SKIP_MAGPIE_IMPORT=1`/`MAGPIE_TAG=v…`。发布：`tools\publish-release.bat`（会把根目录 `install.ps1` 一并作为 Release 资产上传）
- **`build-portable.bat` ends with `pause`.** Any scripted or background invocation
  must set `NOPAUSE=1` (already listed in `tools\README.md`'s env vars; `build-now.ps1`
  does this). An unskipped pause keeps holding the command channel, and every later
  shell command then fails to spawn `pwsh` with `access denied (os error 5)` until that
  paused window is closed -- 2026-11-27, cost about 20 minutes of a dead shell. `cmd /c
  "... < nul"` works too, but `NOPAUSE=1` is the intended lever.
- 安装成正式应用：仓库根 `install.ps1` 是最终用户的一行版（`irm https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1 | iex`：从 Release 下 exe → `%LOCALAPPDATA%\Programs\Marionette` + 开始菜单快捷方式 + 用户 PATH，免管理员，重跑即升级，`-Uninstall` 卸载）；本地开发装法用 `tools\install-app.ps1`（拷 `release\current-build.txt` 指向的产物，两份逻辑保持同步）
- 前端构建：`npm run build`（`tsc && vite build`）
- Rust 检查：`cargo check`（在 `src-tauri/` 下）
- 发布版本号：`tools\bump-version.ps1`（或 `tools\bump-version.bat`）
- 演示实例 / 拍图：`tools\demo-instance.bat`（隔离 profile + 预置对话，窗口在 `%TEMP%\marionette-demo`，抓图用 `PrintWindow`；参数与抓图禁忌见 `tools/README.md`）

## 诊断报告（2026-11-18）

- 用户入口在 Ctrl K 命令面板：「导出诊断报告」。保存前填写时间/步骤/预期/实际，得到可附到 GitHub Issue 的 Markdown 文件。
- 后端实现：src-tauri/src/diagnostics.rs；日志采集与 best-effort flush barrier 在 debug_log.rs。报告带 schema v1 JSON manifest，读取最近四代日志、UI/运行时快照、最近错误索引，不复制完整对话和项目文件；前端 src/lib/diagnosticCapture.ts 把 window error / unhandledrejection / React 根边界落成 ui-* 日志，并暂存到 sessionStorage 以便重载后导出。
- 脱敏覆盖常见 API key/token、Authorization/Bearer、URL 凭据、JWT、PEM 私钥、用户 home 路径和 UI 敏感字段；新增日志源先加脱敏规则与测试。
- 日志仍在 %USERPROFILE%\.marionette\logs\dev.log，轮转为 dev.log.1–3。回归：在 src-tauri 下运行 cargo test --bin marionette diagnostics。
- 用户可见文案在 locales/parts/{palette,fe-dialogs}.{zh,en}.ts；完整字段/隐私边界见 docs/guides/diagnostics.md，GitHub 自动维护路线见 docs/plans/plan-github-maintenance.md。

## 目录

- 前端：`src/`（React；会话流处理核心在 `src/lib/acpTranscript.ts`）
- 后端：`src-tauri/src/`（ACP 服务 `acp.rs`、终端 `terminal_runtime.rs`）
- 现行产品说明：`docs/CURRENT.md`；索引见 `docs/README.md`，`docs/archive/` 是历史归档，不是现行契约
- 验证脚本：`scripts/`（清单见 `scripts/README.md`）；Windows 启动/构建/发布：`tools/`（清单见 `tools/README.md`）
- 根目录的 GUI 入口只保留 `start-marionette.bat`；`install.ps1` 是 Release 资产（一行安装器），属有意例外，不要挪进 `tools/`。改 `tools/` 里的脚本时，仓库根一律用 `%~dp0..`

## 视觉语言（2026-10-31）

规范：`docs/guides/ui-language.md` —— **改任何用户可见界面前先读它**。技能 `.grok/skills/marionette-ui`（`/marionette-ui`）。
对话流（You / Reply / composer）就是设计系统：`--radius` 3px、1px 边、无阴影、You 卡 3px 通高左边条、芯片 22px `--radius-sm`、卡距 6px。收纳盒 8px 卡只属于收纳盒页。不要用通用设计库另起一套。

## Memo Box and detached surfaces (edge docking removed, 2026-12-03)

Edge docking is removed. The title bar no longer has a dock button; the app does not snap to
screen edges, park a sliver, retract on pointer exit, or render dock-specific chrome/pages.
There is no `dockMode`, `DockChrome`, dock footer portal, or dock drop router. Keep the
unrelated close behavior in `src/lib/windowBehavior.ts`: the Ctrl K toggle mirrors
`autoHideOnClose` into Rust `window_support.rs`, and closing the main window either exits or
stays resident in the tray. The legacy `marionette-dock-prefs` key is read only once to migrate
that one preference.

Memo Box remains a normal pane pseudo-tab. Users can drag it to a pane edge, drag it outside to
tear it off, or click the dedicated pop-out button. Detached memo/document windows use
`detachedWindow.ts` surface shells, keep merge-back, and are reused rather than destroyed.
Closing a secondary window only hides it to avoid the tao WebView teardown panic.

The Memo Box page keeps the single-column card feed, compose/search/type filters, pinning,
tags, multi-select, save-to-memo, and memo-to-composer drag behavior. `memos.rs` stores entries
under `~/.marionette/memos/` with `index.json` plus content-hashed files; the index is
fail-open and capped at 500 entries. Memo-origin chats remain ordinary Chat sessions grouped in
the shelf under Memo Box.

The narrow-pane composer hub is unrelated to edge docking and stays. At <=580px the chips
collapse into the compact hub; at >=640px they expand again. Keep the 60px hysteresis so a
split sash does not flicker. The text-drag wry patch and `installPageDragSourceTracker()` stay:
they serve Memo Box and Composer drops, not edge docking.

## 右栏订阅额度去重批（2026-12-17，1.1.3「重复额度卡」排查）

用户报 v1.1.3 右栏订阅额度出现重复（一个「Codex CLI 订阅」静止不动 + 一个照常消耗
5h/7d）。真机排查结论与修好的两处洞（`verify-quota-dedupe.mts` 钉着）：

- **codex-acp 2.16+ 的原生额度通道是 `quota/status_update`**：`usage_update._meta`
  的 rateLimits 不再发送，新通知形状是 `pools[].meters[]`（`window` 为 ISO-8601
  `PT5H`/`P7D`、`usedPercent`、池级 `state`；credits 池的 meter 是张数不是百分比，
  不出行）。不接它，右栏 codex 原生行永不刷新、面板全靠引擎 90s 轮询——「之前那样
  每回合消耗」的体感就来自这条通道。`usage.ts::parseAcpQuotaStatusUpdate` +
  `mergeAcpQuotaStatus`（App 分支在 `_x.ai/session_notification` 之后）把它接回
  `byFamily`，原生 vs 引擎照旧按槽位+时间戳竞争（fresher wins）。注意
  `codexWindowId` 只认裸 `5h limit` 形状——humanize 过的 `5-hour limit` 会掉进
  fallback 分支，先拿裸时长串算 id 再用 humanized label 展示。
- **探针 rate 行不得冒充当前 agent 的自有订阅**：OpenCode 的 provider 探针
  （ChatGPT `/wham/usage`、OpenCode Go `/zen/go/v1/usage`、GLM coding…）产出的
  rate_limit 行旧版落 `globalQuota.providerWindows`（裸 id `five-hour`/`weekly`、
  裸 label），它们 kind=rate_limit → 分组成 `agent` 组 → **在任何会话里都画成
  「<当前 agent> 订阅」的静止表盘**，与同一订阅的引擎行并存成双卡；引擎新鲜度
  过滤器的 label 前缀启发式也永远匹配不上（label 根本不带供应商名）。现在
  `mergeGlobalProviderProbe` 把已知家族（`PROBE_FAMILY`：openai/chatgpt/codex→codex、
  opencode-go、glm/zhipu→zhipu、deepseek、openrouter、moonshot）的 rate 行路由进
  `byFamily`，余额/凭据行照旧留 providerWindows 并带 `providerSlug`；
  `loadGlobalQuota` 顺手清掉存量 rate_limit provider 行（自愈），
  `buildUsageSnapshot` 的过滤器改用 `providerSlug`。**未知家族不猜**——照旧走
  providerWindows（宁可少去重不可编家族）。
- 排查中核实无恙的：引擎 codex 行只有一条（`/wham/usage` live，user=邮箱单登录）、
  右栏合成单卡且实时（5h 6%→10% 实测）；引擎对 `source-73800e7663517058`
  （ollama）返回两行（套餐 Month + $0.00 credits）是**上游 Go 的两卡设计**
  （`merge_same_key_rows` 有测试钉着「套餐行和余额行是两回事」），前端同组渲染，
  不要去并它。

## 问答卡能力（2026-11-22，per-agent 通道）

问答卡只有两个来源：Grok `x.ai/ask_user_question` + ACP `elicitation/create`（form）。
卡片形态**从 schema 推导**，勿按 agent 名字写死；完整矩阵与真机探针见
`docs/research/research-ask-card-channels.md`。改这块先记五条：

- **「其他」/「补充」是两件事**：其他 = 自由文本**替代**答案（Grok 任意串、Codex
  `_meta.codex.isOther`、`{id}_custom`/`_other`/`__other` 伴生）；补充 = **独立附注**
  （Codex `{id}_note`、Claude 单选 `_custom` 有 pick 时进 `annotations[q].notes`）。
  OpenCode / ZCode / DSH 只有一个自由文本槽，不显示补充。
- **Codex 的 `_note` 必须当伴生字段**（`_meta.codex.role="user_note"`，撞名会生成
  `_note1/_note2`，归属按 `questionId`）。漏了它，`_note` 会变成第二个必答题。
- **哨兵不渲染**：Codex `None of the above`、ZCode `__skip__` 在 `parse_form_questions`
  里就丢掉（只选 Codex 哨兵不写字 = 空答案）。
- **「其他」只写伴生字段**，不写主字段：同时写会让 Claude 重复答案、多选读成 `"x, x"`。
  纯文本题写主字段；Codex 的「其他」走哨兵 + `_note`。
- **Grok**：`answers` 收 `StringOrVec` → 多选发**数组**；任何字符串都是 `typed`；
  `annotations[q].notes` 是原生补充（`preview` 可省，别发空串）。

回归：`cargo test --bin marionette elicitation`（Codex note 不是第二题、Claude pick+notes、
ZCode 哨兵）+ `npx tsc --noEmit`。Antigravity 的 `ask_question`（私有 `session/request_permission`，
`toolCallId` 为 `interaction_<hex>`）在 `acp.rs::parse_antigravity_ask` 桥成问答卡（2026-12-05，
照 codeg）：只认 agent=antigravity，单选、无「其他」/补充/附件，答案按选项名回填原 optionId，
跳过=cancelled。回归 `cargo test --bin marionette antigravity_ask`。

## 桌面通知（任务栏红/黄条，2026-11-20 修）

`src/lib/desktopNotify.ts`：离开时闪任务栏 + 黄色（Paused，回复/待办）或红色（Error，失败/卡住）
进度条 + 标题徽标，回到窗口清除。三条红线：

- **焦点判定以页面为准**：`isAppWindowFocused()` 先看 `document.hasFocus()`，再退回
  `window.isFocused()`。Windows 下主窗最小化会触发 webview 级 `TrySuspend`，还原后 tao 的
  host 焦点标志会**一直停在 false**（2026-11-20 实测：还原后 `doc:true, tauri:false` 持续数分钟）。
  只看 Tauri 的 `isFocused()` 等于「用户明明坐在窗口里也被当成离开」，每次完成都亮条，
  且之后再没有焦点变化来清它——这就是红/黄条永久残留的根因。
- **清除不能只认 `pending`**：native chrome 用独立 `nativeChrome` 记账；`clearDesktopNotify`
  在 `pending == null` 时也要清（页面重载会丢掉 JS 状态，shell 上的条还在）。另有三道兜底：
  raise 完成后复检焦点、chrome 存在时每 2s 的焦点轮询、`bindDesktopNotifyFocusHandlers`
  挂载时静默复位一次。
- **`requestUserAttention(null)` 仍然禁用**（tao 0.35 聚焦时重入消息泵 panic）；清除只做
  `setTitle` + `setProgressBar(None)`，且在焦点稳定 400ms 后执行。不要为了「更及时」把这个
  延时去掉。诊断日志：dev.log 的 `[notify] attention raised/cleared`。
- **提示音有两处播放器，必须是同一套片段**（2026-12-10 用户实测：设置里试听是对的，
  完成回合却还是旧声）：前端 `src/lib/desktopNotify.ts::playNotifySound`（设置试听、前端
  自有事件）用 `staplebops-01/02/05` + `nope-03`；Rust `src-tauri/src/desktop_notify.rs::
  play_sound`（turn/complete、权限、提问——WebView2 挂起时也要响）`include_bytes!` 同一批
  wav。映射：Reply→staplebops-01、Permission/Plan→staplebops-02、Question→staplebops-05、
  Error→nope-03。**老的四件 `complete/error/permission/question.wav` 已删，别把名字加回来**；
  改片段 = 两边一起改 + `cargo test --bin marionette desktop_notify`，否则前端试听和实际
  提醒会是两个声音。**音量**（2026-12-10 加）走 `NotifyPrefs.volume`（0–100，设置页滑杆，
  同步节流 120ms）：前端设 `audio.volume`；Rust 用 `pcm16_scaled` 缩放 PCM 副本再
  `PlaySoundW`（0=不响，100=直接播静态 include_bytes；缩放副本在全局队列里留 3s 满足异步
  播放的寿命要求）。**四个 wav 峰值已归一化到 −1 dBFS**（原 OpenCode 片段比旧提示音低约
  19dB，用户直接「没听到」）；别把原始低电平文件换回来，否则音量 100 也听不见。

## 富文本渲染管线（2026-10-26 接线定稿）

MarkdownBody 之上的懒加载富文本（公式/代码高亮/流程图/生成式卡片）。库件在 `5adf569` 入库、本次接线；改前先过这几条：

- **分流顺序**：`MarkdownBody` 先跑 `richMarkdown.ts::scanRichFeatures`（纯字符串扫描，围栏状态机与 micromark 同口径——info string 按**首 token** 小写比对；围栏外的守卫式 `$x^2$` 候选（`inlineDollarMath.ts::hasInlineDollarMathCandidate`）也算数学提示，裸 `$` 金额仍不算）→ `mathPack.ts::useMathPack` 懒载 remark-math + rehype-katex（`singleDollarTextMath:false`，裸 `$` 恒字面）→ `MdPre` 按 code 子元素 className 的语言路由：`mermaid` → `MdMermaid`、`spec` → `SpecCard`、其余 → `MdCodeBlock`（shiki 200ms 防抖 + 120 块缓存，虚拟列表重挂载不重高亮）。
- **守卫式单美元行内公式（2026-11-09，移植 codeg inline-dollar-math）**：`inlineDollarMath.ts::normalizeInlineDollarMath` 在 `normalizeMathDelimiters` **之后**跑——紧贴、同行、像 TeX 的 `$…$`（`$x^2$`、`$E=mc^2$`、`$f(x)$`、纯字母符号）重写成 `$$…$$` 行内；货币对（`$5 to $10`）、shell 展开（`$HOME`/`${…}`/`$(…)`）、代码/行内代码/原始 HTML（mdast 按位屏蔽，含流式未闭围栏）、display 围栏内部、读不懂的一律保持字面。改守卫条件 = 先跑 `verify-inline-dollar.mts`（57 项，两个字面场景是刻意保护面）。
- **math 归一化别动围栏内**：`normalizeMathDelimiters` 只在围栏外做两件事——`\[..\]`→`$$..$$`，**整行只有一对 `$$..$$`**（body 无 `$`）的转成多行 block 形式。后者是因为 micromark 的 math **flow**（display）要求 `$$` 后接行尾，单行 `$$E=mc^2$$` 原本只解析成段落内 text math（inline）。prose 里嵌着的 `$$..$$` 保持 inline。先跑 `prepareMarkdownForRender` 再归一化（修好围栏才判得准）。
- **hooks 顺序红线**：`MarkdownBody` 的 hooks（scan/useMemo/useMathPack）必须在 `if (!text) return null` **之前**——text 在空/非空间翻转时早退会打断 hook 链。
- **spec 卡片（生成式 UI）**：`SpecCard.tsx` 渲染 `specSchema.ts` 校验过的 card/table/steps/chart；chart 是零依赖手绘（bar=flex 条、line=SVG polyline、pie=stroke-dasharray 圆环），系列色走 `.md-spec__series-N` 自定义属性（主题 token 派生，深浅主题免费）。actions 按钮**只派发** `SPEC_ACTION_EVENT`（`marionette:spec-action`，detail=prompt 字符串），`App.tsx` 监听后 `prefillComposer`（只预填不自动发）。解析三道防护（JSON 容错/原型污染+深度/形状+尺寸上限）+ React 错误边界兜渲染异常；流式未完 JSON 安静显示「等待数据完整」+ 源码。
- **类型坑**：`requireStr` 必须是 `{ok:true|false}` 判别联合——可选属性联合在真值检查下不收窄，`string|undefined` 会漏进严格调用点。CSS 导入类型来自 `src/vite-env.d.ts` 的 `vite/client`（katex css 动态 import 靠它）。`remarkPlugins` 里带配置的插件要显式元组类型，数组推断进不了 `PluggableList`。
- 样式在 `src/styles/rich-markdown.css`（经 app.css @import，位于 transcript.css 之后）；shiki 双主题 span 颜色 = `var(--shiki-dark)`，`[data-theme="white"]` 下切 `--shiki-light`。
- 回归：`npx tsx scripts/verify-rich-markdown.mts`（scan/归一化/spec schema，24 项）。

## 子代理卡、常驻条、被叫醒的主代理（2026-12-16）

- **卡是记录，条是实况。** 对话流里的子代理卡（`SubtaskCard.tsx`）照 Reply 卡的骨架：谁 + 「子代理」+ 状态、
  任务标题、完整回答、底部一行（模型 · 档位 │ 耗时 · 次数 · N 步失败）。**运行中卡高固定**，别把过程流塞回卡里；
  「此刻在做什么」只在输入框上方的 `WorkerDock`（26px 一行，最多露 4 行半）。两处样式写在各自组件的 css，
  不进 `transcript.css`；组件 css 先于 app.css 加载，卡的根选择器要写 `.event-card.event-card--subtask`。
- **条的数据只有 `workerDock.ts::buildWorkerDock`**：任务账本 + 后台行 + 直接从事件折出的原生子代理。
- **次数与失败数由 `workerResult.ts` 从后端文字里拆**（「完成，但有 N 个工具步骤失败——请核对。」「工具调用 N 次（失败 M）」）。
  改 `broker.rs::finish_completed` 的这两句 = 两边一起改。不知道次数就不写，别写 0。
- **子代理的结果 = 它最后一次工具调用之后的完整回答**（`summarize_worker_events`，上限 4000 字，从头保留）；
  失败判词才用末尾 400 字（`with_worker_tail`）。别改回「全部文字取尾巴」，那会从半句话开始。
- **后端自己发的 prompt 一律走 `send_host_prompt`**：写入前先排一条 `turn/start`，前端据此进入运行中
  （`hostTurnStartedRef`，做的事与 `performSend` 一致），由正常的 `turn/complete` 收尾。直接调 `send_prompt`
  = 主代理在跑、界面却显示空闲。
- **`tool_call` 永远是一次新的派发，不是子会话的状态**：`applyAcpPartToEvents` 的「并进唯一运行中的子代理卡」
  只对非 `tool_call` 生效。去掉这条，并行子代理从第二个起都要等干完才出现。
- 回归：`verify-worker-dock.mts` + `verify-durability-e2e.mjs --only S8`（叫醒）+ `--feel --only F7`（并行子代理）。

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
- 回归：`npx tsx scripts/verify-agent-reentry.mts`。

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

## Token 用量台账与分析面板（2026-11-01，PR #6 接收 + 补齐）

跨会话 token 统计（`docs/research/research-codeg.md` C11 的 Marionette 落地；基础是社区
PR #6 的 localStorage 台账,验收后 squash 合入并按产品定案补齐）。改前记红线：

- **记账只有一处**：App.tsx turn/complete 处理器里 `recordTurnUsage`,与
  turnStats 盖戳共用同一条单窗口不变量（同一轮只被一个窗口处理）。
  **别为聚合重载转录**（内存压力红线）;O(1) 增量、保留 **180** 天、写入时修剪
  （`marionette-usage-ledger`）。**多窗口**：撕出的 detached 窗各自记账,落账前
  重新读盘合并再写回（读-合并-写）,并监听 `storage` 事件跨窗刷新——整文件覆盖
  仍可能丢最后一毫秒的对端写入,只丢聚合展示、不碰转录真相,可接受,别上锁。
  台账 day 结构含 `models`（四桶按模型拆分）与 `hours`（24 桶,小时×星期作息热图原料,
  **有损维度今天不记以后补不回来**）。模型归属 =
  agent 自报 `currentModel` 兜底会话 `preferredModel`,展示分组用,不是账本真相。
- **四桶拆分**：`TurnStats.cacheCreation`（缓存写）自 `cache_creation_input_tokens`
  /`cachedWriteTokens` 拆出;**Grok 路径 `input` 改为新鲜输入**（与 Claude
  `input_tokens` 语义对齐,原实现把 cacheRead/cacheCreation 折进 input）,
  `contextUsed` 播种在 `applyGrokLiveContext` 显式加回缓存两桶——改这两处前
  先跑 `usage-smoke`。agent 不报的桶就是 0/null,不编数。
- **入口不加主界面按钮**（2026-11-01 定案,同日二次定案伪标签页,11-01 三次
  定案:**右栏不再放 Token 总览卡**——订阅配额/会话统计仍在右栏,跨会话分析
  只走独立页）：Ctrl K「Token 用量分析」→ **普通窗口开 `is-usage` 伪标签页**
  （`usageOpen`/`usageActive`,council 同款:选中对话互斥、Esc/×/Ctrl+W 关、
  开它关其它整页）; detached 弹窗兜底
  （`UsageAnalysisDialog` 包 `UsageAnalysisBody`,两种形态共用本体）。
  面板内容学 codeg token-usage-page(表面仍走 ui-language):英雄卡大数字+环比芯片+
  缓存命中环（分母=新鲜输入+缓存写+缓存读,排除输出）→ 连通统计条（轮次/活跃天/
  生成时长）→ 两色趋势柱（强调色=缓存读,墨色=新算;柱宽封顶 24px,按天/按周）→
  构成条 + 小时×星期作息热图（`hours` 24 桶、平方根 7 档 ramp、周一首行）→
  模型/助手排名条（>limit 折叠「其它」,身份靠文字、单强调色）。不要把四桶画成
  彩虹左边条,也不要环形图冒充分类编码。宽栏 780 以下改单列。
  App 侧 Ctrl K / `openUsageTab` 是开页入口。
- **session/new 的 MCP 自愈**（acp.rs,2026-11-01）:适配器可能广告
  `mcpCapabilities.http:true` 但 session/new 的 zod 只收 sse 形状
  （OpenCode 1.19.5 实锤:`type:"sse"`、headers 数组）→ 注入被整单拒收、
  agent 起不来。现在 params 被拒且注入非空时**摘掉 mcpServers 重试一次**,
  别为这种适配器维护 per-agent 矩阵。
- **牌价折算**（`src/lib/tokenPrices.ts`）：models.dev `api.json`,**CSP 只放行
  `https://models.dev` 单域**（tauri.conf.json connect-src,新增外联域先过这里）;
  24h localStorage 缓存、拉取失败退旧缓存、目录为空整段金额区隐藏。匹配照抄
  codeg `model-api-rates` 调教:LAB 厂商自家价压过转售价 → 多家同价才折叠 →
  唯一优先主机（groq/mistral/bedrock/azure）→ 仍歧义=不定价;`marionette\`
  `marionette::` `vendor/` 命名空间剥离后按 provider/model、裸 id 逐级匹配;
  未计价 token 如实进覆盖率分母。**文案必须带「API 牌价折算,非订阅实付」**。
- i18n 片段 `fe-usagedash`（**占位符必须 `{count}`**——t() 按 count 选复数、
  替换表只认 params 里的键;PR 原版 `{n}` 在两种语言都渲染成字面 `{n}`,
  已修,别改回去）。样式 `src/styles/usage-panel.css`（main.tsx 引入）,
  视觉走 ui-language（3px 角、1px 边、无阴影、身份色只做点/条）。
- 回归：`npx tsx scripts/verify-usage-ledger.mts`（四桶/模型/小时桶/
  180 天/环比窗口/序列/cacheHitRate 排除输出/trendSeries 按周守恒/
  hourRampStep/rankedAgents/热图折叠/排名折叠/牌价匹配与覆盖率/词典）+
  `npx tsx scripts/usage-smoke.mts`（含 cacheCreation 断言）。
- **图表（2026-11-01 学 codeg charts.tsx,表面走 ui-language）**：手绘在
  `UsageCharts.tsx`（TrendChart / RingMeter / RankedBars / HourHeatmap）。
  两色语言 `--u-accent`=缓存、`--u-ink*`=新算;热图 seq ramp 7 档 color-mix。
  GitHub 式日格子（`activityHeatmap.ts` + `UsageHeatmap.tsx`）仍留着但不挂分析页——
  分析页主热图是小时×星期。**日期 key 一律本地钟**（dayKeyOf）,别用 `toISOString`。
  动效零依赖,只 transition transform/opacity,reduced-motion 整段关。

## Token 用量页 v2（2026-11-08，对标 dsh-context）

设计稿：画布「v2 · Token 用量」。上面「Token 用量台账」一节的红线全部仍然成立；v2 在其上加了三层，改前先记：

- **数据层只有三个文件**：`lib/usageDigest.ts`（turn/complete 时把**本轮自己的事件**折成时间去向 / 工具·命令·技能计数 / 改动行数 / 可见输入估算——只扫本轮，绝不重载转录）→ `lib/usageLedger.ts`（`LedgerDay.detail[agentId]` 存按 agent 的完整明细 + 首字/速度/上下文直方图，`UsageLedger.sessions` 存会话摘要；全部字段可选，旧账读出来补默认值，**不迁移**）→ `lib/usageInsights.ts::aggregateInsights`（页面唯一数据源）。新指标照这条链加：digest 折 → ledger 累加 → insights 汇总，别在组件里读台账。
- **口径必须带来源**：`measured`（agent 上报 / 本机计时）、`estimated`（文本 ÷ 4，每图 1k）、`derived`（实测总量 − 已知估算）、`priced`（models.dev 牌价）。估算项**按实测总量封顶**（`composition` 合计恒等于 v2 天的四桶合计），工具输出上游被截断，`toolIo` 是下限。「等你确认」时长与压缩次数**没有数据源**，页面不显示——别编。
- **百分位来自直方图**（`TTFT_EDGES_MS` / `TPS_EDGES`，桶内线性插值）；改桶边界 = 旧数据失真，只能追加不能改。tally 每表封顶 60 个键，会话摘要 300 个，`sessionIds` 每天 400 个。
- **组件**在 `components/usage/`：`UsageV2Body`（顶栏 + 拼装）+ 七个分区，共用件只在 `primitives.tsx`（`fmt*` / `SourceTag` / `Sparkline` / `SectionHead` / `Seg`），样式在 `styles/usage-v2/`（`base.css` 是共用调色 `--uv2-*`；`.uv2` 是 `container: uv2`，分区按 `@container uv2` 断点：并排列 620px 以下堆叠、英雄 760px 以下 3+2）。中栏在双侧栏 + 1400 宽时只有 ~830px，断点按这个宽度调，别按整窗。i18n 片段 `fe-uv2{shell,a..e}`。
- 回归：`npx tsx scripts/verify-usage-insights.mts`（digest 时间切分与夹零、命令程序识别、MCP/技能键、直方图百分位、v2 累加与旧账兼容、构成合计、agent 过滤、会话修剪）+ 原有 `verify-usage-ledger` / `usage-smoke`。

## Token 用量页 v2 修正批（2026-11-09，修 7 补 7）

用户验收家里做的 v2 后的「都修都补」批。上面两节红线全部仍然成立；本批新增的红线与事实：

- **台账在磁盘，不在 localStorage**：`~/.marionette/usage/`（Rust `usage_store.rs`：`ledger.json` 进程级乐观 rev 写——**撞 rev 是返回值不是错误**，前端 reload-merge-retry；`sessions/<id>.jsonl` 按轮行，append-only，读侧 4000 行封顶）。前端 `lib/usageStore.ts` 三后端：桌面磁盘 / 浏览器预览 localStorage / Node 脚本内存。**写失败必须记 dev.log（source=usage）并重试**——旧版「失败一次就静默关记录到重启」是事故，别改回去。首次启动自动迁移 localStorage 旧账（磁盘优先合并），迁移成功才删旧键。
- **上下文占用只认本轮实时读数**：`ctxFreshTurnRef` 在 usage_update（used 非空）与 Grok per-call 时置位，turn/complete 消费即删。**冻结的种子值**（mergeUsageFromPromptResult 只 seed 一次的那类）**不算实测**——部分 agent 全程只报一次，旧版把冻结值逐轮堆进占用图是错的。会话列表圆环同理（`ctxPct` null 显示「—」）。
- **会话列表按时间窗取数**：`LedgerSession.dayKeys` + `LedgerDay.sessions[sessionId]`（四桶+models 轮次+repUsd 按天记）。**别把会话累计塞进短窗口**——dsh-context 按「每条用量的发生日」归因，我们同口径。会话内换过模型的费用按 `models<modelId, turns>` 占比分摊（模型牌价各自查）。
- **费用三段**：`reportedUsd`（agent 自报，Grok `turn_completed.usage.costUsdTicks` **是会话累计，记相邻轮差值**；其 token 进 `LedgerModelUsage.rep`，不再叠牌价）> `listed`（models.dev）> `peakExtra`（**仅 DeepSeek 自家牌价**且无自报费用的轮次 ×2；北京时间工作日 9–12/14–18，**不含法定节假日**——文案写明略偏高）。`costOfModelUsage` 是唯一算钱入口。
- **改动行数 git 优先**：轮末 `finalizeTurnFileChanges` 现在**返回本轮行数组**；`.then` 里 `applyTurnGitEdits` 把 ops/add/del 回填进当天 agent 明细（幂等：每轮一次）。工具文本口径（digest.edits）只是没有 git 时的兜底，页面标「git 对账 / 按工具文本估算」。`applyTurnGitEdits` 找不到当天的账就丢弃（不比没有差）。
- **续跑去重**：agent re-entry（无 turn 边界的自续段）复用上一轮 digest 的口径是 `digestTurn` 的 `sinceMs`（`ledgerLastRecordRef`）——早于上一轮记账时刻的事件已被折过，跳过。**别去掉这个参数**，否则续跑段的工具/时间去向双计。
- **压缩事件**：ACP `compaction_update`（`session.compaction` 能力早就在 `build_client_capabilities_json` 里声明了）status=completed 计数进 `turnCompactionsRef` → 当轮 `compactions` → 天级 `detail.compactions`。摘要内容不留（隐私+体积）。
- **失败/中断轮**：turn/complete 的 stopReason（error/refusal → failed，cancelled → cancelled）记进 `detail.turnFails/turnCancels`——**与工具失败是两回事**（一轮可以工具全成但轮失败）。
- **文件活动**：digest 按轮折 `reads`/`edited` 路径表（每轮 40 路径封顶），天级 240 封顶（`addCounts/addEdited` 丢最不活跃的）。分析页 `ins.files` 前 8 展示。路径是 agent 报什么就是什么（tool_call 的 locations），不做相对化。
- **历史回填**：Rust `usage_backfill/`（只读扫各 agent CLI 自己的会话库：grok `~/.grok/sessions`、claude `~/.claude/projects`、codex `~/.codex/sessions`、dsh `~/.dsh/sessions`（zstd V4）、opencode `opencode.db`、zcode `db.sqlite`）→ `BackfillReport`（按会话×UTC 小时；桶口径对齐实时账）。前端 `lib/usageBackfill.ts::foldBackfill` 按本地日窗聚合，**去重靠 `Session.nativeSessionIds`**（agent 自报会话编号；`listSessions(chat+全部项目)` 取并集）——重复会话只列不计。缓存 `~/.marionette/usage/backfill-cache.json` 按 (路径,长度,mtime)。**红线：绝不写 agent 自己的目录、SQLite 只读、大文件流式逐行、不持 storage 锁、测试用根目录 override 绝不碰真实 `~/.marionette`**。契约（serde camelCase 字段名）在 `usage_backfill/mod.rs` 头注释，前端 `usageBackfill.ts` 镜像——**两边字段名/语义要同步改**。
- **对话组成拆分（2026-11-09，Grok 真数）**：`usage_backfill/composition.rs` 从 grok 会话目录的三件套（`system_prompt.txt`/`tool_definitions.json`/`chat_history.jsonl`）折出九类组成（系统提示词/工具定义/注入上下文/你的输入/图片附件/回复/思考/工具调用/工具结果），chars/4 密度估算 + 每条消息 4 token 开销（dsh-context 同款）。**红线**：①chat_history 首行的 system 与 system_prompt.txt 是同一份——文件存在时必须跳过历史里的 system 行（双计实锤过）；②**实测锚 = `signals.json` 的 `contextTokensUsed`（结束时的真实上下文大小），不是 `turn_completed.inputTokens`——那是会话累计费用口径**（26 次调用的总和，拿它当锚会差 27 倍）；③前端 `scaleComposition` 把九类估算按锚等比校准、覆盖率如实展示（估算 79% 就写 79%）；④回填缓存指纹必须把三件套文件也计入（updates.jsonl 没变但 chat_history 变了时缓存不得喂旧组成）。挂点两处：`BackfillSession.composition`（扫描带上）+ 命令 `usage_grok_composition(nativeId)`（实时会话详情按需拉，native id 从 Marionette 会话的 `nativeSessionIds` 查）。
- **usage-smoke 在非中文系统会假红**：Node ≥24 默认语言来自 OS（本机 ja-JP），断言是中文——脚本开头 `await applyLocale("zh-CN")` 钉住。别的脚本要断言文案时照做。
- 回归：`verify-usage-insights.mts` 新增了高峰窗口/自报费用优先/非 DeepSeek 不加倍/会话按窗取数/失败与压缩计数/文件活动断言。

## 对话图片小节（2026-11-09，右栏「图片」+ 大图查看器）

设计稿：画布「v2 · 图片（对话里读到的图）」。改前先记：

- **数据现算，不新增存储**：`lib/seenImages.ts::collectSeenImages` 从当前对话事件折出（You 卡 `attachments` + `tool_call` 的 `images` / 路径），同一张图只算一次、时间与定位取最近一次；`useSeenImages` 节流（1.5s 前沿 + 后沿，结果没变不换引用）——流式每个分块都会 bump events，别在 App 里直接 `useMemo` 扫。只统计**已加载**的对话（`isHeadTruncated` → 页脚提示），更早的随「加载更早」增加。**回复正文里的图也收（2026-12-16，`via:"reply"`）**：`replyImageTargets` 用 mdast 解析，代码块里的不算；只在回复里出现过的图标 `replyOnly`，不计入 token 估算。文案口径是「读到 / 附上的图」，**不是「模型看过」**——我们只知道发了什么。
- **「在对话中定位」**：App 派发 `marionette-locate-seen`（`{sessionId, ref}`），SessionView 用 `findSeenEventIndex(visibleEvents, ref)` + 与查找命中同一套 renderUnit 定位，给该单元加 `is-locate-hit` 1.4s。**下标必须按 `visibleEvents`（去掉 file_change）算**，renderUnit 的 index 就是它的下标，别换成 displayEvents。图在折叠的过程卡里时闪的是整张过程卡。
- **能不能看图 = 三态，只信别人报的**（`lib/imageSupport.ts`：`yes` / `no` / `unknown`，只有明确 `no` 才变灰并写「没送到它那里」，`unknown` 什么都不提示）。来源：agent 层是 ACP initialize 的 `promptCapabilities.image` → Rust `CapabilitySnapshot.agent_prompt_image: Option<bool>`（None = 没说）；模型层是 `availableModels[]` 里的 `model_entry_images`（尽力而为：布尔 `supportsImage(s)`/`vision`、`inputModalities`/`modalities[.input]`、`capabilities.*`，**没有任何按模型名猜的表**）→ `model_images`；桥接模型（`marionette/…`）走引擎目录的 `engine_model_images` 命令（读缓存目录，不拉起引擎）。**坑**：magpie 对没有任何元数据的条目（`context_window == 0`）把 `images` 默认成 false，那是「不知道」不是「不能」——`image_flags_from_rows` 只报 `images == true` 或带元数据的条目。**旧字段 `prompt_image: bool` 仍恒为 true（发送路径不变），别把它当 agent 的真实声明读**；agent 明确报 `image:false` 时发送仍会带图块（与以前一致），要不要拦是单独的产品决定。本机日志实测：目前见到的 agent 都报 `image:true`，原生 agent 的模型列表里没有见到任何模态字段，所以原生模型多数是 `unknown`。
- **组件**在 `components/seen/`：`SeenThumb`（共用缩略图，左缘 2px 来源色条：绿 = 你附的、`--agent-ink` = 工具产生的）、`SeenImagesSection`（右栏小节：默认一行 4 张 + 「+N」，展开 3 列按「刚刚/今天/昨天/M·D」分组、可切 全部·你的·工具，一次最多 60 张；开合存 localStorage `marionette-seen-images-open`）、`SeenImageViewer`（← → 翻页、L 定位、Esc 关；缩放拖拽用 `lib/usePanZoom`，`ImageLightbox` 也改用同一个 hook，行为不变）。图片走 asset 协议懒加载（`SeenImageImg`，失败回退 Rust 读取），**别把整库解成 data URL 放进内存**。样式 `styles/seen-images/`，i18n 片段 `fe-seen{shell,rail,view}`。分区组件由 GLM 5.3 子代理按简报实现。
- 回归：`npx tsx scripts/verify-seen-images.mts`（收集 / 去重 / 分组 / 定位 / 三态）+ `cargo test --bin marionette -- model_entry_images model_images_come_from image_flags_skip`。

## 排查「卡退」（崩溃/闪退）—— 第一件事

**用户报「卡退」时，先看 `%USERPROFILE%\.marionette\logs\dev.log`（开发者日志）。**

- 搜 `[panic]` 行，能直接给出 panic 位置和消息，例如：
  `[error] [panic] session=- panicked at src\terminal_runtime.rs:79:25: assertion failed: ...`
- release 配置是 `panic = "abort"`（`src-tauri/Cargo.toml`），**任何线程 panic 都会杀死整个进程**，所以 panic 行 = 崩溃根因，不用再猜。
- 同一时间附近有 `[watchdog] MAIN THREAD STALLED` 表示主线程冻结（假死），一般与 panic 无关，是主线程上的耗时操作。
- Windows 事件日志（Application / Application Error）只提供退出码：`0xc0000409` ≈ Rust panic-abort（fail-fast），`0xc0000005` 是访问违规。
- 崩溃转储：`C:\ProgramData\Microsoft\Windows\WER\ReportArchive\AppCrash_Marionette.exe_*`（有时能拿到 Report.wer 的堆栈模块偏移）。

### 启动时弹出命令行窗口

正式版没有控制台，子进程只要没带 `CREATE_NO_WINDOW` 就会弹一个黑窗（v1.1.3 的
`codex --version` 启动探测就是这样，2026-12-16 修）。新增子进程一律走
`process_util::hide_console`；`node scripts/verify-no-console-windows.mjs` 静态守着。

### 已知崩溃历史

- **PTY 输出截断 mid-codepoint**（`terminal_runtime.rs` 的 `snap.output.drain(..overflow)`）：
  从 PTY 读到的字节截断点可能落在 UTF-8 多字节字符中间（中文/emoji），`drain` 的 `is_char_boundary` 断言 panic → 整个 app abort。
  已修复为回退到字符边界再 drain。**修这类问题不要再写裸 `truncate`/`drain(..n)`**，先保证落在 char boundary。
- **tao 0.35 paint assert**（`flush_paint_messages` 重入）：
  关窗时 WebView2 双 pump paint **以及** CJK IME 在窗口获得焦点/被点击时嵌套泵消息（日语系统 + 中文输入法最容易中）都会踩
  `assert!(flush_paint_messages(..))`。关窗路径：`main.rs` 的 `is_tao_paint_assert` + `shutdown_and_exit`（不要再改那条）。
  点击/IME 路径：`src-tauri/vendor/tao` 把 assert 改成尊重 re-entrant `false`（见 `vendor/tao/MARIONETTE-PATCH.md`）。
  Tauri 升到 tao ≥ 0.36 后删掉 `[patch.crates-io]` 的 `tao` 行。
  另一条 `wry` patch 行是文字/链接拖放（见上文「贴边停靠」第 8 条 + `vendor/wry/MARIONETTE-PATCH.md`），
  升级 wry/tauri 前两条都要对着补丁文件核对能否撤掉。

## 排查「exe 双击没反应 / 构建报 esbuild Access is denied」—— 先查完整性标签

**症状 1：** 双击 `release\<版本号>\Marionette.exe`（或 `target\release\marionette.exe`）完全没反应：没有窗口、没有日志、
退出码 0，`dev.log` 一行都不加。
**症状 2：** `npm run build` / `build-portable.bat` 反复失败：
`[vite:esbuild-transpile] remove C:\Users\...\AppData\Local\Temp\esbuild-<hex>: Access is denied.`，
且在 `%LOCALAPPDATA%\Temp` 里能看到那个删不掉的 1.7 MB `esbuild-*` 残留文件。

**同一个根因：程序以 Low 完整性（Low integrity）运行。** Windows 取「令牌完整性」和「镜像文件完整性标签」中较低者作为
进程完整性；低完整性进程对 `%USERPROFILE%\.marionette`（Medium）和真实 `%TEMP%`（Medium）只能读不能写：

- Marionette 打不开 `instance.lock` → 走单实例交接分支 → **静默 `exit(0)`**（`shell_integration.rs`）；
- esbuild 的 Go 进程删不掉自己写在 `%TEMP%` 的临时文件 → `remove ...: Access is denied.`。

**来源：** Windows 沙箱（如 DSH 的 workspace-write 限制）会给工作区目录加一条**可继承的 Low 完整性标签**，
于是 `D:\Apps\Marionette` 下**所有 .exe**（包括 `Marionette.exe`、`node_modules\@esbuild\win32-x64\esbuild.exe`，
甚至拷进来的 `cmd.exe`）都以 Low 跑起来——沙箱早已结束，标签却留在文件上，双击也一样中招。

**确认（看到 Low 即确诊）：**

```powershell
icacls D:\Apps\Marionette | Select-String 'Mandatory Label'
icacls D:\Apps\Marionette\Marionette.exe | Select-String 'Mandatory Label'
```

**修复：** 跑 `scripts\fix-workspace-integrity.ps1`（等价于下面这条；只改完整性标签，不动文件内容、所有者或访问权限）：

```powershell
icacls D:\Apps\Marionette /setintegritylevel (OI)(CI)Medium
```

改完 `npm run build` 与 `release\<版本号>\Marionette.exe` 立即恢复正常。**只要本工作区再被沙箱以 workspace-write
限制跑过一次，标签就会再来一遍**，所以再次出现上述症状时先跑这个脚本。

**产品侧兜底（已加）：** 启动时 `app_paths::ensure_global_dir_writable()` 会写探测文件，失败则走
`data_dir_gate::prompt_and_exit()` 弹原生对话框并 `exit(1)`，不再出现「静默 exit(0)」；
单实例锁只有真被占用（Windows 32/33 共享冲突）才交接，权限类错误会记一条 `[shell] warn` 后照常启动。

## Google Antigravity agent（2026-11-19，M0–M3 落地）

现行行为见 `docs/CURRENT.md`「Google Antigravity agent」；事实与实测在
`docs/research/research-antigravity.md`，方案与偏差在 `docs/plans/plan-antigravity.md`。改前先记红线：

- **scratch 重定向是生存条件且只对此 agent**：Windows 构建是 PyInstaller onefile，
  每次启动往 %TEMP% 解压 ~100MB、杀树不清——spawn 时 TMP/TEMP/TMPDIR 必须指向
  `~/.marionette/scratch/antigravity/<sessionId>`，stop/EOF 树死回收。
  **别把重定向扩到其它 agent**（借走 TMP 会污染用户 Git Bash 的 /tmp，codeg #1025）。
- **探测路径永不执行 agy 二进制**：`--version` 也会整包解压（`installed_version` 的
  `is_server_command` 守卫）；版本来自安装目录名，升级查 ACP registry + URL 模板校验。
- **安装必须成对校验**：`agy_acp_server.exe` + `localharness_external.exe` 缺一不可
  （"假成功"安装）；读侧缓存命中同样校验。**不加 zip crate**，解压走系统 tar.exe。
- **GEMINI_HOME 指 `.gemini` 目录本身**（与 Gemini CLI 的 GEMINI_CLI_HOME 相反）；settings.json
  同步单 key、strict JSON、fail-closed（server 认 Hjson，读不懂的一律不碰）。
- **turn 边界走 prompt 响应**：不发 turn/complete 通知，但 session/prompt 响应带 stopReason+
  usage——acp.rs 既有路径处理，**别给它接 agentReentry 兜底**（会多等 6 分钟）。
- **额度行的 UA 形状决定应答里有哪些组（2026-11-21 修）**：`retrieveUserQuotaSummary` 端点按
  User-Agent 解析 client type——magpie 的扁平形状（`antigravity/hub/…`）同 token 同 project 只回
  3P 一组（Claude & GPT），Gemini / Gemini 4 Argon 组**整个缺失**（右栏只在反重力会话里看得齐，
  别的 agent 下点额度缺族，就是它）；agy 自己的 aidev 结构形状（`antigravity/acp/<版本>
  (aidev_client; …; proxy_client=antigravity/sdk)`）回齐全部组。`antigravity_account.rs` 的
  `USER_AGENT`（**额度行专用**）必须逐字镜像 agy `useragent.build_user_agent` 的默认形状，
  **别改回扁平形状**；mock 测试钉着 UA 断言。对话桥 / 模型清单（Code Assist）用的是另一个
  UA `hub_user_agent()`——magpie 的扁平形状，两个别合并（见文末「Antigravity（Gemini
  订阅）对话桥」节）。
- **切换 Google 账号 = 在隔离 home 里重走授权**（2026-12-10）：已有 token 时
  `authenticate` 直接回 already_signed_in、不开浏览器，所以「切换账号」不能复用
  `start_login`。`antigravity_login::start_switch()` 先用 `create_scratch` 造临时根、写
  `<scratch>/gemini/antigravity-acp/settings.json`，让 driver 以 `GEMINI_HOME=<scratch>/gemini`
  跑（`drive` 的第三个参数）；授权成功、token 带 `refresh_token` 才原子替换真实
  `acp_token.json` 并 `antigravity_account::invalidate_account_caches()`（清 ACCESS_TOKEN +
  目录缓存，`#[cfg(engine_rust_active)]`）；取消/超时只清 scratch，现有账号不变。
  空白/半截 token 一律拒绝（`install_token` 有测试）。**别把这个 scratch 重定向扩到普通
  spawn**（会话的 GEMINI_HOME 必须是真的）。
- 回归：`cargo test --bin marionette antigravity`；真机 oracle（#[ignore]）：
  `antigravity_oracle`（真库解析）/ `antigravity_backfill_oracle`（真库回填）/
  `antigravity_quota_oracle`（真账号额度，断言 aidev UA 下应答多于一个族）/
  `antigravity_models_oracle`（真账号模型清单，只读不对话）/
  `antigravity_chat_oracle`（**真发一句对话、花额度**）/
  `live_install_pin`（真网下载安装，测试自隔离 USERPROFILE）。没有全局 VS 环境的 shell 用
  `tools\run-tests-msvc.bat <过滤词> -- --ignored --nocapture` 跑。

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

## 资源优化批（2026-10-30：引擎内存 / WebView2 挂起 / dist 瘦身）

体积与内存的**实测账**（完整推导见当日会话，数字按 magpie v0.1.1877）：发布 exe = 引擎
UPX 载荷 15.4MB（UPX/xz/xz+BCJ 三个压缩器实测打平，**这是熵极限，别再试压缩器**）+
壳与 dist 的 UPX 压缩。空闲进程树 ≈ 主进程 55.8MB private + WebView2 六进程 ~243MB +
magpie 120–160MB——前两个是「运行时入场费」，调不掉，能动的杠杆全在本批：
1. **引擎内存**（`engine.rs::spawn_serve`）：注入 `GOMEMLIMIT=128MiB`（Go 软上限，
   用户自设不覆盖），空闲 private 从 ~160 往 ~100 压；同点 `assign_child_to_kill_job`
   把 magpie 挂进 **Job Object（kill-on-close）**——崩溃/强杀后不再留孤儿 magpie
   （实测孤儿各 ~100-160MB 且要几分钟才自退）。沙箱把本进程收编进别的 job 时
   Assign 会失败，只记 warn 不致命。
2. **WebView2 挂起**（vendor/wry 补丁 #3/#4，细节 `vendor/wry/MARIONETTE-PATCH.md`）：
   `set_visible(false)` 追加 `TrySuspend`（隐藏时释放 ~150-250MB renderer 内存）、
   `set_visible(true)` 与 `focus()` 解除。**红线：tauri 的 `window.hide()/show()` 只走
   tao 层、不碰 wry 的 set_visible**——所以每条隐藏/唤醒路径都必须**成对**补 webview 级
   调用：前端 `getCurrentWebview().hide()/show()`(兜底 hide、detachedWindow
   的 `withDetachedWebview`、App 的 merge-back show），Rust `win.as_ref().show()`
   （shell_integration 二次启动交接）。**漏掉 show 半边 = 唤醒后白屏窗口**，新增加
   show 路径时先想到这条。capabilities 已加 `core:webview:allow-webview-show/hide`。
   创建时统一 `MemoryUsageLevel=Low`（逃生门 env `MARIONETTE_WEBVIEW_MEM=NORMAL`）。
3. **dist 瘦身**（19MB → ~11MB）：`MdShikiCode.tsx` 从全量 `import("shiki")`（317 门
   语言 12.2MB）换成**精选 36 门语法表 + `createJavaScriptRegexEngine`**（oniguruma
   wasm 622KB 一并省掉；JS 引擎略慢，但 200ms 防抖 + 120 块缓存兜住）。**加语言 =
   改 `LANG_LOADERS` 表**（grammar 自带别名 sh/py 免费注册；额外别名进 `LANG_ALIASES`），
   表外语言回落纯文本，行为与旧版一致。**mermaid 不裁**：v12 的 core 在 parse/render
   里无条件注册全部图表懒加载器，无官方按需入口，深路径 DIY 对升级太脆——4.6MB
   mermaid 全家桶保留（UPX 后 ~1MB）。katex/音效不动。
4. **引擎种子精简版**（2026-10-30，payload 19.6 → **12.0MB**）：stock magpie 是完整
   多 agent 管理器，`internal/cli.Main` 让十几个 agent 安装器/TUI/导入器/OAuth 全部
   从 main 可达（链接器一字节不砍）。`tools/magpie-seed/main_seed.go`（build tag
   `marionette_seed`）绕过 internal/cli，只挂 **gateway/routing/usage 三个插件**只跑
   `serve`；`import-magpie.ps1` 每次导入后自动重放补丁（拷 main_seed.go + 给上游
   main.go 加 `!marionette_seed` guard），`build-portable.bat` 用
   `-tags "nogui marionette_seed"` 编。**上游重构 serve 路径 = 编译报错（响亮）**。
   种子自带精简 `provider add|set|key|rm|refresh|models` 与 `group add|rm`（写
   `providers.json`，自定义来源和 preset 钥匙不需要上游完整 magpie）。刻意不做：
   agent 管理、`magpie quota --json` CLI（配额走 HTTP `/v1/magpie/quotas`）、
   TUI/OAuth、codex 目录保鲜 goroutine（会拖回整个 internal/agent；
   `catalog.KeepFresh`+`provider.FetchNew` 仍在）。用户「更新引擎」装完整版后种子让位。
   **0.5.3 起 release exe ≈ 15.9MB**（壳+dist UPX ~4.7 + 种子 12.0）。

## 内存压制批（2026-11-06：多开不涨 / 空闲会话压工作集 / 卡顿源）

家里 Win10 实测 ~2GB 且卡后的定调：**不做会话数量上限、不强制挂起**（开几个是用户
的主权）；方向是 ①单个对话极轻 ②多开时尽可能压制**物理**占用 ③修卡顿源。诚实的硬
底线：WebView2 运行时本身 ~250MB（browser/GPU/renderer），Web UI 不弃总量就到不了
100MB——**换原生 UI 是独立重写项目，别在本批里顺手做**。本批承诺：空闲基线（无会话、
引擎回收、未开浏览器标签）≈300MB；主窗最小化再降 150–250MB；空闲等待中的会话进程树
物理工作集压到个位数 MB 级（逻辑内存不动、软缺页回热）。

1. **浏览器预热已删（懒建）**：v0.6.0 起每次启动常驻一套 browser-profiles WebView2
   进程组（估 70–130MB，没开过标签也在）——`main.rs` setup 的 `surface::prewarm`
   连同 `PREWARM_SURFACE`/`take_prewarmed` 整体移除，首标签走 `create_surface`
   直落 `build_surface`（即旧「第 2+ 个标签」路径，resize hook 自保证）。风险：
   首标签是「首次建 WebContext + 事件循环内 build」（plan-browser §9 D 组不完全
   同形）；**若首标签冻死，回退 = 在 setup 里恢复一次 prewarm**。真机回归：不开
   标签无 browser-profiles 进程组；开/关标签、关后主窗 resize 正常。
2. **ACP 会话进程树挂 per-session Job Object**（`process_util::KillJobGuard`）：
   适配器 node assign 进 kill-on-close job，孙进程（codex.exe/MCP）自动继承；
   `stop()`/stdout EOF 各关一次（terminate 幂等，Drop 兜底）——agent 崩溃、
   Marionette 被强杀都不再留孤儿树。**与 engine.rs 的共享 job 是两回事**（那个
   句柄故意持有到进程退出；这个每会话一个、RAII）。沙箱收编 Assign 失败 →
   warn 降级为旧行为。红线：**JobGuard 只许 RAII/terminate()，禁止手动
   CloseHandle**。
3. **空闲会话工作集压制（X3）**：前端 60s 巡逻 tick 对「waiting 且安静 ≥2 分钟
   （`sessionSuspend` 的 `TRIM_QUIET_MS`）且不在 busy 豁免集合（子代理/ACP 终端/
   定时发送/待决权限卡）」的会话调 `trim_session_working_set` ——Rust 经 job 枚举
   进程树逐个 `EmptyWorkingSet`（页面转 standby，任务管理器「专用工作集」列肉眼
   可见回落；提交内存不变）。同会话 15 分钟不重复。**红线：只许打在 waiting 会话
   的树上，禁止对 running 会话/主进程/WebView2 进程调用**（活跃流会疯狂换页）。
   不做 LRU 数量上限（用户主权，2026-11-06 定案——别再提）。
4. **主窗最小化 → webview TrySuspend**（main.rs `MINIMIZE_SUSPENDED`）：Resized
   事件看 `is_minimized()`，最小化 webview 级 hide、还原 show；Focused(true) 兜底
   resume。**check-then-clear，绝不先 swap 再查最小化**（清了账本却没 resume =
   白屏）。贴边窗口不会最小化，天然不进这条。**挂起期间到达的 ACP 事件不丢**（WebView2 代为
   排队，还原时原样送达——2026-12-06 实测）；真正会丢的是页面不在时发出的事件，见下文「投递持久性」。
5. **冷淘汰免全量重写（X4）**：`useSessionRails` 新导出 `isPersistClean`
   （`lastPersistedRef` 前缀引用全等，与流式落盘同口径，**不得克隆事件**）；
   `pruneColdSessionMemory` 与撕窗隐藏 flush 干净即跳过 `persistRailsNow`
   （那条链会 `ensureFullTranscript` 把截断头整段装回内存再全量重写——每 2 分钟
   一次的秒级卡顿源，HDD+Defender 尤甚）。顺手补漏：淘汰时 `olderHeadsRef` 条目
   一起删（原先从不清理）。
6. **读转录移出 storage 锁（X5）**：`load_transcript`/`load_transcript_window`
   拆出路径版关联函数（`load_transcript_file` / `load_transcript_window_file`，
   `&self` 原方法保留薄包装），命令层锁内 `transcript_path_for` 拿路径、锁外读
   ——与写路径（2026-10-31）同款。24MB 转录的顺序读是秒级 IO，别再持全局锁跑。
7. **不做并记录**：撕窗 destroy（paint-assert 红线；隐藏已 TrySuspend，够了）；
   `additionalBrowserArguments` 调参（会整体替换 wry 默认参数，不同 args 还强制
   分裂 data directory）。
8. **引擎懒启动（2026-11-06 第二批）**：`main.rs` setup 的无条件
   `engine::enable()` 换成 `engine::startup_lazy()`——只做 `place_and_prep`
   （恢复/收割/**内嵌种子离线落位**，便携版首装不破），**仅
   `engine_binding_count()>0`（与空闲回收同源信号）才 serve**。配套：
   ①`bridge_list_models` 的 5s 唤醒加同一道门——**纯浏览菜单不得拉引擎**
   （绑定>0 才等）；②引擎目录落 `~/.marionette/engine-catalog.json`
   （live 非空回写，停机回放——菜单 marionette 组不随引擎睡眠整组消失，
   `catalog_direct_or_cached()`）；③右栏额度卡引擎行改快照保留
   （absent 不清空 + localStorage `marionette-quota` + 「引擎未运行 · 快照」
   标注，`quotaCache.ts`）；④前端 bridge/modelLibrary 刷新做**内容级
   比较**（等价不换对象/不通知），Composer 开菜单 effect 的 deps 去掉
   `modelSources`（消灭双拉）；⑤启动清扫**僵尸绑定**（`model_bridge::
   drop_dead_bindings`——指向已删会话的绑定行作废，`storage::
   known_session_ids` 供清单；**空世界守卫**：清单为空且绑定非空时不清，
   清单读失败与「真没会话」分不清，fail-open 宁可多养引擎不误删）。**显式入口保留**：网关按钮 / `bridge_bind`
   （唯一合法隐式 enable，含首装下载）/ dsh·pi·zcode·opencode 的 spawn
   wake / council——别把它们也门掉。测试红线：engine 缝没挂 `dir` 时
   `catalog_cache_path` 必须返回 None（绝不读写真实 `~/.marionette/`）。
10. **auto/ 全面隐藏（2026-11-06 产品定案：「不再出现任何 auto」）**：引擎目录
   的 `auto/` 路由组与 `group/` 一并从所有面消失——engine.rs 的
   `catalog_direct` / `catalog_direct_entries` 是**唯一过滤点**（跨用菜单 /
   opencode 注入 / dsh 路由 / pi models.json / zcode 桥 / council / 目录
   缓存回写全走它），**别在消费点各自再滤一遍**；目录缓存**读侧**也剥
   auto（旧 engine-catalog.json 不用手删）。存量 auto 绑定由
   `model_bridge::drop_auto_bindings`（main.rs setup 挂一次）清掉，受影响
   会话回落 agent 原生默认；引擎里残留的 codex 别名组（`group/…`）不进
   任何菜单，无害。回归：`cargo test catalog_direct_hides_auto` +
   `drop_auto_bindings_clears_only_auto_rows`。

## Codex 会话菜单跟着本机 CLI 的版本走（2026-12-12）

用户问「为什么模型列表里没有 GPT-6.3 Astra」。根因不在账号、不在 ACP 协议，而在
**适配器自带的那份 codex 太旧**：

- ChatGPT 按客户端自报的 `client_version` 决定返回哪些模型行。`gpt-6.3-astra` 的门槛是
  **0.177.1**（同账号 token 只换 `client_version=` 逐版实测：0.177.0 及以下整行缺失；
  同一版本串也进 `/responses` 出站头，0.176.1 配 6.3 Astra 回 400
  `model is not supported when using Codex with a ChatGPT account`，0.177.1 正常出正文）。
- `codex-acp` 2.14.0 的 `spawnCodexProcess`：设了 `CODEX_PATH` 就用它（win32 走
  cross-spawn，`.cmd` 可以），否则 `require.resolve("@openai/codex/bin/codex.js")` 用
  **自己包内的嵌套副本**。依赖写 `^0.176.0`，而 0.x 的 caret = `>=0.176.0 <0.177.0`，
  **结构上到不了门槛**。PATH 上的 `codex` 完全不参与，所以升级全局 codex、点 Marionette
  的「→ 最新」、升级适配器都不改变会话菜单。
- 修法在 `acp.rs::codex_cli_for_acp()`（Codex 分支，与 DSH/ZCode 的注入同处）：`CODEX_PATH`
  指向本机 CLI，**前提是 `codex_cli_passes_floor` 放行（≥ 0.177.1）**。更旧的版本一律
  留在适配器自带那份——0.171.0 那份菜单更短（实测仍是 8 项、无 6.3 Astra），且
  app-server schema 更旧。用户自设 `CODEX_PATH` 永远优先，这条只补空缺。
- **必须遍历全部候选，不能只取排第一的**（2026-12-12 实锤）：`process_util::
  resolve_spawn_command` 会让 active npm prefix 下的候选无条件胜过 PATH 顺序，本机
  `D:\npm-global\codex`（0.171.0）因此永远排在 PATH 上更新的那份前面 —— 只认第一名等于
  拿最旧那份做判定，整机被否掉。现在用 `process_util::launcher_candidates("codex")`
  枚举（同样按前缀优先排序以保证同版本时选更可执行的），`acp::newest_codex_candidate`
  再取其中**版本最高**且过闸的那一份；版本相同时保留靠前的候选。
- **路径要用 launcher 形状，不能用 `resolve_spawn_command()` 的 `resolved_path`**：后者把
  npm `.cmd` 解包成 `node codex.js`（管道 stdio 需要），交出的是个 `.js`，适配器起不来。
  `launcher_candidates` 只返回 `.exe`/`.cmd`/`.bat`，实测适配器两种都能交叉 spawn。
- **与跨用目录是两件事**，别互相改：`codex_account.rs::CLIENT_VERSION` 是引擎直连
  `/models?client_version=` 用的口径，服务「把订阅模型分给别的 agent」；而且
  `model_bridge::home_family_of` 会把 codex 本族从 Codex 会话里剔除，所以那条路就算抬了
  版本，Codex 自己的菜单也看不到——用户的诉求是后者，别再去改前者。
- 真机验证：设置 `CODEX_PATH`（或让闸门放行）后新开 Codex 会话，菜单第一项是
  `gpt-6.3-astra`。探针：node 起 `codex-acp/dist/index.js`，stdin 发 `initialize`
  （protocolVersion 1）再 `session/new`（cwd 绝对路径、`mcpServers: []`），读 `id=2` 的
  `configOptions` 里 `id:"model"` 的 `options`。
- 逃生门 `MARIONETTE_CODEX_CLI=bundle`（`builtin` / `off` 同义）：钉回适配器自带那份。
  适配器的 app-server 类型是从**一个** codex 版本生成的，未来 CLI 大改是唯一可能漂移的
  地方，这条路不用重新构建就能回退。
- **本机现状**：全局 `codex` 是 0.171.0、适配器自带 0.176.1，两份都低于闸门，所以这台
  机器在装新版之前行为与改动前一致（仍是 8 项、无 6.3 Astra）。要让菜单出现 6.3 Astra，
  先 `npm install -g @openai/codex@latest`（当前 registry 是 0.177.3）。2026-12-12 在
  dev 版上用临时 0.177.3 验证通过：日志 `Codex session runs the ambient CLI … 0.177.3`，
  菜单出现 `gpt-6.3-astra`。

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

## Codex Fast / Persistent（2026-12-14）

ChatGPT 订阅那边的两个「速度与长跑」功能，都走 codex-acp 的 `configOptions` / AIR 扩展，
不另开通道。改前先记：

- **Fast 是布尔 config option，按模型宣告**：`fast-mode`（`category: "speed"`，
  `type: "boolean"`），有 Ultrafast 的模型再加 `ultrafast-mode`。目录里
  `service_tiers: [{id:"priority"}]` + `additional_speed_tiers: "fast"` 决定出现与否
  （2026-12-14 本机目录：12 个原生模型全带 Fast；只有 gpt-6.3-astra 带 persistent）。
  Rust 把它们解析成 `CapabilitySnapshot.speedOptions` / `currentSpeed`（`SpeedOption`
  带 tier id + wire config id），Composer 只在当前模型宣告档位时显示芯片；切到不宣告的
  模型（含引擎桥接模型，目录里 `service_tiers: []`）芯片自动消失。
- **布尔值上线要带 `type: "boolean"`**：ACP v1 的 `session/set_config_option` 有
  字符串 id 与布尔两种形状，只发 `{configId:"fast-mode", value:true}` 会得到
  -32602「expected string, received boolean」（2026-12-14 实测 codex-acp 2.14.1）。
  `config_option_params()` 是唯一拼参数的地方，别在别处再拼一份。
- **档位是每会话偏好**（`Session.preferredSpeed`）：`update_session` 接受
  `{speed:"fast"|"ultrafast"|null}`，`null` = 关掉所有已宣告档位；发送前 `performSend`
  按 live caps 重新断言，和 model/effort 同一条线。不写 agent 自己的 `config.toml`。
- **Persistent 就是 reasoning effort 的一档 `persistent`**（描述 "Keep working on
  long-running tasks"，只有 gpt-6.3-astra 有）。它不是 `/goal`：goal 是「目标」状态，
  persistent 是「回合不结束」的模式。Composer 的 ∞ 芯片 = 把 effort 设成 persistent
  （桌面端叫 infinity button）；关掉时回到开启前的档位。
- **AIR 扩展的名字是嵌套对象**：codex-acp 的 `isAirClient` 读
  `clientCapabilities._meta.jetbrains.air`，字面 `"jetbrains.air"` 键它看不见
  （2026-12-14 探针：发扁平键时 agent 回的 `_meta` 里没有 goal，`sessionFailure` 也
  从没生效）。现在两份都发；**嵌套那份才是真的**。改这里先跑探针确认 agent 的
  initialize 应答里出现 `jetbrains.air.goal.controlMethod = "_session/goal"`。
- **goal 快照走 AIR 命名空间**：`session_info_update` 的 `_meta.jetbrains.air.goal`
  （旧适配器用 `_meta.codex.goal`，保留回退）。`parseCodexGoalSnapshot` 三种拼写都认，
  返回 `undefined`（这条更新没提 goal）/ `null`（已清除）/ 快照。**别按
  `_meta.codex.goal` 一处写死**——那正是它一直没有卡片的原因。
- **目标条**：`SessionView` 顶部的 `GoalStrip`（目标 / 状态 / token 预算 / 已用时长 /
  暂停·继续·清除），按钮走 `codex_goal_control` → `_session/goal`
  （`set|pause|resume|clear`；set/resume 会起回合，目前 UI 只做 pause/resume/clear，
  设目标仍用 `/goal <文本>`）。状态词在 `acpMeta.goalStatusLabel`。
- **长跑卫生**：goal active 时 re-entry 的 6 分钟静默封口改成**再续一段**（不封 Reply、
  不标 waiting），活动健康度换成 30/45/60 分钟三档（`activityHealth` 的
  `longRunning`），否则持续模式会被当成卡死。
- **typed sessionFailure 开始真的生效**（airClient 修好后）：retry 事件带
  `severity: "warning"`，`parseLiveNotice` 按它出黄条而不是红条。别再把所有
  sessionFailure 当 error。
- **AIR 会切到 airToolCallContract**（`airClient` 同为 true）：Codex 的 tool call 不再
  走 `standard` 字段，命令输出只剩 `_meta.terminal_output_delta` / `terminal_exit`。
  所以故意声明了 `_meta.terminal_output_delta: true`（不给它，AIR 客户端**一条输出都
  收不到**，`terminalOutputKey` 对 AIR 返回 null），转录侧也把这两个 meta 拼进工具卡
  （`extractAcpUpdateText`，非零退出追加 `[exit N]`）。2026-12-14 探针对照：带/不带
  AIR 的 `tool_call` 字段逐项相同，只有输出通道不同。
- 回归：`cargo test --bin marionette speed_` + `boolean_config_option` +
  `client_capabilities`；`npx tsx scripts/verify-codex-speed-goal.mts`（AIR/legacy
  goal 解析、清除语义、severity、状态词、terminal 输出拼接）。真机：新开 Codex 会话
  点 ⚡ 选 Fast，下一轮请求体带 `service_tier: priority`；GPT-6.3 Astra 上点 ∞ 后
  回合不结束、目标条出现、暂停/清除可用。

## 跨用桥 ID 与发送 fail-closed（2026-11-18）

- **绑定存储 / 芯片 / wire 是两种 id**：`bridge-bindings.json` 与菜单标签保存
  引擎裸 id（`source-…/model`）；OpenCode/DSH/Pi/ZCode/Grok 的 ACP 目录只认
  `nativeBridgeModelId(agentId, modelId)`（`marionette/…`、`marionette::…`、
  `marionette\…`）。**`session/prompt` 前回写模型必须用原生 id**。
  2026-11-18 实锤：OpenCode 芯片显示 Ollama DeepSeek，但提交的是裸
  `source-…/deepseek…`；OpenCode 明确回 `model not found`，旧代码吞错后继续
  prompt，实际走了会话默认 OpenRouter `gpt-6.2-sol` 并产生 $9 消耗。
- **stale 判定看 live caps，不看覆盖后的 UI chip**：`currentModel` state 会被
  session prefs 覆盖，不是运行真相；应比较 `caps.currentModel`（`capsLive`
  才生效）。对原生广告桥 provider 的 agent，目录缺目标模型或 live id 不等于
  `marionette…` 都算 stale，桥芯片必须退位，显示实际模型。
- **模型回写失败必须 fail-closed**：`performSend` 在 `session/prompt` 前同步
  模型，任何 `set_config_option` 形状都失败时抛错并停发，不能把用户消息送到
  agent 的无关默认模型。回归：`npx tsx scripts/verify-bridge-routing.mts`。

**2026-11-27 (OpenCode chip flipped back to `opencode/seaglass-alpha-free`):**
picking a shared model on an agent that already advertises the whole engine
catalog (opencode / pi / dsh / zcode) must switch in place with
`session/set_config_option`; `bridgeSwitchNeedsRestart` keeps the process swap
for process-pinned bridges only (grok owned TOML table, claude env, codex
providers/set, antigravity gateway). Restarting a catalog-native agent only
brought the fresh process up on the harness default and the chip stayed on it.
Three more rules: (a) re-clicking the same cross item is never a silent no-op
when `caps.currentModel` drifted away from the bound wire id -- re-assert it;
(b) switching to a native model writes `preferredModel` BEFORE any restart (the
old `unbindBridge` wiped it to null and raced the swap, so the pick was lost);
(c) `detectCapabilityDrift` never clears `marionette/...`, `marionette::...`
or `marionette\...` prefs -- the provider is spawn-conditional (engine asleep
at spawn = absent), the same transient rule as `account:...`; the send-side
persist guard skips the fallback chip for the same reason.

**Headless doctor (`Marionette.exe --doctor`, 2026-11-27):** `tools\doctor.bat`
(double-click) runs `--doctor` and `type`s the report; no window, no instance
lock, no engine wake, no tokens. It must stay *before* the single-instance /
WebView2 / writable-dir gates in `main.rs::main` because those are what it
reports on. Output goes to `~/.marionette/logs/doctor-report.txt` (+ `.json`
with `--json`; `%TEMP%\marionette-doctor.txt` when the data dir is not
writable) because the release exe is a `windows`-subsystem binary and the
batch file prints the file instead of relying on stdout. Checks: writable data
dir, engine reachable, catalog size (live vs offline cache), registered
sources, dead `bridge-bindings.json` rows, saved `preferredModel` wire ids the
engine no longer lists, codex config vs engine port, and degraded wiring
markers in the last 24h of `dev.log`. Exit 0/1/2 = ok/warn/fail.
`engine.rs::write_serve_state` drops `engine/serve.json` (port/pid/version) on
every serve start: another process cannot read the in-memory engine status (a
fresh doctor run said "not running" while the app served on 3425). The doctor
probes `serve.json` then 3425-3429 and treats a silent port as asleep; a stale
`serve.json` is harmless.


## 中转安全批（2026-11-22：桥解析 / 模型名注入 / 网关令牌 / 订阅共享默认关）

朋友（CC 里选「Claude 订阅」桥模型）实锤的四个问题一批修掉。改这块前先记红线：

- **Claude 桥的 CLI 解析与 spawn 形状是一套三件**：`engine_gateway/claude_account.rs`
  的 `resolved_program()`（对话桥与 /usage 共用）走主程序注入的
  `COMMAND_RESOLVER`（engine.rs `resolve_for_gateway` 包 process_util：
  .exe > .cmd > .ps1 > 无扩展名排序、npm 垫片解包成 exe / node+cli.js、
  空格与中文路径安全），30s TTL 缓存；`build_command` **绝不再走
  `cmd.exe /C` 重拼接**——`.cmd` 兜底交 std 直接 spawn（BatBadBut 修复后
  行为，参数表无引号）。旧病根：`where.exe` 第一行是 npm 的无扩展名 sh
  垫片（Windows 打不开→「找不到 Claude，请安装」误报）；`cmd /C` 重解析
  既会剥空格路径的首尾引号、又给模型名注入开了口子。
- **模型名进命令行前过字符集闸**：intercept 的 `model_name_safe`
  （首字符字母/数字，其余只许 `._:+-`）——空格、引号、`&|<>^%;,` 一律 400
  `claude bridge: invalid model name`。effort 已白名单、`--resume` 已有
  `sid_ok`；**新加任何请求方可控、要进子进程命令行的参数，先配同款校验**。
- **网关 Bearer 令牌**：`engine.rs::ensure_serve_token` 落
  `~/.marionette/engine/serve-token.txt`（48 hex，**每安装一枚、引擎回收再
  唤醒不变**——端口重落 3425 令牌也不换，活会话注入不失效；坏文件重铸，
  落盘失败降级本轮内存令牌）。httpd 在 cors judge 之后、读体之前校验
  `Authorization: Bearer`（401，`bearer_ok` 常数时间比较；OPTIONS preflight
  免令牌——CORS 规范不带凭证）。**消费点一律 `engine::gateway_token()`**
  （magpie 子进程/复用外部实例回落字面量 `ENGINE_TOKEN="magpie"`，Go 网关
  回环任意 token 放行，字面量只是占位）：engine.rs 健康/目录/额度拉取、
  model_bridge 全部注入点（opencode/zcode/grok TOML/claude env/codex
  providers-set）、acp.rs `MARIONETTE_API_KEY`、council worker。**新加
  HTTP 消费点必须带头**。argv serve（dev bin）打印 `magpie gateway token
  <hex>`（`MAGPIE_TOKEN` 可钉死），`verify-engine-contract.mts` 解析该行并
  断言无令牌 401；Go seed 无此行 → 契约套件两种引擎都跑得过。
- **订阅共享四族默认关（2026-11-22 产品定案）**：claude / codex(gpt) /
  grok / gemini 是引擎自动发现的订阅来源，**默认不共享到其他 agent**；
  deepseek 等按量来源不在此列、照旧默认可用；额度行（只读展示）不受影响。
  三层一致：① 菜单/注入 = `engine.rs catalog_direct_entries` +
  `cached_catalog_entries` 读侧剥关闭族（**唯一过滤点**，照 `auto/` 先例，
  消费点不得各滤）；② 网关执行闸 = `engine_gateway::set_subscription_enabled`
  （engine.rs 启动时与开关命令时推送；**未推送 = 全开**——standalone dev
  bin 与契约套件维持旧形状；claude/codex/grok 三个账号模块的 listed_rows
  与 intercept 都尊重它，关 = 直连请求也与未安装无异）；③ 本家剔除 =
  `model_bridge::push_engine_models(skip_family)`（claude→ClaudeCode、
  codex→Codex、grok→GrokBuild——本家会话原生模型已覆盖，桥组永不出现，
  「两个都显示」是错的）。偏好 = model-library.json 的 `subscriptionShares`
  键（**缺省 = 关**，存量用户升级即关）；命令
  `model_library_set_subscription_share(family, enabled)` 即时生效；前端
  `ModelLibraryDialog` 左栏「订阅共享」常量卡片是唯一开启入口（共享关着时
  目录里没有该族行/组），**开启前过 ConfirmDialog 警告**（账号/条款风险）。
- **测试红线**：engine.rs `reload_subscription_shares` 测试构建 no-op
  （绝不读真实 model-library.json、不推网关闸）；布置用
  `set_subscription_shares_for_tests`（TestHandle Drop 复位）。网关闸测试用
  `engine_gateway::set_subscription_enabled_for_tests`（取
  TEST_SANDBOX_LOCK + Drop 复位回「全开」）。引擎/桥测试里的目录行用中性
  族名（alpha/beta/tail…）——claude/codex/grok/gemini 前缀会撞共享过滤。
- 回归：`cargo test --bin marionette`（claude_account 危险模型名 400 /
  build_command 不经 cmd / 闸开合 / httpd 401 / 目录族过滤 live+缓存 /
  serve-token 往返）+ `npx tsx scripts/verify-engine-contract.mts <exe>`
  （令牌化契约）+ `verify-model-library`（subscriptionShares 归一/保持）。

## 账号域模型偏好（2026-11-21，zcode 1113 排查批）

- **`account:` 前缀的模型偏好不是普通模型 id**：zcode 的账号枚举按 spawn 时的
  凭据可用性浮动（stderr `provider-registry: sync threw (Cannot read Desktop
  credential configuration)` + 未应答的 `interaction/requestOfficialMcpAuthHeaders`），
  一次重启 advertise 的目录可以比上一次少整个账号（2026-11-21 实锤：重启后
  目录里只剩 `account:zai-individual-coding-plan\…`，Start Plan 整组消失）。
  红线三条，全在 `capabilityDrift.ts::isAccountPrefTransientlyMissing` /
  `detectCapabilityDrift` / `performSend`：
  ① 漂移检测**不清** account: 前缀的模型偏好（「本 spawn 目录里没有」是瞬态
  不是死偏好，普通 id 沿用旧清空行为）；② 发送落盘（performSend「chips are
  this dialog's own choice」段）在已存账号偏好缺席时**跳过模型写入**——回退
  芯片不得覆盖用户选择；③ 已存账号偏好缺席且芯片≠偏好时**发送前报错
  fail-closed**（`app.modelAccountUnavailable`），绝不静默改用别的账号发——
  这正是 1113「Insufficient balance」的来源（Individual 账号零余额）。
  回归：`npx tsx scripts/verify-capability-drift.mts`。
- Composer 的「无偏好时采纳 harness 默认并落盘」路径（restore effect 的
  adopt 分支）只在 `hasAny == false` 走——一旦漂移清了偏好它就会把 harness
  默认固化成磁盘偏好，①的防线就是挡住这条链的头一环。

回归：`cargo test --bin marionette`（475 项）+ 真机手册（见 docs/CURRENT.md 引用的
批次清单）：冷启动无 browser-profiles 组、空闲会话 2–3 分钟后工作集回落、挂起杀
整树、强杀无 node/codex.exe 残留、最小化/还原白屏检查、冷会话转录 mtime 不再
周期变。

## 2026-10-30 修复批（面板可关 / effort 档位 / 来源注册三连）

1. **「模型与来源」面板刷新期间可关闭**（`ModelLibraryDialog.tsx`）：打开即自动刷新
   （来源扫描+注册可能好几十秒），旧实现 busy 期间禁掉 backdrop/×/取消——像卡死。
   现在关闭路径永不因 busy 禁用（fetch 继续跑，React 18 卸载后 setState 是无害 no-op）。
2. **grok-build 档位补 max**（`acpSupplements.ts`）：桥接模型（marionette/*）和 grok
   config.toml [model.*] 条目没有 `_meta.reasoningEfforts` live 菜单，全走 fallback——
   旧 fallback 只有 3 档。Rust 侧 `clamp_effort_id` 对无菜单模型**透传**（acp.rs），
   所以加 max 只需扩 fallback 列表；live 菜单仍然优先，不影响 grok 自家模型。
   **2026-11-13 起引擎桥真发档位**（见下「grok 桥 effort 打通」节）：fallback 四档
   与写入引擎表的菜单同域，选中即真生效；preset 直连表仍不写菜单（grok 默认不发
   该参数），fallback 档位对它仍只是 UI 会话层偏好。
3. **Grok `api_backend="messages"` 接入共享**（`model_sources.rs`）：grok 把 Anthropic
   线协议叫 "messages"，旧映射只认 "anthropic" → 整族模型被跳过。`"anthropic" | "messages"`
   都归 anthropic 协议，`anthropic=<url>` 的注册形态已实测可用。
4. **来源注册失败根治**（`engine.rs`）：发现来源带着主机名 id（`deepseek.com`/
   `opencode.ai`/`open.bigmodel.cn`），magpie CLI 的 provider id 只收小写字母/数字/
   横线——`provider set`（不存在）与 `provider add`（id 非法）两头失败，面板永远
   "来源注册失败，可刷新重试"。现在 CLI 前过 `provider_id_slug`（合法 id 恒等，
   账本无缝）。顺手：`run_magpie_cli` 错误带 stderr；`provider rm` 报 "no provider"
   视为已回收（曾每秒刷屏 dev.log）；过旧种子二进制拒绝 provider 时提示重装出厂
   引擎，不要求去下上游完整 magpie。
5. **来源模型清单 live 化**（`engine.rs`，同日）：旧注册把发现时的模型清单**钉死**
   （`models=`），中央中转（opencode.ai 免费池、openrouter `:free`）新模型永远
   进不来——grok 里只剩老快照。现在注册不带 `models=`（add 自动抓厂商 live
   列表），已钉住的来源经 `provider refresh` → `provider models <id> all` 迁移到
   全量 live 语义（**顺序不能反**：`all` 暴露的是最近一次抓取的清单；refresh
   失败保持旧列表）。手动面板刷新全量 force；引擎拉起等自动链路每来源 6h 一
   次（`maybe_refresh_source_live`，进程重启首轮必刷；2026-10-31 起失败退避 10min、
   注册链后台化——见「内存压力韧性批」）。语义均经本地假厂商服务
   实测（sandbox：钉死 add→refresh 不露新、no-picks add→live 全露、all 解钉）。

## 内存压力韧性批（2026-10-31：转录分页 / 落盘减压 / 启动解卡 / 关窗兜底）

**事故定调**：外部 llama 基准吃掉 ~110GB 内存 → 全机缺页风暴，ZCode/浏览器存活、
Marionette 前端失去响应（点新建对话、点关闭都没反应），Rust watchdog 全程 12s 心跳
健康、零 panic。**当晚实锤的第二个真凶见第 9 条：storage 锁被持锁跑 git 霸占**——
「点什么都没反应」是它，缺页风暴只是放大器。

**0.「没法新建对话」的真凶（当晚 CDP 实锤的根因链）**：`get_changed_files` 等命令
**持全局 storage 锁跑 git 子进程**，而 `output_with_kill_timeout` 是「先 try_wait 等
退出、退出后才读管道」——`git status --porcelain -uall` 在本仓输出 **69.7KB，刚好
超过 64KB OS 管道缓冲**，子进程写管道阻塞永不退出，父进程干等到 60s 超时杀进程，
**storage 锁全程被占**；前端 12s 一次的 git 轮询让它几乎永久饿死所有 storage 命令
（新建对话/会话列表/转录加载）。修法两层：① `output_with_kill_timeout` 双管道并发
排水（超时路径不 join 读线程——kill 只杀直接子进程，孙进程攥管道句柄，同步等会把
超时拖成等整棵进程树）；② git/交接类命令锁内只解析路径（复用 `project_root_of`），
子进程一律锁外跑。**新增加 storage 锁的命令时照这个形状写，别在锁内等任何子进程。**
连锁修复：`persistableEventsForSession` 的 map 每次重建 `{...event}` → append 快路径
的「前缀引用全等」判定永不成立 → 截断会话每次 flush 误触发 ensureFullTranscript
静默补头（`publish:false`）再清 olderHeads——哨兵消失、界面卡尾部。修法：WeakMap
引用缓存 + 补头 `publish:true` + olderHeads 走 ref+tick（异步派生展示态免疫并发
更新丢失）。

1. **转录尾部优先加载 + 向上翻页**：`load_transcript` 命令带可选 `tail`（App 用
   `TRANSCRIPT_TAIL_EVENTS=800`）；Rust `load_transcript_window`（storage.rs）tail/range
   两模式，只 parse 窗口内行、空行不计数；前端 `olderHeads`（App.tsx）记每会话截断
   起点，SessionView 顶部「加载更早」哨兵（`event-list__older`），前插后按
   scrollHeight delta 平移 scrollTop 保锚。**全量消费者红线**：编辑重发 / agent 交接 /
   fork / 撕窗合并 / 冷热淘汰一律走 `persistRailsNow`——它先 `ensureFullTranscript`
   补头再全量写；**rail 只装了尾部，直接 `writeTranscript` 会把磁盘上的历史头吃掉**。
   `repairInjectedLabels` 只处理打开的标签且 idle 推迟（曾经启动期串行全量加载）。
2. **流式落盘减压**：rails（useSessionRails.ts）`lastPersistedRef` 前缀**引用**比对 →
   纯追加走 `append_transcript_events`（JSONL 追加，不再每 450ms 全量序列化+整文件
   重写——24MB 转录在缺页风暴下每次重写都是秒级）；非纯追加全量写；事件 >3000 时
   debounce 升到 2s。append 失败自动退回全量。**新增直接写盘点必须过 persistRailsNow
   或 rails 的 armTranscriptTimer**，别绕过截断守卫。
3. **write_atomic 加固**（storage.rs）：进程级写锁——两个并发 write_atomic 共用同一
   个 `.json.tmp` 名字会互吞 rename（"os error 2" 实锤，且最终 rename 失败时原文件已
   被挪去 .bak、主路径缺失）+ 3 轮重试 + 兜底直写（弃原子性保数据）+ 失败还原 .bak。
   `append_transcript_file` 共用同一把锁。
4. **关窗兜底**（main.rs）：后台模式 CloseRequested 交给前端后启动 2s 看门狗
   （`arm_main_close_handoff_watchdog`）；前端 `handleCloseFromRust` **一进来就**
   `ack_main_close`（别等 retract 动画收完，否则慢一步 Rust 就把贴边窗整个 hide）；
   超时 Rust 兜底 hide——webview 级 `as_ref().hide()` 先行，与 shell_integration 交接
   的 `win.as_ref().show()` 成对（TrySuspend 白屏红线）。此前前端冻死时连 Alt+F4 都
   没人应答，窗口悬死。
5. **孤儿 magpie 收割**（engine.rs `reap_orphan_engines`，enable_pipeline 第 1 步）：
   toolhelp 快照 + 镜像路径在我们 `engine_dir` 下（含 `.old` 改名镜像与 bun 缓存）+
   父进程已死 → Terminate。**fail-open**：PID 复用只会「误判为活」从而跳过，绝不
   误杀。Job Object 创建失败补了 warn（原来静默）。
6. **cargo test 日志窜流已修**：debug_log 的 `log_path()` 在 `cfg!(test)` 下拒绝真实
   `~/.marionette/logs/dev.log`（格式化照跑、只断文件 sink）。**回归口径**：跑完
   cargo test，`grep -c "marionette_test\|9\.9\.9" dev.log` 零增长。
7. **启动链解卡**（0.5.4 用户机实测 start_acp_session→ready 58–60s，0.5.3 <3s）：
   `run_magpie_cli` 全线 10s 超时（`process_util::output_with_kill_timeout`，超时杀
   子进程）；注册/来源同步移出 enable 关键路径（`spawn_provider_registration` 后台
   线程，Running 状态先行、目录靠 drift 事件跟上）；**种子引擎短路**只挡 TUI/quota
   等完整 CLI——`engine/cli-absent.marker`：装内嵌种子落标记、GitHub 完整版摘标记、
   真实 CLI 被拒（stderr 含 "engine seed"）自学习补写；`provider`/`group`/`models`
   是种子自带命令，注册链照跑。注册账本 `save_registered_ledger` 落盘
   前去重排序（`opencode-go` 曾累积 41 份，存量脏账本下次保存自愈）；
   `maybe_refresh_source_live` 失败退避 10min（成功 6h）；菜单路径
   `sync_discovered_sources(false)` 不排队不强制（try-lock 让位），手动面板刷新才
   force。
8. **UI 心跳与周期 tick**：前端每 60s `pushDebug({source:"ui-heartbeat", …})`——下次
   事故 dev.log 直接可判「JS 活没活」（本轮事故只能靠推断，context scan 是事件驱动
   不是定时器）。`document.hidden` 时暂停 3s 终端轮询 / 1s live tick / 1s stats /
   12s git 扫描，可见即续（定时发送、挂起巡检等安全类 tick 不受影响）。

## 文档标签页（2026-11-17 并入 Surface）

.md/.markdown/.mdx/.txt 点击改开 **app 内 Document surface**：文档左、当前 Agent
对话右，与 Browser / Memo 共用标签和恢复；不进 session split tree，detached 窗与
右键菜单保留 OS 路线。改前记四条：

- **路由层是唯一的分流点**：`src/lib/openFile.ts`（`isDocPath` + `setDocTabOpener` /
  `openInDocTabIfEligible`）。四个调用点（LinkedText primaryAction、TurnDeliveryCard、
  ContextPanel、MemoBox）都**先照旧 resolve、非 missing 非 risky** 才进标签页——
  risky/missing 的老菜单流程一字不动。新增「可点文件」的 UI 时走同一个
  `openInDocTabIfEligible`，别绕过。opener 只在主窗注册（App 挂载 effect），
  detached 窗自动回落系统应用。
- **保存的 stale 是返回值不是错误**：`open_target.rs::save_doc_file` 带 mtime 乐观锁，
  冲突返回 `{saved:false, reason:"stale"}`，前端确认后 `force=true` 重试——
  与「拒绝是返回值」的权限语义同款，别把它改成 Err。read/save 都是纯 fs，
  **不许碰 storage 锁**。临时文件名带 pid（两个窗口不互吞 rename）。
- **DocNavContext 只在文档页提供**：文档内相对 `.md` 链接页内跳转靠
  `MarkdownBody` 的 `DocNavContext`（默认 null = 转录里的行为不变）；DocPage 拿
  文档所在目录做 cwd 去 resolve。给别的挂载点加页内导航时照这个 context 模式，
  不要在 MdLink 里写死调用方。
- **Document 是分屏树里的窗格标签（2026-11-18 改）**：`document:<绝对路径>` 进
  `PaneLeaf.tabIds`，与会话标签同树同拖拽；点开默认落在聚焦窗格内切标签。DocCompareLayout
  已删，不要把对照布局塞回 Document 页。文档标签可拖出主窗口成独立小窗，也可从独立小窗合并回主窗。
- **草稿跟随文档路径，不跟随组件实例**：切标签或暂时回对话会卸载 DocPage，内存草稿
  由 DocPage.tsx 的 path cache 恢复；保存成功/明确放弃/关闭标签才删。关闭有未保存
  内容的标签必须走 App 级确认，不能从公共 tab X 绕过。

## 内置浏览器标签（2026-10-31，批次 2）

`docs/plans/plan-browser-computer-use.md` §1 设计稿 + §6 落地偏差记录；行为描述在 `docs/CURRENT.md`。改前先记五条红线：

- **grant 检查只有一处**：读级全走 `browser::tool_read`、Control 级在
  `tools_mcp.rs` dispatch 的 action 分支——MCP 与工具栏共用 `set_grant`，
  **任何地方都不要再写第二套授权判断**。「拒绝是返回值不是报错」
  （`{"error":"browser_grant_required","note":…}`）。
- **resize hook 是生存条件**：wry 0.55.1 在任何 child webview drop 时无条件摘宿主
  窗口的 resize subclass——`surface::ensure_resize_hook`（SetWindowSubclass id
  0xC0DE）必须在第一个浏览器标签之前装上（`create_surface` 自保证，别绕开它建
  child webview）。**升级 vendor/wry 前先重测「开关浏览器标签后主窗 resize」**。
- **world/binding 名字保留 codeg**：`WORLD_NAME="codeg"`、`__codegSend`、
  `__codegAgent`——bundle 是上游 esbuild 压缩产物，改名 = 重放上游构建，不是 sed
  （`browser/js/VENDOR.md`）。aria 引擎升级照上游 `browser-agent/` 流程重出产物。
- **持 registry borrow 时绝不 CDP 等待**：`call_and_wait` 泵消息循环，泵期间任何
  标签生命周期事件都要能进 registry——所有入口先 clone `Rc<Surface>` 出借用再干慢活
  （`with_surface` 的形状）。wry WebView 非 Send：surface 只活在主线程，
  外部一律 `run_on_main_thread` + oneshot。
- **一次只允许一个 CDP 会话（`surface.rs` 的 `CdpLease` / `CDP_BUSY`）**：
  `call_and_wait` 等待时在泵消息循环，**第二个 CDP 调用挤进来会重入 WebView2 派发并
  永久冻住主线程**（2026-11-15 实测：两个标签同时 `debug_state` + `snapshot`，
  watchdog 报 `MAIN THREAD STALLED`，原始代码同样复现）。守卫是**进程级**的——
  按标签的版本挡不住跨标签那一对，而正是跨标签那一对冻的。新加发 CDP 的命令必须
  `CdpLease::take()`（`mod.rs` 里的诊断命令用 `surface::cdp_lease()`）；忙时返回
  「retry in a moment」这种可转述的值，别排队。
- **快照的 absent 哨兵不能当 JSON 解析**：引擎不在文档里时 world 回的是裸字符串
  `"absent"`（`agent::ENGINE_ABSENT`），`serde_json` 会在第 1 列就失败。`snapshot`
  先把答案读成 `WorldAnswer::{Absent,Json}` 再分支——旧实现直接 `from_str`，于是
  `absent` 永远走不到安装分支，`browser_snapshot` **每次必失败**（2026-11-15 修）。
  `act` 同理：没有快照时给出「先取快照」的答复。回归
  `cargo test --bin marionette browser`（`absent_sentinel_is_not_parsed_as_json` /
  `one_cdp_call_runs_at_a_time`）。
- **廉价页面向导在 `js/probe.js`，别往 `agent.bundle.js` 里加**（2026-11-15 借鉴
  Cloudflare kitesurf）：`browser_page_state`（url/title/readyState/滚动/视口 + DOM
  变更计数 `seq`，两次读数比较即知有没有变）、`browser_page_ready`（complete + 无待载
  图片 + 字体非 loading；骨架屏判据）、`browser_set_value`（按 ref 写控件：复选框走
  `click()` 让它自己的激活行为跑，input/textarea 走原生 value setter + input/change，
  `<select>` 按 value 或文本选中）。**写控件必须真触发页面监听器**——2026-11-15 用
  fixture 页实测 `listenerRan=true`（页面的 change 处理器把 `#out` 改写了）；只赋
  `checked` 不派发事件的写法会过值检查却静默失效。aria bundle 是 vendored esbuild
  产物（`js/VENDOR.md`），为加功能重出产物不划算，所以这部分留在自有脚本里、与
  helper 同 world 同文档起点注入。三个工具都走同一套 grant 与 `CdpLease`。
- **预热面已删（2026-11-06 懒建）**：曾用 `surface::prewarm`（存 `PREWARM_SURFACE`，
  首标签 `take_prewarmed` 认领——曾因泄进注册表出过幽灵「浏览器 1」，2026-11-01
  实锤）；后因常驻第二套 WebView2 进程组（估 70–130MB，没开过标签也在）整体移除，
  每个标签（含首个）都走 `create_surface` 直建。**任何 child webview 的创建只准在
  事件循环内的短路径**（见 plan-browser-computer-use.md §9 嵌套泵红线与 2026-11-06
  偏差记录）；CDP world 懒装到首次读取。若首标签冻死，回退 = setup 里恢复 prewarm。
- **工具通道 = localhost HTTP MCP**（`tools_mcp.rs`，tiny_http + 每会话 Bearer
  token，注入点在 `acp.rs` session/new 前、仅 supports_http 且 wire policy 放行）。
  zcode 只收 url 型所以这是唯一通道；新工具加 schema + dispatch 两处，别开新端口。
  always-approve 镜像只覆盖挂载过 Composer 的会话（后台会话出权限卡，安全方向），
  且只跳过 **agent 自开标签**的 Control 卡；用户自开标签必须由用户显式允许。

## 收纳盒强化 + Surface 进分屏（2026-11-18）

两件事一批落地：①收纳盒补齐 置顶/编辑/标签/全卡拖入输入框/输入框存盒；
②Browser/Document/Memo 并入会话分屏树（详见上一节），收纳盒与文档标签可撕独立小窗。
改前先记：

- **memos 数据层**：`MemoEntry` 加 `pinned: bool` / `tags: Vec<String>`（serde default，
  旧 index 免迁移）；`memo_update(id, patch)` **原地替换不重排**（编辑不改信息流顺序，
  别走 upsert 前插）；content 只许 text/link，编辑后 kind 随正文重判 link/text；标签
  清洗在 Rust（trim/去空/去重/≤24 字符/≤8 个）。置顶是**展示层**分组
  （`splitPinnedGroup`），index 顺序不动。
- **拖拽载荷是 JSON**：`MEMO_DRAG_TYPE` 载荷从裸 id 改 `{id, kind}`
  （`encodeMemoDrag`/`decodeMemoDrag`）；所有卡可拖，`text/plain`：file/image=path、
  text/link=正文。**Composer drop 必须先看自定义 type 再走路径启发式**——
  正文含 `/` 会被 `pathsFromDataTransfer` 误判成路径（verify 脚本钉着这个顺序）。
- **输入框存盒**：`saveDraftToMemo` 存草稿+图片附件的**副本**（不清空输入框），
  成功后 App bump `memoRevision`，打开中的 MemoBox 靠 `revision` prop 重拉。
- **surface 树语义**：打开 = `addTabToPane(聚焦窗格)`（用户定案「窗格内切标签」，
  不自动分屏）；`openSession`/`closeSessionTab`/拖拽的树升级判据是
  `leafCount>1 || openTabIds.some(isSurfaceTabId)`——单叶+surface 已是真树，
  `migrateFromFlat` 会抹掉 surface 标签（单叶同步 effect 已加同款守卫）。
  关掉最后一个会话但还有 surface 标签 ≠ 空树，不建占位对话。
- **撕窗（memo/doc）**：拖出主窗口 → `openDetachedSurfaceWindow`（label
  `detached-surface-memo`/`detached-surface-doc-<hash>`，URL `?detachedSurface=…`）；
  壳走 `App()` 顶层分发（`DetachedSurfaceShell`，无会话加载/无 ACP/无转录）；
  合并回走 `marionette-merge-back` 的 `surface` 载重分支。**browser 不可撕**
  （child WebView 钉在主窗）——detach 一律 cancel。`sessionIdFromDetachedLabel`
  对 `detached-surface-*` 返回 null（surface 壳不持有会话）。
- **回归**：`cargo test --bin marionette memos` + `npx tsx scripts/verify-memo-box.mts`
  （标签筛选纯函数/拖拽契约/存盒入口）+ `npx tsx scripts/verify-split-workspace.mts`
  （tab 编解码/openSessionIds 过滤/纯 surface 树/恢复闸门）。

## 标签右键菜单（2026-12-12）

标签行与分组头右键出菜单（浏览器式）。单个标签：关闭本标签 / 关闭其它标签（只限本组）/
关闭整个组 / 在右侧打开 / 在下方打开 / 在新窗口打开；分组头：关闭整个组 / 折叠或展开。
整页伪标签（圆桌 / 用量 / 改动）与收纳盒 / 文档 / 浏览器页各有自己的行。改前先记：

- **行计划是纯函数**：`src/lib/tabMenu.ts`（`tabMenuRows` / `groupMenuRows` /
  `closeOthersIds`）只产出 `{id, danger, separatorBefore}`，`SessionTabs` 负责翻译成
  文案与动作。改行的增删/排序/危险色/分隔线 = 改这个文件 + `verify-tab-menu.mts`，
  别在组件里写条件分支。回归：`npx tsx scripts/verify-tab-menu.mts`。
- **「关闭其它标签」绝不跨组**：它只关当前命名分组（项目 / 聊天 / 其它 / 浏览器）里的
  其它标签。标签条上还有整页伪标签与别的项目的对话，一次点击不能把它们卷走。
  surface / flat 组（无组头）与未分组标签不提供这一行。
- **批量关闭只有一处实现**：`App.tsx::closeStripTabs`（经 `onCloseTabs` 传给标签条）。
  它把会话标签推进 Ctrl+Shift+T 历史、对文档做 `discardDocDraft` 并清 dirty、
  浏览器页交给 `browser_close_tab`（后端事件随后对账删树标签）、其余一次 `closeTabs`
  提交；树被关空时按与单标签关闭相同的规则建占位对话。**有未保存草稿的文档
  不在这里静默关**——保留页面并走原有的放弃确认。
- **菜单材质只有一套**：`components/SplitBesideMenu.tsx` 的 `TabMenu`（`.split-beside-menu`
  + `is-danger` 行），沿用标签右键原有的浮层；不要再造第二套 context menu 组件或
  另一套危险色（`--red`）。分组头的左键仍是折叠/展开，右键才是菜单。
- **折叠中的组也能关**（组头右键）；展开时组头菜单第二行是「折叠分组」。两行的输出
  顺序与 `separatorBefore` 被 `verify-tab-menu.mts` 钉着。

## 标签分组的折叠不变量（2026-12-14）

**折叠可以收起别的组，永远不能把当前标签藏起来——而且这件事只能是「画出来的」，
不能靠改状态改出来。** 2026-12-14 一天出过两次事故：

1. 新建一个项目会话后顶部标签条看不到、也选不中它——单叶树从平铺列表重建时丢了折叠
   清单，标签条却把「清单变空」当成「没收到」，本地旧折叠（正好包着新会话所在的项目组）
   一直留着。
2. 照 1 的修法加了「active 换人就展开它的组」的**写回**之后，点标签就开始来回闪：一次
   点击既展开一个组、溢出策略又立刻折起一个组，标签条在指针底下重排，看着就是抖个不停。

现行五条红线：

- **当前标签所在的组是「渲染期派生」的，绝不写回**：`SessionTabs` 用
  `withoutActiveGroup(localCollapsed, groups, activeStripTabId)` 算出真正绘制的折叠集
  （`collapsedSet`），组头、键盘顺序、估计宽度全看这一份。别再加「active 变了就
  `updateCollapsed`」的 effect——写回就是第二个写者，和溢出策略会互相追。
- **面板的折叠清单是唯一真相，采纳时不写回**：只在 `collapsedKey !== localCollapsed.join("|")`
  时 `setLocalCollapsed(collapsedGroups ?? [])`。**空清单也要采纳**（单叶树重建会丢折叠），
  但采纳里不许调 `onCollapsedGroupsChange`。`localCollapsed` 只是点击的乐观镜像。
- **溢出时谁让位、什么时候折（2026-12-16 重做）**：宽度是 CSS 的事——每组一个 inline-grid，
  列由 `--tab-cols` 给（普通标签缩到 80px、当前标签 120px、组名 58px），所有组一起缩，折着的组
  最后缩，单个标签上限 220px；缩到底还放不下才横向滚动，两端淡出（`data-cut-left/right`）。
  折组只由 `foldPass` 触发：**指针在标签条上时绝不折、切标签的那次提交绝不折**，指针离开或
  条宽变化后再算一次。别在组件里另写一套宽度估算。
- **折叠清单的写入只有两个来源**：用户点组头、溢出策略自己折。写入走
  `App.tsx::applyPaneCollapsedGroups`（只动树上的折叠字段），**不要走 `commitSplit`**：
  标签条可能在「新会话刚进平铺列表、树还没同步」的同一次提交里发这次写入，
  `commitSplit` 会用旧树覆盖 `openSessionIds`，新会话直接消失。点当前标签所在组的组头
  是空操作（折了也画不出来，只会留个到你离开才生效的折叠）。
- **单叶树从平铺列表重建（`migrateFromFlat`）时把 `leaf.collapsedGroups` 带过去**，否则
  每次开关会话折叠都清零。**新会话入口的树判定统一为 `leafCount > 1 || 任意 surface tab`**
  （`createSessionForProject` 2026-12-14 补上后者）。

回归：`npx tsx scripts/verify-tab-groups.mts`（含 `withoutActiveGroup` 的展开断言）。

## 浏览器窗格标签（2026-11-17 P1–P4；2026-11-18 起为分屏树窗格标签；2026-12-08 起浏览器是标签组）

Browser / Document / Memo 不再有独立布局组件（`SurfaceWorkspace` 已删）：三者是
分屏树里的窗格标签，点开默认在聚焦窗格内切标签，可拖拽分屏/上下分/跨窗格移动，
与会话标签同一套管线。**Browser 是固定的「浏览器」组**：每个网页是一个一等 tab
（`browser:<pageId>`，`splitTabKind` → `"browser"`），组头在 `tabGroups.ts`
（`BROWSER_GROUP_KEY`，可折叠/拖动/自动折叠）；旧的单例 `"browser"` 只留给旧快照，
冷启动照样丢弃。Document 是 `"document:<路径>"`、Memo 是 `"memo"`。

- **状态模型**：surface 的存在性与 `memoActive` / `browserActive` / `activeDocPath` 全部**从树派生**
  （聚焦窗格的 activeTabId 经 `splitTabKind` 判别），**不要重新引入平行的布尔
  state**。`memoOpen = openTabIds(tree).includes("memo")`；`docTabs` 只管标题与 dirty，
  `browserTabs` 是后端页列表（标题/状态/授权/最近使用），树是页 tab 的存在性。
  `commitSplit` 焦点推送只认 session 种类（`focusedSessionTabIndex`），surface 聚焦保持
  上一会话的 ACP 管道不动。页面 id 永远不会污染 `currentSessionId`。
- **页 tab 规则（2026-12-08）**：`SessionTabs` 的 `browserPages` 每页一张 chip（Globe +
  标题 + 状态/grant/pin），`BrowserPage` 单页化（`tab` prop，无内部页签条），地址栏右侧
  菜单承担固定/转为我的/关闭，`+` 新建页。页 tab 可拖拽分屏/跨窗格（走 surface 协议），
  不可撕独立窗；× / 中键 / Ctrl+W 都只调 `browserCloseTab(pageId)`，树 tab 由
  `marionette-browser-tabs` 事件对账删除（最后一页关掉组消失；树全空才建占位对话）。
  组内顺序 = 树内插入顺序；物化时先按后端列表 `addTabToPane(..., {activate:false})` 补齐。
- **物化规则**：显式手势（链接、Ctrl K、handoff、dev server `workspace`、点页 tab）→
  `activateBrowserPage(pageId)`：在目标窗格补齐组内所有现存页并激活目标页。组**已存在**
  时，agent 新开的后台页静默插进宿主窗格、不激活、不改焦点；组**不存在**时后台页只留在
  后端 `browserTabs`，不物化（`display` 仍是打开时的一次性指令，不是持久可见性）。
  idle 清理的 keep 集是**所有窗格当前 active 的浏览器页**（`visibleBrowserPageIdsRef`）。
- **标签生命周期**：Agent 可给 `browser_open_tab` 传稳定 `id`（小写 slug）；同名再次打开返回
  现有 tab。`pinned` / `chosenId` / claimed 用户 tab 不参加 idle cleanup；pinned 和 user-owned
  也不能被 Agent close 或会话删除。用户切 tab、导航、分享必须 touch `lastUsedAtMs`。自动清理只
  接受普通 Agent tab，busy / waiting_user / handoff / 当前可见一律跳过。
- **只做内置开发浏览器**：Chrome/Edge 扩展、relay、配对、外部 MCP 浏览器连接和个人生活助手
  都不是 Marionette 范围。用户需要 Agent 使用自己的日常浏览器时自行安装 browse。产品里不加入
  “连接我的浏览器”假入口，也不探测或导入用户已安装的 browse relay/tab。底层 Agent 自己加载
  全局 MCP 属于外部能力，不进入 Browser 窗格标签，也不作为产品支持承诺。边界见
  plan-browser-scope.md。
- **共同标签必须在原生 host 外**：顶部 Browser / Document / Memo 标签条是 DOM，
  BrowserPage 的 child WebView2 host 在它下方；不要把标签塞进 host 或让 native webview
  覆盖标签。拖任何标签时把 BrowserPage 的 `visible` 暂时置 false（child WebView 会盖住
  DOM 幽灵/落点，也会抢 native hit test），放下或取消后恢复。页 tab 不经过原生 host：
  它们就在 DOM 标签条里，组内顺序随树。
- **打开不是抢工作区授权**：`browser_open_tab` 默认 `background`，fresh tab 只有
  `display:"workspace"` 才激活 surface，而且只有用户明确要求查看/操作页面时才能传。
  Agent 自己起 localhost / dev server 不等于获得 workspace 权限，预览默认留后台。
  Dev server 只扫运行中 ACP terminal 的 bounded tail（64KB），去 ANSI、限 loopback、
  TCP probe 后按 `open/off/notify` 偏好处理（**默认 notify，必须显式 opt in**）；
  禁止仅按 localhost 字符串切界面。地址栏 `localhost:port` 无 scheme 走 http，
  `http://localhost` 导航改写 `127.0.0.1`（WebView2 先连 `::1`）；`file:///…` 与可粘贴的
  绝对 Windows 文件路径直接按本地文件打开，绝不补 `https://`。本地文件 grant 按规范化 file URL
  （去掉 query/hash）隔离，切换到另一个本地文件不能沿用上一文件的分享权限。
- **状态与清理**：Agent tab 带 `ownerSessionId`、并发 `busy` 计数、
  `idle/running/waiting_user/failed` 和 `lastUsedAtMs`。删除会话/项目关闭其 owned tabs；
  用户自开 tab 不按 owner 清理。状态文字遵守极简 HUD，不用状态圆点。
- **handoff**：`browser_handoff` 在 Rust 阻塞等待 Continue / Deny / timeout；事件必须
  切到来源会话和来源 tab、打开 Browser surface、发通知，并在页面与 host 之间显示提示。
  Continue 才放行；Deny/timeout 是工具返回值，不伪造成功。
- **恢复与快捷键**：surface 标签位置随 `splitLayout` 序列化恢复，恢复闸门是
  `deserialize` 的 `isKnownTab` 谓词（memo 看快照、document 看存在、**browser 恒拒**）。
  Browser URL / 活动 tab 不再入快照；旧 `surface.browserTabs`、`activeBrowserIndex`、
  `active.kind="browser"` 只兼容读取为 inert，冷启动绝不创建或激活 child WebView2。
  开发预览自动打开只能在用户显式 opt in 后发生，且必须等 backend tab event 确认创建成功
  再切 surface。Ctrl+W / Ctrl+Tab / Ctrl+1..9 统一操作聚焦窗格的标签序列（会话与 surface
  混排，`selectTabById` 分流），整页接管（圆桌/用量/改动）仍优先响应。
- **ContextPanel 与焦点**：surface 不再自动收起 ContextPanel（2026-11-18 随 SurfaceWorkspace
  退役移除）；BrowserPage embedded Esc 只在 target 属于浏览器根节点时生效。Composer /
  权限 / 文档 / Memo 的 Esc 不得被抢。

回归：`npm run build`、`verify-workspace-surface.mts`、`verify-dev-server.mts`、
`verify-ui-restore.mts`、`cargo check`、`cargo test --bin marionette browser`。

## 浏览器元素批注（2026-11-17，DevTools 式拾取 + 框选）

浏览器工具栏十字准星 → 页内拾取（悬停高亮/点击拾取、框选拖拽）→ 批注抽屉
（`.browser-page__picker`，截图缩略 + 逐条批注）→「发给对话」**预填 composer**（不自动
发送）+ 元素/区域截图走附件管线。普通窗口右侧 Composer 已同屏；发送成功后只清批注草稿。
改前先记六条：

- **模块**：`browser/pick.rs`（表达式构建器，probe.rs 同款：全 serde_json 禁拼接）+
  `browser/js/picker.js`（自有脚本，probe.js 同款自装 IIFE，**每个 eval 内联整份脚本 +
  三元守卫**，因为 addScriptToEvaluateOnNewDocument 只管未来文档）。覆盖层全部在
  **closed Shadow DOM**（页面 CSS 伤不到）。拾取期间 host 是 `pointer-events:auto!important`
  的全屏命中层，底层元素只做同步 `elementFromPoint`，页面控件永远不会收到 activation；
  所有指针/键盘入口都拒收 `isTrusted=false`，页面不能用合成事件伪造批注。
- **node→ref 反向映射只有一条路**：读元素上的 `_ariaRef` expando（bundle 在同 world
  里缓存的）+ 公开 `elementForRef(gen, ref) === el` 校验。bundle 不暴露反向 API，
  **别给 bundle 加函数**（vendored 产物，改 = 重放上游构建）。
- **generation 必须用快照返回的四段串**（`GENERATION.seq.hostGen.navEpoch`）原样传给
  `resolveRefs`/`elementForRef`——host 的 epoch 是两段，混用全拒。`pick_resolve` 每次
  发送**只拍一张快照**（120K chars，树丢弃只为 ref 表重建），不按 pick 逐个拍。
- **`on_cdp_event` 永远零 CDP**（事件可能在别的调用的 pump 里触发）：pick、标题、
  SPA route 都只更新内存 + emit。真实 document 变化走 `Page.frameNavigated`；helper
  `nav-state` 只分类 title/route，禁止在事件里 `call_and_wait`（曾会绕过 CdpLease
  重新引入 WebView2 嵌套 pump）。pick 只 parse + 存 payload（VecDeque，24 上限）+ emit
  `marionette-browser-pick`。裁剪（`browser_pick_finalize`：captureHide →
  captureScreenshot → captureRestore 三步一个租约，rect×dpr 本地裁剪）与 ref 解析
  （`browser_pick_resolve`）全是前端驱动的命令，租约照取。
- **pick 四命令是 UI 路径，不加 grant**——grant 只挡 agent 工具调用
  （`tool_read`/`control_gate` 一处原则不动）；本批**没有**新增任何 agent 工具，
  批注 prompt 让 agent 用现有 browser_snapshot/click/set_value。
- **前端**：抽屉在 bar 与 host 之间（压矮 host，ResizeObserver 自动重同步 bounds）；
  拾取状态提升到 App，BrowserPage 卸载只停 picker、不丢草稿。document nav 清 payload；
  SPA URL 变化只移 epoch + 停 picker，title 变化只更新标题。`browser_pick_clear` 在
  发送/清空后同时清 Rust 和页面元素表。截图由 Rust 落到 clipboard 目录，前端只留
  小缩略图 + path；`sendBrowserPicksToChat` 成功后才清草稿，失败保留。普通窗口不关 `browserActive`（右栏直接看草稿）。
- **提示词安全**：页面文字、selector、区域元素全部标为不可信数据；URL 先剥离
  user/password、secret query/hash、JWT/高熵 path segment。混批按页面分组；单批上限
  24，前端、页面脚本、Rust ring 三处一致。
- **命中深度**：open Shadow DOM 与同源 iframe 递归命中，坐标经 `viewportRect`
  折回首层；跨域 frame 只能选顶层 iframe，区域扫描把它标成不完整。
- 回归：`cargo test --bin marionette browser` +
  `npx tsx scripts/verify-browser-pick.mts`（prompt 安全/URL 脱敏/多页分组/输入屏障）+
  `npx tsc --noEmit` + `npx tsx scripts/verify-workspace-surface.mts`；真机手册见
  docs/CURRENT.md 浏览器节。

## 浏览器 ref lease 与 browser_help（2026-11-18，ego-lite M0/M1）

调研文档集 `docs/research/ego-lite/`（ego-lite v2.2.1）的第一批落地。改浏览器工具前先记五条：

- **act 不再推进 generation**（`surface.rs`）：页内 engine 的 `refsToken` 只被
  新 snapshot 改写，host 的旧 per-action bump 从不产生真实失效（host 也不校验
  模型传入的串）——一张 snapshot 的 generation 覆盖任意多个连续动作。每次
  snapshot（含 `pick_resolve` 的隐藏重拍）照旧 bump。回退开关
  `MARIONETTE_BROWSER_REF_LEASE=0` 精确恢复旧行为（bump、无短路、无注记）。
- **lease 只判死不判活**（`browser/ref_lease.rs`，纯逻辑）：host 只对**亲眼所见的
  死亡**短路应答（`document_navigation` / `route_navigation` /
  `user_annotation` / `stale_answer` / `superseded_by_snapshot`，不打 CDP、带真
  reason）；除此之外——包括「lease 看着是活的」——一律交页内 `refsAreCurrent`
  六重校验裁决（token/URL/history/popstate·hash 计数/navigation entry/connected）。
  **别给 lease 加 is_valid 判定**：那会在 lease 与页内状态失同步时产生假阳性。
  死因记忆只有一代深（superseded 单条），更早的 token 是页内的事。
- **成功响应回显 `generation` + `generationStillValid: true`**（`ref_lease::note_action`
  同时维护 lease）；stale 应答会把 lease 标死（stale_answer）。`browser_set_value`
  与 act 走同一套短路 + 注记。
- **pick_resolve 会顶掉 agent 的 refs**：用户批注流的隐藏全量 snapshot 换掉整个
  refs 表——lease 以 `user_annotation` 收养新 token，agent 旧 token 的下一次动作
  短路回真原因（否则页内会给误导性的 "cut by truncation" 文案）。
- **browser_help 是 meta 工具（无 grant），内容从 `tool_schemas()` 生成**——单一
  真源，工具清单/description/参数表全来自 schema 表；topic 八个
  （overview/refs/snapshot/actions/tabs/handoff/waits/batch），新增工具必须带
  topic（或明确缓办），`help_covers_every_browser_tool_and_names_no_ghosts`
  双向钉死（help 不列不存在的工具、不提不存在的工具名）。
- **batch 红线（`browser/batch.rs`，2026-11-18 M2）**：封闭 op 集 + 每字段白名单
  （未知 op/字段 = schema 错误，没有任何 shell/evaluate 出口）；≤32 步；
  **snapshot 只能做最后一步**（换 ref 表，后继 ref 步必死）；每个 Control 步照走
  `control_gate`（一处原则不动），**权限拒绝永远停批**——不受 stopOnError 影响；
  权限等待**冻结批预算**（saturating_duration_since + 恢复）；审计一行一步落
  `browser-batch`。
- **waits 红线（2026-11-18 M3）**：轮询睡在 MCP worker 线程（`poll_until`），
  **绝不睡主线程**、绝不持 CdpLease 睡——每拍一次短 eval，进程级 lease 在两次
  轮询之间放行其它 tab；等待必有硬 deadline（15s/30s 上限）；超时返回观察结果
  （`not_found`/`timeout` + lastState），不是盲目重试信号。
- **dialog 红线（2026-11-18 M3）**：`Page.javascriptDialogOpening` 事件分支零 CDP
  （只镜像进 `Surface.dialog`）；dialog 打开时**所有 renderer-bound eval 在
  `evaluate_in_world_raw` 入口快速失败 `dialog_blocked`**（被阻塞 renderer 上的
  eval 会挂死在进程级 lease 里——这是唯一允许挂着 lease 等页面的事件，绝不允许
  它发生）；`browser_dialog` 走 `Page.handleJavaScriptDialog`（浏览器进程级），
  **永不自动应答**，`present:false` 诚实回报并自愈清镜像；navigation 清镜像。
- **快照只覆盖主 frame**（2026-11-18 静态实锤：bundle 无 `contentDocument`/
  `contentWindow`）；same-origin frame 快照补齐与 OOPIF/download/popup 被
  vendored engine 与真机实验门槛阻塞，见 docs/research/ego-lite/README.md 偏差
  记录——**别在 host 侧造跨 frame 的 ref 魔法**。fixture 集
  `tools/browser-fixtures/`（10 页）+ `tools/serve-browser-fixtures.mjs`。
- 回归：`npx tsx scripts/verify-browser-refs.mts`（源码钉死：bump 只在守卫内、
  两个 navigation 钩子、描述指引、**bundle 五重校验仍在**——升级 agent.bundle.js
  前必跑；M2/M3 加钉 batch 上限/terminal snapshot、轮询线程归属、dialog 门控与
  自愈、fixtures 存在）+ `cargo test --bin marionette browser tools_mcp`；真机
  手工清单在 docs/CURRENT.md 浏览器节（fixture server 一条命令拉起）。

## Computer Use（2026-10-31，批次 3）

`docs/plans/plan-browser-computer-use.md` §2 设计 + §7 落地偏差；行为在 `docs/CURRENT.md`。红线：

- **封闭 Op 集**：主进程→helper 只有 `computer/protocol.rs` 那 8 个 op；helper→driver
  的工具名硬编码在 `helper.rs::driver_call` 与各 op 里——**任何地方不得把 agent 给的
  字符串透传成 driver 工具名**（driver 原生广告杀进程/录输入回放等几十个工具）。
- **exe SHA 每次启动前校验**（helper.rs DriverProc::spawn）：装完校验挡不住之后被
  agent 换文件。升级 driver = 改 `computer/driver.rs` 的 pin 常量重审。
  **zip 是 6 文件整包**（UIA provider/SDK dll/node runtime 必需），解压用系统 tar。
- **grant 检查只有一处**：`computer/mod.rs` 的 `ensure_read`/`ensure_control`（读/
  操作各一道；always-approve、Codex `agent-full-access`、Claude `bypassPermissions`/
  `dontAsk` 自动放行；卡内「记住」由 Rust 回调写 exact target；MCP dispatch 只调它们，**别写第二套**。
- **自己的窗口/黑名单永不共享**：`win.rs::is_own_image`（镜像路径 + marionette.exe
  名兜底防 dev/正式版并装）+ `keys.rs::DEFAULT_BLOCKLIST`（系统设置/凭据 UI/密码
  管理器族），list 与 share 两处都过；全权模式可自动放行单次操作，但不为它们写持久 grant，权限卡也不显示 remember。
- **按键白名单在 `keys.rs`**（表驱动测试）：粘贴拒绝 + 「agent 自写剪贴板且序列号
  未变」例外（`GetClipboardSequenceNumber`）；桌面和弦（Win*/Alt+Tab/Ctrl+Esc/
  Ctrl+Alt+*）App 级不放；Win+L/Win+Tab/Ctrl+Alt+Del 任何级不放。
- **helper = 主 exe 参数分支**（main.rs 顶部，单实例锁之前）；helper 死循环 =
  stdin 关闭（Marionette 死 → helper 退 → driver 被 Drop 杀）。
  **锁红线**：`HelperIo`（writer+pending）是独立 `Arc<Mutex>`——等应答的请求方
  绝不持有 STATE 锁，读线程路由只碰 IO 锁（2026-11-01 自锁实锤：
  「helper did not answer configure in time」）。已安装的 `install` 早退也必须
  emit "installed"；`computer_list_shareable` 的列表失败降级为 `helperError`，
  **永不误报未安装**。
- 未开的面（协议有、UI/检查没接，做之前重读 plan §7）：App/Screen 共享范围（整屏
  必须连 paint_over 一起做）、指示条 overlay、foreground 交付、verify/launch_app/
  hold_key/invoke_menu/set_window_frame 工具。

## 共通插件层（2026-11-05 落地；2026-11-06 收口）

安装一次、**所有 agent 生效**的插件层（设计稿 `docs/plans/plan-plugin-layer.md`，行为在
`docs/CURRENT.md`）。改前先记五条红线：

- **不写任何 agent 自有配置**：扇出写回（codeg 路线，`commands/mcp.rs` 1 万行
  per-agent 特判）已被设计稿明确推翻；共通性来自把插件**归一成 url 型条目**挂在
  `tools_mcp` 的 localhost server（`/mcp/p/<id>` 路由）——那是一条已被全 adapter
  （含只收 url 型的 zcode）实测的通道。插件条目形状必须与
  `tools_mcp::session_entry` 同形（`name/url/headers{Authorization}/type:"http"`）。
- **密钥不外流**：插件 env/header 值永不进 debug_log（只记方法名/计数）、永不进
  url 型注入条目——agent 唯一可见凭据是 loopback 会话 token。stdio 回退条目（给
  不支持 http 的 agent）含 env 值，与 stdio 借贷同姿态，别「顺手脱敏」破坏它。
- **`plugin_host::release_session` 两个挂点成对**：`AcpService::stop()` 与
  `read_stdout` 的 EOF teardown（agent 自崩路径）——漏任何一个都会漏杀该会话的
  插件子进程。禁用/卸载走 `kill_plugin` 跨会话杀。
- **持 `CHILDREN` 锁绝不等待子进程**（HelperIo 自锁教训）：`resolve_spawn_command`
  （含 where.exe，秒级）与一切 request 等待都在锁外；锁内只查表/插入。
- **插件的 JSON-RPC error 原样透传**（那是插件自己的应答）；只有宿主侧失败
  （spawn/超时/进程退出）才编 -32000。child→agent 的 server 主动请求
  （sampling/roots）一律回 -32601，agent 在 HTTP 请求边界后面没法应答。

登记处 `~/.marionette/plugins/index.json`（`plugins.rs`，fail-open 读 + 原子写 +
损坏留档 `.corrupt-{ts}`；`load_at/save_at` 收 `&Path`，测试零全局 override）；
`plugin_host.rs` 的 stdio 子进程按会话懒起（`resolve_spawn_command` 解 npx/.cmd、
CREATE_NO_WINDOW、Job Object kill-on-close）、懒握手（agent 的 initialize 原样
转发）；http 插件纯中继（远端 `Mcp-Session-Id` 宿主代持，`Accept:
application/json`——流式 only 的服务要响亮失败）。全局 skills 目录
`~/.marionette/plugins/skills/`（default-on prompt 借贷）。`zcode_mcp_bridge`
原样保留服务旧借贷，插件层不碰它。回归：`cargo test --bin marionette plugins
plugin_host tools_mcp zcode_mcp_bridge` + `npx tsc --noEmit`。

**设置 IA（2026-12-08）**：三套东西分开，设置 →「扩展」组三个入口：
`MCP`（各 Agent 自己配置的全局 MCP 清单 + 全局借出总闸）、`技能`（全局
`plugins/skills`）、`插件`（本层，装一次全 agent）。`SettingsSection` 的 `plugins`
仍指插件层，新增 `mcp` / `skills`。右栏「共享」= **项目上下文**（MCP 服务 + 技能）
+ **独立插件卡**（只放插件，不再捆技能）+ 记忆 + 交接；全局技能只在设置 › 技能。
Ctrl K「插件」仍切到共享标签并滚到插件卡（`marionette:reveal-plugins` 保留）。
右栏插件卡与设置 › 插件是**同一个 `UniversalPluginsSection`**，两侧用
`marionette:plugins-changed` 事件互相重拉（组件只在挂载时取数，不加事件会显示旧列表）；
技能增删/停用发 `marionette:project-context-changed`，App 重扫当前项目。
**别把 MCP 页做成安装器**——跨 Agent 安装的入口是插件层；MCP 页只负责让用户看见
Unity/Photoshop 这类原生 server 在不在、由谁加载。

**MCP 全局开关（2026-12-08）**：MCP 页每行开关 = **借出总闸**，存
`~/.marionette/mcp-prefs.json`（`disabled: [id]`，fail-open 读）。关 = Marionette
不再把它借给任何 Agent，但配置它的 Agent 仍从自己配置加载，**绝不写 agent 配置**。
`scan(project_root)` 会过滤 disabled（右栏项目清单与 `mcp_payload_for_agent` 都看不
到它）；设置页走**不过滤**的 `scan_global()` 才能显示并重新打开。测试期
`disabled_mcp_ids_for_runtime()` 恒空，cargo test 不读真实 prefs。

**2026-11-06 收口**：右栏「DeepSeek Harness」插件块整体删除（前端
`PluginsSection.tsx`/`pluginBadges.ts`/`api.ts` 三函数 + Rust `dsh_plugins.rs`
及其命令——**别把它加回来**，统一入口是右栏独立插件卡 + 设置 › 扩展 › 插件，2026-12-08 起两处共用同一个 `UniversalPluginsSection`）；**技能可从界面装**
（`UniversalSkillsSection`：`pick_folder` → `skill_install` 复制整树进
`plugins/skills/<id>/`，登记处就是目录、不进 index.json；**全局停用 = 目录内
`.disabled` 标记文件**，`context_inventory::scan_skills_dir` 跳过带标记目录，
「项目上下文→技能」与注入同步消失——别给 index.json 加技能记录类）。Ctrl K
「插件」派发 `marionette:reveal-plugins`（ContextPanel 切共享标签再滚到插件卡；
卡片在折叠区，直接 scrollTo 会落空）。dsh 跨用桥与 spawn 链不动。

## DeepSeek Harness 接入（@openma/deepseek-harness-acp，2026-10-19 起）

Marionette 的 DSH agent 走 `@openma/deepseek-harness-acp`（bin `dsh-acp`），不再用停更的社区适配器
`deepseek-acp`（xintaofei，0.9.0，2026-09-10 停更）。要点：

- **安装**：`install.package = @openma/deepseek-harness-acp` + 依赖 `@deepseek-ai/dsh`（引擎，
  与 codex-acp/@openai/codex 同款「适配器 + 引擎」模式）。Node ≥ 22.15。
- **spawn 环境两件事**（`acp.rs` 的 DSH 分支）：
  1. `DSH_ACP_HOST` = 全局 `@deepseek-ai/dsh` 包目录（`dsh_runtime_dir()`：从 PATH 上的 `dsh`
     启动器旁推 `<prefix>/node_modules/@deepseek-ai/dsh`，再兜底 `%APPDATA%\npm` 布局）。
     **不要让适配器落回自带 runtime**：首启会把带符号链接的 tar 解压到 `%LOCALAPPDATA%\dsh-acp`，
     普通 Windows（无开发者模式）建符号链接直接 EPERM 崩（实测 2026-10-19，dsh-acp 0.4.39；
     openma CI 的 windows-latest 开着开发者模式，所以上游测不出来）。用户自设
     `DSH_ACP_HOST`/`DSH_PATH` 时尊重不覆盖。
  2. `DSH_SESSION_ROOT` = `$DSH_HOME/sessions`：standalone 默认是 `~/.dsh-acp/sessions`，
     不指过去会和 dsh web、Marionette 的会话导入（`parsers/deepseek.rs`）分家。
- **登录**：`dsh-acp login`（独立控制台窗口跑交互输入）；凭据仍落 `~/.dsh/.credentials.yaml`，
  或 `DEEPSEEK_API_KEY` env（`acp.rs` 会从 OpenCode auth.json 兜底注入）。
- **模型目录 / 推理档位**：适配器从**运行中的组合**出 live catalog（Web UI 里加的第三方 provider
  立即出现，id 稳定为 `provider::model`），effort（off/low/high/max）是独立 configOption。
  旧的「settings.yaml 桥接」hack（`dsh_settings.rs`，724 行）已整体删除；「pi-ai 路由模型丢失」
  「无推理档位」两个老问题随换适配器消失——DSH 0.2.x 把设置搬进 profile patch 的历史背景
  见 git 历史（本次提交前的 AGENTS.md）。
- **跨用桥（2026-10-20，`dsh_bridge.rs`）**：spawn 时把 llm-pi-ai 托管路由 `marionette`
  （openai-completions → 引擎 `/v1`）写进 **`~/.dsh/cordis.patch.yml`**（standalone dsh-acp 组装的
  home 层；settings.yaml / `profiles/acp/` 它**都不加载**——`settings` 行在无 profileContext 时
  disabled），令牌常量 `magpie` 同步进 `.credentials.yaml` refs + spawn env（解析顺序 env → 文件）。
  文本外科手术合并（home patch 允许 `!!js`，禁 serde_yaml 整档重写）、幂等、引擎停用即移除。
  每个模型带引擎目录的 `contextWindow`/`maxTokens`（`engine::catalog_direct_entries()`，引擎
  `/v1/models` 的 `context_window`/`max_output_tokens`）——**不写的话 dsh-llm-pi-ai 对所有
  marionette 路由模型落 `DEFAULT_CONTEXT_WINDOW = 262144`（256K）兜底**，1M 的 DeepSeek 会
  被显示成 256K、自动压缩阈值跟着错（2026-10-21 实测修复）。
  能看图的模型再补 `input: [text, image]`（`CatalogModelRow.images`，引擎 `modalities.input`）：
  **不写就是 pi-ai 默认 `[text]`，DSH 会把附图换成「image omitted because this model accepts
  text only」占位文本**，图根本不出适配器（2026-10-21 实弹复验，见 §8.6）。
  模型 id 广告为 `marionette::provider/model`（首个 `::` 切分，斜杠安全）。定稿与探针记录：
  `docs/research/research-dsh-cross-use.md` §8。

**NDJSON 探针**（不起 GUI 直接问适配器）：`spawn dsh-acp`（记得设 `DSH_ACP_HOST` 或会踩上面的
符号链接坑），stdin 依次发 `initialize`（`protocolVersion: 1`）和 `session/new`（`cwd` 必须是
绝对路径、`mcpServers: []`），读 `id=2` 应答里的 `configOptions` → `id: "model"` 的 `options`。

**`cordis.patch.yml` 的自锁坑（2026-10-23 修）**：移除托管路由时我们落的是
「说明注释 + `[]`」，而合并入口以前只认字面 `[]` —— 引擎闲置回收/停过一次之后，这个文件
被永久判成「不是顶层数组」拒写（dev.log 只有一条 `dsh marionette route refresh failed;
bridge skipped` warn，界面表现是「DSH 没有共享模型」）。现在空 patch 判定按语义来
（只有注释/空行/`[]` 即当空文件重写）、移除时连带收走说明行，回归测试
`rewrites_comment_only_empty_patch` / `remove_then_readd_round_trip`。
前端同轮补课：跨用目录缓存现在会随 `invalidateBridgeModels()` 通知订阅者（Composer 当场重拉），
引擎在菜单打开期间醒来不再需要切会话才刷新。踩坑定稿：`docs/research/research-dsh-cross-use.md` §8.7。

**仍成立的上游限制：pi-ai catalog 没有的 model id 会被 DSH 丢掉。** `dsh-llm-pi-ai` 是 DSH 官方唯一的多
provider 层，只服务 catalog 描述得出的模型（本机 catalog 在
`@earendil-works/pi-ai/dist/providers/data/opencode*.json`）。**不要给既有路由补 `api:` 来救** —— 路由级
`api` 优先级高于每个模型自己的协议（`api = request.api ?? base?.api ?? routeApi`），而 `opencode` 这类
catalog 路由横跨 `openai-completions` / `openai-responses` / `anthropic-messages`：补一个 `api` 会把同路由
里别的模型的协议一起改掉。**上游处方是拆路由**（README「Known Limitations」）：新开一个 catalog 不收录的
route key，自己声明 `api` + `baseURL` + `apiKeyEnv` + 只列这一个模型——实测有效，且不动原路由上其它模型的协议。

## 跨用窗口宣告与路由组开关（2026-11-12，两类静默降级）

两个「配置写进去 ≠ 对方认」的坑，都会让界面显示 A 而实际用 B：

- **用户自建路由组只由 `plugins/groups` 服务**（`provider/group_serve.go` 的 `GateGroups`/`ServeGroups`）。种子引擎（`tools/magpie-seed/main_seed.go`）**必须**导入 `plugins/groups`，否则网关的 `Groups()`/`GroupFor()` 把用户组整个滤掉：`magpie group add` 照样写盘成功、Rust 照样记「alias group updated」，而 codex 的裸内建名会落回内建 `codex` 源头**烧订阅**（2026-11-12 实锤：整场会话 provider 全记成 `codex`，ollama 零流量）。现在写完组会探 `GET /v1/models/group/<id>`（200 认 / 404 不认）并在 dev.log 记 warn。**注意 `auto/*` 组是核心自带的，不受这个开关管**，所以 opencode/DSH/zcode 那条线看起来一直正常，掩盖了 codex 这条。
- **上下文窗口必须逐模型宣告给每个 agent**，真相只有一处：`engine::catalog_direct_entries()` 的 `context_window`/`max_output`（引擎 `/v1/models` 的 `context_length`/`max_output_tokens`）。各 agent 的写法：opencode `models[id].limit.context/output`、pi `models.json` 的 `contextWindow`/`maxTokens`、DSH `cordis.patch.yml` 的 `contextWindow`、zcode `providerModelRules` 的 `contextWindow`（schema 要求正数，未知兜底 200000）、codex spawn env `CODEX_CONFIG.model_context_window`。**漏写任何一家 = 它按自己的默认窗口办事**（opencode 实测 200K，而 ollama 的 deepseek-v4.1-flash:1017 是 1M，自动压缩提前触发）。引擎窗口也是 0 = 不知道 → 不写，别编窗口。**opencode 的 `limit` 必须成对**：schema 要求 `context` 与 `output` 同在，只写窗口会让整份 `OPENCODE_CONFIG_CONTENT` 被拒、进程在 initialize 前退出（2026-11-12 第二个 opencode 拉不起来）；输出未知时补 `OPENCODE_LIMIT_OUTPUT_FALLBACK`（32000），别只写 `limit.context`。

## 请求体字节上限（2026-11-12，第三条静默降级：会话死锁）

codex 把截图整段 base64 内联、**每轮全量重发**；ollama.com 单请求体上限约 **32 MB**，超了以后它回一个 400 `ollama: failed to read request body (ref: …)` —— **它根本没读体**，所以这句话里既没有「太大」也没有上限数字。实测（2026-11-12，同模型同一分钟）：30 MB 还能读到内容（回的是 `prompt too long`），34 MB / 40 MB 就是这个 400，每次约 15 秒。

后果：codex 当它是传输错误，原样重发同一具 34 MB 的体，5 次后放弃；而 magpie 的 `byteCapRefusal`（`body_cap.go`）认不出这句话，那套「超限就丢最老的图重发」的机制（`refitOverCap`）一次都没触发，于是**既走不下去也压缩不了**。

修法是 Marionette 自有补丁（`import-magpie.ps1` 每次导入后重放，上游改不掉）：
- `tools/magpie-seed/marionette_body_cap.go` —— 把这句话算作字节上限拒绝；
- `body_cap.go` 里决定「是不是字节上限拒绝」的那一行换成 `!(byteCapRefusal(...) || marionetteUnreadBodyOverCap(..., len(body)))`，**两处都换**（重试循环 + 说 413 的兜底）。兜底那处决定 codex 收到的是能读懂方向的 413 还是含糊的 400。

门限 **8 MiB**：同样的字在**小**请求上更可能是连接被掐断，拿它当上限会让以后每个请求都丢图。上限取「本次发出的 3/4」（这是 body_cap 的既有规则），实测 38 MB → 学到 28.5 MB → 丢掉最老 2 张图 → 19 MB 重发成功。

回归：`go test ./internal/gateway/ -run TestMarionetteUnreadBodyOverCap`；真机口径是引擎 stderr 出现 `the request is X MB, over the Y it takes in one request; the N oldest images left out (Z MB)`。上游哪天重写那一行 → `import-magpie.ps1` **报错停机**，不静默。

注意：翻译会把**连续同角色**的消息合并成一条，合并后图全落在「最新一条用户消息」上，按规则不能丢 → 那种形状仍会得到 413。真实 codex 对话是 user/assistant 交替的，不受影响。

## grok 桥 effort 打通（2026-11-13）

5f796506 把桥接模型的 effort 一刀切不发（grok 对无菜单模型任何值回 -32602
"unknown reasoning_effort value"，2026-11-12 实锤）。本批让**引擎桥**真发档位——
起因：用户要给 DeepSeek 选思考强度。改前先记实测事实（grok 1.0.46/1.0.70/1.0.77
三代同行为，echo 探针 + 真机探针定性）：

- **grok 的档位校验来自 config 表本身**：`[model.<id>]` 带 `reasoning_efforts`
  （`[[…]]` 数组块或**内联数组等价**）→ `set_config_option` 按表校验放行（表外值
  warp9 拒 -32602），chat 请求体真带 `reasoning_effort`；表不带 → 档位旋钮整个
  消失、任何值都拒。`supports_reasoning_effort` 已 deprecated 且**不必要**。
  **别信「菜单从端点 /v1/models 取」**——文档这么写，但 grok 对 config
  `[model.*]` 表**从不 GET /models**（echo 服务器只收到 chat 请求），且引擎
  `/v1/models` 行的键名是 `reasoning_levels`/`supported_reasoning_levels`，与
  grok 认的 `reasoning_efforts`/`capabilities.reasoning_effort` 对不上。
- **`_meta.reasoningEfforts` 只给 grok 自家订阅模型**：config 表模型（含
  marionette/*）在 availableModels `_meta` 里**永远没有菜单**——acp.rs 不能等
  agent 广告，唯一真相是「我们写进表里的菜单」。

实现三件：

1. **model_bridge**：`grok_engine_owned_block` 写 `reasoning_efforts` **内联数组**
   （`GROK_BRIDGE_EFFORT_MENU` 四档 low/medium/high/max、default high，与前端
   acpSupplements grok fallback 同域）。**写内联数组，但手术必须能收走数组块**：
   grok 自己保存配置时会把内联菜单重写成 `[[model."…".reasoning_efforts]]`
   子表（2026-12-11 用户 config.toml 实测）。`model_subtable_owner` 让
   ensure / remove / refresh 连带处理同模型的子表——只换主表会让
   `reasoning_efforts` 双写、TOML duplicate key、写入放弃，表就停在旧
   `api_key`（安全迁移前的 `magpie`）上，Grok 每次请求引擎都吃 401
   「engine bearer token missing or wrong」（opencode 走 spawn 时的 env，
   所以同机正常）。remove 只删主表会留下没有 base_url 的假模型孤儿子表。
   preset 直连表（key-plan 引用端点）**不写菜单**：
   grok 对无菜单模型默认不发该参数，别替任意第三方端点打开它。旧表无菜单 →
   ensure 字节比较不相等 → 下次 spawn 原位升级，无需迁移。
   `grok_bridge_effort_menu(_at)` 读回菜单（入参是**完整桥接 id**＝表名）。
2. **acp.rs `BridgeEffortGate` 三态门**（`bridge_effort_gate`：查会话 agent 是
   grok 才看表，**grok 专属**）：
   - `Menu`（引擎桥，表带菜单）→ 三处全发：`effort_for_model` 按菜单选档
     （当前档在菜单就带，否则落菜单 default）、update_session Effort 分支照发
     并**夹进菜单**（表外值会被 grok 拒）、legacy Effort 分支带
     `_meta.reasoningEffort` 且夹值；`clamp_effort_to_model` 把菜单灌进
     `caps.effort_options`。
   - `NoMenu`（preset 直连 / 旧表）→ 维持 5f796506：不发、本地吞、bare set_model。
   - `NotBridge`（**非 grok 的桥**：dsh `marionette::`、zcode `marionette\`、
     opencode `marionette/`）→ 走原广告逻辑——5f796506 按前缀一刀切把它们的
     桥接档位也吞了（它们的旋钮是会话级的、从不因模型拒收），这里顺手还原。
3. **前端不动**：acpSupplements 的四档 fallback 早就带 max，live 菜单优先的
   语义照旧。

回归：`cargo test --bin marionette grok_engine_table grok_preset_table
bridged_effort`（菜单写入/读回/旧表升级/preset 不写/门控三态）。真机口径：
grok 会话绑引擎模型后档位芯片选 max 不再报错，引擎侧请求体带
`reasoning_effort`；echo 探针脚本已验证 exact 字节块（标记行+表头+菜单）被
grok 1.0.77 接受。

## 全量静默降级审计批（2026-11-13 批二：九修三记）

三路并行扫全部「Marionette 写/注入给外部 ≠ 对方真的认」的链路（桥注入 ×
凭据 × 引擎 × 额度 × MCP）。**共性模式三连**：写入即成功无读侧验证；
`Ok(None)`/空 Vec/被丢弃的 SyncReport 把「为什么没有」压成同一种「没有」；
存在性判定冒充活性判定。修复：

1. **grok owned 表补 `context_window`/`max_completion_tokens`/`vision`**
   （`ensure_grok_engine_table_at` 加 `row` 参数，`ensure_grok_model_table`
   引擎分支查 `catalog_direct_entries`）。grok 文档明文：省略 context_window
   **默认 200,000**——1M 模型按 200k 记账、~170k（85% 阈值）就自动压缩，
   opencode/pi 窗口坑（2026-11-12 修）当时漏了 grok。0 值不写不编数；
   旧表字节比较不等 → 下次 spawn 自动升级。**vision 探针实测（1.0.77）：
   config 表路径上 true/false/unset 都不拦发图**——真兜底是引擎对
   text-only 模型的 400；写字段只为声明意图（daemon 路由/UI 分组）。
2. **opencode 模型条目补 `attachment` + `modalities`、pi 补 `input` 数组**
   （真值直写）。opencode 的 schema（config.json
   $defs.ProviderConfig.models）里 `attachment: boolean` 只是“能挂文件”；
   `read` 工具真正看的是 `capabilities.input.image`，它由条目
   `modalities.input` 派生——**只写 `attachment` 时界面显示能挂图，读图仍报
   “this model does not support image input”**（2026-11-14 实锤：
   ollama.com 的 DeepSeek V4.1 Flash `/api/show` 报 vision，`/v1/models`
   也是 image，opencode `/provider` 仍给 `input.image=false`）。vision 模型
   写 `modalities.input=["text","image"]`，text-only 写 `["text"]`。pi 的
   加载默认是乐观的 `?? ["text","image"]`，text-only 模型带图发到引擎吃
   400。两条都是 DSH「image omitted」坑的同族。
3. **claude/grok/codex 引擎绑定 spawn 补 `wake_if_installed`**：dsh/pi/
   zcode/opencode 四条链本来就有，这三条漏了——引擎睡着的窗口里绑定会话
   静默降级 native = 悄悄烧自家订阅（2026-11-12 codex 事故同族）。
   claude 桥另补 `ANTHROPIC_DEFAULT_HAIKU_MODEL`/`ANTHROPIC_SMALL_FAST_MODEL`
   钉到桥模型（后台小模型默认打内置 haiku id → 引擎 404；**本机未装
   claude，live 未实测**）。
4. **额度卡新鲜度**：`engine_quota` 协议改 `{entries, stale}`（两条取数路
   都失败时 stale=true 返回旧快照）；前端 stale 时**不刷新 fetchedAt/在线
   状态/本地缓存**，面板标「额度获取失败 · 显示 {when} 的快照」
   （`rail.quotaEngineStale`）。此前断网时旧数字冒充实时值、fetchedAt 还被
   刷成 now。
5. **死钥匙漏网**：`peek_provider_key` 接上注册链的合并视图
   （`credentials::peek_opencode_api_keys`：opencode.db active=1 优先，
   auth.json 兜底）——DSH 的 `DEEPSEEK_API_KEY` 兜底注入和认证面板此前拿
   的是 auth.json 死钥匙（2026-10-23 opencode.db 迁移漏了这处）。
6. **`with_member_effort_catalogued`**：引擎模型 id 自带档位词尾（ollama
   tag `xxx:high`）时 `split_member_effort` 误剥、codex 带档位把成员 id 换
   成错误模型（组 served 探针只探组 id 测不出）。完整 id 在目录里 → 原样
   保留（放弃钉缀，两害取轻）。
7. **四处静默分支补痕**：dsh/pi/zcode/opencode 引擎睡眠时 `Ok(None)/
   Ok(false)` 的「不注入」各记一条 info（此前零日志，marionette 组消失无
   从归因）；zcode MCP 同名跳过（SyncReport.skipped 不再被丢）；
   marionette-tools 对 http/stdio 都不收的 agent 记痕；
   `maybe_refresh_source_live` 失败记 warn（「已注册但目录空」不再无痕）。

**记录在案、本批不修**（各有其成本/需先核实）：zcode credentials 探活是
存在性判定（token 过期照显已登录）；zcode 个人层 zod 拒载 Marionette 无感
知（写侧无加载探针）；dsh 路由未宣告 `reasoningEfforts`（DSH 里 marionette
模型无档位控制——pi-ai 字段名未核实前不盲写）；usage_backfill 行级解析失
败静默清零 + 契约无 serde 守卫测试；magpie 网关吞 temperature（目录驱动）
与 anthropic 面 server-side tools 丢弃（上游设计）；AGENTS.md 旧表述与
pitfalls 勘误矛盾（pi-ai catalog 条目）。回归：`cargo test --bin marionette`
（529）+ `npx tsc --noEmit`。

## codex 引擎绑定上下文窗口（2026-11-15）

Codex 的 `providers/set` / 路由组只换上游 provider，**不换内建模型元数据**：
DeepSeek 1M 绑定仍在 Codex 侧按 272K × 95% = 258400 记账，接近 246K 就自动压缩。
codex-acp 的 `CODEX_CONFIG` 是 spawn 时读一次、合并进 session config 的 JSON
object；`acp.rs` 仅对 **Codex × `entry_id=engine` 绑定**读取引擎 live/离线目录，
把正数 `context_window` 写入 `model_context_window`。用户原有 JSON 其它字段保留；
空值建 object，坏 JSON / 非 object 原样保留并记 warn；非 Codex、非引擎绑定、
目录窗口为 0 都不注入。Codex UI 的 `usage_update.size` 是扣除输出预留后的可用量，
不是原始窗口；实测 1,048,576 覆盖后为 828400（远高于旧的 258400）。回归：
`cargo test --bin marionette codex_context`。已运行中的会话必须重启 agent 进程，
因为环境变量只在 spawn 时读取。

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

## 还原后键盘失灵（2026-11-13 批四：WebView2 焦点错位）

**症状**（用户实锤）：窗口一段时间没点（经历过后台隐藏/最小化→还原），
点回对话框**完全打不了字**——渲染正常、点击正常、浏览器/记事本全都正常。
dev.log 时间线：后台隐藏 6s 后实例退出（用户关 dev 服）→ 新实例接管 →
窗口 minimize→TrySuspend→restore→resume 一组 → 之后 16 分钟键盘不进页面
（ui-heartbeat 全程在跳 = renderer 活着，15:04 才成功发出第一条）。

**根因**：wry 补丁 #3 的 `set_visible(true)` 只做 `Resume()` + 可见，
**不做 MoveFocus**——最小化时 WebView2 恰好持有焦点的场合，还原后
WebView2 的键盘焦点状态错位，WM_KEYDOWN 不再进页面（WebView2 已知
bug 族），直到焦点被别的窗口洗一遍。旧代码的 `Focused(true)` 兜底只在
`MINIMIZE_SUSPENDED` 标志卡住时才动作，正常配对完成时它什么都不做。

**修法**（main.rs 两处）：`Resized` 还原分支与 `Focused(true)` 兜底分支
在 `show()` 之后追加 `main.as_ref().set_focus()`——tauri 的 Webview
`set_focus` → wry 补丁 #4 的 `focus()`（可见 + Resume + MoveFocus 三
合一）。还原即把键盘焦点交回 WebView2，无需用户点别的窗口再回来。

## WebView2 自愈：JS 死了重载网页，JS 活着不出帧重启 GPU（2026-12-05 / 2026-12-06）

`src-tauri/src/webview_recovery.rs` 兜底两种事故。**两套信号、两套手段，别混用**（2026-12-06 实锤：拿 A 的
手段救 B，重载网页、换渲染进程都做了，屏幕上照旧是旧画面）：

- **形态 A：JS 死了**（2026-12-05：系统提交内存被泄漏的 headless Edge 耗尽，主窗 renderer 阻塞、0% CPU、
  画面定格，`ui alive` 心跳停更）。手段：Reload → 杀渲染进程。
- **形态 B：JS 活着但不出帧**（2026-12-06：GPU 进程一侧的合成/上屏停摆。心跳准点、ACP 照常收发、转录
  照常落盘，合成帧 40 分钟一个像素不变；挪窗口/改尺寸/最小化还原/**重载网页**/**换渲染进程**全部无效——
  重载后新页面照常跑，屏幕上还是旧画面；**只有终止 GPU 进程能恢复**，WebView2 随即自动重启它，页面状态
  原样保留）。手段：**只重启 GPU 进程，不重载**（重载救不了它，只会白丢草稿和滚动位置）。发生时间与
  熄屏/亮屏重合（双显卡 + 虚拟显示器的机器），Chromium 内部机制没有符号无从确认，**别把成因写死**。
- **三条触发线**：①ProcessFailed（tauri 插件 `on_webview_ready`，主窗 + 撕出小窗都挂）：
  render-process-exited / unresponsive → `Reload()`，browser/gpu/子帧等只记日志；10 分钟内最多 3 次
  （防崩溃循环）。②心跳看门狗（只看 `main`）：前端 60s `ui-heartbeat` 经 `append_debug_log` 命令
  （带 `tauri::Window` 取 label）进 `note_heartbeat`；该有心跳却静默 ≥200s 进入形态 A 阶梯。
  ③帧看门狗：前端 `lib/frameProbe.ts` 每 20s 要一帧（rAF ping，非常驻循环），10s 没回来经
  `report_ui_frames` 命令上报「帧停摆」进 `note_frames`——**任何一次上报都是 JS 活着的证据，同时喂心跳**。
- **形态 A 阶梯**：Reload 是导航，要被同一个卡死的 renderer 处理，事故形态下多半无效，所以
  stale(200s) → Reload → 90s 内心跳仍不回 → **终止主窗环境的 renderer 进程**（`GetProcessInfos`
  只留 RENDERER，`TerminateProcess`，pid 进日志）→ ProcessFailed 触发既有 handler 重载 →
  再 120s 仍无心跳才 `GiveUp`。90s = 前端首个心跳在挂载后 60s 才发 + 30s 冷载入余量，别缩到 60s 以下。
  kill 引发的 ProcessFailed 重载**不受**失败重载上限/stale 退避拦截、也不重复计数（`kill_window_until`）。
  JS 死了时帧停摆只是下游症状，**永远先走这条阶梯**。
- **形态 B 的闸门**（四道全开才计时，缺一道就清零）：窗口合资格（同心跳）∧ **人在**（`GetLastInputInfo`
  空闲 ≤120s——熄屏时 rAF 本来就停，而页面的 `visibilityState` 仍是 visible，指不上）∧ **输入桌面是本进程
  的桌面**（`OpenInputDesktop` 的名字对 `GetThreadDesktop`；锁屏的安全桌面打不开、屏保是另一张桌面）∧
  **窗口没被完全盖住**（`WindowFromPoint` 按 8×6 网格采样，至少一点落回本窗；Chromium 对被完全遮挡的
  窗口可以合法停帧）。闸门打开之后还要有**新的**停摆上报（`frames_stall_anchor`：刚从最小化/熄屏回来
  头几秒不出帧是正常的），再持续 40s 才确认 → `kill_process_kind(GPU)`。
- **不要用 `DwmGetCompositionTimingInfo` / `CallNtPowerInformation(SystemExecutionState)` 判断
  「屏幕亮没亮」**：2026-12-06 屏幕明显亮着时前者回 `DWM_E_COMPOSITIONDISABLED`、后者
  `ES_DISPLAY_REQUIRED` 位为 0。拿它们当闸门，看门狗永远不触发。
- **「该有心跳」= 窗口可见 ∧ 未最小化 ∧ `MINIMIZE_SUSPENDED` 为假 ∧ controller `IsVisible`**。
  托盘隐藏 / 最小化 / TrySuspend 期间 JS 被冻结，心跳停是正常的，**绝不能触发重载或 kill**；重新具备资格后从
  `eligible_since` 重新计时，系统睡眠醒来（tick 间隔 >60s）同样重置。新增任何「隐藏/挂起 webview」路径
  都要确认仍落在这条资格判定里。前端帧探测同理：页面不可见时作废在途 ping、不上报。
- **kill 只碰主窗环境**（`PlatformWebview::environment()`）：浏览器面板 child webview 用
  `WebContext::new(browser-profiles/default)`，user data folder 不同 = 另一个环境/进程组，枚举不到。
  撕出的 memo/doc 小窗与主窗同环境、renderer 很可能共用、GPU 一定共用，会一起收到 ProcessFailed
  重载 / 闪一下，可接受。常量名是 `COREWEBVIEW2_PROCESS_KIND_GPU`（没有 `_GPU_PROCESS` 那个）。
- **退避**：心跳触发的重载 10 分钟 ≤1 次；kill 也失败 → `GiveUp`（`error` 日志，停手直到下一次心跳
  到达才重新武装）。GPU 重启 10 分钟 ≤1 次、同一轮停摆最多 3 次，用尽即 `FramesGiveUp`——**只由
  「帧回来了」解除**（普通心跳证明不了画面在动）。别改成无限重试：重载/闪烁循环比冻结更糟。
- **线程纪律**：看门狗线程（15s tick）只睡觉 + `run_on_main_thread`（`TICK_PENDING` 防堆积）；窗口读取、
  Reload、kill、闸门探测全在主线程；状态锁内零 IO。判定是纯函数 `decide`（`Decision::{Wait,Reload,
  KillRenderers,KillGpu,GiveUp,FramesGiveUp}`）/ `failure_reload_allowed`，
  `cargo test --bin marionette webview_recovery`（23 项；`gate_probes::gate_readings_on_this_desktop`
  是 `#[ignore]` 的真机读数探针）。真机复现形态 B 的办法：隔离实例里把 `requestAnimationFrame` 换成
  空函数（JS 活着、零帧的忠实替身）。
- **不做的事**：不重启 Rust 进程、不碰 `requestUserAttention`、不销毁 WebView（paint-assert 红线）。
  形态 A 重载后前端冷载入，`start_acp_session` 对存活会话幂等返回 caps（会话重新接上）；内存态
  （Composer 草稿 `draftBySessionId`、浏览器批注草稿）不保留，重载窗口内的流式分块由转录游标 +
  投递日志补收（见下文「投递持久性」），浏览器标签
  （child WebView）按「browser 恒拒」不恢复。
- **日志**（dev.log 已带 `[level] [window]` 前缀，摘要里不再重复）可 grep：`renderer <kind>: reloading` /
  `ui heartbeat stale` / `terminated renderer pids` / `terminated GPU process pids` / `frames stalled for` /
  `frames resumed` / `did NOT restore` / `heartbeat resumed after reload`。心跳摘要末尾带
  `frames=alive|stalled`：`ui alive` + `frames=stalled` = 形态 B，别再去查 JS。

**投递持久性：转录游标 + 投递日志 + 先装载再应用（2026-12-06）**——回复不丢、对话不会因为「回合结束
时界面没在听」而永远显示运行中。改前先记一条**实测更正**：主窗最小化 → `TrySuspend`（X6）、托盘隐藏、
撕窗隐藏期间，`emit_acp_event` 发出的事件**不丢**——被挂起的页面由 WebView2 代为排队，还原的瞬间原样
送达（隔离实例实测 S1/S4：6/6、156/156、2608/2608，一条不少）。此前写的「挂起期间整批丢弃」是没实测的
推断，**错的**。真正丢事件的只有一种情形：**发出时没有页面在听**——页面重载 / 渲染进程被杀的间隙、
主线程冻住时的投递缺口、页面根本不在。回到可见时的 `reconcileOnResume`（App.tsx ACP listener effect）
留着当兜底（没缺就是一次空 invoke），不是主力。

- **转录游标与转录同一次写入盖在末行**（`storage.rs::TranscriptCursor`）：`appliedSeq` = 写入方已处理到
  的 `acp-event` seq，`appliedRun` = `acp::run_id()`（seq 每次应用运行从 1 重数，所以游标只在同一次运行
  内有效——run 不符一律当没有）。**只在末行**、只在尾部装载读回（历史翻页不带）。`persistSessionNow`
  在与 rail 快照**同一个同步步骤**取 `env.appliedSeq(sessionId)`：快照和游标错开一拍 = 游标宣称
  「处理到 N」而 N 还没进转录。
- **内存里的事件永远不带戳**：`parseTranscriptEvents` 丢未知字段，fork / 编辑重发的 `writeTranscript`
  不传游标 = 不盖戳。别给别的写盘点「顺手带上」游标。
- **投递日志先记后发**（`acp_journal.rs`）：`emit_acp_event` → `record` → emit。文件
  `~/.marionette/acp-journal/<sid>.jsonl`，行 `{"s","k","m","d"}`；每会话一个 writer 线程 + 有界队列
  （4096，`try_send` 满了丢弃并计数）——**绝不反压事件派发线程**。8MB 轮转成 `<sid>.<gen>.seg.jsonl`；
  转录每落盘一次 `note_applied(appliedSeq)` → 被追上的段整段删除（O(1)）；会话停掉且游标到末尾 → 全删；
  **启动时整目录清空**（`clear_previous_run`，上一次运行的 seq 对这一次没有意义）。逃生门
  `MARIONETTE_DISABLE_ACP_JOURNAL=1`。只存 RAW 事件拷贝，**不整理、不生成转录**（P0-2 sole-writer）。
- **补收合并**（`acp::replay_events`）：内存环（每会话 2048 条）覆盖得到游标 → 零 IO；覆盖不到 → 日志补
  (游标, 环最旧) 那一段再接环；日志也没有（关掉 / 队列溢出过）→ dev.log 的 replay 行 `gap=N`。不是本
  窗口的会话（撕出中）直接回空，**环和日志都不读**。前端一次补发一页 2048，满页就在 inbox 排空后要
  下一页（`drainAgain`）——回合已结束时不会再有「下一条事件」来触发缺口补收。`acp_replay_events`
  是 `async` 命令：读盘不许占主线程。
- **前端收件基线 = 游标**（App.tsx ACP listener）：装载转录拿到 `appliedSeq` → 播种 `acpSeqSeedRef` +
  立即 `requestAcpReplay(sid, cursor)`，之后 `lastSeqBySession` 接手。没有游标（旧转录 / 上次运行留下的）
  才退回旧规则「第一条到达的事件当基线」。
- **先装载再应用**（`historyHold`）：一个对话的事件只在它的转录装进 rail 之后才应用——rail 里只有新
  事件没有历史时，下一次落盘是整份重写，会把历史吃掉（后台对话在页面重载后收到事件、被冷淘汰后又来
  事件的对话、装载途中恰好有事件的对话；S6 反向实测：转录 2 行 → 1 行，新旧两条回复都没了）。
  **别为了「及时」去掉这道闸**；被扣住的事件在装载完成后原序放回 inbox。
- **发送即落盘、回合结束即落盘**（学 codeg 的 record-before-emit）：`performSend` 把用户消息行放进
  rail 的同一步就 `flushSessionTranscript`（不等 450ms 防抖——agent 的事件有日志，**用户自己那一行
  没有**，页面在防抖窗口里没了，回来就是一条「上面没有问题」的回复；S7 反向实测：提问 0 条）；turn
  边界处再 flush 一次——回合之间不再有「回复只在内存里」的窗口，游标也随之尽早前进（日志才回收得掉）。
  每轮多一次追加写，别为了省这次写把防抖加回来。
- **启动裁决只在页面装载时做**（`settle_stale_sessions` → `storage::settle_stale_running`）：存着
  `running` ∧ 进程还活着 ∧ **没有 prompt 在途**（`acp::prompt_in_flight`）→ 改 `waiting`，三者缺一不改。
  **运行期不做这个裁决**：发送有竞态、agent 再入（re-entry）没有 turn 边界，运行中改状态会误伤活回合。
- **场景回归**：`node scripts/verify-durability-e2e.mjs`（真隔离实例 + 假 agent，S1–S7，见
  `scripts/README.md`）。三个场景各有一条反向验证，证明对应的修复是吃重的：`--no-journal` 让 S5 只剩
  环里的尾巴（1022/3000 个工具调用）；去掉 `historyHold` 的判定 S6 的转录 2 行 → 1 行；去掉发送时的
  flush S7 的提问 0 条。单元：`cargo test --bin marionette acp_journal` + storage 的 cursor / settle
  用例；日志测试走 `set_root_override_for_tests`，绝不碰真实 `~/.marionette`。
- **没覆盖的，别宣称覆盖了**：①应用重启时正在跑的回合（进程随应用走，日志启动即清）；②会话注册前的
  事件（`session/starting` 那几条不进日志）；③数小时级挂起的排队上限没测过；④`load_transcript`
  失败时降级为只追加（不丢历史，但这次没有游标）。
- 顺带修的测试互踩（2026-12-06）：`chief::tee` 的测试此前**自建**一把 `SANDBOX_LOCK`，而 delegation /
  council 的测试拿的是 `store::SANDBOX_LOCK`、却同样会改 tee 的根目录 override——两把锁等于没锁，同跑
  时 tee 用例随机失败（`open replay failed: os error 2` / 计数对不上）。现在 tee 测试 `use` store 的那把。
  **凡是会改进程级 override 的测试，一律拿 `store::SANDBOX_LOCK`，别再建第二把。**

## 模型共享引擎的凭据源（2026-10-23）

引擎注册（`engine.rs` 的 `register_key_providers`）钥匙来源按优先级：**Marionette 凭据库
key-plan → ZCode 个人 provider 层（`~/.zcode/v2/provider_config.json` 的
`access.type=zhipu-coding-plan-api-key` → glm preset）→ opencode 扫描**，同 preset 先到
先得。两个必记事实：**opencode 凭据已迁 `opencode.db` 的 credential 表**（auth.json 迁移
后不再更新，只读它会拿到死钥匙；合并逻辑在 `credentials.rs` 的
`peek_opencode_db_keys_at` / `merge_opencode_key_sources`，active=1 优先）；**ZCode 设置页
配的 Coding Plan key 不落 v2/config.json**（那里 `options.apiKey` 恒空，本体在个人层）。
完整踩坑链、额度端点规矩与排查速查：`docs/pitfalls/pitfalls-model-share-quota.md`。

## ZCode 接入（社区适配器 `zcode-acp-server`，2026-10-23 起）

> 完整踩坑集（十一雷 + 快速确诊表，含日志证据链）：`docs/pitfalls/pitfalls-zcode-acp.md`。改 zcode 相关代码前先过一遍。

ZCode 官方**没有** ACP（CLI 0.16.x 无 `--acp`，ACP registry 未收录）；走的是社区桥
`zcode-acp-server`（npm，Apache-2.0，bin `zcode-acp-server`）：ACP ↔ `zcode app-server`
（ZCode 私有 stdio 协议 "ZCode Protocol v1"，NDJSON、**无 jsonrpc 信封**，`{id, method, params}`）。
底层协议已实测：`session/create` 需 `workspace{workspacePath,workspaceKey}` 且要应答服务端反向请求
`session/requestRuntimePreferences`；事件流 `state.updated`（revision 补丁）/`v4/telemetry/event`；
转录走 `session/messages`。**懒启动**：适配器首个 `session/prompt` 才 spawn 后端。

- **spawn 注入三件事**（`acp.rs` zcode 分支，用户自设对应 env 时不覆盖）：
  1. `ZCODE_BIN` = 桌面版内置 `resources\glm\zcode.cjs`。桌面版可装任意目录、**注册表卸载键不登记**
     （本机 D:\Program Files\ZCode），探测链：`%LOCALAPPDATA%\Programs\ZCode` → `%ProgramFiles%\ZCode`
     → 开始菜单/桌面 `ZCode.lnk` 里抽 ANSI LocalBasePath 与 UTF-16 路径（`zcode_bin_path()`；只扫 UTF-16 会命中假路径，见 `docs/pitfalls/pitfalls-zcode-acp.md` 雷 10）。
  2. `ZCODE_NODE` = 起适配器的那台 node。适配器对 .cjs 型 ZCODE_BIN 自己找 sqlite-capable node，
     候选链（ZCODE_NODE → unix 路径 → which node → Zed bundle）在 Windows GUI PATH 下全空，
     最后裸 exec .cjs → **`spawn EFTYPE`**（实测 2026-10-23，0.76.2）。
  3. `ZCODE_ACP_RUNTIME=node`：桥发现机器装了 Bun ≥1.4 会把自己迁移到 Bun 跑（从未实测的
     runtime），无条件钉 node（2026-10-26 落，详见 `docs/pitfalls/pitfalls-zcode-acp.md` 雷 15）。
- **MCP 借贷只借远程**：适配器 `session/new` 的 zod schema 只收 url 型（http/sse/acp）条目，
  **stdio 条目让整个 session/new -32602**——所以 `agent_registry::accepts_stdio_mcp("zcode") = false`，
  stdio 在 `mcp_payload_for_agent` 里跳过并记 note。远程条目 per-load 合并，ZCode 自己 `~/.zcode`
  的 MCP/插件（node_repl 等）照常加载；实测 http MCP 借出后模型能真实调用工具（E2E
  PONG:marionette-http-mcp-ok）。反向共通：`context_inventory` 扫 `~/.zcode/cli/config.json`
  的 `mcp.servers` 与 `~/.zcode/cli/skills`（用户层；插件技能不入清单，与其它 agent 的插件口径一致）。
- **stdio MCP 走 zcode 本地配置桥（2026-10-25，`zcode_mcp_bridge.rs`）**：上面的 schema 限制绕不开，
  换路线——ZCode **后端**会原生加载 `~/.zcode/cli/config.json` 的 `mcp.servers`（stdio：
  `type/command/args/cwd/env`，zod strict，见 zcode.cjs 的 `Nso/pJs/Bpt`；适配器 `/mcp` 读的也是
  这个文件）。「能力与上下文」勾选借贷的**全局** stdio MCP（所有项目勾选的并集；project 层
  server 不进机器级文件）幂等合并进去，桌面版与 Marionette 里的 zcode 会话都原生加载。归属记账在
  `~/.marionette/zcode-mcp-bridge.json`（条目 schema 塞不进标记键）：只动自己名下的条目，用户
  在 zcode 里自己配的 server 永不触碰；与 zcode 插件 MCP 同名（`cli/plugins/cache/**/.mcp.json`
  不分启用全量扫）整个跳过防双开。config.json 原文存在但不是合法 JSON → 报错不同步（宁可不修
  也不覆盖可能救得回的配置）。同步时机：`set_project_context_enabled`（mcp kind）+ 每次 zcode
  spawn（acp.rs zcode 分支，紧跟 provider 桥，幂等自愈）。回归：`cargo test zcode_mcp_bridge`。
- **登录/凭据**：与桌面版共享 `~/.zcode`——provider 密钥在 `v2/config.json`（`provider.*`），
  OAuth 令牌在加密的 `v2/credentials.json`（`probe_zcode_auth` 探这两个）。登录 = `zcode login`
  （PATH 没有 zcode 时 `commands.rs` 自动改跑 `node <zcode.cjs> login`，独立控制台）。
- **configOptions 全广告**（model/mode/thought → 模型/模式/推理档位芯片直出，无需 acpSupplements）；
  Node ≥ 22（node:sqlite）；ZCode CLI ≥ 0.14.8；权限经 `session/request_permission` 桥接。
- **跨用桥（2026-10-23，`model_bridge.rs`）**：spawn 时把托管 provider「marionette」
  （openai-chat-completions → 引擎 `/v1`，apiKey 用引擎常量令牌）合并进 **`~/.zcode/v2/provider_config.json`**
  ——zcode 的**个人** provider 层（桌面版 3.12+ 新增 provider 的正位；账号层 `v2/config.json`
  桌面版自己重写不能托管，且适配器的 env 注入只扫账号层、不会被劫持）。三处托管位：
  `providerOrder`（**追加**尾部，不动默认模型）、`providerConfigRules.providerRules`、
  `modelConfigRules.providerModelRules`（每模型 contextWindow/maxOutput/图片输入——不写会落
  内置 `.*` 兜底 200K + 不收图，同 DSH 的 256K 教训）。**个人层 schema 不收内置表那种
  regex `modelRules`**——一个未知键整层被 zod 拒掉、内存降级空配置（实测，zcode 日志
  `Personal Provider Config 加载失败`）；按 `providerId` 识别托管条目，幂等、引擎停用即移除。
  模型 id 广告为 `marionette\<engineId>`（适配器 configOptions 的 `provider\model` 反斜杠拼法，
  前端钉原生偏好用此前缀，`isBridgeNativeModel`/`modelLabel` 已收 `\` 形态）。E2E 实测：
  写入后 `model.available` 出现 `marionette\glm-5.3-e2e | ctx:1000000 | out:65536 | img:true`。
  **`manualProviderModelRules` 是必填数组**（2026-10-24，雷 14）：桥从头建文件（重装后
  `~/.zcode` 全新）缺这个键，整层个人配置 zod 拒载、内存降级空配置——每条 prompt 都死在
  model_creation 的「Select a model before continuing」。合并体现在对缺失/非数组补 `[]`，
  已有值原样保留；回归 `zcode_merge_backfills_manual_provider_model_rules`。
- **会话导入（2026-10-23，`parsers/zcode.rs`）**：ZCode 的对话主库是
  `~/.zcode/cli/db/db.sqlite`（`ZCODE_HOME` 可挪根）——`session.directory` 做项目
  过滤；转录在 `message`（时间线事件，role + semantics.kind）+ `part`（内容分片，
  按 message_id 关联）两表。只导出真实对话轮（user/user_prompt、
  assistant/assistant_response），system_reminder/todo_reminder/timeline_event 是合成
  事件跳过；`sess_subagent_*` / 带 parent_id / 已归档的行不进列表。实机冒烟：
  `cargo test zcode -- --ignored`。
- **NDJSON 探针**：`npx -y zcode-acp-server`（配 `ZCODE_BIN`/`ZCODE_NODE` env），stdin 发
  `initialize` → `session/new`（`cwd` 绝对路径），读 `id=2` 的 `configOptions`（id: model/mode/thought）。
- **个人层 provider 的模型要 `providerModelRules` 才进 ACP 菜单**（2026-10-23）：适配器
  `loadAllModels()` 对只在 `provider_config.json` 里的 provider 只认
  `modelConfigRules.providerModelRules`，从内置模板建的 provider（如桌面版「BigModel
  Coding Plan」）一条都没有 → 桌面能选、ACP 菜单里整家消失。已用
  `scripts/patch-zcode-acp-personal-models.mjs` 给适配器补回退链（→ `personalModelIds`
  → 模板 `builtinModelIds`，上下文窗口同源兜底）。**`npm i -g zcode-acp-server`
  会覆盖 `dist/`，升级后重跑该脚本**；细节见 `docs/pitfalls/pitfalls-zcode-acp.md` 雷 12。
  **且 Windows 上必须带 `--ignore-scripts`**：包的 postinstall 是 Unix-only
  （`2>/dev/null || true`），裸装恒败并被 npm 回滚成 0 文件空壳（`npm ls -g` 版本号
  空、agent 起不来；2026-10-24 实锤）。安装/升级通道已按包名自动加该参数
  （`commands.rs::npm_install_args`，按钮与 auto-update 同通道），手工装也要带。
- **桌面版「在位」的判定 = `acp::zcode_bin_path()` 探测链**（固定根 + 开始菜单/桌面
  `.lnk`）。`~/.zcode/v2` 目录**不是**安装痕迹——跨用桥自己就写 provider_config.json
  进去，没装桌面版也会「已就绪」（`commands.rs::zcode_desktop_present` 2026-10-24 改）。
  桥没有本体跑不了第一条 prompt：ACP 只是翻译层，真正的 `zcode app-server` 来自
  桌面版安装里的 `resources\glm\zcode.cjs`。

## i18n（中英双语，2026-10-30 落地）

规范与术语表：`docs/guides/i18n-guide.md` —— **改任何用户可见文案前先读它**。要点与红线：

- **前端**：`src/lib/i18n.ts`（模块级 locale store + `t(key, params)` + `useT()`/
  `useLocale()`，`useSyncExternalStore` 订阅）。词典在 `src/locales/`：`zh-CN.ts`/`en.ts`
  合并 `parts/*.{zh,en}.ts` 片段（en `satisfies Record<keyof typeof zh, string>` ——
  **en 缺键 tsc 直接红**）。偏好键 `marionette-language`（首启按 `navigator.language`
  自动检测），入口：Ctrl K「切换语言 / Switch language」（侧栏底栏不再放语言按钮）。
  **useMemo/useCallback 里算字符串必须把 `locale` 加进依赖数组**，否则切语言不重算
  （参照 `CommandPalette.tsx` 的 groups memo）。
- **Rust**：`src-tauri/src/loc.rs` 的 `ts!` 宏就地双语（zh 字面量即 key，两个字面量
  占位符必须一致；const/static 上下文不能调 `ts!`，要么挪到使用点、要么 fn 化——见
  `shell_integration.rs::menu_label`、`memory.rs::import_title`）。语言真相在前端，
  启动时 `loc::init_from_disk()` 读 `~/.marionette/language` 镜像，之后由
  `set_ui_locale` 命令推送。**模型向文本（memory prompt、transcript_digest、
  grok_dialect、`<marionette-memory>` 抬头）保持中文，不翻**。
- **探测串一律双语并集**：`startsWith("正在重试") || startsWith("Retrying")`（App.tsx）、
  `/^(已挂起|Parked\.|…)/`（sessionHistory.ts）、`includes("注册失败") ||
  includes("registration failed")`（ModelLibraryDialog）——生成侧的语言取决于生成时刻
  的 locale，可能与当前 UI 不一致，新探测点照此办理。
- 回归：`npx tsx scripts/inventory-zh.mts --check`（前端白名单外中文清零；正则密集
  文件有已知误报）、`npx tsc --noEmit`、`cargo test`（默认 zh，旧断言原样过）。

## 额度行：同钥匙合并 + Claude /usage（2026-11-22）

- **去重只在 `engine_gateway/quotas.rs::merge_same_key_rows`**：同钥匙 + 同主机 + 同行形状
  才并，被并掉的来源 id 进 `aliases`；按来源 id 找额度的界面（`quotaRail` 的 bridged
  匹配、`ModelLibraryDialog::quotaFor`）必须连 aliases 一起认，别只比 provider。
- **`/usage` 的程序查找走注入的 `process_util`（`set_command_resolver`）**：`where.exe`
  第一行在 npm 安装上是 sh 脚本（os error 193）。**这套查找只给 /usage 用**：claude
  对话桥不在这次改动范围，要换须单独评审，别顺手统一。
- **`quotas::collect` 必须并发、单行必须限时**：壳侧 `?kept=1` 只等 4s，超时丢整张面板。
  新增账号行照 `thread::scope` 那几条加，别串行追加。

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

## 上游移植管线（2026-11-17，M1+M4 落地）

magpie 种子随上游膨胀（seed raw 38→66MB；v0.1.2597→4232 两周 +7.6MB packed；上游
~140 tags/天）。体积调查定案：**Go fork 数学上到不了 15MB**（种子已剪净不可达代码，
60.8MB raw 是 gateway 真实依赖的地板——pclntab 16MB/69k 函数随上游代码量线性走），
单 exe 嵌入形态压不回 15MB；**唯一达标路是引擎不嵌 exe**（非嵌入下载路径现成且带
SHA256SUMS 校验，engine.rs default 构建本来就不含载荷）。用户定案先不动分发形态，
落「合同 + 自动移植管线」：

- **不建任何 GitHub fork/仓库，零推送**——上游研究用本地克隆
  `<repo>/../magpie-upstream`（`MARIONETTE_UPSTREAM_DIR` 可覆写），状态/简报落
  `<clone>/.marionette-watch/`，一律不进仓库。
- **管线绝不改主工作树**——移植验证在 Marionette 仓库的独立 git worktree 里跑
  （import-magpie 的 `$dest` 从 `$PSScriptRoot` 推导，worktree 内跑即落在 worktree 的
  `third_party/magpie`）；绿灯只是「ready to import」，真正换 vendor 由人跑
  `tools\build-portable.bat`，失败即丢弃 worktree。**worktree 必须
  `-c core.longpaths=true` + 短基名**（上游 qoder testdata ~181 字符 fixture 路径，
  与 import-magpie 同一个 MAX_PATH 坑）。
- **合同只有一份**：`docs/plans/plan-engine-contract.md`（C1 生命周期 / C2 /v1/models
  窗口·输出·模态宣告 / C3 quotas / C4 组宣告探针 / C5 代理+body-cap / C6 CLI 动词 /
  C7 种子补丁锚点）。改引擎消费点或补丁锚点先同步它。
- **合同套件 `scripts/verify-engine-contract.mts`**：真种子 exe（默认从 vendor 现编，
  可传 exe 参数）+ 本地 fixture 厂商 + `.portable` 沙箱（同
  verify-model-source-engine.mjs 模式），绝不碰真实 `~/.config/magpie`。已覆盖
  2026-11-12 会话死锁回归（32MB 体 → ollama 拒答词 → 丢最老图重发 200）。
  **fixture 假厂商必须显式设 `res.statusCode`**——Node 默认 200，曾把 400 变 200 让
  refit 看似失效，排查半天；发现「该重试没重试」先查测试的假厂商再怀疑引擎。
- **`scripts/upstream-watch.mts`**：digest（按合同区 🔴🟡 分级 + go.mod 新增 + 补丁
  锚点风险）+ `--verify [tag]`（worktree 隔离移植 + 种子构建 + 合同套件，报告落
  `<clone>/.marionette-watch/digests/`，退出码 0=PASS/2=FAIL）。每日由定时自动化跑
  digest。
- 顺带（同日）：**种子裁掉 `stats.Run`**（上游遥测，`internal/agent` 唯一入口）——
  -5.5MB raw / -1.45MB packed（24.9→~23.4MB）；Marionette 本来就设
  `MAGPIE_NO_STATS=1`，行为零变化。`MAGPIE_TAG` 钉旧版只是止血不是方案。

回归：`npx tsx scripts/verify-engine-contract.mts`（对 vendored 种子）+
`npx tsx scripts/upstream-watch.mts`（digest 模式，联网）。

## 代理 SOCKS / 自定义来源流程 / 上游 4824 对照 / 内存地板复测（2026-11-26）

用户反馈批（六件）：模型共享卡排版、SOCKS 代理、Magpie 体积说明、上游跟进、
自定义来源流程、内存地板。现行行为见 `docs/CURRENT.md`「网络代理」与
`docs/guides/model-library.md`「自定义来源对话框」。改这块先记：

- **应用内取代理只有一个入口**：`proxy::ureq_proxy(url)`（主程序）/
  `engine_gateway::ureq_proxy(url)`（网关不 import 主程序，各留一份）。
  **别裸调 `ureq::Proxy::new`**——它大小写敏感、不认 `socks5h`，旧写法
  `if let Ok(proxy)` 解析不了就静默直连（fail-open）。现在 `socks5h`→`socks5`、
  scheme 小写归一；仍解析不了的地址在网关侧指向本机丢弃端口（不直连），主程序
  侧如实报「代理地址无效」。ureq 2 **不支持 https 代理**，`validate_proxy_url`
  如实拒绝，别把注释改回「接受 https://」。
- SOCKS5 在 WS 路径是 `ws.rs` 手写（RFC 1928/1929，域名原样交给代理；stdlib，
  不加 crate）；HTTP 路径靠 ureq 的 `socks-proxy` feature（只多一个极小的 `socks`
  crate）。回归：`cargo test --bin marionette socks`、`proxy::tests`、
  `engine_gateway::ws::tests`（本机回环假 SOCKS5 / HTTP 代理，不联网）。
- **代理测试的红绿看 `ok` 字段**（`ProjectShelf.tsx` 的 `proxyTest.ok`）；此前结果框
  写死 `is-ok`，「连接失败」也画成绿的。地址一改就清掉旧结论。
- 测试只证明 **Marionette 自身**能走这个代理；agent 的网络库认不认 `socks://` 是它
  自己的事——面板在地址是 SOCKS 时给「连不上就改填 HTTP / 混合端口」的提示，
  **别把这句删成「已支持 SOCKS」**。
- **自定义来源走独立对话框**（`CustomSourceDialog.tsx`：地址 → 协议 → Key → 名称 →
  获取模型 → 保存）。后端 `model_sources::probe_custom` 在保存前拉
  `{endpoint}/models`（不落盘、不注册；Anthropic 走 `x-api-key` + `after_id` 翻页，
  游标不动就停）；地址校验与保存共用 `credentials::clean_custom_endpoint`。旧的内联
  表单（服务商下拉底部的「自定义」+ 手填模型 ID）已删。
- **动态目录 vs 固定清单**：列表显示的就是保存的内容。获取成功后保存 = `models`
  留空 = live；手动加 ID / 删行 = 固定清单。`engine.rs::pinned_models_pair` 是唯一
  裁决点：**只有手动来源且清单非空才发 `models=`**，其余发现来源一律 live
  （2026-10-30 定案不动）；空清单**绝不**发 `models=`（引擎读成「一个都不
  不暴露」）。手动来源用 `model_sources::Source::manual_entry_id`（按 origin
  `Marionette · …#<条目 id>`）识别——**发现来源的 `view.id` 是 `source-<摘要>`，不是
  条目的 `custom-…`，按前缀判断永远不命中**（凭据页「编辑」按钮的匹配同理）。钉死
  的来源跳过 `maybe_refresh_source_live`（refresh→all 会解钉）；从钉死改回留空时
  指纹必变，由它把引擎里的旧清单解掉。此前 live 化把所有来源的 `models=` 都拿掉了，
  手填 ID 在引擎里是空话——没有 `/models` 的中转一个模型都不出。
- **编辑**走 `bridge_update_custom_provider`（`credentials::update_custom_provider_at`）：
  `key = None` 沿用原密钥（密文原样搬家，不解密）、`Some("")` 改成无认证；名称 /
  地址 / 协议任一改动 = 换 id（三者的摘要），旧条目退位、`createdAt` 保留。
- **Magpie 体积**：CLI 资产 ~48MB 是 2026-10-30（v0.1.1877）的数，现在 ~100MB。
  release 资产实测：v0.1.3788（11-11）71.8MB → v0.1.3928（11-12）85.6MB →
  v0.1.4612（11-20）99.4MB → v0.1.4824 101.3MB；12 天 2664 个提交、+17 万行，新增
  `modernc.org/sqlite`、`MoeForge/moejs`、`sigstore-go`，goja 在 v0.1.4612 进入。
  回退 SKU 的下载预算 `DOWNLOAD_TIMEOUT` 600→1200s。**发布 exe 仍 ≈6.2MB**
  （Rust SKU，无 magpie 载荷）——上面「资源优化批」的 15.9MB 是旧的 magpie 内嵌 SKU。
- **上游 v0.1.4514→v0.1.4824**：对照结论与仍缺的 P2 记在
  `docs/manual/engine-gateway.md`「已知差距与源流」。已补 Codex 客户端版本下限
  （`codex_account.rs::CLIENT_VERSION` 0.159.0→0.169.1，GPT-6.2 Sol/Astra 要 0.166.0
  才被后端列出）。**vendored 快照没升**：导入器锚点齐全，但 `internal/gateway` →
  `internal/coderun` 会把 goja 链进种子；要升先
  `npx tsx scripts/upstream-watch.mts --verify <tag>` 在隔离 worktree 里量体积、过合同。
- **magpie 回退 SKU 曾编译不过（已修）**：11-22 安全批给 `engine.rs` 加的
  `mint_gateway_token` / `set_subscription_enabled` 两处调用没带 `engine_rust_active`
  门，`check.bat check --no-default-features` 自那时起就是红的。新增只在进程内引擎
  存在的东西时，主程序侧的调用点记得配 `#[cfg(engine_rust_active)]`。
- **内存地板复测**（v0.8.6 隔离实例）：整棵树工作集 191MB / 专用 280MB，WebView2
  六进程 138 / 248MB（gpu-process 一家 126MB 提交、~9MB 驻留）。口径没算错；
  「WebView2 吃 600MB」是有内容之后的状态。**最小化省 150–250MB 只在渲染进程本来就
  装了很多页时成立**（空实例实测只降 8MB，日志确认 TrySuspend 确实发生）。
- **坑**：`tools\demo-instance.bat` 只隔离数据，**不隔离 agent 自动更新**（启动即
  `npm install -g`，改的是全局 npm 包）。拿它量内存 / 拍图前要知道。

回归：`npx tsc --noEmit`、`node scripts/verify-all.mjs`、
`cargo test --features engine-rust --bin marionette`。

## 模型设置统一 + 首启引导（2026-11-27）

用户反馈批：「凭据页一堆 opencode-go 行不知道是什么」「订阅行点不开、看不到里面有什么」
「模型与来源 / 密钥与来源两个入口分不清」。三条一次收进一个「模型设置」对话框
（`ModelSettingsDialog.tsx`，替代原 ModelLibraryDialog + CredentialsDialog）+ 一页式
首启引导（`GettingStartedGuide.tsx`）。改前先记：

- **一个入口一个对话框**：footer 模型共享弹层只剩一行「模型设置」；composer 模型菜单
  底部的「配置模型与来源…」也进它。左列＝订阅共享四族（点行看详情：登录、额度、
  这一族里有什么模型、共享开关）＋ 来源列表（显示/排序、密钥、检测、删改）＋
  添加来源 / 扫描本机 ＋ 本机登录与诊断（折叠）；右列＝选中项详情。旧的
  `ModelLibraryDialog.tsx` / `CredentialsDialog.tsx` 已删，别再各开一个入口。
- **订阅族的模型清单是只读 peek**：共享关着时引擎目录里没有这一族，但用户要有地方
  看到「里面有什么」。命令 `model_library_family_models`（engine.rs
  `subscription_family_models`）走四个账号模块的 `listed_rows_for_inspection`——
  **只跳过 `family_enabled` 闸**，用户自建来源让位 / 登录判断 / 缓存 / 退避照旧。
  它不进任何菜单/注入，共享闸仍管住对话与菜单；magpie 回退 SKU 返回空表 + note。
  四个模块的 `listed_rows` 现在是 `rows_impl(providers, gated)` 的薄包装。
- **桥注入的模型不再冒充凭据**：`grok/channel/*`（跨用桥写进 Grok 配置的模型）在
  统一对话框里不出现；预设 API Key 按来源聚合（一个来源一行，模型在详情里），扫描
  来的登录/来源收进「本机登录与诊断」折叠区。
- **没有「借给谁」这回事**（2026-11-27 用户定案）：共享引擎一开所有 agent 都能用，
  「借给 X agent」是旧桥时代的概念。来源详情只写「发现自」（origin：本机凭据 /
  哪个 agent 的配置）+ 端点。
- **同一账号只列一个来源**：引擎 providers.json 里同一把钥匙 + 同一厂商主机常被登记
  成多个 provider（预设 + 发现的副本、重复发现留下的多份 `source-*`，实测 deepseek /
  deepseek.com、zhipu / open.bigmodel.cn、opencode.ai ×3）。`engine.rs::
  provider_account_aliases` 在扫描载荷的 `aliases` 里给重复项指回代表项（偏好不是
  `source-` 的、模型多的、id 小的）——**只做展示合并，providers.json 不删**，已有
  绑定 `source-…/model` 照旧解析。前端 `libraryGroups` 已对引擎行套 aliases。
  只读诊断：`cargo test --bin marionette model_library_scan_oracle -- --ignored --nocapture`。
- **左列按「厂商」合并展示**（2026-11-27 第二版）：aliases 之后仍有重名——同一厂商在
  多个 agent 的目录里各一行（xAI / Z.AI 各两行、`zhipuai-coding-plan`）看着就是重叠。
  `ModelSettingsDialog` 的 `display` 把 `plain(label)` 相同的组合成一行：每个模型行
  仍属于原组（**显示开关/排序照旧按组写盘**，只是不再分两行呈现）；多个成员时按
  「`<agent>` 的模型 / 来源名」分段，成员名去重后相同就当一个列表（不画重名段头）。
  共享开关作用于这一厂商的全部成员行。
- **订阅详情可直接登录**：未登录时给「登录」按钮，走 `start_agent_login`
  （claude-code / codex / grok-build / antigravity 各自的登录流程，antigravity 是
  一次性 ACP authenticate），登录在它自己的窗口里完成，8 秒后自动刷新一次、也可手点。
- **Ctrl K 前两项固定**：「开始使用（引导）」→「模型设置」；其它动作排在后面。
  模型设置的常驻实例在 ProjectShelf，Ctrl K 通过 `lib/modelSettings.ts` 的
  `MODEL_SETTINGS_EVENT` 请求打开（别为此把对话框提升到 App 再复制状态）。
- **首启引导**：一页式，不做向导。自动检测已登录订阅 / 已有 API 来源 / 已启用 agent：
  有任意一条 → 主按钮「开始第一场对话」（当前 agent 默认模型，不强制先配来源）；
  一条都没有 → 三条路（登录订阅 / 加 API Key 或自定义来源 / 先直接看看）。自动弹出
  条件：**没有任何会话**且没点过跳过（localStorage `marionette-getting-started-v1`）；
  Ctrl K「开始使用」随时重开。引导里的「打开模型设置」自己挂一份 ModelSettingsDialog。
- 回归：`npx tsc --noEmit`、`node scripts/verify-all.mjs`、
  `cargo test --features engine-rust --bin marionette`（新命令不改网关合同）。

## Antigravity（Gemini 订阅）对话桥（2026-11-26）

登录状态修对之后「Gemini 订阅」那一行会变成「未共享 · 默认关闭」，而 Rust 引擎里
这一族只有额度行、没有对话桥——开了也没模型可出。用户定案：**补全，照 magpie 的
做法**（不是标成暂不支持）。现行行为见 `docs/CURRENT.md`「跨用」节。三个文件：

- `engine_gateway/antigravity_codeassist.rs`：请求侧。函数 schema 精简成 Google 收的
  子集（`plain_schema`：本地 `$ref`、union 折进自己的形状、数字关键字只留一份）、
  系统提示词改写（`cloak_system` / `cloak_user_turns` / `reword`）、chat 请求体 →
  IR（`read_chat`）→ Gemini `request`（`build_request`）→ 信封（`envelope`）。
- `engine_gateway/antigravity_stream.rs`：应答侧。`data: {"response": {Gemini 分块}}`
  → 标准 chat 流（`ChatStream`：思考 / 正文 / 调用 / 收尾 / usage；正文里写出来的
  `call:default_api:<tool>{…}` 变成真调用）。
- `engine_gateway/antigravity_account.rs`：账号段。凭据发现与 access token（与额度行
  同一份，只读）、项目与档位、`fetchAvailableModels` 目录与**家族折叠**、`sent_id`、
  `intercept`（三个入站协议都接，挂在 `routes.rs` 三个对话臂 grok 之后 + `catalog_rows`）。

改这块先记：

- **模型 id 有两层**：Antigravity 把同一模型的每个思考档位列成一行
  （`gemini-3.8-flash-low/-medium/-high`）。目录按家族折成一行，档位进目录行的
  `reasoning_levels`（composer 据此给档位菜单）；出站时 `sent_id_in` 按强度换回变体
  id（没要强度 → 家族不带强度词的 id，没有就 high，再没有就最高；家族没有的档位取
  最近、同距取高）。**折叠前存的会话偏好还点名变体 id**——`knows` 认目录里每个变体，
  变体 id 没要强度原样发。`-tiered` 的 id 继承所属模型的档位表。别把家族折叠挪进
  消费点各折一遍。
- **两个 UA 不是同一个，别合并**：额度行是 agy 的 aidev 形状（见「Google Antigravity agent」节）；对话与
  模型清单（Code Assist：`loadCodeAssist` / `fetchAvailableModels` /
  `streamGenerateContent`）是 magpie 实证的扁平形状 `antigravity/hub/<版本> <os>/<arch>`。
  基址也分工：`loadCodeAssist` 走 prod，其余走 daily。版本号问更新器（6h 一次、5s
  超时），测试构建不联网。
- **清单按 Antigravity 自己的问法要**：项目 = 登录文件里的 `project_id`；档位来自
  `loadCodeAssist`（1h 问一次，问不到就不带）；`entitlement.userTier` 先点付费档再点
  当前档（免费档 / legacy 不点），**被 400 的档位 24h 内不再点**，最后总有一次不带
  档位。不给对话用的（`chat_*` / `tab_*` / `antigravityHidden`）与 `disabled` 的不列。
- **联网一律在 `STATE` 锁外**（清单要几秒；对话路径的 `knows` / `sent_id` 同时读
  目录）：抓取用克隆出的 `Scratch`，抓完并回。目录 30s 缓存、失败 60s 退避并回旧
  目录；**一份都没拿到过且不是 401** → 兜底表（`live = false`，id 原样发、不折家族），
  401 → 什么都不列。对话请求来时目录冷着（引擎刚起、agent 没先列模型）桥自己要
  一份再认 id。
- **被拒的 429 不是额度**：Antigravity 对某些系统提示词（Claude Code 的计费头、Codex、
  OpenCode、pi、Hermes、omp 的身份行）一律回 429「Resource has been exhausted」。
  判定对着**写下来的**系统提示词（发出去的是改写过的），HTTP 层改成 400 + 提示
  （SDK 不重试 400），流里自己的 error 事件经 `ChatStream::with_error_hook` 同样改写。
  别的 429（「You have exhausted your capacity…」）原样透传。
- **族名映射在 engine.rs**：这一族在引擎里的来源 id 是 `antigravity`，不是 `gemini`。
  `share_family_of` 是唯一映射（`subscription_catalog_visible` 用）；只认 `gemini/`
  前缀会让 antigravity 行绕过这一族的开关（已修，`subscription_families_hidden_until_enabled`
  钉着）。
- **三个入站协议复用现成的出站翻译**：Responses 入站走 `responses::prev_prepare`
  （`previous_response_id` 与翻译路径同一张回合表、miss = 400）+ `reshape`；Anthropic
  入站走 `messages::chat_reply_to_anthropic`。这三个为此才是 `pub(super)`——usage
  记账跟着它们走，别另起一套。非流式客户端一律先 `ChatStream::into_result` 折成整块
  再交翻译器。
- **测试缝**：`TEST_SEAM { base, home }`——两个 Code Assist 基址在测试里都指向同一个
  mock（按路径分流；`route_when` 再按请求体分流，档位 400 用）。`world()` 会复位
  目录/档位/被拒表。真机 oracle（`#[ignore]`）：`antigravity_models_oracle`（只读清单，
  不对话不花额度；2026-11-26 实跑：free-tier，14 个模型折成 12 行）、
  `antigravity_chat_oracle`（**真发一句对话、花额度**，跑之前想清楚）。
- **与 magpie 的差距**（各文件头注有全表）：思考签名不回传（一律带「别校验」）；
  `dropPseudoCalls`、GIF→PNG、Google 其它工具（搜索执行/图片生成）没搬；
  `catalog.Decorate` 只借名字；多账号池、被拒记忆（agForeseeing）不做；textcalls 的
  scout 不装（Antigravity 有自己的正文内嵌调用处理）；responses 客户端吃到流内 error
  被现成 `ResponsesSse` 安静跳过（所有 chat 厂商都如此，不是这里独有）。

回归：`cmd //c "check.bat test --bin marionette-engine antigravity"`（65 项）+
`cargo test --features engine-rust --bin marionette`。

## 对话手感（2026-12-10：流式节拍 / 按块渲染 / 跟随与阅读 / 原地滚动）

不换渲染栈，把「字怎么出来」做到位。方案在 `docs/plans/plan-text-feel.md`，表面规矩进
`docs/guides/ui-language.md`「动效」。改对话流的渲染、滚动或流式上屏之前先记这几条：

- **MarkdownBody 按顶层块渲染**（`lib/markdownBlocks.ts`）：流式时只有正在生长的那一块
  重新解析，前面的块连 DOM 都不动（也是选区不被流式 tick 冲掉的原因）。切点只认「结束
  一个顶层块的空行」；**文末的空行要等下一行到了才算边界**——这保证已定的块永不再变。
  链接引用定义单独收集；只有定义的块不产出；出现脚注定义的文本整篇并成一块（脚注是
  全文级的）。逐块渲染必须和整篇渲染**逐字节相同**，流式期间和结束后都不许换一种投影。
  hooks 仍在 `if (!text) return null` 之前。回归 `npx tsx scripts/verify-markdown-blocks.mts`。
- **流式节拍器**（`lib/streamPacer.ts` 控制律 + `lib/useStreamPacer.ts` 帧驱动 +
  `components/PacedMarkdown.tsx`）：到达是一块一块的（后端节流 / 推理步 / 突发），上屏按
  帧匀速放出；游标永远不超过已到达，速率跟着到达速率的自估计走，想要的积压只是一个
  到达间隙的零头（不是固定延迟）；回合结束还有押着的就在 90ms 内线性排空；页面停帧
  250ms 以上直接放出。**只节拍这张卡**——转录、落盘、别的消费者照旧按到达走，绝不回写。
  切口落在词边界，不留裸的块标记（`##`、```` ``` ````、`1. `）和写了一半的表格行；文末
  那一行是实时的边，照常显示。卡重挂（虚拟窗口、切标签）从已显示的长度续，不重放
  （差 400 字以上直接跳到末尾）。reduced-motion、正在长的块超过 1600 字（每帧重解析太
  慢）→ 不节拍。`MarkdownBody` 的 `immediate` 给节拍器绕过 `useDeferredValue`（否则会
  慢一帧）。`live = durationMs == null && viewRunning`——冷启动恢复出来又没盖时长的回复
  不能被重新打一遍。标准视图的回复卡、调用块里的思考预览、员工聊天的回复都走它；工具
  输出与 `WebReplyBody` 不走。**一种速度一种行为，没有快流开关**（2026-12-10 晚照 Rune 重做）：节拍器永远在滴、
  淡入永远开，快流只是滴得快。下午加的「量行宽 → latch 成 fast 关淡入」、每帧
  `MAX_STREAM_STEP` 56 字帽、`REVEAL_QUEUE_MAX` 淹没落地、`FRESH_BAND_MAX` 淡入带宽
  **全删了**——它们都在给「淡入队列无上限、文字躲在透明队列后面」打补丁；队列按 Rune
  封顶之后它们没有存在理由，留着只会中途换模式（那一下就是卡）。期望积压保留到达
  间隔 × 0.9（Rune 0.65；0.9 是实测过不再断流的值）。回归
  `npx tsx scripts/verify-stream-pacer.mts`（17 项）。
- **没人在看的时候不演出（2026-12-14，恢复补账）**：最小化 / 托盘隐藏会冻住页面，
  整场回合的事件在 WebView2 里排队，回来时一次灌入。旧行为按 200 条一片应用，回复卡
  从开头一路长出来（实锤「已完成的内容又从头流一遍」）。现在 `lib/revealCatchUp.ts`
  在可见性恢复时开一个补账窗口：ACP 收件箱整批落定（3000 条以内一次吃完；分片也只是
  几次静止的落定），窗口内 `PacedMarkdown` 直接显示全文——不节拍、不逐词淡入、
  回合末的回复底栏不展开；窗口在积压排空 300ms 后关闭（硬上限
  4s），之后真正新到的字才恢复流式演出。`useStreamPacer` 的 `settle` 让挂载也全量
  （短回复不再从 0 播）。`MarkdownBody` 在 wordFade 关闭的渲染里同步 `wordLastLen`，
  否则窗口关闭后第一段新字会把整段补账再淡一遍。别改成「恢复后固定静音 N 秒」——窗口
  跟着收件箱排空走，持续输出的回合不会把演出一直压着。回归：
  `npx tsx scripts/verify-reveal-catch-up.mts`。
- **滚动热路径（2026-12-16，「卡一下卡一下」的根因批）**：
  ①**阅读时位置归浏览器管**：列表不贴底就挂 `is-reading`，用原生 `overflow-anchor`，量到新行高
  **不许再写 `scrollTop` 补偿**——JS 补偿晚一帧，读者看到的就是内容自己跳（真机实测一次上翻
  10 跳、最大 118px；现在 0）。贴底时才由钉底逻辑写。「加载更早」按事件身份锚定。
  ②**滚动位置放 ref，不进 state**：只有挂载的行区间变了才重渲染，而且只渲染 `VirtualRows`，
  不渲染整个 SessionView。
  ③**CSS 里不许出现会让整张列表重算样式的选择器**：`* + *`、裸 `:nth-child`、`body:has(...)`、
  最右侧没有类名的 `:not():has()`。虚拟列表每插一行，这类规则都会让几千个元素重算。
  KaTeX 固定 `output:"html"`（`KATEX_OPTIONS`）也是这个原因：MathML 的浏览器内置样式带 `:nth-child`。
  ④**对话流里只放缩略图**：`image_preview`（Rust，最大 1024×720，带宽高）→ `useLocalImage` →
  `<img decoding="async" width height>`；原图只在查看器里加载，别再转 base64。
  尺子：`node scripts/verify-durability-e2e.mjs --scroll`，`slips` 必须是 0。
- **虚拟窗口的两条命门**（`lib/useVirtualWindow.ts`）：
  ①前缀和的重算起点只在**被消费时**清零（`createRebuildTracker`）。旧实现把起点放在
  state 里、又在 effect 里重置成「干净」，rAF 里排队的「从第 0 行重算」会被同一次提交
  的重置盖掉——48 行一次性量完的那批就丢了，坐标表按 48px 估值算了一整个会话，总高
  只有真实的一半。
  ②「这一行在视口上方」按行的**真实位置**判（`offsetTop`，列表是 offsetParent），不按
  前缀和——前缀和晚一帧，错位时会把视口里的行当成上方的行，每次长高都去补 scrollTop，
  读者被拽走（实测一轮 3098px、56 次）。切换列表那一次提交里量的行本来就是真实高度
  （`switchedRef`），没有估值要纠正，不许动滚动。
- **应用自己写的滚动不算读者离开**（`transcriptScroll.ts::isOwnScrollEvent`）：钉的
  scroll 事件晚一帧才到，那时下一块可能已经长在下面（≥80px）；只看「离底多远」会把正
  在跟随的列表判成读者走了，回复的后半截全在屏幕下面（32ms 节奏实测 4450px）。钉之后
  记下位置，**一次写入对应一次事件**，之后同一位置的滚动仍是读者的。别删这条去换
  「更灵敏」的贴底判断。
- **发送即回末尾**（SessionView `latestPromptKey`）：读者往上翻着发消息，视图回到新消息
  （每个聊天都这样）；agent 自己做的事不动读者。按「末尾那条非 synthetic 的
  user_message 换了」识别，第一次看到某个对话（打开、切换、恢复）不跳。已经在底部时
  不走 `jumpToBottom`（省一次全量重测）。
- **「回到底部」是弹簧滑行，不是瞬移**（2026-12-10，移植 Rune `Tx::scroll_to_bottom` +
  `motion::GLIDE`）：`jumpToBottom` 用临界阻尼弹簧（`GLIDE_SECONDS = 0.32`，ω = 2π/0.32，
  |位移| < 0.1pt 且速度 < 4pt/s 落地）每帧重定目标——路上量出来的行会把行程延长；超过
  `GLIDE_REACH = 2` 个视口先跳一段再滑（和 Rune 同值）。**滑行期间视口不跟内容**
  （对应 Rune 的 Glide 模式不是 Pinned）：`pinToBottom`/`pinIfNeeded` 在
  `bottomJumpFrameRef != null` 时直接返回，别让钉底把滑行变成瞬移。落地后再钉 3 帧吸收
  滑行期间量到的行，然后交回正常钉底。滚轮/指针/导航一跳就 `cancelBottomJump`（手一动
  就放手）；**虚拟窗口的尺寸补偿写在滚动事件里也算「应用自己的滚动」**
  （`useVirtualWindow` 的 `onCompensate` → `markOwnScroll` 标 `pinnedScrollTopRef`），否则
  滑行路上行的补偿会被当成读者滚动、把滑行取消在半路。
- **原地滚动**（`components/RollingText.tsx` + `lib/rollText.ts` + `lib/useDwelledValue.ts`）：
  只有变的那一截上下换，行高不动；运行中调用块的 tally 与状态词每个值至少停 500ms
  （`STATUS_DWELL_MS`），结束后立刻出最终状态。**只给低频、有意义的变化**，计时器
  这种一秒一变的数不滚。回归在 `verify-activity-cluster.mts`。
  **状态词先稳 250ms 再换**（Rune `STATUS_SETTLE`，`useDwelledValue(value, dwell, settle)`）：活动摘要的
  动词标题/预览、思考预览的「正在思考 / 最近的思考」在运行中要先连续保持 250ms 才上屏，转瞬又转回去的
  变化根本不显示；tally 计数不等（只会增长）。
- **流式没有光标**（2026-12-10 定案）：Rune 的 `reveal_caret` 只是可选 API，它的聊天界面
  不画；照着做，我们的回复也不画块状/细条光标。流式文字唯一的运动是逐词淡入；暂停时
  屏幕完全不动（活动行还在呼吸，那是别处的事）。`PacedMarkdown` 仍在流式时挂
  `md-body--reply is-streaming`，那是状态类（尾部补全、淡入边界用它），不画任何东西。
  别再加回光标：它会让阅读变成打字机，而「安静地浮出来」才是要的感觉。
- **尾部按「将要变成的样子」渲染**（`lib/streamTail.ts`，移植 Rune `rune-kit/markdown/
  stream.rs::close_tail`）：流式最后一个块的源码在解析前补上未闭合的行内标记——加粗/斜体/
  删除线/行内代码补闭合符，链接补 `]()` / `)`（标题补引号+`)`），末尾的纯标记串和可能是
  任务框的 `[x` 先切掉，末尾的 `|` 行在成表前不显示（成表后普通行照常边长边显示）。所以
  屏幕上永远不出现半截 `**`、反引号或 `(`。围栏/缩进代码/原始 HTML/`$$` 整块不碰（那里
  的标记就是文字）。**落定后不再补**：回合结束按原文解析，真没闭合的标记就该显示出来。
  改它先跑 `npx tsx scripts/verify-stream-tail.mts`（含「每个字符切点都是完成文本的前缀」的
  不变量）。
- **文字淡入 = Rune 的按词淡入**（`lib/wordSpans.ts`，移植 `rune/src/runtime/motion/
  reveal_phase.rs`；opencode-rune 的聊天只用默认 `RevealUnit::Word` + 0.18s
  ease-out-cubic）：①**单位是空白分隔的词**，一整段中文到下一个空格之前就是一个词；
  ②**续写的词沿用原来的开始时间**——单位按起始偏移记账，续上来的字落进同一个 span、
  共享它的透明度；词的 180ms 淡完之后续上来的字直接满墨出现。所以中文段落只在开头
  淡一下，之后就是节拍器的匀速滴入，**屏幕上没有一直在闪的淡入带**——opencode 的
  「安静」就是从这来的。**别再改回逐字（grapheme）淡入**（下午那版就是这样丢掉安静
  的）。③新词按阅读序排队，stagger 20ms → 5.5ms（`pending/24`），一次提交的第一个
  新词与已排队的最新词同时起；④**跨块的链有上限**（Rune `RevealChain`）：新块的词只
  在消息的最新词离现在不到一个淡入时长时才排在它后面，否则立即开始——文字永远不会
  躲在长队列后面透明着。新词 = 起点在上一次解析长度之后；块缩短（被替换）→ 清空记账
  整块显示。卡挂载时已有的块不淡，之后才开的块从第一个词淡。代码不包 span。回归
  `npx tsx scripts/verify-stream-tail.mts`（16 项，含中文续写不再淡、链有上限）。
- **行高不做动画**：以前的 `GrowingRow` / `growthSpring` 已删（2026-12-16，早已没有调用方）。
  新卡整版出现，内容长高由钉底接住。
- **跟随 = 末尾永远紧贴输入框（2026-12-17 用户定案）**（`transcriptScroll.ts::stepFollow` + SessionView
  `followFrame` / `pinToBottom` / `.event-list__spare`）。内容超过一屏后，最后一行始终贴着输入框上沿：新内容从那条边后面长出来，
  视口用临界阻尼弹簧（ω=8）跟上；连续输出 = 连续滑动，一张新卡 = 滑一次就停，没有新内容 = 完全不动。
  红线：①**末尾下面不留预留空位**——留空位再在回合结束时收掉，就是用户否掉的「最后刷一下往下掉」；②收尾必须落定
  （差 1px 以内且够慢就直接到位），不许无限趋近（「每秒一像素往上爬」）；③唯一允许的空位是内容变短（活动卡折叠）后的 0.25s：
  先停住等后面的内容填上，没填上才滑回末尾，空位超过视口 75% 直接落位；④别改回逐行硬顶（楼梯）或翻页留白（「一缩一缩」）；
  ⑤内容高度读 `spare.offsetTop`，短对话的 `scrollHeight` 不可信。
  直接落位（不滑）只有：打开对话、落后超过 1.5 屏、没人在看、reduced-motion。
  量法：`--feel --only F6,F8 --trace`（F8 = 慢速 agent，没有新内容时应静止；`spare` 除折叠瞬间外为 0）。
- **活动卡标题行（2026-12-17）**：增减行数与「N failed」收在 `.activity-panel__tail`，永远在最右；不再放九点图标。
  运行中的标志是沿卡边顺时针绕行的一段光（`.activity-group.is-live::after`，6s 一轮），soft 样式曾把它关掉，别再关。
- **短列表和长列表是同一个 `VirtualRows`**（`windowed`）：满 48 行开始开窗时不重挂、不丢真实行高。以前换组件，
  总高当场少 1600px。行高补偿按**元素自己的上次高度**算，不按下标——前面插一张卡，下标就全错位了。
- **活动卡的实时轨迹等 900ms 再展开**（`LiveTrace`）：一下就结束的工具调用始终只是一行，不闪开又合上。
- **回复卡底栏等回合结束才出现 = Rune 的收尾交接**（SessionView `footerState` + `.event-card__footer-slot`，
  opencode-rune `working/fade.rs`）：路由 · 耗时 · token 和分叉/复制按钮属于「答完的回复」——回复所在
  的回合还在跑时**底栏连位置都不占**（不渲染；2026-12-11 用户否掉了「先占位、看不见」的白条），回合
  一结束它从卡片底边展开：`grid-template-rows` 0fr→1fr 走增长弹簧采样出的 `linear()` 曲线（0.32s），
  槽高包含 footer 自己的 margin，同时 60ms 后淡入 140ms。**必须保留高度展开**——直接插入的话回合结束时
  最后一行会一帧跳起一整行（老 `is-pending` 占位方案就是为躲这一跳，代价是流式期间一条白条）。
  展开期间卡底被钉住、正文上移一格，ResizeObserver 每帧钉底接住。历史回复、重挂载的卡直接显示；
  `prefers-reduced-motion` 直接落位。回归口径：e2e `--feel --trace` 流式期间 `footerH=-1`（没有槽位），
  回合末 `cardH` 只增不减、无单帧大跳。
- **一个回合只有最后一张回复有底栏（2026-12-16）**：工具之间的中段回复不占底栏高度，分叉 / 复制在悬停时浮在
  卡片右下角（`.is-overlay`）。以前回合一结束，每张回复一起长出一行，整屏往上蹿。
- **活动卡折叠 = Rune 的 disclosure**（ActivityPanel `useFold`，opencode-rune `disclosure.rs`：
  0.20s 临界阻尼弹簧、无速度帽、移动的底边羽化 24px）：summary 的点击由我们接管（原生 toggle
  会先把内容藏掉，动画无从谈起），只动 body 的高度，曲线是弹簧采样成的 CSS `linear()`；收起时
  body 留到折完才卸（`is-shutting`，箭头立刻转回、soft 卡的 padding/底色随折叠一起过渡——
  `:has(> .activity-panel[open]:not(.is-shutting))`）。中途反向从当前高度起。
- **活动摘要和工具行不显示耗时**（2026-12-10 用户定案）：tally 后面的「7s」（含运行中计时）
  和完成的工具行末尾的时长都删了，工具行末尾只留红字 failed。别加回来——运行中它是又一个
  一直在动的东西，结束后也没说出什么。
- **tally 按规范序分段，不做位移**（`tallySegments`）：command → read → edit → write → search → fetch → task →
  thought → other；段内计数由 RollingText 滚，新段直接出现。2026-12-16 删掉了 FLIP 位移（`TallyTravel`）：
  后面的段从旧位置滑过来时会压在新段上，逐帧看就是两段字叠在一起。
- **新发的消息亮一下、复制对勾弹出**（Rune `arrivals.rs` / `copied.rs`）：读者在看着这个对话时新落地
  的 You 卡叠一层强调色薄光（70ms 亮起、快衰减加慢尾巴、~0.9s 退完；`is-arrived::after`，只动透明度，
  无阴影无位移）；打开、切换、恢复、加载历史都不亮。复制按钮的对勾 0.15s 从 0.7 倍长出，停 2s，换回
  不做动画（`.copy-tick`）。
- **提醒音 = OpenCode 桌面的音效包**（2026-12-10，`src/assets/notifications/`）：从
  `anomalyco/opencode-rune` 的 `apps/desktop/assets/sounds` 原件拷来（MIT，NOTICE.txt 里带
  许可证），映射照它的默认选择：回合完成 `staplebops-01`、权限 `staplebops-02`、提问
  `staplebops-05`、失败/卡住 `nope-03`（两段式「卡塔」就是它）。opencode 桌面**不区分焦点**
  ——窗口有这个人就响；我们保留 `prefs.whenFocused`（默认开）当「看着窗口时也响」的开关，
  关掉后只在离开时响。**别再自造音效类目**：曾经加过一层合成的「操作音效」（发送/完成/
  错误的自制音 + 独立开关），用户 2026-12-10 明确不要——提醒音只认这个包。要换某一个事件
  的音，就改 `desktopNotify.ts::SOUND_URLS` 指向包里的另一个 id；要加选择器再单独做
  （opencode 的 `Sounds` 设置是每个事件一个 id + 预览，默认值见 `features/settings/src/
  prefs.rs`）。播放路径仍是 `<audio>`（`playNotifySound`），离开时的任务栏 chrome 不变。
- **尺子**：`node scripts/verify-durability-e2e.mjs --feel [--only F1,F5] --baseline before
  --save <名> [--trace]`，只报告不设硬线，报告在 `%TEMP%\marionette-e2e-feel\`。读它的
  数之前记三条：探针的 ResizeObserver 要在应用重挂自己的观察者之后重挂（观察者按创建
  顺序通知，旧的那份会读在应用钉之前，「钉后悬空」全是假的）；长对话里回复是好几张卡
  （两次工具调用之间一张），虚拟窗口只挂尾巴，「已挂载的回复字数」会降也会升——等的是
  「到达页面的字数」（`arrivedChars`）；跑之前别改源码。
  2026-12-10 前后对比：可见文字更新 7.3/10/2.5/6.7 → 40/37/26/28 次每秒，步长中位
  58 → 9 字；边读边流的漂移 3098px → 0；回合末离底 4450px → 19px；帧率不变。
  同日晚照 Rune 重做淡入（对比下午那版）：F1–F4 文字更新 23.7/24.7/15.5/16.4 →
  49.5/46.6/29.7/31.6 次每秒，停顿 p95 183/150/350/334 → 33/50/167/117ms，最长停顿
  400/584/667/567 → 167/133/317/350ms。
- 回归：`npx tsc --noEmit` + `verify-markdown-blocks` + `verify-stream-pacer` +
  `verify-transcript-scroll` + `verify-activity-cluster` + `smoke-stream-merge`。

## 「增强提示词」（2026-12-14，输入框闪光按钮）

把草稿原地改写成可执行的提示词：只改不发送，改完可一键恢复原文。规则与三道
机械门禁移植自 MIT 的 `tong174/dsh-enhance-prompt`（A/B 报告 + 确定性校验），
**WorkBuddy 原文不进产品**——那套提示词把五个词的请求吹成 12.3 倍长、克制分只有
3.10/5、还会自己发明需求，而且原文不是我们的。`verify-prompt-enhance` 钉着这一条。

- **走后端哪条路**：`cheap_text/enhance.rs`，复用辅助文本的来源解析
  （`providers.json` + 加密凭据，**不新增密钥库**）、`call_model` 与用量台账
  （kind=`enhance`，不进 agent 额度）。不经过 agent 进程、不经过引擎网关、不写转录。
  上限 8000 字 / 4000 token / 单次 45s，额外两趟（收敛、保真修复）共 90s 预算，
  温度 0.3（确定性重述）。
- **三道门禁**（失败是返回值不是异常；草稿原样保留）：
  1. **事实锚点**：调用前从草稿抽出 12 类具体 token（行内代码、URL、`@引用`、路径、
     文件名、版本、带单位数字、百分数、dotted/camel/snake/CONST 标识符、引号串），
     调用后三档校验（原文 → 归一空白 → 去空白，**大小写敏感**）。丢了解一次修复
     提示，仍丢就确定性回填「保留原始细节」块。
     **百分数单独一条正则**：参考实现末尾的 `\b` 在 `%` 后遇空格永不匹配，等于漏掉
     所有「50% 」。拒绝候选要回退到 start+一个字符，否则 `` ```…``` and `npm i` ``
     会把闭围栏和 `npm i` 的开引号配成假锚点。
  2. **长度**：`standard` 上限 2.5 倍，但**保底 600 字符**（纯比率在两头都错）。
     超了跑一趟收敛，仍超就留短的并记 `note:"length"`——用户有撤销。
  3. **语言**：纯中文/纯英文不许翻；真混排允许落任一侧（`detect_language` 按 CJK
     字符数 vs 拉丁词数，严格两倍压制才算纯）。
- **提示词纪律**：13 条 `DISCIPLINE` 全模式优先。最值钱的是第 8 条——「隐含执行
  细节」可以补（存哪些字段、失败怎么重试、重跑覆盖还是追加），但每一处必须就地标
  `（假定：…）`；会改变用户拿到什么的东西（换栈/扩范围/换受众）只能不写或留
  `(TBD: …)`。草稿包在 `<<<DRAFT_TO_REWRITE>>>` 里并中和标记本身（注入防御）；
  输出只剥一层代码围栏和**一对**对称引号（两端各剥一个会吃掉 `"only left` 的引号）。
- **设置**：`cheap-text.json` 的 `promptEnhance` 子对象（`enabled` / `source` / `model`，
  空 source = 跟随辅助文本模型；**source 为空时 model 必须清掉**）。设置页在
  「辅助文本模型」里多一块，含启用、改写用模型、就绪行和「草稿会发到这个来源」的
  隐私小字。保存后发 `marionette-cheap-text-changed`，开着的输入框即时刷新按钮状态。
- **输入框**：按钮只在功能开启且有草稿时出现（staff 模式不出现）。未配置 → 灰但
  可点，点开设置；**有 @ 子代理 pill 或以 `/` 开头的命令 → 拒绝**（整段替换会吞掉
  pill 标记/命令语义）。完成态按钮变回退箭头；**撤销只在草稿仍等于改写结果时有效**
  ——打字即失效，防止旧原文覆盖新输入。改写途中用户继续打字、或切了会话，迟到的
  结果直接丢弃。
- 回归：`cargo test --bin marionette enhance`（14 项，含回环假厂商的真实 HTTP
  往返与「锚点丢了必回填」）+ `npx tsx scripts/verify-prompt-enhance.mts`（9 项）
  + `npx tsc --noEmit`。

## 上游跟进批（2026-12-16：v0.1.4824 → v0.1.6551）

引擎侧一次性移植约 60 项；明细与剩余队列在 `docs/manual/engine-gateway.md`「已知差距与源流」。
改这块先记五条红线：

- **magpie 回退 SKU 导入**：上游 v0.1.6463 重写 `body_cap.go` 合身判定（旧锚
  `page := !byteCapRefusal(res.StatusCode, b)` 没了）；`tools\import-magpie.ps1` 双锚点
  钉 `explicit := byteCapRefusal(...)`（`len(cur)`），旧锚兼容 ≤ v0.1.6462 钉版；目录复制
  用 robocopy `/XD testdata`（275 字符 fixture 路径打死 PS 5.1 Copy-Item）。vendored 仍
  v0.1.4999，未升。沙箱实测 v0.1.6552 导入 + 种子 `go build` 通过。
- **回退 SKU 编译**：主程序调 `engine_gateway` 的新点一律配 `#[cfg(engine_rust_active)]`
  （本批修了 `src/cheap_text.rs` / `src/engine.rs` 两处既有红）。
  `check.bat check --no-default-features` 必须绿。
- **Claude 桥**：首帧持有 `hold_for_first_frame` 必须用 `SegmentReader::step_live`（不弹
  `pre`），用 `step_until` 会 `pre` 自旋挂死；`mcp__marionette__` 前缀是 17 字符，净化名
  上限 47（不是 16/48）。
- **测试沙箱**：`sandbox()`/`world()` 持全局 `TEST_SANDBOX_LOCK`（非重入），同测试取第二次
  前先 `drop`；挂起用 `--test-threads=1` 定位第一个用例。
- **回归**：`check.bat check`（warning 清零）+ `check.bat check --no-default-features` +
  `check.bat test --features engine-rust --bin marionette`（全绿）+ 合同套件
  `node scripts/verify-engine-contract.mts <marionette-engine.exe>`。

## 上游跟进二批（2026-12-16 晚：单账号切换 / 循环防护 / 图片缩放）

「全部检查、需要就做」定案后的二批（明细在 `docs/manual/engine-gateway.md`「已知差距与源流」）。

- **订阅账号 = 一个登录态**（用户定案：不要多个同时登录，所有订阅方法对齐，换号点切换账号）：
  Claude / Codex / Grok / Gemini（Antigravity）同时间只保留一个活动登录。前端统一按钮走
  `agent_switch_account(agentId)`（commands.rs）：Claude/Codex/Grok 先跑官方 CLI logout 再开
  login 控制台（取消登录则保持已登出）；Antigravity 无 CLI，走 `antigravity_login::start_switch`
  隔离 GEMINI_HOME 浏览器重授权，新号成功才原子替换 live token（取消不碰旧号）。
  Codex 只认 `auth.json`（忽略 `logins.json`），
  `#account` 池 / 持久 rest / 粘性 / 多号轮换已删；Antigravity 自建账号库/`#ref` 池已撤，
  仅留思考签名最小版（signed call id、400 全 skip 重试一次、est 0）。绝不回写 `~/.gemini`
  或 CLI 凭据文件；401 不换号。
- **上游风险**：magpie 11-15 已退役内置原生 Antigravity 直连（Google 封禁在 Code Assist
  上用 Antigravity 客户端的账号，`provider/migrate.go:320-342`）——我们原生桥仍在用。
- **循环防护**：`tool_loop.rs`（请求侧 8 轮附注 / 9 轮本地代答，挂 routes.rs 三臂 bodyprep 后）
  + `loop_guard.rs`（流侧 256 单元 / ≤24 种截断，包 httpd.rs 写层前），默认开，逃生
  `MARIONETTE_NO_LOOP_GUARD=1`。
- **图片缩放**：`image_shrink.rs` + Provider `imageSide`（256–8192，默认 0 关，关态字节不变；
  GIF 无编码原样放行；64MiB LRU）。自定义来源对话框可设「图片长边上限」→ 存
  `credentials.json` 的 `customProvider.imageSide` → 来源发现带出 → 引擎同步 `imageSide=`
  （`cli.rs` `apply_pairs` 夹范围，0 清空）→ `Provider.image_side` 生效。
- **Codex WS 默认开**：出站先试 ChatGPT 后端 WebSocket（keep 复用 / shun / 1009 记忆同上游），
  未交付当轮回退 HTTP；逃生 `MARIONETTE_CODEX_WS=0`（或 `off`）。测试 `world()` 默认钉 0，
  WS 用例显式 `WsEnv::on()`。
- **xAI / Grok**：`src-tauri/src/xai_body.rs`（crate 根，双 SKU）只在 host==`api.x.ai` 整形
  （required:[] / stop / stop_sequences / system 折入 / reasoning null）；pattern 转写扩到
  xai key 与中转 grok* 模型；custom tool 参数不做整数化；Grok config.toml BOM 读写保形；
  Grok 自定义 tool 回放 item id；本地来源模板预填（CustomSourceDialog）。
- **回归（全绿）**：check（无 warning）+ check --no-default-features + 全量 test
  （1717 passed / 0 failed / 15 ignored）+ 合同套件 C1–C6 + `npx tsc --noEmit` + locale 检查。
