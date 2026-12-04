# Soft 主题落地方案（2026-12-04）

设计在 Claude Design 画布上定稿（artifact `3235efdf-5e9c-47a3-a020-f0f9dfbc0e24`）。画布源码整份拷进了仓库，**视觉真相以仓库内的这份为准**：

| 文件 | 用途 |
|---|---|
| `docs/design/soft-theme/canvas/Main.dc.html` | 全部画板的唯一源码（其余 `*.dc.html` 只是给 Main 传参的壳） |
| `docs/design/soft-theme/canvas/canvas.json` | 画板标题与排布 |
| `docs/design/soft-theme/soft-tokens.draft.css` | 从 Main 的 `renderVals()` 直接求值得到的白天 / 夜间 / 紧凑三组变量 |
| `docs/design/soft-theme/extract-tokens.mjs` | 重新生成上面那份：`node docs/design/soft-theme/extract-tokens.mjs docs/design/soft-theme/canvas/Main.dc.html docs/design/soft-theme/soft-tokens.draft.css` |

**给子代理的提示**：DeepSeek 多数看不了图。子代理要的数值（颜色、阴影、圆角、间距、字号）一律从 `Main.dc.html` 里查：搜画板对应的 `<sc-if value="{{isUsage}}">`、`{{ovSettings}}` 这类块，块内全是内联样式，类名定义在文件顶部的 `<style>` 里。

---

## 1. 定案（不再讨论）

- **三种风格，界面上的正式名是「松弛 / 紧凑 / 经典」**：
  - `松弛`：8px 外框和间距，面板圆角 10px。卡片说明写「圆角、留缝、晕染」。
  - `紧凑`：面板贴住窗口边，面板之间 1px 缝，没有圆角。卡片说明写「贴边，细缝分隔」。
  - `经典`：现有的浅夜 / 纯白。**皮肤**（颜色、阴影、圆角）不变，但**结构改动一起跟上**，见下一条。
  - 本文和代码里的 `Soft` 是松弛和紧凑两种风格的总称（内部名）。i18n 键用 `appearance.style.relaxed` / `.compact` / `.classic`，用户界面上不出现「Soft」这个词。
- **结构改动三种风格都要做，经典也一样**：聊天区（中间面板的标签行、对话流、输入框的布局和按钮排布）、Token 页、模型设置。这些属于信息结构，不是皮肤。经典保持自己的颜色和 3px 圆角，只是布局跟着变。
- **明暗**：白天 / 夜间 / 跟随系统，三种风格共用。
  - 经典：白天 = 纯白（`white`），夜间 = 浅夜（`dim`）。
  - Soft 白天 = 画布的 `cool`，Soft 夜间 = 画布的 `dark`（有月光）。
  - 其它色调（neutral / white / warm）全部砍掉。
- **颜色全部是写死的**。外框和缝是纯色（`--art`）。晕染直接画在不透明的面板上，各块面板按窗口坐标对齐，拼起来是一整团（左下青色和蓝色往上晕，夜间右上多一团月光）。两侧面板染得深，中间面板染得浅，中间面板阴影更重，看起来浮在上面。
  - 不用 `backdrop-filter`，不用 Mica / Acrylic，不透窗。
- **所有浮层不透明**：对话框、Ctrl K、各种菜单、引导页。
- **圆角分级**：面板 10，卡片和输入框 6，控件 4，数据条 1。胶囊形只给分段切换器用。
- **层次**：凸起 `--raised` + `--sh-raise`，凹陷 `--sunk` + `--sh-sunk`，平面不加阴影。状态颜色只用在文字上。
- **输入框**保持现在产品的结构：左侧 3px agent 色条，形状 `0 6px 6px 0`，阴影 `--sh-float`。
- **动效和静态视觉同等重要**：画布只有静态视觉，落地时每个能点的东西都必须有按下、悬停、状态切换的反馈。规范见 2.6，由 WP16 统一实现。
- **默认值**：新用户是松弛 + 跟随系统；老用户升级后仍是经典，明暗沿用原来的选择。
- **紧凑模式的开关**：「最大化时自动用紧凑布局」，默认开。另外贴边窄条和撕出的独立小窗一律用紧凑（窄条宽度 400px 左右，加 8px 外框太挤）。
- **外观菜单**：点侧栏底部的太阳按钮打开，Ctrl K 里也有入口。菜单里有三张带缩略图的风格卡片、明暗分段切换、最大化开关。太阳按钮不再是一点就切换主题（`nextTheme` 退役）。
- **重新设计的窗口**：Token 页、模型设置、Ctrl K、模型和 agent 菜单、收纳盒、圆桌（召集和进行中）、首启引导。

## 2. 机制

### 2.1 DOM 上的三个属性

```
<html data-theme="dim|white" data-style="classic|soft" data-density="compact"?>
```

- **`data-theme` 不改语义**，仍然只有 `dim` / `white`，由明暗算出来（夜间 → `dim`，白天 → `white`）。现有读它的地方一行不用改：`MdMermaid.tsx`（判 `=== "white"`）、`WebReplyBody.tsx`（MutationObserver）、`rich-markdown.css` / `controls.css` 的 `[data-theme="white"]`、`color-scheme`。
- `data-style="soft"` 打开 Soft 的变量和样式；经典时值为 `classic`，所有 Soft 规则都不生效。
- `data-density="compact"` 只在 Soft 下有意义。以下情况会设上：风格是紧凑；Soft 下窗口最大化且开关开着；贴边模式；独立小窗。

### 2.2 偏好与迁移

| localStorage 键 | 值 | 说明 |
|---|---|---|
| `marionette-theme` | `dim` / `white` | **保留**，经典的明暗，同时作为「老用户」的判据 |
| `marionette-style` | `relaxed` / `compact` / `classic` | 新增（松弛 / 紧凑 / 经典） |
| `marionette-scheme` | `light` / `dark` / `system` | 新增 |
| `marionette-compact-when-maximized` | `1` / `0` | 新增，缺省按 `1` |

- **迁移只在 `marionette-style` 缺失时跑一次**：
  - 有 `marionette-theme` 或 `agentshell-theme` → 老用户：style 设为 `classic`，scheme 从旧值推（`white` → `light`，其余 → `dark`）。
  - 两个都没有 → 新用户：style 设为 `relaxed`，scheme 设为 `system`。
- **写回**：每次改明暗，同时把算出来的 `dim` / `white` 写回 `marionette-theme`，这样回退到旧版本也不会乱。
- **`system`**：用 `matchMedia("(prefers-color-scheme: dark)")` 加 change 监听。
- **`index.html` 的首屏预载脚本必须同步改**，用同一套迁移和计算逻辑设好三个属性，否则首屏会闪。它和 `theme.ts` 互为镜像，文件头注释已经写明了这一点。
  - 预载脚本拿不到「是否最大化」，首屏按非最大化处理，React 挂载后再纠正。

