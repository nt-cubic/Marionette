# P1 接线 + S10/S1/5B 批次回执 — 2026-11-28

接续 [p0-completion-receipt-2026-11-27](./p0-completion-receipt-2026-11-27.md)：把回执里
「host wiring pending」的六项全部接完，并落地剩余三项新工程（S10 全文搜索 / S1 双动作 /
5B 防睡眠）。单实现代理（本会话），验证脚本未按 §10.1 由第二人写——已知偏差，如实记录。

## 本批切片

| 切片 | 落点 | 行为差异（before → after） | 失败路径（用户看到什么） |
|---|---|---|---|
| **P1-8** reset-aware 入队 | `App.tsx` `handleScheduleAfterReset` + 三个 usage 挂载点；启动排水 | 用量页「额度重置后发送」此前只暂存 localStorage → 现在直接进既有定时发送队列（目标=当前会话，无会话则新建 Chat）；旧构建暂存的请求启动时排掉 | 重置时刻已过期的暂存请求**丢弃不补发**（pushDebug 记录）——绝不自动发花钱的消息（plan 14.7） |
| **P1-2** 问答附件 follow-up | `handleAskSubmit` 收 followUp；turn/complete flush；两个删除点 forget | 答案接受后附件清单此前被忽略 → 现在排队、回合边界自动补发一条带路径的用户消息 | flush 失败留在队列（可重试）；删除会话连草稿与队列一起清 |
| **P1-13** 语义标题入口 | Ctrl K「文本生成设置」+ `CheapTextSettingsDialog` 挂载 | 标题事件/首条消息请求**此前已接线**；本批只补设置入口 | 生成失败静默（cheap_text 既有语义），标题保留首条消息截断 |
| **P1-11** 会话三态接线 | Rust `set_session_presentation` 命令 + `api.setSessionPresentation`；App 信号构建器 + 60s tick 自动收尾/唤醒 + 侧栏/面板 props；调色板过滤归档 | 三态投影/store 此前无宿主 → 现在侧栏出 settle/snooze/archive 菜单、收尾组/暂停组/归档组、到点自动唤醒、静默 15 分钟自动收尾（八类 blocker 挡住） | 展示层永不碰进程（storage 校验 state，未知值报错）；归档会话从 Ctrl K 搜索消失 |
| **P1-9** prompt links + F6 | `applyPromptLink` + 启动解析（`parseLaunchHandoffPayload`）+ OPEN_PATH_EVENT 路由；`useWorkspaceAreaFocus()` | `marionette://new?...` 此前无路由 → 现在启动/二次实例都能预填草稿（session/project/agent/model 定位，永不自动发送）；F6/Shift+F6 在三个工作区列间循环 | 权限/自动发送参数在链接类型里不可表示（promptLink.ts 契约）；隐藏字符剥离并计数 |
| **P1-10** 窗口捕获接线 | Rust `computer_capture_window`/`computer_snapshot_window`（用户主动路径，无 ensure_read，但拒绝不可共享目标）+ 快捷键（默认 Ctrl+Alt+Shift+S，对话框内可改）+ 对话框挂载 + 草稿注入 | 捕获对话框此前无宿主 → 现在快捷键/对话框可用，截图落附件管线 + 无障碍摘要进草稿 | 不可共享目标（Marionette 自身/系统窗）Rust 侧拒绝；捕获失败有错误可见 |
| **S10** 跨会话正文搜索 | 新 `src-tauri/src/transcript_search.rs`（行式 sidecar 索引：原文+小写副本，扫描零解析）+ `transcript_search` 命令 + delete_session 清理；Ctrl K「正文命中」组；`findSeenEventIndex` 扩 assistant/thought/notice | 此前只搜标题 → 现在 Ctrl K 打正文（You/回复/思考/工具标题；**原始工具体不进索引**），点命中跳会话并闪卡 | 索引过期按预算重建（每次查询 2 文件/64MB），超预算的会话本次跳过（诚实缺席）；早于已加载尾部的命中落「定位缺失」提示 |
| **S1** 打断/等待双动作 | Composer 运行中加「等回合结束」按钮（Clock）+ `sendIntent` 六参链 + `performSend.waitForTurn` | 运行中发送此前只有「打断并发送」一条路 → 现在保留默认打断 + 新增不打断等自然收尾的排队 | 队列在回合边界（自然结束或打断）统一 drain；不支持真 steer 的 agent 无「插进当前回合」入口（诚实能力：无 wire 信号就不假装） |
| **5B** 智能防睡眠 | 新 `src-tauri/src/keep_awake.rs`（专用线程持 ES_SYSTEM_REQUIRED）+ `keep_awake_set` 命令 + 60s tick 上报 | 深夜跑任务机器睡掉会吞掉活 → 现在任一会话 running/starting 或队列/定时发送待发时保持唤醒 | 电池供电不持（fail closed 向不持）；单次持有 4h 硬上限；90s 释放宽限防 tick 抖动 |

## 验证（原样命令）

- `npx tsc --noEmit` — 干净
- `npm run build` — 成功（chunk 体积警告为既有状态）
- `npm run verify` — **70/70** 通过
- `tools\run-tests-msvc.bat`（cargo test --bin marionette）— **1447 passed / 0 failed / 13 ignored**
- 新增：`cargo test --bin marionette transcript_search`（5 项：CJK/大小写、工具体不进索引、
  过期预算、删除清理、片段边界）+ `keep_awake`（持有判定/上限）+ `storage::session_presentation`
- 新增 `npx tsx scripts/verify-transcript-search.mts`（定位映射；Rust 侧行为由 cargo 测试覆盖）

## 未验证 / 剩余（诚实清单）

1. **四形态手测未做**（普通/贴边/分屏/detached）——需要真机跑一遍新入口（等待按钮、F6、捕获、Ctrl K 正文组）。
2. **真插话（把指令插进当前回合）未做**：现有 agent 没有 wire 级 steer 信号，按「能力必须诚实」不做假入口；待 ACP/agent 层有 capability 再接。
3. cheap_text 的 branch/commit 调用点（宿主屏幕）仍未接——标题链路已完整。
4. keep-awake 无设置开关（电池默认关已实现）；真过夜行为需一晚真机验证。
5. 窗口捕获的 Rust 薄命令与对话框流程未在真机上走过（helper 协议实参形状按 agent 工具同款）。
6. 24MB 转录的首次全文查询有一次重建延迟（预算内逐步追平）——真机量一下首查耗时。
