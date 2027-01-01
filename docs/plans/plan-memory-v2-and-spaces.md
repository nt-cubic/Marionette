# 竞品技术审计对账与下一阶段路线：Memory 2.0 + 项目分组（Spaces）（2026-12-31）

> **状态**：规划与参考基线（待分批立项，暂未改代码）。
> **审计基准**：Marionette `v1.1.7`（`a853ada`），横向对照源码快照 Orca `v1.4.214`（`b1f3db8`）、T3 Code `v0.1.18`（`1a667ad`）、Codeg `v0.62.0`（`9a71a3c`），以及工作空间方向的 Open WebUI Folders、Claude Code Subagents、ComfyUI。
> **文档定位**：把外部竞品技术审计结论、本仓既有路线图（`plan-t3code-adoption.md`、`plan-codeg-borrow.md`、`plan-project-library.md` 等）的源码实证对账，以及 **「Memory 2.0 + 项目二级工作空间（Space / 分组）」合流方案** 收敛为一份长期参考与推进蓝图。现行已落地行为仍以 [`docs/CURRENT.md`](../CURRENT.md) 为准。

---

## 0. 核心结论速览

1. **产品终局定位**：Marionette 不是 AI IDE（不追 Orca 的重编辑器/远程开发机），也不是云端编排服务端（不追 T3 Code 的多端 Server），而是 **轻量级、模型无关、跨 Harness 的本地 AI Agent 控制平面**——「统一管理你的 AI，而不是再增加一个 AI」。
2. **三大真正护城河**（单靠竞品加几个设置页追不上的组合）：
   - **Engine Gateway（`engine_gateway/*` + `model_bridge.rs`）**：真正的跨协议请求/流式响应/工具调用转换与 fail-closed 模型绑定，把「喜欢的 Harness」和「购买的模型/订阅」解耦。
   - **Shared Memory（`memory.rs` → 待升级 2.0）**：应用层接管长期记忆，跨 Claude / Codex / Grok / OpenCode / DSH / ZCode 共享知识。
   - **Conversation Links（`links.rs`）**：普通会话之间的常驻跟随、审查队列与自动反馈闭环（区别于一次性子代理调用）。
3. **下一阶段最高优合流方向**：将 **「共享记忆 2.0」** 与 **「项目二级工作空间（Space / 分组，如 Unity 下的 UI 部门 / 角色美术 / 动作管线）」** 合并为同一次架构升级。
   - **原因**：单做记忆分级会让用户陷入手动打标签的负担；把「分组」放进左栏项目下，**空间位置天然就是记忆与工具的作用域**，同时一次性解决一个大项目几百条会话归类、重复配环境、跨项目记忆串味三大痛点。
   - **节奏**：先做「长期专业工作空间的组织与复用」（MVP 四件套），完整的确定性多步自动化管线后置验证。

---

## 1. 四方竞品横向审计与现仓源码对账

### 1.1 四款产品的重心分野与架构对照

| 维度 | Marionette (`v1.1.7`) | Orca (`v1.4.214`) | T3 Code (`v0.1.18`) | Codeg (`v0.62.0`) |
|---|---|---|---|---|
| **核心重心** | 本地跨 Harness 控制层（模型互通 / 共享记忆 / 会话互看 / 极轻量） | 并行 Agent 开发环境（Worktree / 终端 / 远程机器 / 代码审查 / Bots） | 服务端优先的 Agent 控制平面（事件持久化 / 多端 / Workflows / 跨机派发） | 全功能多 Agent 工作空间（多供应商连接 / 派活 / 个人助理 / 多端生态） |
| **桌面与前端** | Tauri 2 + React + Vite（系统 WebView2） | Electron + React | Electron + React | Tauri + React + Next.js |
| **核心后端** | Rust（单进程内嵌网关 + std 线程 + `ureq`/`tiny_http`，禁 `tokio`） | TypeScript + Node.js Daemon + 原生组件 | TypeScript + Effect + 独立 Server | Rust Workspace（多 crate：`tokio` + `axum` + `SeaORM`） |
| **状态持久化** | JSON / append-only JSONL / 按需 `rusqlite` | SQLite + 原生会话存储 | SQLite（EventStore + Projection + Outbox） | SQLite（SeaORM）+ Git（助理记忆版本） |
| **模型接入层** | **本地协议转换网关（IR 互转）** + 原生 Agent | 原生适配器 | Provider Adapters | 多协议 Provider Endpoint 绑定兼容 Agent |
| **竞争关系判断** | 本仓基线（约 5.7 MB 便携包） | 开发工作流与 Bots 参考对象 | 状态机、Outbox 与可观测性参考对象 | **定位重叠度最高的直接竞品，重点长期跟踪** |

> **认知校准**：单纯宣传「支持 ACP」或「支持跨 Agent 子代理」已不再构成壁垒（Orca 结构化会话已部分走 ACP + 托管 CLI；T3 Code 已有 ACP Registry 与跨机/跨模型子代理；Codeg 已有统一模型源与跨 Agent 委派）。真正的差异在下面的架构纵深。

### 1.2 功能矩阵快照

🟢 实现较深入　🟡 部分支持或采用其他路径　⚪ 未内置或明确不做