### 2.3 面板晕染

- **把窗口坐标里的晕染画到面板上**：`background: var(--soft-paint-side); background-attachment: fixed;`。
  - `fixed` 时背景的定位区域是视口，`radial-gradient(55% 65% at 0% 100%)` 里的百分比正好就是相对窗口的。各块面板各画各的，拼起来就是一整团，不需要算偏移。
  - 画布里用的 `background-size:1440px 900px; background-position:-x -y` 只是固定画板尺寸下的模拟，产品里不要照抄。
- **坑 1：祖先有 `transform` 时 `fixed` 会失效**，背景会改成相对那个祖先定位。贴边模式的侧栏是 `translateX` 覆盖层，所以贴边一律走紧凑，紧凑下面板用纯色（`--panel`），不画晕染。
- **坑 2：晕染只画在面板最外层**。面板里面的滚动容器、列表、头部在 Soft 下背景必须透明，否则会盖住晕染。凸起的卡片、凹陷的区域照常用实色。
- **性能**：静态渐变，没有模糊，没有动画，不透窗。只有窗口尺寸变化时重画，代价和现在差不多。

### 2.4 变量分层（保证经典不变的关键）

1. **经典的变量一个不动**。Soft 在 `:root[data-style="soft"][data-theme="white"]` 和 `:root[data-style="soft"][data-theme="dim"]` 下，**覆盖同名的产品变量**（`--bg`、`--panel`、`--border`、`--text-*` 等）。这样大部分组件不用改，换了变量自然变色。
2. **新增的变量**（阴影、圆角分级、晕染、外框），在 `:root` 上定义经典的回退值，回退值等于现在写死的值。例如：
   - `--radius-card: var(--radius)`
   - `--radius-panel: 0px`
   - `--sh-raise: none`
   组件改成读新变量以后，经典下算出来还是原值。
3. **组件级的 Soft 样式只写进新文件** `src/styles/soft/*.css`，每条规则都带 `:root[data-style="soft"]` 前缀，并且在 `app.css` 的最后引入。**不改任何已有样式文件里的规则**。这条既保证经典不变，也让各个子代理改的文件互不重叠。
   - 例外 1：需要读新变量时，可以把已有规则里写死的值换成 `var(--新变量)`，前提是这个新变量在经典下的回退值和原来的值完全一样。这类改动只在 WP2 里集中做。
   - 例外 2：**结构改动**（WP6a、WP9、WP10）直接改 TSX 和已有样式，三种风格一起生效。这几个包会改变经典的布局，所以它们的验收标准是「经典的颜色、圆角、阴影不变，布局和画布一致」，而不是「经典像素不变」。WP0 的截图对比也要相应排除这几个区域。

### 2.5 变量映射（WP2 的起点，以 `tokens.css` 实际内容为准）

| 产品变量 | Soft 白天 / 夜间取自草稿的 |
|---|---|
| `--bg`（外框和缝） | `--art` |
| `--panel` | `--panel` |
| `--panel-raised` | `--raised` |
| `--panel-soft` | `--raised-flat` |
| `--panel-muted` | `--sunk` |
| `--border` / `--hairline` | `--line` |
| `--border-strong` | `--lane` |
| `--text-strong` / `--text` / `--text-muted` / `--text-faint` | `--strong` / `--text` / `--muted` / `--faint` |
| `--accent` / `--green` / `--red` / `--yellow` | 同名 |
| `--workspace-bg` / `--editor-bg` | 透明（让晕染露出来）或 `--panel` |
| `--composer-bg` | `--raised` |
| `--shadow` | 保留，但 Soft 的组件改用 `--sh-*` |

新增变量：
- 阴影：`--sh-panel`、`--sh-raise`、`--sh-float`、`--sh-sunk`、`--sh-dark`
- 面板晕染和中间面板阴影：`--soft-paint-side`、`--soft-paint-center`、`--soft-sh-center`（分别对应草稿的 `--s-bg`、`--c-bg`、`--c-sh`）
- 圆角：`--radius-panel` 10、`--radius-card` 6、`--radius-ctl` 4、`--radius-bar` 1
- 外框：`--soft-pad` 8、`--soft-gap` 8；紧凑时 `--soft-pad` 0、`--soft-gap` 1、`--radius-panel` 0
- 草稿里 `--flat` 出现两次，以后面那个（paint 段）为准。

Agent 身份色（`--agent-*`）两种明暗都沿用经典的值：白天用 `[data-theme="white"]` 那套（`#9a5b43` 等），**夜间必须用 dim 那套更亮的**（`--agent-claude: #c99580` 等）。产品里已经是这样，不用改；画布 2026-12-04 之前把白天色值写死在夜间也用，夜间显得发土发暗，已改成 `--ag-*` 变量按明暗切换。WP2 只检查它们在 Soft 两种底色上的对比度，**不准在 Soft 规则里写死任何 agent 十六进制色**，一律 `var(--agent-ink)`。

**Soft 夜间的浮层必须和面板分得开**（用户 2026-12-04 反馈「夜间弹窗看不清边缘」：设置对话框底色就是 `--panel`，和背后面板同色，遮罩又只有 20% 的蓝灰）：夜间对话框底色 `--dlg-bg #242c38`（比面板亮一档），`--sh-float` 的 1px 内描边加到 `rgba(190,210,240,.20)`，遮罩用变量 `--scrim`，夜间 `rgba(4,7,12,.55)`。白天保持原样。

**Soft 夜间的文字层级要跟经典夜间一样分得开**（用户 2026-12-04 反馈「新版夜间差一点」，原因是 muted / faint 太亮、分隔线太淡、强调色偏暗，整屏灰成一片）：`--muted #9ea9b6`、`--faint #788493`、`--line #3a4453`、`--accent #67d7bd`（与经典同值），状态色也与经典同值。以 `soft-tokens.draft.css` 为准。

### 2.6 动效

画布是静态的。落地时如果按下去什么都不动，凸起 / 凹陷这套立体感马上就露馅。所以动效是验收项，不是锦上添花。

**基础**：沿用 `src/styles/motion.css` 里已有的变量，不另起一套：
- 缓动：`--ease-out`、`--ease-standard`、`--ease-settle`（带一点回弹）
- 时长：`--dur-fast` 120ms、`--dur-base` 180ms、`--dur-slow` 280ms
- 那个文件的三条规矩照旧：只动 `transform` / `opacity`（阴影和背景色的过渡只允许用在小元素上）；循环动画只给正在运行的元素；每个动画都要有 `prefers-reduced-motion` 分支。

新增两个变量，放在 `motion.css` 里：
- `--dur-press: 70ms`
- `--ease-press: cubic-bezier(.3, 0, .5, 1)`

