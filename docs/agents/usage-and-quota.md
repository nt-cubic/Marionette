# Token 用量台账 / 分析页、右栏订阅额度

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src/lib/usage*.ts、src/components/usage/*、usage_store.rs、usage_backfill/*、engine_gateway/quotas.rs。

本页各节：

- 右栏订阅额度去重批（2026-12-17，1.1.3「重复额度卡」排查）
- Token 用量台账与分析面板（2026-11-01，PR #6 接收 + 补齐）
- Token 用量页 v2（2026-11-08，对标 dsh-context）
- Token 用量页 v2 修正批（2026-11-09，修 7 补 7）
- 额度行：同钥匙合并 + Claude /usage（2026-11-22）

## 输入框的上下文圆圈

`contextReading` 按会话读取最近的上报值。只有用量和上限两项都有效时才计算占比。缺少上限时显示已用值，
只有模型上限时显示上限与来源。上报零和未上报分开。模型目录缺项会清理上一个目录值，Agent 直接报告的上限仍优先。
`contextUsedSource` 区分窗口实测、Grok 最近一次请求输入、仅用作内部初始值的整轮用量。整轮用量不用于绘制圆圈。
复制数据使用同一组数值。复测见 `scripts/usage-smoke.mts` 和 `node scripts/ui/workbench.mjs info-reading project-menu`。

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

## 额度行：同钥匙合并 + Claude /usage（2026-11-22）

- **去重只在 `engine_gateway/quotas.rs::merge_same_key_rows`**：同钥匙 + 同主机 + 同行形状
  才并，被并掉的来源 id 进 `aliases`；按来源 id 找额度的界面（`quotaRail` 的 bridged
  匹配、`ModelLibraryDialog::quotaFor`）必须连 aliases 一起认，别只比 provider。
- **`/usage` 的程序查找走注入的 `process_util`（`set_command_resolver`）**：`where.exe`
  第一行在 npm 安装上是 sh 脚本（os error 193）。**这套查找只给 /usage 用**：claude
  对话桥不在这次改动范围，要换须单独评审，别顺手统一。
- **`quotas::collect` 必须并发、单行必须限时**：壳侧 `?kept=1` 只等 4s，超时丢整张面板。
  新增账号行照 `thread::scope` 那几条加，别串行追加。

