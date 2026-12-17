# 引擎网关与上游移植：magpie 种子、合同套件、Antigravity 对话桥、代理

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/engine_gateway/*、tools/magpie-seed、tools/import-magpie.ps1、scripts/verify-engine-contract.mts、proxy.rs。

本页各节：

- 上游移植管线（2026-11-17，M1+M4 落地）
- 代理 SOCKS / 自定义来源流程 / 上游 4824 对照 / 内存地板复测（2026-11-26）
- Antigravity（Gemini 订阅）对话桥（2026-11-26）
- 上游跟进批（2026-12-16：v0.1.4824 → v0.1.6551）
- 上游跟进二批（2026-12-16 晚：单账号切换 / 循环防护 / 图片缩放）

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
