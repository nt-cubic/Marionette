# 引擎网关（engine_gateway）开发手册

一句话：**Marionette 当前默认的进程内模型共享引擎**——`src-tauri/src/engine_gateway/`
在 `engine-rust` feature 下编译进 marionette.exe，serve = 起一个线程。
Rust SKU 约 5.36MB；`MARIONETTE_ENGINE=magpie` 仅保留一个发布周期的回退。

- 账本（任务史+红线）：`docs/plans/plan-engine-rust.md`
- 合同面（唯一验收尺）：`docs/plans/plan-engine-contract.md`
- Go 真相源：`third_party/magpie/internal/gateway/`（只读，逐条对照文件:行号移植）

## 文件地图（改 X 找 Y）

### 端点与路由
| 想改什么 | 去哪 | 备注 |
|---|---|---|
| HTTP 服务器本体（chunked/超时/并发上限） | `httpd.rs` | loopback-only，std 线程，64MB 体上限 |
| 路由分发（C2/C3/C4/C5 面） | `routes.rs` | 对话臂的 bodyprep/intercept 挂点都在这 |
| chat 直通 + 候选循环/休息表 | `chat.rs` | rest 表 provider 级 + `provider::model` 模型级；流 relay 链在这 |
| responses 端点（codex 母语） | `responses.rs` | 直通优先 + 翻译路径复用 chat 全链 |
| anthropic messages 端点 | `messages.rs` | 含 count_tokens；Claude 桥只挂这 |
| usage 台账 + 流捕获 | `usage_ledger.rs` | TapReader 包 relay 链最外层、流尾收口；三方言桶口径 1:1 |

### 协议翻译
| 想改什么 | 去哪 | 备注 |
|---|---|---|
| 三协议互译（chat↔responses↔anthropic） | `translate.rs` | IR 全六向 + SSE 双向映射 + peel 七档 |
| 整数化（工具参数零分数丢弃） | `integral.rs`（翻译路径）+ `chattidy.rs`（直通状态机） | **两层都要过**合同 D9/D10 |
| 文本写调用（text calls） | `textcalls.rs` | responses/messages 共用件在 chat.rs 尾部 |
| previous_response_id 回放 | `prev_response.rs` | 纯内存 LRU；fresh_id 形状 = Go newID |
| 应答修补/规整 | `chattidy.rs` | 直通跨行状态机；finish_reason 规整 |

### 体处理（读体后、路由前）
| 想改什么 | 去哪 | 备注 |
|---|---|---|
| 预处理链（textBody→stdBase64→webp→redact） | `bodyprep.rs` | `try_prepared_request` 是 routes 四臂现行形状（Err→503） |
| 字节上限学 cap/丢图重发 | `bodycap.rs` | 413/ollama 拒答词表；prefit capNear 90% 线 |
| 出站脱敏（默认关） | `redact.rs` | `MARIONETTE_REDACT=1`；Go internal/redact 词表 1:1；HEIC 挂起（无纯 Rust HEVC 解码器+禁新依赖） |

### 组路由与故障换人
| 想改什么 | 去哪 | 备注 |
|---|---|---|
| 组解析（group/裸名/provider/model） | `groups.rs` | peel/嵌套一层/防环 |
| 会话粘性 | `affinity.rs` | stick_key 提取序 = usage session 字段同源 |
| 模型目录（C2 转述） | `catalog.rs` | context_window/modalities 是跨用宣告唯一事实源 |
| models.dev 兜底 | `presets.rs` | 缺窗口兜底，不编数 |
| 内置厂商 preset 端点表 | `vendor_presets.rs` | 端点逐条照抄上游 presets.go |
| effort 档位 | `effort.rs` | 七档词表与 translate 统一 |

### 订阅账号桥（四件套）
| 账号 | 去哪 | 出站形态 |
|---|---|---|
| grok | `grok_account.rs` | chat 直通 + cordis.patch |
| codex | `codex_account.rs` | responses 直通/翻译 + WS（默认开；`MARIONETTE_CODEX_WS=0` 关） |
| claude | `claude_account.rs` | **CLI 子进程桥**，只挂 anthropic 入站；驻留进程池 + 进程内环回 HTTP MCP helper |
| antigravity（Gemini 订阅） | `antigravity_account.rs` + `antigravity_codeassist.rs` + `antigravity_stream.rs` | Google Code Assist 的 Antigravity 线协议（`v1internal:streamGenerateContent`），**三个入站协议都接**；目录 `fetchAvailableModels` + 同模型各档位折成一个；额度行在同文件 |
| zcode | `zcode_account.rs` | 额度只读 + trial 拒答词表（`trial_refused_for` 四道门） |