**逐项规范**（三种风格都要有；经典可以只要按下和浮层两项，幅度减半）：

| 元素 | 悬停 | 按下（`:active`） | 状态切换 |
|---|---|---|---|
| 凸起按钮、芯片、卡片（`--sh-raise`） | 阴影加深一档，120ms | `translateY(1px)`，阴影换成 `--sh-sunk` 的轻版，70ms；松手后用 `--ease-settle` 回弹，180ms | — |
| 图标按钮（`.ib` 类） | 底色淡入 `--sunk`，120ms | `scale(.94)`，70ms | — |
| 发送按钮（`--dark`） | 亮度 +6% | `scale(.96)`，阴影收小 | 发送瞬间箭头往上 `translateY(-2px)` 后归位，180ms；变成停止按钮时图标交叉淡入淡出，120ms |
| 分段切换器（明暗、右栏标签、Token 页的时间范围） | 未选中项文字变深 | — | **选中块是一个独立元素**，用 `transform: translateX` 和宽度滑到新位置，280ms `--ease-out`。不准选中块原地闪现。 |
| 开关（最大化紧凑） | — | 圆点横向拉宽 2px | 圆点滑动 180ms `--ease-settle`，底色交叉淡入淡出 |
| 列表行（会话行、菜单行、模型行） | 底色淡入，90ms | 底色加深 | 选中态的凹陷样式淡入，120ms |
| 风格卡片（外观菜单） | 抬起一点：`translateY(-1px)`，阴影加深 | 压下 | 对勾用 `scale(.6)→1` 加 `--ease-settle` 弹出 |
| 菜单、弹层 | — | — | 打开：`opacity 0→1` + `translateY(4px)→0` + `scale(.98)→1`，140ms `--ease-out`，以锚点那一侧为变换原点；关闭：100ms，只淡出 |
| 对话框（模型设置、首启引导） | — | — | 遮罩淡入 180ms；面板 `scale(.97)→1` 加淡入，180ms `--ease-out`；关闭 120ms |
| Ctrl K | — | — | 同对话框。另外高亮行在键盘上下移动时，用一个独立的高亮块滑过去，120ms，和分段切换器同一个机制 |
| 面板（三栏） | — | — | 侧栏折叠沿用现有的 grid 过渡；面板本身不做悬停效果 |

**切换外观时的动画**：
- **明暗切换和风格切换**：用 `document.startViewTransition()` 做整窗交叉淡入淡出，240ms（WebView2 支持这个 API）。不支持时直接切，不做任何过渡。不准给颜色变量逐个加 `transition`，那样会每个元素各自变色、互相不同步。
- **松弛 ↔ 紧凑**（菜单里手动切换时）：外框、缝、圆角用 200ms `--ease-out` 过渡（`padding`、`gap`、`border-radius`）。这是唯一允许过渡布局属性的地方，因为只在用户点击时发生一次。
- **最大化时自动切紧凑：不做过渡**。系统的最大化动画和我们的过渡会叠在一起，看起来像在抖。直接切。

**环形图浮起来（2026-12-04 加，只给 Soft；经典不加）**：右栏额度圈、模型设置的额度圈、Token 页的模型用量圆饼，**环本身**（轨道 + 彩色弧，不加任何底盘或中心圆）带投影，像轻轻浮在面板上：
- 整个 SVG 加两层投影：`filter: drop-shadow(0 2px 2px var(--ring-sh1)) drop-shadow(0 5px 7px var(--ring-sh2))`。白天 `rgba(30,50,80,.18)` / `rgba(30,50,80,.14)`，夜间 `rgba(0,0,0,.5)` / `rgba(0,0,0,.35)`。
- 投影跟着环的形状走（`drop-shadow`，不是 `box-shadow`），所以不会出现方框或圆盘。**不准加垫底圆盘**（试过，用户否决）。
- 实现：一个公用 class（画布叫 `.rg`）包住 SVG；投影不做动画。

**对话轨迹图（2026-12-04 加，只给 Soft；经典保留现在的平条）**：`ActivityTimeline` 改成「凹槽里躺着微微凸起的细条」：保留第一版的立体语言，但每一项都降强度，它在对话流里，不能抢正文。只改样式，数据、占位口径、60s 标尺一律不动（AGENTS.md「对话轨迹」红线照旧）。迭代过：立体胶囊 + 凹槽（好看但太显眼）→ 逐项删掉渐变、投影、发光、网格（变回和现在产品一样的平灰条，用户反馈「没最早的好看」）→ 回到第一版的语言、只降强度（定稿）。**教训：嫌显眼时降强度，不要把立体感的来源整个删掉。**
- **轨道**：每条泳道一道 8px 高的圆角浅凹槽，`--sunk` 底加 `--sh-sunk` 内阴影。行高 14px、行距 2px，整张图要紧凑。轴标签 `white-space:nowrap`，末尾的总时长右对齐不换行。
- **段**：6px 高、全圆角，居中躺在凹槽里（上下各留 1px），最小宽 6px（Grok 0–1ms 的工具也看得见）。很轻的上浅下深渐变（顶部混 12% 白）+ 一层 1.5px 投影，有一点点凸起，但不加高光、不加多层投影。
- **颜色**：工具泳道（command / read / edit / search…）用墨色 `--lane2`；thought 用本回合 agent 色的浅调（agent 色 38% 混 `--lane`），这样思考段带一点 agent 的色相，不是灰的。**正在进行的那一段**用 agent 实色，4px 的淡同色外发光，只有一道 2s、30% 白的高光从左扫到右（`prefers-reduced-motion` 时关掉）。不给每种工具单独配色（身份色只有 agent）。
- **网格和时间轴**：每 15s 一条竖向细线（`--line` 65%，要看得见），贯穿所有泳道，标在轴下（0s / 15s / 30s / 45s / 总时长）。轴随 `LIVE_AXIS_FLOOR_MS` 标尺走，长满后按总时长重算刻度（刻度取 15s / 30s / 1m / 5m 里让线数落在 3–5 条的那个）。
- **不画「现在」光标**（试过一根带圆点的竖线，用户觉得轴变得奇怪）。正在进行的那一段本身就标出了「现在」。
- 右侧计数用正文字体加 `font-variant-numeric: tabular-nums`，11px、`--faint`。**不要换成等宽字体**，和左边的泳道名会是两种字体。
- **底板**：不透明，颜色介于凸起白和凹陷灰之间（`color-mix(--raised 72%, --sunk)`），加一圈 1px 描边（`--line` 55%）和一层极轻的 1px 投影。**不要半透明**（试过，轨道和段都看不清），也不要 `.rz` 那种纯白凸起块（太亮，抢眼）。夜间同一个公式自然落在两档深色之间。
- 画布：主板对话流里那张展开的过程卡。

