# 08 实现与移植

## 开关在哪

外观由 `<html>` 上的三个属性决定：

```html
<html data-theme="white | dim" data-style="soft | classic" data-density="compact">
```

| 属性 | 值 | 来源 |
|---|---|---|
| `data-theme` | `white`（白天）/ `dim`（夜里） | 用户选的明暗：`light` / `dark` / `system`（跟随系统） |
| `data-style` | `soft` / `classic` | 用户选的风格：`relaxed`（松弛）/ `compact`（紧凑）都是 `soft`；`classic` 是经典 |
| `data-density` | `compact` 或不设 | 选了紧凑；或窗口最大化且开着「最大化时紧凑」；或撕出去的小窗 |

逻辑在 `src/lib/appearance.ts`：`resolveAttrs()` 是纯函数（输入偏好、是否最大化、是否小窗，输出三个属性），`useAppearance()` 负责读写偏好（`marionette-style`、`marionette-scheme`、`marionette-compact-when-maximized`）并把属性写到 `<html>` 上。

## 变量怎么分层

```
src/styles/tokens.css        产品变量（经典风格的值），所有组件只认这些名字
src/styles/motion.css        时长、缓动、全局减少动态效果
src/styles/soft/tokens.css   :root[data-style="soft"][data-theme="white|dim"] 下覆盖同名变量
                             + Soft 新增的变量（--raised、--sunk、--sh-*、--soft-paint-*…）
src/styles/soft/*.css        Soft 专属的组件规则
```

三条规矩：

1. **改值不改名。** Soft 首先是给已有变量换一套值（`--panel`、`--text`、`--accent`…）。组件 CSS 不需要知道当前是哪种风格。
2. **新变量带经典回退。** Soft 新增的变量在经典风格下也要有意义的回退值，或者只在 `soft/*.css` 里用。
3. **Soft 的组件规则只写在 `src/styles/soft/` 里**，选择器一律以 `:root[data-style="soft"]` 开头。不在共用的 CSS 里写 `[data-style="soft"]` 分支。

`soft/*.css` 由 `src/styles/app.css` 依次引入，排在所有共用样式之后，所以特异性相同的规则 Soft 会赢。

## 文件地图

| 文件 | 管什么 |
|---|---|
| `tokens.css` | 两套值：白天、夜里；紧凑模式的覆盖 |
| `appearance.css` | 外观设置里的分段切换器、预览缩略图 |
| `shell.css` | 窗口骨架：三块面板、晕染、标题行、分屏抬升、松弛 / 紧凑 |
| `shelf.css` | 左栏：员工、项目、会话行、呼吸环 |
| `tabgroups.css` | 标签组：凹槽、凸起的当前标签、组头 |
| `transcript.css` | 对话流：You / Reply 卡、过程块、交付卡 |
| `prompts.css` | 等你回答的卡（提问、计划）和权限对话框 |
| `composer.css` | 输入框、模式左边条、发送键 |
| `rail.css` | 右栏：页签、此刻、任务 |
| `session-info.css` | 右栏的会话信息 |
| `overlays.css` | 遮罩、对话框、菜单、命令面板的外壳和进场动画 |
| `palette.css` | 命令面板内部 |
| `guide.css` | 首启引导 |
| `model-settings.css` | 模型设置 |
| `usage.css` | 用量分析页 |
| `council.css` | 圆桌 |
| `memo.css` | 收纳盒 |
| `annotator.css` | 浏览器批注抽屉 |
| `image-viewer.css` | 大图查看器 |
| `motion.css` | Soft 的进场、按下、循环动画 |

## 身份色

`src/lib/agentInk.ts` 的 `agentInkStyle(agentId)` 返回 `{ "--agent-ink": … }`，挂在卡片、行、标签上。CSS 里只写：

```css
border-left-color: var(--agent-ink, var(--accent));
background: color-mix(in srgb, var(--agent-ink) 8%, transparent);
```

不要在组件里按 Agent id 写分支选颜色。

## 晕染的实现

```css
:root[data-style="soft"] .left-rail,
:root[data-style="soft"] .context-panel {
  background: var(--soft-paint-side);
  background-attachment: fixed;
}
:root[data-style="soft"] .center-workspace {
  background: var(--soft-paint-center);
  background-attachment: fixed;
}
```

（示意；真实选择器是 `.left-rail`、`.center-workspace`、`.context-panel`，见 `shell.css`，另有 `background-size: 100vw 100vh`。）面板里所有内层容器都要 `background: transparent`。紧凑模式不换底，只去掉边距、缝和圆角。

## 已知偏差

代码和这套规则不一致的地方。修的时候顺手删掉对应的行。

| 在哪 | 偏差 | 应该 |
|---|---|---|
| `shell.css` 面板网格 | `transition: grid-template-columns 0.15s ease` 写死时长、动了布局属性 | 拖动侧栏不该有过渡；若保留，用 `--dur-fast` / `--ease-out` |
| 右栏会话信息 | 宽度变化有过渡 | 不动宽度，用淡入淡出 |
| `rail.css` | 有一处 `70ms ease` 写死 | `--dur-press` / `--ease-press` |
| 额度圆弧 | 600 / 700ms 写死 | 提成变量；计划里写的是 `stroke-dashoffset`，代码用的是 `stroke-dasharray`，二选一统一 |
| 菜单进场 | `soft/motion.css` 的 `soft-motion-menu-in` 和 `overlays.css` 的 `soft-overlay-menu-in` 两份 | 合并成一份 |
| 分段切换器滑块 | `appearance.css` 和 `soft/motion.css` 各有一套规则 | 合并 |
| 菜单退出 | 计划里有 100ms 的退出动画，未实现 | 补上或从计划里删掉 |
| `--radius-bar` | 定义了但没有用 | 数据条改用它，或删掉 |
| 呼吸环 | `shelf-live-ring` 没有限定在 Soft 下 | 移进 `soft/` 或确认经典也要 |

## 搬到别的软件

这套语言不绑定 Marionette。另起一个产品时：

### 必须带走的

1. **`soft/tokens.css` 的两套值**：五层地面、文字四档、线三档、状态色、阴影、圆角、间距。把变量名换成新产品自己的就行。
2. **`motion.css` 的时长和缓动**。
3. **晕染的两个变量**和「只画在最外层、按窗口坐标」这条规则。
4. **四条层次规则**：内容平、控件凸、容器凹、浮层浮。
5. 这套文档的 01、02、05、06、07 章。

### 可以换的

- 强调色：青绿 `#1f8a76` 可以换成新产品的品牌色，但要同时调夜里那一档（夜里的强调色更亮），并重新检查对比度。
- 晕染的颜色和位置：光可以换颜色、换位置，但保持「一个主光源 + 两三团辅光」，强度在 .1–.25 之间。
- 身份色：Marionette 用它区分 Agent；别的产品可以用它区分项目、账号、频道——但同样只上三处。

### 不要带走的

- Marionette 特有的组件（对话流、额度圈、轨迹图）。照着 04 章的思路做新产品自己的组件。
- 经典风格。它是历史兼容，不是 Soft 的一部分。

### 一个最小起步

```html
<html data-style="soft" data-theme="white">
<link rel="stylesheet" href="tokens.css">       <!-- 产品自己的变量名 -->
<link rel="stylesheet" href="soft-tokens.css">  <!-- 两套值 -->
<link rel="stylesheet" href="motion.css">
```

然后从三块面板 + 晕染开始，再做第一个凸起的按钮、第一个凹陷的井、第一张平的卡。[样板页](specimen.html)就是这样一个最小起步，可以直接拿去拆。