| 领域 | 能力项 | Marionette | Orca | T3 Code | Codeg | 现仓备注 |
|---|---|---|---|---|---|---|
| **模型与记忆** | 内置跨模型 API 协议转换（Chat / Responses / Messages IR） | 🟢 | ⚪ | ⚪ | 🟡 | Codeg 侧重兼容协议 Endpoint 绑定；本仓是通用协议转换网关 |
| | 跨 Harness 订阅共享 + 发送 fail-closed | 🟢 | ⚪ | ⚪ | 🟡 | 目标模型未同步成功即中止发送，绝不静默回落昂贵原生模型 |
| | 多账号优先级、额度感知与策略故障切换 | 🟡 | 🟢 | 🟢 | 🟢 | `engine_gateway/groups.rs` 已有组路由内核，缺可视化策略层与额度联动 |
| | 跨 Agent 应用层共享记忆 | 🟢 | 🟡 | 🟡 | 🟡 | Orca 普通会话跟原生文件，仅 Bot 模式跨会话保记忆；Codeg 聚焦个人助理 |
| | 统一 MCP / Skills 扫描与跨 Agent 借出 | 🟢 | 🟢 | 🟢 | 🟢 | `context_inventory.rs` + `plugin_host.rs` 已落地，需向分组级收细 |
| **协作与编排** | 常驻会话跟随与自动审查闭环（Conversation Links） | 🟢 | 🟡 | 🟡 | 🟡 | `links.rs` 面向普通对话的一等公民常驻监督是鲜明特色 |
| | 多模型审议与执行门（Council / 圆桌） | 🟢 | 🟡 | 🟡 | 🟢 | 已有独立 worktree + `verify.rs` 命令门，待补收敛护栏 |
| | 独立员工 / 个人助理 | 🟢 | 🟢 | 🟡 | 🟢 | `chief/` + `StaffRoster` + Telegram 桥 |
| | 持久化复杂工作流 / 崩溃恢复事务回执 | 🟡 | 🟢 | 🟢 | 🟢 | 已有 `acp_journal.rs` 与账本，副作用回执与子代理可观测性待补强 |
| **工程与形态** | Git Worktree 隔离 / 浏览器 CDP / Computer Use | 🟢 | 🟢 | 🟢/🟡 | 🟢 | 均已内置；完整 Git/PR 平台流与重 IDE 编辑器本仓刻意不做 |
| | 超小体积便携单机包 / 后台会话休眠压工作集 | 🟢 | ⚪ | ⚪ | ⚪ | 多项架构约束共同结果（无 Chromium 捆绑、无异步重运行时、WebView2 挂起） |
| | macOS / Linux / 原生移动端 / 独立远程服务端 | ⚪/🟡 | 🟢 | 🟢 | 🟢 | Windows 优先；远程走纯出站 Telegram，不开放公网入站端口 |

### 1.3 审计指出的七大短板 —— 现仓源码实证与勘误

为了防止后续排期时「重复造已有轮子」或「漏掉真正的病根」，下面把外部审计列出的 7 项不足逐条与 `a853ada` 真实源码及既有方案对账：