**Token 页进场动画（2026-12-04 加，WP9 做结构时一起做，三种风格都有）**：打开页面时各块依次「啪啪啪」长出来。**不引入动画库**（AGENTS.md：用量页动效零依赖），全部是 CSS keyframes 加一个很小的数字滚动 hook。
- **什么时候播**：只在页面挂载时播一次（打开标签、从别处切回来重新挂载）。切换时间范围、数据刷新**不重播进场**，只让数值从旧值过渡到新值（柱高、圈弧、数字都走 280ms `--ease-out`）。
- **顺序**（整套不超过 700ms，用户等不到它播完就已经能读数）：
  1. 各分区：`opacity 0→1` + `translateY(6px)→0`，220ms `--ease-out`；每个分区用 `--i` 序号错开 50ms。
  2. 顶部大数字：从 0 滚到实际值，600ms，减速曲线。用 `src/lib/useCountUp.ts`（约 30 行，`requestAnimationFrame`，最后一帧必须落到精确值）。数字用 `tabular-nums`，滚动时宽度不跳；格式化仍走 `primitives.tsx` 的 `fmt*`。
  3. 每日柱状图：每根柱子 `scaleY(0→1)`，`transform-origin: bottom`，360ms `--ease-settle`（落地带一点回弹）；第 i 根延迟 `min(i × 12ms, 240ms)`，从左往右一排长起来。
  4. 模型用量圆饼：圈弧用 `stroke-dashoffset` 从空画到实际值，600ms `--ease-out`；各段依次接着画。SVG 弧线不是 transform，这是 motion.css「只动 transform / opacity」规矩的唯一例外，只限这几条弧。
  5. 活动热图：格子只做 `opacity 0→1`，160ms；延迟按 `(行 + 列) × 6ms`，封顶 300ms，像一道斜着扫过去的波。延迟写成内联的 `--d` 变量，不要每格一个 JS 定时器。
  6. 排名条：`scaleX(0→1)`，`transform-origin: left`，320ms；每条错开 40ms。
- **减少动画**（`prefers-reduced-motion`）：整套不播，数字直接显示最终值，图表直接出现。
- **文件**：`src/lib/useCountUp.ts`（新）、`src/styles/usage-v2/motion.css`（新，在 usage-v2 的入口里引入）、各分区组件加 `style={{"--i": n}}` 和对应 class。
- **验收**：连续打开关闭用量页 10 次不卡、不闪；切换 7 天 / 30 天 / 全部时进场不重播；Performance 面板里没有布局抖动（除那几条圈弧外只动 transform / opacity）；打开「减少动画」后什么都不动。

**新内容出现**：对话流新行的进场动画已经有了（`useArrivalStamps` 控制），不要动它，也不要给历史记录加动画。

**验收方法**（WP14 里走查）：
- 每种可点的元素都按住不放，看是否有压下的状态。
- 菜单、对话框连续快速开关十次，不卡、不闪。
- 系统设置里打开「减少动画」，所有过渡和弹跳都消失，只保留淡入淡出或直接切换。
- 在 4K 屏最大化的窗口里，开着开发者工具的 Performance 面板拖动侧栏宽度，不能出现长帧。晕染是 `fixed` 背景，窗口尺寸变化时会重画，要确认代价可以接受。

## 3. 工作包

规则：
- **主会话**指 Opus。架构、外壳、终审都留在主会话做。
- **DS** 指交给 DeepSeek 子代理做的包。
- 每个包都列出文件范围，**不在范围里的文件不准动**。
- 子代理一律**不提交**。

> 并发：用 OpenCode + DeepSeek 或 Marionette 自己派活都可以。Marionette 派活的并发上限默认是 0（不限制），可以在设置里改（`delegation_routing::max_concurrent_delegations`）。第 1 批的 8 个包文件互不重叠，可以一次全开。

### 第 0 批：地基（主会话，按顺序做）

**WP0 经典基线截图（主会话）**
- 动手之前，用 `tools\demo-instance.bat` 拍经典浅夜和纯白各一套：主窗口、Ctrl K、模型设置、Token 页、收纳盒、圆桌、贴边。
- 截图存在 `%TEMP%`，不进仓库。最后验收「经典没变」就拿这一套对比。

**WP1 外观数据模型（主会话；写代码部分可以交给 Sonnet implementer）**
- 文件：
  - `src/lib/theme.ts`：可以重构成 `appearance.ts`，`theme.ts` 留作转发。
  - `index.html` 的预载脚本。
  - `App.tsx`：主题 state、写 DOM 的 effect（大约在 776 行和 5641 行附近）、两处 `nextTheme` 调用（大约 11113 行和 12217 行）。
  - 新增 `scripts/verify-appearance.mts`。
- 要做的：
  - 2.1 的三个属性、2.2 的偏好和迁移、`system` 监听。
  - 最大化信号：`getCurrentWindow().isMaximized()` 加 `onResized`，150ms 防抖。
  - 贴边和独立小窗强制紧凑。
  - 对外暴露 `useAppearance()`，返回 `{style, scheme, compactWhenMaximized, set*}`，给 WP4 用。
- 验收：
  - 迁移的四种情况都有单测：新用户；老用户 dim；老用户 white；旧键 `agentshell-theme`。
  - 预载脚本和 TS 版对同样的输入算出同样的属性（verify 脚本里把两份逻辑都跑一遍对比）。
  - 经典下 `<html>` 上的属性和现在完全一样（只多一个 `data-style="classic"`）。
- 红线：
  - `data-theme` 的取值集合不扩大。
  - 不在主窗口上调用 `setFocus` / `hide`，不碰贴边状态机。

**WP2 Soft 变量层（DS，可以和 WP1 并行）**
- 文件：
  - 新增 `src/styles/soft/tokens.css`。
  - `src/styles/tokens.css`：只允许在 `:root` 上加新变量的经典回退值。
  - `app.css`：加一行 import。
- 要做的：照 2.4 和 2.5 写变量；搜出 181 处 `box-shadow` 和写死的 `border-radius`，列一张清单，标出「卡片 / 控件 / 浮层 / 面板」各属于哪一级。**只写清单，不改代码**，清单交给后面各包用。
- 验收：
  - `npx tsc --noEmit` 和 `npm run build` 通过。
  - 在开发者工具里把 `data-style` 改成 `soft`，整体颜色要变成画布的色调（组件形状此时还没变，属正常）。
  - 改回 `classic` 后，和 WP0 的截图一致。

**WP3 外壳布局（主会话）**
- 文件：
  - 新增 `src/styles/soft/shell.css`。
  - `base-chrome.css`：只换变量，见 2.4 的例外条款。
  - `App.tsx` 的 `.app-shell` 和 `.workspace-grid`：需要的话加 class。
