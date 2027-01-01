# 内存与体积：引擎内存、WebView2 挂起、空闲会话压制、最小化与焦点

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/main.rs 的窗口事件、engine.rs spawn、process_util.rs Job Object、vendor/wry、src/lib/sessionSuspend.ts。

本页各节：

- 资源优化批（2026-10-30：引擎内存 / WebView2 挂起 / dist 瘦身）
- 内存压制批（2026-11-06：多开不涨 / 空闲会话压工作集 / 卡顿源）
- 还原后键盘失灵（2026-11-13 批四：WebView2 焦点错位）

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
   **Agent 启动的命令**由 `terminal_runtime.rs` 单独管理。不同进程可能使用相同的
   Agent 会话号。读取、等待、停止和释放都要核对所属的提线木偶对话。
   退出对话仅释放该对话的命令。启动前和登记前检查发起进程是否仍有效。
   等待退出不能持有全局登记表锁，也不能把一段时间没有输出当作退出。
   每个对话只裁剪已退出命令的历史，运行中命令仍需保留。
   后台列表读取失败时保留上次确认的活跃会话，显示核对中，刷新成功后才更新休眠判断。
   停止动作携带命令编号和对话编号，未收到确认时提示用户并立即重新查询。
   用 `terminal_runtime::tests`、工作台 `command-status` 和桌面 S56 复核。
3. **空闲会话工作集压制（X3）**：前端 60s 巡逻 tick 对「waiting 且安静 ≥2 分钟
   （`sessionSuspend` 的 `TRIM_QUIET_MS`）且不在 busy 豁免集合（子代理/ACP 终端/
   定时发送/待决权限卡）」的会话调 `trim_session_working_set` ——Rust 经 job 枚举
   进程树逐个 `EmptyWorkingSet`（页面转 standby，任务管理器「专用工作集」列肉眼
   可见回落；提交内存不变）。同会话 15 分钟不重复。**红线：只许打在 waiting 会话
   的树上，禁止对 running 会话/主进程/WebView2 进程调用**（活跃流会疯狂换页）。
   不做 LRU 数量上限（用户主权，2026-11-06 定案——别再提）。
4. **主窗最小化 → webview TrySuspend**（main.rs `MINIMIZE_SUSPENDED`）：Resized
   事件看 `is_minimized()`。Windows 先由 `window_suspend.rs` 检查页面是否仍在准备发送。
   `promptPreparation.ts` 分别跟踪编辑器确认与实际交给 ACP 的过程，消息出现在对话流中时，
   Agent 可能还在启动。主窗最小化或收进托盘时等发送交接结束，再对 WebView 调用 hide。
   原生线程不等待脚本回调。恢复时作废待挂起操作并配对 show，Focused(true) 兜底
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