| # | 审计指出的短板 | 现仓源码核实（实锤 vs 勘误） | 对接的既有方案 / 后续动作 |
|---|---|---|---|
| **1** | **共享记忆仍处初级阶段（P0）** | **`a853ada` 快照实锤，当前工作树已先行修复其中两项**：<br>✅ **工作树已修**：`memory.rs` 已加进程内 `MEMORY_LOCK` + `storage::write_private_atomic` 串行原子写；`transcript_digest` 已剔除 `thought` 思考块，且前端新增 `MemoryReview.tsx` 实现「本地预览可编辑摘录 → 用户确认后才外发蒸馏 → 草稿二次确认落库」。<br>⏳ **仍待解决**：<br>① `memory.rs:231` 仍按 `6000` UTF-8 字节截断（中文吃亏），且遇单条超长直接 `break`，丢弃后续全部短记忆；<br>② `memory.rs:414` `scan_claude_auto` 仍把 `~/.claude/projects/*/memory/` 下所有项目的记忆默认勾选进全局池，跨项目串味；<br>③ `acp.rs:3037` `memory_card_sent.swap(true)` 仍在图片附件加载（失败可提前 `return Err`）和 `process.prompt.submit(...)` 落线前执行，首轮失败重试会丢记忆；<br>④ 蒸馏后端仍固定调 DeepSeek API，尚未切换为走本机 `engine_gateway` 自选模型。 | **本文 §2–§5 主攻项**：在工作树既有 `MEMORY_LOCK` + `MemoryReview` 基础上，先修剩余 4 个即时小点，再与项目分组（Spaces）合流升级为 **Memory 2.0**。 |
| **2** | **持久化任务调度与副作用恢复弱于 T3 Code（P0）** | **部分实锤，路径已定**：<br>① `links.rs:50-78` 中 `pending` / `outbox` 已落盘，但 `awaiting` 为 `#[serde(skip)]`；且按 `links.rs:7-10` 红线，重启后冷会话不自动唤醒计费；<br>② 更痛的实际缺口是前端 `performSend` 与后端 `chief/runner.rs` 双发送管线并存，以及 `chief/tee.rs` 有界队列回放导致的子代理步数不可见。 | **不另起炉灶抄 T3 SQLite EventStore**；严格按 [`plan-t3code-adoption.md`](./plan-t3code-adoption.md) **Phase 0（子代理五段链路可观测性）→ Phase 2（单一回合服务收口）** 推进，并在 `links.rs` / `delegation.rs` 补 `dispatch_id` 投递回执。 |
| **3** | **模型网关缺多供应商策略路由与回退（P0–P1）** | **需勘误（底层已有，缺上层）**：<br>`engine_gateway/groups.rs` + `chat.rs` **已实现** `group/<id>` 路由组（`order`/`weight`/`rotate`、嵌套组、`#account` 账号钉死、冷却休息表）及**仅在响应头阶段切换**的防重放纪律。<br>真缺口是：① `ModelSettingsDialog` 缺直观的「日常编程：1. DeepSeek → 2. GLM → 3. Ollama」可视化策略卡；② `groups.rs:14-17` 注释指出的 `cheap`/`usage` 尚未接入现成的 `usage_store.rs` / `quotas.rs`；③ 会话中途跨协议切模型时的工具态/思考签名安全降级与用户确认。 | 在 `engine_gateway` 既有 `Group` 结构上补 **策略路由 UI + 单任务费用预算护栏 + 跨模型中途接力确认**，不重写网关内核。注意提示协议转换有兼容边界，不宣传「100% 无损」。 |
| **4** | **Agent 安装跟随 `latest` 易踩上游破坏性更新（P1）** | **实锤**：`agent_registry.rs:5` 明写 npm 分发默认跟 `latest`，不锁已验证版本；首次上手界面也未直观列出「5.7 MB 壳之外还需装哪些 CLI / 占多少空间」。 | 对接 [`plan-codeg-borrow.md`](./plan-codeg-borrow.md) **P2.4**：维护「已测试推荐版本 + 升级到未审计 latest 选项」、一句话启动失败诊断 verdict，以及首启组件体积/依赖透明清单。 |
| **5** | **多 Agent 自动协作缺可验证的收敛机制（P1）** | **需区分模块**：<br>`council/` **已有**每步独立 `git worktree`、同文件冲突显式 `Failed`（`executor.rs`）及 `verify.rs` 命令门；圆桌剩余断点已在 [`plan-council-convergence-guardrails.md`](./plan-council-convergence-guardrails.md) 立项。<br>真正缺硬收敛护栏的是 **`links.rs`（会话互看）** 与 **`delegation.rs`（AI 派活）**。 | ① 落地圆桌 `Rebuttal` + Jaccard 早停 + `rg` 符号存在性核验；<br>② 落地 [`plan-delegation-cost-guard.md`](./plan-delegation-cost-guard.md) 步数/费用硬预算；<br>③ 给 `links.rs`「做到达标」模式增加可选的**确定性验收命令（测试/编译/截图门）**，不靠模型口头互夸结案；子代理权限只许继承或收窄。 |
| **6** | **核心单文件体积威胁迭代速度（P1）** | **实锤**（且最新行数比审计快照更大或正在迁移）：`App.tsx` ~1.4 万行、`acp.rs` / `model_bridge.rs` / `engine.rs` 均在数千行级。 | 已有专项 [`plan-agent-friendly-modules.md`](./plan-agent-friendly-modules.md) 正在执行（已拆出 `acpInbox.ts`、`turnBook.ts`、`usePromptCards.ts`、`SessionTabs.tsx`、`TranscriptView.tsx`、`AGENTS.md` 分页）。遵守**「禁止纯粹为了拆文件而大重构；每次升级某模块时顺手按关注点迁出独立模块 + `forget(sessionId)` + `verify-*.mts`」**。 |
| **7** | **远程与多端生态落后（P2）** | **属实，但属有意战略取舍**：Orca / T3 / Codeg 均走向 Daemon / Relay / 移动端。 | 维持现有产品边界：**近期不做 Android/iOS、不把本地模型网关暴露到公网**。远程轻交互继续打磨 Telegram 桥（通知、审批、员工派单）；可选局域网/Tailscale 认证的只读+审批轻量 Web 面板留作远期（Phase 3+）按需评估。 |

---

## 2. 为什么将「Memory 2.0」与「项目分组（Spaces）」合流？

### 2.1 从真实高频场景拆解出的四层诉求

以重度游戏/软件工程（如一个长期迭代的 Unity 项目）为例，日常痛点其实由四种不同诉求交织而成：

| 诉求 | 解决的具体问题 | 频次与价值 | 形态本质 |
|---|---|---|---|
| **1. 会话分类** | 一个 Unity 项目跑出几百条对话后，左栏无法按业务归档回溯 | 极高 | 文件夹 / 组织结构 |
| **2. 环境预设** | 每次开 UI 需求都要重新选模型、勾 Unity/Browser MCP、挂 UI Skill、指明参考文档 | 高 | 上下文与工具装配模板 |
| **3. 专业记忆沉淀** | UI 踩过的分辨率/组件表坑、美术确认过的画风规范，不该混进服务端网络代码会话，更不该漏到别的项目 | 极高 | **带作用域的长期记忆** |
| **4. 自动化生产管线** | 扔进一张新角色原画，固定跑完「生成三视图 → 360° 动作帧 → 序列帧检查」 | 特定场景极高 | 可重复执行的确定性/半自动工作流 |