配额与余额：`quotas.rs`（DeepSeek 多币种）、`key_balances.rs`（六家来源）、
`plan_quotas.rs`、`quota_extra.rs`（并行 collect）、`quota_kit.rs`（共用件）。

### 连接与出站
| 想改什么 | 去哪 | 备注 |
|---|---|---|
| WebSocket 最小客户端 | `ws.rs` | RFC6455 手写（SHA1/掩码帧）；keep 池语义注释在 codex_account.rs |
| 出站代理 | `mod.rs` 的 `outbound_proxy` + `ureq_proxy` | HTTP 路径：ureq `socks-proxy`（http / socks4 / socks5）；WS 路径：`ws.rs` 手写 HTTP CONNECT 隧道 + SOCKS5（RFC 1928/1929，2026-11-26 补）。地址一律过 `ureq_proxy`：`socks5h` 与大小写归一，**解析不了不回落直连**（指向本机丢弃端口） |

### 杂项
`cli.rs`（provider/group 动词直调，GUI 零 println）、`cors.rs`、`store.rs`
（providers.json 逐字段互通）、`integral.rs`、`usage_ledger.rs`、`codex_catalog.rs`。

## 红线（绝不能做）

- **不加新依赖**（尤其 tokio/hyper/axum/reqwest）；TLS 保持 ureq+native-tls（ring-less）。
- **SKU 选择**：默认 `engine-rust`；`build.rs` 在 `MARIONETTE_ENGINE=magpie`
  或 `embedded-engine` 时派生 `engine_rust_active=false`，避免 Tauri 缺少
  `--no-default-features` 导致回退构建失败。
- **providers.json 与 magpie 逐字段互通**：未知字段 serde(flatten) 原样保留、
  每请求 reload（CLI 写盘即时可见）。已有文件读失败/坏 JSON/BOM/权限错误/
  外部并发修改一律 fail-closed，写前保留 `providers.json.bak`；Windows 用
  `MoveFileExW(REPLACE_EXISTING|WRITE_THROUGH)` 原子替换。
- **合同套件是唯一验收尺**：改任何端点行为先过
  `node scripts/verify-engine-contract.mts <marionette-engine.exe>`。
- **GUI 进程零 println**：windows 子系统写 stdout 会 panic；cli 动词走 `run()` 返 Err。
- **沙箱测试锁只有一把**：`mod.rs::TEST_SANDBOX_LOCK`——动 `XDG_CONFIG_HOME` 的
  测试必须拿它（私锁互踩实锤过）。
- **Claude 桥**：绝不写/刷新凭据、绝不直连 api.anthropic.com（桥的全部意义）、
  只挂 anthropic 入站。
- **401 永不换账号**（各家自己续登录——codex 实锤语义，别当通用重试）。
- **锁内禁网络 IO / 子进程等待**（chat.rs rests()、keep 池、HelperIo 全是此纪律）。
- **serde_json preserve_order 坑**：依赖图传递点亮时 Map=IndexMap 且
  `remove`=swap_remove——剥键后键序漂移、摘要不稳定。做内容摘要用
  codex_account.rs 的 `sorted_value` 递归键排序。
- **记账不编数**：agent/厂商不报的桶就是 None/0；估算按实测封顶。
- **上游跟进 = 研究克隆 + digest**（`../magpie-upstream` + `scripts/upstream-watch.mts`），
  不是合并代码。

## 坑（踩过的，别再踩）

- **council `same_model_two_members_distinct_calls` 是高失败率 flake**（HEAD 对照
  实验 4/5 也败，30s 等待超时）——与引擎改动无关，独跑不绿属正常，别为它回滚引擎批。
