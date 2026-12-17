# 多对话协作：同类产品调研与 Marionette 差距（2026-12-17）

**问题**：两个都看得见、都能随时插话的普通对话，一个主做、一个旁观评价，怎么不靠复制粘贴连起来？
别家做到哪一步了，我们落后在哪？

**证据范围**：读了各家 README / 官方文档，加少量第三方文章；没有安装试用，也没读对方源码。
「没查到」只代表读过的页面没写。星数是 2026-12-17 抓取值。

## 1. 结论

1. **派活不落后，「对话之间互通」落后。** 派子代理、圆桌、员工这几块我们都有；普通对话之间没有任何连接。
2. **`@ 另一个对话` 缺的是入口，不是能力。**（更正：会话引用芯片早就有——粘贴会话链接或拖会话进输入框，见 `src/lib/sessionReference.ts`；初稿写成「没有」是漏看了。） T3 Code 和 Codeg 都有，做法也一致：只带引用，agent 需要时再读。
3. **「一轮结束自动叫醒另一个对话」已经有人做。** hcom 用命令，Friday 用自动化规则。
4. **「长期跟随 + 逐轮评价 + 一键送回」的图形界面没有查到。** 这是可以做出差异的地方。
5. **「做到达标为止」已有成熟形状**：Claude Code 的 `/goal`，由另一个小模型判断是否完成。

## 2. 五种协作形状

| 形状 | 谁在做 | 怎么触发 | Marionette |
|---|---|---|---|
| **派活**：主代理开子任务，收结果 | T3 Code、Codeg、Orca、Claude agent teams、Codex | 自然语言、`@模型`、工具 | 有（`delegation.rs`） |
| **引用**：@ 另一个对话，按需读 | T3 Code、Codeg | `@` + 标题，T3 还可以拖侧栏的对话 | 有引用芯片（粘贴链接 / 拖拽），**@ 菜单里找不到** |
| **送一次**：把内容发给另一个已开的 agent | Orca（diff 批注） | 「Send to agent」→ 选 agent | **没有** |
| **互发消息 / 叫醒** | hcom、agmsg、agent-intercom、Friday、Podium | 命令、MCP、自动化规则 | 只在派活和员工内部有 |
| **做到达标** | Claude Code `/goal` | `/goal <条件>` | 只有 Codex 目标条，没有通用版 |

## 3. 逐家要点

### T3 Code（MIT，103.1k 星，含 Windows）
- **引用对话**：`@` 加标题，或把对话拖进输入框。提示里只放引用，agent 按需读取。
- **侧边对话**：`/side`、`/btw` 带上下文开旁支，「Bring back」把结果附到下一条消息（第三方指南；
  官方文档里只见到一个设置项）。
- **换 agent 续做**：带一份限额的历史（默认 16,000 token），不带思考和原始工具状态。
- **定时**：scheduled task（定时或 webhook）、Workflows（Labs）。
- 没查到一个对话自动跟随另一个。

### Codeg（Apache-2.0，5.0k 星，含 Windows）
- `@` 选择器分 Agents / Assistants / Files / **Sessions** / Commits。选对话后，主代理只读到标题、状态和最近消息，不会唤起它。
- 互审叫「Second opinion」：主代理做完再派给另一个 agent。靠提示词驱动，没有专门界面，被派的一方从零开始、只答一次。

### Orca（MIT，189.5k 星，含 Windows）
- diff 上写批注 →「Send to agent」→ 选这个工作区里**已有的 agent** 或新开一个。所有批注合成一条，带行号。一次性。
- 定时自动化可用 `--reuse-session` 接着上次的会话跑。

### hcom（MIT，723 星，含 Windows）——机制上最接近
- 等某个 agent 空闲再通知另一个：
  `hcom events --idle luna --wait 600 && hcom send -b @nova -- "luna is done, review it"`
- 对方忙时在工具调用之后插入，空闲时立即叫醒。能读对方的状态、转录和文件改动。
- 界面是终端仪表盘，要自己记命令。没写循环保护。

### Friday Code（MIT，166 星，含 Windows）
- 自动化可由「另一个会话结束」触发；agent 互发的每条消息用户都看得到；有群聊视图。具体操作步骤文档没写清。

### agmsg（MIT，1.6k 星）/ agent-intercom（MIT，4 星）
- 共享信箱（SQLite / 文件），再推送进已打开的会话。对方没开就留在信箱。
- agmsg 明说不会替你掐断对话，要自己设轮数上限或结束信号。
- agent-intercom 给消息标来源；跳过权限确认的 Claude Code 会话默认先扣住推送，等用户批准。

### Claude Code
- **agent teams**（实验性）：成员互发消息、共享任务表，用户可以进任一成员的对话直接说话。只限 Claude 自己，成员由主会话生成。
- **`/goal`**：每轮后由小模型判「没达到 / 达到 / 不可能」，没达到就自动续一轮。遇到额度上限会暂停。轮数上限要用户自己写进条件。