关键区分：**「UI 部门」（场景 A）和「角色三视图生成管线」（场景 B）不是同一种东西。**
- **场景 A（Space / 工作空间）** 是长期存在的**专业工位**：今天改背包、明天改 HUD、后天改主菜单，任务每次不同，但共享同一套设计规范、关注目录（`Assets/UI/`）、Skills、MCP、审查员和不断积累的 UI 踩坑记忆。
- **场景 B（Workflow / 可复用流程）** 是工位里贴在墙上的**标准作业配方（SOP）**：输入新素材，按固定步骤产出固定格式结果。

**结论**：先建设好「工作空间（Space）」，让用户能在里面自由开对话，同时允许把常用配方挂在空间里一键触发——比强迫用户把所有事情都预先编排成死板的流水线自然得多。

### 2.2 同类产品对标与取舍

| 对标对象 | 核心机制 | 值得借鉴之处 | 明确不照搬之处 |
|---|---|---|---|
| **Open WebUI Folders** | 文件夹绑定默认模型、系统提示词、知识库、独立记忆（含 `Folder Only`）、工作目录，并通过 Open Terminal 接 CLI Agent | 「文件夹即环境与记忆边界」的直觉心智 | 子文件夹不继承父级配置的割裂感；**不做多级嵌套文件夹** |
| **Orca Bots** | 以长期 AI 员工为中心，跨多个独立会话共享 Bot 的身份、持久记忆、Skills 和独立 Worktree，切底层 Agent 不丢记忆 | 多个独立上下文窗口共享同一份专业记忆库、底层 Harness 可换 | 把「业务领域归档」全部绑死在拟人 Bot 上（普通开发会话也需要分组） |
| **Codeg Personal Assistants** | `SOUL.md` / `AGENTS.md` / `MEMORY.md` / `memory/` + 从经验提炼 `Process Skills`，并用 Git 记录记忆变更与回退 | **工作空间越用越懂项目**：对话踩坑确认后沉淀回空间知识库，且可查看历史与回退 | 仅限个人助理单入口，未下沉到项目的各个专业分组 |
| **Claude Code Subagents** | 用带 Frontmatter 的 Markdown 文件声明模型、工具、MCP、Skills、权限、最大轮数、Worktree 与用户/项目级记忆 | **以普通 Markdown + 结构化头作为底层载体**，绝不发明新的私有流程语言 | 仅限 Claude 自家生态；Marionette 要做跨 Agent 解析与适配注入 |
| **T3 Code Workflows** | TypeScript 定义多步任务、跨 Agent 调用、结构化输出、等待确认、步骤级落盘恢复 | 远期若做多步自动化管线，借鉴其「步骤回执 + 重启恢复」语义 | 现阶段不引入 TS 工作流脚本运行时 |
| **ComfyUI** | 节点图固化美术资产生产管线，换输入图即可复跑 | 让 Agent 学会**调用外部现成 ComfyUI API / 工作流 JSON** 做输入准备与结果验收 | **绝不自己在 Marionette 里开发可视化节点编辑器** |

### 2.3 与 Marionette 既有概念的职责边界（防概念打架）

仓库里已经有项目、员工（`chief/`）、技能、MCP、会话互看（`links.rs`）。引入 **Space（中文界面直接叫「分组」，降低理解门槛；代码与配置叫 `space`）** 后，七个概念各司其职、正交组合：

| 概念 | 回答的问题 | 生命周期与归属 | 与 Space（分组）的协作关系 |
|---|---|---|---|
| **Project（项目）** | 在哪个代码仓 / 目录工作？ | 绑定磁盘根目录 `root_path`（受项目库装载管理） | 一个项目下可包含 0 到多个单层分组；不建分组完全不影响现有用法 |
| **Space（分组 / 工作空间）** | 正在做哪一类专业工作？（如 UI 设计、角色美术） | 归属于某个 Project | 承载该领域的默认 Agent/模型、关注子路径、Skills/MCP 覆写、参考文档与**分组专属记忆** |
| **Staff（员工）** | 谁在后台长期值班、接单汇报？（如 `Mari`） | 全局常驻（`chief/` + Telegram 可达） | 员工可跨项目工作；员工往某项目派 `chief-worker` 时可指定 `spaceId`，让 worker 直接继承该分组的环境与记忆 |
| **Workflow（流程配方）** | 常见重复任务按什么步骤跑？ | 存放在分组或项目下的 `.md` 配方 | 在分组内点击 `▶` 一键按配方开新会话（二期支持从成功对话反向提取） |
| **Skill（技能）** | 需要掌握什么专业参考知识？ | 全局或项目扫描（`context_inventory.rs`） | 分组可勾选默认启用/借出哪些 Skills（默认继承项目设置） |
| **MCP（工具）** | 需要调用哪些外部能力？（Unity、Browser 等） | 全局插件层或项目配置 | 分组可按需开启特定 MCP（如仅 UI 分组默认开 Browser + Unity MCP，避免无关会话多拉子进程） |
| **Session（对话）** | 这一次具体要改什么需求？ | 归属于 `project_id` + 可选 `space_id` | 自动获得 `全局 + 项目 + 所属分组` 的装配环境；对话内仍可随时临时切模型/Agent |