- **wry/tao 补丁**：`vendor/wry`（文字拖放 + TrySuspend + WebView2 参数）与
  `vendor/tao`（paint assert）两条 patch 行，升级前对着 MARIONETTE-PATCH.md 核对。
- **MSVC 环境要用 `cmd /c check.bat …`**——裸 cargo check 撞 `cl.exe not found`。
- **zcode trial 的词表门**（2026-11-18）：`zcodeTrialBlocked`（405 拦截页）/
  `zcodeTrialRestricted`（风控 3012）不在 `trial_refused_for` 词表里，别混。
- **mock 假厂商 fixture 必须显式设 statusCode**（Node 默认 200 会把 400 变 200）。
- **`_meta` 里的 `claudecode/toolUseId` 整键带斜杠**——JSON pointer 会拆错路径，
  必须 `get("_meta").get("claudecode/toolUseId")`（claude 桥回填实锤）。

## 常见改动检查单

### 加一个订阅账号桥
见 [howto/add-new-subscription-account.md](howto/add-new-subscription-account.md)。

### 加一个拒答词表（rest 分级）
1. `<vendor>_account.rs` 写纯词表函数（1:1 搬 Go 词表 + 测试向量）；
2. 四道门包装（来源/候选模型形态/status/点名核对 `eq_ignore_ascii_case`）；
3. `chat.rs` 候选循环 `Attempt::Retry` 分支挂 `rest_entry(provider, model)`——
   判不中**回落原行为**（429/5xx 整 provider、400 不 rest），别动别家语义。

### 加一个 bodyprep 处理步骤
1. 按 Go 对应文件写纯函数（Cow 零拷贝风格，字节级预检闸门学 `may_hold_webp`）；
2. 接进 `try_prepare_with` 的链（顺序见模块头——textBody→stdBase64→webp→redact）；
3. 关态必须零行为变化（字节相等 + ptr 相等测试，学 `redact_off_state_is_byte_identical_zero_copy`）。

### 改 tool_calls 应答形状
`integral.rs`（翻译路径 whole_args）与 `chattidy.rs`（直通状态机）**两层都改**，
合同 D9/D10 断言都要绿。

### 加一个 CLI 动词
`cli.rs` 加函数（`run()` 返 Err，不打印）→ `mod.rs` 若需要 → 测试进 `cli.rs` 尾部。

## 验证（改完必跑）

```bash
cd <Marionette 仓库根>
cmd /c "check.bat check"                               # 默认 Rust 引擎，编译绿（MSVC 环境）
cmd /c "check.bat check --no-default-features"          # magpie 回退路径编译
cmd /c "check.bat test --features engine-rust --bin marionette"   # Rust 全量测试
cmd /c "check.bat build --bin marionette-engine"
node scripts/verify-engine-contract.mts src-tauri/target/debug/marionette-engine.exe  # C1–C6 全绿
```

默认发布：`tools\build-portable.bat`（产物 `release\<版本>\Marionette.exe`，
体积对照 5.36MB 量级）。最后一个回退周期：`set MARIONETTE_ENGINE=magpie`。
真机 e2e：`scripts/verify-rust-sku-e2e.mjs`（隔离 profile + CDP 9223，
**别混 --lang**——组合参数下调试口不监听）。

## 已知差距与源流

- **2026-12-16 上游对照批（v0.1.4824 → v0.1.6551，3328 提交）**：8 个子代理按簇
  走查后一次性移植约 60 项，明细与红线见 AGENTS.md「上游跟进批（2026-12-16）」节。
  同批把旧欠账里能做的四项补上了：① 空回复判失败+换人、② 无名 tool call 历史
  清洗对齐、③ responses item id 被拒去 id 重发、⑤ `POST /v1/responses/compact`
  路由（④ 无 Vertex/Gemini 出站不可达；⑥ 的 chat 直通半边 11-19 已接）。
