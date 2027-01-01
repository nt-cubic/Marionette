# 对话流渲染：富文本、流式节拍、滚动跟随、图片小节

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src/components/TranscriptView.tsx、SessionView.tsx、MarkdownBody / PacedMarkdown、src/lib/streamPacer.ts、transcriptScroll.ts、useVirtualWindow.ts、seenImages.ts。

本页各节：

- 富文本渲染管线（2026-10-26 接线定稿）
- 对话图片小节（2026-11-09，右栏「图片」+ 大图查看器）
- 对话手感（2026-12-10：流式节拍 / 按块渲染 / 跟随与阅读 / 原地滚动）

## 上下文压缩记录

- 见 `src/lib/compaction.ts`。独立事件、摘要片段和 `session_info_update` 中的压缩记录写入 `notice`，同一会话、同一轮、同一压缩编号只生成一行。结束后忽略迟到的片段，完整摘要可补全同一结果。旧记录继续可读。
- 只有 Agent 报告了正整数才显示前后数量。展开后用纯文本展示，复制按钮只复制摘要。中断后没有结束状态的记录在重开时显示结果未确认。原始消息和账本独立保留。
- 回归覆盖 `scripts/verify-compaction.mts`、`node scripts/ui/workbench.mjs compact-row` 和 Windows S39。

## 富文本渲染管线（2026-10-26 接线定稿）

MarkdownBody 之上的懒加载富文本（公式/代码高亮/流程图/生成式卡片）。库件在 `5adf569` 入库、本次接线；改前先过这几条：

- **分流顺序**：`MarkdownBody` 先跑 `richMarkdown.ts::scanRichFeatures`（纯字符串扫描，围栏状态机与 micromark 同口径——info string 按**首 token** 小写比对；围栏外的守卫式 `$x^2$` 候选（`inlineDollarMath.ts::hasInlineDollarMathCandidate`）也算数学提示，裸 `$` 金额仍不算）→ `mathPack.ts::useMathPack` 懒载 remark-math + rehype-katex（`singleDollarTextMath:false`，裸 `$` 恒字面）→ `MdPre` 按 code 子元素 className 的语言路由：`mermaid` → `MdMermaid`、`spec` → `SpecCard`、其余 → `MdCodeBlock`（shiki 200ms 防抖 + 120 块缓存，虚拟列表重挂载不重高亮）。
- **守卫式单美元行内公式（2026-11-09，移植 codeg inline-dollar-math）**：`inlineDollarMath.ts::normalizeInlineDollarMath` 在 `normalizeMathDelimiters` **之后**跑——紧贴、同行、像 TeX 的 `$…$`（`$x^2$`、`$E=mc^2$`、`$f(x)$`、纯字母符号）重写成 `$$…$$` 行内；货币对（`$5 to $10`）、shell 展开（`$HOME`/`${…}`/`$(…)`）、代码/行内代码/原始 HTML（mdast 按位屏蔽，含流式未闭围栏）、display 围栏内部、读不懂的一律保持字面。改守卫条件 = 先跑 `verify-inline-dollar.mts`（57 项，两个字面场景是刻意保护面）。
- **math 归一化别动围栏内**：`normalizeMathDelimiters` 只在围栏外做两件事——`\[..\]`→`$$..$$`，**整行只有一对 `$$..$$`**（body 无 `$`）的转成多行 block 形式。后者是因为 micromark 的 math **flow**（display）要求 `$$` 后接行尾，单行 `$$E=mc^2$$` 原本只解析成段落内 text math（inline）。prose 里嵌着的 `$$..$$` 保持 inline。先跑 `prepareMarkdownForRender` 再归一化（修好围栏才判得准）。
- **hooks 顺序红线**：`MarkdownBody` 的 hooks（scan/useMemo/useMathPack）必须在 `if (!text) return null` **之前**——text 在空/非空间翻转时早退会打断 hook 链。
- **spec 卡片（生成式 UI）**：`SpecCard.tsx` 渲染 `specSchema.ts` 校验过的 card/table/steps/chart/canvas。chart 是零依赖手绘（bar=flex 条、line=SVG polyline、pie=stroke-dasharray 圆环），系列色走 `.md-spec__series-N` 自定义属性（主题 token 派生，深浅主题免费）。actions 按钮**只派发** `SPEC_ACTION_EVENT`（`marionette:spec-action`，detail=prompt 字符串），`App.tsx` 按触发按钮所属的 `data-spec-session` 确定目标。只有直接发给 window 的旧快捷键事件使用焦点会话。结构化画布引用先在对应输入框内预览标题、目标和所选内容，明确追加前不改草稿，任何情况下都不自动发。筛选或收起分组时保留选择并提示隐藏计数。有效载荷变更才重置卡片，追加后续正文保留当前状态。`node scripts/ui/workbench.mjs canvas insert` 验证分屏与追加。解析三道防护（JSON 容错/原型污染+深度/形状+尺寸上限）+ React 错误边界兜渲染异常；流式未闭合的 spec 围栏只显示接收状态，停止后仍未闭合或数据非法才展示原文。用户输入、引用段落、思考和外层代码示例保留为代码。
- **画布阅读位置**　`ConversationCanvas.tsx` 用 `CanvasOwner` 提供的消息对象做 WeakMap 键。按块和围栏位置区分同一条回复中的画布，校验内容一致后才恢复选择、筛选、折叠组与内部滚动位置。切换筛选条件回到第一项，折叠或虚拟列表回收不清除。只在内存中记住交互，重载记录、重启应用或替换消息对象后不保证保留。见 Windows S36 和 `scripts/ui/conversation-canvas.mjs`。
- **类型坑**：`requireStr` 必须是 `{ok:true|false}` 判别联合——可选属性联合在真值检查下不收窄，`string|undefined` 会漏进严格调用点。CSS 导入类型来自 `src/vite-env.d.ts` 的 `vite/client`（katex css 动态 import 靠它）。`remarkPlugins` 里带配置的插件要显式元组类型，数组推断进不了 `PluggableList`。
- 样式在 `src/styles/rich-markdown.css`（经 app.css @import，位于 transcript.css 之后）；shiki 双主题 span 颜色 = `var(--shiki-dark)`，`[data-theme="white"]` 下切 `--shiki-light`。
- 回归：`npx tsx scripts/verify-rich-markdown.mts`（scan/归一化/spec schema，24 项）。

