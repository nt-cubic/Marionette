# 问答卡、桌面通知、增强提示词

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src/app/usePromptCards.ts、acp.rs 的 elicitation、src/lib/desktopNotify.ts、desktop_notify.rs、cheap_text/enhance.rs。

本页各节：

- 问答卡能力（2026-11-22，per-agent 通道）
- 桌面通知（任务栏红/黄条，2026-11-20 修）
- 「增强提示词」（2026-12-14，输入框闪光按钮）

## 问答卡能力（2026-11-22，per-agent 通道）

问答卡只有两个来源：Grok `x.ai/ask_user_question` + ACP `elicitation/create`（form）。
卡片形态**从 schema 推导**，勿按 agent 名字写死；完整矩阵与真机探针见
`docs/research/research-ask-card-channels.md`。改这块先记五条：

- **「其他」/「补充」是两件事**：其他 = 自由文本**替代**答案（Grok 任意串、Codex
  `_meta.codex.isOther`、`{id}_custom`/`_other`/`__other` 伴生）；补充 = **独立附注**
  （Codex `{id}_note`、Claude 单选 `_custom` 有 pick 时进 `annotations[q].notes`）。
  OpenCode / ZCode / DSH 只有一个自由文本槽，不显示补充。
- **Codex 的 `_note` 必须当伴生字段**（`_meta.codex.role="user_note"`，撞名会生成
  `_note1/_note2`，归属按 `questionId`）。漏了它，`_note` 会变成第二个必答题。
- **哨兵不渲染**：Codex `None of the above`、ZCode `__skip__` 在 `parse_form_questions`
  里就丢掉（只选 Codex 哨兵不写字 = 空答案）。
- **「其他」只写伴生字段**，不写主字段：同时写会让 Claude 重复答案、多选读成 `"x, x"`。
  纯文本题写主字段；Codex 的「其他」走哨兵 + `_note`。
- **Grok**：`answers` 收 `StringOrVec` → 多选发**数组**；任何字符串都是 `typed`；
  `annotations[q].notes` 是原生补充（`preview` 可省，别发空串）。

回归：`cargo test --bin marionette elicitation`（Codex note 不是第二题、Claude pick+notes、
ZCode 哨兵）+ `npx tsc --noEmit`。Antigravity 的 `ask_question`（私有 `session/request_permission`，
`toolCallId` 为 `interaction_<hex>`）在 `acp.rs::parse_antigravity_ask` 桥成问答卡（2026-12-05，
照 codeg）：只认 agent=antigravity，单选、无「其他」/补充/附件，答案按选项名回填原 optionId，
跳过=cancelled。回归 `cargo test --bin marionette antigravity_ask`。

## 桌面通知（任务栏红/黄条，2026-11-20 修）

`src/lib/desktopNotify.ts`：离开时闪任务栏 + 黄色（Paused，回复/待办）或红色（Error，失败/卡住）
进度条 + 标题徽标，回到窗口清除。三条红线：

- **焦点判定以页面为准**：`isAppWindowFocused()` 先看 `document.hasFocus()`，再退回
  `window.isFocused()`。Windows 下主窗最小化会触发 webview 级 `TrySuspend`，还原后 tao 的
  host 焦点标志会**一直停在 false**（2026-11-20 实测：还原后 `doc:true, tauri:false` 持续数分钟）。
  只看 Tauri 的 `isFocused()` 等于「用户明明坐在窗口里也被当成离开」，每次完成都亮条，
  且之后再没有焦点变化来清它——这就是红/黄条永久残留的根因。
- **清除不能只认 `pending`**：native chrome 用独立 `nativeChrome` 记账；`clearDesktopNotify`
  在 `pending == null` 时也要清（页面重载会丢掉 JS 状态，shell 上的条还在）。另有三道兜底：
  raise 完成后复检焦点、chrome 存在时每 2s 的焦点轮询、`bindDesktopNotifyFocusHandlers`
  挂载时静默复位一次。
- **`requestUserAttention(null)` 仍然禁用**（tao 0.35 聚焦时重入消息泵 panic）；清除只做
  `setTitle` + `setProgressBar(None)`，且在焦点稳定 400ms 后执行。不要为了「更及时」把这个
  延时去掉。诊断日志：dev.log 的 `[notify] attention raised/cleared`。
