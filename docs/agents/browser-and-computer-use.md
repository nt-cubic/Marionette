# 内置浏览器（CDP、批注、ref lease）与 Computer Use

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/browser/*、tools_mcp.rs 的 browser 分支、src-tauri/src/computer/*。

本页各节：

- 内置浏览器标签（2026-10-31，批次 2）
- 浏览器元素批注（2026-11-17，DevTools 式拾取 + 框选）
- 浏览器 ref lease 与 browser_help（2026-11-18，ego-lite M0/M1）
- Computer Use（2026-10-31，批次 3）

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