### Podium（Apache-2.0，58 星）
- 任务看板加信件，可要求对方回信。没查到自动叫醒。

## 4. 别人踩过的坑

- **互相客套停不下来**：OpenCode 团队版里，一个 Gemini 成员连发约 50 条几乎相同的「任务完成」。→ 必须有硬轮数上限和重复检测。
- **崩溃后自动重启会烧钱**：同一篇文章特意改成手动恢复。→ 对方没在运行时先攒着，不自动启动。
- **依赖各家私有接口很脆**：agent-intercom 自述 Codex / Antigravity 通道可能随时失效。我们走 ACP，所有 agent 一条线，这是优势。
- **两边改同一文件会互相覆盖**：Claude 和 Codex 文档都提醒了。→ 旁观默认只读。

## 5. 差距与顺序

| 顺序 | 做什么 | 借谁 | 理由 |
|---|---|---|---|
| 1 | **@ 对话**：输入框 @ 或拖标签进来，只带引用，给 agent 一个只读工具按需读 | T3 Code、Codeg | 两家都有；也是跟随的地基 |
| 2 | **送到另一个对话**：回复、选中文字、改动批注都能「发到…」，对方忙就排队 | Orca | 直接消灭复制粘贴 |
| 3 | **跟随**：A 每轮结束自动送给 B，B 的意见一键送回 | hcom 的机制 + 我们的分屏 | 没查到现成的图形界面 |
| 4 | **做到达标**：写一句「做到什么算完」，由旁观对话判断，没完就让主做继续 | `/goal` | 判断者是你能看到、能插话的对话，不是隐藏小模型 |
| 5 | **触发方式扩展**：定时看一眼、某对话结束后触发 | Friday、T3 Code、Orca | 沿用第 3 步的关系。现有定时发送只在内存，重启即丢 |

**先不做**：群聊、画布连线、看板。没有证据表明它们能解决「复制粘贴」。

## 6. 跟随的设计约束

- **送什么**：这一轮用户的要求、最终回答、改动文件清单，外加一个可按需读更多的引用。不塞整段历史。
- **监听放后端**：`acp.rs::emit_now` 是所有事件的共同出口；主窗最小化时网页会被挂起。
- **投递**：`send_host_prompt` 可直接给空闲会话发；进程不在或回合在途会报错，所以要先攒着、合并再送。
- **关系单独落盘**：不复用 `parent_session_id`，那是派活的语义。
- **防循环**：由跟随触发的回合不再触发别的跟随；自动往返有硬上限；用户在任一边打字即暂停。
- **来源可见**：送过去的内容标明来自哪个对话，并作为数据对待，不当成用户指令。
- **只读要诚实**：agent 有只读 / 计划档就切过去，没有就在界面写明「只靠提示约束」。

## 7. 没核实的

- Atlarix 的「审查会话可批准另一会话的请求」：首轮搜索摘要提到，专门再搜没有任何结果，**不作依据**。
- Conductor：各来源对它是否停运说法冲突，没采用。
- Friday「会话结束触发」的实际界面；Codex 桌面版能否跨对话发消息（只有用户说法）。

## 来源

- T3 Code：[仓库](https://github.com/pingdotgg/t3code) · [子代理](https://github.com/pingdotgg/t3code/blob/main/docs/user/subagents.md) · [输入框](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) · [换 agent 续做](https://github.com/pingdotgg/t3code/blob/main/docs/user/portable-handoffs.md) · [第三方指南](https://flaviocopes.com/t3-code)
- Codeg：[仓库](https://github.com/xintaofei/codeg) · [多智能体](https://docs.codeg.app/guide/multi-agent) · [自动化](https://docs.codeg.app/guide/automations)
- Orca：[仓库](https://github.com/stablyai/orca) · [diff 批注](https://orca.dev/docs/review/annotate-ai-diff) · [自动化](https://orca.dev/docs/cli/automations)
- 互发消息：[hcom](https://github.com/aannoo/hcom) · [agmsg](https://github.com/fujibee/agmsg) · [agent-intercom](https://github.com/iambashar/agent-intercom) · [Friday Code](https://github.com/splashxmoon/friday-code) · [Podium](https://github.com/madeinorbit/podium)
- Claude Code：[agent teams](https://code.claude.com/docs/en/agent-teams) · [/goal](https://code.claude.com/docs/en/goal)
- Codex：[子代理](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- [OpenCode 移植 agent teams 的经验](https://dev.to/uenyioha/porting-claude-codes-agent-teams-to-opencode-4hol)
- 更多同类：[awesome-cli-coding-agents](https://github.com/bradAGI/awesome-cli-coding-agents)