- **审批与提问共用一次提交**。主窗口、通知和 Telegram 通过 `acp_answers.rs` 取得同一请求。
  验证选项与提交至进程写队列在同一把锁下完成。入队失败保留原请求，不显示成功。已入队不等于对端已执行。
  权限超过 4 项、单选超过 6 项、名称过长或重复时，浮窗引导打开所属对话，不能只列前几项。
  单次授权按结构化的 `allow_once` 突出显示。打开对话和直接回复都按请求编号防重，失败后可重试。
  复测可运行 `node scripts/ui/attention-popup.mjs` 及 Windows 桌面场景 S29。
- **窗口归属**。进程首次启动也会先调用 `stop`，此时保留独立窗口对会话的接管。
  关闭独立窗口时等转录保存后移交，窗口销毁或删除会话时也清除归属。点击「打开对话」时
  再查 `acp_ui_target`，只唤起当前窗口。主窗口收到 `marionette-open-prompt` 时沿用
  设置页的未保存检查。S54 覆盖两个窗口都最小化、合回之后从设置返回并回答多选题。
- **同一时间有多条请求**。三类提示分别排队，问答和计划按会话取第一条。
  明确点击通知后优先显示对应请求。输入或菜单操作中的 Esc 不会提交跳过或放弃。
  权限只接受结构化的一次拒绝，不能根据文案、顺序或永久拒绝项推断。S53 验证跨标签和同时审批。
- **问答草稿与附件**。在同一窗口按活跃请求对象保留内容，切换标签或提交失败后仍可继续。
  草稿不跨重启。回答确认后才发送附件，和回合结束触发的补发共用一个串行队列。
  删除会话后，旧发送结果不得重建或清除新队列。
- **断开与迟到回执**。主窗按当前请求对象锁定提交，旧回执不能放开新请求。进程在等待时退出，
  旧卡片写入 `endReason: process_exit`，重启后不再提供操作。仅折叠宿主标记的流关闭错误，
  保留 Agent 业务错误和断开前已到达的回答。用桌面场景 S38 验证同一个请求编号跨进程复用，
  用 `scripts/ui/workbench.mjs prompt-race` 验证授权、问题和计划的双击及乱序完成。
- **可操作注意浮窗（`attention.html`）是复用的隐藏窗口**：显示/隐藏必须成对调用
  WebView 与窗口两层（`win.as_ref().show()/hide()` + `win.show()/hide()`），不得用裸
  `ShowWindow` 绕过 tao 的 VISIBLE 账本——否则之后 `window.hide()` 是 no-op，答案清空
  待办后会留下永久白窗。它不是 `app_in_foreground`，也不属于 detached 窗口；它的
  关闭/销毁不能走 detached 隐藏或触发退出，回答后要同时清掉待办和任务栏提醒条。
- **提示音有两处播放器，必须是同一套片段**（2026-12-10 用户实测：设置里试听是对的，
  完成回合却还是旧声）：前端 `src/lib/desktopNotify.ts::playNotifySound`（设置试听、前端
  自有事件）用 `staplebops-01/02/05` + `nope-03`；Rust `src-tauri/src/desktop_notify.rs::
  play_sound`（turn/complete、权限、提问——WebView2 挂起时也要响）`include_bytes!` 同一批
  wav。映射：Reply→staplebops-01、Permission/Plan→staplebops-02、Question→staplebops-05、
  Error→nope-03。**老的四件 `complete/error/permission/question.wav` 已删，别把名字加回来**；
  改片段 = 两边一起改 + `cargo test --bin marionette desktop_notify`，否则前端试听和实际
  提醒会是两个声音。**音量**（2026-12-10 加）走 `NotifyPrefs.volume`（0–100，设置页滑杆，
  同步节流 120ms）：前端设 `audio.volume`；Rust 用 `pcm16_scaled` 缩放 PCM 副本再
  `PlaySoundW`（0=不响，100=直接播静态 include_bytes；缩放副本在全局队列里留 3s 满足异步
  播放的寿命要求）。**四个 wav 峰值已归一化到 −1 dBFS**（原 OpenCode 片段比旧提示音低约
  19dB，用户直接「没听到」）；别把原始低电平文件换回来，否则音量 100 也听不见。