## 对话图片小节（2026-11-09，右栏「图片」+ 大图查看器）

设计稿：画布「v2 · 图片（对话里读到的图）」。改前先记：

- **数据现算，不新增存储**：`lib/seenImages.ts::collectSeenImages` 从当前对话事件折出（You 卡 `attachments` + `tool_call` 的 `images` / 路径），同一张图只算一次、时间与定位取最近一次；`useSeenImages` 节流（1.5s 前沿 + 后沿，结果没变不换引用）——流式每个分块都会 bump events，别在 App 里直接 `useMemo` 扫。只统计**已加载**的对话（`isHeadTruncated` → 页脚提示），更早的随「加载更早」增加。**回复正文里的图也收（2026-12-16，`via:"reply"`）**：`replyImageTargets` 用 mdast 解析，代码块里的不算；只在回复里出现过的图标 `replyOnly`，不计入 token 估算。文案口径是「读到 / 附上的图」，**不是「模型看过」**——我们只知道发了什么。
- **「在对话中定位」**：App 派发 `marionette-locate-seen`（`{sessionId, ref}`），SessionView 用 `findSeenEventIndex(visibleEvents, ref)` + 与查找命中同一套 renderUnit 定位，给该单元加 `is-locate-hit` 1.4s。**下标必须按 `visibleEvents`（去掉 file_change）算**，renderUnit 的 index 就是它的下标，别换成 displayEvents。图在折叠的过程卡里时闪的是整张过程卡。
- **能不能看图 = 三态，只信别人报的**（`lib/imageSupport.ts`）。Agent、原生模型或共享模型目录任何一层明确拒绝图片都判为 `no`。其余情况下，模型目录明确支持就判为 `yes`，否则为 `unknown`。草稿有图片时对 `no` 标明限制来源，对 `unknown` 只提示尚未确认。移除最后一张图片后提示消失。查看历史时不根据当前能力推断以前是否送达。来源：agent 层是 ACP initialize 的 `promptCapabilities.image` → Rust `CapabilitySnapshot.agent_prompt_image: Option<bool>`（None = 没说）；模型层是 `availableModels[]` 里的 `model_entry_images`（尽力而为：布尔 `supportsImage(s)`/`vision`、`inputModalities`/`modalities[.input]`、`capabilities.*`，**没有任何按模型名猜的表**）→ `model_images`；桥接模型（`marionette/…`）走引擎目录的 `engine_model_images` 命令（读缓存目录，不拉起引擎）。**坑**：magpie 对没有任何元数据的条目（`context_window == 0`）把 `images` 默认成 false，那是「不知道」不是「不能」——`image_flags_from_rows` 只报 `images == true` 或带元数据的条目。**旧字段 `prompt_image: bool` 仍恒为 true（发送路径不变），别把它当 agent 的真实声明读**；agent 明确报 `image:false` 时发送仍会带图块（与以前一致），要不要拦是单独的产品决定。本机日志实测：目前见到的 agent 都报 `image:true`，原生 agent 的模型列表里没有见到任何模态字段，所以原生模型多数是 `unknown`。
- **组件**在 `components/seen/`：`SeenThumb`（共用缩略图，左缘 2px 来源色条：绿 = 你附的、`--agent-ink` = 工具产生的）、`SeenImagesSection`（右栏小节：默认一行 4 张 + 「+N」，展开 3 列按「刚刚/今天/昨天/M·D」分组、可切 全部·你的·工具，一次最多 60 张；开合存 localStorage `marionette-seen-images-open`）、`SeenImageViewer`（← → 翻页、L 定位、Esc 关；缩放拖拽用 `lib/usePanZoom`，`ImageLightbox` 也改用同一个 hook，行为不变）。图片走 asset 协议懒加载（`SeenImageImg`，失败回退 Rust 读取），**别把整库解成 data URL 放进内存**。样式 `styles/seen-images/`，i18n 片段 `fe-seen{shell,rail,view}`。分区组件由 GLM 5.3 子代理按简报实现。
- 回归：`npx tsx scripts/verify-seen-images.mts`（收集 / 去重 / 分组 / 定位 / 三态）+ `cargo test --bin marionette -- model_entry_images model_images_come_from image_flags_skip`。