---

## 3. 架构红线与四个必避的设计坑

落进 Marionette 现有代码前，以下四条作为硬约束写死，后续任何子代理施工不得违背：

### 红线 1：Agent 进程 `cwd` 必须留在项目根，分组子目录走 `focusPaths`
- **坑**：在 Unity 或 Monorepo 项目里，如果把 UI 分组配置的 `Assets/UI/` 直接当成 ACP 进程的 `cwd` 启动 Claude Code / Codex / OpenCode，会导致 Git 根目录识别失效、项目根 `CLAUDE.md` / `AGENTS.md` 漏读、Unity `.sln` / `Library` 相对路径工具全部报错。
- **规矩**：`Session.cwd` 永远继承 `Project.root_path`（或该项目的独立 Git Worktree 根）。分组里填的 `Assets/UI/`、`UI_README.md` 定义为 **`focus_paths`（重点关注路径）** 与 **`reference_files`（必读参考文档）**，由壳在首轮上下文帧中明确告知 Agent。

### 红线 2：左栏严格限制为「项目 → 单层分组 → 会话」，标签栏不叠第二层组
- **坑**：`ProjectShelf.tsx` 已经有「项目库装载 / 临时出现」（`plan-project-library.md`）以及会话下方的「主从子代理 / 互看折叠树」（`ShelfFamily` / `FamilyFold`）。若允许分组多级嵌套，窄侧栏会出现 4 层以上缩进，违背 [`docs/guides/ui-language.md`](../guides/ui-language.md) 的克制规范。
- **规矩**：
  1. 分组只在项目下做**单层扁平列表**，严禁子分组套娃；未归组会话继续直接列在项目下。
  2. 顶部标签栏（`SessionTabs.tsx`）继续按 `plan-project-library.md` **仅按项目分组**，不在标签栏里再套一层分组凹槽。
  3. 延续「在跑的不能藏」规则：折叠起来的分组内若有会话处于 `运行中 / 等你确认 / 出错`，分组行头必须透出状态点。

### 红线 3：纯文本（Markdown / TOML）做真相源，SQLite FTS5 只做派生检索索引
- **现状核实**：`src-tauri/Cargo.toml` 已内置 `rusqlite = { version = "0.32", features = ["bundled"] }`（自带 FTS5）与 `toml = "0.8"`，**零新增依赖、零体积膨胀**。
- **规矩**：
  1. 记忆条目与分组说明的正文一律存为人类可读、可 Diff、可备份回退的纯文本文件（Markdown + JSON/TOML 元数据），绝不把用户记忆锁进黑盒二进制 `.db` 当唯一真相源。
  2. 当全局 + 项目 + 分组记忆条目增多、需要按当前 Prompt 动态检索相关性时，用 `rusqlite` FTS5 建**可随时删掉重建的本地派生索引**（按 `(mtime, size)` 增量同步），第一阶段绝不引入向量数据库或本地 Embedding 模型。

### 红线 4：随仓分享模板（`.marionette/spaces/`）与本地私有层（`~/.marionette/`）严格隔离
- **安全边界**（对齐 `plan-t3code-adoption.md` §1.3 与 `context_inventory.rs`）：
  1. **项目仓内（可选导出/共享）** `<project>/.marionette/spaces/<slug>/`：**只允许存放纯声明式文本**——`space.toml`（名称、关注相对路径、推荐 Skill 名称、推荐工作流引用）、`INSTRUCTIONS.md`、`workflows/*.md`、`references/*`。**严禁**包含可执行 shell 命令、自定义 MCP 启动命令行、API Key、账号 ID 或本机绝对路径；打开含新随仓分组的项目时，不自动执行任何脚本。
  2. **本机用户目录** `~/.marionette/`：存放分组的会话归属、本地账号/模型路由绑定、MCP 实际启用授权、Worktree 偏好以及**尚未公开脱敏的分组记忆库**。导出分享时必须经过显式预览清单，默认剥离本地记忆与账号绑定。

---

## 4. 技术设计蓝图：Memory 2.0 + Spaces

### 4.1 记忆作用域与三层继承模型（Memory 2.0）

将现有单一全局 `~/.marionette/memory/memory.json` 演进为四类清晰作用域：

1. **Global（全局记忆）**：跨所有项目通用的个人偏好、语言习惯、代码风格（含用户确认勾选的全局 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 等）。
2. **Project（项目公共记忆）**：归属特定 `project_id` 的架构约定、构建命令、全局雷区。
   - **根治 `claude-auto` 串味**：`memory.rs::scan_claude_auto` 扫出的 `~/.claude/projects/<repo-slug>/memory/` 自动按路径匹配关联到对应 `project_id`，只在该项目下候选生效，不再注入其他项目。
