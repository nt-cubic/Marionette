# 共通插件层、MCP 与技能

> 从 AGENTS.md 原样搬来（2026-12-17 模块化整理）。改这些代码之前先读：src-tauri/src/plugins.rs、plugin_host.rs、tools_mcp.rs、context_inventory.rs、UniversalPluginsSection。

本页各节：

- 共通插件层（2026-11-05 落地；2026-11-06 收口）

## 共通插件层（2026-11-05 落地；2026-11-06 收口）

安装一次、**所有 agent 生效**的插件层（设计稿 `docs/plans/plan-plugin-layer.md`，行为在
`docs/CURRENT.md`）。改前先记五条红线：

- **不写任何 agent 自有配置**：扇出写回（codeg 路线，`commands/mcp.rs` 1 万行
  per-agent 特判）已被设计稿明确推翻；共通性来自把插件**归一成 url 型条目**挂在
  `tools_mcp` 的 localhost server（`/mcp/p/<id>` 路由）——那是一条已被全 adapter
  （含只收 url 型的 zcode）实测的通道。插件条目形状必须与
  `tools_mcp::session_entry` 同形（`name/url/headers{Authorization}/type:"http"`）。
- **密钥不外流**：插件 env/header 值永不进 debug_log（只记方法名/计数）、永不进
  url 型注入条目——agent 唯一可见凭据是 loopback 会话 token。stdio 回退条目（给
  不支持 http 的 agent）含 env 值，与 stdio 借贷同姿态，别「顺手脱敏」破坏它。
- **`plugin_host::release_session` 两个挂点成对**：`AcpService::stop()` 与
  `read_stdout` 的 EOF teardown（agent 自崩路径）——漏任何一个都会漏杀该会话的
  插件子进程。禁用/卸载走 `kill_plugin` 跨会话杀。
- **持 `CHILDREN` 锁绝不等待子进程**（HelperIo 自锁教训）：`resolve_spawn_command`
  （含 where.exe，秒级）与一切 request 等待都在锁外；锁内只查表/插入。
- **插件的 JSON-RPC error 原样透传**（那是插件自己的应答）；只有宿主侧失败
  （spawn/超时/进程退出）才编 -32000。child→agent 的 server 主动请求
  （sampling/roots）一律回 -32601，agent 在 HTTP 请求边界后面没法应答。

登记处 `~/.marionette/plugins/index.json`（`plugins.rs`，fail-open 读 + 原子写 +
损坏留档 `.corrupt-{ts}`；`load_at/save_at` 收 `&Path`，测试零全局 override）；
`plugin_host.rs` 的 stdio 子进程按会话懒起（`resolve_spawn_command` 解 npx/.cmd、
CREATE_NO_WINDOW、Job Object kill-on-close）、懒握手（agent 的 initialize 原样
转发）；http 插件纯中继（远端 `Mcp-Session-Id` 宿主代持，`Accept:
application/json`——流式 only 的服务要响亮失败）。全局 skills 目录
`~/.marionette/plugins/skills/`（default-on prompt 借贷）。`zcode_mcp_bridge`
原样保留服务旧借贷，插件层不碰它。回归：`cargo test --bin marionette plugins
plugin_host tools_mcp zcode_mcp_bridge` + `npx tsc --noEmit`。

**设置 IA（2026-12-08）**：三套东西分开，设置 →「扩展」组三个入口：
`MCP`（各 Agent 自己配置的全局 MCP 清单 + 全局借出总闸）、`技能`（全局
`plugins/skills`）、`插件`（本层，装一次全 agent）。`SettingsSection` 的 `plugins`
仍指插件层，新增 `mcp` / `skills`。右栏「共享」= **项目上下文**（MCP 服务 + 技能）
+ **独立插件卡**（只放插件，不再捆技能）+ 记忆 + 交接；全局技能只在设置 › 技能。
Ctrl K「插件」仍切到共享标签并滚到插件卡（`marionette:reveal-plugins` 保留）。
右栏插件卡与设置 › 插件是**同一个 `UniversalPluginsSection`**，两侧用
`marionette:plugins-changed` 事件互相重拉（组件只在挂载时取数，不加事件会显示旧列表）；
技能增删/停用发 `marionette:project-context-changed`，App 重扫当前项目。
**别把 MCP 页做成安装器**——跨 Agent 安装的入口是插件层；MCP 页只负责让用户看见
Unity/Photoshop 这类原生 server 在不在、由谁加载。