- 要做的：
  - `.app-shell` 的 padding 设为 `--soft-pad`，背景设为 `--bg`（也就是 `--art`）。
  - grid 的 gap 设为 `--soft-gap`。
  - 三块面板加 `--radius-panel`；两侧画 `--soft-paint-side`，中间画 `--soft-paint-center`，都用 `background-attachment: fixed`。中间面板的阴影用 `--soft-sh-center`，两侧用 `--sh-panel`。
  - **晕染必须铺满面板到底**：渐变图层尺寸跟视口走（`fixed` + `background-size: 100vw 100vh`），不准写死像素尺寸和偏移。画布曾按松弛版的 8px 外边距写死偏移，紧凑版（外边距 0）左栏底部就露出一条没晕染的浅色白条（2026-12-04 修）。验收：松弛、紧凑、最大化三种状态下，左右栏底部和 footer 下方都没有颜色断层。
  - 去掉 `.app-shell` 的 1px 内描边。
  - **标题栏是难点**：画布里没有横跨全窗的标题栏，标签行在中间面板的顶部，窗口按钮在右侧面板的顶部。可选做法：
    - (a) Soft 下标题栏那一行透明，各列的面板从第 1 行延伸到第 2 行，标题栏的内容盖在各自面板的顶部。
    - (b) 保留标题栏这一行，用 `--art` 纯色，面板从第 2 行开始。
  - 先试 (a)，拖动区域（`data-tauri-drag-region`）和窗口按钮的点击区域必须照常能用。(a) 改动太大就退回 (b)。
  - 侧栏折叠的动画、`--left-panel-width` / `--right-panel-width` 拖宽都要照常能用。
- 验收：
  - 1440×900 下和画布 A（白天）、P（夜间）摆在一起比，外框、缝、圆角、晕染的位置一致。
  - 最大化后变成紧凑（和画布 Y / Z 一致）。
  - 贴边窄条是紧凑而且没有晕染。
  - 分屏下每一格都正常。

### 第 1 批：组件换装（DS，全部并行，文件互不重叠）

例外：WP6a 改的是结构（TSX），WP6b 要用 WP6a 产出的类名，所以 WP6b 排在 WP6a 合并之后。

通用验收（每个包都要满足）：
- 只新增自己的 `src/styles/soft/<区域>.css`，每条规则都带 `:root[data-style="soft"]` 前缀。
- 白天和夜间都对过画布，文字对比度不低于 4.5:1。
- 经典下没有任何变化。
- `npx tsc --noEmit` 和 `npm run build` 通过。

| 包 | 区域 | 对照画板 | 只读的现有文件（找类名） | 新文件 |
|---|---|---|---|---|
| WP5 | 左侧栏（项目、会话行、底栏） | A、P | `v2/shelf.css`、`ProjectShelf.tsx` | `soft/shelf.css` |
| WP6b | 对话流卡片 + 输入框 + 标签行的皮肤 | A、P | `transcript.css`、`stream-cards.css`、`composer.css`、`v2/transcript.css`、`v2/composer.css` | `soft/transcript.css`、`soft/composer.css` |
| WP7 | 右栏（当前 / 共享 / 图片、额度环） | A、RailShared、RailImages | `rail.css`、`controls.css`（context-panel）、`seen-images/` | `soft/rail.css` |
| WP8 | 浮层：通用对话框、Ctrl K、模型和 agent 菜单、输入框弹层 | F、G、H | `dialogs.css`、`v2/dialogs.css`、`composer-popovers.css`、`CommandPalette.tsx` | `soft/overlays.css` |
| WP11 | 收纳盒 | J | `v2/memo.css`、`MemoBox.tsx` | `soft/memo.css` |
| WP12 | 圆桌：召集 + 进行中 | K、L、R | `council.css`、`v2/council.css` | `soft/council.css` |
| WP13 | 首启引导（**已改为结构包，见第 2 批 WP13**） | M、M②、M③ | `GettingStartedGuide.tsx` | `soft/guide.css` |

各包的要点：
- **WP6a 聊天区结构（会改 TSX，三种风格一起生效，经典也要改）**：
  - 对照画板 A（`Main.dc.html` 里中间面板 `.pn.pc` 那一段：标签行、对话流、输入框）。
  - 第一步**只出清单**：逐项对比画布和现在的 `Composer.tsx`、`SessionTabs`、`SessionView`，列出所有布局差异，交给主会话确认后再动手。画布里已知的几处：
    - 标签行高 46px，放在中间面板顶部；选中的标签是凸起样式。
    - 输入框分两行：第一行是占位文字，右上角是放大按钮；第二行工具栏从左到右是：添加文件、存入收纳盒、权限芯片、留白、模型名、推理档位、agent 名和版本号、上下文圆环按钮、发送按钮。
    - 发送按钮是分体的：左半边发送，右半边是一个小下拉，用来打开发送选项。
    - 两行之间的间距是 22px。
  - 贴边窄条和窄格（宽度不超过 580px）的单入口 hub 模式（`.composer.is-compact`）不能坏，见 AGENTS.md 第 4 条和「窄格 / 窄窗底栏」。
  - 文件：`Composer.tsx`、`SessionTabs.tsx`、它们现有的样式文件、i18n。不改发送链路和模型 / 档位的提交逻辑。
  - 验收：`npx tsc --noEmit`、`npx tsx scripts/verify-bridge-routing.mts`、`node scripts/verify-all.mjs`；普通窗口、贴边、分屏的窄格三种形态都要能正常发消息。
- **WP6b**：
  - 输入框：`0 6px 6px 0` 的圆角，3px agent 色条保留，阴影 `--sh-float`。
  - 发送按钮：`--dark` 底，`--sh-dark` 阴影。
  - 卡片：底色 `--raised-flat`，1px `--line` 描边，圆角 `0 6px 6px 0`。You 卡的 3px 左边条保留。