3. **Space（分组专业记忆）**：归属 `(project_id, space_id)` 的领域专属经验（如「UI 部门：角色属性面板必须兼容 16:9 与 21:9；某组件严禁直改，须走配置表」）。支持像 Open WebUI `Folder Only` 一样的可选开关「仅用本分组与全局记忆（跳过项目杂项记忆）」。
4. **Staff（员工私有工作记忆）**：保持现有 `chief/` 员工记忆职责不变，不与项目分组混存。

#### 动态组装与 Token 预算算法（替代 `6000` 字节硬 `break`）
- **容量口径**：从裸 UTF-8 字节改为**估算 Token 预算**（CJK 字符按 ~0.6–1 token/字保守折算，ASCII 按 ~4 chars/token，默认上限如 `2,000 tokens`，可按分组调整），避免中文记忆被成倍压缩。
- **装填策略（优先级 + 相关性，不因单条超长卡死后续）**：
  1. 收集当前会话生效作用域的启用条目：`Space 置顶条目` → `Space 相关条目` → `Project 条目` → `Global 条目`。
  2. 若总估算 Token ≤ 预算：全量按分组结构装入 `<marionette-context>` / `<marionette-memory>`。
  3. 若超出预算：用当前首条 Prompt 的关键词（FTS5 BM25 + 最近更新时间衰减）对非置顶条目排序；遍历装填时**单条超剩余预算则跳过该条继续尝试后续短条目（`continue` 而非 `break`）**，并在日志/右栏上下文透明度指示器里如实展示「已注入 M/N 条记忆（跳过 K 条超长/低相关条目）」。
- **注入时机可靠性修复（`acp.rs`）**：
  - 将 `process.memory_card_sent` 拆为「组装候选块 → `send_prompt` RPC 成功落线后再 `store(true)`」；若附件读取或桥接预检报错返回 `Err`，不消耗首次注入标记。
  - 会话运行期间若该分组新增了高优记忆，支持在下一轮发送时增量附带一张极短的 `<marionette-memory-delta>`（可选，默认仅首轮注入以保护 Prompt Cache 命中率）。
- **蒸馏与经验回流升级（在工作树 `MemoryReview.tsx` 基础上延伸）**：
  - 当前工作树已具备 `transcript_digest` 剔除 `thought` + `MemoryReview.tsx` 外发前本地可编辑预览门禁；
  - 下一步把蒸馏后端从固定 DeepSeek API 切换为本机 `engine_gateway` / `cheap_text` 已配置的任意轻量模型（支持本地 Ollama 零外发蒸馏）；
  - 确认落库时增加**目标作用域选择器**（默认落入当前会话所属的 `Space` 或 `Project`），并保留单条记忆上一版文本以便一键撤销（借鉴 Codeg）。

### 4.2 Space（分组）的数据结构与最小侵入接线

全部采用增量可选字段，旧存档零迁移成本：

1. **`Session` 扩展（`src-tauri/src/models.rs`）**：
   ```rust
   /// Optional space (department / sub-workspace) inside `project_id`.
   #[serde(default, skip_serializing_if = "Option::is_none")]
   pub space_id: Option<String>,
   ```
   - `None` = 普通项目直属会话，行为与 `v1.1.7` 完全一致。
2. **`Space` 配置模型（`src-tauri/src/spaces.rs` 新模块，遵守「一个关注点一个模块」）**：
   - 基础身份：`id`、`project_id`、`name`（如 `UI 设计`）、`slug`（`ui-design`）、`order`、`collapsed`（仅前端 UI 状态）。
   - 环境预设（**全部 `Option`，缺省即继承项目/全局**）：
     - `default_agent_id: Option<String>` / `default_model: Option<String>` / `default_effort: Option<...>`
     - `focus_paths: Vec<String>`（相对项目根的子路径，如 `["Assets/UI/"]`）
     - `reference_files: Vec<String>`（如 `["Assets/UI/UI_README.md", "docs/DESIGN.md"]`）
     - `instructions: String`（分组常备规范说明，对应 `INSTRUCTIONS.md`）
     - `skill_overrides: BTreeMap<String, bool>` / `mcp_overrides: BTreeMap<String, bool>`（叠在项目 `.marionette/context.json` `ContextSelection` 之上）
     - `worktree_policy: Option<String>`（`inherit` | `always_worktree` —— 修改正式代码前自动走副本隔离）
     - `reviewer_preset: Option<SpaceReviewerPreset>`（可选：新建会话时自动按 `links.rs` 预绑一个审查会话模板或验收提醒）
3. **左栏与交互（`ProjectShelf.tsx` + `src/lib/projectSpaces.ts` 纯函数模块）**：
   - 左栏项目展开后：先渲染该项目的分组行（`⌄ UI 设计   ＋ ⋯`），展开见组内会话；分组下方照常渲染未归组直属会话。
   - **黄金反向入口 ——「从此会话保存为分组」**：
     用户在一次普通会话里花两小时调通了 UI 开发路径、选对了模型、开了 Browser + Unity MCP、教会了 Agent 读哪些文件后，右键该会话 → **「从此会话创建分组…」**：
     1. 自动带出该会话实际使用的 `agent_id`、`preferred_model`、已激活的 MCP/Skills；
     2. 可调用一次轻量模型从对话记录提取：**关注目录、参考文档、有效步骤与踩坑经验草稿**；
     3. 用户在确认弹窗里删掉临时信息、命名「UI 设计」并保存——「先干成一件事，再一键把成功经验固化成工位」，零预先配置门槛。

