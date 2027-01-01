# 事件投递与转录持久性：转录分页、落盘、游标、投递日志、WebView2 自愈

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src/app/acp/acpInbox.ts、src/app/useSessionRails.ts、src-tauri/src/acp_emit.rs、acp_journal.rs、storage.rs、webview_recovery.rs。

本页各节：

- 内存压力韧性批（2026-10-31：转录分页 / 落盘减压 / 启动解卡 / 关窗兜底）
- WebView2 自愈：JS 死了重载网页，JS 活着不出帧重启 GPU（2026-12-05 / 2026-12-06）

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
- **收到第一条事件之前**　普通本地提问可能早于 Agent 初始化保存。若尚无已处理序号和历史游标，发送时把起点置为 0。本次进程内的 `user_message` 末行带 0 时从第 1 条补收。旧进程、没有盖戳的行、其他类型的零值均不给起点。启动进程前的临时提示没有转录内容，直接显示，不占序号，也不把启动参数写进投递日志。S44、S45 检查首行从 1 开始以及保存的提问带有效游标。`verify-acp-inbox.mts` 固定从 0 恢复并同时送达重复事件。
- **内存里的事件永远不带戳**：`parseTranscriptEvents` 丢未知字段，fork / 编辑重发的 `writeTranscript`
  不传游标 = 不盖戳。别给别的写盘点「顺手带上」游标。
- **投递日志先记后发**（`acp_journal.rs`）：`emit_acp_event` → `record` → emit。文件
  `~/.marionette/acp-journal/<sid>.jsonl`，行 `{"s","k","m","d"}`；每会话一个 writer 线程 + 有界队列
  （4096，`try_send` 满了丢弃并计数）——**绝不反压事件派发线程**。8MB 轮转成 `<sid>.<gen>.seg.jsonl`；
  转录每落盘一次 `note_applied(appliedSeq)` → 被追上的段整段删除（O(1)）；会话停掉且游标到末尾 → 全删；
  **启动时整目录清空**（`clear_previous_run`，上一次运行的 seq 对这一次没有意义）。逃生门
  `MARIONETTE_DISABLE_ACP_JOURNAL=1`。只存 RAW 事件拷贝，**不整理、不生成转录**（P0-2 sole-writer）。
- **磁盘暂时不可用**　写入线程从已写字节处继续，首次等待 40 毫秒，之后逐次加倍，最多每秒一次。单条记录仍占用原来的有界队列之外的一个处理位置。队列满时拒收新记录并计数，界面继续接收实时事件。会话停止后如果仍然写不进去，记下无法保存的条数并让出文件。重连时新线程等前一名写入者或清理任务释放文件，再接着现有分段编号写入。
- **页面先恢复**　若日志尚有积压且本页有缺口，或文件暂时无法读取，`acp_replay_events` 返回 `ACP_JOURNAL_PENDING`。`acpInbox.ts` 保持原游标，依次等待 100、200、400、800、1600、2400 毫秒后最多重试六次，沿用原有 15 秒总超时。耗尽后保留补收操作供用户重试。其他会话照常收件。完整的内存页无需访问磁盘。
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
- **在运行中复查会话列表**　主窗口启动读完后，Windows 只监听已加载项目和普通对话的会话索引所在目录，不递归。仅 `index.json` 的变动触发按组复查。发生监听中断或溢出时核对已挂载的组，回焦时复查过期项，窗口隐藏时合并请求。空闲期间不轮询。项目库和启动失败组不自动挂载，外部 CLI 历史仍由用户主动导入。
- **后台读取边界**　`storage/live_shelf.rs` 依据登记表确认项目路径，不迁移目录、不恢复备份、不写进程状态。主索引缺失、损坏或归属冲突时保留当前列表，失败后自动再试一次，仍失败给出重试。前端 `liveShelf.ts` 只合并列表字段，保留有草稿、运行中、待撤销和已打开的会话。不以目录事件改写模型、转录或标签树。用 `verify-live-shelf.mts` 和桌面 S34、S35 复测。
- **启动的读取范围**　没有存活的 ACP 进程时直接跳过冷裁决。有进程且能确定全部项目归属时才缩小扫描范围，任何一个归属未知时仍按原路径检查。正常项目索引通过 `storage/shelf.rs` 读取，项目盘检查和只读解析在共享锁外执行，返回前复核当前登记路径和写入标记。写入会话索引必须经过 `write_sessions`，更新项目表必须经过 `write_projects`，以保证并行读者作废。需要恢复备份、写回退出状态、读取期间发生写入等情况都走原加锁路径重新读取，绝不回写快照。前端等待超时不会取消系统磁盘 I/O。
- **投递失败**　`acpInbox.ts` 区分历史读取、事件回补、事件处理、显示刷新和不可恢复的序号缺口。`DeliveryNotice` 按会话选择待处理问题，优先修复历史与回补。按钮调用 `retrySession(sessionId, kind)` 只重试对应环节。若 handler 抛错前已有副作用，用户应先核实结果。缺口只能提示核对。未落盘的暂停队列只保证同一页面、同一存储交接，不跨进程承诺恢复。离线验证见 `verify-acp-inbox.mts`、`verify-delivery-issues.mts` 和 `workbench.mjs delivery`。
- **转录保存失败**　`useSessionRails.ts` 的串行队列统一处理追加、整份写入和补读开头。写入失败撤销前缀记账。缺失前缀时禁止只把最后一页写回。当前会话用 `DeliveryNotice` 显示保存提示，重试只进入同一个保存队列，不重复发给 Agent。补读失败时也通知原生窗口。
- **未保存时关闭**　`window_support.rs` 记录已知写入失败的会话。主窗退出、托盘退出与退出命令共用一次确认，默认取消，确认只对同一批未保存会话有效。关闭到托盘不退出。已知保存失败的独立窗口先重试，成功才交回主窗。保存成功或明确删除后清除标记。此保护针对已知失败，不保证在首次写入完成前强杀进程可以恢复。
- **进程中断**　`list_sessions_healed` 将已经没有对应进程的会话标为退出。只有原先正在运行的会话才带 `recoveredRunning`。加载历史时，若当页完整、没有本次进程的游标，且末尾为未结束的回复、思考或未获回答的用户消息，普通对话显示核对提醒。保留已写入的内容和草稿，不自动发送。进入新回合后清除标记。Chief 会话仍走自己的事件回填。
- **遗留工具状态**　加载未分页的完整记录时，若修正工具状态的写入失败，按磁盘原文登记已保存的部分。修正只保留在当前内存里，用户可以通过同一个保存入口重试。写入失败不能登记为已保存。
- **场景回归**：`node scripts/verify-durability-e2e.mjs`（隔离实例与模拟 Agent，含 S44、S45 两种恢复顺序和 S46 至 S48 保存与关窗、S50 进程重启和 S51 只读记录修复，见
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