- **WP7**：分段切换器用胶囊形，凹陷的轨道里放一个凸起的选中块（画布 `renderVals` 里 `pills` 那一段）。
- **WP7b 额度区重排（结构包，三种风格一起换；2026-12-04 加）**：对照画板 A 右栏「额度」。现状问题：圈 ~40px 太小、每格两行字、当前来源另占一张带进度条的大卡。
  - 文件：`QuotaSection.tsx`（`PrimaryBlock` / `OtherDials` / `Dial`）、对应 CSS（`quota-dial*`、`quota-cur*`）、i18n。`quotaRail.ts` 的数据与匹配逻辑**不动**。
  - 一张网格：**3 列**，当前计费来源也进网格当第一格，不再单独出 `quota-cur` 大卡。当前格用凸起块（`--raised` + `--sh-raise`，经典用现有选中底色），名字加粗。**所有正常的圈都用 `--accent`（青绿，和现在产品一样醒目）**，不用 agent 色——agent 色在土红/灰蓝这些低饱和色上做圈不够亮；只有快满和用满换色，且用**鲜亮的警示色**，不用经典的 `--yellow` / `--red`（白天那两个是 `#8a6608` 土黄、`#b8343d` 暗红，做大圈显得脏）：新变量 `--q-warn`（白天 `#d99a00`、夜间 `#f0c35a`）、`--q-full`（白天 `#e5484d`、夜间 `#f2737a`），圈和下面那行字同色。经典下回退到同样的新值（这是结构包，三种风格一起换）。
  - 圈 **56px**：外环 r=24、线宽 4 = 主窗口（5 小时 / 周期）；内环 r=18、线宽 3、同色 45% 不透明 = 第二窗口（7 天），只有一个窗口的来源不画内环。`stroke-linecap: round`。
  - 圈心只放一个数：百分比 13px/600；用满写「满」；余额类（DeepSeek）圈心写 `¥16.7`（超 4 字符降到 11.5px），不再画 ¥ 图标、不再另写「余额」。
  - 圈下**最多两行**：第一行名字（11.5px，单行省略号）。第二行**只在有话要说时出现**：当前来源写重置倒计时（`1:42 后重置`）、≥80% 写「快满」（黄，圈也变黄）、用满写恢复日期（红，圈也变红）。其它格**不写日期**——重置时间、各窗口百分比全放进 `title` 悬停提示（键盘焦点同样可见）。
  - 网格下面一行小图例：「外圈 5 小时 · 内圈 7 天」，只在至少一格有内环时显示。
  - 点格子展开的详情（`quota-dials__detail`）保留，作为看完整窗口行的地方。
  - 动效：圈弧 `stroke-dasharray` 数值变化走 `--dur-slow` + `--ease-out`；reduced-motion 关掉。
  - 验收：`npx tsc --noEmit`、`node scripts/verify-all.mjs`；右栏 260px 宽时 3 列不挤压名字到看不出（长名字省略号 + title）；贴边窄条同样 3 列。
- **WP8**：
  - 浮层一律实色 `--raised` 加 `--sh-float`，遮罩用 `rgba(20,27,37,.2)`。
  - 对话框圆角 10，菜单圆角 6。
  - 菜单的选中行用凹陷样式（`--sunk` + `--sh-sunk`），也就是画布里的 `.mr.on2`。
  - **贴边浮层的 z-index 表不准改**（见 `base-chrome.css` 里的注释和 AGENTS.md）。
- **WP12**：进行中页面如果需要改结构（阶段步进条、席位列表），**先只换皮**，结构改动单独开包，并告诉主会话。

### 第 2 批：结构重做（DS，每个包都会改 TSX，审核要严）

这两个包改的是信息结构，不只是换皮，**经典风格也一起换成新版**（用户要的是新的信息结构）。如果用户想让经典保留旧版，就在 TSX 里按 `style` 分支，主会话做决定。

**WP9 Token 页一屏版**
- 对照画板：E（白天）、Q（夜间）。参考 ZCode：一屏显示完，不用往下滚。
- 版式：
  - 顶部是使用统计的大数字行（保持现在的样子）。
  - 往下是一行每日 token 柱状图。
  - 再往下是大号的模型用量圆饼，带图例。
  - 再往下是活动热图，7 行，`grid-template-rows: repeat(7, 13px)`。
  - 下面几块内容左右各收 20px，铺满宽度。
- 文件：`components/usage/*`、`styles/usage-v2/*`、i18n 片段 `fe-uv2*`。
- 数据仍然只从 `aggregateInsights` 来，**不准在组件里读台账**（见 AGENTS.md「Token 用量页 v2」）。
- 验收：`verify-usage-insights.mts`、`verify-usage-ledger.mts`、`usage-smoke.mts` 全过；中间栏 830px 宽时不出现滚动条。
- 进场动画按 2.6「Token 页进场动画」一起做，属于本包的验收项。

**WP10 模型设置**
- 对照画板：I（白天）、S（夜间）。
- 保持现在的左右两栏，加两处：
  - 右栏顶部加一条额度条，每个额度一个小圆环，加名字和剩余量。
  - 左栏的选中行和模型菜单的选中行一样清楚，用凹陷样式。
  - **减字（同 WP17 的规则，2026-12-04 加）**：
    - 标题旁的「共享引擎运行中 · 所有 agent 都能用…」换成一个绿点，原文进悬停提示。
    - 左栏每行只留名字（行高 34）；「Max · 已登录」「API Key · 3 个模型」进悬停提示。「已共享」换成强调色小点，「未共享」不显示任何东西；未登录的行尾显示强调色「登录」（可点）。额度百分比、余额照旧显示。
    - 详情副标题只留计划名（「Max 计划」），登录来源进悬停提示。
    - 删掉「开启后其他 agent 也能用…有账号与条款风险」那段说明——开启共享时本来就会弹确认框警告（AGENTS.md「订阅共享四族默认关」），说明放在那里。
    - 模型行：只留上下文长度（`1M`）和一个「能看图」小图标；思考档位数进悬停提示。「3 个 · 关掉的不会出现在模型菜单里」只留数字，解释进悬停提示。
    - 额度圈与右栏一样用 `--accent`。
- 文件：`ModelSettingsDialog.tsx`、它对应的样式、i18n。
- 不改任何 Rust 命令和数据流。
- 验收：`npx tsc --noEmit`、`node scripts/verify-all.mjs`。

**WP17 侧栏减字（2026-12-04 加，三种风格一起换）**
- 对照画板：A（白天）、P（夜间）的左右栏。用户反馈「文字特别多，两个侧栏繁杂」。
- 一条规则：**每行只放名字；第二行或尾部标记只在需要你注意时出现**（等你、出错、快满）。其余信息挪进悬停提示（`title`，键盘焦点同样可见）或悬停时才出现。
- 左栏：
  - 状态不用字：运行中 = agent 色点外加一圈同色细环（实现时环做缓慢呼吸，只给运行中的行，reduced-motion 下静止）；等你 = 行尾 6px 黄点（`aria-label="等你确认"`）；出错 = 行尾红点。去掉「运行中 / 等你 / 空闲」这些字。
  - 相对时间（`2h`、`1d`）只在悬停那一行时出现（画布 README 那行就是悬停态）。
  - 去掉日期分组（今天 / 昨天），按最近活动排序即可。
  - 员工下面的「等你 1 · 运行中 1」是状态过滤行：**过滤功能保留**，但只在有非零项时出现、只列非零项（画布示意的是全为 0 时的样子）；员工卡只留头像 + 名字一行，「你的助手 / 空闲」进悬停提示。
  - 项目、收纳盒、聊天后面的数量不常驻。
  - 小节标题右侧的 ＋ 等按钮平时透明，悬停或键盘聚焦到该小节标题时淡入（120ms）。
  - 「显示更多 · 5」改成「更多」。
