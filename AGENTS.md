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

## 全局红线（跨模块，细节在各主题页）

- **storage 锁内不等任何子进程**：git / handoff 类命令锁内只解析路径，子进程锁外跑（`delivery-durability.md`「内存压力韧性批」第 0 条）。
- **新子进程一律 `process_util::hide_console`**（正式版没有控制台）；`verify-no-console-windows.mjs` 静态守着。
- **release 是 `panic = "abort"`**：任何线程 panic 杀整个进程；截断字符串先落到 char boundary，别写裸 `truncate`/`drain(..n)`。
- **模型路由 fail-closed**：点名的模型 / 账号不可用就报错停发，绝不静默落到默认模型（`model-bridge.md`「跨用桥 ID 与发送 fail-closed」「账号域模型偏好」，`collaboration.md` 派活）。
- **webview 隐藏 / 唤醒成对**：每条 hide 路径都要有对应的 show（漏了 = 唤醒后白屏）（`memory-footprint.md`「资源优化批」）。
- **测试不碰真实 `~/.marionette`**：走各模块的 root override；改进程级 override 的测试一律拿 `store::SANDBOX_LOCK`（`delivery-durability.md`）。
- **只在进程内引擎存在的调用点配 `#[cfg(engine_rust_active)]`**：`check.bat check --no-default-features` 必须绿（`engine-gateway.md`）。
- **用户可见文案走 i18n**（下文「i18n」），模型向文本保持中文。
- **改用户可见界面前先读 `docs/guides/ui-language.md`**（下文「视觉语言」）。
- **一个关注点 = 一个模块**：状态、规则、回归脚本放在一起，App.tsx 只接线（参考 `useConversationLinks.tsx` + `links.rs`、`acp/acpInbox.ts`、`acp/turnBook.ts`、`usePromptCards.ts`）。方案见 `docs/plans/plan-agent-friendly-modules.md`。

## 改什么之前读什么（索引）

AGENTS.md 只留全局规矩与排查入口；各主题的红线在 `docs/agents/`，每页开头写了它管哪些代码。
**动下表左列的代码之前，先读右列那一页**（页内按原标题分节，原来写「见 AGENTS.md「某节」」的地方，按标题在下面找）。