### 连续粘贴与暂存失败

- 长文本与图片异步保存，同一个输入框按粘贴顺序提交结果。处理时以最新的草稿、尚未画到屏幕上的光标为准，切走后仍回到原会话。编辑器重新渲染之前不要从旧 DOM 取第二次插入位置。
- 重用已有文本文件前逐字节核对。重名的内容已被更改或读不到时不覆盖。图片以排他方式创建，撞名再试。暂存文本失败时，只有包含现有图片和文件路径的整份草稿序列化后不超过 64 KiB 才插入原文，否则保留原草稿并提示复制或分段粘贴。复制需要点按钮。禁止自动发送。
- 浏览器 `draft-paste` 模拟逆序返回、切换与暂存失败，桌面 S55 以实际读写、重启及等长文件改写复测。两者都用合成粘贴事件。

### 发送前拒绝与回执不明

1. `send_acp_prompt` 的 Rust 返回错误用 `{ code: "prompt_not_sent", message }` 表示当前请求没有进入该进程的发送队列。前端通过 `PromptNotSent` 辨认。校验共享来源与读取全部附件都要在提交之前完成，缺任意图片就指出序号并拒绝整次发送。
2. 主对话先写提问，保证重载可恢复。确认未发送时按本次消息 ID 撤回临时记录，把原内容还给未改动的输入框。如果用户已经开始写下一条，就将上次内容单独保留在暂停队列。队列内容应由用户显式编辑、重发或移除。首次历史补发、记忆注入也要保留下一次机会。
3. IPC 映射失败、断连或没有收到返回值时，Agent 可能已经接收。不能仅凭错误文本认定未发送，不能自动再发。提交成功仅说明已进入进程发送队列，模型完成和工具执行另看后续事件。
4. 浏览器运行 `node scripts/ui/workbench.mjs not-sent stop images` 覆盖可编辑草稿、已有新输入和图片。Windows 运行 `node scripts/verify-durability-e2e.mjs --only S16,S20,S28`，以假 Agent 实际接收数核对恢复和重发行为。

### 对话状态与移出项目

- 窗口恢复后，同一批重放可能包含多轮开始和结束。界面立即更新，落盘由 `sessionStatusWriter` 按对话串行处理。写入期间只保留最新的待存状态，最终状态失败时再试一次，仍失败则记警告。不同对话各自推进。拆出窗口前等待本对话的写入完成。用 `node scripts/verify-session-status-writer.mts` 和桌面 S9 验证。
- 从项目库移出项目时，先用 `preview_project_removal` 核对路径、会话和活动。确认时再次核对，凭据五分钟失效。项目离线、对话有变化、文件监听报告更改或仍在运行时，应保留项目并重新检查。移出只更新项目库，原目录和历史记录留在磁盘。桌面 S59 覆盖确认期间的变化。

### 资源管理器的路径交接

Windows 的「在此处打开」接受目录和文件。文件只用于定位父目录。无参数的第二实例请求唤起主窗口，不创建对话。已运行的主窗口恢复并完成工作区加载后才领取下一条请求。写入方使用独占创建，最多等待八秒，不能覆盖上一条。退出码 0 表示交接文件已写入，不能据此判断页面是否已打开。无效路径返回 2，交接写入失败返回 1。

调试版启动时跳过右键菜单注册。测试发布版本时也要传递 `MARIONETTE_SKIP_SHELL_REGISTRATION=1`，因为重定向用户目录不会隔离 Windows 当前用户的注册表。桌面 S61 验证真实进程交接，不调用用户的资源管理器或编辑器。

### 会话详情里的本地服务

只核对正在运行的 ACP 终端输出中的回环地址。提醒和详情都按会话、终端、启动时间与来源地址确认归属。点击旧提醒时，在检查连通性前后核对当前会话。切换项目、换进程或关闭偏好后不能用旧提醒打开地址。

之前连通过的地址，在终端列表读取失败或探测报错时显示「状态待确认」，明确停止或无响应时显示「暂时无法连接」。两者都没有打开操作。旧状态短暂保留，恢复后可再次打开。没有发现服务时不占行。窗口隐藏时跳过检查。

桌面 S62 用模拟 Agent 启动一个独立的本地 HTTP 服务。测试进程通过临时文件通知服务退出并等待关闭回执。WebView2 最小化时可能暂停，不能由其发起停止命令来模拟后台退出。组件测试另覆盖中英文、读取失败、恢复、终端编号复用与过期。