- 右栏：
  - 顶部标签去掉数量（「共享 17」→「共享」）。
  - **任务、子代理保持现状不减**（用户 2026-12-04 试看后定：划线的已完成任务、「后台 ·」与秒数、子代理的「agent · 模型 · 权限」第二行都留着——这两块的文字是进度本身，不是噪音）。
  - 额度：去掉「外圈 / 内圈」图例（悬停提示里写清两个窗口）。
  - 改动文件：去掉「分支 xxx」那一行（放进标题的悬停提示）。
  - **空小节整块隐藏**：没有任务、没有子代理、没有改动时，连标题一起不显示（现在产品里的「还没有任务」「No local changes (or not a git repo)」都去掉）。
  - 小节标题右侧的刷新 / ··· 按钮同左栏，悬停才出现。
- 其它面板（同一条规则，2026-12-04 画布已示意；各面板改动归各自的包做，结构变动在包里先列给主会话看）：
  - 收纳盒（WP11）：输入框下面那行「也可以把文件…拖进来 / Ctrl Enter 保存」进输入框悬停提示；置顶组里的卡不再写「已置顶」；文件卡只写大小，路径进悬停提示；截图占位不写分辨率。
  - 圆桌召集（WP12）：去掉标题旁的流程链「简报 → 提案 → …」和模式说明段（模式芯片的悬停提示里写）；席位的「换模型」悬停才出现；底栏汇总只留「预算 N 次请求」。
  - 圆桌进行中（WP12）：副标题只留「38 / 60 次请求」，其余进悬停提示；发言卡的阶段前缀去掉（上方已有阶段分隔条），只留时间；右下那段流程说明去掉。
  - 右栏「共享」（WP7）：去掉顶部汇总行「MCP 3 · 技能 5…」和「勾选的项目会借给…」说明；MCP 的 stdio/http、插件的「全部 agent」不常驻（停用的仍标「已停用」）；交接说明压成一行「切换 agent 时带上摘要」，路径进悬停提示。
  - 外观菜单（WP4）：去掉「也可以在 Ctrl K 里切换」和三张风格卡下面的说明文字（缩略图本身就是说明）。
  - Agent 菜单（WP8）：版本号不常驻，进悬停提示；「未装」照旧显示。
  - 不动：首启引导（新用户需要文字）、Ctrl K 底部键位提示、模型菜单里共享模型的来源与上下文（选模型时要看）、右栏「图片」底部的「只统计已加载的对话」（AGENTS.md 要求的如实提示）。
- 文件：`ProjectShelf.tsx`（会话行、项目行、员工区）、`ContextPanel.tsx` 及右栏各小节组件、`QuotaSection.tsx`（图例）、对应 CSS、i18n（新增各状态的 aria-label / title 文案，en 同步）。
- 不动：状态的数据来源与判定逻辑、侧栏状态过滤 chip（AGENTS.md「反馈批二」那套）、贴边窄条的进行中列表。
- 验收：`npx tsc --noEmit`、`node scripts/verify-all.mjs`；读屏或 Tab 键能拿到每个被隐藏成点 / 悬停的信息；贴边与普通窗口都检查；按钮淡入在 reduced-motion 下改为直接显示。

**WP13 首启引导改成分步（2026-12-04 改，三种风格一起换）**
- **推翻旧定案**：AGENTS.md「模型设置统一 + 首启引导」写的是「一页式，不做向导」。用户 2026-12-04 试看一页式后反馈「打开全是信息，懵了，要克制」，改成分步。落地后 WP15 要同步改 AGENTS.md 和 `docs/CURRENT.md` 那一条。
- 对照画板：M ①、M ②、M ③（画布最下面一排）。
- 形状：窄对话框（520px），每页只问一件事、只有一个主按钮。顶部左边是步骤点（当前步是拉长的短条），右边是「跳过」文字链；底部左「上一步」、右主按钮。不再有「下次不再自动弹出」勾选框：**走完或点跳过都算看过**，之后只从 Ctrl K「开始使用」打开。
- 三页：
  1. **先选一个 agent**：副标题一句「在你电脑上找到了 N 个，之后随时可以换」。列出已安装的前 3 个（agent 色点 + 名字），默认选第一个，选中项凸起 + 强调色描边 + 对勾；其余收成「还有 N 个」。不显示版本号。
  2. **用哪里的模型？**：两张大卡二选一：已登录的订阅（「Claude 订阅 / Max · 已登录」）和「API Key（DeepSeek、智谱、中转…）」。选 API Key 时主按钮变成「添加来源」，打开现有的自定义来源对话框，加完回到这一页。
  3. **准备好了**：一个对勾圆章 + 「准备好了」+ 一行「Claude Code · opus-5.5」，主按钮「开始第一场对话」。
- **能跳就跳**（克制的关键）：检测到只有一个可用 agent → 第 1 页不出现；检测到已登录订阅或已有 API 来源 → 第 2 页不出现；两样都齐 → 直接只出第 3 页。步骤点按实际出现的页数画。
- 一个都没检测到（没有 agent 或没有任何模型来源）时，第 2 页的大卡换成「登录订阅 / 添加 API Key / 先随便看看」三条路，沿用现有引导的三条路逻辑。
- 自动弹出的条件照旧（没有任何会话且没看过）；localStorage 键照旧 `marionette-getting-started-v1`。
- 动效：换页用 `opacity` + `translateX(12px)→0` 140ms，「上一步」反方向；步骤点的长条滑到新位置（同分段切换器的滑块机制）。
- 文件：`GettingStartedGuide.tsx`、对应样式、i18n（新增各页文案，en 同步）。检测数据来源不变。
- 验收：`npx tsc --noEmit`、`node scripts/verify-all.mjs`；四种检测情形（全齐 / 缺 agent 选择 / 缺模型来源 / 什么都没有）各走一遍，确认跳页正确、跳过后不再自动弹出。

### 第 3 批：入口、适配、文档

**WP16 动效（DS，第 1 批之后做，或者和 WP14 一起做）**
- 按 2.6 实现。
- 文件：
  - `src/styles/motion.css`：加两个新变量，加经典也要有的按下和浮层动效。
  - 新增 `src/styles/soft/motion.css`：Soft 专属的动效（凸起的回弹、风格卡片等）。
  - 分段切换器和 Ctrl K 的滑动高亮块需要一个小组件或 hook，例如 `useSlidingIndicator(containerRef, activeKey)`：量出选中项的位置和宽度，写成 CSS 变量。放在 `src/lib/`，给 WP7、WP4、WP9、WP8 共用。
  - 外观切换的 `startViewTransition` 写在 WP1 的 `useAppearance` 里（由 WP16 补上）。
- 验收：2.6 末尾的四条，加 `npx tsc --noEmit` 和 `npm run build`。

