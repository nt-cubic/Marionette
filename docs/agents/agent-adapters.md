# 各 agent 适配：Antigravity、Codex、DeepSeek Harness、ZCode

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/acp.rs 的 per-agent spawn 分支、acp_capabilities.rs、dsh_bridge.rs、zcode_mcp_bridge.rs、antigravity_*.rs、parsers/*。

本页各节：

- Google Antigravity agent（2026-11-19，M0–M3 落地）
- Codex 会话菜单跟着本机 CLI 的版本走（2026-12-12）
- Codex Fast / Persistent（2026-12-14）
- DeepSeek Harness 接入（@openma/deepseek-harness-acp，2026-10-19 起）
- ZCode 接入（社区适配器 `zcode-acp-server`，2026-10-23 起）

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

### MCP 接入和本地记录恢复

`session/new` 带有 MCP 条目时，遇到参数拒绝可以清空条目再试一次。中间的错误可能含有请求参数，使用 `request_quiet`，不将它放进对话或重试日志。重试成功时由 `CapabilitySnapshot.omitted_mcp_servers` 记录省略的名称。局部选项回传保留本进程的结果，重新连接时重新判定。按 Agent 保存的通用能力缓存不能带项目服务名称。收到参数只说明请求被接受，不能据此断定所有服务均可调用。

当前对话重连走新建会话。首条消息用 `src/lib/sessionHistory.ts` 拼接本地转录中的最近问答，按对话隔离，从最近一轮往回选，再按原时间顺序交付。上限 40 轮，正文预算 28,000 个 UTF-16 代码单元。单轮过长时保留提问和最近的活动，文字超长保留首尾。没有本地前缀时保留待发交接正文。实际可用范围还受已加载的历史分页影响，不承诺恢复原生 Agent 的私有状态。桌面测试见 S41 和 S42。

### 设置回传与权限隔离

按 Agent 声明的选项用途和实际传输 ID 区分权限、工作模式与推理力度。即使权限项叫 `mode`，切换工作模式仍只操作对应的工作选项。未知权限值在发出请求前拒绝。只回传力度时保留其他选项和模型，明确返回空候选列表时清空旧候选。可运行 `node scripts/verify-durability-e2e.mjs --only S40`，用模拟 ACP 进程检查 Windows 桌面端的往返和请求记录。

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