## 「增强提示词」（2026-12-14，输入框闪光按钮）

把草稿原地改写成可执行的提示词：只改不发送，改完可一键恢复原文。规则与三道
机械门禁移植自 MIT 的 `tong174/dsh-enhance-prompt`（A/B 报告 + 确定性校验），
**WorkBuddy 原文不进产品**——那套提示词把五个词的请求吹成 12.3 倍长、克制分只有
3.10/5、还会自己发明需求，而且原文不是我们的。`verify-prompt-enhance` 钉着这一条。

- **走后端哪条路**：`cheap_text/enhance.rs`，复用辅助文本的来源解析
  （`providers.json` + 加密凭据，**不新增密钥库**）、`call_model` 与用量台账
  （kind=`enhance`，不进 agent 额度）。不经过 agent 进程、不经过引擎网关、不写转录。
  上限 8000 字 / 4000 token / 单次 45s，额外两趟（收敛、保真修复）共 90s 预算，
  温度 0.3（确定性重述）。
- **三道门禁**（失败是返回值不是异常；草稿原样保留）：
  1. **事实锚点**：调用前从草稿抽出 12 类具体 token（行内代码、URL、`@引用`、路径、
     文件名、版本、带单位数字、百分数、dotted/camel/snake/CONST 标识符、引号串），
     调用后三档校验（原文 → 归一空白 → 去空白，**大小写敏感**）。丢了解一次修复
     提示，仍丢就确定性回填「保留原始细节」块。
     **百分数单独一条正则**：参考实现末尾的 `\b` 在 `%` 后遇空格永不匹配，等于漏掉
     所有「50% 」。拒绝候选要回退到 start+一个字符，否则 `` ```…``` and `npm i` ``
     会把闭围栏和 `npm i` 的开引号配成假锚点。
  2. **长度**：`standard` 上限 2.5 倍，但**保底 600 字符**（纯比率在两头都错）。
     超了跑一趟收敛，仍超就留短的并记 `note:"length"`——用户有撤销。
  3. **语言**：纯中文/纯英文不许翻；真混排允许落任一侧（`detect_language` 按 CJK
     字符数 vs 拉丁词数，严格两倍压制才算纯）。
- **提示词纪律**：13 条 `DISCIPLINE` 全模式优先。最值钱的是第 8 条——「隐含执行
  细节」可以补（存哪些字段、失败怎么重试、重跑覆盖还是追加），但每一处必须就地标
  `（假定：…）`；会改变用户拿到什么的东西（换栈/扩范围/换受众）只能不写或留
  `(TBD: …)`。草稿包在 `<<<DRAFT_TO_REWRITE>>>` 里并中和标记本身（注入防御）；
  输出只剥一层代码围栏和**一对**对称引号（两端各剥一个会吃掉 `"only left` 的引号）。
- **设置**：`cheap-text.json` 的 `promptEnhance` 子对象（`enabled` / `source` / `model`，
  空 source = 跟随辅助文本模型；**source 为空时 model 必须清掉**）。设置页在
  「辅助文本模型」里多一块，含启用、改写用模型、就绪行和「草稿会发到这个来源」的
  隐私小字。保存后发 `marionette-cheap-text-changed`，开着的输入框即时刷新按钮状态。
- **输入框**：按钮只在功能开启且有草稿时出现（staff 模式不出现）。未配置 → 灰但
  可点，点开设置；**有 @ 子代理 pill 或以 `/` 开头的命令 → 拒绝**（整段替换会吞掉
  pill 标记/命令语义）。完成态按钮变回退箭头；**撤销只在草稿仍等于改写结果时有效**
  ——打字即失效，防止旧原文覆盖新输入。改写途中用户继续打字、或切了会话，迟到的
  结果直接丢弃。
- 回归：`cargo test --bin marionette enhance`（14 项，含回环假厂商的真实 HTTP
  往返与「锚点丢了必回填」）+ `npx tsx scripts/verify-prompt-enhance.mts`（9 项）
  + `npx tsc --noEmit`。

