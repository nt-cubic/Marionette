<p align="center">
  <img src="docs/logo.png" alt="Marionette" width="160" />
</p>

<h1 align="center">Marionette</h1>

<h3 align="center">你只管任性。剩下的，交给木偶。</h3>

<p align="center">
  每个模型，都跑在它最擅长的环境里：Claude 用 Claude Code，GPT 用 Codex，Grok 用 Grok Build，DeepSeek 用 DeepSeek Harness。<br>
  你不需要一个 Agent 做所有事，只需要一个窗口让它们各司其职。
</p>

<p align="center">
  <b>中文</b> | <a href="README.en.md">English</a> | <a href="https://nt-cubic.github.io/Marionette/site/">官网</a>
</p>

<p align="center">
  <a href="https://github.com/nt-cubic/Marionette/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/nt-cubic/Marionette?style=for-the-badge&logo=github&color=1B54E8&labelColor=20242D"></a>
  <a href="https://github.com/nt-cubic/Marionette/releases"><img alt="downloads" src="https://img.shields.io/github/downloads/nt-cubic/Marionette/total?style=for-the-badge&logo=github&color=34D399&labelColor=20242D"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/nt-cubic/Marionette?style=for-the-badge&logo=opensourceinitiative&logoColor=white&color=5319E7&labelColor=20242D"></a>
  <img alt="platform" src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%2010%2F11%20x64-0078D4?style=for-the-badge&logo=windows&labelColor=20242D">
</p>

<p align="center">
  <img src="docs/screenshots/hero.webp" alt="Marionette 主界面" width="100%" />
</p>

```powershell
irm https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1 | iex
```

<p align="center"><sub>Windows 单文件，不到 6 MB（约 5.7 MB），免管理员。如果它对你有用，请在右上角点个 ⭐。</sub></p>

---

## 它是什么

每个 coding agent 都在自己的主场上更强。可同时用几个的时候，代价就来了：终端和聊天窗口越开越多，会话散落在各家的 CLI 里，key、订阅、MCP、技能每个 Agent 都要配一遍，长任务卡在一个权限确认上，人就不敢走开。

**Marionette 不实现 Agent，也不替代它们。** 它把 Agent 收进同一个窗口，负责启动、展示、切换、记录和交接：谁在跑、跑到哪一步、改了哪些文件、花了多少额度，都摊在一处。判断和拍板留给你。

---

## 设计：Soft

Marionette 的界面叫 **Soft**。我们不想让它看起来像又一个聊天框，也不想让它像仪表盘。

- **对话流就是设计系统。** 你说的话、Agent 的回复、思考与工具轨迹、改动交付卡，各是一种卡片，靠左边条的颜色认出是谁在说话。卡片本身就是界面的骨架，不另起一套组件。
- **三块面板，一个桌面。** 左边是员工、项目和会话，中间是对话，右边是此刻的环境、任务、子代理、额度和改动。面板之间留白，阴影短而轻，宽松模式下窗口本身是透明的。
- **安静的状态。** 正在跑的会话标题上有一道缓慢的光；额度是一圈圆环，接近用完才变色；等你确认的事会主动走到你面前，其余时候不打扰。
- **宽松与紧凑，亮与暗。** 四种组合都是一等公民，不是事后补的皮肤。

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/main-dark.webp" alt="宽松 · 暗色" /></td>
    <td width="50%"><img src="docs/screenshots/compact.webp" alt="紧凑 · 亮色" /></td>
  </tr>
  <tr>
    <td align="center"><sub>宽松 · 暗色</sub></td>
    <td align="center"><sub>紧凑 · 亮色</sub></td>
  </tr>
</table>

---

## 你会怎么用它

### 同一件事，交给不同的 Agent

把会话标签拖到中栏边缘就能分屏，最多四格。左边让 Claude Code 改，右边让 Codex 写测试，下面让 OpenCode 查文档；每格有自己的标签、对话和输入框，答案放在一起比。

<p align="center">
  <img src="docs/screenshots/split.webp" alt="三格分屏" width="100%" />
</p>

### AI 可以换，思考不用换

额度用完了，或者想听听另一个模型怎么看？在输入框的 Agent 菜单里换一个，同一段对话接着聊。Marionette 把前面的对话整理成摘要，连同这段时间改过的文件一起交给新的 Agent，随你发的下一条消息送过去：不用复制粘贴，也不用把来龙去脉再讲一遍。交接内容是项目里一份普通的 `.marionette/handoff.md`，想看想改都行。