- **2026-12-16 二批（「全部检查」定案后）**：已落地——单登录态切换（四族统一
  `agent_switch_account`：Claude/Codex/Grok 官方 CLI logout→login；Antigravity 隔离
  `GEMINI_HOME` 重授权后原子替换 live token；Codex 只读 `auth.json`，多账号池/粘性/
  持久 rest/`#account` 已删；Antigravity 自建池已撤，仅留思考签名最小版：signed call id、
  400 全 skip 重试、est 0）、Grok/xAI 五修（xai_body 整形、pattern 扩面、回放 custom id、
  custom 整数豁免、config.toml BOM）、tool-loop guard（请求侧 8/9 轮 + 流侧 256/24 截流，
  默认开、`MARIONETTE_NO_LOOP_GUARD=1` 关）、image_shrink（`imageSide` 256–8192，
  默认关；自定义来源可在对话框设置 → credentials → 来源同步 → 引擎 `provider set
  imageSide=`）、Codex WS 默认开（`MARIONETTE_CODEX_WS=0` 关，失败回退 HTTP）与本地
  来源模板预填。红线与边界见 AGENTS.md「上游跟进二批」节。
- **剩余队列**：continuation 的 anthropic prefill 半边与 messages/responses 翻译
  路径续答、Claude 桥 gap 1（savedSession/replay/branch 家族）、Claude 思考签名、
  WS permessage-deflate/分片延续帧、Codex 自动花周 reset（不做）、redact 的
  crypto.go/more.go 附加规则与用户词表、HEIC（红线）、Antigravity 文本签名/多
  signer/大签名文件存储（最小版只内嵌 tool-call 签名）、新厂商预设（vendor_presets
  仍 7 家；本地来源走模板预填）、`/v1/embeddings`、`/v1beta/interactions`、
  imgmask/PP-OCR、System One / Decisions 智能路由组（不做）；结构性：订阅账号
  作为组成员不参与失败转移。多账号池不做（单登录态产品定案）。
- **magpie 回退 SKU 导入（2026-12-16 修）**：上游 v0.1.6463 重写 `body_cap.go` 的
  合身判定（旧锚 `page := !byteCapRefusal(res.StatusCode, b)` 没了），
  `tools\import-magpie.ps1` 改钉新行 `explicit := byteCapRefusal(...)`（旧锚仍兼容
  ≤ v0.1.6462 的钉版）；同时把目录复制改 robocopy 并 `/XD testdata`（上游 275
  字符 fixture 路径会打死 PS 5.1 的 `Copy-Item`）。沙箱实测 v0.1.6552 导入 + 种子
  `go build` 通过。**vendored 快照仍 v0.1.4999，未升级**；升级前先跑
  `npx tsx scripts/upstream-watch.mts --verify <tag>` 在隔离 worktree 里量体积、过合同。
- **T13 真 key 对账**已完成核心来源；剩余边缘组合继续按真实使用补。
- **T14** 已把 Rust 翻为默认 SKU；magpie 回退保留一个稳定发布周期。
- **历史对照（v0.1.4514 → v0.1.4824，2026-11-26）**：当时的 P2 列表现已全部清账
  （空回复/无名调用/item id/compact 在 2026-12-16 批补；Gemini 思考余量不可达；
  Claude 桥 rest 分级随候选循环批补上）。
- **Antigravity（Gemini 订阅）对话桥**（2026-11-26 从 v0.1.4514 移植，此前 Rust 引擎
  只有这一族的额度行、开关空转）：红线与差距全表见 AGENTS.md「Antigravity（Gemini
  订阅）对话桥」节。仍缺的：`dropPseudoCalls`、GIF→PNG、Google 搜索执行 / 图片生成工具、
  多 signer / 文本签名存储、被拒记忆（agForeseeing）、`catalog.Decorate` 的窗口补全
  （2026-12-16 已补思考签名最小版；多账号池按单登录态定案不做）。
- 各模块差距清单在**各自头注**（最重的是 claude_account.rs 14 条；2026-12-16 批
  补了首帧前状态码、safeguards 分类、缓存 TTL 选择、首轮渲染、服务端工具剔除、
  工具名 64 上限，savedSession 家族仍缺）。
- 上游行为参照文档：`../magpie-upstream/docs/subsystems/{gateway-routing,providers-accounts,claude-subscription-bridge}.md`。
- 本手册蒸馏自：AGENTS.md「上游移植管线/引擎方言与子系统批次/引擎 Rust 化」段 +
  `docs/plans/plan-engine-rust.md` 全账本 + 收尾/收尾2 批（2026-11-18）实作。