**MCP 全局开关（2026-12-08）**：MCP 页每行开关 = **借出总闸**，存
`~/.marionette/mcp-prefs.json`（`disabled: [id]`，fail-open 读）。关 = Marionette
不再把它借给任何 Agent，但配置它的 Agent 仍从自己配置加载，**绝不写 agent 配置**。
`scan(project_root)` 会过滤 disabled（右栏项目清单与 `mcp_payload_for_agent` 都看不
到它）；设置页走**不过滤**的 `scan_global()` 才能显示并重新打开。测试期
`disabled_mcp_ids_for_runtime()` 恒空，cargo test 不读真实 prefs。

**原生 MCP 归属**：扫描项目时也读 `<project>/.codex/config.toml`，把其中 `[mcp_servers.*]`
标为 Codex 自己加载。`mcp_payload_for_agent` 对 Codex 跳过其自有的 HTTP/SSE 条目（其他
agent 的 HTTP/SSE 仍照旧借出，Grok 的原生配置不等于 ACP 已挂载）。否则 codex-acp 会拒绝
重复名，并发出一条 `mcp__<server>__startup` 的 failed `tool_call`，看起来像 Agent 自己开工。

**2026-11-06 收口**：右栏「DeepSeek Harness」插件块整体删除（前端
`PluginsSection.tsx`/`pluginBadges.ts`/`api.ts` 三函数 + Rust `dsh_plugins.rs`
及其命令——**别把它加回来**，统一入口是右栏独立插件卡 + 设置 › 扩展 › 插件，2026-12-08 起两处共用同一个 `UniversalPluginsSection`）；**技能可从界面装**
（`UniversalSkillsSection`：`pick_folder` → `skill_install` 复制整树进
`plugins/skills/<id>/`，登记处就是目录、不进 index.json；**全局停用 = 目录内
`.disabled` 标记文件**，`context_inventory::scan_skills_dir` 跳过带标记目录，
「项目上下文→技能」与注入同步消失——别给 index.json 加技能记录类）。Ctrl K
「插件」派发 `marionette:reveal-plugins`（ContextPanel 切共享标签再滚到插件卡；
卡片在折叠区，直接 scrollTo 会落空）。dsh 跨用桥与 spawn 链不动。


## 项目额外目录的本机授权

- `workspace_access::Scope` 用本机的项目 ID 与实际根路径核对授权。记录在用户数据目录的 `folder-grants` 下。项目内 `.marionette/context.json` 中的旧 `workspaceRoots` 只保留原文，重新引用时请用户确认。不要从项目复制件、同名目录或相同 cwd 的普通聊天推断授权。
- 发送前核对外部路径。找不到的新文件不申请权限，核对失败时停止本次发送。OpenCode 的权限环境和 ACP 的额外目录使用同一份启动快照，保留用户已有的拒绝与询问规则。模型提供商、CLI 自身的信任和员工的项目授权另行管理。
- 详情 → 共享 → 已授权文件夹可在项目离线时撤回。先更新本机记录，再通知窗口并断开受影响的空闲连接。当前轮可能继续访问目录，结束后旧进程不能接下一条消息。应用不能撤销已交付给第三方的数据或独立进程的权限。
- `node scripts/verify-durability-e2e.mjs --only S57` 使用两个同名项目、一条同目录普通聊天和多个模拟进程，核对发送、取消、撤回、在途回复和重启。