---

## 5. 分阶段推进路线图（Roadmap & Batches）

结合竞品审计优先级评分（共享记忆 2.0 `10/10`、任务持久化与恢复 `10/10`、模型网关路由 `9/10`、多 Agent 自动审查收敛 `9/10`、Agent 版本管理 `8/10`、模块化 `8/10`）与开发投入产出比，按 **四批（Batch 0 – Batch 3）** 推进：

### Batch 0：地基排雷与既有 P0 收口（小步快跑，无新界面负担）
- [ ] **M0-1 记忆模块剩余即时缺陷收口**（工作树已完成 `MEMORY_LOCK` 原子写锁、`thought` 剔除与 `MemoryReview.tsx` 外发前审阅门）：
  - `compose_card_from` 单条超长由 `break` 改为跳过继续装填（`continue`），并改按中文友好的 Token 估算预算折算；
  - `acp.rs` 将 `memory_card_sent` 移至 `process.prompt.submit(...)` 成功落线后再置 `true`（附件读取或预检 `Err` 时不消耗首轮注入机会）；
  - `memory_distill` 改走本机 `engine_gateway` 可选轻量模型（含本地模型离线蒸馏选项），不再硬绑 DeepSeek。
- [ ] **M0-2 子代理可观测性与派活预算护栏**（对接既有计划）：
  - 执行 [`plan-t3code-adoption.md`](./plan-t3code-adoption.md) Phase 0（打通 worker 五段计数与工具步骤渲染）；
  - 执行 [`plan-delegation-cost-guard.md`](./plan-delegation-cost-guard.md)（Rust 单点步数预算提醒与硬停）。

### Batch 1：Memory 2.0 + 项目分组（Spaces）MVP 四件套（核心差异化战役）
第一版严格只做最具日常价值的四件事，不碰重型流程引擎：
- [ ] **S1-1 项目下自定义单层分组**：`Session.space_id`、`spaces.rs` 存取、左栏 `ProjectShelf` 单层折叠渲染、会话拖入/移出分组、运行中/等你状态点透出。
- [ ] **S1-2 分组配置继承与自动装配**：分组可选绑定 `INSTRUCTIONS.md`、`focus_paths`、`reference_files`、默认 Agent/模型，以及叠在 `context_inventory.rs` 上的 Skills / MCP 覆写。
- [ ] **S1-3 分组与项目级独立记忆（Memory 2.0 核心）**：
  - 落地 `Global / Project / Space` 三层记忆存储与 Token 预算装填；
  - `scan_claude_auto` 按项目路径归位到 `Project` 作用域，彻底消除跨项目串味；
  - 会话蒸馏默认落入当前所属分组，支持单条记忆编辑与上一版回退。
- [ ] **S1-4「从现有会话创建分组」一键提取**：右键成功会话 → 自动抓取模型/工具配置 + AI 辅助提炼路径与经验草稿 → 用户审阅确认落成新分组。

> **Batch 1 真机试金石验收（Dogfooding 2 周）**：
> 直接在自己的真实 Unity 项目下建 `UI 设计`、`角色美术`、`动作制作`、`剧情对话` 四个分组日常使用两周，观测四项指标：
> 1. 每次新建会话还需手工补充多少背景说明；
> 2. 重复勾选工具/切模型的次数是否趋近于零；
> 3. Agent 找错目录或跨模块误改代码的次数是否明显下降；
> 4. 日常开新对话时是否自然习惯直接点分组右侧的 `＋`。
> 验证有效后，再开 Batch 2 的流程配方提取。

### Batch 2：放大护城河 —— 流程配方、策略网关与确定性审查闭环
- [ ] **S2-1 可复用流程配方（Workflow Recipes）与模板导入导出**：
  - 支持从历史对话提取 `.md` 流程配方挂在分组下（带 `▶` 快捷启动入口，支持拖入参考图等输入槽位）；
  - 支持导出/导入脱敏后的 `.marionette/spaces/<slug>/` 模板包（自动剥离本地密钥、私有路径与未勾选记忆）。
- [ ] **S2-2 模型网关可视化策略路由（升级 `engine_gateway` 体验）**：
  - 在 `ModelSettingsDialog` 暴露场景化路由卡（如「日常编程：首选 DeepSeek API → 备用 GLM Coding Plan → 离线 Ollama」）；
  - 将 `usage_store.rs` / `quotas.rs` 接入组路由决策，支持单任务费用上限提示；
  - 会话已产生带副作用工具调用后若需跨模型故障切换，弹出用户确认防重复执行；
  - 建立三协议（Chat / Responses / Messages）跨 Harness 工具调用与流式转换的离线回归 Fixture 矩阵。
- [ ] **S2-3 可验证的多 Agent 审查与持久化投递回执**：
  - 落地 [`plan-council-convergence-guardrails.md`](./plan-council-convergence-guardrails.md)（Rebuttal、Jaccard 早停、`rg` 符号核验）；
  - 给 `links.rs`（会话互看）与分组预设审查员加上 **轮数/费用/时间三重预算** 与 **可选确定性验收钩子**（测试命令退出码、编译检查、UI 截图对比），由外部证据而非模型互夸决定是否达标；
  - 为 `links.rs` / `delegation.rs` / `chief/` 补齐统一的 `dispatch_id` 投递回执，确保崩溃重启不丢结果、不重复改文件。