<p align="center">
  <img src="docs/screenshots/handoff.webp" alt="在同一段对话里换一个 Agent" width="100%" />
</p>

### 雇一位员工，把事情交出去

普通会话是你盯着它干活；**员工**是你交代完就可以走开的那种。

- **一句话交代。** 侧栏顶部就是员工，第一次打开已经有一位叫 Mari 的示例助手，不用先配置。对它说「看看这个项目最近改了什么，把测试补齐」，它自己拆任务、派 worker 去对应项目里干活，跑完回来给你一个结论。
- **对话里只有决定。** 员工的聊天里看不到刷屏的工具日志，只有你说的话、它的回复和**工作卡**。每派出一个任务就有一张卡，从「已接单」一路走到「已开工 / 等你确认 / 已交付 / 失败」，卡上直接能确认、继续、停止、打开交付物。
- **员工自己不动手。** 员工本身只读，改项目必须派 worker；每个项目单独决定员工能不能派人去写、能不能用 Computer Use。权限来自你给的授权，模型不能自己加。
- **谁需要你，一眼看到。** 名册上每位员工尾部显示「等你 · N」；右栏把任务分成待你处理、进行中、最近交付三组，点开就是时间线、卡在哪、为什么失败。
- **它记得。** 每位员工有自己的记忆和承诺：做完的事自动记进日志，答应「明天再看一次」的事到期会自己醒来。
- **随时叫停。** 一个按钮暂停全部员工，进行中的任务、它们开的浏览器标签和电脑控制权限一并收回；恢复必须你亲手点。

<p align="center">
  <img src="docs/screenshots/staff.webp" alt="员工 Mari 的聊天：工作卡与右栏工作区" width="100%" />
</p>

### 让 Agent 之间互相派活

在任何一场普通对话里，你都可以说「把这块调研派给 Codex 的便宜模型」，当前的 Agent 会自己把子任务派给另一个 Agent 和模型。

- **派出去的活看得见。** 父对话里出现一张派活卡，内嵌子任务的实时输出；子任务本身是侧栏里一场普通会话，随时能点进去追问或接管。
- **派完就睡，做完叫醒。** 父 Agent 派完不会反复去问「好了没」，子任务结束时宿主把结果送回父对话。父对话没开着就先存着，你打开时再补上，不会替你偷偷花钱唤起。
- **权限不会越级。** 子任务用和父对话同一档的权限：父对话只读，子任务就只读；父对话是免审批，子任务也不再一步一弹卡。
- **说哪个模型就是哪个模型。** 指定的模型对方不认，任务立刻失败，并带回它真正支持的模型清单，绝不悄悄换成默认的贵模型。
- **能过夜，也能反悔。** 撞上额度限制会排队，过 5、15、30 分钟自动续跑；20 分钟毫无动静判为卡死，不会当成完成。git 项目开工前自动记一个存档点，结果卡上可以一键把这次改动回滚。还可以附一个 JSON 模板，要求子任务按格式交结果。
- **想隔离就开新分支。** 选择 worktree 隔离时，子任务在独立分支里干，合不合并由你决定。

<p align="center">
  <img src="docs/screenshots/delegate.webp" alt="一场对话把两件旁支派给 OpenCode 和 DeepSeek" width="100%" />
</p>

### 圆桌：先商量，再动手

重要的改动不想只听一个模型的？开一场**圆桌**，把几个模型请上桌：

1. 各自陈述方案，再互相评审、挑毛病；
2. 主导的模型汇总成一份计划，**你批准之前什么都不执行**；
3. 执行阶段并行的任务各在自己的 git worktree 里跑，按依赖顺序合并，冲突会明确报出来，绝不静默覆盖；
4. 验证阶段碰到 `git push`、`rm -rf` 这类危险命令，整场暂停，等你裁决。

<p align="center">
  <img src="docs/screenshots/council.webp" alt="圆桌：第二轮质询" width="100%" />
</p>

### 一个账号，喂给任何 Agent