| 改这些 | 先读 |
|---|---|
| src/app/acp/turnBook.ts、src/app/App.tsx 的 turn/complete 处理、src/lib/agentReentry.ts、src/lib/turnDelivery.ts、SubtaskCard / WorkerDock | [`docs/agents/turn-lifecycle.md`](docs/agents/turn-lifecycle.md) — 回合生命周期：再次进入、空闲自退、子代理卡、交付卡 |
| src/app/acp/acpInbox.ts、src/app/useSessionRails.ts、src-tauri/src/acp_emit.rs、acp_journal.rs、storage.rs、webview_recovery.rs | [`docs/agents/delivery-durability.md`](docs/agents/delivery-durability.md) — 事件投递与转录持久性：转录分页、落盘、游标、投递日志、WebView2 自愈 |
| src-tauri/src/main.rs 的窗口事件、engine.rs spawn、process_util.rs Job Object、vendor/wry、src/lib/sessionSuspend.ts | [`docs/agents/memory-footprint.md`](docs/agents/memory-footprint.md) — 内存与体积：引擎内存、WebView2 挂起、空闲会话压制、最小化与焦点 |
| src/components/TranscriptView.tsx、SessionView.tsx、MarkdownBody / PacedMarkdown、src/lib/streamPacer.ts、transcriptScroll.ts、useVirtualWindow.ts、seenImages.ts | [`docs/agents/transcript-rendering.md`](docs/agents/transcript-rendering.md) — 对话流渲染：富文本、流式节拍、滚动跟随、图片小节 |
| src/app/usePromptCards.ts、acp.rs 的 elicitation、src/lib/desktopNotify.ts、desktop_notify.rs、cheap_text/enhance.rs | [`docs/agents/prompts-and-notify.md`](docs/agents/prompts-and-notify.md) — 问答卡、桌面通知、增强提示词 |
| src/components/SessionTabs.tsx、src/lib/splitWorkspace.ts、tabGroups.ts、tabMenu.ts、BrowserPage、DocPage、MemoBox、detachedWindow.ts | [`docs/agents/workspace-tabs.md`](docs/agents/workspace-tabs.md) — 标签条与窗格：收纳盒、文档标签、分屏树、标签分组与右键菜单、浏览器窗格标签 |
| src-tauri/src/browser/*、tools_mcp.rs 的 browser 分支、src-tauri/src/computer/* | [`docs/agents/browser-and-computer-use.md`](docs/agents/browser-and-computer-use.md) — 内置浏览器（CDP、批注、ref lease）与 Computer Use |
| src/lib/usage*.ts、src/components/usage/*、usage_store.rs、usage_backfill/*、engine_gateway/quotas.rs | [`docs/agents/usage-and-quota.md`](docs/agents/usage-and-quota.md) — Token 用量台账 / 分析页、右栏订阅额度 |
| src-tauri/src/model_bridge.rs、engine.rs、credentials.rs、model_sources.rs、src/lib/bridgeRouting.ts、capabilityDrift.ts、ModelSettingsDialog | [`docs/agents/model-bridge.md`](docs/agents/model-bridge.md) — 跨用桥、模型设置、来源与凭据（Marionette 侧） |
| src-tauri/src/engine_gateway/*、tools/magpie-seed、tools/import-magpie.ps1、scripts/verify-engine-contract.mts、proxy.rs | [`docs/agents/engine-gateway.md`](docs/agents/engine-gateway.md) — 引擎网关与上游移植：magpie 种子、合同套件、Antigravity 对话桥、代理 |
| src-tauri/src/acp.rs 的 per-agent spawn 分支、acp_config.rs、acp_capabilities.rs、dsh_bridge.rs、zcode_mcp_bridge.rs、antigravity_*.rs、parsers/* | [`docs/agents/agent-adapters.md`](docs/agents/agent-adapters.md) — 各 agent 适配：Antigravity、Codex、DeepSeek Harness、ZCode |
| src-tauri/src/council/*、chief/*、delegation.rs、links.rs、src/app/useConversationLinks.tsx、src/lib/shelfFamily.ts | [`docs/agents/collaboration.md`](docs/agents/collaboration.md) — 多 agent 协作：圆桌、远程助理 / 员工、AI 派活、对话互看 |
| src-tauri/src/plugins.rs、plugin_host.rs、tools_mcp.rs、context_inventory.rs、UniversalPluginsSection | [`docs/agents/plugins.md`](docs/agents/plugins.md) — 共通插件层、MCP 与技能 |

原 AGENTS.md 各节去向：

- 子代理卡、常驻条、被叫醒的主代理（2026-12-16） → `docs/agents/turn-lifecycle.md`
- 再次进入对话（agent re-entry，2026-10-25） → `docs/agents/turn-lifecycle.md`
- 交付卡 / 每轮改动追踪（2026-10-23 修） → `docs/agents/turn-lifecycle.md`
- 背景子代理误判（2026-12-14 修） → `docs/agents/turn-lifecycle.md`
- Agent 进程空闲自退的 UX（2026-11-13 批三） → `docs/agents/turn-lifecycle.md`
- 内存压力韧性批（2026-10-31：转录分页 / 落盘减压 / 启动解卡 / 关窗兜底） → `docs/agents/delivery-durability.md`
- WebView2 自愈：JS 死了重载网页，JS 活着不出帧重启 GPU（2026-12-05 / 2026-12-06） → `docs/agents/delivery-durability.md`
- 资源优化批（2026-10-30：引擎内存 / WebView2 挂起 / dist 瘦身） → `docs/agents/memory-footprint.md`
- 内存压制批（2026-11-06：多开不涨 / 空闲会话压工作集 / 卡顿源） → `docs/agents/memory-footprint.md`
- 还原后键盘失灵（2026-11-13 批四：WebView2 焦点错位） → `docs/agents/memory-footprint.md`
- 富文本渲染管线（2026-10-26 接线定稿） → `docs/agents/transcript-rendering.md`
- 对话图片小节（2026-11-09，右栏「图片」+ 大图查看器） → `docs/agents/transcript-rendering.md`
- 对话手感（2026-12-10：流式节拍 / 按块渲染 / 跟随与阅读 / 原地滚动） → `docs/agents/transcript-rendering.md`
- 问答卡能力（2026-11-22，per-agent 通道） → `docs/agents/prompts-and-notify.md`
- 桌面通知（任务栏红/黄条，2026-11-20 修） → `docs/agents/prompts-and-notify.md`
- 「增强提示词」（2026-12-14，输入框闪光按钮） → `docs/agents/prompts-and-notify.md`
- Memo Box and detached surfaces (edge docking removed, 2026-12-03) → `docs/agents/workspace-tabs.md`
- 文档标签页（2026-11-17 并入 Surface） → `docs/agents/workspace-tabs.md`
- 收纳盒强化 + Surface 进分屏（2026-11-18） → `docs/agents/workspace-tabs.md`
- 标签右键菜单（2026-12-12） → `docs/agents/workspace-tabs.md`
- 标签分组的折叠不变量（2026-12-14） → `docs/agents/workspace-tabs.md`
- 浏览器窗格标签（2026-11-17 P1–P4；2026-11-18 起为分屏树窗格标签；2026-12-08 起浏览器是标签组） → `docs/agents/workspace-tabs.md`
- 内置浏览器标签（2026-10-31，批次 2） → `docs/agents/browser-and-computer-use.md`
- 浏览器元素批注（2026-11-17，DevTools 式拾取 + 框选） → `docs/agents/browser-and-computer-use.md`
- 浏览器 ref lease 与 browser_help（2026-11-18，ego-lite M0/M1） → `docs/agents/browser-and-computer-use.md`
- Computer Use（2026-10-31，批次 3） → `docs/agents/browser-and-computer-use.md`
- 右栏订阅额度去重批（2026-12-17，1.1.3「重复额度卡」排查） → `docs/agents/usage-and-quota.md`
- Token 用量台账与分析面板（2026-11-01，PR #6 接收 + 补齐） → `docs/agents/usage-and-quota.md`
- Token 用量页 v2（2026-11-08，对标 dsh-context） → `docs/agents/usage-and-quota.md`
- Token 用量页 v2 修正批（2026-11-09，修 7 补 7） → `docs/agents/usage-and-quota.md`
- 额度行：同钥匙合并 + Claude /usage（2026-11-22） → `docs/agents/usage-and-quota.md`
- 跨用桥 ID 与发送 fail-closed（2026-11-18） → `docs/agents/model-bridge.md`
- 中转安全批（2026-11-22：桥解析 / 模型名注入 / 网关令牌 / 订阅共享默认关） → `docs/agents/model-bridge.md`
- 账号域模型偏好（2026-11-21，zcode 1113 排查批） → `docs/agents/model-bridge.md`
- 2026-10-30 修复批（面板可关 / effort 档位 / 来源注册三连） → `docs/agents/model-bridge.md`
- 跨用窗口宣告与路由组开关（2026-11-12，两类静默降级） → `docs/agents/model-bridge.md`
- 请求体字节上限（2026-11-12，第三条静默降级：会话死锁） → `docs/agents/model-bridge.md`
- grok 桥 effort 打通（2026-11-13） → `docs/agents/model-bridge.md`
- 全量静默降级审计批（2026-11-13 批二：九修三记） → `docs/agents/model-bridge.md`
- codex 引擎绑定上下文窗口（2026-11-15） → `docs/agents/model-bridge.md`
- 模型共享引擎的凭据源（2026-10-23） → `docs/agents/model-bridge.md`
- 模型设置统一 + 首启引导（2026-11-27） → `docs/agents/model-bridge.md`
- 上游移植管线（2026-11-17，M1+M4 落地） → `docs/agents/engine-gateway.md`
- 代理 SOCKS / 自定义来源流程 / 上游 4824 对照 / 内存地板复测（2026-11-26） → `docs/agents/engine-gateway.md`
- Antigravity（Gemini 订阅）对话桥（2026-11-26） → `docs/agents/engine-gateway.md`
- 上游跟进批（2026-12-16：v0.1.4824 → v0.1.6551） → `docs/agents/engine-gateway.md`
- 上游跟进二批（2026-12-16 晚：单账号切换 / 循环防护 / 图片缩放） → `docs/agents/engine-gateway.md`
- Google Antigravity agent（2026-11-19，M0–M3 落地） → `docs/agents/agent-adapters.md`
- Codex 会话菜单跟着本机 CLI 的版本走（2026-12-12） → `docs/agents/agent-adapters.md`
- Codex Fast / Persistent（2026-12-14） → `docs/agents/agent-adapters.md`
- DeepSeek Harness 接入（@openma/deepseek-harness-acp，2026-10-19 起） → `docs/agents/agent-adapters.md`
- ZCode 接入（社区适配器 `zcode-acp-server`，2026-10-23 起） → `docs/agents/agent-adapters.md`
- Council 多模型协作(2026-10-31,M1–M5) → `docs/agents/collaboration.md`
- 远程助理 / Chief（2026-11-15，M1 垂直切片，分支 chief-m0） → `docs/agents/collaboration.md`
- 员工工作台 / 工作卡（2026-11-30，体验 P0） → `docs/agents/collaboration.md`
- AI 自主派活 / agent-to-agent delegation（2026-11-22，第一期「拆门」） → `docs/agents/collaboration.md`
- 对话互看（conversation links，2026-12-17） → `docs/agents/collaboration.md`
- 共通插件层（2026-11-05 落地；2026-11-06 收口） → `docs/agents/plugins.md`

代码模块的文件头注释也写了各自的红线与回归脚本（例：`src/app/acp/acpInbox.ts`、`turnBook.ts`、`usePromptCards.ts`、`useConversationLinks.tsx`、`src-tauri/src/links.rs`）。

## 诊断报告（2026-11-18）

- 用户入口在 Ctrl K 命令面板：「导出诊断报告」。保存前填写时间/步骤/预期/实际，得到可附到 GitHub Issue 的 Markdown 文件。
- 后端实现：src-tauri/src/diagnostics.rs；日志采集与 best-effort flush barrier 在 debug_log.rs。报告带 schema v1 JSON manifest，读取最近四代日志、UI/运行时快照、最近错误索引，不复制完整对话和项目文件；前端 src/lib/diagnosticCapture.ts 把 window error / unhandledrejection / React 根边界落成 ui-* 日志，并暂存到 sessionStorage 以便重载后导出。
- 脱敏覆盖常见 API key/token、Authorization/Bearer、URL 凭据、JWT、PEM 私钥、用户 home 路径和 UI 敏感字段；新增日志源先加脱敏规则与测试。
- 日志仍在 %USERPROFILE%\.marionette\logs\dev.log，轮转为 dev.log.1–3。回归：在 src-tauri 下运行 cargo test --bin marionette diagnostics。
- 用户可见文案在 locales/parts/{palette,fe-dialogs}.{zh,en}.ts；完整字段/隐私边界见 docs/guides/diagnostics.md，GitHub 自动维护路线见 docs/plans/plan-github-maintenance.md。

## 目录

- 前端：`src/`（React；会话流处理核心在 `src/lib/acpTranscript.ts`；ACP 收件箱与回合记账在 `src/app/acp/`；审批卡 `src/app/usePromptCards.ts`；标签条 `src/components/SessionTabs.tsx`、对话流主体 `src/components/TranscriptView.tsx`）
- 后端：`src-tauri/src/`（ACP 服务 `acp.rs` + `acp_emit.rs`（UI 投递）+ `acp_config.rs`（配置项 / 档位 / 模型目录）+ `acp_tests.rs`；命令面 `commands.rs` + `commands_*.rs` 按领域分；终端 `terminal_runtime.rs`）
- 主题红线：`docs/agents/`（见上方索引）
- 现行产品说明：`docs/CURRENT.md`；索引见 `docs/README.md`，`docs/archive/` 是历史归档，不是现行契约
- 验证脚本：`scripts/`（清单见 `scripts/README.md`）；Windows 启动/构建/发布：`tools/`（清单见 `tools/README.md`）
- 根目录的 GUI 入口只保留 `start-marionette.bat`；`install.ps1` 是 Release 资产（一行安装器），属有意例外，不要挪进 `tools/`。改 `tools/` 里的脚本时，仓库根一律用 `%~dp0..`

## 视觉语言（2026-10-31）

规范：`docs/guides/ui-language.md` —— **改任何用户可见界面前先读它**。技能 `.grok/skills/marionette-ui`（`/marionette-ui`）。
对话流（You / Reply / composer）就是设计系统：`--radius` 3px、1px 边、无阴影、You 卡 3px 通高左边条、芯片 22px `--radius-sm`、卡距 6px。收纳盒 8px 卡只属于收纳盒页。不要用通用设计库另起一套。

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