## 对话手感（2026-12-10：流式节拍 / 按块渲染 / 跟随与阅读 / 原地滚动）

不换渲染栈，把「字怎么出来」做到位。方案在 `docs/plans/plan-text-feel.md`，表面规矩进
`docs/guides/ui-language.md`「动效」。改对话流的渲染、滚动或流式上屏之前先记这几条：

- **MarkdownBody 按顶层块渲染**（`lib/markdownBlocks.ts`）：流式时只有正在生长的那一块
  重新解析，前面的块连 DOM 都不动（也是选区不被流式 tick 冲掉的原因）。切点只认「结束
  一个顶层块的空行」；**文末的空行要等下一行到了才算边界**——这保证已定的块永不再变。
  链接引用定义单独收集；只有定义的块不产出；出现脚注定义的文本整篇并成一块（脚注是
  全文级的）。逐块渲染必须和整篇渲染**逐字节相同**，流式期间和结束后都不许换一种投影。
  hooks 仍在 `if (!text) return null` 之前。回归 `npx tsx scripts/verify-markdown-blocks.mts`。
- **流式节拍器**（`lib/streamPacer.ts` 控制律 + `lib/useStreamPacer.ts` 帧驱动 +
  `components/PacedMarkdown.tsx`）：到达是一块一块的（后端节流 / 推理步 / 突发），上屏按
  帧匀速放出；游标永远不超过已到达，速率跟着到达速率的自估计走，想要的积压只是一个
  到达间隙的零头（不是固定延迟）；回合结束还有押着的就在 90ms 内线性排空；页面停帧
  250ms 以上直接放出。**只节拍这张卡**——转录、落盘、别的消费者照旧按到达走，绝不回写。
  切口落在词边界，不留裸的块标记（`##`、```` ``` ````、`1. `）和写了一半的表格行；文末
  那一行是实时的边，照常显示。卡重挂（虚拟窗口、切标签）从已显示的长度续，不重放
  （差 400 字以上直接跳到末尾）。reduced-motion、正在长的块超过 1600 字（每帧重解析太
  慢）→ 不节拍。`MarkdownBody` 的 `immediate` 给节拍器绕过 `useDeferredValue`（否则会
  慢一帧）。`live = durationMs == null && viewRunning`——冷启动恢复出来又没盖时长的回复
  不能被重新打一遍。标准视图的回复卡、员工聊天的回复都走它；调用块里的思考预览**不走**（2026-12-18：思考是整段突发、间隔很长，节拍器把一段摊到整个间隔里，六行小窗在字早已到齐后还在打字好几秒）；工具
  输出与 `WebReplyBody` 不走。**一种速度一种行为，没有快流开关**（2026-12-10 晚照 Rune 重做）：节拍器永远在滴、
  淡入永远开，快流只是滴得快。下午加的「量行宽 → latch 成 fast 关淡入」、每帧
  `MAX_STREAM_STEP` 56 字帽、`REVEAL_QUEUE_MAX` 淹没落地、`FRESH_BAND_MAX` 淡入带宽
  **全删了**——它们都在给「淡入队列无上限、文字躲在透明队列后面」打补丁；队列按 Rune
  封顶之后它们没有存在理由，留着只会中途换模式（那一下就是卡）。期望积压保留到达
  间隔 × 0.9（Rune 0.65；0.9 是实测过不再断流的值）。回归
  `npx tsx scripts/verify-stream-pacer.mts`（17 项）。
- **没人在看的时候不演出（2026-12-14，恢复补账）**：最小化 / 托盘隐藏会冻住页面，
  整场回合的事件在 WebView2 里排队，回来时一次灌入。旧行为按 200 条一片应用，回复卡
  从开头一路长出来（实锤「已完成的内容又从头流一遍」）。现在 `lib/revealCatchUp.ts`
  在可见性恢复时开一个补账窗口：ACP 收件箱整批落定（3000 条以内一次吃完；分片也只是
  几次静止的落定），窗口内 `PacedMarkdown` 直接显示全文——不节拍、不逐词淡入、
  回合末的回复底栏不展开；窗口在积压排空 300ms 后关闭（硬上限
  4s），之后真正新到的字才恢复流式演出。`useStreamPacer` 的 `settle` 让挂载也全量
  （短回复不再从 0 播）。`MarkdownBody` 在 wordFade 关闭的渲染里同步 `wordLastLen`，
  否则窗口关闭后第一段新字会把整段补账再淡一遍。别改成「恢复后固定静音 N 秒」——窗口
  跟着收件箱排空走，持续输出的回合不会把演出一直压着。回归：
  `npx tsx scripts/verify-reveal-catch-up.mts`。
- **滚动热路径（2026-12-16，「卡一下卡一下」的根因批）**：
  ①**阅读时位置归浏览器管**：列表不贴底就挂 `is-reading`，用原生 `overflow-anchor`，量到新行高
  **不许再写 `scrollTop` 补偿**——JS 补偿晚一帧，读者看到的就是内容自己跳（真机实测一次上翻
  10 跳、最大 118px；现在 0）。贴底时才由钉底逻辑写。「加载更早」按事件身份锚定。
  ②**滚动位置放 ref，不进 state**：只有挂载的行区间变了才重渲染，而且只渲染 `VirtualRows`，
  不渲染整个 SessionView。
  ③**CSS 里不许出现会让整张列表重算样式的选择器**：`* + *`、裸 `:nth-child`、`body:has(...)`、
  最右侧没有类名的 `:not():has()`。虚拟列表每插一行，这类规则都会让几千个元素重算。
  KaTeX 固定 `output:"html"`（`KATEX_OPTIONS`）也是这个原因：MathML 的浏览器内置样式带 `:nth-child`。
  ④**对话流里只放缩略图**：`image_preview`（Rust，最大 1024×720，带宽高）→ `useLocalImage` →
  `<img decoding="async" width height>`；原图只在查看器里加载，别再转 base64。
  尺子：`node scripts/verify-durability-e2e.mjs --scroll`，`slips` 必须是 0。
- **虚拟窗口的两条命门**（`lib/useVirtualWindow.ts`）：
  ①前缀和的重算起点只在**被消费时**清零（`createRebuildTracker`）。旧实现把起点放在
  state 里、又在 effect 里重置成「干净」，rAF 里排队的「从第 0 行重算」会被同一次提交
  的重置盖掉——48 行一次性量完的那批就丢了，坐标表按 48px 估值算了一整个会话，总高
  只有真实的一半。
  ②「这一行在视口上方」按行的**真实位置**判（`offsetTop`，列表是 offsetParent），不按
  前缀和——前缀和晚一帧，错位时会把视口里的行当成上方的行，每次长高都去补 scrollTop，
  读者被拽走（实测一轮 3098px、56 次）。切换列表那一次提交里量的行本来就是真实高度
  （`switchedRef`），没有估值要纠正，不许动滚动。
- **应用自己写的滚动不算读者离开**（`transcriptScroll.ts::isOwnScrollEvent`）：钉的
  scroll 事件晚一帧才到，那时下一块可能已经长在下面（≥80px）；只看「离底多远」会把正
  在跟随的列表判成读者走了，回复的后半截全在屏幕下面（32ms 节奏实测 4450px）。钉之后
  记下位置，**一次写入对应一次事件**，之后同一位置的滚动仍是读者的。别删这条去换
  「更灵敏」的贴底判断。
- **发送即回末尾**（SessionView `latestPromptKey`）：读者往上翻着发消息，视图回到新消息
  （每个聊天都这样）；agent 自己做的事不动读者。按「末尾那条非 synthetic 的
  user_message 换了」识别，第一次看到某个对话（打开、切换、恢复）不跳。已经在底部时
  不走 `jumpToBottom`（省一次全量重测）。
- **长对话更换可见行**。虚拟列表跳转可以在总条数、挂载条数都不变的情况下替换屏幕上的所有行。
  `TranscriptView` 只监听列表的直接子节点增删，在尺寸回调前解除已卸载行的监听并接入新行。
  桌面帧采样也要及时换掉它自己观察的尾行，否则测试本身会制造 `ResizeObserver loop` 错误。
  流式测试记录这类错误并判为失败。保留浏览器的原始错误事件。
- **减少动效**。不要全局设置正值的 `transition-duration` 来模拟关停。
  默认的 `transition-property: all` 会让列表占位高度滞后一帧，放大窗口后可能持续来回跳。
  `paged-history` 会检查前后两页、最后一行、占位高度和连续帧。动效打开时保留滑行。
- **切换对话后保留阅读位置**。`SessionView` 让 `TranscriptView` 以 `session.id` 为 key。
  让旧列表在自己的行卸载时记录滚动位置，避免读到新对话的高度。不要把这个 key 扩大到输入框。
  `useSearchJump` 只让仍然有效的请求定位消息。跨对话查找失败或取消时，通知提供“返回原对话”。
  用户自己切走后丢弃迟到的查找结果。回归场景见桌面 S33 和工作台 `jump`。
- **向前翻页时保持读到的那一行**。磁盘读取期间用户可以继续滚动。
  `VirtualRows` 在 React 提交前用 `getSnapshotBeforeUpdate` 记录首个可见行和它距列表顶部的偏移，
  插入后在绘制前按差值调整一次。普通阅读仍交给浏览器。
  `useHistoryOrigin` 分开跟踪可见事件和渲染行的起点，连续工具会并成一行。
  保留 React key 时使用相对下标，查找、提问序号和跳转仍用当前实际下标。
  `useVirtualWindow` 在选择窗口前平移已测行高，提交后才更新共享缓存。
  回归用 `node scripts/ui/workbench.mjs paged-history locate` 和桌面 S32、S33。
- **「回到底部」的滑动与落点**（2026-12-10，移植 Rune `Tx::scroll_to_bottom` +
  `motion::GLIDE`）：`jumpToBottom` 用临界阻尼弹簧（`GLIDE_SECONDS = 0.32`，ω = 2π/0.32，
  |位移| < 0.1pt 且速度 < 4pt/s 落地）每帧重定目标——路上量出来的行会把行程延长；超过
  `GLIDE_REACH = 2` 个视口先跳一段再滑（和 Rune 同值）。**滑行期间视口不跟内容**
  （对应 Rune 的 Glide 模式不是 Pinned）：`pinToBottom`/`pinIfNeeded` 在
  `bottomJumpFrameRef != null` 时直接返回，别让钉底把滑行变成瞬移。落地后再钉 3 帧吸收
  滑行期间量到的行，然后交回正常钉底。滚轮/指针/导航一跳就 `cancelBottomJump`（手一动
  就放手）；**虚拟窗口的尺寸补偿写在滚动事件里也算「应用自己的滚动」**
  （`useVirtualWindow` 的 `onCompensate` → `markOwnScroll` 标 `pinnedScrollTopRef`），否则
  滑行路上行的补偿会被当成读者滚动、把滑行取消在半路。
  `stepBottomGlide` 保留小数位置，下一帧只加上浏览器实际位置相对上次写入回读值的变化，
  避免在高刷屏上因取整而停在最后几像素。输出仍在增长时，距末尾 40px 内把位置和速度交回自动跟随。
  系统开启减少动态效果时直接定位。用 `--feel --only F9` 检查回复结束前就能重新跟随。
- **原地滚动**（`components/RollingText.tsx` + `lib/rollText.ts` + `lib/useDwelledValue.ts`）：
  只有变的那一截上下换，行高不动；运行中调用块的 tally 与状态词每个值至少停 500ms
  （`STATUS_DWELL_MS`），结束后立刻出最终状态。**只给低频、有意义的变化**，计时器
  这种一秒一变的数不滚。回归在 `verify-activity-cluster.mts`。
  **状态词先稳 250ms 再换**（Rune `STATUS_SETTLE`，`useDwelledValue(value, dwell, settle)`）：活动摘要的
  动词标题/预览、思考预览的「正在思考 / 最近的思考」在运行中要先连续保持 250ms 才上屏，转瞬又转回去的
  变化根本不显示；tally 计数不等（只会增长）。
- **流式没有光标**（2026-12-10 定案）：Rune 的 `reveal_caret` 只是可选 API，它的聊天界面
  不画；照着做，我们的回复也不画块状/细条光标。流式文字唯一的运动是逐词淡入；暂停时
  屏幕完全不动（活动行还在呼吸，那是别处的事）。`PacedMarkdown` 仍在流式时挂
  `md-body--reply is-streaming`，那是状态类（尾部补全、淡入边界用它），不画任何东西。
  别再加回光标：它会让阅读变成打字机，而「安静地浮出来」才是要的感觉。
- **尾部按「将要变成的样子」渲染**（`lib/streamTail.ts`，移植 Rune `rune-kit/markdown/
  stream.rs::close_tail`）：流式最后一个块的源码在解析前补上未闭合的行内标记——加粗/斜体/
  删除线/行内代码补闭合符，链接补 `]()` / `)`（标题补引号+`)`），末尾的纯标记串和可能是
  任务框的 `[x` 先切掉，末尾的 `|` 行在成表前不显示（成表后普通行照常边长边显示）。所以
  屏幕上永远不出现半截 `**`、反引号或 `(`。围栏/缩进代码/原始 HTML/`$$` 整块不碰（那里
  的标记就是文字）。**落定后不再补**：回合结束按原文解析，真没闭合的标记就该显示出来。
  改它先跑 `npx tsx scripts/verify-stream-tail.mts`（含「每个字符切点都是完成文本的前缀」的
  不变量）。
- **文字淡入 = Rune 的按词淡入**（`lib/wordSpans.ts`，移植 `rune/src/runtime/motion/
  reveal_phase.rs`；opencode-rune 的聊天只用默认 `RevealUnit::Word` + 0.18s
  ease-out-cubic）：①**单位是空白分隔的词**，一整段中文到下一个空格之前就是一个词；
  ②**续写的词沿用原来的开始时间**——单位按起始偏移记账，续上来的字落进同一个 span、
  共享它的透明度；词的 180ms 淡完之后续上来的字直接满墨出现。所以中文段落只在开头
  淡一下，之后就是节拍器的匀速滴入，**屏幕上没有一直在闪的淡入带**——opencode 的
  「安静」就是从这来的。**别再改回逐字（grapheme）淡入**（下午那版就是这样丢掉安静
  的）。③新词按阅读序排队，stagger 20ms → 5.5ms（`pending/24`），一次提交的第一个
  新词与已排队的最新词同时起；④**跨块的链有上限**（Rune `RevealChain`）：新块的词只
  在消息的最新词离现在不到一个淡入时长时才排在它后面，否则立即开始——文字永远不会
  躲在长队列后面透明着。新词 = 起点在上一次解析长度之后；块缩短（被替换）→ 清空记账
  整块显示。卡挂载时已有的块不淡，之后才开的块从第一个词淡。代码不包 span。回归
  `npx tsx scripts/verify-stream-tail.mts`（16 项，含中文续写不再淡、链有上限）。
- **行高不做动画**：以前的 `GrowingRow` / `growthSpring` 已删（2026-12-16，早已没有调用方）。
  新卡整版出现，内容长高由钉底接住。
- **跟随 = 末尾永远紧贴输入框（2026-12-17 用户定案）**（`transcriptScroll.ts::stepFollow` + SessionView
  `followFrame` / `pinToBottom` / `.event-list__spare`）。内容超过一屏后，最后一行始终贴着输入框上沿：新内容从那条边后面长出来，
  视口用临界阻尼弹簧（ω=8）跟上；连续输出 = 连续滑动，一张新卡 = 滑一次就停，没有新内容 = 完全不动。
  红线：①**末尾下面不留预留空位**——留空位再在回合结束时收掉，就是用户否掉的「最后刷一下往下掉」；②收尾必须落定
  （差 1px 以内且够慢就直接到位），不许无限趋近（「每秒一像素往上爬」）；③空位只用于普通内容变短（非活动组）的 0.25s 缓冲：
  先停住等后面的内容填上，没填上才滑回末尾，空位超过视口 75% 直接落位；活动组的高度变化走 `snapTailToEnd` / `foldAnchorScrollTop` 的精确锚定，不走空位与回滑；④别改回逐行硬顶（楼梯）或翻页留白（「一缩一缩」）；
  ⑤内容高度读 `spare.offsetTop`，短对话的 `scrollHeight` 不可信。
  直接落位（不滑）只有：打开对话、落后超过 1.5 屏、没人在看、reduced-motion。
  量法：`--feel --only F6,F8 --trace`（F8 = 慢速 agent，没有新内容时应静止；`spare` 除折叠瞬间外为 0）。
- **活动卡标题行（2026-12-17）**：增减行数与「N failed」收在 `.activity-panel__tail`，永远在最右；不再放九点图标。
  运行中的标志是沿卡边顺时针绕行的一段光（`.activity-group.is-live::after`，6s 一轮），soft 样式曾把它关掉，别再关。
  这段光要**亮着绕完整一圈**（从左上起，4% 亮起、68% 开始淡出、75% 到 360°）：以前 8%–55% 才亮，宽卡上只看得见底边那一段（2026-12-18）。
- **运行中的轨迹图 + 思考在回合转到回复时折掉，不是一帧消失**（`ActivityPanel` 的 `useTraceExit`，同折叠弹簧 0.26s）：
  轨迹图和思考小窗在 tally 上方折掉，退出前通过 `onTraceExitStart` 先让视口以 tally 为锚；贴底时活动行每次尺寸变化都由 `snapTailToEnd` 精确钉住，不再先跳到上面再滑回来。思考预览默认两行（40px），展开实时轨迹后最多六行（`THOUGHT_MAX_PX`）。
- **历史中展开工具卡**。较早的行可能在窗口滚动后才挂载。展开期间单独观察被点击的活动组，
  收起、读者滚动或组件卸载时清理观察。柔和主题展开第一帧保持 32px 最小高度和垂直居中，
  避免在列表顶端出现无处补偿的 2px 上移。测量时区分布局前的逐帧读数和布局修正后的实际位置。
- **活动组以 tally 为底锚（2026-12-22）**：`ActivityPanel` 的外层 `details` 用 `display:flex; flex-direction:column-reverse` 让展开的 body 显示在 summary（tally）上方，DOM 顺序仍保持 summary 在前。`TranscriptView` 在 `ResizeObserver` 检测到活动行高度变化时，贴底走 `snapTailToEnd`（同一帧把 `scrollTop` 设为 `contentHeight - clientHeight`，取消 follow 帧与 spare），阅读历史走 `foldAnchorScrollTop` 把被点或刚结束的 tally 拉回原视口 Y；`beginFoldAnchor` 由手动开合、实时轨迹退场与回合结束触发，`ACTIVITY_FOLD_MS + 140` 后释放。最终回复和 tally 留在输入框上沿，轨迹和详情在其上方原地收起/展开。回归：`verify-activity-cluster`、`verify-transcript-scroll`、`--feel --trace` 的实时轨迹回合。
- **短列表和长列表是同一个 `VirtualRows`**（`windowed`）：满 48 行开始开窗时不重挂、不丢真实行高。以前换组件，
  总高当场少 1600px。行高补偿按**元素自己的上次高度**算，不按下标——前面插一张卡，下标就全错位了。
- **活动卡明细默认收起**（`activityFoldOpen`）：运行中和完成后都只有用户点击才展开；持续运行 900ms 后展示思考摘要与独立的实时轨迹开关，是否展开轨迹由 `marionette.liveTimeline` 记住。短促工具调用只占一行。
- **回复卡底栏等回合结束才出现 = Rune 的收尾交接**（SessionView `footerState` + `.event-card__footer-slot`，
  opencode-rune `working/fade.rs`）：路由 · 耗时 · token 和分叉/复制按钮属于「答完的回复」——回复所在
  的回合还在跑时**底栏连位置都不占**（不渲染；2026-12-11 用户否掉了「先占位、看不见」的白条），回合
  一结束它从卡片底边展开：`grid-template-rows` 0fr→1fr 走增长弹簧采样出的 `linear()` 曲线（0.32s），
  槽高包含 footer 自己的 margin，同时 60ms 后淡入 140ms。**必须保留高度展开**——直接插入的话回合结束时
  最后一行会一帧跳起一整行（老 `is-pending` 占位方案就是为躲这一跳，代价是流式期间一条白条）。
  展开期间卡底被钉住、正文上移一格，ResizeObserver 每帧钉底接住。历史回复、重挂载的卡直接显示；
  `prefers-reduced-motion` 直接落位。回归口径：e2e `--feel --trace` 流式期间 `footerH=-1`（没有槽位），
  回合末 `cardH` 只增不减、无单帧大跳。
- **一个回合只有最后一张回复有底栏（2026-12-16）**：工具之间的中段回复不占底栏高度，分叉 / 复制在悬停时浮在
  卡片右下角（`.is-overlay`）。以前回合一结束，每张回复一起长出一行，整屏往上蹿。
- **活动卡折叠 = Rune 的 disclosure**（ActivityPanel `useFold`，opencode-rune `disclosure.rs`：
  0.20s 临界阻尼弹簧、无速度帽、移动的底边羽化 24px）：summary 的点击由我们接管（原生 toggle
  会先把内容藏掉，动画无从谈起），只动 body 的高度，曲线是弹簧采样成的 CSS `linear()`；收起时
  body 留到折完才卸（`is-shutting`，箭头立刻转回、soft 卡的 padding/底色随折叠一起过渡——
  `:has(> .activity-panel[open]:not(.is-shutting))`）。中途反向从当前高度起。
- **活动摘要和工具行不显示耗时**（2026-12-10 用户定案）：tally 后面的「7s」（含运行中计时）
  和完成的工具行末尾的时长都删了，工具行末尾只留红字 failed。别加回来——运行中它是又一个
  一直在动的东西，结束后也没说出什么。
- **tally 按规范序分段，不做位移**（`tallySegments`）：command → read → edit → write → search → fetch → task →
  thought → other；段内计数由 RollingText 滚，新段直接出现。2026-12-16 删掉了 FLIP 位移（`TallyTravel`）：
  后面的段从旧位置滑过来时会压在新段上，逐帧看就是两段字叠在一起。
- **新发的消息亮一下、复制对勾弹出**（Rune `arrivals.rs` / `copied.rs`）：读者在看着这个对话时新落地
  的 You 卡叠一层强调色薄光（70ms 亮起、快衰减加慢尾巴、~0.9s 退完；`is-arrived::after`，只动透明度，
  无阴影无位移）；打开、切换、恢复、加载历史都不亮。复制按钮的对勾 0.15s 从 0.7 倍长出，停 2s，换回
  不做动画（`.copy-tick`）。
- **提醒音 = OpenCode 桌面的音效包**（2026-12-10，`src/assets/notifications/`）：从
  `anomalyco/opencode-rune` 的 `apps/desktop/assets/sounds` 原件拷来（MIT，NOTICE.txt 里带
  许可证），映射照它的默认选择：回合完成 `staplebops-01`、权限 `staplebops-02`、提问
  `staplebops-05`、失败/卡住 `nope-03`（两段式「卡塔」就是它）。opencode 桌面**不区分焦点**
  ——窗口有这个人就响；我们保留 `prefs.whenFocused`（默认开）当「看着窗口时也响」的开关，
  关掉后只在离开时响。**别再自造音效类目**：曾经加过一层合成的「操作音效」（发送/完成/
  错误的自制音 + 独立开关），用户 2026-12-10 明确不要——提醒音只认这个包。要换某一个事件
  的音，就改 `desktopNotify.ts::SOUND_URLS` 指向包里的另一个 id；要加选择器再单独做
  （opencode 的 `Sounds` 设置是每个事件一个 id + 预览，默认值见 `features/settings/src/
  prefs.rs`）。播放路径仍是 `<audio>`（`playNotifySound`），离开时的任务栏 chrome 不变。
- **尺子**：`node scripts/verify-durability-e2e.mjs --feel [--only F1,F5] --baseline before
  --save <名> [--trace]`，只报告不设硬线，报告在 `%TEMP%\marionette-e2e-feel\`。读它的
  数之前记三条：探针的 ResizeObserver 要在应用重挂自己的观察者之后重挂（观察者按创建
  顺序通知，旧的那份会读在应用钉之前，「钉后悬空」全是假的）；长对话里回复是好几张卡
  （两次工具调用之间一张），虚拟窗口只挂尾巴，「已挂载的回复字数」会降也会升——等的是
  「到达页面的字数」（`arrivedChars`）；跑之前别改源码。
  2026-12-10 前后对比：可见文字更新 7.3/10/2.5/6.7 → 40/37/26/28 次每秒，步长中位
  58 → 9 字；边读边流的漂移 3098px → 0；回合末离底 4450px → 19px；帧率不变。
  同日晚照 Rune 重做淡入（对比下午那版）：F1–F4 文字更新 23.7/24.7/15.5/16.4 →
  49.5/46.6/29.7/31.6 次每秒，停顿 p95 183/150/350/334 → 33/50/167/117ms，最长停顿
  400/584/667/567 → 167/133/317/350ms。
- 回归：`npx tsc --noEmit` + `verify-markdown-blocks` + `verify-stream-pacer` +
  `verify-transcript-scroll` + `verify-activity-cluster` + `smoke-stream-merge`。