**WP4 外观菜单 + Ctrl K（DS，第 0 批完成后可以和第 1 批并行）**
- 对照画板：X。
- 文件：
  - 新增 `components/AppearanceMenu.tsx`。
  - `ProjectShelf.tsx` 的太阳按钮（大约 1321 行）改成打开这个菜单。
  - `CommandPalette.tsx` 加入口。
  - 新增 i18n 片段 `locales/parts/fe-appearance.{zh,en}.ts`，并在 `zh-CN.ts` / `en.ts` 里合并进来。
  - 新增 `soft/appearance.css`。
- 菜单内容：
  - 三张风格卡片（松弛 / 紧凑 / 经典）。缩略图用 CSS 画的带内容的小窗口，**不用图片**，照抄画板 X 里的写法。
  - 明暗三段切换。
  - 「最大化时自动用紧凑布局」开关。
- Ctrl K 加两条：「外观…」打开同一个菜单；「切换明暗」只在白天和夜间之间切。
- 红线：
  - 贴边态下这个菜单必须 portal 出去，走 `DockedLayer` 那一套，否则会被 `.dock-chrome` 的层叠上下文盖住（AGENTS.md「贴边浮层」）。
  - en 片段要用 `satisfies`，少一个键 tsc 就报错。
  - 在 `useMemo` 里算的文案要把 `locale` 放进依赖数组。
- 验收：在普通窗口、贴边、独立小窗三种形态下都能打开菜单并切换；切换后不需要重载就生效。

**WP14 四种形态 × 两种明暗走查（主会话）**
- 四种形态：普通窗口、贴边、分屏、独立小窗。两种明暗：白天、夜间。
- 每种组合都检查一遍：
  - 对比度。
  - 浮层能不能盖住面板。
  - 晕染有没有被面板里的容器挡住。
  - 最大化 / 还原能不能来回切。
  - 经典有没有变化（对比 WP0 的截图）。
- 浏览器标签（child WebView2）区域：Soft 下它是方角矩形，盖在圆角面板上，会把面板角露出来。处理办法：让浏览器所在的那一格面板内缩 1px，或者接受方角。主会话决定。

**WP15 文档（DS 写初稿，主会话审）**
- `docs/guides/ui-language.md` 加「Soft」一节，内容来自 2.1–2.4 和第 1 节里的规矩：
  - 浮层不透明、不准用 `backdrop-filter`；
  - 圆角分级；
  - 凸起 / 凹陷 / 平面的用法；
  - 晕染只画在面板最外层；
  - Soft 样式只写进 `soft/` 目录。
- `docs/CURRENT.md` 加外观菜单的行为说明。
- `docs/guides/ui-language.md` 的「信息克制」、第 4/7 条、侧栏、右栏额度几处已在 2026-12-04 先改（作为方向）；落地后只需把开头的「修订」提示删掉，并核对实际实现与文字一致。
- `AGENTS.md`「模型设置统一 + 首启引导」一节：「一页式，不做向导」改成分步规则（WP13）；`docs/CURRENT.md` 同步。
- `AGENTS.md` 加一节红线摘要：
  - 预载脚本和 `theme.ts` 必须同步；
  - `data-theme` 不扩值；
  - 贴边一律紧凑；
  - `fixed` 背景遇到带 `transform` 的祖先会失效。

## 4. 派活顺序

```
第 0 批  WP0 → WP1 ─┬─ WP3 ──┐
                    └─ WP2 ──┤  （WP2 是 DS，和 WP1 并行）
第 1 批  WP5 WP6a WP7(+7b) WP8 WP11 WP12 WP4   （DS 全部并行）
         WP6b                                   （等 WP6a 合并后）
         WP16                                   （动效，等第 1 批的皮肤都落下来）
第 2 批  WP9 + WP10 + WP17 + WP13                                 （DS，主会话逐个审 diff）
第 3 批  WP14（主会话） + WP15（DS 写初稿）
```

每个包结束时，主会话做三件事：
1. 看 diff，确认没有越出文件范围。
2. 用 `demo-instance` 打开白天和夜间，和画布对比。
3. 抽查一眼经典：颜色和圆角没变；如果这个包是结构包（WP6a、WP9、WP10），经典的布局应该跟着变。
4. 按 2.6 的验收方法试一遍按下和开关。

## 5. 派活简报模板（贴给 OpenCode 的子代理）

```
你在 Marionette 仓库（Tauri 2 + React）里实现 Soft 主题的 <WP 编号>：<一句话目标>。

必读：
- docs/plans/plan-soft-theme.md 的第 1、2 节和 <WP 编号> 这一条
- docs/guides/ui-language.md
- 视觉真相：docs/design/soft-theme/canvas/Main.dc.html。在里面搜 <画板对应的 sc-if 块名>，数值从内联样式和顶部 <style> 里查。
- 变量：docs/design/soft-theme/soft-tokens.draft.css，以及 src/styles/soft/tokens.css（WP2 的产物）

只准改这些文件：<列表>。其它文件一律不动；需要动的话停下来，写进最终报告。
规则：Soft 的规则只写进 src/styles/soft/<区域>.css，每条都带 :root[data-style="soft"] 前缀。不改已有样式文件里的规则。经典主题的颜色、圆角、阴影必须保持原样（结构包 WP6a / WP9 / WP10 除外：它们改的是三种风格共用的布局）。每个能点的元素都要按 2.6 做按下和悬停的反馈。
不准：backdrop-filter、半透明的浮层、提交 git、改 Rust。

完成标准：npx tsc --noEmit 和 npm run build 都通过；<该包自己的验收>。
最终报告写清楚：改了哪些文件；画布上哪些地方没能对上，原因是什么；需要主会话决定的问题。
```

## 6. 风险

| 风险 | 对策 |
|---|---|
| 标题栏并进面板，拖动区域或窗口按钮失效 | WP3 先试方案 (a)，不行就退到 (b) |
| 带 `transform` 的祖先让晕染错位 | 贴边一律紧凑并改用纯色；其它带 `transform` 的容器在 WP14 里排查 |
| 子代理改了已有样式文件，导致经典走样 | 每个包都看 diff 加 WP0 截图对比；第 1 批除 WP6a 外只允许新增文件 |
| 181 处 `box-shadow` 的分级判断错 | WP2 只出清单，由各区域的包按清单逐个判断 |
| 只做了静态皮肤、没有动效，一按就露馅 | 动效写进每个包的简报；WP16 统一补齐；WP14 走查时逐个按住试 |
| 老用户被迁移成 Soft | 迁移只认「有没有旧的主题键」；WP1 的单测覆盖四种情况 |

回归命令：`npx tsc --noEmit`、`npm run build`、`node scripts/verify-all.mjs`、`npx tsx scripts/verify-appearance.mts`（WP1 新增）。第 2 批另外要跑 usage 的三个脚本。
