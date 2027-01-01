# 跨用桥、模型设置、来源与凭据（Marionette 侧）

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/model_bridge.rs、engine.rs、credentials.rs、model_sources.rs、src/lib/bridgeRouting.ts、capabilityDrift.ts、ModelSettingsDialog。

本页各节：

- 跨用桥 ID 与发送 fail-closed（2026-11-18）
- 中转安全批（2026-11-22：桥解析 / 模型名注入 / 网关令牌 / 订阅共享默认关）
- 账号域模型偏好（2026-11-21，zcode 1113 排查批）
- 2026-10-30 修复批（面板可关 / effort 档位 / 来源注册三连）
- 跨用窗口宣告与路由组开关（2026-11-12，两类静默降级）
- 请求体字节上限（2026-11-12，第三条静默降级：会话死锁）
- grok 桥 effort 打通（2026-11-13）
- 全量静默降级审计批（2026-11-13 批二：九修三记）
- codex 引擎绑定上下文窗口（2026-11-15）
- 模型共享引擎的凭据源（2026-10-23）
- 模型设置统一 + 首启引导（2026-11-27）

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

## 模型共享引擎的凭据源（2026-10-23）

引擎注册（`engine.rs` 的 `register_key_providers`）钥匙来源按优先级：**Marionette 凭据库
key-plan → ZCode 个人 provider 层（`~/.zcode/v2/provider_config.json` 的
`access.type=zhipu-coding-plan-api-key` → glm preset）→ opencode 扫描**，同 preset 先到
先得。两个必记事实：**opencode 凭据已迁 `opencode.db` 的 credential 表**（auth.json 迁移
后不再更新，只读它会拿到死钥匙；合并逻辑在 `credentials.rs` 的
`peek_opencode_db_keys_at` / `merge_opencode_key_sources`，active=1 优先）；**ZCode 设置页
配的 Coding Plan key 不落 v2/config.json**（那里 `options.apiKey` 恒空，本体在个人层）。
完整踩坑链、额度端点规矩与排查速查：`docs/pitfalls/pitfalls-model-share-quota.md`。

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
- **Ctrl K** 空查询先列出至多四个最近对话，再列快捷操作。输入「安装」或「依赖」可找到设置里的 Agent 管理。
  模型设置仍走 `lib/modelSettings.ts` 的 `MODEL_SETTINGS_EVENT`，Agent 管理走 `requestOpenSettings("agent-management")`。
- **首启引导** 每步只问一件事。没有会话且未跳过时显示，也能从 Ctrl K 重开。只有一个可用 Agent 或者已有模型来源时，跳过相应步骤。
  无可用 Agent 时打开设置，返回后根据最新本机状态显示选择。创建对话时传入明确选择的 id，只有创建成功或主动跳过才写入 `marionette-getting-started-v1`。失败保留当前步骤。
- **Agent 管理** 由 `src/lib/agentEnvironment.ts` 统一维护本机状态与进行中的任务。启动时读取本机命令和版本，设置页负责查询可用更新、检查环境、安装、修复与自定义 Agent。切换对话或重开设置不能重复安装。
  对话选择器只读可用状态。没有绑定的空白页可以使用首个可用 Agent，失效的显式绑定必须由用户重新选择。切勿把缺失的自定义 id 替换成第一项。
- 回归：`npx tsc --noEmit`、`node scripts/verify-all.mjs`、
  `cargo test --features engine-rust --bin marionette`（新命令不改网关合同）。


### 分组预设与发送时的模型确认

- 在分组里编辑预设不会切换已有会话。直接选择原生模型时保留原生映射，选共享来源时以来源和模型的组合为准。新会话从分组取默认值，后续模型选择仍由会话持有。
- `acp_route.rs` 在启动需要注入来源的进程前检查配置。Claude Code、Codex、Grok Build、Antigravity 的进程启动绑定与当前绑定须一致。OpenCode、DeepSeek、Pi、ZCode、Grok Build 的共享模型 ID 还要与 Agent 实际确认的 ID 匹配。Grok Build 两项都检查。
- 启动或发送时缺少所需的来源、密钥或模型确认，就显示重连或重选提示，保留用户的选择。模型列表刷新不能把请求发到其他账号或默认来源。
- 检查入口见 `cargo test --bin marionette acp_route` 与 `node scripts/verify-durability-e2e.mjs --only S26,S28`。投递前失败与回执不明的区别见 [投递持久性](delivery-durability.md)。

- `capabilityCache.ts` 按 Agent 区分模型目录，另按原生模型 ID 记录最近 12 个模型的推理与速度菜单。过期、未知和老缓存只用于恢复仍有依据的信息。实时协商尚未切到目标模型时，不展示其他模型的档位。连接后以 Agent 最新结果为准。
- 分组可以保存指定模型的力度，点「跟随模型」可以清除。分组编辑器只读取匹配的菜单，在用户保存分组前不会改变已有会话。原生模型名称与输入框一致，标题保留原始 ID。