DeepSeek、GLM、Kimi、OpenRouter、OpenCode Go 的 key，Claude、ChatGPT、Grok、Gemini 的订阅，登记一次，就能出现在任意 Agent 的模型菜单里。右栏的额度圆环看的是**你此刻用的模型**的提供商，点开就是每个窗口的用量和重置时间。

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/models.webp" alt="模型菜单" /></td>
    <td width="50%"><img src="docs/screenshots/quota.webp" alt="额度详情" /></td>
  </tr>
  <tr>
    <td align="center"><sub>任意 Agent 的模型菜单都能选共享模型</sub></td>
    <td align="center"><sub>额度：按模型提供商，不按 Agent</sub></td>
  </tr>
</table>

### 先收集，再开工

一段文字、一个链接、一张截图、一个文件，拖进**收纳盒**就是一张卡片，可以打标签、置顶。勾选几张开一场新对话，材料清单自动进输入框。

<p align="center">
  <img src="docs/screenshots/memo.webp" alt="收纳盒" width="100%" />
</p>

---

## 功能一览

| | |
|---|---|
| **多家 Agent** | OpenCode、Claude Code、Codex、Grok Build、ZCode、DeepSeek Harness、Pi、Google Antigravity 内置；ChatGPT 与 DeepSeek 网页版各是一个纯聊天 Agent；其它支持 ACP 的 Agent 可自行添加 |
| **共享模型** | 自研 Rust 引擎在进程内运行，key 与订阅统一路由；订阅共享默认关闭，开启前会提醒账号风险 |
| **插件与记忆** | MCP、Skills、插件装一次，所有 Agent 生效；长期记忆随你换 Agent |
| **Token 用量** | 新算、缓存读写、输出分开记账，按天和模型折算；每个数字标明实测、估算还是牌价；可回填各家 CLI 的历史会话 |
| **内置浏览器** | 浏览器是一枚窗格标签，Agent 读页面结构树、按元素操作；你可以在页面上圈选元素加批注，发给对话 |
| **Computer Use** | 浏览器之外的活也能交：每一次控制先过授权卡，按键走白名单 |
| **Telegram** | 绑定一个 bot 后，跑完、等你批准、出错都会推过去，权限和提问能直接在 Telegram 里点；回一句话就是往那个会话发消息 |
| **设置** | 通知、网络代理、文本生成、子代理、插件与技能、记忆，集中在一个可搜索的设置窗口里 |
| **界面自愈** | 界面卡死或崩溃时自动重新载入，后台和正在跑的会话不受影响 |
| **日常** | Ctrl K 命令面板、Ctrl F 对话内查找、标签撕出成独立窗口、空闲会话自动挂起省内存、中英双语 |

---

## 快速开始

**一行安装（推荐）**：装进 `%LOCALAPPDATA%\Programs\Marionette`，加入开始菜单，终端里也有 `marionette` 命令；之后应用内更新会原地替换。不需要管理员权限。

```powershell
irm https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1 | iex
```

> **系统要求**：Windows 10 / 11 x64，需要 WebView2 Runtime（Win11 与更新过的 Win10 自带）。各 Agent 需要你自己安装并登录，首次启动的引导会告诉你哪些已经可用。

### 便携版与卸载

也可以[下载](https://github.com/nt-cubic/Marionette/releases/latest) `Marionette.exe` 直接双击运行（不进开始菜单）。

卸载（先退出应用）：

```powershell
curl.exe -fsSLo install.ps1 https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
del install.ps1
```

### 从源码运行

```bash
git clone https://github.com/nt-cubic/Marionette
cd Marionette
npm install && npm run tauri dev
```

### 更多文档

| 想了解 | 去看 |
|---|---|
| 产品现状与每项能力的细节 | [docs/CURRENT.md](docs/CURRENT.md) |
| 全部文档索引 | [docs/README.md](docs/README.md) |
| 界面设计规范 | [docs/guides/ui-language.md](docs/guides/ui-language.md) |
| 界面文案（中英双语）怎么改 | [docs/guides/i18n-guide.md](docs/guides/i18n-guide.md) |
| 改代码之前要知道的规矩（给人和 AI 读） | [AGENTS.md](AGENTS.md) 的索引 → [docs/agents/](docs/agents/) |

README 里的截图由 `node scripts/shoot-readme.mjs` 从浏览器预览场景生成，界面改了重跑一次即可。

---

## 开源许可证

本项目基于 [MIT License](LICENSE) 开源。

## 友情链接

- [LINUX DO](https://linux.do/) — 新的理想型社区