- [ ] **S2-4 Agent 适配器版本纪律与首启空间透明化**：
  - `agent_registry.rs` 引入「已测试兼容版本参考 + 更新前探测 + 一键回滚适配器」；
  - 安装管理界面直观展示各 Agent CLI 依赖关系与预计磁盘占用，回应「5.7 MB 之外还要下什么」的用户疑问。

### Batch 3：公开基准量化与生态扩展（按需推进）
- [ ] **S3-1 公开、可复现的轻量化基准测试套件（Benchmark Suite）**：
  同一台 Windows 机器、同一 Agent CLI 版本、同一模型与标准任务下，自动化采集 Marionette vs Orca / T3 Code / Codeg 的十项指标（尤其严格区分 **Working Set** 与 **Private Commit**，不把单纯的 `EmptyWorkingSet` 裁剪冒充内存释放）：
  1. 客户端安装包体积；2. 首次可用总磁盘占用（含必要 Agent）；3. 冷启动至可输入耗时；4. 空闲进程树内存（WS / Private Commit）；5. 单 Agent 运行时内存；6. 五 Agent 并行峰值内存；7. 后台最小化空闲 CPU（零无效轮询验证）；8. 强杀重启恢复成功率；9. 跨协议工具调用正确率；10. 完成同一任务的端到端 Token 消耗（含记忆注入开销）。
- [ ] **S3-2 外部专业生产引擎桥接（如 ComfyUI 配方技能）**：提供标准 MCP / Skill 示例，让美术分组里的 Agent 直接驱动本机 ComfyUI 工作流生成三视图/序列帧并自动归档进 Unity 目录。
- [ ] **S3-3 极简首启引导与跨机配置包迁移**：一键备份/恢复配置、分组模板与共享记忆库。

---

## 6. 明确不做清单（战略定力边界）

1. **不做内置重型 IDE / 代码编辑器 / 三栏 Merge 视图**：不跟 Orca 卷编辑器，文件微调与阅读保持轻量文档标签页即可。
2. **不做自研可视化工作流节点编辑器**：美术/多步管线靠 Markdown 配方或调用 ComfyUI，不造节点画布。
3. **不引入重型向量数据库或内置本地大模型推理引擎**：记忆检索用现成 `rusqlite` FTS5；本地模型推理交给用户的 Ollama / LM Studio，Marionette 只做网关接入。
4. **不把本地模型网关直接暴露公网，近期不做原生 Android / iOS 客户端**：远程触达继续依托纯出站 Telegram 桥。
5. **不做未脱敏的自动云端同步，也不自动执行仓库内 `.marionette/` 下的任何脚本或二进制命令**。
6. **不做为拆文件而拆文件的停工大重构**：遵守 `plan-agent-friendly-modules.md`，模块随业务升级按关注点逐块迁出，`App.tsx` 只留接线。

---

## 7. 实施时的工程纪律与验证清单

后续从本文档拆出具体 PR 施工前，必须对照以下文档与门禁：

- **必读规范**：
  - 动左栏分组 / 弹窗 / 配置芯片前：先读 [`docs/guides/ui-language.md`](../guides/ui-language.md) 与 [`docs/design-language/README.md`](../design-language/README.md)（`--radius` 3px、1px 边、无多余阴影、身份色只归 Agent 不给项目或分组涂五颜六色）。
  - 动任何用户可见字符串前：先读 [`docs/guides/i18n-guide.md`](../guides/i18n-guide.md)（`src/locales/parts/*.{zh,en}.ts` 对齐 + Rust `ts!` 宏；**注入给模型的 `<marionette-memory>` 抬头与蒸馏提示词保持中文不翻**）。
  - 动 ACP / 投递 / 互看 / 插件层前：按根目录 `AGENTS.md`「改什么之前读什么」先读对应的 `docs/agents/*.md`。
- **必过门禁**：
  - Rust：`cargo test --bin marionette`（所有测试走临时目录 override + `SANDBOX_LOCK`，严禁碰真实 `~/.marionette`）及 `check.bat check --no-default-features` 双 SKU 编译通过；新子进程必走 `process_util::hide_console`。
  - 前端与纯函数契约：`npx tsc --noEmit`、`npm run build`、`npx tsx scripts/inventory-zh.mts --check`、`node scripts/verify-no-console-windows.mjs`。
  - 新增专项回归脚本（随 Batch 1 落地）：
    - `cargo test --bin marionette memory`（覆盖三层作用域隔离、预算跳过不误断、`claude-auto` 项目归属、崩溃临时文件恢复）；
    - `cargo test --bin marionette spaces`（覆盖配置继承、随仓模板安全过滤、导入导出脱敏）；
    - `npx tsx scripts/verify-project-spaces.mts`（覆盖左栏单层分组排序、折叠状态、运行中/等你状态点透出、与 `ProjectLibrary` 临时项目的组合交互）。
