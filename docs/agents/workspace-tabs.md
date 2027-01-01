# 标签条与窗格：收纳盒、文档标签、分屏树、标签分组与右键菜单、浏览器窗格标签

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src/components/SessionTabs.tsx、src/lib/splitWorkspace.ts、tabGroups.ts、tabMenu.ts、BrowserPage、DocPage、MemoBox、detachedWindow.ts。

本页各节：

- Memo Box and detached surfaces (edge docking removed, 2026-12-03)
- 文档标签页（2026-11-17 并入 Surface）
- 收纳盒强化 + Surface 进分屏（2026-11-18）
- 标签右键菜单（2026-12-12）
- 标签分组的折叠不变量（2026-12-14）
- 浏览器窗格标签（2026-11-17 P1–P4；2026-11-18 起为分屏树窗格标签；2026-12-08 起浏览器是标签组）

## 项目切换与标签激活

- `SessionTabs` 按当前项目筛选。活动的项目外文档临时保留，切回项目内对话后收起。项目内文档仍可切回。同名项目按 ID 区分，选择器可查路径。
- 有拖拽的标签在指针松开时决定是否选中。键盘和辅助技术发出的 `click` 可没有指针事件，使用 `detail === 0` 补足这条路径。鼠标点击只处理一次，拖回原栏取消时保留当前文档。
- 对话的 `aria-selected` 以当前显示的标签为准。在文档页中，后台对话仍然存在，但不能同时标为选中。回归入口为工作台 `navigation-narrow` 和 `project-menu`。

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

